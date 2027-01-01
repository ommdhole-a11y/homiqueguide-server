import "dotenv/config";
import crypto from "crypto";
import bcrypt from "bcryptjs";
import { nanoid } from "nanoid";
import db from "./db.js";

const properties = [
  {
    title: "Luxury 3BHK in Bandra West",
    location: "Mumbai, Maharashtra",
    city: "Mumbai",
    price: 45000000,
    type: "Apartment",
    status: "Active",
    region: "India",
    slug: "luxury-3bhk-bandra-west-mumbai",
    metaTitle: "Luxury 3BHK Apartment in Bandra West, Mumbai | HomiqueGuide",
    metaDescription:
      "Discover a premium 3BHK apartment in Bandra West with sea views, modern amenities, and excellent connectivity.",
    description:
      "Spacious 3BHK apartment featuring panoramic sea views, modular kitchen, and access to premium club facilities.",
    area: 1450,
    bedrooms: 3,
    bathrooms: 3,
    amenities: ["Sea View", "Clubhouse", "Gym", "Parking"],
  },
  {
    title: "Victorian Terrace House",
    location: "Notting Hill, London",
    city: "London",
    price: 1250000,
    type: "House",
    status: "Active",
    region: "UK",
    slug: "victorian-terrace-notting-hill-london",
    metaTitle: "Victorian Terrace House in Notting Hill | HomiqueGuide UK",
    metaDescription:
      "Elegant Victorian terrace house in Notting Hill with period features and a private garden.",
    description:
      "Beautifully restored Victorian terrace with original fireplaces, high ceilings, and a landscaped rear garden.",
    area: 1800,
    bedrooms: 4,
    bathrooms: 2,
    amenities: ["Garden", "Period Features", "Near Tube"],
  },
  {
    title: "Modern Downtown Loft",
    location: "Manhattan, New York",
    city: "New York",
    price: 2100000,
    type: "Apartment",
    status: "Pending",
    region: "US",
    slug: "modern-downtown-loft-manhattan",
    metaTitle: "Modern Downtown Loft in Manhattan | HomiqueGuide US",
    metaDescription:
      "Stylish downtown loft with floor-to-ceiling windows and skyline views in the heart of Manhattan.",
    description:
      "Open-concept loft with industrial finishes, chef's kitchen, and breathtaking city skyline views.",
    area: 1200,
    bedrooms: 2,
    bathrooms: 2,
    amenities: ["Doorman", "Elevator", "Skyline Views"],
  },
  {
    title: "Golf Course Villa",
    location: "Bangalore, Karnataka",
    city: "Bangalore",
    price: 32000000,
    type: "Villa",
    status: "Active",
    region: "India",
    slug: "golf-course-villa-bangalore",
    metaTitle: "Golf Course Villa in Bangalore | HomiqueGuide",
    metaDescription:
      "Premium villa overlooking the golf course with private pool and smart home features.",
    description:
      "4BHK villa with private pool, home automation, and direct access to an 18-hole golf course.",
    area: 3200,
    bedrooms: 4,
    bathrooms: 4,
    amenities: ["Private Pool", "Smart Home", "Golf Access"],
  },
  {
    title: "Suburban Family Home",
    location: "Austin, Texas",
    city: "Austin",
    price: 875000,
    type: "House",
    status: "Sold",
    region: "US",
    slug: "suburban-family-home-austin",
    metaTitle: "Suburban Family Home in Austin, TX | HomiqueGuide US",
    metaDescription:
      "Spacious family home in a top-rated school district with large backyard and modern upgrades.",
    description:
      "4-bedroom family home with open floor plan, updated kitchen, and a spacious backyard perfect for entertaining.",
    area: 2400,
    bedrooms: 4,
    bathrooms: 3,
    amenities: ["Backyard", "Garage", "Updated Kitchen"],
  },
  {
    title: "Canary Wharf Penthouse",
    location: "London, UK",
    city: "London",
    price: 2800000,
    type: "Apartment",
    status: "Draft",
    region: "UK",
    slug: "canary-wharf-penthouse-london",
    metaTitle: "Canary Wharf Penthouse | HomiqueGuide UK",
    metaDescription:
      "Exclusive penthouse with Thames views and concierge services in Canary Wharf.",
    description:
      "Top-floor penthouse featuring wraparound terrace, private elevator, and 24/7 concierge.",
    area: 2100,
    bedrooms: 3,
    bathrooms: 3,
    amenities: ["Concierge", "Terrace", "River Views"],
  },
];

const leads = [
  {
    name: "Priya Sharma",
    email: "priya.sharma@email.com",
    phone: "+91 98765 43210",
    interest: "buying",
    region: "India",
    status: "New",
    date: "2026-07-15",
  },
  {
    name: "James Wilson",
    email: "j.wilson@email.co.uk",
    phone: "+44 7700 900123",
    interest: "selling",
    region: "UK",
    status: "Contacted",
    date: "2026-07-14",
  },
  {
    name: "Michael Chen",
    email: "mchen@email.com",
    phone: "+1 415 555 0198",
    interest: "investing",
    region: "US",
    status: "Qualified",
    date: "2026-07-13",
  },
  {
    name: "Ananya Reddy",
    email: "ananya.r@email.com",
    phone: "+91 91234 56789",
    interest: "renting",
    region: "India",
    status: "Contacted",
    date: "2026-07-12",
  },
  {
    name: "Sarah Thompson",
    email: "s.thompson@email.co.uk",
    phone: "+44 7911 123456",
    interest: "buying",
    region: "UK",
    status: "New",
    date: "2026-07-11",
  },
  {
    name: "David Martinez",
    email: "dmartinez@email.com",
    phone: "+1 212 555 0147",
    interest: "buying",
    region: "US",
    status: "Closed",
    date: "2026-07-10",
  },
  {
    name: "Rahul Mehta",
    email: "rahul.m@email.com",
    phone: "+91 99887 76655",
    interest: "investing",
    region: "India",
    status: "Qualified",
    date: "2026-07-09",
  },
  {
    name: "Emily Foster",
    email: "e.foster@email.com",
    phone: "+1 305 555 0234",
    interest: "selling",
    region: "US",
    status: "Lost",
    date: "2026-07-08",
  },
];

const faqs = [
  {
    question: "How do I schedule a property viewing?",
    answer:
      'You can schedule a viewing through our website by clicking "Book a Visit" on any property listing, or contact our regional support team directly.',
    category: "General",
    region: "India",
  },
  {
    question: "What documents are required to buy a property in the UK?",
    answer:
      "Typically you will need proof of identity, proof of address, proof of funds or mortgage agreement in principle, and solicitor details for conveyancing.",
    category: "Buying",
    region: "UK",
  },
  {
    question: "Do you offer mortgage assistance in the US?",
    answer:
      "Yes, we partner with licensed mortgage brokers across major US markets to help you find competitive rates and navigate the pre-approval process.",
    category: "Financing",
    region: "US",
  },
  {
    question: "What is the typical timeline for selling a property in India?",
    answer:
      "On average, selling a property in India takes 2-4 months depending on location, pricing, and documentation readiness.",
    category: "Selling",
    region: "India",
  },
  {
    question: "Are rental agreements legally binding in the UK?",
    answer:
      "Yes, Assured Shorthold Tenancy (AST) agreements are legally binding contracts between landlord and tenant, governed by UK housing law.",
    category: "Legal",
    region: "UK",
  },
  {
    question: "Can foreign nationals invest in US real estate?",
    answer:
      "Foreign nationals can purchase US real estate. Requirements vary by state, and we recommend consulting with a tax advisor regarding FIRPTA and other regulations.",
    category: "Buying",
    region: "US",
  },
  {
    question: "How are property taxes calculated in India?",
    answer:
      "Property taxes in India are determined by local municipal authorities based on property size, location, and usage type. Rates vary significantly by city.",
    category: "General",
    region: "India",
  },
  {
    question: "What fees should I expect when renting in the UK?",
    answer:
      "Expect to pay a holding deposit, security deposit (capped at 5 weeks' rent), and potentially agency fees. Tenant fees are regulated under the Tenant Fees Act 2019.",
    category: "Renting",
    region: "UK",
  },
];

const seoPages = [
  {
    pageType: "City Landing",
    region: "India",
    slugPattern: "properties-in-{{city}}",
    metaTitleTemplate: "Properties for Sale in {{city}} | HomiqueGuide India",
    metaDescriptionTemplate:
      "Browse verified properties in {{city}}. Find apartments, villas, and commercial spaces with expert guidance from HomiqueGuide.",
    contentBodyTemplate:
      "Explore the best {{property_type}} listings in {{city}}. Our curated selection includes premium properties across prime locations with transparent pricing and end-to-end support.",
  },
  {
    pageType: "Property Type",
    region: "UK",
    slugPattern: "{{property_type}}-for-sale-{{city}}",
    metaTitleTemplate: "{{property_type}} for Sale in {{city}} | HomiqueGuide UK",
    metaDescriptionTemplate:
      "Find {{property_type}} properties for sale in {{city}}. Compare listings, view market trends, and connect with local experts.",
    contentBodyTemplate:
      "Discover top {{property_type}} options in {{city}} and surrounding areas. From first-time buyers to seasoned investors, HomiqueGuide helps you find the right property.",
  },
  {
    pageType: "Neighborhood",
    region: "US",
    slugPattern: "{{neighborhood}}-real-estate-{{city}}",
    metaTitleTemplate: "{{neighborhood}} Real Estate in {{city}} | HomiqueGuide US",
    metaDescriptionTemplate:
      "Explore {{neighborhood}} real estate in {{city}}. View homes, market data, and neighborhood insights for {{year}}.",
    contentBodyTemplate:
      "{{neighborhood}} offers a vibrant community with diverse housing options. Browse current listings ranging from {{price_range}} and learn why this area is in demand.",
  },
  {
    pageType: "Investment Guide",
    region: "India",
    slugPattern: "invest-in-{{property_type}}-{{city}}",
    metaTitleTemplate: "Invest in {{property_type}} in {{city}} | HomiqueGuide",
    metaDescriptionTemplate:
      "Complete investment guide for {{property_type}} in {{city}}. ROI analysis, market trends, and expert recommendations.",
    contentBodyTemplate:
      "Looking to invest in {{property_type}} in {{city}}? Our {{year}} guide covers market trends, expected returns, and the best neighborhoods for investment.",
  },
  {
    pageType: "Market Report",
    region: "UK",
    slugPattern: "{{city}}-property-market-{{year}}",
    metaTitleTemplate: "{{city}} Property Market Report {{year}} | HomiqueGuide UK",
    metaDescriptionTemplate:
      "Latest {{city}} property market report for {{year}}. Price trends, demand analysis, and forecasts from HomiqueGuide experts.",
    contentBodyTemplate:
      "Our comprehensive {{year}} market report for {{city}} covers average prices, transaction volumes, and forecasts for {{property_type}} across the region.",
  },
];

const settings = [
  {
    region: "India",
    siteName: "HomiqueGuide India",
    email: "hello@homiqueguide.in",
    phone: "+91 98765 43210",
    address: "Mumbai, Maharashtra",
    currency: "INR",
    locale: "en-IN",
    url: "https://homiqueguide.in",
  },
  {
    region: "UK",
    siteName: "HomiqueGuide UK",
    email: "hello@homiqueguide.co.uk",
    phone: "+44 20 7123 4567",
    address: "London, United Kingdom",
    currency: "GBP",
    locale: "en-GB",
    url: "https://homiqueguide.co.uk",
  },
  {
    region: "US",
    siteName: "HomiqueGuide United States",
    email: "hello@homiqueguide.com",
    phone: "+1 (800) 555-0199",
    address: "1200 Market Street, Suite 400, San Francisco, CA 94103",
    currency: "USD",
    locale: "en-US",
    url: "https://homiqueguide.com",
  },
];

function clearAll() {
  db.exec(`
    DELETE FROM properties;
    DELETE FROM leads;
    DELETE FROM faqs;
    DELETE FROM seo_pages;
    DELETE FROM settings;
    DELETE FROM banners;
    DELETE FROM users;
  `);
}

// Runs as a single transaction: if any insert fails, nothing is written,
// so a half-seeded database can never block the next start.
// It empties the tables first, so on the live server it runs only on an empty database.
export function seed() {
  const live = process.env.NODE_ENV === "production";
  if (live && db.prepare("SELECT 1 FROM users LIMIT 1").get()) {
    throw new Error("This is the live database and it has data. Seeding would delete it, so nothing was changed.");
  }
  db.transaction(() => seedAll(live))();
}

function seedAll(live) {
  clearAll();

  const email = process.env.ADMIN_EMAIL || "admin@homiqueguide.com";
  // No known default on the live server: without ADMIN_PASSWORD a random one is made.
  const chosen = process.env.ADMIN_PASSWORD || "";
  const made = live && (!chosen || chosen === "admin123") ? crypto.randomBytes(12).toString("base64url") : "";
  const password = made || chosen || "admin123";
  const passwordHash = bcrypt.hashSync(password, 10);

  db.prepare(
    `INSERT INTO users (id, name, email, password_hash, role)
     VALUES (?, ?, ?, ?, ?)`
  ).run(nanoid(), "Admin User", email, passwordHash, "admin");

  const insertProperty = db.prepare(`
    INSERT INTO properties (
      id, title, location, city, price, type, status, region, slug,
      meta_title, meta_description, description, area, bedrooms, bathrooms, amenities
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  for (const p of live ? [] : properties) {
    insertProperty.run(
      nanoid(),
      p.title,
      p.location,
      p.city,
      p.price,
      p.type,
      p.status,
      p.region,
      p.slug,
      p.metaTitle,
      p.metaDescription,
      p.description,
      p.area,
      p.bedrooms,
      p.bathrooms,
      JSON.stringify(p.amenities)
    );
  }

  const insertLead = db.prepare(`
    INSERT INTO leads (id, name, email, phone, interest, region, status, date)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `);

  for (const l of live ? [] : leads) {
    insertLead.run(
      nanoid(),
      l.name,
      l.email,
      l.phone,
      l.interest,
      l.region,
      l.status,
      l.date
    );
  }

  const insertFaq = db.prepare(`
    INSERT INTO faqs (id, question, answer, category, region)
    VALUES (?, ?, ?, ?, ?)
  `);

  for (const f of faqs) {
    insertFaq.run(nanoid(), f.question, f.answer, f.category, f.region);
  }

  const insertSeo = db.prepare(`
    INSERT INTO seo_pages (
      id, page_type, region, slug_pattern,
      meta_title_template, meta_description_template, content_body_template
    ) VALUES (?, ?, ?, ?, ?, ?, ?)
  `);

  for (const s of seoPages) {
    insertSeo.run(
      nanoid(),
      s.pageType,
      s.region,
      s.slugPattern,
      s.metaTitleTemplate,
      s.metaDescriptionTemplate,
      s.contentBodyTemplate
    );
  }

  const insertSettings = db.prepare(`
    INSERT INTO settings (region, site_name, email, phone, address, currency, locale, url)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `);

  for (const s of settings) {
    insertSettings.run(
      s.region,
      s.siteName,
      s.email,
      s.phone,
      s.address,
      s.currency,
      s.locale,
      s.url
    );
  }

  console.log("Database seeded successfully.");
  console.log(`Admin login: ${email} (${made ? `password: ${made} - change it after signing in` : "password from ADMIN_PASSWORD"})`);
}

const isDirectRun = process.argv[1] && process.argv[1].endsWith("seed.js");
if (isDirectRun) {
  seed();
}
