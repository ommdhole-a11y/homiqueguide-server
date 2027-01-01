// The sample contact details, questions and SEO template that src/seed.js puts
// in a new database. They are only examples for the admin panel, so the public
// UK and US sites never show them: nobody answers those phone numbers.
const CONTACT = new Set([
  "hello@homiqueguide.in",
  "hello@homiqueguide.co.uk",
  "hello@homiqueguide.com",
  "+91 98765 43210",
  "+44 20 7123 4567",
  "+1 (800) 555-0199",
  "Mumbai, Maharashtra",
  "London, United Kingdom",
  "1200 Market Street, Suite 400, San Francisco, CA 94103",
]);

const QUESTIONS = [
  ["What documents are required to buy a property in the UK?", "Typically you will need proof of identity, proof of address,"],
  ["Do you offer mortgage assistance in the US?", "Yes, we partner with licensed mortgage brokers"],
  ["Are rental agreements legally binding in the UK?", "Yes, Assured Shorthold Tenancy (AST) agreements"],
  ["Can foreign nationals invest in US real estate?", "Foreign nationals can purchase US real estate."],
  ["What fees should I expect when renting in the UK?", "Expect to pay a holding deposit, security deposit"],
];

export const withoutSample = (value) => (CONTACT.has(String(value || "").trim()) ? "" : value || "");
export const isSampleFaq = (row) => QUESTIONS.some(([q, start]) => row.question === q && String(row.answer).startsWith(start));
export const isSampleSeo = (row) => row.meta_title_template === "Properties for Sale in {{city}} | HomiqueGuide India";
