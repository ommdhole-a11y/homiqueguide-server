// Stops mail to addresses that cannot receive it. Every bounce lowers the
// sending reputation of homiqueguide.com, and then real mail lands in spam.
import dns from "dns/promises";

const RESERVED = /(^|\.)(example|invalid|test|localhost)$|^example\.(com|net|org)$/;

// Returns a message for an address that cannot exist, or null.
// Gmail user names are 6 to 30 letters, digits and dots (a +tag is allowed).
export function emailAddressProblem(email) {
  const [user, domain] = String(email || "").toLowerCase().split("@");
  if (domain === "gmail.com" || domain === "googlemail.com") {
    const name = user.split("+")[0];
    if (!/^[a-z0-9.]{6,}$/.test(name) || name.replace(/\./g, "").length > 30) {
      return "This Gmail address does not exist. Check the spelling.";
    }
  }
  return null;
}

// True when the address or its domain certainly takes no mail. A DNS problem on
// our side is not proof, so then the mail is still sent.
export async function isUndeliverable(email, resolver = dns) {
  const domain = String(email || "").toLowerCase().split("@")[1];
  if (!domain || RESERVED.test(domain) || emailAddressProblem(email)) return true;
  try {
    const mx = await resolver.resolveMx(domain);
    // A single empty MX means the domain refuses all mail (RFC 7505).
    return mx.length === 1 && (mx[0].exchange === "" || mx[0].exchange === ".");
  } catch (e) {
    // ENODATA (no MX) can still take mail on its A record; ENOTFOUND cannot.
    return e.code === "ENOTFOUND";
  }
}
