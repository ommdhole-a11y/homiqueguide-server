// Starting packages. Broker packages are the confirmed ones and are shown.
// Owner prices are for one property, about 300 to 400 rupees a day (the owner's
// decision, 30 Dec 2026). They stay hidden until staff switch them on.
const BROKER = ["CRM access", "WhatsApp lead alerts", "Lead management system", "Follow-up tracker", "Unlimited property uploading", "Project performance dashboard", "Personalised landing page", "Team development support", "Marketing material (post)"];
const VIDEO = "Marketing material (video)";
const agent = { ai_lead_score: true, crm_export: true, landing_page: true };
const FREE = ["Standard property listing", "Property photos, description and details", "Basic enquiry access", "Basic listing management"];

export const PACKAGES = [
  { code: "owner_free", audience: "owner", name: "Free Listing", description: "Everything you need to list one property.", price: 0, days: 365, features: FREE, active: true },
  { code: "owner_featured", audience: "owner", name: "Featured 15 Days", description: "A quick start for one property.", price: 5999, days: 15, features: ["Everything in Free Listing", "Featured label on your property", "Shown before normal listings in search", "Photos and description checked by our team", "Views and enquiries in your dashboard", "2 social media posts"], entitlements: { promotions: ["featured", "badge", "social"] } },
  { code: "owner_premium", audience: "owner", name: "Premium 1 Month", description: "A full month of steady promotion.", price: 10999, days: 30, popular: true, features: ["Everything in Featured 15 Days", "4 social media posts", "1 promotional campaign", "Monthly report from our team", "Priority support"], entitlements: { promotions: ["featured", "badge", "priority", "campaign", "social"] } },
  { code: "owner_boost", audience: "owner", name: "Power 3 Months", description: "For a property that needs more time and reach.", price: 29999, days: 90, features: ["Everything in Premium 1 Month", "10 social media posts", "2 promotional campaigns", "1 property video", "One contact person from our team"], entitlements: { promotions: ["featured", "badge", "priority", "campaign", "social"] } },
  { code: "owner_complete", audience: "owner", name: "Complete 6 Months", description: "The lowest price per day, for high-value property.", price: 53999, days: 180, features: ["Everything in Power 3 Months", "20 social media posts", "4 promotional campaigns", "2 property videos", "Monthly review call"], entitlements: { promotions: ["featured", "badge", "priority", "campaign", "social"] } },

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

// Builder packages (migration 021). They replace the four quote-only ones above.
// Posts, videos, campaigns, page set-up and reports are done by our team.
// No number of leads is promised.
const TOOLS = ["Company page with all your projects", "Buyer enquiry CRM with lead score", "Answers from your brochure on the project page", "Enquiry download for Excel", "Monthly report of views and enquiries"];
const build = (n) => ({ featured_count: n, landing_page: true, project_qa: true, ai_lead_score: true, crm_export: true });
export const BUILDER_PACKAGES = [
  { code: "builder_launch", name: "Project Launch", description: "One project, presented properly from day one.", price: 14999, days: 60, features: ["1 project featured in search", "1 project page set up by our team", "4 social media posts", ...TOOLS], entitlements: build(1) },
  { code: "builder_growth", name: "Project Growth", description: "Three months of steady promotion for active projects.", price: 29999, days: 90, popular: true, features: ["3 projects featured in search", "3 project pages set up by our team", "10 social media posts", "1 project video", "1 promotional campaign", ...TOOLS, "Priority support"], entitlements: build(3) },
  { code: "builder_elite", name: "Builder Elite", description: "Six months for a company with many projects.", price: 59999, days: 180, features: ["10 projects featured in search", "10 project pages set up by our team", "24 social media posts", "3 project videos", "3 promotional campaigns", ...TOOLS, "Priority support", "One contact person for your company", "Monthly review call"], entitlements: build(10) },
];
