"""Natural voice for the voice listing assistant.

Kokoro-82M (Apache-2.0) via kokoro-onnx, CPU only. Listens on 127.0.0.1 only;
the Express API calls it, checks the user and caches the audio.

POST /tts  {"text": "...", "lang": "hi" | "en"}  ->  audio/mpeg
GET  /health
"""
import io
import json
import os
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import soundfile as sf
from kokoro_onnx import Kokoro

HERE = os.path.dirname(os.path.abspath(__file__))
MODEL = os.environ.get("TTS_MODEL", os.path.join(HERE, "kokoro-v1.0.int8.onnx"))
VOICES = os.environ.get("TTS_VOICES", os.path.join(HERE, "voices-v1.0.bin"))
PORT = int(os.environ.get("TTS_PORT", "4110"))
MAX_CHARS = 400

# Female voices. "hf_*" are Hindi voices; they also give English an Indian accent.
VOICE = {"hi": (os.environ.get("TTS_VOICE_HI", "hf_beta"), "hi"), "en": (os.environ.get("TTS_VOICE_EN", "hf_beta"), "en-us")}

kokoro = Kokoro(MODEL, VOICES)
lock = threading.Lock()  # one synthesis at a time: the server has one CPU


def synth(text, lang):
    voice, code = VOICE[lang]
    with lock:
        audio, rate = kokoro.create(text, voice=voice, speed=1.0, lang=code)
    buf = io.BytesIO()
    sf.write(buf, audio, rate, format="MP3")
    return buf.getvalue()


class Handler(BaseHTTPRequestHandler):
    def _send(self, code, body, ctype="application/json"):
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        if self.path == "/health":
            return self._send(200, b'{"ok":true}')
        self._send(404, b'{"error":"not found"}')

    def do_POST(self):
        if self.path != "/tts":
            return self._send(404, b'{"error":"not found"}')
        try:
            size = int(self.headers.get("Content-Length", "0"))
            data = json.loads(self.rfile.read(min(size, 8192)) or b"{}")
            text = str(data.get("text", "")).strip()[:MAX_CHARS]
            lang = data.get("lang") if data.get("lang") in VOICE else "hi"
            if not text:
                return self._send(400, b'{"error":"text required"}')
            self._send(200, synth(text, lang), "audio/mpeg")
        except Exception as e:  # keep the service up; the site falls back to browser speech
            self._send(500, json.dumps({"error": str(e)[:200]}).encode())

    def log_message(self, *args):
        pass


if __name__ == "__main__":
    ThreadingHTTPServer(("127.0.0.1", PORT), Handler).serve_forever()
