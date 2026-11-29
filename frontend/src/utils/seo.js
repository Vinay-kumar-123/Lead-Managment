export const siteConfig = {
  name: 'Dealsathi',
  tagline: 'Discover. Connect. Get Things Done.',
  url: 'https://dealsathi.in',
  logoUrl: 'https://dealsathi.in/dealsathi-logo.png',
  description: 'Dealsathi is a Pan-India service marketplace connecting customers with verified professionals across Home & Construction, Events & Lifestyle, Business & Property, Digital & Professional, and Education & Career services.',
  supportEmail: 'hello@dealsathi.in',
};

export function buildPageTitle(pageTitle) {
  if (!pageTitle) return `${siteConfig.name} — ${siteConfig.tagline}`;
  return `${pageTitle} — ${siteConfig.name}`;
}

export function buildCanonical(path = '') {
  const cleanPath = path.startsWith('/') ? path : `/${path}`;
  return `${siteConfig.url}${cleanPath}`;
}

const CITY_ACRONYM_WORDS = new Set(['ncr', 'bkc']);

export function normalizeCityDisplay(rawCity) {
  const collapsed = String(rawCity || '')
    .trim()
    .replace(/\s+/g, ' ');
  if (!collapsed) return '';

  return collapsed
    .split(' ')
    .map((word) => {
      const lower = word.toLowerCase();
      if (CITY_ACRONYM_WORDS.has(lower)) return lower.toUpperCase();
      return lower.charAt(0).toUpperCase() + lower.slice(1);
    })
    .join(' ');
}

export function resolveAbsoluteImageUrl(rawUrl) {
  const trimmed = String(rawUrl || '').trim();
  if (
    !trimmed ||
    /[\u0000-\u001F\u007F\\]/.test(trimmed) ||
    /^\/assets\/blog\//i.test(trimmed) ||
    /^\/uploads\//i.test(trimmed)
  ) {
    return siteConfig.logoUrl;
  }
  if (trimmed.startsWith('/')) {
    if (/^\/[/\\]/.test(trimmed)) {
      return siteConfig.logoUrl;
    }
    return `${siteConfig.url}${trimmed}`;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.toString();
    }
  } catch {
    return siteConfig.logoUrl;
  }
  return siteConfig.logoUrl;
}

export function buildOrganizationSchema() {
  return {
    '@context': 'https://schema.org',
    '@type': 'Organization',
    name: siteConfig.name,
    url: siteConfig.url,
    logo: siteConfig.logoUrl,
    description: siteConfig.description,
    email: siteConfig.supportEmail,
  };
}

export function buildWebSiteSchema() {
  return {
    '@context': 'https://schema.org',
    '@type': 'WebSite',
    name: siteConfig.name,
    url: siteConfig.url,
    potentialAction: {
      '@type': 'SearchAction',
      target: `${siteConfig.url}/providers?search={search_term_string}`,
      'query-input': 'required name=search_term_string',
    },
  };
}

export function buildBreadcrumbSchema(items = []) {
  const listItems = [{ name: 'Home', path: '/' }, ...items].filter((item) => item && item.name);
  return {
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: listItems.map((item, idx) => ({
      '@type': 'ListItem',
      position: idx + 1,
      name: item.name,
      ...(item.path ? { item: buildCanonical(item.path) } : {}),
    })),
  };
}

export function buildLocalBusinessSchema(provider) {
  if (!provider || provider.isDevSample) return null;
  const isVerified =
    provider.verificationStatus === 'VERIFIED' || provider.verificationStatus === 'verified';
  if (!isVerified || !provider.businessName || !provider.slug || !provider.city) {
    return null;
  }

  const schema = {
    '@context': 'https://schema.org',
    '@type': 'LocalBusiness',
    name: provider.businessName,
    url: buildCanonical(`/providers/${provider.slug}`),
    address: {
      '@type': 'PostalAddress',
      addressLocality: provider.city,
      ...(provider.state ? { addressRegion: provider.state } : {}),
      addressCountry: 'IN',
    },
  };

  if (provider.description) {
    schema.description = provider.description;
  }
  if (provider.contactNumber && provider.consentToDisplayPhone !== false) {
    schema.telephone = provider.contactNumber;
  }
  if (Array.isArray(provider.serviceAreas) && provider.serviceAreas.length > 0) {
    schema.areaServed = provider.serviceAreas;
  }
  if (provider.website && /^https?:\/\//i.test(provider.website.trim())) {
    schema.sameAs = [provider.website.trim()];
  }

  return schema;
}

export function buildCollectionPageSchema({ name, description, url, items = [] }) {
  const listItems = (Array.isArray(items) ? items : [])
    .filter((item) => item && item.name && item.url)
    .slice(0, 20)
    .map((item, idx) => ({
      '@type': 'ListItem',
      position: idx + 1,
      name: item.name,
      url: item.url,
    }));

  const schema = {
    '@context': 'https://schema.org',
    '@type': 'CollectionPage',
    name,
    description,
    url,
  };

  if (listItems.length > 0) {
    schema.mainEntity = {
      '@type': 'ItemList',
      itemListElement: listItems,
    };
  }

  return schema;
}

function buildServiceAreaServed(serviceAreas) {
  if (!Array.isArray(serviceAreas) || serviceAreas.length === 0) {
    return { '@type': 'Country', name: 'India' };
  }

  const areas = [];
  const seen = new Set();

  for (const rawArea of serviceAreas) {
    const area = String(rawArea || '').trim();
    if (!area) continue;
    const isIndia = /^(?:pan-india|india)(?:\b|\s*\()/i.test(area);
    const entry = isIndia
      ? { '@type': 'Country', name: 'India' }
      : { '@type': 'Place', name: area };
    const key = `${entry['@type']}::${entry.name.toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    areas.push(entry);
  }

  if (areas.length === 0) {
    return { '@type': 'Country', name: 'India' };
  }
  return areas.length === 1 ? areas[0] : areas;
}

export function buildServiceSchema(service) {
  if (!service || !service.name || !service.slug) return null;
  const schema = {
    '@context': 'https://schema.org',
    '@type': 'Service',
    name: service.name,
    description: service.description || service.shortDescription || '',
    serviceType: service.name,
    url: buildCanonical(`/services/${service.slug}`),
    provider: {
      '@type': 'Organization',
      name: siteConfig.name,
      url: siteConfig.url,
    },
    areaServed: buildServiceAreaServed(service.serviceAreas),
  };

  if (service.categoryName) {
    schema.category = service.categoryName;
  }

  return schema;
}

export function buildFaqSchema(faqs = []) {
  const validFaqs = (Array.isArray(faqs) ? faqs : []).filter(
    (faq) => faq && faq.q && faq.a
  );
  if (validFaqs.length === 0) return null;
  return {
    '@context': 'https://schema.org',
    '@type': 'FAQPage',
    mainEntity: validFaqs.map((faq) => ({
      '@type': 'Question',
      name: faq.q,
      acceptedAnswer: {
        '@type': 'Answer',
        text: faq.a,
      },
    })),
  };
}
