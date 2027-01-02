// Public accounts: registration, login (password, OTP, Google), password
// recovery, sessions and profile. Mounted at /api/account.
//
// Sessions live in an httpOnly cookie (hq_session) backed by user_sessions.
// Every write needs the X-HQ-Client header (see requireClientHeader).

import { Router } from "express";
import { checkPassword, hashPassword, pretendCheck, upgradeHash } from "../lib/passwords.js";
import crypto from "crypto";
import { nanoid } from "nanoid";
import db from "../db.js";
import {
  rateLimit,
  audit,
  clientIp,
  hashSecret,
  randomToken,
  safeEqual,
  parseCookies,
  cookieOptions,
  requireClientHeader,
} from "../lib/security.js";
import {
  ACCOUNT_TYPES,
  COMPANY_TYPES,
  cleanString,
  normalizeEmail,
  normalizePhone,
  maskPhone,
  maskEmail,
  passwordProblem,
} from "../lib/validate.js";
import {
  mapAccount,
  getUserById,
  getUserByEmail,
  getUserByPhone,
  getUserByVerifiedPhone,
  claimByEmail,
  createAccount,
  createSession,
  clearSessionCookie,
  loadAccount,
  requireAccount,
  revokeSession,
  revokeAllSessions,
  isLocked,
  recordFailedLogin,
  otpThrottle,
  issueOtp,
  verifyOtp,
  signupPhoneTicket,
  checkSignupPhoneTicket,
} from "../lib/accounts.js";
import { optIn, optedIn, forget, welcomeWhatsApp } from "../lib/waCampaign.js";
import { smsConfigured, smsIsDevMode, sendOtpSms } from "../services/sms.js";
import { emailAddressProblem } from "../lib/emailAddress.js";
import { emailConfigured, emailIsDevMode, sendPasswordResetEmail, sendWelcomeEmail, sendOtpEmail } from "../services/email.js";
import { mayShowPublicly } from "../lib/privateFiles.js";

const router = Router();
router.use(requireClientHeader);
router.use(loadAccount);

const MIN = 60_000;
// Welcome mail runs after the response; a mail failure never blocks signup.
function welcome(user, method) {
  if (!user?.email || !(emailConfigured() || emailIsDevMode())) return;
  const type = ACCOUNT_TYPE_LABELS[user.primaryRole] || "HomiqueGuide";
  sendWelcomeEmail({ to: user.email, name: user.name, phone: user.phone || "", roleLabel: type, method, dashboardUrl: dashboardUrl() }).catch((e) =>
    console.error("Welcome email failed:", e.message)
  );
}
const ACCOUNT_TYPE_LABELS = { buyer: "Buyer", tenant: "Tenant", owner: "Owner", agent: "Agent", broker: "Broker", agency: "Agency", developer: "Builder / Developer" };

const dashboardUrl = () => (process.env.DASHBOARD_URL || "http://localhost:5174").replace(/\/$/, "");
const googleConfigured = () =>
  Boolean(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET && process.env.GOOGLE_REDIRECT_URI);

// Proof of the email: an account nobody had confirmed yet is cleared of its first
// opener's password, sessions and phone proof (lib/accounts.js).
function claim(req, user) {
  // The person who opened it, still signed in here, keeps everything.
  if (req.account?.id === user.id) return void db.prepare("UPDATE users SET email_verified = 1 WHERE id = ?").run(user.id);
  if (!claimByEmail(user)) return;
  // Alerts would go on to the first opener's number. Accounts made in our WhatsApp chat keep them.
  if (user.phone && user.password_hash) forget(user.phone);
  audit(req, "account.claimed_by_email", { actorId: user.id });
}

const fail = (res, status, error, extra = {}) => res.status(status).json({ error, ...extra });

// Per-IP limits on the sensitive endpoints, on top of per-account checks.
const limitAuth = rateLimit({ name: "account-auth", limit: 20, windowMs: 15 * MIN });
const limitOtp = rateLimit({ name: "account-otp", limit: 15, windowMs: 60 * MIN });
const limitRegister = rateLimit({ name: "account-register", limit: 10, windowMs: 60 * MIN });
const limitForgot = rateLimit({ name: "account-forgot", limit: 8, windowMs: 60 * MIN });

// ---------------------------------------------------------------- config

// Tells the dashboard which sign-in methods actually work right now, so it
// never shows a button that cannot succeed.
router.get("/config", (_req, res) => {
  res.json({
    data: {
      smsOtp: smsConfigured(),
      smsDevMode: smsIsDevMode(),
      emailReset: emailConfigured(),
      emailOtp: emailConfigured(),
      emailDevMode: emailIsDevMode(),
      google: googleConfigured(),
      accountTypes: ACCOUNT_TYPES,
    },
  });
});

// ---------------------------------------------------------------- OTP

const OTP_PURPOSES = ["signup", "login", "reset"];

router.post("/otp/send", limitOtp, async (req, res) => {
  const phone = normalizePhone(req.body?.phone);
  const purpose = String(req.body?.purpose || "");
  if (!OTP_PURPOSES.includes(purpose)) return fail(res, 400, "Unknown request.");
  if (!phone) return fail(res, 400, "Enter a valid mobile number.");
  if (!smsConfigured()) return fail(res, 503, "SMS verification is not available yet.");

  // A number typed at signup but never proved cannot open the account by SMS.
  const existing = purpose === "signup" ? getUserByPhone(phone) : getUserByVerifiedPhone(phone);
  if (purpose === "signup" && existing) {
    return fail(res, 409, "This mobile number is already registered. Log in or reset your password.");
  }

  const generic = { message: `If ${maskPhone(phone)} can receive it, a 6-digit code is on its way.` };
  // For login and reset, never reveal whether the number has an account.
  if (purpose !== "signup" && (!existing || existing.status !== "active")) {
    return res.json(generic);
  }

  const wait = otpThrottle(phone, purpose);
  if (wait) return fail(res, 429, wait);

  const code = issueOtp(phone, purpose);
  try {
    await sendOtpSms(phone, code);
  } catch (e) {
    console.error("OTP send failed:", e.message);
    return fail(res, 502, "We could not send the code. Please try again.");
  }
  audit(req, "otp.sent", { actorId: existing?.id || null, meta: { purpose, phone: maskPhone(phone) } });
  // In local development and tests only, hand the code back so the flow can be exercised.
  res.json(smsIsDevMode() ? { ...generic, devCode: code } : generic);
});

router.post("/otp/verify-signup", limitOtp, (req, res) => {
  const phone = normalizePhone(req.body?.phone);
  if (!phone) return fail(res, 400, "Enter a valid mobile number.");
  const problem = verifyOtp(phone, "signup", req.body?.code);
  if (problem) return fail(res, 400, problem);
  res.json({ data: { phoneTicket: signupPhoneTicket(phone) } });
});

// ---------------------------------------------------------------- email OTP
// Codes by email: confirm the email at signup, and log in without a password.
// Same code store, throttles and attempt limits as SMS, keyed by "email:<address>".

const emailTarget = (email) => `email:${email}`;
const EMAIL_OTP_PURPOSES = ["signup", "login"];

router.post("/otp/email/send", limitOtp, async (req, res) => {
  const email = normalizeEmail(req.body?.email);
  const purpose = String(req.body?.purpose || "");
  if (!EMAIL_OTP_PURPOSES.includes(purpose)) return fail(res, 400, "Unknown request.");
  if (!email) return fail(res, 400, "Enter a valid email address.");
  if (!emailConfigured()) return fail(res, 503, "Email codes are not available yet.");
  const badAddress = purpose === "signup" ? emailAddressProblem(email) : null;
  if (badAddress) return fail(res, 400, badAddress, { fields: { email: badAddress } });

  const existing = getUserByEmail(email);
  if (purpose === "signup" && existing) {
    return fail(res, 409, "An account with this email already exists. Log in or reset your password.", {
      fields: { email: "Already registered." },
    });
  }

  const generic = { message: `If ${maskEmail(email)} has an account, a 6-digit code is on its way.` };
  if (purpose === "signup") generic.message = `We sent a 6-digit code to ${maskEmail(email)}.`;
  // For login, never reveal whether the email has an account.
  if (purpose === "login" && (!existing || existing.status !== "active" || existing.role !== "member")) {
    return res.json(generic);
  }

  const target = emailTarget(email);
  const wait = otpThrottle(target, purpose);
  if (wait) return fail(res, 429, wait);

  const code = issueOtp(target, purpose);
  try {
    if (!(await sendOtpEmail(email, code, purpose))) throw new Error("the address cannot receive mail");
  } catch (err) {
    console.error("Email OTP send failed:", err.message);
    return fail(res, 502, "We could not send the code. Please try again.");
  }
  audit(req, "otp.sent", { actorId: existing?.id || null, meta: { purpose, channel: "email" } });
  res.json(emailIsDevMode() ? { ...generic, devCode: code } : generic);
});

router.post("/otp/email/verify-signup", limitOtp, (req, res) => {
  const email = normalizeEmail(req.body?.email);
  if (!email) return fail(res, 400, "Enter a valid email address.");
  const problem = verifyOtp(emailTarget(email), "signup", req.body?.code);
  if (problem) return fail(res, 400, problem);
  res.json({ data: { emailTicket: signupPhoneTicket(emailTarget(email)) } });
});

router.post("/login/email-otp", limitAuth, (req, res) => {
  const email = normalizeEmail(req.body?.email);
  if (!email) return fail(res, 400, "Enter a valid email address.");
  if (!emailConfigured()) return fail(res, 503, "Email code login is not available yet.");

  const problem = verifyOtp(emailTarget(email), "login", req.body?.code);
  const user = getUserByEmail(email);
  if (problem || !user || user.role !== "member") return fail(res, 401, problem || "The code is wrong or has expired.");
  if (user.status !== "active") return fail(res, 403, "This account is not active. Contact support.");

  // Receiving the code proves the email belongs to the user.
  claim(req, user);
  createSession(req, res, user.id, Boolean(req.body?.remember));
  audit(req, "account.login", { actorId: user.id, meta: { method: "email_otp" } });
  res.json({ data: mapAccount(getUserById(user.id)) });
});

// ---------------------------------------------------------------- register

router.post("/register", limitRegister, async (req, res) => {
  const b = req.body || {};
  const name = cleanString(b.name, 80);
  const email = normalizeEmail(b.email);
  const phone = normalizePhone(b.phone);
  const accountType = String(b.accountType || "");
  const errors = {};

  if (name.length < 2) errors.name = "Enter your full name.";
  if (!email) errors.email = "Enter a valid email address.";
  else if (emailAddressProblem(email)) errors.email = emailAddressProblem(email);
  if (!phone) errors.phone = "Enter a valid mobile number.";
  const pw = passwordProblem(b.password);
  if (pw) errors.password = pw;
  if (b.password !== b.confirmPassword) errors.confirmPassword = "Passwords do not match.";
  if (!ACCOUNT_TYPES.includes(accountType)) errors.accountType = "Choose an account type.";
  if (b.acceptTerms !== true) errors.acceptTerms = "Please accept the Terms and Privacy Policy.";

  let company = null;
  if (COMPANY_TYPES.includes(accountType)) {
    company = {
      name: cleanString(b.company?.name, 120),
      website: cleanString(b.company?.website, 200),
      reraNumber: cleanString(b.company?.reraNumber, 60),
      gstNumber: cleanString(b.company?.gstNumber, 20).toUpperCase(),
      city: cleanString(b.company?.city, 80),
    };
    if (company.name.length < 2) errors.companyName = "Enter the company name.";
    if (company.website && !/^https?:\/\/[^\s]+\.[^\s]+$/i.test(company.website)) {
      errors.companyWebsite = "Website must start with http:// or https://";
    }
  }

  // When SMS works, the phone must be verified before the account is created.
  const phoneVerified = smsConfigured() ? checkSignupPhoneTicket(phone, b.phoneTicket) : false;
  if (smsConfigured() && phone && !phoneVerified) errors.phone = "Verify your mobile number with the OTP.";
  // When email works, the email must be confirmed with a code too.
  // No email code at signup (owner's decision): a ticket, if a client still sends one, marks the email verified.
  // The email is confirmed later by logging in with an email code or resetting the password.
  const emailVerified = emailConfigured() && b.emailTicket ? checkSignupPhoneTicket(emailTarget(email), b.emailTicket) : false;

  if (Object.keys(errors).length) return fail(res, 400, "Please fix the highlighted fields.", { fields: errors });

  // Duplicate account check (email and phone are also unique in the database).
  if (getUserByEmail(email)) {
    return fail(res, 409, "An account with this email already exists. Log in or reset your password.", {
      fields: { email: "Already registered." },
    });
  }
  if (getUserByPhone(phone)) {
    return fail(res, 409, "This mobile number is already registered. Log in or reset your password.", {
      fields: { phone: "Already registered." },
    });
  }

  const passwordHash = await hashPassword(b.password);
  let user;
  try {
    user = createAccount({ name, email, phone, passwordHash, accountType, phoneVerified, emailVerified, company });
  } catch (e) {
    if (String(e.message).includes("UNIQUE")) return fail(res, 409, "An account with these details already exists.");
    throw e;
  }
  audit(req, "account.registered", { actorId: user.id, entity: "user", entityId: user.id, meta: { accountType } });
  if (b.whatsappUpdates === true) {
    optIn(phone, { userId: user.id, name, source: "signup" });
    welcomeWhatsApp(user);
  }
  createSession(req, res, user.id, Boolean(b.remember));
  const account = mapAccount(user);
  res.status(201).json({ data: account });
  welcome(account, "password");
});

// ---------------------------------------------------------------- login

router.post("/login", limitAuth, async (req, res) => {
  const email = normalizeEmail(req.body?.email);
  const password = String(req.body?.password || "");
  const invalid = "Incorrect email or password.";
  if (!email || !password) return fail(res, 400, "Enter your email and password.");

  const user = getUserByEmail(email);
  if (!user || user.role !== "member" || !user.password_hash) {
    await pretendCheck(password);
    audit(req, "account.login_failed", { meta: { email } });
    return fail(res, 401, invalid);
  }
  if (isLocked(user)) {
    return fail(res, 423, "Too many failed attempts. Try again in 15 minutes or reset your password.");
  }
  if (!(await checkPassword(password, user.password_hash))) {
    recordFailedLogin(user);
    audit(req, "account.login_failed", { actorId: user.id });
    return fail(res, 401, invalid);
  }
  if (user.status !== "active") return fail(res, 403, "This account is not active. Contact support.");

  await upgradeHash(db, user, password);
  createSession(req, res, user.id, Boolean(req.body?.remember));
  audit(req, "account.login", { actorId: user.id, meta: { method: "password" } });
  res.json({ data: mapAccount(getUserById(user.id)) });
});

router.post("/login/otp", limitAuth, (req, res) => {
  const phone = normalizePhone(req.body?.phone);
  if (!phone) return fail(res, 400, "Enter a valid mobile number.");
  if (!smsConfigured()) return fail(res, 503, "OTP login is not available yet.");

  const problem = verifyOtp(phone, "login", req.body?.code);
  const user = getUserByVerifiedPhone(phone);
  if (problem || !user || user.role !== "member") return fail(res, 401, problem || "The code is wrong or has expired.");
  if (user.status !== "active") return fail(res, 403, "This account is not active. Contact support.");

  createSession(req, res, user.id, Boolean(req.body?.remember));
  audit(req, "account.login", { actorId: user.id, meta: { method: "otp" } });
  res.json({ data: mapAccount(getUserById(user.id)) });
});

// ---------------------------------------------------------------- session

router.get("/me", requireAccount, (req, res) => {
  res.json({ data: mapAccount(req.account) });
});

router.post("/logout", (req, res) => {
  if (req.session) {
    revokeSession(req.session.id);
    audit(req, "account.logout");
  }
  clearSessionCookie(res);
  res.json({ success: true });
});

router.post("/logout-all", requireAccount, (req, res) => {
  revokeAllSessions(req.account.id);
  audit(req, "account.logout_all");
  clearSessionCookie(res);
  res.json({ success: true });
});

router.get("/sessions", requireAccount, (req, res) => {
  const rows = db
    .prepare(
      `SELECT id, user_agent, ip, created_at, last_seen_at, remember FROM user_sessions
       WHERE user_id = ? AND revoked_at IS NULL AND expires_at > ? ORDER BY last_seen_at DESC`
    )
    .all(req.account.id, new Date().toISOString());
  res.json({
    data: rows.map((r) => ({
      id: r.id,
      userAgent: r.user_agent,
      ip: r.ip,
      createdAt: r.created_at,
      lastSeenAt: r.last_seen_at,
      current: r.id === req.session.id,
    })),
  });
});

router.delete("/sessions/:id", requireAccount, (req, res) => {
  // Scoped to the caller's own sessions: another user's id simply matches nothing.
  const s = db
    .prepare("SELECT id FROM user_sessions WHERE id = ? AND user_id = ? AND revoked_at IS NULL")
    .get(req.params.id, req.account.id);
  if (!s) return fail(res, 404, "Session not found.");
  revokeSession(s.id);
  audit(req, "account.session_revoked", { entity: "session", entityId: s.id });
  if (s.id === req.session.id) clearSessionCookie(res);
  res.json({ success: true });
});

// ---------------------------------------------------------------- profile

router.patch("/me", requireAccount, (req, res) => {
  const b = req.body || {};
  const u = req.account;
  const name = b.name !== undefined ? cleanString(b.name, 80) : u.name;
  if (name.length < 2) return fail(res, 400, "Enter your full name.", { fields: { name: "Enter your full name." } });

  const p = b.profile || {};
  const old = db.prepare("SELECT avatar_url, state FROM user_profiles WHERE user_id = ?").get(u.id) || {};
  // Photo or logo: one of our own stored images, or "" to remove it.
  const avatar = p.avatarUrl === undefined ? old.avatar_url || "" : String(p.avatarUrl || "");
  if (avatar && avatar !== old.avatar_url && !(/^\/uploads\/[A-Za-z0-9_-]+\.webp$/.test(avatar) && mayShowPublicly(avatar))) return fail(res, 400, "Upload the photo again.");
  const website = cleanString(p.companyWebsite, 200);
  if (website && !/^https?:\/\/[^\s]+\.[^\s]+$/i.test(website)) {
    return fail(res, 400, "Website must start with http:// or https://", {
      fields: { companyWebsite: "Website must start with http:// or https://" },
    });
  }
  db.transaction(() => {
    db.prepare("UPDATE users SET name = ?, updated_at = datetime('now') WHERE id = ?").run(name, u.id);
    db.prepare(
      `INSERT INTO user_profiles (user_id) VALUES (?) ON CONFLICT(user_id) DO NOTHING`
    ).run(u.id);
    db.prepare(
      `UPDATE user_profiles SET avatar_url = ?, state = ?, city = ?, address = ?, company_name = ?, company_website = ?,
       rera_number = ?, gst_number = ?, about = ?, updated_at = datetime('now') WHERE user_id = ?`
    ).run(
      avatar,
      p.state === undefined ? old.state || "" : cleanString(p.state, 60),
      cleanString(p.city, 80),
      cleanString(p.address, 300),
      cleanString(p.companyName, 120),
      website,
      cleanString(p.reraNumber, 60),
      cleanString(p.gstNumber, 20).toUpperCase(),
      cleanString(p.about, 1000),
      u.id
    );
  })();
  audit(req, "account.profile_updated");
  res.json({ data: mapAccount(getUserById(u.id)) });
});

// Mobile number for accounts that have none yet (Google sign-ups, older accounts),
// or a change of number. No OTP while SMS is not set up; a changed number is unverified.
router.post("/me/phone", requireAccount, limitAuth, (req, res) => {
  const u = req.account;
  const phone = normalizePhone(req.body?.phone);
  if (!phone) return fail(res, 400, "Enter a valid 10-digit mobile number.", { fields: { phone: "Enter a valid 10-digit mobile number." } });
  const agreed = () => req.body?.whatsappUpdates === true && !optedIn(phone) && optIn(phone, { userId: u.id, name: u.name, source: "signup" });
  if (phone === u.phone) return agreed(), res.json({ data: mapAccount(u) });
  const taken = getUserByPhone(phone);
  if (taken && taken.id !== u.id) {
    return fail(res, 409, "This mobile number is already used by another account.", { fields: { phone: "Already registered." } });
  }
  try {
    db.prepare("UPDATE users SET phone = ?, phone_verified = 0, updated_at = datetime('now') WHERE id = ?").run(phone, u.id);
  } catch (e) {
    if (String(e.message).includes("UNIQUE")) return fail(res, 409, "This mobile number is already used by another account.", { fields: { phone: "Already registered." } });
    throw e;
  }
  audit(req, "account.phone_updated", { meta: { phone: maskPhone(phone), added: !u.phone } });
  forget(u.phone); // the old number's consent does not move to the new one
  agreed();
  if (!u.phone) welcomeWhatsApp(getUserById(u.id));
  res.json({ data: mapAccount(getUserById(u.id)) });
});

router.post("/password/change", requireAccount, limitAuth, async (req, res) => {
  const u = req.account;
  const next = String(req.body?.newPassword || "");
  if (u.password_hash && !(await checkPassword(req.body?.currentPassword || "", u.password_hash))) {
    return fail(res, 400, "Current password is incorrect.", { fields: { currentPassword: "Incorrect password." } });
  }
  const problem = passwordProblem(next);
  if (problem) return fail(res, 400, problem, { fields: { newPassword: problem } });
  db.prepare("UPDATE users SET password_hash = ?, updated_at = datetime('now') WHERE id = ?").run(
    await hashPassword(next),
    u.id
  );
  // Sign out every other device after a password change.
  revokeAllSessions(u.id, req.session.id);
  audit(req, "account.password_changed");
  res.json({ success: true });
});

// ---------------------------------------------------------------- forgot / reset

const RESET_TTL_MS = 30 * MIN;
const GENERIC_FORGOT =
  "If an account matches, we have sent instructions to reset the password. Check your email or phone.";

router.post("/password/forgot", limitForgot, async (req, res) => {
  const identifier = String(req.body?.identifier || "").trim();
  const email = normalizeEmail(identifier);
  const phone = email ? null : normalizePhone(identifier);
  if (!email && !phone) return fail(res, 400, "Enter your registered email or mobile number.");

  if (email) {
    if (!emailConfigured()) return fail(res, 503, "Password reset by email is not available yet.");
    const user = getUserByEmail(email);
    if (user && user.role === "member" && user.status === "active") {
      const perUser = otpThrottle(`reset-email:${user.id}`, "reset-email");
      if (!perUser) {
        const token = randomToken(32);
        db.prepare("UPDATE password_resets SET used_at = datetime('now') WHERE user_id = ? AND used_at IS NULL").run(user.id);
        db.prepare("INSERT INTO password_resets (id, user_id, token_hash, expires_at) VALUES (?, ?, ?, ?)").run(
          nanoid(),
          user.id,
          hashSecret(token),
          new Date(Date.now() + RESET_TTL_MS).toISOString()
        );
        // Record the send so the 30-second / hourly throttle applies to emails too.
        db.prepare("INSERT INTO otp_codes (id, purpose, target, code_hash, expires_at, consumed_at) VALUES (?, 'reset-email', ?, '', ?, datetime('now'))").run(
          nanoid(),
          `reset-email:${user.id}`,
          new Date().toISOString()
        );
        try {
          await sendPasswordResetEmail(user.email, user.name, `${dashboardUrl()}/reset-password?token=${token}`);
          audit(req, "account.reset_requested", { actorId: user.id, meta: { channel: "email" } });
        } catch (e) {
          console.error("Reset email failed:", e.message);
        }
      }
    }
    return res.json({ message: GENERIC_FORGOT, channel: "email" });
  }

  // Phone: same generic answer; the code is sent only to registered numbers.
  if (!smsConfigured()) return fail(res, 503, "Password reset by SMS is not available yet.");
  const user = getUserByVerifiedPhone(phone);
  let devCode;
  if (user && user.role === "member" && user.status === "active" && !otpThrottle(phone, "reset")) {
    const code = issueOtp(phone, "reset");
    try {
      await sendOtpSms(phone, code);
      audit(req, "account.reset_requested", { actorId: user.id, meta: { channel: "sms" } });
      if (smsIsDevMode()) devCode = code;
    } catch (e) {
      console.error("Reset OTP failed:", e.message);
    }
  }
  res.json({ message: GENERIC_FORGOT, channel: "sms", ...(devCode ? { devCode } : {}) });
});

router.post("/password/reset", limitForgot, async (req, res) => {
  const b = req.body || {};
  const problem = passwordProblem(b.password);
  if (problem) return fail(res, 400, problem, { fields: { password: problem } });
  if (b.password !== b.confirmPassword) {
    return fail(res, 400, "Passwords do not match.", { fields: { confirmPassword: "Passwords do not match." } });
  }

  let user = null;
  if (b.token) {
    const row = db
      .prepare("SELECT * FROM password_resets WHERE token_hash = ? AND used_at IS NULL")
      .get(hashSecret(String(b.token)));
    if (!row || new Date(row.expires_at).getTime() <= Date.now()) {
      return fail(res, 400, "This reset link is invalid or has expired. Request a new one.");
    }
    user = getUserById(row.user_id);
    db.prepare("UPDATE password_resets SET used_at = datetime('now') WHERE id = ?").run(row.id);
    // Opening the emailed link proves the email address.
    if (user) claim(req, user);
  } else {
    const phone = normalizePhone(b.phone);
    const otpProblem = phone ? verifyOtp(phone, "reset", b.code) : "Enter a valid mobile number.";
    if (otpProblem) return fail(res, 400, otpProblem);
    user = getUserByVerifiedPhone(phone);
  }
  if (!user || user.role !== "member") return fail(res, 400, "This reset request is invalid. Request a new one.");

  db.prepare(
    "UPDATE users SET password_hash = ?, failed_logins = 0, locked_until = NULL, updated_at = datetime('now') WHERE id = ?"
  ).run(await hashPassword(b.password), user.id);
  revokeAllSessions(user.id);
  audit(req, "account.password_reset", { actorId: user.id });
  res.json({ success: true, message: "Your password has been changed. Log in with the new password." });
});

// ---------------------------------------------------------------- Google

const OAUTH_COOKIE = "hq_oauth";

function sign(value) {
  return `${value}.${hashSecret(`oauth:${value}`)}`;
}
function unsign(signed) {
  const i = String(signed || "").lastIndexOf(".");
  if (i < 0) return null;
  const value = signed.slice(0, i);
  return safeEqual(signed.slice(i + 1), hashSecret(`oauth:${value}`)) ? value : null;
}

router.get("/google/start", limitAuth, (req, res) => {
  if (!googleConfigured()) return res.redirect(`${dashboardUrl()}/login?error=google_unavailable`);
  const state = randomToken(16);
  const nonce = randomToken(16);
  const type = ACCOUNT_TYPES.includes(req.query.type) ? req.query.type : "buyer";
  const remember = req.query.remember === "1" ? "1" : "0";
  const payload = Buffer.from(JSON.stringify({ state, nonce, type, remember })).toString("base64url");
  res.cookie(OAUTH_COOKIE, sign(payload), { ...cookieOptions({ maxAgeMs: 10 * MIN }) });

  const url = new URL("https://accounts.google.com/o/oauth2/v2/auth");
  url.search = new URLSearchParams({
    client_id: process.env.GOOGLE_CLIENT_ID,
    redirect_uri: process.env.GOOGLE_REDIRECT_URI,
    response_type: "code",
    scope: "openid email profile",
    state,
    nonce,
    prompt: "select_account",
  }).toString();
  res.redirect(url.toString());
});

router.get("/google/callback", limitAuth, async (req, res) => {
  const back = (q) => res.redirect(`${dashboardUrl()}/auth/google?${q}`);
  const { maxAge, ...clearOpts } = cookieOptions();
  res.clearCookie(OAUTH_COOKIE, clearOpts);
  if (!googleConfigured()) return back("error=google_unavailable");

  let saved;
  try {
    saved = JSON.parse(Buffer.from(unsign(parseCookies(req)[OAUTH_COOKIE]) || "", "base64url").toString());
  } catch {
    saved = null;
  }
  if (!saved || !req.query.state || !safeEqual(saved.state, String(req.query.state))) return back("error=state");
  if (req.query.error || !req.query.code) return back("error=cancelled");

  let claims;
  try {
    const tokenRes = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        code: String(req.query.code),
        client_id: process.env.GOOGLE_CLIENT_ID,
        client_secret: process.env.GOOGLE_CLIENT_SECRET,
        redirect_uri: process.env.GOOGLE_REDIRECT_URI,
        grant_type: "authorization_code",
      }),
      signal: AbortSignal.timeout(10_000),
    });
    const tokens = await tokenRes.json();
    if (!tokenRes.ok || !tokens.id_token) throw new Error(tokens.error || "no id_token");
    // The ID token came straight from Google's token endpoint over TLS, so its
    // claims can be read directly (OpenID Connect Core 3.1.3.7); we still check them.
    claims = JSON.parse(Buffer.from(tokens.id_token.split(".")[1], "base64url").toString());
  } catch (e) {
    console.error("Google token exchange failed:", e.message);
    return back("error=google_failed");
  }

  const validIssuer = ["https://accounts.google.com", "accounts.google.com"].includes(claims.iss);
  if (
    !validIssuer ||
    claims.aud !== process.env.GOOGLE_CLIENT_ID ||
    claims.exp * 1000 < Date.now() ||
    claims.nonce !== saved.nonce ||
    !claims.email_verified
  ) {
    return back("error=google_failed");
  }

  const email = normalizeEmail(claims.email);
  const link = db.prepare("SELECT user_id FROM oauth_accounts WHERE provider = 'google' AND provider_user_id = ?").get(claims.sub);
  let user = link ? getUserById(link.user_id) : email ? getUserByEmail(email) : null;
  let isNew = false;

  if (user && user.role !== "member") return back("error=staff_account");
  if (!user) {
    user = createAccount({
      name: cleanString(claims.name || email.split("@")[0], 80),
      email,
      phone: null,
      passwordHash: "",
      accountType: saved.type,
      phoneVerified: false,
      emailVerified: true,
    });
    isNew = true;
    audit(req, "account.registered", { actorId: user.id, meta: { method: "google", accountType: saved.type } });
    welcome(mapAccount(user), "google");
  }
  if (user.status !== "active") return back("error=inactive");
  if (!link) {
    db.prepare(
      "INSERT OR IGNORE INTO oauth_accounts (provider, provider_user_id, user_id, email) VALUES ('google', ?, ?, ?)"
    ).run(claims.sub, user.id, email || "");
    claim(req, user);
  }
  createSession(req, res, user.id, saved.remember === "1");
  audit(req, "account.login", { actorId: user.id, meta: { method: "google" } });
  back(isNew ? "status=ok&new=1" : "status=ok");
});

export default router;
