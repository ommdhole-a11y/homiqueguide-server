import crypto from "crypto";
import { nanoid } from "nanoid";
import db from "../db.js";
import { hashSecret, randomToken, safeEqual, parseCookies, cookieOptions, clientIp, userAgent, hit } from "./security.js";
import { COMPANY_TYPES } from "./validate.js";
import { memberships } from "./access.js";

export const SESSION_COOKIE = "hq_session";
const DAY = 24 * 60 * 60 * 1000;
const SESSION_TTL = { remember: 30 * DAY, normal: DAY };

const iso = (ms) => new Date(ms).toISOString();
// SQLite datetime('now') gives "YYYY-MM-DD HH:MM:SS" in UTC with no zone.
const sqlTime = (s) => Date.parse(String(s).replace(" ", "T") + "Z");

// ---------------------------------------------------------------- users

export function getUserById(id) {
  return db.prepare("SELECT * FROM users WHERE id = ? AND deleted_at IS NULL").get(id);
}

export function getUserByEmail(email) {
  return db.prepare("SELECT * FROM users WHERE email = ? AND deleted_at IS NULL").get(email);
}

export function getUserByPhone(phone) {
  return db.prepare("SELECT * FROM users WHERE phone = ? AND deleted_at IS NULL").get(phone);
}

// Only an account that proved it owns the number (code or WhatsApp).
// An account that only typed the number, without proving it.
export function getUserByTypedPhone(phone) {
  const user = getUserByPhone(phone);
  return user && !user.phone_verified ? user : undefined;
}
export function getUserByVerifiedPhone(phone) {
  const user = getUserByPhone(phone);
  return user?.phone_verified ? user : undefined;
}

export function rolesOf(userId) {
  return db.prepare("SELECT role FROM user_roles WHERE user_id = ? ORDER BY created_at").all(userId).map((r) => r.role);
}

export function mapAccount(user) {
  const profile = db.prepare("SELECT * FROM user_profiles WHERE user_id = ?").get(user.id) || {};
  const roles = rolesOf(user.id);
  const orgs = memberships(user.id);
  const activeRole = roles.includes(user.active_role) ? user.active_role : roles[0] || "buyer";
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    phone: user.phone || "",
    whatsappUpdates: Boolean(user.phone && db.prepare("SELECT 1 FROM wa_optin WHERE phone = ? AND opted_out_at IS NULL").get(user.phone)),
    emailVerified: Boolean(user.email_verified),
    phoneVerified: Boolean(user.phone_verified),
    hasPassword: Boolean(user.password_hash),
    roles,
    primaryRole: roles[0] || "buyer",
    activeRole,
    verified: Boolean(profile.verified_at),
    organizations: orgs.map((o) => ({ id: o.id, name: o.name, type: o.type, role: o.role, logoUrl: o.logo_url || "", verified: Boolean(o.verified_at) })),
    isCompany: roles.some((r) => COMPANY_TYPES.includes(r)),
    profile: {
      avatarUrl: profile.avatar_url || "",
      city: profile.city || "",
      state: profile.state || "",
      address: profile.address || "",
      companyName: profile.company_name || "",
      companyWebsite: profile.company_website || "",
      reraNumber: profile.rera_number || "",
      gstNumber: profile.gst_number || "",
      about: profile.about || "",
    },
    googleLinked: Boolean(
      db.prepare("SELECT 1 FROM oauth_accounts WHERE user_id = ? AND provider = 'google'").get(user.id)
    ),
    createdAt: user.created_at,
  };
}

export function createAccount({ name, email, phone, passwordHash, accountType, phoneVerified, emailVerified, company }) {
  const id = nanoid();
  db.transaction(() => {
    db.prepare(
      `INSERT INTO users (id, name, email, password_hash, role, phone, phone_verified, email_verified, status, updated_at)
       VALUES (?, ?, ?, ?, 'member', ?, ?, ?, 'active', datetime('now'))`
    ).run(id, name, email, passwordHash || "", phone || null, phoneVerified ? 1 : 0, emailVerified ? 1 : 0);
    db.prepare("INSERT INTO user_roles (user_id, role) VALUES (?, ?)").run(id, accountType);
    db.prepare(
      `INSERT INTO user_profiles (user_id, company_name, company_website, rera_number, gst_number, city, terms_accepted_at)
       VALUES (?, ?, ?, ?, ?, ?, datetime('now'))`
    ).run(
      id,
      company?.name || "",
      company?.website || "",
      company?.reraNumber || "",
      company?.gstNumber || "",
      company?.city || ""
    );
    // Agency and developer accounts own an organization from day one.
    if (COMPANY_TYPES.includes(accountType)) {
      const orgId = `org_${id}`;
      db.prepare(
        `INSERT INTO organizations (id, type, name, website, rera_number, gst_number, city, created_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(orgId, accountType, company?.name || name, company?.website || "", company?.reraNumber || "", company?.gstNumber || "", company?.city || "", id);
      db.prepare("INSERT INTO organization_members (organization_id, user_id, role) VALUES (?, ?, 'owner')").run(orgId, id);
    }
  })();
  return getUserById(id);
}

// Called when someone proves the account's email is theirs (Google, a code or a
// link sent there). Until then anybody could have opened the account with that
// address, so everything the first person could still get in with goes: the
// password, open sessions, and a phone number that could receive a login code
// (the number stays on the account but has to be proved again).
export function claimByEmail(user) {
  if (user.email_verified) return false;
  db.transaction(() => {
    db.prepare(
      "UPDATE users SET email_verified = 1, password_hash = '', phone_verified = 0, failed_logins = 0, locked_until = NULL, updated_at = datetime('now') WHERE id = ?"
    ).run(user.id);
    db.prepare("UPDATE password_resets SET used_at = datetime('now') WHERE user_id = ? AND used_at IS NULL").run(user.id);
    db.prepare("DELETE FROM phone_verifications WHERE user_id = ? AND used_at IS NULL").run(user.id);
    revokeAllSessions(user.id);
  })();
  return true;
}

// ---------------------------------------------------------------- sessions

export function createSession(req, res, userId, remember) {
  const token = randomToken(32);
  const ttl = remember ? SESSION_TTL.remember : SESSION_TTL.normal;
  db.prepare(
    `INSERT INTO user_sessions (id, user_id, token_hash, remember, user_agent, ip, expires_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).run(nanoid(), userId, hashSecret(token), remember ? 1 : 0, userAgent(req), clientIp(req), iso(Date.now() + ttl));
  db.prepare("UPDATE users SET last_login_at = datetime('now'), failed_logins = 0, locked_until = NULL WHERE id = ?").run(userId);
  // Without "remember me" the cookie ends with the browser session.
  res.cookie(SESSION_COOKIE, token, cookieOptions(remember ? { maxAgeMs: ttl } : {}));
}

export function clearSessionCookie(res) {
  const { maxAge, ...opts } = cookieOptions();
  res.clearCookie(SESSION_COOKIE, opts);
}

function findSession(req) {
  const token = parseCookies(req)[SESSION_COOKIE];
  if (!token || token.length > 100) return null;
  const s = db
    .prepare("SELECT * FROM user_sessions WHERE token_hash = ? AND revoked_at IS NULL")
    .get(hashSecret(token));
  if (!s || new Date(s.expires_at).getTime() <= Date.now()) return null;
  return s;
}

// Loads the signed-in public account, if any, into req.account / req.session.
export function loadAccount(req, _res, next) {
  const s = findSession(req);
  if (s) {
    const user = getUserById(s.user_id);
    if (user && user.status === "active") {
      req.session = s;
      req.account = user;
      // Slide "remember me" sessions forward, at most every 10 minutes.
      if (Date.now() - sqlTime(s.last_seen_at) > 10 * 60_000) {
        const expires = s.remember ? iso(Date.now() + SESSION_TTL.remember) : s.expires_at;
        db.prepare("UPDATE user_sessions SET last_seen_at = datetime('now'), expires_at = ? WHERE id = ?").run(expires, s.id);
      }
    }
  }
  next();
}

export function requireAccount(req, res, next) {
  if (!req.account) return res.status(401).json({ error: "Please log in to continue." });
  next();
}

export function revokeSession(id) {
  db.prepare("UPDATE user_sessions SET revoked_at = datetime('now') WHERE id = ? AND revoked_at IS NULL").run(id);
}

export function revokeAllSessions(userId, exceptId = null) {
  db.prepare(
    "UPDATE user_sessions SET revoked_at = datetime('now') WHERE user_id = ? AND revoked_at IS NULL AND id IS NOT ?"
  ).run(userId, exceptId);
}

// ---------------------------------------------------------------- login lockout

export const MAX_FAILED_LOGINS = 5;
const LOCK_MINUTES = 15;

export function isLocked(user) {
  return user?.locked_until && new Date(user.locked_until).getTime() > Date.now();
}

export function recordFailedLogin(user) {
  const failed = (user.failed_logins || 0) + 1;
  const lockedUntil = failed >= MAX_FAILED_LOGINS ? iso(Date.now() + LOCK_MINUTES * 60_000) : null;
  db.prepare("UPDATE users SET failed_logins = ?, locked_until = ? WHERE id = ?").run(
    lockedUntil ? 0 : failed,
    lockedUntil,
    user.id
  );
}

// ---------------------------------------------------------------- OTP

export const OTP_TTL_MS = 5 * 60_000;
export const OTP_MAX_ATTEMPTS = 5;
const OTP_RESEND_MS = 30_000;
const OTP_PER_HOUR = 5;

export function otpThrottle(target, purpose) {
  const last = db
    .prepare("SELECT created_at FROM otp_codes WHERE target = ? AND purpose = ? ORDER BY created_at DESC LIMIT 1")
    .get(target, purpose);
  if (last && Date.now() - sqlTime(last.created_at) < OTP_RESEND_MS) {
    return "Please wait 30 seconds before asking for another code.";
  }
  const hour = hit(`otp-target:${target}`, OTP_PER_HOUR, 60 * 60_000);
  if (!hour.allowed) return "Too many codes requested. Try again later.";
  return null;
}

export function issueOtp(target, purpose) {
  const code = String(crypto.randomInt(0, 1_000_000)).padStart(6, "0");
  db.prepare("UPDATE otp_codes SET consumed_at = datetime('now') WHERE target = ? AND purpose = ? AND consumed_at IS NULL").run(
    target,
    purpose
  );
  db.prepare("INSERT INTO otp_codes (id, purpose, target, code_hash, expires_at) VALUES (?, ?, ?, ?, ?)").run(
    nanoid(),
    purpose,
    target,
    hashSecret(`${purpose}:${target}:${code}`),
    iso(Date.now() + OTP_TTL_MS)
  );
  return code;
}

// Returns null on success or an error message. Each wrong guess counts; the
// code dies after OTP_MAX_ATTEMPTS.
export function verifyOtp(target, purpose, code) {
  const row = db
    .prepare(
      "SELECT * FROM otp_codes WHERE target = ? AND purpose = ? AND consumed_at IS NULL ORDER BY created_at DESC LIMIT 1"
    )
    .get(target, purpose);
  const invalid = "The code is wrong or has expired. Request a new one.";
  if (!row || new Date(row.expires_at).getTime() <= Date.now() || row.attempts >= OTP_MAX_ATTEMPTS) return invalid;
  const ok = /^\d{6}$/.test(String(code || "")) && safeEqual(row.code_hash, hashSecret(`${purpose}:${target}:${code}`));
  if (!ok) {
    db.prepare("UPDATE otp_codes SET attempts = attempts + 1 WHERE id = ?").run(row.id);
    const left = OTP_MAX_ATTEMPTS - row.attempts - 1;
    return left > 0 ? `Incorrect code. ${left} attempt${left === 1 ? "" : "s"} left.` : invalid;
  }
  db.prepare("UPDATE otp_codes SET consumed_at = datetime('now') WHERE id = ?").run(row.id);
  return null;
}

// Proof that a phone was verified for signup, valid for 15 minutes, so the
// signup form can verify first and submit after.
export function signupPhoneTicket(phone) {
  const exp = Date.now() + 15 * 60_000;
  return `${exp}.${hashSecret(`signup-ticket:${phone}:${exp}`)}`;
}

export function checkSignupPhoneTicket(phone, ticket) {
  const [exp, sig] = String(ticket || "").split(".");
  if (!exp || !sig || Number(exp) < Date.now()) return false;
  return safeEqual(sig, hashSecret(`signup-ticket:${phone}:${exp}`));
}
