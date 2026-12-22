// Home-buying arithmetic. Pure functions, no AI: the assistant and the site
// only explain these numbers. homiqueguide-in/src/lib/propertyMath.js is a copy.

const r0 = (n) => Math.round(n);

export function emi(principal, annualRate, years) {
  const n = years * 12;
  const r = annualRate / 1200;
  if (!(principal > 0) || !(n > 0)) return 0;
  if (!r) return principal / n;
  const f = Math.pow(1 + r, n);
  return (principal * r * f) / (f - 1);
}

export function loanForEmi(monthly, annualRate, years) {
  const n = years * 12;
  const r = annualRate / 1200;
  if (!(monthly > 0) || !(n > 0)) return 0;
  if (!r) return monthly * n;
  const f = Math.pow(1 + r, n);
  return (monthly * (f - 1)) / (r * f);
}

// place: a city, a state, or a sentence that names one.
export function regionForCity(config, place) {
  const c = String(place || "").trim().toLowerCase();
  if (!c) return null;
  const exact = config.regions.find((r) => r.cities.includes(c) || r.state === c);
  if (exact) return exact;
  // The longest name wins: "navi mumbai" before "mumbai". Short city names are
  // also ordinary words ("puri"), so in a sentence only longer ones count.
  const names = config.regions.flatMap((r) => [...(r.state ? [[r.state, r]] : []), ...r.cities.filter((x) => x.length > 4 || x === "pune").map((x) => [x, r])]).sort((a, b) => b[0].length - a[0].length);
  return names.find(([n]) => new RegExp(`(^|[^a-z])${n}($|[^a-z])`).test(c))?.[1] || null;
}

// buyer: male | female | joint
export function stampDuty(region, value, buyer = "male") {
  let pct;
  const slabs = (buyer === "female" && region.femaleSlabs) || (buyer === "joint" && region.jointSlabs) || region.slabs;
  if (slabs) pct = slabs.find(([upTo]) => upTo == null || value <= upTo)[1];
  else if (buyer === "female" && (!region.femaleUpTo || value <= region.femaleUpTo)) pct = region.female;
  else pct = buyer === "joint" ? region.joint ?? region.male : region.male;
  const duty = (value * pct) / 100;
  const surcharge = (duty * (region.dutySurchargePct || 0)) / 100;
  const extra = (value * (region.extra || 0)) / 100;
  const regPct = (buyer === "female" ? region.registrationFemale : buyer === "joint" ? region.registrationJoint : null) ?? region.registration;
  const registration = Math.min((value * regPct) / 100, region.registrationCap || Infinity);
  return { pct, duty: r0(duty), surcharge: r0(surcharge), extra: r0(extra), registration: r0(registration), total: r0(duty + surcharge + extra + registration) };
}

// GST applies only to homes without an occupancy certificate: 1% for affordable
// homes (up to 45 lakh and the size limit), otherwise 5%, no input credit.
export function totalCost({ price, region, buyer = "male", underConstruction = false, affordable = false, brokeragePct = 0, interiors = 0, other = 0 }) {
  const stamp = stampDuty(region, price, buyer);
  const gst = underConstruction ? r0((price * (affordable && price <= 4500000 ? 1 : 5)) / 100) : 0;
  const brokerage = r0((price * brokeragePct) / 100);
  const total = r0(price + stamp.total + gst + brokerage + interiors + other);
  return { price, stamp, gst, brokerage, interiors, other, total, extra: total - price };
}

// RBI limits on loan to value: 90% up to 30 lakh, 80% up to 75 lakh, then 75%.
export function maxLoanForPrice(price) {
  return r0(Math.max(Math.min(price * 0.9, 3000000), Math.min(price * 0.8, 7500000), price * 0.75));
}

export function loanEligibility({ income, existingEmi = 0, rate, years, foir = 50 }) {
  const maxEmi = Math.max(0, (income * foir) / 100 - existingEmi);
  return { maxEmi: r0(maxEmi), loan: r0(loanForEmi(maxEmi, rate, years)) };
}

// Net cost of each choice after `horizon` years. Buying counts the down payment,
// costs and EMIs less what the home would leave after clearing the loan. Renting
// counts rent less the gain from investing the same upfront money and any
// monthly difference.
export function rentVsBuy({ price, upfrontCosts, downPayment, rate, years, rent, rentRise = 5, appreciation = 5, investReturn = 8, maintenance = 0, horizon = 10 }) {
  const loan = Math.max(0, price - downPayment);
  const m = emi(loan, rate, years);
  const r = rate / 1200;
  const ir = Math.pow(1 + investReturn / 100, 1 / 12) - 1;
  let bal = loan;
  let rentNow = rent;
  let renterPot = downPayment + upfrontCosts;
  let buyerPot = 0;
  let rentPaid = 0;
  let buyPaid = downPayment + upfrontCosts;
  for (let i = 1; i <= horizon * 12; i++) {
    const pay = bal > 0.5 ? Math.min(m, bal * (1 + r)) : 0;
    bal = Math.max(0, bal * (1 + r) - pay);
    const own = pay + maintenance;
    buyPaid += own;
    rentPaid += rentNow;
    renterPot = renterPot * (1 + ir) + Math.max(0, own - rentNow);
    buyerPot = buyerPot * (1 + ir) + Math.max(0, rentNow - own);
    if (i % 12 === 0) rentNow *= 1 + rentRise / 100;
  }
  const homeValue = price * Math.pow(1 + appreciation / 100, horizon);
  const buyWealth = homeValue - bal + buyerPot;
  return {
    emi: r0(m), loan: r0(loan), rentPaid: r0(rentPaid), buyPaid: r0(buyPaid), homeValue: r0(homeValue), loanLeft: r0(bal),
    buyWealth: r0(buyWealth), rentWealth: r0(renterPot), better: buyWealth >= renterPot ? "buy" : "rent", difference: r0(Math.abs(buyWealth - renterPot)),
  };
}

// Where to open and where to stop, from the area's median. Never invents a
// number: returns null without enough local data.
export function offerRange({ price, area, medianSqft }) {
  if (!(price > 0) || !(area > 0) || !(medianSqft > 0)) return null;
  const fair = medianSqft * area;
  const step = (n) => Math.round(n / 10000) * 10000;
  const high = Math.min(price, fair * 1.03);
  const low = Math.min(price * 0.97, fair * 0.93);
  return { fair: step(fair), low: step(Math.min(low, high)), high: step(high), diffPct: Math.round(((price - fair) / fair) * 1000) / 10 };
}
