// Asks the company's own mail server whether an address is open, without
// sending a mail. Says no only when the server clearly answers "no such
// address"; a server that is slow, silent or strict counts as yes.
import net from "net";
import dns from "dns/promises";

const NOT_THERE = /5\.1\.[0-3]|5\.4\.1|does not exist|doesn't exist|user unknown|unknown user|no mailbox|no such|not found|invalid (recipient|mailbox|address)|mailbox (is )?(unavailable|disabled|inactive)|relay access denied/i;
const ABOUT_US = /spam|block|blacklist|reputation|\bspf\b|policy|dkim|dmarc|rate|too many/i;

export const saysNotThere = (code, text) => code >= 500 && NOT_THERE.test(text) && !ABOUT_US.test(text);

export async function addressExists(email, { port = 25, timeoutMs = 40_000, resolver = dns } = {}) {
  let ip;
  try {
    const mx = (await resolver.resolveMx(email.split("@")[1])).filter((m) => m.exchange).sort((a, b) => a.priority - b.priority).slice(0, 3);
    if (!mx.length) return false;
    let missing = 0;
    for (const m of mx) {
      try { ip = (await resolver.resolve4(m.exchange))[0]; break; } catch (e) { if (["ENOTFOUND", "ENODATA"].includes(e.code)) missing++; }
    }
    if (!ip) return missing !== mx.length;
  } catch (e) {
    return !["ENOTFOUND", "ENODATA"].includes(e.code);
  }
  return new Promise((resolve) => {
    const s = net.connect(port, ip);
    const lines = ["EHLO homiqueguide.com", "MAIL FROM:<contact@homiqueguide.com>", `RCPT TO:<${email}>`];
    let step = 0, buf = "";
    const end = (yes) => { s.destroy(); resolve(yes); };
    const timer = setTimeout(() => end(true), timeoutMs);
    s.on("close", () => { clearTimeout(timer); resolve(true); });
    s.on("error", () => end(true));
    s.on("data", (d) => {
      buf += d;
      const last = buf.trimEnd().split(/\r?\n/).at(-1);
      if (!buf.endsWith("\n") || !/^\d{3}( |$)/.test(last)) return; // more lines to come
      const code = Number(last.slice(0, 3)), text = buf;
      buf = "";
      if (step === 3) return end(!saysNotThere(code, text));
      if (code >= 400) return end(true);
      s.write(`${lines[step++]}\r\n`);
    });
  });
}
