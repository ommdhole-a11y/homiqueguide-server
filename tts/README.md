# Voice (TTS) service

Natural female voice for `/list-property-with-ai`. Free and self-hosted:
Kokoro-82M (Apache-2.0) through `kokoro-onnx`, CPU only, bound to 127.0.0.1.

Setup on the server (one time):

```bash
mkdir -p /home/hq-api/tts && cp tts_server.py requirements.txt /home/hq-api/tts/ && cd /home/hq-api/tts   # outside the app folder, which deploys re-sync
python3 -m venv .venv && .venv/bin/pip install -r requirements.txt
curl -LO https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0/kokoro-v1.0.int8.onnx
curl -LO https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0/voices-v1.0.bin
pm2 start .venv/bin/python --name hq-tts -- tts_server.py
```

The API reads `TTS_URL` (default `http://127.0.0.1:4110`). If the service is
down, the site falls back to the browser's own voice.

When the assistant's fixed lines change, regenerate `warm-lines.json` and run
`node warm.mjs /home/hq-api/app/data` on the server so they play instantly.
