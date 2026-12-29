// First version of the rules buyers see before they pay. Staff can change them
// in Admin > Packages and payments; an order keeps the text it was bought with.
export const REFUND_RULE = `Payments are final. We do not refund a package after payment, for example if you change your mind, sell or remove your property, or do not use the package.
We return money only if you were charged twice, the wrong amount was taken, or we could not start your package. Your rights under Indian consumer law stay the same.`;

export const REFUND_RULE_LEADS = `${REFUND_RULE}
If fewer leads than the minimum arrive by the end date, we keep sending leads at no extra cost until you have the minimum.`;

export const LEAD_RULES = {
  definition: "A person who asked about buying, selling or renting a property, gave a phone number and agreed to be contacted by a broker. A lead is an enquiry. It is not a promise of a deal.",
  delivery: "Leads appear in your dashboard during the package days, as they come in. They may not come every day or in equal numbers. We try to match your city and the type of property you deal in, but cannot promise it. Each lead goes to one broker only.",
  unused: "If you have fewer leads than the minimum on the end date, we keep sending leads at no extra cost until you reach it. There is no refund for leads that arrive late. Leads you do not call still count.",
  reportDays: 3,
  duplicateDays: 30,
};
