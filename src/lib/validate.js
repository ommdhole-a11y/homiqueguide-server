// Input checks shared by the account routes.

export const ACCOUNT_TYPES = [
  "buyer",
  "tenant",
  "owner",
  "agent",
  "broker",
  "agency",
  "developer",
  "channel_partner",
];

// Types that register a business and need company details.
export const COMPANY_TYPES = ["agency", "developer"];

export function cleanString(value, max = 200) {
  return String(value ?? "")
    .replace(/[\u0000-\u001f\u007f]/g, "")
    .trim()
    .slice(0, max);
}

export function normalizeEmail(value) {
  const email = cleanString(value, 254).toLowerCase();
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email) ? email : null;
}

// Returns E.164 (+919876543210) or null. A bare 10-digit number is treated as
// Indian and must start with 6-9.
export function normalizePhone(value) {
  const raw = String(value ?? "").replace(/[\s\-().]/g, "");
  if (/^[6-9]\d{9}$/.test(raw)) return `+91${raw}`;
  if (/^0[6-9]\d{9}$/.test(raw)) return `+91${raw.slice(1)}`;
  if (/^91[6-9]\d{9}$/.test(raw)) return `+${raw}`;
  if (/^\+91[6-9]\d{9}$/.test(raw)) return raw;
  if (/^\+(?!91)[1-9]\d{7,14}$/.test(raw)) return raw;
  return null;
}

export function maskPhone(phone) {
  if (!phone) return "";
  return `${phone.slice(0, 3)}******${phone.slice(-4)}`;
}

export function maskEmail(email) {
  if (!email) return "";
  const [user, domain] = String(email).split("@");
  return `${user.slice(0, 2)}${"*".repeat(Math.max(1, user.length - 2))}@${domain}`;
}

// Returns an error message, or null if the password is acceptable.
export function passwordProblem(password) {
  const p = String(password ?? "");
  if (p.length < 8) return "Password must be at least 8 characters.";
  if (p.length > 128) return "Password is too long.";
  if (!/[A-Za-z]/.test(p) || !/\d/.test(p)) return "Use at least one letter and one number.";
  return null;
}
