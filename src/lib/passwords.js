// Passwords are stored as Argon2id (OWASP settings: 19 MiB, 2 passes). Older
// accounts still hold a bcrypt hash; it keeps working and is replaced with
// Argon2id the next time that person logs in.
import { hash, verify } from "@node-rs/argon2";
import bcrypt from "bcryptjs";

const OPTIONS = { memoryCost: 19456, timeCost: 2, parallelism: 1 }; // algorithm defaults to Argon2id

export const hashPassword = (password) => hash(String(password), OPTIONS);
export const isOldHash = (stored) => /^\$2[aby]\$/.test(String(stored || ""));

export async function checkPassword(password, stored) {
  if (!stored) return false;
  try {
    return isOldHash(stored) ? await bcrypt.compare(String(password), stored) : await verify(stored, String(password));
  } catch {
    return false; // not a hash we know
  }
}

// Takes as long as a real check, so an unknown email answers as slowly as a known one.
const dummy = hashPassword("not-a-real-password");
export const pretendCheck = async (password) => checkPassword(password, await dummy);

// Call after a correct login. The old hash must still be in place, so a password
// changed at the same moment is never overwritten.
export async function upgradeHash(db, user, password) {
  if (!isOldHash(user.password_hash)) return;
  try {
    db.prepare("UPDATE users SET password_hash = ? WHERE id = ? AND password_hash = ?").run(await hashPassword(password), user.id, user.password_hash);
  } catch (e) {
    console.error("Password upgrade failed:", e.message);
  }
}
