# Packages, payments and package leads

India only. The UK and US sites have none of this.

## Where things are

| Part | Address |
| --- | --- |
| Advertise page, packages, compare, how it works, FAQs, refund policy | homiqueguide.com `/advertise-with-us`, `/packages`, `/packages/<category>`, `/packages/compare`, `/how-it-works`, `/faqs`, `/refund-policy` |
| A broker's own page | homiqueguide.com `/dealers/<name>` (hidden from Google while it has no live listing) |
| Choose, pay, orders, receipts | Dashboard `/packages`, `/checkout`, `/orders`, `/orders/<id>` |
| Orders, refunds, package leads, prices, coupons, sales settings, figures | Admin `/packages` |

Server code: `src/lib/plans.js` (prices, sales checks), `payments.js` (payment companies), `commerce.js`
(orders, starting packages, leads, refunds), `invoicePdf.js`, `recommend.js`, and the routes
`routes/app/commerce.js`, `routes/adminCommerce.js`, `routes/publicCommerce.js`. Tables: migration 019 in
`migrations3.js`. Money is stored in whole paise.

## Before the first sale

First texts for points 2 and 3 are in `src/seed/packageRules.js` (migration 020): no refunds, and leads still missing at the
end date are sent later at no extra cost. GST is 0 on every package because the business is not registered. After
registration, save the GSTIN and set the GST percent on each package.

Nothing can be bought until every point is done. Admin > Packages and payments > Sales settings lists what is missing.

1. **Business details**: legal name, address, state. Add the GSTIN and SAC code if registered. Without a GSTIN
   the buyer gets a plain payment receipt with no tax, and packages with a GST rate cannot be sold.
2. **Lead rules**: what counts as a lead, how leads are delivered, what happens if the number is not reached.
   Brokers see these before paying, and each order keeps its own copy.
3. **Refund rule** on every priced package. `/refund-policy` shows them and is hidden from Google until they exist.
4. **WhatsApp alerts**: the broker packages promise them, but no code sends them. Tick the box only when the team
   sends them. After giving leads, the admin panel shows a link that opens WhatsApp with the message ready.
5. **A way to pay** (below).
6. **Owner packages** are for one property at ₹300 to ₹400 a day: 15 days ₹5,999, 1 month ₹10,999, 3 months ₹29,999,
   6 months ₹53,999. They are hidden until "Show on the website" is ticked on each. Posts, campaigns, videos and
   reports are done by the team.
   A UPI payment sends a mail to SALES_EMAIL (sales@). Compare the UTR with the bank before approving.
7. Tick **Sales are open**.

## Payment set-up

Keys go in the server's environment file, never in code or chat.

- **UPI by hand**: `UPI_ID`, `UPI_NAME`. The buyer pays, enters the reference, and staff approve it after
  finding the money in the bank.
- **Razorpay**: `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET`. In the Razorpay panel add
  the webhook `<API address>/api/public/payments/razorpay/webhook` with `payment.captured`, `payment.failed`,
  `order.paid`, `refund.processed` and `refund.failed`. Test keys (`rzp_test_`) work only on a local computer: the live
  server ignores them, because anybody could "pay" with a test card. Test and live mode each have their own webhook
  and secret. Razorpay switches a webhook off after 24 hours of failures and then sends a mail.
  Keep "customer pays the fee" off: the amount would no longer match the order. If the web server sends a Content-Security-Policy for the dashboard, allow `checkout.razorpay.com`
  and `api.razorpay.com`.
- `PAYMENTS_TEST=true` shows a pretend payment for local tests. It is ignored in production.

The order page asks Razorpay again after the window is closed, and the buyer can press "Check payment". The hourly
check finds anything still missing.

A package starts only after the server has confirmed the payment itself (payment company, signed webhook, or staff
for UPI). The same payment arriving twice starts one package. Wrong amounts and late or double payments land in
Admin > Orders > Needs attention.

## Package leads

Staff give leads from Admin > Active packages and leads. A lead goes to one broker only, and is skipped when it is a
repeat, already taken or over the package limit. After the end date, only leads missing from the minimum can be given. The staff member must confirm the person agreed to be contacted by
a broker. **The contact form says details are used only to answer the person, so call them first**, or change
the form and the privacy policy before relying on it. Brokers can report a wrong lead within the days set in the lead
rules; an accepted report does not count towards the package.

## Not built

- Repeating payments. Every package is one payment.
- Cashfree, PayU or others. `payments.js` has one shape for payment companies; only Razorpay, UPI and the test one exist.
- Razorpay has been tested only with simulated answers, never with a real key.
- Automatic WhatsApp alerts.
- Video and social posts, campaigns, priority support and team development are done by people. Admin >
  Promotions tracks those attached to a listing.

## Tests

`npm test` (the money rules are in `test/commerce.test.js`).

## Receipts

- `src/lib/invoicePdf.js` draws the PDF from the saved invoice. Fonts: `assets/fonts/dm-sans-*.ttf`, DM Sans with the rupee sign.
- `src/lib/receipt.js` sends it once, when an order becomes paid: by email to the billing address and the account, with the PDF.
- WhatsApp: only when the buyer ticked it at checkout and never after STOP. In an open chat the PDF goes free. Otherwise the
  `hg_receipt` message (utility, Meta must approve it) goes with a link, and only when staff allow paid receipts in
  Admin > WhatsApp. A receipt that could not go in 2 days expires. Nothing goes while `WA_TOKEN` is not set.
