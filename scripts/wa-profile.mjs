// Puts the HomiqueGuide logo and details on the WhatsApp number in .env.
// On the server, from the API folder: node --env-file=.env /root/wa-profile.mjs /root/wa-logo.jpg
import fs from "fs";
const { WA_TOKEN: T, WA_PHONE_ID: P, WA_APP_ID: A } = process.env;
const api = "https://graph.facebook.com/v23.0/";
const call = async (path, init = {}) => {
  const r = await fetch(api + path, { ...init, headers: { Authorization: `Bearer ${T}`, ...init.headers } });
  const j = await r.json();
  if (!r.ok) throw new Error(`${path.split("?")[0]}: ${j.error?.error_user_msg || j.error?.message}`);
  return j;
};
const img = fs.readFileSync(process.argv[2]);
const up = await call(`${A}/uploads?file_name=logo.jpg&file_length=${img.length}&file_type=image/jpeg`, { method: "POST" });
const { h } = await call(up.id, { method: "POST", headers: { Authorization: `OAuth ${T}`, file_offset: "0" }, body: img });
await call(`${P}/whatsapp_business_profile`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({
  messaging_product: "whatsapp", profile_picture_handle: h, vertical: "PROF_SERVICES",
  about: "Ghar kharidein, bechein, rent par lein ya dein",
  description: "HomiqueGuide India: ghar, plot, shop aur office kharidne, bechne aur rent par lene-dene ki website. Isi chat mein property dhoondhiye, apni property free mein list kijiye, ya loan, stamp duty aur documents ke baare mein poochhiye.",
  email: "contact@homiqueguide.com", websites: ["https://homiqueguide.com/"],
}) });
console.log(JSON.stringify((await call(`${P}/whatsapp_business_profile?fields=about,description,email,websites,vertical,profile_picture_url`)).data[0], (k, v) => (k === "profile_picture_url" ? "set" : v)));
