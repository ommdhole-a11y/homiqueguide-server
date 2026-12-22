# Free tools: setup

Everything runs with no key at all: search, assistant and checks then use plain
rules. Each key below switches on one more part. Put keys only in the server's
`/root/homiqueguide-api-extra.env` on the VPS, never in Git or chat, then run
`bash /root/homiqueguide-deploy.sh api`. Do not edit the app's own `.env`: every
deploy writes it again and would drop your keys.
Limits and prices were read on 22 December 2026 and change often.

**Easiest way:** run `/root/hq-setup.sh` on the VPS. It asks for each key
(hidden), tests it with the provider, saves it and starts the API again.

SMS OTP is off on the live site, so members can verify a phone number only after
WhatsApp is set up (section 3) or a paid SMS provider is added.

## 1. Do first

| Step | Why |
| --- | --- |
| Back up the database file and `.env`, and test one restore | The update adds tables and columns |
| Set `SITE_URL`, `API_PUBLIC_URL`, `DASHBOARD_URL` | Links in emails and WhatsApp replies |
| Check SMTP works | Alerts, visit reminders and the weekly email use it |
| Admin > Rates & scores: check stamp duty and bank rates | Starting figures come from published guides that disagree in places |

## 2. AI (any one is enough)

| Provider | Variables | Note |
| --- | --- | --- |
| Google Gemini | `GEMINI_API_KEY` | Free tier has a small daily limit and may use content to improve Google products. https://aistudio.google.com/docs/pricing |
| Groq | `GROQ_API_KEY` | Fast backup. Older Llama 3.3 was shut down; the default is a current model. https://console.groq.com/docs/deprecations |
| Cloudflare Workers AI | `CF_ACCOUNT_ID`, `CF_AI_TOKEN` | 10,000 neurons a day free. https://developers.cloudflare.com/workers-ai/platform/pricing/ |
| Own server (Ollama) | `OLLAMA_URL`, `OLLAMA_MODEL` | The only one used for documents without a separate consent tick. Check the VPS has spare memory first |

Phone numbers, emails, Aadhaar and PAN are masked before any text leaves the
server. Names and addresses are not. If a provider fails or hits its limit, the
next one is tried, then plain rules.

## 3. WhatsApp (official Cloud API only)

1. Verify the business in Meta Business Manager and add a number that is not used in the WhatsApp app.
2. Set `WA_PHONE_ID`, `WA_TOKEN`, `WA_APP_SECRET`, `WA_VERIFY_TOKEN`, `WA_NUMBER`.
   On the server `/root/hq-setup.sh whatsapp` asks for the app secret and token, saves them and connects the webhook.
3. Webhook URL: `<API_PUBLIC_URL>/api/public/whatsapp`, field `messages`.

From 1 October 2026 each number gets 1,000 free service messages a month; later
ones are charged. https://developers.facebook.com/documentation/business-messaging/whatsapp/pricing.md

What the bot does (`src/lib/waBot.js`):

- "Hi" or "menu" shows three buttons: List my property, Find a property, Other services.
- Find: asks buy/rent, city, type, BHK and budget, or takes them from one message, then shows homes with a photo and link.
- List: asks the details, takes photos in the chat, creates an account for a new number after Confirm, and sends the property for review.
- Spelling mistakes ("20 lack 1250sqfit", "bhopaal") are fixed by rules; what the rules cannot read goes to the AI. After photos the bot goes on by itself.
- Photos that do not show a property are taken out once; if sent again they are kept and flagged for staff.
- Free questions are answered by `src/lib/waBrain.js`: it uses the calculators, live listings, our blog and `src/lib/waKnowledge.js` (edit help texts and facts there). A figure or promise that is not in those sources is never sent. 40 AI answers a day per person.
- AI limits: Groq gives 8,000 tokens a minute and 100 requests a day per model, Gemini has its own free limit. When all are used up the bot still works with buttons, sums and help texts.
- Admin > Leads: one lead per person for buying/renting and one for selling, source "WhatsApp bot". "Interested" and "Visit" also give the lead to the owner or agent.
- The owner hears on WhatsApp when the listing is approved or sent back, if they wrote in the last 24 hours.

One full upload takes about 12 replies and a search about 7, so 1,000 replies are roughly 70 uploads. New chats
stop at 90% and all replies at 99% of the limit. Set `WA_MONTHLY_LIMIT` above 1000 only after adding a payment method at Meta.

## 4. Nearby places

Set `OVERPASS_URL` to a server that allows business use. The public
overpass-api.de server does not, so the code refuses it. Without it the
"What is nearby" part stays hidden. https://wiki.openstreetmap.org/wiki/Overpass_API

## 5. RERA

State RERA sites block automatic reading, so staff check by hand: Admin >
RERA numbers, open the state site, compare, and save the result. Listings show
"not checked yet" until then.

## 6. Decisions for the owner

- **Package prices and refund policy** (Admin > Packages & payments). With no price, the site shows "Contact us".
- **`UPI_ID` and `UPI_NAME`**, needed once a price is set. Match each payment reference with the bank before approving it.
- **`PACKAGES_LIVE`**: false keeps lead score, CSV and brochure questions free for sellers.
- **`AUTO_PUBLISH`**: false keeps staff review. The site says every listing is reviewed, so change that text before turning it on.
- **Privacy policy and refund terms**: have a lawyer read them.

## 7. Website build

`npm run build` in `homiqueguide-in` first copies the document reader into
`public/ocr`. Always use that command, not `npx next build`.
