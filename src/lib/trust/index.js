// Trust Score (0-100), review flags and the broker check for one listing.
import db from "../../db.js";
import { getConfig } from "../config.js";
import { duplicatePhotos } from "./phash.js";
import { fairPrice } from "../fairPrice.js";
import { notify } from "../notify.js";

export const BROKER_LISTINGS = 10;

export function trustBand(score) {
  return score >= 70 ? "green" : score >= 40 ? "yellow" : "grey";
}

// Recomputes everything derived from a listing. Safe to call after any change.
export function refreshListing(id) {
  const p = db.prepare("SELECT * FROM properties WHERE id = ? AND deleted_at IS NULL").get(id);
  if (!p) return null;
  const w = getConfig("trust_weights");
  const lister = db.prepare("SELECT * FROM users WHERE id = ?").get(p.owner_user_id || p.created_by || "") || null;
  const staff = !p.owner_user_id && !p.organization_id;
  const dup = duplicatePhotos(p);
  const price = fairPrice(p);
  const docOk = db.prepare("SELECT 1 FROM verification_requests WHERE kind = 'property' AND status = 'approved' AND json_extract(details, '$.propertyId') = ?").get(id);
  const reports = db.prepare("SELECT COUNT(*) n FROM property_reports WHERE property_id = ? AND status = 'open'").get(id).n;
  const visits = db.prepare("SELECT COUNT(*) n FROM site_visits WHERE property_id = ? AND status = 'completed'").get(id).n;
  const days = lister ? (Date.now() - Date.parse(`${lister.created_at.replace(" ", "T")}Z`)) / 864e5 : 0;
  const photos = db.prepare("SELECT COUNT(*) n FROM property_media WHERE property_id = ? AND kind = 'image'").get(id).n;

  const signals = [
    !staff && lister?.phone_verified && ["phone", "Phone number verified"],
    !staff && lister?.email_verified && ["email", "Email verified"],
    docOk && ["document", "Property document checked by our team"],
    photos > 0 && dup.known && !dup.matches.length && ["photos", "Photos are not used in another person's listing"],
    price.enough && Math.abs(price.diffPct) <= 40 && ["price", `Price is in the normal range for ${price.place}`],
    !staff && days >= 30 && ["account_age", "Account is more than 30 days old"],
    reports === 0 && ["no_reports", "No open reports from users"],
    visits > 0 && ["visit", "Visited by a buyer or tenant"],
  ].filter(Boolean);
  const score = Math.min(100, signals.reduce((n, [s]) => n + w[s], 0));

  const flags = [];
  if (dup.matches.length) flags.push({ code: "duplicate_photo", text: `Same photo is used in: ${dup.matches.slice(0, 3).map((m) => m.title).join("; ")}` });
  if (price.enough && price.diffPct <= -70) flags.push({ code: "price_low", text: `Price is ${Math.abs(price.diffPct)}% below the ${price.place} median` });
  if (price.enough && price.diffPct >= 200) flags.push({ code: "price_high", text: `Price is ${price.diffPct}% above the ${price.place} median` });
  if (photos < 3) flags.push({ code: "few_photos", text: `Only ${photos} photo${photos === 1 ? "" : "s"}` });
  if (reports) flags.push({ code: "reported", text: `${reports} open report${reports === 1 ? "" : "s"}` });
  // The AI text check is written separately (moderation.js): keep its flag.
  const ai = JSON.parse(p.review_flags || "[]").find((f) => f.code === "ai_text");
  if (ai) flags.push(ai);
  const odd = JSON.parse(p.review_flags || "[]").find((f) => f.code === "ai_photo");
  if (odd) flags.push(odd);

  db.transaction(() => {
    db.prepare("DELETE FROM trust_signals WHERE property_id = ?").run(id);
    const ins = db.prepare("INSERT INTO trust_signals (property_id, signal, points, detail) VALUES (?, ?, ?, ?)");
    for (const [s, d] of signals) ins.run(id, s, w[s], d);
    db.prepare("UPDATE properties SET trust_score = ?, price_label = ?, price_diff_pct = ?, review_flags = ? WHERE id = ?").run(score, price.label, price.diffPct ?? null, JSON.stringify(flags), id);
  })();
  return { score, signals, flags };
}

export function trustOf(id, score) {
  const rows = db.prepare("SELECT signal, points, detail FROM trust_signals WHERE property_id = ? ORDER BY points DESC").all(id);
  return { score, band: trustBand(score), reasons: rows.map((r) => ({ text: r.detail, points: r.points })) };
}

// An "owner" with many live listings is working as an agent: say so.
export function checkBroker(userId) {
  if (!userId) return false;
  const rows = db.prepare("SELECT id FROM properties WHERE owner_user_id = ? AND listed_by = 'owner' AND status = 'Active' AND deleted_at IS NULL").all(userId);
  if (rows.length < BROKER_LISTINGS) return false;
  db.prepare("UPDATE properties SET listed_by = 'agent' WHERE owner_user_id = ? AND listed_by = 'owner' AND deleted_at IS NULL").run(userId);
  db.prepare("INSERT OR IGNORE INTO user_roles (user_id, role) VALUES (?, 'agent')").run(userId);
  notify(userId, "property_moderation", "Your listings now show “Agent”", `You have ${rows.length} active listings, so they are marked as posted by an agent. Reply to our team if this is wrong.`, "/properties");
  return true;
}
