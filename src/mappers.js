export function mapProperty(row) {
  if (!row) return null;
  let amenities = [];
  try {
    amenities = JSON.parse(row.amenities || "[]");
  } catch {
    amenities = [];
  }
  return {
    id: row.id,
    title: row.title,
    location: row.location,
    city: row.city || row.location?.split(",")[0]?.trim() || "",
    price: row.price,
    type: row.type,
    status: row.status,
    region: row.region,
    slug: row.slug,
    metaTitle: row.meta_title,
    metaDescription: row.meta_description,
    description: row.description,
    area: row.area,
    bedrooms: row.bedrooms,
    bathrooms: row.bathrooms,
    amenities,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function mapLead(row) {
  if (!row) return null;
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    phone: row.phone,
    interest: row.interest,
    region: row.region,
    status: row.status,
    message: row.message,
    source: row.source,
    date: row.date,
    createdAt: row.created_at,
  };
}

export function mapFaq(row) {
  if (!row) return null;
  return {
    id: row.id,
    question: row.question,
    answer: row.answer,
    category: row.category,
    region: row.region,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function mapSeoPage(row) {
  if (!row) return null;
  return {
    id: row.id,
    pageType: row.page_type,
    region: row.region,
    slugPattern: row.slug_pattern,
    metaTitleTemplate: row.meta_title_template,
    metaDescriptionTemplate: row.meta_description_template,
    contentBodyTemplate: row.content_body_template,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function mapSettings(row) {
  if (!row) return null;
  return {
    region: row.region,
    siteName: row.site_name,
    email: row.email,
    phone: row.phone,
    address: row.address,
    currency: row.currency,
    locale: row.locale,
    url: row.url,
    updatedAt: row.updated_at,
  };
}

export function mapUser(row) {
  if (!row) return null;
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    role: row.role,
  };
}

export function mapBanner(row) {
  if (!row) return null;
  return {
    id: row.id,
    region: row.region,
    placement: row.placement,
    imageUrl: row.image_url,
    mobileImageUrl: row.mobile_image_url,
    title: row.title,
    subtitle: row.subtitle,
    linkUrl: row.link_url,
    linkLabel: row.link_label,
    sortOrder: row.sort_order,
    active: Boolean(row.active),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}
