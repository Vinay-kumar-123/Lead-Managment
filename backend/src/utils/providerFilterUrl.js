import { URLSearchParams } from 'node:url';

const KNOWN_QUERY_KEYS = new Set([
  'category',
  'subcategory',
  'city',
  'location',
  'search',
  'q',
  'service',
  'sort',
  'strictLocation',
  'page',
]);

const ACRONYM_WORDS = new Set(['ncr', 'bkc']);

export function normalizeCityDisplay(rawCity) {
  const collapsed = String(rawCity || '')
    .trim()
    .replace(/\s+/g, ' ');
  if (!collapsed) return '';

  return collapsed
    .split(' ')
    .map((word) => {
      const lower = word.toLowerCase();
      if (ACRONYM_WORDS.has(lower)) return lower.toUpperCase();
      return lower.charAt(0).toUpperCase() + lower.slice(1);
    })
    .join(' ');
}

function parseRawQueryKeys(originalUrl) {
  const qIndex = String(originalUrl || '').indexOf('?');
  if (qIndex === -1) return [];
  const params = new URLSearchParams(String(originalUrl).slice(qIndex + 1));
  return Array.from(params.keys());
}

function getScalarParam(queryObj, key) {
  const val = queryObj?.[key];
  if (Array.isArray(val)) return String(val[0] ?? '');
  return val === undefined || val === null ? '' : String(val);
}

function hasDuplicateParam(queryObj, key) {
  return Array.isArray(queryObj?.[key]) && queryObj[key].length > 1;
}

/**
 * Evaluates `/providers` filter URL normalization, validity (`404`),
 * canonical `301` redirect targets, and SEO indexability rules.
 */
export function evaluateProviderFilterRequest({
  originalUrl,
  query = {},
  categories = [],
  siteUrl = 'https://dealsathi.in',
}) {
  const rawKeys = parseRawQueryKeys(originalUrl);
  const hasUnsupportedParams = rawKeys.some((k) => !KNOWN_QUERY_KEYS.has(k));

  // Reject malformed non-positive integer `page` values immediately with 404
  const rawPage = query.page !== undefined ? getScalarParam(query, 'page').trim() : '';
  let page = 1;
  if (rawPage !== '') {
    if (!/^\d+$/.test(rawPage)) {
      return { action: 'not_found', reason: 'invalid_page' };
    }
    page = parseInt(rawPage, 10);
    if (!Number.isSafeInteger(page) || page < 1 || page > 1000) {
      return { action: 'not_found', reason: 'invalid_page' };
    }
  }

  const rawCategory = getScalarParam(query, 'category').trim();
  const rawSubcategory = getScalarParam(query, 'subcategory').trim();
  const cleanCategorySlug = rawCategory.toLowerCase();
  const cleanSubcategorySlug = rawSubcategory.toLowerCase();

  let matchedCategory = null;
  let matchedSubcategory = null;

  if (cleanCategorySlug) {
    matchedCategory = categories.find((c) => c.slug === cleanCategorySlug) || null;
    if (!matchedCategory) {
      return { action: 'not_found', reason: 'unknown_category' };
    }
  }

  if (cleanSubcategorySlug) {
    if (matchedCategory) {
      matchedSubcategory =
        (matchedCategory.subcategories || []).find(
          (s) => s && s.isActive !== false && s.slug === cleanSubcategorySlug
        ) || null;
      if (!matchedSubcategory) {
        return { action: 'not_found', reason: 'mismatched_subcategory' };
      }
    } else {
      for (const cat of categories) {
        const sub = (cat.subcategories || []).find(
          (s) => s && s.isActive !== false && s.slug === cleanSubcategorySlug
        );
        if (sub) {
          matchedCategory = cat;
          matchedSubcategory = sub;
          break;
        }
      }
      if (!matchedSubcategory) {
        return { action: 'not_found', reason: 'unknown_subcategory' };
      }
    }
  }

  const rawCity = getScalarParam(query, 'city');
  const rawLocation = getScalarParam(query, 'location');
  const city = normalizeCityDisplay(rawCity || rawLocation);

  const search = (
    getScalarParam(query, 'search') ||
    getScalarParam(query, 'service') ||
    getScalarParam(query, 'q')
  ).trim();
  const sort = getScalarParam(query, 'sort').trim();
  const strictLocation = getScalarParam(query, 'strictLocation') === 'true';

  // Build normalized canonical query in fixed alphabetical key order matching Render proxy sorting:
  // category -> city -> page -> subcategory (page=1 omitted)
  const canonicalParams = new URLSearchParams();
  if (matchedCategory) canonicalParams.set('category', matchedCategory.slug);
  if (city) canonicalParams.set('city', city);
  if (page > 1) canonicalParams.set('page', String(page));
  if (matchedSubcategory) canonicalParams.set('subcategory', matchedSubcategory.slug);

  const canonicalQs = canonicalParams.toString();
  const canonicalPath = canonicalQs ? `/providers?${canonicalQs}` : '/providers';
  const cleanSiteUrl = String(siteUrl || 'https://dealsathi.in').replace(/\/+$/, '');
  const canonicalUrl = `${cleanSiteUrl}${canonicalPath}`;

  // Redirect clean filter URLs when aliases (`location`), casing, page=1, empty keys, or unsorted keys occur,
  // and normalize non-canonical `/providers` path case/trailing slash across interactive filter URLs too.
  const qIndex = String(originalUrl || '').indexOf('?');
  const rawPathPart = qIndex === -1 ? String(originalUrl || '/providers') : String(originalUrl).slice(0, qIndex);
  const rawQsPart = qIndex === -1 ? '' : String(originalUrl).slice(qIndex + 1);
  const hasNonCanonicalPath = rawPathPart !== '/providers';
  const hasInteractiveParams = Boolean(search || sort || strictLocation || hasUnsupportedParams);

  if (hasInteractiveParams) {
    if (hasNonCanonicalPath) {
      return {
        action: 'redirect',
        location: rawQsPart ? `/providers?${rawQsPart}` : '/providers',
      };
    }
  } else {
    const hasDuplicates =
      hasDuplicateParam(query, 'category') ||
      hasDuplicateParam(query, 'subcategory') ||
      hasDuplicateParam(query, 'city') ||
      hasDuplicateParam(query, 'location') ||
      hasDuplicateParam(query, 'page');

    if (
      hasNonCanonicalPath ||
      hasDuplicates ||
      rawLocation !== '' ||
      rawQsPart !== canonicalQs
    ) {
      return {
        action: 'redirect',
        location: canonicalPath,
      };
    }
  }

  return {
    action: 'render',
    filters: {
      category: matchedCategory ? matchedCategory.slug : '',
      subcategory: matchedSubcategory ? matchedSubcategory.slug : '',
      city,
      search,
      sort,
      strictLocation,
      page,
    },
    matchedCategory,
    matchedSubcategory,
    hasInteractiveParams,
    hasUnsupportedParams,
    canonicalPath,
    canonicalUrl,
  };
}

export function buildProviderListingSeo({
  evaluation,
  totalCount = 0,
  totalPages = 1,
  searchMeta = null,
}) {
  const { matchedCategory, matchedSubcategory, filters, canonicalUrl, hasInteractiveParams } =
    evaluation;
  const page = filters.page || 1;
  const city = filters.city || '';
  const isOutOfRangePage = page > 1 && page > Math.max(1, totalPages || 1);

  if (isOutOfRangePage) {
    return {
      statusCode: 404,
      isNotFound: true,
      indexable: false,
      title: 'Listing Page Not Found — Dealsathi',
      description:
        'The requested provider listing page or filter combination was not found on Dealsathi.',
      canonical: null,
      robots: 'noindex, nofollow',
    };
  }

  const subjectLabel =
    matchedSubcategory?.name || matchedCategory?.name || '';

  const hasFacetFilters = Boolean(matchedCategory || matchedSubcategory || city || page > 1);
  const isThinOrRelaxed =
    Boolean(searchMeta?.locationRelaxed) || (hasFacetFilters && totalCount === 0);
  const indexable = !hasInteractiveParams && !isThinOrRelaxed;
  const robots = indexable ? null : 'noindex, follow';

  const titleParts = [
    matchedSubcategory
      ? `${matchedSubcategory.name} Providers`
      : matchedCategory
        ? `${matchedCategory.name} Providers`
        : 'Verified Service Providers',
  ];
  if (city) titleParts.push(`in ${city}`);
  if (page > 1 && !hasInteractiveParams) titleParts.push(`(Page ${page})`);

  const title = `${titleParts.join(' ')} — Dealsathi`;
  const description = city
    ? subjectLabel
      ? `Browse vetted ${subjectLabel} professionals and businesses in ${city} on Dealsathi. Compare verified profiles and request custom quotes.`
      : `Browse vetted service providers and specialists in ${city} on Dealsathi. Compare verified profiles and request custom quotes.`
    : subjectLabel
      ? `Discover manually verified ${subjectLabel} professionals across India on Dealsathi. Compare capabilities, service areas, and request tailored quotes.`
      : 'Discover manually verified service providers across India on Dealsathi. Compare capabilities, service areas, and request tailored quotes.';

  return {
    statusCode: 200,
    isNotFound: false,
    indexable,
    title,
    description,
    canonical: canonicalUrl,
    robots,
  };
}
