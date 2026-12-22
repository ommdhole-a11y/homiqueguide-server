// Words and phrases used in property scams, in English, Hinglish and Hindi.
// strong: warn at once. weak: warn only together with another weak one, or
// when the AI second opinion agrees.
export const SCAM_PATTERNS = [
  { id: "advance", strong: true, re: /(token|advance|booking amount|gate ?pass|visit(ing)? (fee|charge)s?|refundable).{0,40}(bhej|send|pay\b|transfer|deposit kar|de do|dedo|dal do|daal do)|(bhej|send|pay|transfer).{0,30}(token|advance|gate ?pass|visit(ing)? (fee|charge))|(टोकन|एडवांस|अडवांस|पैसे|पैसा).{0,30}(भेज|दे दो|डाल|ट्रांसफर)/i },
  { id: "qr", strong: true, re: /(scan|send|bhej).{0,25}\bqr\b|\bqr\b.{0,25}(scan|send|bhej)|क्यूआर|क्यू आर/i },
  { id: "otp", strong: true, re: /\botp\b.{0,20}(bata|send|bhej|share|do\b|tell|give)|(bata|send|bhej|share|tell|give).{0,20}\botp\b|ओटीपी/i },
  { id: "uniform", strong: true, re: /\b(i am|i'm|im|main|mai|mein|hum|we are|myself)\b.{0,20}\b(army|crpf|cisf|bsf|air ?force|navy|military|fauji)\b|\b(army|crpf|cisf|bsf|air ?force|navy|military|fauji)\b.{0,20}\b(hu|hoon|hun)\b|(मैं|हम).{0,20}(आर्मी|सीआरपीएफ|फौजी|सेना)/i },
  { id: "uniform_mention", strong: false, re: /\b(army|crpf|cisf|bsf|air ?force|navy|fauji)\b.{0,20}\b(officer|jawan|person|posting|transfer)\b|(आर्मी|सीआरपीएफ|फौजी)/i },
  { id: "upi", strong: false, re: /\b(upi|gpay|google pay|phone ?pe|paytm|bhim)\b|\b[\w.-]{3,}@(ok\w+|ybl|ibl|axl|paytm|upi|apl)\b|(यूपीआई|फोनपे|पेटीएम)/i },
  { id: "urgent", strong: false, re: /(abhi|urgent|jaldi|turant|immediately|right now|last chance).{0,40}(pay|paise|paisa|bhej|send|transfer|book)/i },
  { id: "no_visit", strong: false, re: /(bina dekhe|without (visit|seeing)|keys? (by )?courier|chabi courier|visit nahi)/i },
  { id: "remote_app", strong: true, re: /\b(anydesk|teamviewer|quick ?support)\b/i },
];
export const SCAM_WARNING = "Visit se pehle koi paisa mat bhejo. Fraud ho to 1930 pe call karo ya cybercrime.gov.in par report karo.";

// Returns { flags, warn, unsure }.
export function scanMessage(text) {
  const hits = SCAM_PATTERNS.filter((p) => p.re.test(String(text)));
  // "Do not send any advance" is advice, not a scam.
  const safe = /(mat|don'?t|do not|never|nahi|na)\s+(bhej|send|pay|transfer|de\b)|(bhej|pay)\w*\s+mat\b/i.test(text);
  const flags = safe ? [] : hits.map((h) => h.id);
  const strong = !safe && hits.some((h) => h.strong);
  return { flags, warn: strong || flags.length >= 2, unsure: !strong && flags.length === 1 };
}
