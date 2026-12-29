// Starting packages. Broker packages are the confirmed ones and are shown.
// Owner prices are proposals and partner tiers are undecided, so both stay
// hidden until staff switch them on in the admin panel.
const BROKER = ["CRM access", "WhatsApp lead alerts", "Lead management system", "Follow-up tracker", "Unlimited property uploading", "Project performance dashboard", "Personalised landing page", "Team development support", "Marketing material (post)"];
const VIDEO = "Marketing material (video)";
const agent = { ai_lead_score: true, crm_export: true, landing_page: true };
const FREE = ["Standard property listing", "Property photos, description and details", "Basic enquiry access", "Basic listing management"];

export const PACKAGES = [
  { code: "owner_free", audience: "owner", name: "Free Listing", description: "Everything you need to list one property.", price: 0, days: 365, features: FREE, active: true },
  { code: "owner_featured", audience: "owner", name: "Featured Property", description: "A featured place for one week.", price: 499, days: 7, features: ["Everything in Free Listing", "Featured property badge", "Improved promotional placement", "Enhanced listing presentation", "Enquiry tracking"], entitlements: { promotions: ["featured", "badge"] } },
  { code: "owner_premium", audience: "owner", name: "Premium Promotion", description: "A full month of extra visibility.", price: 999, days: 30, popular: true, features: ["Everything in Featured Property", "Additional promotional visibility", "Enhanced enquiry management", "Performance reporting", "Promotional support"], entitlements: { promotions: ["featured", "badge", "priority"] } },
  { code: "owner_boost", audience: "owner", name: "Fast Sale / Rent Boost", description: "For owners who want to close soon.", price: 1499, days: 30, features: ["Everything in Premium Promotion", "Additional promotional campaign", "Priority campaign review", "Dedicated promotion support", "Campaign performance tracking"], entitlements: { promotions: ["featured", "badge", "priority", "campaign"] } },

  { code: "agent_starter_plan", audience: "agent", name: "Starter", description: "For a broker who is just getting started.", price: 3999, days: 30, leadMin: 20, leadMax: 25, features: BROKER, entitlements: agent, active: true },
  { code: "agent_growth", audience: "agent", name: "Growth", description: "For a steady flow of enquiries.", price: 9999, days: 30, leadMin: 40, popular: true, features: BROKER, entitlements: agent, active: true },
  { code: "agent_premium", audience: "agent", name: "Premium", description: "Two months, with video marketing.", price: 24999, days: 60, leadMin: 90, features: [...BROKER, VIDEO], entitlements: agent, active: true },
  { code: "agent_elite", audience: "agent", name: "Elite Performance", description: "For larger brokerages.", price: 49999, days: 60, leadMin: 180, leadMax: 200, features: [...BROKER, VIDEO], entitlements: agent, active: true },

  { code: "dev_starter", audience: "developer", name: "Project Starter", description: "One project, presented properly.", days: 30, features: ["Project listing and landing page", "Gallery and floor plans", "Project enquiry management"], entitlements: { project_qa: true }, active: true },
  { code: "dev_growth", audience: "developer", name: "Project Growth", description: "More reach for an active project.", days: 30, popular: true, features: ["Everything in Project Starter", "Buyer lead management", "Marketing material", "Project analytics"], entitlements: { project_qa: true, ai_lead_score: true }, active: true },
  { code: "dev_premium", audience: "developer", name: "Project Premium", description: "Several projects with campaigns.", days: 60, features: ["Everything in Project Growth", "Campaign management", "Multiple project management", "Team access"], entitlements: { project_qa: true, ai_lead_score: true, crm_export: true }, active: true },
  { code: "dev_enterprise", audience: "developer", name: "Enterprise", description: "Built around your sales plan.", days: 90, features: ["Everything in Project Premium", "Custom scope", "Dedicated support"], entitlements: { project_qa: true, ai_lead_score: true, crm_export: true }, active: true },

  { code: "partner_free", audience: "partner", name: "Free Partner Registration", description: "Apply and join the network.", price: 0, days: 365, features: ["Partner profile", "Referral link after approval", "Partner dashboard", "Referral tracking"], active: true },
  { code: "partner_verified", audience: "partner", name: "Verified Partner", description: "Business verification.", days: 365, features: ["Everything in Free Registration", "Business verification", "Commission tracking"] },
  { code: "partner_growth", audience: "partner", name: "Growth Partner", description: "For active partners.", days: 365, features: ["Everything in Verified Partner", "Business reports", "Training support"] },
  { code: "partner_premium", audience: "partner", name: "Premium Partnership", description: "For established businesses.", days: 365, features: ["Everything in Growth Partner", "Priority support"] },
];
