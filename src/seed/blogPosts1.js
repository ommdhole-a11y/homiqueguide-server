// Starting blog articles (part 1). Added to the database once by migration 008;
// after that they are edited in the admin panel.
export const posts1 = [
  {
    category: "buying",
    slug: "first-time-home-buyer-checklist",
    title: "First-Time Home Buyer Checklist for India",
    excerpt: "A step-by-step checklist for first-time buyers: budget, home loan, RERA and legal checks, hidden costs and the documents to collect before you sign.",
    metaTitle: "First-Time Home Buyer Checklist India: 12 Steps Before You Buy",
    metaDescription: "Buying your first home in India? Follow this checklist on budget, home loan, RERA, title and approval checks, stamp duty and documents before you sign.",
    date: "2026-06-15",
    faqs: [
      { q: "What should a first-time home buyer check before booking a flat?", a: "Check the project's RERA registration, the seller's title documents, approvals such as the building plan and occupancy certificate, and your total budget including stamp duty and registration." },
      { q: "How much money do I need apart from the property price?", a: "Plan for the down payment plus stamp duty, registration, loan processing fees and legal charges. Together these extra costs often add several percent to the price." },
      { q: "Should I get a home loan pre-approval first?", a: "Yes. A pre-approval tells you how much the bank may lend, so you shortlist homes within budget and can close the deal faster." },
    ],
    content: `
<p>Buying your first home is exciting, and a little scary. It is likely the largest purchase you will ever make, and most of the money is borrowed. The good news: almost every costly mistake first-time buyers make can be avoided with a simple checklist. This guide walks you through each step in order, from setting a budget to collecting the keys.</p>

<h2>1. Work out what you can really afford</h2>
<p>Start with your monthly budget, not the price of a flat you like. A common rule is to keep all your EMIs, including car and personal loans, within about 40% of your take-home pay. If you earn ₹1,00,000 a month after tax and already pay ₹10,000 for a car loan, a home loan EMI of up to roughly ₹30,000 is comfortable.</p>
<p>Use our <a href="/calculators/home-buying-budget">home buying budget calculator</a> to turn your income and savings into a realistic price range, then check the monthly payment on the <a href="/calculators/home-loan-emi">home loan EMI calculator</a>.</p>
<h3>Keep an emergency fund</h3>
<p>Do not put every rupee into the down payment. Keep at least six months of expenses, including the new EMI, in a separate account. Job changes, medical bills and repairs do not wait for a convenient time.</p>

<h2>2. Know the full cost, not just the price</h2>
<p>The price on the listing is only part of what you pay. Budget for these as well:</p>
<ul>
<li><strong>Down payment:</strong> banks lend up to 75–90% of the property value depending on the loan size, so you pay at least 10–25% yourself.</li>
<li><strong>Stamp duty and registration:</strong> usually around 5–8% of the property value in total, depending on your state. Estimate it with the <a href="/calculators/stamp-duty">stamp duty calculator</a>.</li>
<li><strong>GST:</strong> charged on under-construction homes (5%, or 1% for affordable housing). Ready-to-move homes with an occupancy certificate have no GST.</li>
<li><strong>Loan processing and legal fees:</strong> often 0.25–1% of the loan, plus valuation and documentation charges.</li>
<li><strong>Other costs:</strong> society transfer charges, maintenance deposit, parking, interiors and moving.</li>
</ul>
<p>Most of these extra costs come from your savings, not the loan. Many buyers find the total adds 7–12% to the base price.</p>

<h2>3. Check your credit score and get loan pre-approval</h2>
<p>Your credit score affects both whether you get a loan and the rate you pay. A score of 750 or above usually gets better offers. Check your report for errors and pay off small dues before applying.</p>
<p>Then ask two or three lenders for a pre-approval. It tells you how much they may lend and makes you a stronger buyer when you negotiate. Compare the interest rate, processing fee, prepayment rules and how the rate is linked to the benchmark. Our guide to <a href="/blog/home-loans/home-loan-interest-rates-2026">home loan interest rates</a> explains what drives these numbers.</p>

<h2>4. Choose the location before the flat</h2>
<p>You can renovate a flat, but you cannot move it. Shortlist areas first, based on:</p>
<ul>
<li>Travel time to work and schools at peak hours</li>
<li>Water supply, power backup and drainage during the monsoon</li>
<li>Hospitals, markets and public transport nearby</li>
<li>Upcoming infrastructure such as metro lines, which can improve value over time</li>
</ul>
<p>Visit the area on a weekday evening and a weekend. Talk to residents and shopkeepers; they will tell you what brochures do not. Our <a href="/cities/pune">city guides</a> are a good starting point.</p>

<h2>5. Ready-to-move or under-construction?</h2>
<h3>Ready-to-move homes</h3>
<p>You see exactly what you are buying, move in quickly and pay no GST. Prices are usually higher, and you should check the building's age and maintenance.</p>
<h3>Under-construction homes</h3>
<p>Prices are often lower and payment is spread out, but there is a risk of delay. You may pay rent and EMI at the same time. Only consider projects registered under RERA, and check the builder's record of delivering on time.</p>

<h2>6. Verify RERA registration</h2>
<p>Every eligible residential project must be registered with the state's Real Estate Regulatory Authority. Search the project on your state RERA website and check:</p>
<ul>
<li>The registration number and validity</li>
<li>The promised completion date and any extensions</li>
<li>Approved plans, carpet area and the number of units</li>
<li>Complaints filed against the project or builder</li>
</ul>
<p>If something goes wrong later, RERA gives you a clear way to complain. Read <a href="/blog/rera/rera-complaint-process">how to file a RERA complaint</a> so you know your rights.</p>

<h2>7. Do the legal checks (hire a lawyer)</h2>
<p>A property lawyer's fee is small compared with the cost of a title problem. Ask them to check:</p>
<ul>
<li><strong>Title deed and chain of ownership</strong> for at least the last 30 years</li>
<li><strong>Encumbrance certificate</strong> to confirm there is no loan or legal claim on the property</li>
<li><strong>Approved building plan</strong> and that the flat matches it</li>
<li><strong>Commencement certificate</strong> for under-construction projects and <strong>occupancy certificate</strong> for ready homes</li>
<li><strong>Property tax receipts</strong> and society no-objection certificate for resale flats</li>
</ul>
<p>Your bank will also run its own legal and technical check before it releases the loan. That is a useful second opinion, not a replacement for your own lawyer.</p>

<h2>8. Inspect the home properly</h2>
<p>Look past fresh paint. Check for damp patches, cracks, water pressure, how doors and windows close, and whether the electrical points work. Measure the rooms: carpet area is what you can actually use, and it is the area RERA requires builders to state. For resale flats, ask how old the plumbing and wiring are.</p>

<h2>9. Negotiate with facts</h2>
<p>Compare recent prices of similar homes nearby. Use any delay, repair work or slow sales in the project as a reason to ask for a better price or free extras such as parking or clubhouse fees. Get every promise in writing; a verbal discount means nothing at registration.</p>

<h2>10. Read the agreement before you pay</h2>
<p>The agreement for sale should state the carpet area, price, payment schedule, possession date, penalty for delay, and what happens if either side cancels. Do not pay a large booking amount before you have read it. Under RERA rules, builders generally cannot take more than 10% of the cost before a written agreement is registered.</p>

<h2>11. Register the sale and pay stamp duty</h2>
<p>The sale deed must be registered at the sub-registrar's office, with stamp duty paid. If the property costs ₹50 lakh or more, the buyer must also deduct 1% TDS and deposit it with the tax department. Keep all original documents safe, and get the property mutated in your name in municipal records.</p>

<h2>12. Plan the move-in</h2>
<p>Transfer the electricity and water connections, register with the society, and update your address with your bank and on official records. Keep the home loan statement; you may need it for <a href="/blog/home-loan-finance/tax-benefits-home-loan">tax benefits on your home loan</a>.</p>

<h2>Quick checklist</h2>
<ol>
<li>Budget set, emergency fund kept aside</li>
<li>Full cost including stamp duty and fees estimated</li>
<li>Credit score checked, loan pre-approved</li>
<li>Location visited at different times</li>
<li>RERA registration verified</li>
<li>Title, encumbrance and approvals checked by a lawyer</li>
<li>Home inspected and carpet area measured</li>
<li>Agreement read before paying</li>
<li>Sale deed registered, TDS paid if applicable</li>
</ol>
<p>Ready to start looking? Browse <a href="/properties?tab=buy">verified homes for sale</a> and new projects on HomiqueGuide, and use the calculators to check every number before you commit.</p>
`,
  },
  {
    category: "renting",
    slug: "how-to-negotiate-rent",
    title: "How to Negotiate Rent in Indian Metro Cities",
    excerpt: "Practical, polite ways to negotiate a lower rent, a smaller deposit and better terms in Mumbai, Bengaluru, Pune, Delhi NCR and other big cities.",
    metaTitle: "How to Negotiate Rent in India: Tips for Tenants in Metro Cities",
    metaDescription: "Learn how to negotiate rent, security deposit and lease terms in Indian metro cities, with scripts, timing tips and what to put in the rent agreement.",
    date: "2026-05-28",
    faqs: [
      { q: "Can I negotiate rent in Indian cities?", a: "Yes. Rent is often negotiable, especially for longer agreements, when the flat has been empty for a while, or when you can move in quickly." },
      { q: "What else can I negotiate besides rent?", a: "You can ask for a lower security deposit, a longer lock-in at a fixed rent, repairs before moving in, or maintenance included in the rent." },
      { q: "What should the rent agreement include?", a: "The rent, deposit, notice period, lock-in, yearly increase, who pays maintenance and repairs, and the condition of the flat at move-in." },
    ],
    content: `
<p>In big Indian cities, rent can take a third or more of your salary. Yet many tenants accept the first number the owner or broker quotes. Most owners expect some negotiation, and a calm, well-prepared tenant can often save thousands of rupees a year, or get a smaller deposit and better terms. Here is how to do it.</p>

<h2>Know the market before you talk</h2>
<p>Negotiation starts with facts. Before you visit, look at listings for similar flats in the same society or lane: same BHK, similar floor, furnishing and age. Note the asking rents and how long the listings have been live. A flat that has been on the market for six weeks gives you more room than one listed yesterday.</p>
<p>Browse <a href="/properties?tab=rent">homes for rent</a> on HomiqueGuide to see current asking rents. Then add up the full cost of moving in with our <a href="/calculators/rent-cost">rent cost calculator</a>, which includes deposit, maintenance and brokerage.</p>

<h2>Timing matters</h2>
<h3>When owners are more flexible</h3>
<ul>
<li><strong>Flat empty for a while:</strong> every empty month is lost income for the owner.</li>
<li><strong>Off-season months:</strong> demand is often lower outside the typical job-change and admission seasons.</li>
<li><strong>End of the month:</strong> owners who want a tenant from the 1st may agree faster.</li>
</ul>
<h3>When you have less room</h3>
<p>Newly renovated flats, flats close to big offices or metro stations, and peak hiring months usually see more competition. You can still negotiate, but focus on terms rather than a big discount.</p>

<h2>Show that you are a good tenant</h2>
<p>For most owners, a reliable tenant matters as much as a slightly higher rent. Make it easy for them to trust you:</p>
<ul>
<li>Share your employment details or offer letter</li>
<li>Offer references from your previous landlord</li>
<li>Be ready for police verification, which many cities require</li>
<li>Mention that you plan to stay for two years or more</li>
</ul>
<p>A family or working professional with stable income and a long stay plan is exactly what many owners want. Say so.</p>

<h2>What you can negotiate (it is not only rent)</h2>
<h3>Monthly rent</h3>
<p>Ask for a specific number, not "a little less". Back it up: "Similar 2 BHK flats in this society are listed at ₹28,000. Would you consider ₹27,000 for a two-year stay?" A small, reasoned request is more likely to succeed than a large one.</p>
<h3>Security deposit</h3>
<p>Deposits vary widely, from two months' rent in many cities to much more in some markets such as Bengaluru. A lower deposit frees up your cash. The Model Tenancy Act suggests a cap of two months' rent for homes, but it applies only where states have adopted it, so treat it as a talking point rather than a rule.</p>
<h3>Lock-in and yearly increase</h3>
<p>Most agreements raise rent by around 5–10% each year. Ask for a fixed rent for two years in exchange for a longer lock-in. This gives the owner security and protects you from a sudden jump.</p>
<h3>Maintenance and repairs</h3>
<p>Ask whether society maintenance is included. Request repairs before you move in: leaking taps, broken fittings, painting, or pest control. It is much easier to agree on these before you sign than after.</p>
<h3>Furnishing</h3>
<p>If the flat is semi-furnished, ask for appliances you need, such as a fridge or washing machine, in place of a rent cut.</p>

<h2>How to ask, politely and clearly</h2>
<ol>
<li><strong>Appreciate the home first.</strong> Owners respond better when they feel you value their property.</li>
<li><strong>Give one clear number with a reason.</strong> Market rents, a long stay or quick move-in are good reasons.</li>
<li><strong>Offer something in return.</strong> Advance rent for a month, a longer lock-in or a flexible move-in date.</li>
<li><strong>Stay calm if they say no.</strong> Ask, "What is the best you can do?" and leave room for a middle ground.</li>
<li><strong>Know your walk-away point.</strong> If the total cost does not fit your budget, thank them and move on.</li>
</ol>

<h2>Working with brokers</h2>
<p>Brokerage is often 15 days' to one month's rent. You can ask the broker to negotiate on your behalf, or ask for a lower fee if you found the property yourself. Before paying, confirm in writing what the brokerage covers, such as help with the agreement and police verification. Listings posted directly by owners on HomiqueGuide can help you avoid brokerage altogether.</p>

<h2>Put everything in the rent agreement</h2>
<p>A good negotiation is worth nothing if it is not written down. The agreement should include:</p>
<ul>
<li>Monthly rent and the date it is due</li>
<li>Security deposit amount and when it will be returned</li>
<li>Lock-in period and notice period for both sides</li>
<li>Yearly increase in rent</li>
<li>Who pays maintenance, electricity, water and repairs</li>
<li>A list of furniture and appliances, with their condition</li>
</ul>
<p>Many agreements are made for 11 months; longer leases generally need to be registered. Pay stamp duty on the agreement as your state requires, and take dated photos of the flat on the day you move in. They help you get your full deposit back later.</p>

<h2>Red flags to watch for</h2>
<ul>
<li>An owner who asks for a large token amount before showing the flat</li>
<li>Pressure to pay in cash with no receipt</li>
<li>Refusal to sign a written agreement</li>
<li>Someone other than the owner collecting rent without written authority</li>
</ul>
<p>Never transfer money for a flat you have not seen in person. Read our <a href="/safety-guide">safety guide</a> for more on avoiding rental scams.</p>

<h2>Is renting or buying better for you?</h2>
<p>If you plan to stay in one city for many years, compare your rent with the EMI on a similar home. The <a href="/calculators/home-loan-emi">home loan EMI calculator</a> and our <a href="/blog/buying/first-time-home-buyer-checklist">first-time home buyer checklist</a> will help you decide when buying makes sense.</p>

<h2>Key takeaways</h2>
<ul>
<li>Research similar rents so your request is based on facts.</li>
<li>Negotiate the deposit, lock-in, yearly increase and repairs, not just the rent.</li>
<li>Present yourself as a reliable, long-term tenant.</li>
<li>Get every agreed point written into the rent agreement.</li>
</ul>
`,
  },
  {
    category: "selling",
    slug: "pricing-your-home-right",
    title: "Pricing Your Home Right: A Seller's Guide",
    excerpt: "How to set the right asking price for your flat or house in India: comparable sales, circle rates, condition, timing and room for negotiation.",
    metaTitle: "How to Price Your Home for Sale in India: A Seller's Guide",
    metaDescription: "Set the right asking price for your property in India. Use comparable sales, circle rates and condition, avoid overpricing, and plan for taxes and TDS.",
    date: "2026-05-10",
    faqs: [
      { q: "How do I find the right price for my home?", a: "Compare recent sale prices of similar homes nearby, adjust for floor, age, condition and amenities, and check the government guidance (circle) rate for your area." },
      { q: "What happens if I overprice my property?", a: "Overpriced homes get fewer enquiries and stay listed longer, which often leads to a lower final price than a fair asking price would have fetched." },
      { q: "Should I leave room for negotiation?", a: "Yes. Most buyers negotiate, so set an asking price slightly above the lowest price you are willing to accept." },
    ],
    content: `
<p>Price is the single biggest factor in how quickly your home sells, and for how much. Ask too much and serious buyers scroll past; your listing goes stale and you end up cutting the price anyway. Ask too little and you leave money on the table. This guide shows you how to find a fair, confident asking price for your flat or house in India.</p>

<h2>Why the right price matters so much</h2>
<p>Most buyer interest comes in the first few weeks after a listing goes live. If the price is right, that early interest turns into visits and offers. If it is too high, buyers compare it with similar homes and move on. Later price cuts often make buyers wonder what is wrong with the property, which weakens your position.</p>

<h2>Step 1: Study comparable sales</h2>
<p>The best guide to your home's value is what similar homes nearby have actually sold for, not what owners are asking. Look for homes that match yours on:</p>
<ul>
<li>Location: same society, or the same micro-market</li>
<li>Size: carpet area and number of bedrooms</li>
<li>Age and condition of the building</li>
<li>Floor, view, facing and parking</li>
</ul>
<p>Speak to two or three local agents and ask about recent deals. Check listings on <a href="/properties?tab=buy">HomiqueGuide</a> to see what buyers are being offered right now. Your price needs to look sensible next to those options.</p>

<h2>Step 2: Check the circle rate</h2>
<p>Every state sets a government guidance value, often called the circle rate or ready reckoner rate, for each area. Stamp duty is charged on the higher of the sale price and this rate. Selling well below the circle rate can create tax issues for both buyer and seller, so know this number before you fix your price. You can estimate the buyer's stamp duty with our <a href="/calculators/stamp-duty">stamp duty calculator</a>.</p>

<h2>Step 3: Adjust for what makes your home different</h2>
<h3>Things that add value</h3>
<ul>
<li>Good natural light, ventilation and a pleasant view</li>
<li>Recent renovation of kitchen or bathrooms</li>
<li>Covered parking, power backup and lift</li>
<li>Well-run society with clear records and low pending dues</li>
<li>Walking distance to a metro station, school or market</li>
</ul>
<h3>Things that reduce value</h3>
<ul>
<li>Seepage, cracks or old wiring and plumbing</li>
<li>Very high or ground floor without a lift or with security concerns</li>
<li>Pending society dues, disputes or missing documents</li>
<li>Busy main road noise</li>
</ul>
<p>Be honest. Buyers and their agents will notice every issue during the visit.</p>

<h2>Step 4: Read the market</h2>
<p>In an active market with few homes for sale, you can price near the top of the range. When many similar flats are listed and sales are slow, a sharper price stands out. Watch how long similar listings stay live: if they sit for months, buyers have plenty of choice.</p>
<p>Home loan rates also affect demand. When rates fall, more buyers can afford a given EMI. Our article on <a href="/blog/home-loans/home-loan-interest-rates-2026">home loan interest rates</a> explains how rates influence buying power.</p>

<h2>Step 5: Set an asking price with room to negotiate</h2>
<p>Almost every buyer in India negotiates. Decide your lowest acceptable price first, then set the asking price a little above it, usually a few percent. This lets the buyer feel they won something while you still reach your target.</p>
<p>Price points matter too. Many buyers search with filters such as "under ₹1 crore". A home listed at ₹1.02 crore may never appear in those searches, while ₹99 lakh will.</p>

<h2>Step 6: Present the home well</h2>
<p>Good presentation helps you get closer to your asking price:</p>
<ul>
<li>Fix small repairs: dripping taps, broken switches, loose handles</li>
<li>Repaint if walls are stained or dark</li>
<li>Declutter and clean thoroughly before photos and visits</li>
<li>Take bright, wide photos in daylight, including the view and building</li>
</ul>
<p>When you <a href="/post-property">list your property for free</a> on HomiqueGuide, add clear photos, the correct carpet area and honest details. Complete listings get more serious enquiries.</p>

<h2>Step 7: Keep your documents ready</h2>
<p>A buyer's bank will check the papers before it releases the loan. Delays here can make a buyer walk away. Keep ready:</p>
<ul>
<li>Sale deed and previous chain documents</li>
<li>Approved plan and occupancy certificate</li>
<li>Latest property tax and utility receipts</li>
<li>Society share certificate and no-objection certificate</li>
<li>Loan closure letter if your home loan is paid off, or the lender's details if it is not</li>
</ul>

<h2>Step 8: Plan for taxes</h2>
<p>If you sell within 24 months of buying, the profit is a short-term capital gain and is taxed at your income tax slab rate. After 24 months, it is a long-term capital gain with its own rate. The rules changed in 2024, so check the current rates and options with a tax adviser before you set your minimum price.</p>
<p>You may be able to save tax on long-term gains by reinvesting in another residential home within the allowed time, under Section 54. Also note that if the sale price is ₹50 lakh or more, the buyer deducts 1% TDS and pays you the rest.</p>

<h2>Common pricing mistakes</h2>
<ul>
<li><strong>Pricing by emotion:</strong> your memories do not add market value.</li>
<li><strong>Adding renovation cost in full:</strong> buyers rarely pay rupee for rupee for interiors.</li>
<li><strong>Copying the highest listing nearby:</strong> asking prices are not sale prices.</li>
<li><strong>Waiting too long to adjust:</strong> if you get visits but no offers after a few weeks, your price is likely high.</li>
</ul>

<h2>When to review your price</h2>
<p>Track enquiries and visits. Plenty of enquiries but few visits suggests the photos or details need work. Plenty of visits but no offers suggests the price is too high for what buyers see. Adjust once, clearly, rather than in many small cuts.</p>

<h2>Key takeaways</h2>
<ul>
<li>Base your price on actual sales of similar homes, not on asking prices.</li>
<li>Know the circle rate and the taxes that apply to your sale.</li>
<li>Leave modest room for negotiation and use sensible price points.</li>
<li>Present the home well and keep documents ready to close fast.</li>
</ul>
<p>Thinking of buying your next home after the sale? Our <a href="/blog/buying/first-time-home-buyer-checklist">home buyer checklist</a> and <a href="/calculators/home-loan-emi">EMI calculator</a> will help you plan both steps together.</p>
`,
  },
  {
    category: "home-loans",
    slug: "home-loan-interest-rates-2026",
    title: "Home Loan Interest Rates in 2026: What to Expect",
    excerpt: "What decides your home loan rate, how the RBI repo rate affects your EMI, fixed vs floating rates, and practical ways to get a lower rate.",
    metaTitle: "Home Loan Interest Rates 2026 India: What Decides Your Rate",
    metaDescription: "Understand home loan interest rates in India: repo-linked rates, credit score, LTV, fixed vs floating, and how to lower your rate and EMI in 2026.",
    date: "2026-04-22",
    faqs: [
      { q: "What decides my home loan interest rate?", a: "The lender's benchmark rate (often linked to the RBI repo rate), your credit score, income, loan amount and the loan-to-value ratio." },
      { q: "Fixed or floating rate: which is better?", a: "Floating rates move with the benchmark and usually start lower; fixed rates give a steady EMI but are often higher. Many borrowers in India choose floating rates." },
      { q: "How can I get a lower home loan rate?", a: "Keep a strong credit score, pay a larger down payment, compare several lenders and ask your current lender for a rate review." },
    ],
    content: `
<p>Your home loan interest rate decides how much you pay every month and, over 20 years, how much the home really costs you. A difference of just 0.5% can change your total interest by lakhs of rupees. This guide explains how home loan rates work in India, what moves them, and what you can do to get a better deal in 2026.</p>
<p>We do not predict exact rates, because they depend on RBI policy and each lender. Instead, this guide helps you understand the numbers any lender offers you.</p>

<h2>How home loan rates are set in India</h2>
<h3>The external benchmark</h3>
<p>Since 2019, banks have linked new floating-rate home loans to an external benchmark, most often the RBI repo rate. Your rate is the benchmark plus a margin (often called the spread). For example, if the repo rate is 6% and the bank's spread for you is 2.5%, your rate is 8.5%.</p>
<h3>Why the repo rate matters</h3>
<p>The RBI's Monetary Policy Committee reviews the repo rate several times a year. When it cuts the rate, repo-linked home loan rates usually fall after the bank's next reset. When it raises the rate, your EMI or tenure goes up. Housing finance companies may use their own benchmarks, but they tend to move in the same direction over time.</p>

<h2>What decides the rate you get</h2>
<ul>
<li><strong>Credit score:</strong> borrowers with scores of 750 or more usually get the lowest spreads.</li>
<li><strong>Loan-to-value (LTV):</strong> a bigger down payment means lower risk for the lender, which can mean a better rate.</li>
<li><strong>Income and job stability:</strong> salaried employees of well-known companies often get better offers.</li>
<li><strong>Loan amount:</strong> some lenders price small and large loans differently.</li>
<li><strong>Special schemes:</strong> some lenders offer slightly lower rates for women borrowers or co-borrowers.</li>
</ul>

<h2>Fixed vs floating rates</h2>
<h3>Floating rate</h3>
<p>The rate moves with the benchmark. It usually starts lower than a fixed rate, and individuals generally pay no penalty for prepaying a floating-rate home loan. Most home loans in India are floating.</p>
<h3>Fixed rate</h3>
<p>The EMI stays the same for a set period, which helps with budgeting. Fixed rates are usually higher, and many "fixed" loans become floating after a few years. Read the terms carefully.</p>
<h3>Which should you choose?</h3>
<p>If you expect rates to stay steady or fall and you want the flexibility to prepay, floating is usually the better choice. If a steady EMI matters more to you than the lowest rate, consider a fixed period, but compare the total cost.</p>

<h2>How a small rate difference adds up</h2>
<p>Take a ₹50 lakh loan for 20 years:</p>
<ul>
<li>At 8.5%, the EMI is about ₹43,391 and total interest is about ₹54 lakh.</li>
<li>At 9.0%, the EMI is about ₹44,986 and total interest is about ₹58 lakh.</li>
</ul>
<p>That 0.5% difference costs roughly ₹4 lakh over the loan. Try your own numbers on the <a href="/calculators/home-loan-emi">home loan EMI calculator</a>.</p>

<h2>What happens to your loan when rates change</h2>
<p>When the benchmark moves, lenders usually change your tenure first and keep the EMI the same. That can quietly add years to your loan when rates rise. You can ask the lender to change the EMI instead, or to choose a mix. Check your loan statement once a year so tenure does not grow without you noticing.</p>

<h2>How to get a lower home loan rate</h2>
<h3>Before you take the loan</h3>
<ol>
<li><strong>Improve your credit score:</strong> pay all dues on time and keep credit card use low.</li>
<li><strong>Increase your down payment:</strong> a lower LTV can unlock a better spread.</li>
<li><strong>Add a co-borrower:</strong> a spouse with steady income can improve eligibility.</li>
<li><strong>Compare at least three lenders:</strong> look at the rate, processing fee, and reset dates.</li>
</ol>
<h3>After you have the loan</h3>
<ol>
<li><strong>Ask for a rate review:</strong> if your spread is high, your lender may lower it for a small conversion fee.</li>
<li><strong>Consider a balance transfer:</strong> moving the loan to another lender can make sense if the saving is large and you have many years left. Count all fees first.</li>
<li><strong>Prepay when you can:</strong> even one extra EMI a year reduces interest and tenure significantly.</li>
</ol>

<h2>Other costs to compare</h2>
<p>The rate is not the only cost. Compare:</p>
<ul>
<li>Processing fee, often 0.25–1% of the loan plus GST</li>
<li>Legal and valuation charges</li>
<li>Conversion fees for switching to a lower rate</li>
<li>Insurance that the lender may suggest; it is usually optional, so compare before buying</li>
</ul>

<h2>How much loan can you get?</h2>
<p>RBI rules let banks lend up to 90% of the property value for loans up to ₹30 lakh, 80% for ₹30–75 lakh, and 75% above ₹75 lakh. Your income and existing EMIs then decide the final amount. Lenders usually want all your EMIs to stay within about 40–50% of your monthly income.</p>

<h2>Don't forget the tax benefit</h2>
<p>Under the old tax regime, you can claim deductions on principal and interest, which lowers the effective cost of the loan. Read our guide on <a href="/blog/home-loan-finance/tax-benefits-home-loan">tax benefits on home loans</a> to see what applies to you.</p>

<h2>Key takeaways</h2>
<ul>
<li>Most new home loans are linked to the RBI repo rate plus a spread.</li>
<li>Your credit score and down payment strongly affect your spread.</li>
<li>Small rate differences make a big difference over 20 years.</li>
<li>Review your rate every year and prepay when you can.</li>
</ul>
<p>Planning your purchase? Start with the <a href="/blog/buying/first-time-home-buyer-checklist">first-time home buyer checklist</a> and browse <a href="/properties?tab=buy">homes for sale</a> within your budget.</p>
`,
  },
];
