// What the WhatsApp assistant knows. HELP is shown word for word in the chat
// (menu > Help) and is also given to the AI, so both always say the same.
// Only facts the site itself states; money and law point to an official source.
import db from "../db.js";
import { SITE, DASH } from "./whatsapp.js";

export const HELP = {
  sell: { label: "Property kaise list karein", words: /list|upload|bech|sell|post/, body: () => `*Property list karna (free)*

1. Menu se "List my property" dabaiye.
2. Bechna hai ya rent par dena hai, type, jagah, price aur size batayein.
3. Photos isi chat mein bhejiye. Bahar, hall, kitchen, bedroom ki saaf photos sabse zyada kaam aati hain.
4. Details dekhkar Confirm dabaiye.

Hamari team har listing check karti hai, uske baad live hoti hai. Leads aur status: ${DASH()}/properties`, next: [["list", "List my property"], ["help", "Aur help"]] },
  buy: { label: "Ghar kharidne ke steps", words: /buy|kharid|khareed|steps|process/, body: () => `*Ghar kharidne ke steps*

1. Budget tay kijiye: ghar ki price ke saath stamp duty aur registration bhi jodiye.
2. Property dhoondhiye aur 3-4 ghar khud jaakar dekhiye.
3. Papers check karwaiye: title deed, encumbrance certificate, approved plan.
4. Project ho to RERA number state portal par dekhiye.
5. Loan ke liye bank se baat kijiye.
6. Property lawyer se agreement padhwaiye, phir registration.

Dekhne aur papers check karne se pehle koi paisa mat dijiye.
${SITE()}/advisor/buying`, next: [["find", "Find a property"], ["h:docs", "Papers ki list"], ["help", "Aur help"]] },
  docs: { label: "Zaroori documents", words: /document|paper|kagaz|kagaj|deed|7\/12|satbara|title/, body: () => `*Kharidne se pehle yeh papers dekhiye*

- Title deed / sale deed: malik kaun hai
- Encumbrance certificate: property par loan ya case to nahi
- Approved building plan
- Property tax ki raseed
- Project ke liye RERA number
- Maharashtra mein zameen ke liye 7/12 extract

7/12 record hai, malikana haq ka pakka saboot nahi. Final jaanch property lawyer se karwaiye.
Papers ki pehli jaanch (free): ${SITE()}/document-check`, next: [["h:safe", "Fraud se bachein"], ["call", "Team se baat"], ["help", "Aur help"]] },
  loan: { label: "Home loan aur EMI", words: /loan|emi|kist|bank|salary|byaj|interest/, body: () => `*Home loan aur EMI*

Mujhe seedha likhiye:
- "40 lakh loan ki EMI 20 saal"
- "80 hazar salary par kitna loan milega"

RBI ke niyam se bank poori price ka loan nahi deta: 30 lakh tak ke loan par price ka 90% tak, 75 lakh tak 80%, usse upar 75%. Baaki paisa aapko dena hota hai.

Rate aur final rakam bank tay karta hai.
${SITE()}/calculators/home-loan-emi`, next: [["find", "Find a property"], ["h:stamp", "Stamp duty"], ["help", "Aur help"]] },
  stamp: { label: "Stamp duty, registration", words: /stamp|registr|registry|kharcha|total cost|gst/, body: () => `*Stamp duty aur registration*

Yeh state ke hisaab se alag hota hai, aur kai states mein mahila kharidar ko chhoot milti hai.

Mujhe likhiye: "Pune mein 60 lakh ke ghar ka total kharcha". Main hisaab laga dunga.

Yeh estimate hota hai. Final rate sub-registrar office se confirm kijiye.
${SITE()}/calculators/total-cost`, next: [["h:loan", "Loan aur EMI"], ["help", "Aur help"]] },
  rent: { label: "Rent par lena ya dena", words: /rent|kiray|tenant|deposit|agreement/, body: () => `*Rent par lena ya dena*

- Ghar dekhkar aur malik se milkar hi deposit dijiye.
- Rent agreement likhit mein banwaiye: rent, deposit, notice period, maintenance.
- Deposit ki raseed lijiye, bank ya UPI se dijiye.
- Shift hone se pehle meter reading aur ghar ki photos le lijiye.

Guide: ${SITE()}/advisor/renting`, next: [["f:rent", "Rent par chahiye"], ["l:new-rent", "Rent par dena hai"], ["help", "Aur help"]] },
  rera: { label: "RERA kaise check karein", words: /rera/, body: () => `*RERA check*

1. Builder se project ka RERA number maangiye.
2. Apne state ke official RERA portal par woh number dhoondhiye.
3. Project ka naam, builder aur possession date milaiye.

Booking amount dene se pehle yeh zaroor kijiye. Shikayat bhi usi portal par hoti hai.`, next: [["h:docs", "Papers ki list"], ["help", "Aur help"]] },
  safe: { label: "Fraud se kaise bachein", words: /fraud|safe|scam|dhokha|token|advance|fake/, body: () => `*Fraud se bachiye*

- Property dekhe bina token, advance ya "gate pass" ka paisa mat dijiye.
- Bahut kam price ho to savdhaan rahiye.
- OTP, Aadhaar, PAN ya bank details chat mein kisi ko mat dijiye. Hum bhi nahi maangte.
- Cash ki jagah bank transfer kijiye aur raseed lijiye.
- Listing galat lage to page par "Report" dabaiye.

${SITE()}/safety-guide`, next: [["call", "Team se baat"], ["help", "Aur help"]] },
  account: { label: "Login aur account", words: /login|password|account|dashboard|status|review/, body: () => `*Login aur account*

- Login: ${DASH()}/login
- Pehli baar ya password bhool gaye: ${DASH()}/forgot-password
- Meri listings aur unka status: ${DASH()}/properties
- Leads: ${DASH()}/leads

"In review" matlab hamari team check kar rahi hai. Badlav karne par listing dobara check hoti hai.`, next: [["list", "List my property"], ["call", "Team se baat"], ["help", "Aur help"]] },
};
export const helpFor = (text) => Object.keys(HELP).find((k) => HELP[k].words.test(text.toLowerCase()));

export function facts() {
  const site = db.prepare("SELECT phone, email FROM settings WHERE region = 'India'").get() || {};
  return `ABOUT HOMIQUEGUIDE
- Indian property site: buy, rent, new projects, plots, commercial. Searching, enquiries, chat, visits, calculators and listing are free. Buyers and tenants pay nothing. Optional paid packages for sellers only show a listing first (Featured); prices are given by the team.
- Commission or brokerage: using the site is free. If an agent listed the home, the agent may ask for brokerage: agree on it in writing before the deal. For anything else about charges, our team answers.
- Our team helps with the site, listings and finding homes. They are not lawyers, tax advisers or a bank: for those say property lawyer, CA or bank, and never offer our team as experts.
- The team checks every listing before it goes live. Nobody can say how long the check takes: never give a time. Owners, agents and builders can list.
- Every listing is checked by our team before it goes live. That does not prove ownership: check the papers yourself.
- An owner or agent gets the buyer's name and number only when the buyer taps Interested or asks for a visit.
- There are no automatic WhatsApp alerts for new homes. Email alerts: search on the site, sign in and tap Alert me.
- Paying a token or advance before seeing the home and its papers is never safe, whoever asks for it.
- Stamp duty depends on state, price and buyer: always use calc_total_cost for a figure.
- Listings come from all over India. Property price labels compare with similar live homes; asking prices, not registered prices.
- Jai Construction is a partner for construction, renovation and interiors: ${SITE()}/jai-construction-service
- Calculators: ${SITE()}/calculators . Area units: 1 sq yard (gaj) = 9 sq ft, 1 guntha = 1089 sq ft, 1 acre = 43560 sq ft = 40 guntha, 1 sq m = 10.76 sq ft.
- Team: ${[site.phone, site.email].filter(Boolean).join(", ") || `${SITE()}/contact-us`}

PROPERTY BASICS
- Carpet area is the usable floor inside the walls. Built-up adds walls and balcony. Super built-up adds a share of lobby, stairs and lift. Compare homes by price per sq ft of carpet area. RERA projects must be sold on carpet area.
- Freehold: you own the land and building. Leasehold: you hold it for a fixed term from an authority; check years left, transfer charges and permission.
- A sale agreement is a promise to sell. Ownership moves only with a registered sale deed. After it, get mutation (dakhil kharij / namantaran) done in the municipal or land record, and change the electricity, water and tax names.
- A ready flat needs an occupancy certificate (OC) and completion certificate. Without them, water, power and loans can be a problem.
- Resale flat: also ask for the society's no-dues letter, share certificate, old sale deeds, the loan closure letter if there was a loan, and the seller's identity match.
- Plot: check land use (residential or agricultural; agricultural land needs conversion, called NA or diversion), approved layout, road access, exact measurement on site, and khasra/survey number in the land record.
- Under-construction: 5% GST, or 1% for affordable homes up to ₹45 lakh with a size limit. No GST on a ready home with a completion certificate or on resale.
- Seller refuses to register after an agreement: keep the agreement, payment proofs and messages safe, pay nothing more, and see a property lawyer soon. The lawyer can send a notice, and a court can order the sale to be completed; there are time limits.
- When the price is ₹50 lakh or more, the buyer must deduct 1% TDS from the payment to a resident seller and deposit it with the income tax department. Buying from an NRI has different, higher TDS: ask a CA first.
- Home loan steps: check credit score, collect income and property papers, apply, bank does legal and technical check, sanction letter, agreement, payment to the seller. Usual papers: identity and address proof, salary slips or ITR, bank statements, property papers. A credit score of 750 or more usually helps.
- Longer loan: smaller EMI but much more total interest. Prepaying early saves the most.
- Rent agreements are often made for 11 months because registration is compulsory from one year in most states; some states, like Maharashtra, want every rent agreement registered. Write rent, deposit, notice, repairs, yearly increase and items in the house.
- Flat or plot for investment: a flat can give rent and is easier to finance; a plot has low upkeep but no rent, and its papers need more care. Growth depends on location, nobody can promise it.
- Getting a better price: compare similar homes, see how long it has been listed, note repairs needed, offer in writing, and keep loan pre-approval ready. Seller: clean papers, honest price and bright photos sell faster.
- Site visit checklist: water supply and pressure, damp walls, sunlight, noise at different times, parking, lift, mobile network, distance to work, school and hospital, neighbours' opinion, monthly maintenance.
- NRIs can buy homes and shops in India, but not farm land, plantation or farmhouse (inheritance is different).
- Joint names: both can claim tax benefits if both own and repay. A woman buyer pays less duty or fee in many states.

HELP TEXTS
${Object.values(HELP).map((h) => h.body()).join("\n\n")}`;
}

// The site's own articles and FAQs that match a question.
const STOP = new Set("the and for with what how does kya kaise kaisa kitna hai hota hoti mein par aur liye ghar property about from this that karna karein chahiye mujhe batao".split(" "));
const plain = (html) => String(html || "").replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/\s+/g, " ").trim();
export function readGuide(topic) {
  const words = [...new Set(String(topic || "").toLowerCase().match(/[a-z0-9]{3,}/g) || [])].filter((w) => !STOP.has(w)).slice(0, 12);
  if (!words.length) return [];
  const posts = db.prepare("SELECT title, slug, category, content FROM blog_posts WHERE region = 'India' AND status = 'published'").all();
  return posts.map((p) => {
    const body = plain(p.content);
    const low = body.toLowerCase();
    const head = p.title.toLowerCase();
    const score = words.reduce((n, w) => n + (head.includes(w) ? 5 : 0) + Math.min(3, low.split(w).length - 1), 0);
    // The part of the article where most of the words come together.
    let best = 0, at = 0;
    for (let i = 0; i < low.length; i += 400) {
      const hit = words.filter((w) => low.slice(i, i + 1200).includes(w)).length;
      if (hit > best) [best, at] = [hit, i];
    }
    return { score, title: p.title, link: `${SITE()}/blog/${p.category}/${p.slug}`, text: body.slice(at, at + 1200) };
  }).filter((x) => x.score >= 4).sort((a, b) => b.score - a.score).slice(0, 2).map(({ title, link, text }) => ({ title, link, text }));
}
