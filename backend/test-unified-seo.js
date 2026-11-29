/**
 * Dealsathi Unified Request-Time SSR, Filter SEO, DTO Security & Probe Test Suite
 *
 * Uses isolated in-memory Mongoose mocks and local HTTP shell fixtures —
 * zero production database reads/writes and zero Git/Render mutations.
 *
 * Run: node test-unified-seo.js
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import mongoose from 'mongoose';
import app from './src/app.js';
import Blog from './src/models/Blog.js';
import Provider from './src/models/Provider.js';
import ProviderService from './src/models/ProviderService.js';
import Category from './src/models/Category.js';
import categoryService, { CANONICAL_MAIN_CATEGORIES } from './src/services/categoryService.js';
import seoShellService, {
  _setShellFetchImplForTest,
  _resetShellCacheForTest,
  _expireShellCacheForTest,
} from './src/services/seoShellService.js';
import { assembleSsrDocument } from './src/services/seoRenderService.js';
import { evaluateProviderFilterRequest } from './src/utils/providerFilterUrl.js';
import { computeFrontendBuildSignature } from '../frontend/scripts/build-signature.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const FRONTEND_DIST_DIR = path.resolve(__dirname, '../frontend/dist');
const SSR_MANIFEST_PATH = path.resolve(__dirname, './ssr/ssr-manifest.json');

let passed = 0;
let failed = 0;

async function assertTest(label, fn) {
  try {
    const res = await fn();
    if (res === true) {
      passed++;
      console.log(`  PASS: ${label}`);
    } else {
      failed++;
      console.log(`  FAIL: ${label} — ${res}`);
    }
  } catch (err) {
    failed++;
    console.log(`  ERROR: ${label} — ${err?.stack || err?.message}`);
  }
}

function makeRequest(baseUrl, reqPath, { method = 'GET', headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const url = new URL(reqPath, baseUrl);
    const req = http.request(
      {
        hostname: url.hostname,
        port: url.port,
        path: url.pathname + url.search,
        method,
        headers,
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)));
        res.on('end', () => {
          const raw = Buffer.concat(chunks).toString('utf8');
          resolve({
            status: res.statusCode,
            headers: res.headers,
            body: raw,
          });
        });
      }
    );
    req.on('error', reject);
    req.end();
  });
}

function oid(n) {
  return `65fc0000000000000000${String(n).padStart(4, '0')}`;
}

function matchesQuery(doc, query = {}) {
  for (const [key, val] of Object.entries(query)) {
    if (key === '$or') {
      if (!val.some((clause) => matchesQuery(doc, clause))) return false;
      continue;
    }
    if (key === '$and') {
      if (!val.every((clause) => matchesQuery(doc, clause))) return false;
      continue;
    }
    const parts = key.split('.');
    let actual = doc;
    for (const p of parts) {
      actual = actual ? actual[p] : undefined;
    }
    if (val instanceof RegExp) {
      if (Array.isArray(actual)) {
        if (!actual.some((item) => val.test(String(item)))) return false;
      } else if (!val.test(String(actual || ''))) {
        return false;
      }
      continue;
    }
    if (val && typeof val === 'object' && !Array.isArray(val)) {
      if ('$ne' in val) {
        if (String(actual) === String(val.$ne) || actual === val.$ne) return false;
      }
      if ('$in' in val) {
        const arr = val.$in.map(String);
        if (Array.isArray(actual)) {
          if (!actual.some((item) => arr.includes(String(item)))) return false;
        } else if (!arr.includes(String(actual))) {
          return false;
        }
      }
      if ('$regex' in val) {
        const rx =
          val.$regex instanceof RegExp
            ? val.$regex
            : new RegExp(val.$regex, val.$options || '');
        if (Array.isArray(actual)) {
          if (!actual.some((item) => rx.test(String(item)))) return false;
        } else if (!rx.test(String(actual || ''))) {
          return false;
        }
      }
    } else if (Array.isArray(actual)) {
      if (!actual.some((item) => String(item) === String(val))) return false;
    } else if (String(actual) !== String(val)) {
      return false;
    }
  }
  return true;
}

function projectDoc(doc, projectionStr) {
  if (!projectionStr || typeof projectionStr !== 'string') return { ...doc };
  const tokens = projectionStr.split(/\s+/).filter(Boolean);
  const excludes = tokens.filter((t) => t.startsWith('-')).map((t) => t.slice(1));
  const includes = tokens.filter((t) => !t.startsWith('-'));
  if (excludes.length > 0 && includes.length === 0) {
    const out = { ...doc };
    for (const ex of excludes) delete out[ex];
    return out;
  }
  const out = {};
  for (const f of includes) {
    if (doc[f] !== undefined) out[f] = doc[f];
  }
  if (doc._id !== undefined) out._id = doc._id;
  return out;
}

function installModelMock(Model, getStoreFn, { forceReject = null } = {}) {
  const orig = {
    find: Model.find,
    findOne: Model.findOne,
    countDocuments: Model.countDocuments,
    distinct: Model.distinct,
  };

  Model._isMocked = true;

  Model.find = (query = {}) => {
    let data = getStoreFn()
      .filter((d) => matchesQuery(d, query))
      .map((d) => ({ ...d }));
    let projection = null;
    const chain = {
      sort: (spec = {}) => {
        if (spec.publishedAt === -1 || spec.createdAt === -1) {
          const field = spec.publishedAt === -1 ? 'publishedAt' : 'createdAt';
          data.sort((a, b) => new Date(b[field] || 0) - new Date(a[field] || 0));
        }
        return chain;
      },
      limit: (n) => {
        data = data.slice(0, n);
        return chain;
      },
      skip: (n) => {
        data = data.slice(n);
        return chain;
      },
      select: (sel) => {
        projection = sel;
        return chain;
      },
      lean: async () => {
        const rej = forceReject?.();
        if (rej) throw rej;
        return data.map((d) => projectDoc(d, projection));
      },
      then: (resolve, reject) => {
        const rej = forceReject?.();
        if (rej) return Promise.reject(rej).then(resolve, reject);
        return Promise.resolve(data.map((d) => projectDoc(d, projection))).then(resolve, reject);
      },
    };
    return chain;
  };

  Model.findOne = (query = {}) => {
    const found = getStoreFn().find((d) => matchesQuery(d, query)) || null;
    let projection = null;
    const chain = {
      select: (sel) => {
        projection = sel;
        return chain;
      },
      lean: async () => {
        const rej = forceReject?.();
        if (rej) throw rej;
        return found ? projectDoc(found, projection) : null;
      },
      then: (resolve, reject) => {
        const rej = forceReject?.();
        if (rej) return Promise.reject(rej).then(resolve, reject);
        return Promise.resolve(found ? projectDoc(found, projection) : null).then(resolve, reject);
      },
    };
    return chain;
  };

  Model.countDocuments = async (query = {}) => {
    const rej = forceReject?.();
    if (rej) throw rej;
    return getStoreFn().filter((d) => matchesQuery(d, query)).length;
  };

  Model.distinct = async (field, query = {}) => {
    const rej = forceReject?.();
    if (rej) throw rej;
    return Array.from(
      new Set(
        getStoreFn()
          .filter((d) => matchesQuery(d, query))
          .map((d) => d[field])
          .filter(Boolean)
      )
    );
  };

  return () => {
    delete Model._isMocked;
    Model.find = orig.find;
    Model.findOne = orig.findOne;
    Model.countDocuments = orig.countDocuments;
    Model.distinct = orig.distinct;
  };
}

function extractSsrDataJson(html) {
  const m = /<script\s+id="__DEALSATHI_SSR_DATA__"\s+type="application\/json">([\s\S]*?)<\/script>/i.exec(
    html
  );
  if (!m) return null;
  return JSON.parse(
    m[1]
      .replace(/\\u003c/gi, '<')
      .replace(/\\u003e/gi, '>')
      .replace(/\\u0026/gi, '&')
  );
}

function extractJsonLdArray(html) {
  const items = [];
  const regex =
    /<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
  let m;
  while ((m = regex.exec(html)) !== null) {
    items.push(
      JSON.parse(
        m[1]
          .replace(/\\u003c/gi, '<')
          .replace(/\\u003e/gi, '>')
          .replace(/\\u0026/gi, '&')
      )
    );
  }
  return items;
}

function decodeBasicHtmlEntities(value) {
  return String(value || '')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>');
}

function parseMetaTagAttributes(attrChunk) {
  const attrs = {};
  const attrRegex = /([a-zA-Z0-9:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let m;
  while ((m = attrRegex.exec(attrChunk)) !== null) {
    attrs[m[1].toLowerCase()] = decodeBasicHtmlEntities(m[2] ?? m[3] ?? '');
  }
  return attrs;
}

function assertUniqueRouteHeadMetadata(
  html,
  {
    routeLabel,
    expectedTitleIncludes,
    expectedDescriptionIncludes,
    expectedCanonical,
    expectedOgType = 'website',
  }
) {
  const headMatch = /<head\b[^>]*>([\s\S]*?)<\/head>/i.exec(html);
  if (!headMatch) return `${routeLabel}: missing <head> block`;
  const headHtml = headMatch[1];

  const titles = headHtml.match(/<title\b[^>]*>[\s\S]*?<\/title>/gi) || [];
  if (titles.length !== 1) return `${routeLabel}: expected 1 <title>, found ${titles.length}`;
  const plainTitle = decodeBasicHtmlEntities(titles[0].replace(/<\/?title\b[^>]*>/gi, '').trim());
  if (!plainTitle.includes(expectedTitleIncludes)) {
    return `${routeLabel}: <title> missing "${expectedTitleIncludes}"`;
  }

  const metaTags = [];
  const metaRegex = /<meta\b([^>]*)>/gi;
  let m;
  while ((m = metaRegex.exec(headHtml)) !== null) {
    metaTags.push(parseMetaTagAttributes(m[1]));
  }

  const countByName = (name) =>
    metaTags.filter((a) => String(a.name || '').toLowerCase() === name.toLowerCase());
  const countByPropPrefix = (prefix) => {
    const grouped = new Map();
    for (const attrs of metaTags) {
      const prop = String(attrs.property || '').toLowerCase();
      if (!prop.startsWith(prefix)) continue;
      if (!grouped.has(prop)) grouped.set(prop, []);
      grouped.get(prop).push(attrs.content || '');
    }
    return grouped;
  };
  const countByNamePrefix = (prefix) => {
    const grouped = new Map();
    for (const attrs of metaTags) {
      const name = String(attrs.name || '').toLowerCase();
      if (!name.startsWith(prefix)) continue;
      if (!grouped.has(name)) grouped.set(name, []);
      grouped.get(name).push(attrs.content || '');
    }
    return grouped;
  };

  if (metaTags.filter((a) => Boolean(a.charset)).length !== 1) {
    return `${routeLabel}: expected preserved <meta charset>`;
  }
  if (countByName('viewport').length !== 1) {
    return `${routeLabel}: expected 1 <meta name="viewport">`;
  }
  if (countByName('theme-color').length !== 1) {
    return `${routeLabel}: expected 1 <meta name="theme-color">`;
  }
  if (countByName('x-dealsathi-build').length !== 1) {
    return `${routeLabel}: expected 1 <meta name="x-dealsathi-build">`;
  }

  const descriptions = countByName('description');
  if (descriptions.length !== 1) {
    return `${routeLabel}: expected 1 description meta tag, found ${descriptions.length}`;
  }
  const metaDescription = String(descriptions[0].content || '');
  if (!metaDescription.includes(expectedDescriptionIncludes)) {
    return `${routeLabel}: description missing "${expectedDescriptionIncludes}"`;
  }

  const ogMap = countByPropPrefix('og:');
  for (const [prop, vals] of ogMap.entries()) {
    if (vals.length !== 1) {
      return `${routeLabel}: duplicate Open Graph tag "${prop}" count=${vals.length}`;
    }
  }
  for (const requiredOg of ['og:title', 'og:description', 'og:type', 'og:site_name', 'og:image', 'og:url']) {
    if ((ogMap.get(requiredOg) || []).length !== 1) {
      return `${routeLabel}: expected 1 "${requiredOg}", got ${(ogMap.get(requiredOg) || []).length}`;
    }
  }
  const ogTitle = ogMap.get('og:title')[0];
  const ogDesc = ogMap.get('og:description')[0];
  if (
    ogTitle.includes('Discover. Connect. Get Things Done.') ||
    !ogTitle.includes(expectedTitleIncludes) ||
    ogTitle !== plainTitle
  ) {
    return `${routeLabel}: unexpected og:title "${ogTitle}" vs title "${plainTitle}"`;
  }
  if (
    ogDesc.includes('Discover services, explore verified providers') ||
    !ogDesc.includes(expectedDescriptionIncludes) ||
    ogDesc !== metaDescription
  ) {
    return `${routeLabel}: unexpected og:description "${ogDesc}" vs description "${metaDescription}"`;
  }
  if (ogMap.get('og:type')[0] !== expectedOgType) {
    return `${routeLabel}: expected og:type="${expectedOgType}", got "${ogMap.get('og:type')[0]}"`;
  }
  if (ogMap.get('og:url')[0] !== expectedCanonical) {
    return `${routeLabel}: expected og:url="${expectedCanonical}", got "${ogMap.get('og:url')[0]}"`;
  }

  const twMap = countByNamePrefix('twitter:');
  for (const [name, vals] of twMap.entries()) {
    if (vals.length !== 1) {
      return `${routeLabel}: duplicate Twitter meta tag "${name}" count=${vals.length}`;
    }
  }
  for (const requiredTw of ['twitter:card', 'twitter:title', 'twitter:description', 'twitter:image']) {
    if ((twMap.get(requiredTw) || []).length !== 1) {
      return `${routeLabel}: expected 1 "${requiredTw}", got ${(twMap.get(requiredTw) || []).length}`;
    }
  }
  const twTitle = twMap.get('twitter:title')[0];
  const twDesc = twMap.get('twitter:description')[0];
  if (
    twTitle.includes('Discover. Connect. Get Things Done.') ||
    !twTitle.includes(expectedTitleIncludes) ||
    twTitle !== plainTitle
  ) {
    return `${routeLabel}: unexpected twitter:title "${twTitle}" vs title "${plainTitle}"`;
  }
  if (
    twDesc.includes('Discover services, explore verified providers') ||
    !twDesc.includes(expectedDescriptionIncludes) ||
    twDesc !== metaDescription
  ) {
    return `${routeLabel}: unexpected twitter:description "${twDesc}" vs description "${metaDescription}"`;
  }

  return true;
}

async function run() {
  if (!fs.existsSync(SSR_MANIFEST_PATH)) {
    throw new Error(`Missing ${SSR_MANIFEST_PATH}. Run "npm run build" in frontend/ first.`);
  }
  const manifest = JSON.parse(fs.readFileSync(SSR_MANIFEST_PATH, 'utf8'));
  const spaHtmlPath = path.join(FRONTEND_DIST_DIR, '_spa.html');
  if (!fs.existsSync(spaHtmlPath)) {
    throw new Error(`Missing ${spaHtmlPath}. Run "npm run build" in frontend/ first.`);
  }
  const realSpaHtml = fs.readFileSync(spaHtmlPath, 'utf8');

  const blogsStore = [];
  for (let i = 1; i <= 11; i++) {
      const contentBody =
        i === 2
          ? [
              '# Demoted Heading Should Be H2',
              '## Section Heading 2',
              '### Detailed Checklist Subsection',
              'Intro with **bold guidance**, [Internal Service](/services/interior-design), [**Bold Service Link**](/providers), **[Get Quote](/get-quote)**, and [Partner Docs](https://dealsathi.in/categories).',
              'Unsafe checks: [BadJS](javascript:alert(1)), [BadData](data:text/html,<script>), [BadProtoRel](//evil.com), [BadBackslash](/\\evil.com).',
              '<script>window.__xss=1</script> <img src=x onerror=alert(1)>',
              '- Milestone **one**',
              '- Milestone *two*',
              '1. First ordered step',
              '2. Second ordered step',
            ].join('\n\n')
          : `## Section Heading ${i}\n\nCheck [Interior Service](/services/interior-design) and [Unsafe](javascript:alert(1)).\n\n- Milestone **one**\n- Milestone *two*`;
      blogsStore.push({
      _id: oid(100 + i),
      title: `Residential Interior Planning Part ${i}`,
      slug: `residential-interior-planning-${i}`,
      excerpt: `Structured planning framework #${i} for homeowners.`,
      content: contentBody,
      category: 'Home & Construction',
      tags: ['Interior Design', 'Budgeting'],
      coverImage:
        i === 2
          ? 'javascript:alert(1)'
          : i === 3
            ? '/\\evil.com/steal.png'
            : i === 4
              ? '/custom-cover.png'
              : '',
      readingTimeMinutes: 5,
      status: 'published',
      isDeleted: false,
      isDevSample: false,
      relatedServiceSlug: 'interior-design',
      publishedAt: new Date(Date.UTC(2026, 1, 20 - i)),
      updatedAt: new Date(Date.UTC(2026, 2, 1)),
      metaTitle: `Residential Interior Planning Part ${i} — Dealsathi`,
      metaDescription: `Structured planning framework #${i} across India.`,
      author: { name: 'Dealsathi Editorial', role: 'Architecture Lead' },
      deletedBy: i === 1 ? 'INTERNAL_ADMIN_SHOULD_NOT_LEAK' : '',
      deleteReason: i === 1 ? 'INTERNAL_REASON_SHOULD_NOT_LEAK' : '',
    });
  }
  blogsStore.push(
    {
      _id: oid(190),
      title: 'Draft Guide Should Never Publish',
      slug: 'draft-secret-guide',
      excerpt: 'Internal draft.',
      content: 'Draft body.',
      category: 'Home & Construction',
      status: 'draft',
      isDeleted: false,
    },
    {
      _id: oid(191),
      title: 'Archived Guide Should Never Publish',
      slug: 'archived-secret-guide',
      excerpt: 'Internal archived.',
      content: 'Archived body.',
      category: 'Home & Construction',
      status: 'archived',
      isDeleted: false,
    },
    {
      _id: oid(192),
      title: 'Deleted Guide Should Never Publish',
      slug: 'deleted-secret-guide',
      excerpt: 'Internal deleted.',
      content: 'Deleted body.',
      category: 'Home & Construction',
      status: 'published',
      isDeleted: true,
    }
  );

  const providersStore = [
    {
      _id: oid(1),
      businessName: 'Studio Vastu Architects',
      providerName: 'PRIVATE_OWNER_SHARMA',
      email: 'private-vastu-leak@example.com',
      contactNumber: '9880011223',
      consentToDisplayPhone: true,
      slug: 'studio-vastu-architects',
      description: 'Verified architectural & interior studio in Bengaluru.',
      category: 'Home & Construction',
      categorySlug: 'home-construction',
      subcategory: 'Interior Design',
      subcategorySlug: 'interior-design',
      services: ['Interior Design', 'Turnkey Fitout'],
      keywords: ['interior', 'architect'],
      experienceYears: 8,
      address: 'SECRET_STREET_LINE_42_INDIRANAGAR',
      city: 'Bengaluru',
      state: 'Karnataka',
      pinCode: '560038',
      serviceAreas: ['Bengaluru', 'Mysuru'],
      website: 'https://studiovastu.example.in',
      verificationStatus: 'VERIFIED',
      publicationStatus: 'PUBLISHED',
      isDeleted: false,
      isDevSample: false,
      googleSub: 'SECRET_GOOGLE_SUB_999',
      accountId: oid(901),
      rejectionReason: 'SECRET_REJECTION_NOTE',
      publishedAt: new Date('2026-03-01T10:00:00Z'),
      updatedAt: new Date('2026-03-10T10:00:00Z'),
    },
    {
      _id: oid(2),
      businessName: 'Capital Wedding Planners',
      providerName: 'PRIVATE_OWNER_VERMA',
      email: 'private-wedding-leak@example.com',
      contactNumber: '9811998877',
      consentToDisplayPhone: false,
      slug: 'capital-wedding-planners',
      description: 'Destination & city wedding curation across Delhi NCR.',
      category: 'Events & Lifestyle',
      categorySlug: 'events-lifestyle',
      subcategory: 'Event Management',
      subcategorySlug: 'event-management',
      services: ['Wedding Planning', 'Event Decor'],
      keywords: ['wedding'],
      experienceYears: 11,
      address: 'SECRET_ADDRESS_HAUZ_KHAS',
      city: 'Delhi NCR',
      state: 'Delhi',
      pinCode: '110016',
      serviceAreas: ['Delhi NCR', 'Jaipur'],
      verificationStatus: 'VERIFIED',
      publicationStatus: 'PUBLISHED',
      isDeleted: false,
      isDevSample: false,
      googleSub: 'SECRET_GOOGLE_SUB_998',
      accountId: oid(902),
      publishedAt: new Date('2026-03-02T10:00:00Z'),
      updatedAt: new Date('2026-03-11T10:00:00Z'),
    },
    {
      _id: oid(3),
      businessName: 'Unverified Builders Inc',
      providerName: 'UNVERIFIED_SECRET',
      email: 'unverified-leak@example.com',
      contactNumber: '9000000001',
      consentToDisplayPhone: true,
      slug: 'unverified-builders-inc',
      categorySlug: 'home-construction',
      city: 'Bengaluru',
      verificationStatus: 'PENDING',
      publicationStatus: 'PUBLISHED',
      isDeleted: false,
      isDevSample: false,
    },
    {
      _id: oid(4),
      businessName: 'Revoked Sample Builders',
      slug: 'revoked-builders-inc',
      categorySlug: 'home-construction',
      city: 'Bengaluru',
      verificationStatus: 'REVOKED',
      publicationStatus: 'PUBLISHED',
      isDeleted: false,
      isDevSample: false,
    },
    {
      _id: oid(5),
      businessName: 'Sample Placeholder Co',
      slug: 'sample-placeholder-co',
      categorySlug: 'home-construction',
      city: 'Mumbai',
      verificationStatus: 'VERIFIED',
      publicationStatus: 'PUBLISHED',
      isDeleted: false,
      isDevSample: true,
    },
  ];

  const servicesStore = [
    {
      _id: oid(501),
      providerId: oid(1),
      accountId: oid(901),
      title: '2BHK Turnkey Interior Package',
      slug: '2bhk-turnkey-interior',
      category: 'Home & Construction',
      categorySlug: 'home-construction',
      subcategory: 'Interior Design',
      subcategorySlug: 'interior-design',
      shortDescription: 'End-to-end 2BHK design & modular carpentry.',
      description: 'Complete design and execution.',
      priceLabel: '₹4.5 Lakh onwards',
      deliverables: ['3D Renders', 'Modular Kitchen'],
      serviceAreas: ['Bengaluru'],
      approvalStatus: 'APPROVED',
      publicationStatus: 'PUBLISHED',
      rejectionReason: 'INTERNAL_MOD_NOTE',
      isActive: true,
      isDeleted: false,
    },
    {
      _id: oid(502),
      providerId: oid(1),
      accountId: oid(901),
      title: 'Draft Unapproved Service',
      slug: 'draft-unapproved-service',
      approvalStatus: 'PENDING',
      publicationStatus: 'DRAFT',
      isActive: true,
      isDeleted: false,
    },
  ];

  const flatCategoryDocs = [];
  for (const canon of CANONICAL_MAIN_CATEGORIES) {
    flatCategoryDocs.push({
      ...canon,
      _id: oid(700 + canon.displayOrder),
      isMain: true,
      isActive: true,
      isDeleted: false,
      updatedAt: new Date('2026-03-01T00:00:00Z'),
    });
    for (let sIdx = 0; sIdx < (canon.subcategories || []).length; sIdx++) {
      const sub = canon.subcategories[sIdx];
      flatCategoryDocs.push({
        ...sub,
        _id: oid(800 + canon.displayOrder * 10 + sIdx),
        parentSlug: canon.slug,
        parentName: canon.name,
        isMain: false,
        isActive: true,
        isDeleted: false,
        deletedBy: 'INTERNAL_CAT_ADMIN_SHOULD_NOT_LEAK',
        deleteReason: 'INTERNAL_CAT_REASON_SHOULD_NOT_LEAK',
        deletedAt: new Date('2026-03-01T00:00:00Z'),
      });
    }
  }

  let simulatedDbError = false;
  const dbErrFactory = () => (simulatedDbError ? new Error('Simulated Atlas timeout') : null);

  const restoreBlog = installModelMock(Blog, () => blogsStore, { forceReject: dbErrFactory });
  const restoreProvider = installModelMock(Provider, () => providersStore, {
    forceReject: dbErrFactory,
  });
  const restoreService = installModelMock(ProviderService, () => servicesStore, {
    forceReject: dbErrFactory,
  });
  const restoreCategory = installModelMock(Category, () => flatCategoryDocs, {
    forceReject: dbErrFactory,
  });

  const origReadyStateDesc = Object.getOwnPropertyDescriptor(mongoose.connection, 'readyState');
  const setDbState = (state) =>
    Object.defineProperty(mongoose.connection, 'readyState', {
      configurable: true,
      get: () => state,
    });
  setDbState(1);

  let shellMode = 'valid'; // 'valid' | 'missing' | 'broken-asset' | 'mismatch'
  let shell304OnMatchingEtag = false;
  let shellGetCount = 0;
  let assetHeadCount = 0;
  let lastIfNoneMatch = '';

  const installMockShellFetcher = () => {
    shellGetCount = 0;
    assetHeadCount = 0;
    lastIfNoneMatch = '';
    _resetShellCacheForTest();
    _setShellFetchImplForTest(async (url, opts = {}) => {
      const parsed = new URL(url);
      if (parsed.pathname === '/_spa.html') {
        shellGetCount++;
        lastIfNoneMatch = opts?.headers?.['If-None-Match'] || '';
        if (shellMode === 'missing') {
          return {
            status: 404,
            headers: { get: () => 'text/html' },
            text: async () => 'Not Found',
          };
        }
        if (shellMode === 'mismatch') {
          const mismatched = realSpaHtml.replace(
            /<meta\s+name=["']x-dealsathi-build["']\s+content=["'][^"']+["']/i,
            '<meta name="x-dealsathi-build" content="deadbeef99999999"'
          );
          return {
            status: 200,
            headers: { get: (k) => (k.toLowerCase() === 'etag' ? '"etag-mismatch"' : 'text/html') },
            text: async () => mismatched,
          };
        }
        if (shell304OnMatchingEtag && lastIfNoneMatch === '"etag-v1"') {
          return {
            status: 304,
            headers: { get: (k) => (k.toLowerCase() === 'etag' ? '"etag-v1"' : '') },
            text: async () => '',
          };
        }
        return {
          status: 200,
          headers: { get: (k) => (k.toLowerCase() === 'etag' ? '"etag-v1"' : 'text/html') },
          text: async () => realSpaHtml,
        };
      }

      if (parsed.pathname.startsWith('/assets/')) {
        if (String(opts?.method || 'GET').toUpperCase() === 'HEAD') {
          assetHeadCount++;
        }
        if (shellMode === 'broken-asset' && parsed.pathname.endsWith('.js')) {
          return {
            status: 404,
            headers: { get: () => 'text/html' },
            text: async () => 'missing',
          };
        }
        return {
          status: 200,
          headers: {
            get: (k) =>
              k.toLowerCase() === 'content-type'
                ? parsed.pathname.endsWith('.css')
                  ? 'text/css'
                  : 'application/javascript'
                : '',
          },
          text: async () => '',
        };
      }

      return { status: 404, headers: { get: () => '' }, text: async () => '' };
    });
  };

  installMockShellFetcher();

  const server = await new Promise((resolve) => {
    const s = app.listen(0, () => resolve(s));
  });
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  try {
    console.log('\n── 1. Request-Time SSR Across All 4 Public Families ──');

    await assertTest('GET /blog serves SSR HTML with build parity, breadcrumbs, and zero Suspense markers', async () => {
      const chrome = await makeRequest(baseUrl, '/blog', {
        headers: { 'User-Agent': 'Mozilla/5.0 Chrome/130.0.0.0' },
      });
      const googlebot = await makeRequest(baseUrl, '/blog', {
        headers: { 'User-Agent': 'Googlebot/2.1 (+http://www.google.com/bot.html)' },
      });
      if (chrome.status !== 200 || googlebot.status !== 200) {
        return `Expected 200/200, got ${chrome.status}/${googlebot.status}`;
      }
      if (!chrome.body.includes(`data-ssr-build="${manifest.buildId}"`)) {
        return 'Missing matching data-ssr-build';
      }
      if (!chrome.body.includes('data-ssr-route="/blog"')) return 'Missing data-ssr-route';
      if (/<!--\$\?-->|hidden id="S:"|\$RC\(/.test(chrome.body)) {
        return 'Detected unexpected React Suspense streaming markers';
      }
      if (!chrome.body.includes('<link rel="canonical" href="https://dealsathi.in/blog" />')) {
        return 'Missing /blog canonical';
      }
      if (!chrome.body.includes('Residential Interior Planning Part 1')) {
        return 'Missing SSR blog article headline';
      }
      if (!chrome.body.includes('href="/blog?page=2"')) {
        return 'Missing crawlable /blog?page=2 pagination link';
      }
      if (chrome.body !== googlebot.body) {
        return 'Chrome and Googlebot responses diverged!';
      }
      return true;
    });

    await assertTest('GET /blog?page=2 returns 200 with unique title/canonical; invalid/out-of-range page returns 404', async () => {
      const p2 = await makeRequest(baseUrl, '/blog?page=2');
      if (p2.status !== 200) return `Expected 200 on page 2, got ${p2.status}`;
      if (!p2.body.includes('(Page 2)')) return 'Missing (Page 2) title differentiation';
      if (!p2.body.includes('<link rel="canonical" href="https://dealsathi.in/blog?page=2" />')) {
        return 'Missing /blog?page=2 canonical';
      }

      for (const badPath of ['/blog?page=0', '/blog?page=abc', '/blog?page=99']) {
        const res = await makeRequest(baseUrl, badPath);
        if (res.status !== 404) return `Expected 404 for ${badPath}, got ${res.status}`;
        if (!res.body.includes('noindex, nofollow')) return `Missing noindex, nofollow on ${badPath}`;
        if (!String(res.headers['cache-control']).includes('no-store')) {
          return `Expected no-store on ${badPath}`;
        }
      }
      return true;
    });

    await assertTest('GET /blog/:slug renders sanitized Markdown and blocks draft/archived/deleted & unpublished defaultBlogs resurrection', async () => {
      const okRes = await makeRequest(baseUrl, '/blog/residential-interior-planning-1');
      if (okRes.status !== 200) return `Expected 200, got ${okRes.status}`;
      if (!okRes.body.includes('<h2') || !okRes.body.includes('<ul')) {
        return 'Expected rendered Markdown headings and list';
      }
      const articleHtml = okRes.body.split('<script id="__DEALSATHI_SSR_DATA__"')[0];
      if (/href=["']\s*javascript:/i.test(okRes.body) || articleHtml.includes('javascript:alert(1)')) {
        return 'Unsafe javascript: link leaked into rendered DOM';
      }

      for (const deadSlug of [
        'draft-secret-guide',
        'archived-secret-guide',
        'deleted-secret-guide',
        'how-to-choose-interior-designer', // exists in defaultBlogs, MUST NOT resurrect when DB is connected & missing!
      ]) {
        const ssrRes = await makeRequest(baseUrl, `/blog/${deadSlug}`);
        const apiRes = await makeRequest(baseUrl, `/api/v1/blogs/${deadSlug}`);
        const legacyRenderRes = await makeRequest(baseUrl, `/render/blog/${deadSlug}`);
        if (ssrRes.status !== 404 || apiRes.status !== 404 || legacyRenderRes.status !== 404) {
          return `Connected-DB slug "${deadSlug}" returned ${ssrRes.status}/${apiRes.status}/${legacyRenderRes.status} instead of 404/404/404`;
        }
      }
      return true;
    });

    await assertTest('Filtered /providers URLs enforce 301 canonicalization, 200 indexable facets, noindex search/thin, and 404 invalid combos', async () => {
      // Non-canonical order & location alias -> 301 redirect
      const redirectOrder = await makeRequest(
        baseUrl,
        '/providers?city=Bengaluru&category=home-construction'
      );
      if (
        redirectOrder.status !== 301 ||
        redirectOrder.headers.location !== '/providers?category=home-construction&city=Bengaluru'
      ) {
        return `Unexpected order redirect: ${redirectOrder.status} -> ${redirectOrder.headers.location}`;
      }

      const redirectAlias = await makeRequest(baseUrl, '/providers?location=delhi%20ncr&page=1');
      if (
        redirectAlias.status !== 301 ||
        redirectAlias.headers.location !== '/providers?city=Delhi+NCR'
      ) {
        return `Unexpected alias redirect: ${redirectAlias.status} -> ${redirectAlias.headers.location}`;
      }

      // Valid indexable filter combo
      const idxRes = await makeRequest(
        baseUrl,
        '/providers?category=home-construction&city=Bengaluru'
      );
      if (idxRes.status !== 200) return `Expected 200 on valid filter, got ${idxRes.status}`;
      if (idxRes.body.includes('noindex')) return 'Valid populated filter incorrectly emitted noindex';
      if (
        !idxRes.body.includes(
          '<link rel="canonical" href="https://dealsathi.in/providers?category=home-construction&amp;city=Bengaluru" />'
        ) &&
        !idxRes.body.includes(
          '<link rel="canonical" href="https://dealsathi.in/providers?category=home-construction&city=Bengaluru" />'
        )
      ) {
        return 'Missing normalized canonical URL on filtered provider listing';
      }
      if (!idxRes.body.includes('Studio Vastu Architects')) {
        return 'Missing SSR provider card inside filtered listing';
      }

      // Search & empty filter -> 200 with noindex, follow
      const searchRes = await makeRequest(baseUrl, '/providers?search=Vastu');
      if (searchRes.status !== 200 || !searchRes.body.includes('noindex, follow')) {
        return `Search query expected 200 + noindex, follow, got ${searchRes.status}`;
      }
      const emptyCityRes = await makeRequest(
        baseUrl,
        '/providers?category=home-construction&city=Shillong'
      );
      if (emptyCityRes.status !== 200 || !emptyCityRes.body.includes('noindex, follow')) {
        return `Empty city filter expected 200 + noindex, follow, got ${emptyCityRes.status}`;
      }

      // Invalid / mismatched / out-of-range -> 404 noindex, nofollow
      for (const badProviderUrl of [
        '/providers?category=not-a-category',
        '/providers?category=home-construction&subcategory=wedding-planning',
        '/providers?page=0',
        '/providers?page=abc',
        '/providers?page=50',
      ]) {
        const res = await makeRequest(baseUrl, badProviderUrl);
        if (res.status !== 404 || !res.body.includes('noindex, nofollow')) {
          return `${badProviderUrl} expected 404 + noindex, nofollow, got ${res.status}`;
        }
      }
      return true;
    });

    await assertTest('GET /providers/:slug enforces P0 zero-leak across SSR HTML, JSON-LD, and #__DEALSATHI_SSR_DATA__, and 404s unverified/revoked', async () => {
      const ok = await makeRequest(baseUrl, '/providers/studio-vastu-architects');
      if (ok.status !== 200) return `Expected 200, got ${ok.status}`;

      // Zero private fields anywhere in full SSR response
      const forbiddenTokens = [
        'private-vastu-leak@example.com',
        'PRIVATE_OWNER_SHARMA',
        'SECRET_STREET_LINE_42_INDIRANAGAR',
        '560038',
        'SECRET_GOOGLE_SUB_999',
        'SECRET_REJECTION_NOTE',
        'INTERNAL_MOD_NOTE',
        'consentToDisplayPhone',
        'publicationStatus',
        'Draft Unapproved Service',
      ];
      for (const token of forbiddenTokens) {
        if (ok.body.includes(token)) {
          return `P0 LEAK: found forbidden token "${token}" in SSR response!`;
        }
      }

      // Approved service MUST be rendered, LocalBusiness JSON-LD must exist cleanly
      if (!ok.body.includes('2BHK Turnkey Interior Package')) {
        return 'Missing approved service package in SSR provider profile';
      }
      const lds = extractJsonLdArray(ok.body);
      const lb = lds.find((s) => s['@type'] === 'LocalBusiness');
      if (!lb || lb.address?.streetAddress || lb.address?.postalCode || lb.telephone !== '9880011223') {
        return `Unexpected LocalBusiness JSON-LD: ${JSON.stringify(lb)}`;
      }
      const ssrJson = extractSsrDataJson(ok.body);
      if (!ssrJson?.page?.provider || ssrJson.page.provider.email || ssrJson.page.provider.pinCode) {
        return 'P0 violation in #__DEALSATHI_SSR_DATA__';
      }

      // Unconsented phone masking check
      const masked = await makeRequest(baseUrl, '/providers/capital-wedding-planners');
      if (masked.status !== 200) return `Expected 200 for masked provider, got ${masked.status}`;
      if (masked.body.includes('9811998877') || masked.body.includes('SECRET_ADDRESS_HAUZ_KHAS')) {
        return 'Leaked unconsented phone or address!';
      }

      // Unverified & revoked -> 404
      for (const slug of ['unverified-builders-inc', 'revoked-builders-inc']) {
        const res = await makeRequest(baseUrl, `/providers/${slug}`);
        if (res.status !== 404 || !res.body.includes('noindex, nofollow')) {
          return `Expected 404 + noindex, nofollow for ${slug}, got ${res.status}`;
        }
      }
      return true;
    });

    await assertTest('Categories & Services SSR routes render live DB/catalog data, schemas, and 404 unknown slugs', async () => {
      for (const route of [
        '/categories',
        '/categories/home-construction',
        '/services',
        '/services/interior-design',
      ]) {
        const res = await makeRequest(baseUrl, route);
        if (res.status !== 200) return `${route} returned ${res.status}`;
      }
      const svcDetail = await makeRequest(baseUrl, '/services/interior-design');
      const lds = extractJsonLdArray(svcDetail.body);
      const types = lds.map((x) => x['@type']);
      if (!types.includes('Service') || !types.includes('FAQPage') || !types.includes('BreadcrumbList')) {
        return `Missing Service/FAQPage/BreadcrumbList JSON-LD: ${types.join(', ')}`;
      }
      const badCat = await makeRequest(baseUrl, '/categories/non-existent-cat');
      const badSvc = await makeRequest(baseUrl, '/services/non-existent-svc');
      if (badCat.status !== 404 || badSvc.status !== 404) {
        return `Expected 404/404 for unknown category/service, got ${badCat.status}/${badSvc.status}`;
      }
      return true;
    });

    await assertTest('SSR <head> strips generic OG/Twitter shell tags across Blog & Provider routes with zero duplicates', async () => {
      const blogRes = await makeRequest(baseUrl, '/blog/residential-interior-planning-1');
      if (blogRes.status !== 200) return `Expected 200 on blog route, got ${blogRes.status}`;
      const blogHeadCheck = assertUniqueRouteHeadMetadata(blogRes.body, {
        routeLabel: '/blog/residential-interior-planning-1',
        expectedTitleIncludes: 'Residential Interior Planning Part 1',
        expectedDescriptionIncludes: 'Structured planning framework #1 across India.',
        expectedCanonical: 'https://dealsathi.in/blog/residential-interior-planning-1',
        expectedOgType: 'article',
      });
      if (blogHeadCheck !== true) return blogHeadCheck;
      if (
        !blogRes.body.includes(
          '<link rel="canonical" href="https://dealsathi.in/blog/residential-interior-planning-1" />'
        )
      ) {
        return 'Missing canonical link on blog SSR route';
      }
      if (extractJsonLdArray(blogRes.body).length < 1 || !extractSsrDataJson(blogRes.body)?.page?.article) {
        return 'Missing JSON-LD or #__DEALSATHI_SSR_DATA__ on blog SSR route';
      }

      const provRes = await makeRequest(baseUrl, '/providers/studio-vastu-architects');
      if (provRes.status !== 200) return `Expected 200 on provider route, got ${provRes.status}`;
      const provHeadCheck = assertUniqueRouteHeadMetadata(provRes.body, {
        routeLabel: '/providers/studio-vastu-architects',
        expectedTitleIncludes: 'Studio Vastu Architects',
        expectedDescriptionIncludes: 'Verified architectural & interior studio in Bengaluru.',
        expectedCanonical: 'https://dealsathi.in/providers/studio-vastu-architects',
        expectedOgType: 'website',
      });
      if (provHeadCheck !== true) return provHeadCheck;
      if (
        !provRes.body.includes(
          '<link rel="canonical" href="https://dealsathi.in/providers/studio-vastu-architects" />'
        )
      ) {
        return 'Missing canonical link on provider SSR route';
      }
      if (extractJsonLdArray(provRes.body).length < 1 || !extractSsrDataJson(provRes.body)?.page?.provider) {
        return 'Missing JSON-LD or #__DEALSATHI_SSR_DATA__ on provider SSR route';
      }

      // Attribute-order variation unit check: swapped content-first & single-quoted meta tags must still be stripped cleanly
      const swappedShellHtml = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <meta name="theme-color" content="#012A7A" />
    <meta name="x-dealsathi-build" content="${manifest.buildId}" />
    <meta name="robots" content="index, follow" />
    <title>Dealsathi — Discover. Connect. Get Things Done.</title>
    <meta content="Generic fallback description" name="description" />
    <meta content="website" property="og:type" />
    <meta content='Dealsathi — Discover. Connect. Get Things Done.' property='og:title' />
    <meta content="Generic fallback description" property="og:description" />
    <meta content="Dealsathi" property="og:site_name" />
    <meta content="https://dealsathi.in/dealsathi-logo.png" property="og:image" />
    <meta content="summary_large_image" name="twitter:card" />
    <meta content='Dealsathi — Discover. Connect. Get Things Done.' name='twitter:title' />
    <meta content="Generic fallback description" name="twitter:description" />
    <meta content="https://dealsathi.in/dealsathi-logo.png" name="twitter:image" />
  </head>
  <body><div id="root"></div></body>
</html>`;
      const assembled = assembleSsrDocument({
        shell: { html: swappedShellHtml, buildId: manifest.buildId },
        routeKey: '/providers/studio-vastu-architects',
        renderedHtml: '<main><h1>Studio Vastu Architects</h1></main>',
        meta: {
          title: 'Studio Vastu Architects — Interior Design in Bengaluru',
          description: 'Studio Vastu Architects verified profile in Bengaluru.',
          canonical: 'https://dealsathi.in/providers/studio-vastu-architects',
          ogType: 'website',
        },
        ssrData: { route: '/providers/studio-vastu-architects', page: { type: 'provider_detail' } },
        ssrMod: { SSR_BUILD_ID: manifest.buildId },
      });
      const swappedCheck = assertUniqueRouteHeadMetadata(assembled.html, {
        routeLabel: 'swapped-attr-order',
        expectedTitleIncludes: 'Studio Vastu Architects',
        expectedDescriptionIncludes: 'Studio Vastu Architects verified profile',
        expectedCanonical: 'https://dealsathi.in/providers/studio-vastu-architects',
        expectedOgType: 'website',
      });
      if (swappedCheck !== true) return swappedCheck;
      if (!assembled.html.includes('<meta name="robots" content="index, follow" />')) {
        return 'swapped-attr-order: expected <meta name="robots"> preserved';
      }
      return true;
    });

    console.log('\n── 2. Shell Compatibility & Fail-Closed 503 Safety ──');

    await assertTest('Missing /_spa.html shell fails closed with HTTP 503 + no-store (never stale fallback)', async () => {
      shellMode = 'missing';
      _resetShellCacheForTest();
      installMockShellFetcher();
      const res = await makeRequest(baseUrl, '/blog');
      if (res.status !== 503) return `Expected 503 when shell missing, got ${res.status}`;
      if (!String(res.headers['cache-control']).includes('no-store')) {
        return `Expected no-store header, got ${res.headers['cache-control']}`;
      }
      return true;
    });

    await assertTest('Broken /assets/*.js referenced in /_spa.html fails closed with HTTP 503 + no-store', async () => {
      shellMode = 'broken-asset';
      installMockShellFetcher();
      const res = await makeRequest(baseUrl, '/providers');
      if (res.status !== 503) return `Expected 503 on broken JS asset, got ${res.status}`;
      if (!String(res.headers['cache-control']).includes('no-store')) {
        return 'Expected no-store header on asset mismatch 503';
      }
      return true;
    });

    await assertTest('Rolling-deploy buildId mismatch marks data-ssr-mode="csr-mismatch" and omits data-ssr-build', async () => {
      shellMode = 'mismatch';
      installMockShellFetcher();
      const res = await makeRequest(baseUrl, '/categories');
      if (res.status !== 200) return `Expected 200 with safe csr-mismatch flag, got ${res.status}`;
      if (!res.body.includes('data-ssr-mode="csr-mismatch"')) {
        return 'Missing data-ssr-mode="csr-mismatch" attribute';
      }
      if (res.body.includes('data-ssr-build=')) {
        return 'data-ssr-build must be omitted when build IDs differ';
      }
      shellMode = 'valid';
      installMockShellFetcher();
      return true;
    });

    await assertTest('ETag 304 Not Modified revalidates assets via HEAD, retains shell without refetch, and fails closed 503 if revalidated asset breaks', async () => {
      shellMode = 'valid';
      shell304OnMatchingEtag = false;
      installMockShellFetcher();

      // 1. Cold fetch returns 200 + ETag and populates cache
      const coldRes = await makeRequest(baseUrl, '/blog');
      if (coldRes.status !== 200) return `Expected initial 200, got ${coldRes.status}`;
      if (shellGetCount !== 1 || lastIfNoneMatch !== '' || assetHeadCount < 2) {
        return `Unexpected cold fetch metrics: gets=${shellGetCount}, ifNoneMatch="${lastIfNoneMatch}", head=${assetHeadCount}`;
      }
      const cache1 = seoShellService.getCacheStatus();
      if (!cache1.cached || cache1.etag !== '"etag-v1"') {
        return `Expected cached shell with "etag-v1", got ${JSON.stringify(cache1)}`;
      }

      // 2. Second request within TTL hits in-memory cache (no HTTP refetch or asset HEAD)
      const headAfterCold = assetHeadCount;
      const warmRes = await makeRequest(baseUrl, '/providers');
      if (warmRes.status !== 200) return `Expected warm cache 200, got ${warmRes.status}`;
      if (shellGetCount !== 1 || assetHeadCount !== headAfterCold) {
        return `Expected cache hit within TTL: gets=${shellGetCount}, head=${assetHeadCount} vs ${headAfterCold}`;
      }

      // 3. Expire TTL deterministically -> backend sends If-None-Match, gets 304, re-probes assets via HEAD, and retains cached shell
      _expireShellCacheForTest();
      shell304OnMatchingEtag = true;
      const expiredCache = seoShellService.getCacheStatus();
      if (!expiredCache.cached || expiredCache.ageMs < 60_000) {
        return `Expected expired cache entry before conditional fetch: ${JSON.stringify(expiredCache)}`;
      }

      const revalRes = await makeRequest(baseUrl, '/blog/residential-interior-planning-1');
      if (revalRes.status !== 200) return `Expected 200 using retained shell on 304, got ${revalRes.status}`;
      if (shellGetCount !== 2) return `Expected conditional fetch #2 after TTL expiry, got ${shellGetCount}`;
      if (lastIfNoneMatch !== '"etag-v1"') {
        return `Expected outgoing If-None-Match="etag-v1", got "${lastIfNoneMatch}"`;
      }
      if (assetHeadCount <= headAfterCold) {
        return `Expected asset HEAD revalidation on 304: ${assetHeadCount} <= ${headAfterCold}`;
      }
      const revalMetaCheck = assertUniqueRouteHeadMetadata(revalRes.body, {
        routeLabel: '/blog/residential-interior-planning-1 (after 304)',
        expectedTitleIncludes: 'Residential Interior Planning Part 1',
        expectedDescriptionIncludes: 'Structured planning framework #1 across India.',
        expectedCanonical: 'https://dealsathi.in/blog/residential-interior-planning-1',
        expectedOgType: 'article',
      });
      if (revalMetaCheck !== true) return revalMetaCheck;

      const cache2 = seoShellService.getCacheStatus();
      if (!cache2.cached || cache2.etag !== '"etag-v1"' || cache2.ageMs >= 10_000) {
        return `Expected refreshed TTL cache state after 304, got ${JSON.stringify(cache2)}`;
      }

      // 4. Subsequent request within refreshed TTL reuses retained shell cleanly
      const headAfter304 = assetHeadCount;
      const post304Res = await makeRequest(baseUrl, '/providers/studio-vastu-architects');
      if (post304Res.status !== 200 || shellGetCount !== 2 || assetHeadCount !== headAfter304) {
        return `Expected cache reuse after 304 refresh: status=${post304Res.status}, gets=${shellGetCount}`;
      }

      // 5. If 304 returns after TTL expiry while an asset HEAD fails (404), fail closed 503 + no-store and drop cache
      _expireShellCacheForTest();
      shellMode = 'broken-asset';
      const failed304Res = await makeRequest(baseUrl, '/blog');
      if (failed304Res.status !== 503) {
        return `Expected fail-closed 503 when asset HEAD fails on 304, got ${failed304Res.status}`;
      }
      if (!String(failed304Res.headers['cache-control']).includes('no-store')) {
        return `Expected Cache-Control: no-store on failed 304, got ${failed304Res.headers['cache-control']}`;
      }
      if (seoShellService.getCacheStatus().cached) {
        return 'Expected shell cache cleared after failed 304 asset validation';
      }

      shellMode = 'valid';
      shell304OnMatchingEtag = false;
      installMockShellFetcher();
      return true;
    });

    await assertTest('DB disconnect & query failure fail safely with HTTP 503 + no-store across SSR and /sitemap.xml', async () => {
      setDbState(0);
      const ssrOffline = await makeRequest(baseUrl, '/blog');
      const sitemapOffline = await makeRequest(baseUrl, '/sitemap.xml');
      if (ssrOffline.status !== 503 || sitemapOffline.status !== 503) {
        return `Expected 503/503 when DB disconnected, got ${ssrOffline.status}/${sitemapOffline.status}`;
      }
      if (!String(sitemapOffline.headers['cache-control']).includes('no-store')) {
        return 'Sitemap 503 must emit Cache-Control: no-store';
      }

      setDbState(1);
      simulatedDbError = true;
      const sitemapErr = await makeRequest(baseUrl, '/sitemap.xml');
      const blogErr = await makeRequest(baseUrl, '/blog/residential-interior-planning-1');
      simulatedDbError = false;
      if (sitemapErr.status !== 503 || blogErr.status !== 503) {
        return `Expected 503/503 on DB timeout, got ${sitemapErr.status}/${blogErr.status}`;
      }
      return true;
    });

    console.log('\n── 3. Dynamic Sitemap Filtered URLs & Set-Identity Guards ──');

    await assertTest('GET /sitemap.xml includes /services and finite distinct filtered /providers URLs', async () => {
      const sm = await makeRequest(baseUrl, '/sitemap.xml');
      if (sm.status !== 200) return `Expected 200, got ${sm.status}`;
      if (!sm.body.includes('<loc>https://dealsathi.in/services</loc>')) {
        return 'Missing /services in sitemap.xml';
      }
      if (!sm.body.includes('<loc>https://dealsathi.in/providers?category=home-construction</loc>')) {
        return 'Missing populated category filter URL in sitemap.xml';
      }
      if (sm.body.includes('sample-placeholder-co')) {
        return 'Dev sample provider leaked into sitemap.xml';
      }
      if (sm.body.includes('city=Mumbai')) {
        return 'Dev-sample-only Mumbai filter leaked into sitemap.xml';
      }
      if (sm.body.includes('unverified-builders-inc')) {
        return 'Unverified provider leaked into sitemap.xml';
      }
      return true;
    });

    console.log('\n── 4. Isolated /seo-probe/* Status Passthrough Endpoints ──');

    await assertTest('/seo-probe/* returns deterministic 200, 301, 404, 503 with no-store and zero PII', async () => {
      const p200 = await makeRequest(baseUrl, '/seo-probe/status-200?foo=bar&city=Bengaluru');
      if (
        p200.status !== 200 ||
        !String(p200.headers['cache-control']).includes('no-store') ||
        !p200.body.includes('Bengaluru')
      ) {
        return `Unexpected /seo-probe/status-200 result (${p200.status})`;
      }

      const p301 = await makeRequest(baseUrl, '/seo-probe/status-301');
      if (
        p301.status !== 301 ||
        p301.headers.location !== '/seo-probe/status-200?from=probe-301'
      ) {
        return `Unexpected /seo-probe/status-301 (${p301.status} -> ${p301.headers.location})`;
      }

      const p301Evil = await makeRequest(
        baseUrl,
        '/seo-probe/status-301?to=https://evil.example.com'
      );
      if (p301Evil.headers.location !== '/seo-probe/status-200?from=probe-301') {
        return `Open redirect not prevented: ${p301Evil.headers.location}`;
      }

      const p404 = await makeRequest(baseUrl, '/seo-probe/status-404');
      if (p404.status !== 404 || !String(p404.headers['cache-control']).includes('no-store')) {
        return `Unexpected /seo-probe/status-404 (${p404.status})`;
      }

      const p503 = await makeRequest(baseUrl, '/seo-probe/status-503');
      if (
        p503.status !== 503 ||
        p503.headers['retry-after'] !== '60' ||
        !String(p503.headers['cache-control']).includes('no-store')
      ) {
        return `Unexpected /seo-probe/status-503 (${p503.status})`;
      }
      return true;
    });

    console.log('\n── 5. Audit Hardening & Build Signature Cross-OS Determinism ──');

    await assertTest('SSR /blog & /blog/:slug strip moderation metadata, /providers dev-sample emits noindex, and /services matches catalog cleanly', async () => {
      const blogListRes = await makeRequest(baseUrl, '/blog');
      const blogDetailRes = await makeRequest(baseUrl, '/blog/residential-interior-planning-1');
      for (const forbidden of ['INTERNAL_ADMIN_SHOULD_NOT_LEAK', 'INTERNAL_REASON_SHOULD_NOT_LEAK']) {
        if (blogListRes.body.includes(forbidden) || blogDetailRes.body.includes(forbidden)) {
          return `Blog SSR leaked internal moderation field: ${forbidden}`;
        }
      }

      const sampleProvRes = await makeRequest(baseUrl, '/providers/sample-placeholder-co');
      if (sampleProvRes.status !== 200) return `Expected 200 for sample-placeholder-co, got ${sampleProvRes.status}`;
      if (!sampleProvRes.body.includes('<meta name="robots" content="noindex, nofollow" />')) {
        return 'Expected noindex, nofollow on isDevSample provider profile';
      }
      if (!String(sampleProvRes.headers['cache-control']).includes('no-store')) {
        return `Expected no-store on isDevSample provider profile, got ${sampleProvRes.headers['cache-control']}`;
      }
      const sampleLds = extractJsonLdArray(sampleProvRes.body);
      if (sampleLds.some((s) => s['@type'] === 'LocalBusiness')) {
        return 'LocalBusiness JSON-LD must not be emitted for isDevSample provider';
      }

      const servicesRes = await makeRequest(baseUrl, '/services');
      if (servicesRes.status !== 200) return `Expected 200 for /services, got ${servicesRes.status}`;
      const servicesHeadAndDom = servicesRes.body.split('<script id="__DEALSATHI_SSR_DATA__"')[0];
      if (/CA consulting|coaching/i.test(servicesHeadAndDom)) {
        return 'Found unbacked service wording (CA consulting / coaching) in /services head/DOM';
      }
      if (!servicesHeadAndDom.includes('interior design, home renovation, wedding planning, and website development on Dealsathi.')) {
        return 'Missing updated accurate curated services description on /services';
      }
      if (!servicesHeadAndDom.includes('href="/services"')) {
        return 'Missing Footer crawlable href="/services" link';
      }
      return true;
    });

    await assertTest('Build signature is deterministic across repeated runs, CRLF/LF (incl. _redirects), and lockfile churn', async () => {
      const frontendRoot = path.resolve(__dirname, '../frontend');
      const sig1 = computeFrontendBuildSignature(frontendRoot);
      const sig2 = computeFrontendBuildSignature(frontendRoot);
      if (sig1.buildId !== sig2.buildId || sig1.buildId !== manifest.buildId) {
        return `Repeated buildId mismatch: ${sig1.buildId} vs ${sig2.buildId} vs manifest=${manifest.buildId}`;
      }

      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dealsathi-sig-'));
      try {
        fs.cpSync(frontendRoot, tmpDir, {
          recursive: true,
          filter: (src) => {
            const name = path.basename(src);
            return name !== 'node_modules' && name !== 'dist';
          },
        });

        const baseTmpSig = computeFrontendBuildSignature(tmpDir);
        if (baseTmpSig.buildId !== sig1.buildId) {
          return `Copied frontend tree signature drifted: ${baseTmpSig.buildId} vs ${sig1.buildId}`;
        }

        // 1. Simulate Windows CRLF checkout on extensionless _redirects & src/App.jsx
        const redirectsPath = path.join(tmpDir, 'public', '_redirects');
        fs.writeFileSync(
          redirectsPath,
          fs.readFileSync(redirectsPath, 'utf8').replace(/\r\n/g, '\n').replace(/\n/g, '\r\n'),
          'utf8'
        );
        const appPath = path.join(tmpDir, 'src', 'App.jsx');
        fs.writeFileSync(
          appPath,
          fs.readFileSync(appPath, 'utf8').replace(/\r\n/g, '\n').replace(/\n/g, '\r\n'),
          'utf8'
        );
        const crlfSig = computeFrontendBuildSignature(tmpDir);
        if (crlfSig.buildId !== sig1.buildId) {
          return `CRLF conversion on _redirects/src changed buildId: ${crlfSig.buildId} vs ${sig1.buildId}`;
        }

        // 2. Simulate Render `npm install` touching package-lock formatting & devDependency playwright
        const lockPath = path.join(tmpDir, 'package-lock.json');
        const lockJson = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
        if (lockJson.packages?.['node_modules/playwright']) {
          lockJson.packages['node_modules/playwright'].version = '9.99.0-simulated';
        }
        lockJson.simulatedNpmMetadata = true;
        fs.writeFileSync(lockPath, `${JSON.stringify(lockJson, null, 4)}\r\n`, 'utf8');
        const lockChurnSig = computeFrontendBuildSignature(tmpDir);
        if (lockChurnSig.buildId !== sig1.buildId) {
          return `Lockfile devDep/format churn altered buildId: ${lockChurnSig.buildId} vs ${sig1.buildId}`;
        }

        // 3. Real runtime dependency change (`react`) MUST change buildId
        if (lockJson.packages?.['node_modules/react']) {
          lockJson.packages['node_modules/react'].version = '19.99.0-simulated';
          fs.writeFileSync(lockPath, JSON.stringify(lockJson, null, 2), 'utf8');
          const runtimeBumpSig = computeFrontendBuildSignature(tmpDir);
          if (runtimeBumpSig.buildId === sig1.buildId) {
            return 'Upgrading runtime dependency (react) failed to invalidate buildId';
          }
        }
      } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
      return true;
    });

    console.log('\n── 6. Real SSR HTTP 404 Handling & API/Route Isolation ──');

    const assertHtml404Response = (res, label) => {
      if (res.status !== 404) return `${label}: expected HTTP 404, got ${res.status}`;
      const contentType = String(res.headers['content-type'] || '').toLowerCase();
      if (!contentType.includes('text/html')) {
        return `${label}: expected text/html content-type, got "${contentType}"`;
      }
      const xRobots = String(res.headers['x-robots-tag'] || '').toLowerCase();
      if (!xRobots.includes('noindex') || !xRobots.includes('nofollow')) {
        return `${label}: missing X-Robots-Tag noindex, nofollow (got "${res.headers['x-robots-tag']}")`;
      }
      if (!String(res.headers['cache-control'] || '').includes('no-store')) {
        return `${label}: expected Cache-Control: no-store, got "${res.headers['cache-control']}"`;
      }
      if (!res.body.includes('<meta name="robots" content="noindex, nofollow" />')) {
        return `${label}: missing <meta name="robots" content="noindex, nofollow" />`;
      }
      if (/<link\b[^>]*rel=["']canonical["']/i.test(res.body) || /property=["']og:url["']/i.test(res.body)) {
        return `${label}: 404 HTML must not emit canonical or og:url`;
      }
      if (!res.body.includes('<title>Page Not Found (404) — Dealsathi</title>')) {
        return `${label}: missing NotFoundPage <title>`;
      }
      if (!res.body.includes('Page Not Found')) {
        return `${label}: missing NotFoundPage content`;
      }
      const ogTitles = res.body.match(/property=["']og:title["']/gi) || [];
      const twitterTitles = res.body.match(/name=["']twitter:title["']/gi) || [];
      if (ogTitles.length !== 1 || twitterTitles.length !== 1) {
        return `${label}: unexpected OG/Twitter tag count (${ogTitles.length}/${twitterTitles.length})`;
      }
      if (res.body.includes('data-ssr-mode="csr-mismatch"')) {
        return `${label}: unexpected csr-mismatch build state`;
      }
      return true;
    };

    await assertTest('Unmatched browser GET routes (top-level, nested, query-string, encoded) return real SSR HTML 404 with noindex and zero canonical', async () => {
      const cases = [
        { path: '/non-existent-audit-path-999', label: 'top-level unknown' },
        { path: '/missing-section/deep/page-404', label: 'nested unknown' },
        {
          path: '/non-existent-audit-path-999?category=home-construction&search=Architect&page=1',
          label: 'unknown with query params',
        },
        { path: '/unknown%20path%20404', label: 'percent-encoded unknown' },
        { path: '/about', label: 'frontend static path on backend 404' },
      ];
      for (const tc of cases) {
        const res = await makeRequest(baseUrl, tc.path, {
          headers: { Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8' },
        });
        const check = assertHtml404Response(res, tc.label);
        if (check !== true) return check;
        if (tc.label !== 'frontend static path on backend 404') {
          if (!res.body.includes(`data-ssr-build="${manifest.buildId}"`)) {
            return `${tc.label}: missing matching data-ssr-build="${manifest.buildId}"`;
          }
        }
      }
      const malformedRes = await makeRequest(baseUrl, '/%E0%A4%A', {
        headers: { Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8' },
      });
      if (malformedRes.status !== 400 && malformedRes.status !== 404) {
        return `malformed percent encoding: expected 400 or 404 (not 200/500), got ${malformedRes.status}`;
      }
      return true;
    });

    await assertTest('Existing invalid-slug 404s, API/JSON/non-GET 404s, /health, /sitemap.xml, and /seo-probe/* remain completely intact', async () => {
      const invalidEntitySlugs = [
        '/blog/invalid-non-existent-blog-slug-audit-999',
        '/providers/invalid-non-existent-provider-slug-audit-999',
        '/categories/invalid-non-existent-category-slug-audit-999',
        '/services/invalid-non-existent-service-slug-audit-999',
      ];
      for (const route of invalidEntitySlugs) {
        const res = await makeRequest(baseUrl, route);
        if (
          res.status !== 404 ||
          !res.body.includes('noindex, nofollow') ||
          !String(res.headers['cache-control'] || '').includes('no-store')
        ) {
          return `Invalid slug ${route} failed expected 404/noindex/no-store (${res.status})`;
        }
      }

      const json404Cases = [
        { path: '/api/v1/unknown', method: 'GET', headers: {} },
        {
          path: '/api/v1/unknown',
          method: 'GET',
          headers: { Accept: 'text/html,application/xhtml+xml' },
        },
        {
          path: '/non-existent-audit-path-999',
          method: 'GET',
          headers: { Accept: 'application/json' },
        },
        { path: '/admin/non-existent-portal-page', method: 'GET', headers: { Accept: 'text/html' } },
        { path: '/non-existent-audit-path-999', method: 'POST', headers: { Accept: 'text/html' } },
        { path: '/missing-asset.json', method: 'GET', headers: { Accept: '*/*' } },
      ];
      for (const tc of json404Cases) {
        const res = await makeRequest(baseUrl, tc.path, { method: tc.method, headers: tc.headers });
        const ct = String(res.headers['content-type'] || '').toLowerCase();
        if (res.status !== 404 || !ct.includes('application/json')) {
          return `Expected JSON 404 for ${tc.method} ${tc.path}, got ${res.status} (${ct})`;
        }
        const parsed = JSON.parse(res.body);
        if (parsed.success !== false) {
          return `Expected success=false JSON 404 body for ${tc.path}`;
        }
      }

      const healthRes = await makeRequest(baseUrl, '/health');
      if (healthRes.status !== 200 || JSON.parse(healthRes.body).status !== 'ok') {
        return `Unexpected /health response: ${healthRes.status}`;
      }
      const sitemapRes = await makeRequest(baseUrl, '/sitemap.xml');
      if (sitemapRes.status !== 200 || !String(sitemapRes.headers['content-type'] || '').includes('xml')) {
        return `Unexpected /sitemap.xml response: ${sitemapRes.status}`;
      }
      const probe200 = await makeRequest(baseUrl, '/seo-probe/status-200');
      const probe301 = await makeRequest(baseUrl, '/seo-probe/status-301');
      if (probe200.status !== 200 || probe301.status !== 301) {
        return `Unexpected /seo-probe statuses: ${probe200.status}/${probe301.status}`;
      }
      return true;
    });

    console.log('\n── 7. P0 Blog Crawler Parity, defaultBlogs Detail Fail-Closed & Markdown XSS Hardening ──');

    await assertTest('Published blog returns equivalent SEO HTML, Article JSON-LD, Markdown hierarchy, internal links, and XSS sanitization across Googlebot, browser, and /render/blog', async () => {
      const targetPath = '/blog/residential-interior-planning-2';
      const botRes = await makeRequest(baseUrl, targetPath, {
        headers: { 'User-Agent': 'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)' },
      });
      const browserRes = await makeRequest(baseUrl, targetPath, {
        headers: {
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/126.0.0.0 Safari/537.36',
          Accept: 'text/html,application/xhtml+xml',
        },
      });
      const legacyRes = await makeRequest(baseUrl, '/render/blog/residential-interior-planning-2', {
        headers: { 'User-Agent': 'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)' },
      });

      for (const [name, res] of [
        ['Googlebot /blog/:slug', botRes],
        ['Browser /blog/:slug', browserRes],
        ['Legacy /render/blog/:slug', legacyRes],
      ]) {
        if (res.status !== 200) return `${name}: expected 200, got ${res.status}`;
        if (!res.body.includes('<title>Residential Interior Planning Part 2 — Dealsathi</title>')) {
          return `${name}: missing expected <title>`;
        }
        if (!res.body.includes('Structured planning framework #2 across India.')) {
          return `${name}: missing expected meta description`;
        }
        if (!res.body.includes('<link rel="canonical" href="https://dealsathi.in/blog/residential-interior-planning-2" />')) {
          return `${name}: missing self-referencing canonical`;
        }
        if (
          !res.body.includes('property="og:type" content="article"') ||
          !res.body.includes('name="twitter:card" content="summary_large_image"')
        ) {
          return `${name}: missing OG or Twitter article metadata`;
        }
        if (!res.body.includes('property="og:image" content="https://dealsathi.in/dealsathi-logo.png"')) {
          return `${name}: unsafe javascript: coverImage did not fall back safely to logo`;
        }
        const lds = extractJsonLdArray(res.body);
        const articleLd = lds.find((x) => x['@type'] === 'Article');
        if (!articleLd || articleLd.mainEntityOfPage?.['@id'] !== 'https://dealsathi.in/blog/residential-interior-planning-2') {
          return `${name}: invalid or missing Article JSON-LD`;
        }

        // Semantic H2/H3, lists, bold, internal/external links parity + XSS safety
        const contentSection = res.body.split('<script id="__DEALSATHI_SSR_DATA__"')[0];
        for (const required of [
          '<h2',
          'Demoted Heading Should Be H2',
          'Section Heading 2',
          '<h3',
          'Detailed Checklist Subsection',
          '<ul',
          '<ol',
          '<strong',
          'bold guidance',
          'href="/services/interior-design"',
          'href="/providers"',
          'href="/get-quote"',
          'href="https://dealsathi.in/categories"',
        ]) {
          if (!contentSection.includes(required)) {
            return `${name}: missing rendered Markdown structure "${required}"`;
          }
        }

        for (const forbidden of [
          'href="javascript:',
          'href="data:',
          'href="//evil.com',
          'href="/\\evil.com',
          '<script>window.__xss=1</script>',
          '<img src=x',
        ]) {
          if (contentSection.includes(forbidden)) {
            return `${name}: unsafe XSS/URL markup survived into rendered HTML: ${forbidden}`;
          }
        }
        if (!contentSection.includes('BadBackslash') || !contentSection.includes('&lt;script&gt;window.__xss=1&lt;/script&gt;')) {
          return `${name}: expected sanitized label text and escaped script tag`;
        }
      }
      return true;
    });

    await assertTest('Detail endpoints fail closed (503 + no defaultBlogs resurrection) when DB is disconnected, while /api/v1/blogs escapes category regex & preserves offline list preview', async () => {
      // Safe category regex metacharacter check while DB connected
      const badRegexRes = await makeRequest(
        baseUrl,
        `/api/v1/blogs?category=${encodeURIComponent('Home & (Draft) [v1]+')}`
      );
      if (badRegexRes.status !== 200 || !Array.isArray(JSON.parse(badRegexRes.body).data?.blogs)) {
        return `Expected 200 safe empty array for regex-metachar category, got ${badRegexRes.status}`;
      }
      const listRes = await makeRequest(baseUrl, '/api/v1/blogs');
      if (listRes.body.includes('INTERNAL_ADMIN_SHOULD_NOT_LEAK') || listRes.body.includes('INTERNAL_REASON_SHOULD_NOT_LEAK')) {
        return 'GET /api/v1/blogs leaked internal deletion fields';
      }

      // Now simulate DB disconnection: detail endpoints must return 503 and NEVER resurrect defaultBlogs
      setDbState(0);
      try {
        for (const detailPath of [
          '/blog/how-to-choose-interior-designer',
          '/render/blog/how-to-choose-interior-designer',
          '/api/v1/blogs/how-to-choose-interior-designer',
        ]) {
          const dRes = await makeRequest(baseUrl, detailPath);
          if (dRes.status !== 503 || !String(dRes.headers['cache-control'] || '').includes('no-store')) {
            return `Detail endpoint ${detailPath} when DB disconnected returned ${dRes.status} (expected 503 + no-store)`;
          }
          if (dRes.body.includes('45 to 75 working days')) {
            return `Detail endpoint ${detailPath} resurrected hardcoded defaultBlogs body while DB disconnected`;
          }
        }

        // Preserve intentional offline fallback in /api/v1/blogs list (without exposing article content)
        const offlineList = await makeRequest(baseUrl, '/api/v1/blogs');
        if (offlineList.status !== 200) {
          return `Expected offline list preview 200 on /api/v1/blogs, got ${offlineList.status}`;
        }
        const parsedList = JSON.parse(offlineList.body);
        if (!Array.isArray(parsedList.data?.blogs) || parsedList.data.blogs.length === 0) {
          return 'Expected safe disconnected list preview on /api/v1/blogs';
        }
        if (parsedList.data.blogs.some((b) => Object.prototype.hasOwnProperty.call(b, 'content'))) {
          return 'Offline list preview unexpectedly exposed full article content';
        }
      } finally {
        setDbState(1);
      }
      return true;
    });

    await assertTest('SSR 404 stays 404 when DB is offline or Category lookup rejects, HEAD unknown returns 404 headers, missing shell fails 503, DB blog list failure returns 503, and backslash vs relative coverImage sanitize properly', async () => {
      // 1. Unknown HTML GET when MongoDB is disconnected -> still HTTP 404 HTML + noindex + no-store
      setDbState(0);
      try {
        const offline404 = await makeRequest(baseUrl, '/non-existent-offline-audit', {
          headers: { Accept: 'text/html,application/xhtml+xml' },
        });
        const checkOffline = assertHtml404Response(offline404, 'DB-offline unknown HTML 404');
        if (checkOffline !== true) return checkOffline;
      } finally {
        setDbState(1);
      }

      // 2. Category service rejection during HTML 404 rendering -> falls back to canonical seed & still HTTP 404 HTML
      simulatedDbError = true;
      try {
        const catErr404 = await makeRequest(baseUrl, '/non-existent-cat-err-audit', {
          headers: { Accept: 'text/html,application/xhtml+xml' },
        });
        const checkCatErr = assertHtml404Response(catErr404, 'Category-rejection unknown HTML 404');
        if (checkCatErr !== true) return checkCatErr;

        // 5. Blog list DB query failure while DB connected -> fail closed 503 + Cache-Control: no-store
        const listDbErr = await makeRequest(baseUrl, '/api/v1/blogs');
        if (
          listDbErr.status !== 503 ||
          !String(listDbErr.headers['cache-control'] || '').includes('no-store')
        ) {
          return `Expected 503 + no-store on GET /api/v1/blogs DB failure, got ${listDbErr.status} (${listDbErr.headers['cache-control']})`;
        }
      } finally {
        simulatedDbError = false;
      }

      // 4. HEAD unknown route returns 404 + X-Robots-Tag: noindex, nofollow + Cache-Control: no-store + text/html
      const headUnknown = await makeRequest(baseUrl, '/non-existent-audit-path-999', {
        method: 'HEAD',
        headers: { Accept: 'text/html,application/xhtml+xml' },
      });
      if (
        headUnknown.status !== 404 ||
        !String(headUnknown.headers['content-type'] || '').toLowerCase().includes('text/html') ||
        !String(headUnknown.headers['x-robots-tag'] || '').toLowerCase().includes('noindex') ||
        !String(headUnknown.headers['x-robots-tag'] || '').toLowerCase().includes('nofollow') ||
        !String(headUnknown.headers['cache-control'] || '').includes('no-store')
      ) {
        return `HEAD /non-existent-audit-path-999 failed expected headers: status=${headUnknown.status}, headers=${JSON.stringify(headUnknown.headers)}`;
      }

      // 6 & 7. Unsafe backslash coverImage rejected -> logo fallback; valid relative coverImage preserved across SSR & legacy /render/blog
      const unsafeBackslashSsr = await makeRequest(baseUrl, '/blog/residential-interior-planning-3');
      const unsafeBackslashLegacy = await makeRequest(baseUrl, '/render/blog/residential-interior-planning-3');
      for (const [label, res] of [
        ['SSR backslash coverImage', unsafeBackslashSsr],
        ['Legacy backslash coverImage', unsafeBackslashLegacy],
      ]) {
        if (res.status !== 200) return `${label}: expected 200, got ${res.status}`;
        const headAndDom = res.body.split('<script id="__DEALSATHI_SSR_DATA__"')[0];
        if (headAndDom.includes('evil.com/steal.png')) {
          return `${label}: unsafe backslash coverImage leaked into head/DOM`;
        }
        if (!headAndDom.includes('property="og:image" content="https://dealsathi.in/dealsathi-logo.png"')) {
          return `${label}: expected fallback to dealsathi-logo.png on og:image`;
        }
        if (!headAndDom.includes('name="twitter:image" content="https://dealsathi.in/dealsathi-logo.png"')) {
          return `${label}: expected fallback to dealsathi-logo.png on twitter:image`;
        }
        const articleLd = extractJsonLdArray(headAndDom).find((x) => x['@type'] === 'Article');
        if (articleLd?.image !== 'https://dealsathi.in/dealsathi-logo.png') {
          return `${label}: expected fallback dealsathi-logo.png in Article JSON-LD image, got ${articleLd?.image}`;
        }
      }

      const validRelativeSsr = await makeRequest(baseUrl, '/blog/residential-interior-planning-4');
      const validRelativeLegacy = await makeRequest(baseUrl, '/render/blog/residential-interior-planning-4');
      for (const [label, res] of [
        ['SSR relative coverImage', validRelativeSsr],
        ['Legacy relative coverImage', validRelativeLegacy],
      ]) {
        if (res.status !== 200) return `${label}: expected 200, got ${res.status}`;
        if (!res.body.includes('property="og:image" content="https://dealsathi.in/custom-cover.png"')) {
          return `${label}: valid relative coverImage not resolved on og:image`;
        }
        if (!res.body.includes('name="twitter:image" content="https://dealsathi.in/custom-cover.png"')) {
          return `${label}: valid relative coverImage not resolved on twitter:image`;
        }
        const articleLd = extractJsonLdArray(res.body).find((x) => x['@type'] === 'Article');
        if (articleLd?.image !== 'https://dealsathi.in/custom-cover.png') {
          return `${label}: expected https://dealsathi.in/custom-cover.png in Article JSON-LD image, got ${articleLd?.image}`;
        }
      }

      // 3. Missing /_spa.html fails closed with 503 + no-store on unknown HTML route
      shellMode = 'missing';
      _resetShellCacheForTest();
      installMockShellFetcher();
      try {
        const missingShell404 = await makeRequest(baseUrl, '/non-existent-audit-path-999', {
          headers: { Accept: 'text/html,application/xhtml+xml' },
        });
        if (
          missingShell404.status !== 503 ||
          !String(missingShell404.headers['cache-control'] || '').includes('no-store')
        ) {
          return `Expected 503 + no-store when /_spa.html missing on unknown HTML route, got ${missingShell404.status}`;
        }
      } finally {
        shellMode = 'valid';
        _resetShellCacheForTest();
        installMockShellFetcher();
      }
      return true;
    });

    console.log('\n── 8. Step 3 Phase A: Category & Service SEO, Schema, Hygiene & Query Hardening ──');

    await assertTest('Phase A: Homepage & Service links, authored metaTitle, heading hierarchy, and grounded Service JSON-LD', async () => {
      const catList = await makeRequest(baseUrl, '/categories');
      if (catList.status !== 200) return `Expected 200 on /categories, got ${catList.status}`;
      const catHeadDom = catList.body.split('<script id="__DEALSATHI_SSR_DATA__"')[0];
      const catH2Pos = catHeadDom.indexOf('<h2');
      const catH3Pos = catHeadDom.indexOf('<h3');
      if (catH2Pos === -1 || catH3Pos === -1 || catH2Pos > catH3Pos) {
        return `Invalid heading hierarchy on /categories (h2=${catH2Pos}, h3=${catH3Pos})`;
      }

      const svcList = await makeRequest(baseUrl, '/services');
      if (svcList.status !== 200) return `Expected 200 on /services, got ${svcList.status}`;
      const svcHeadDom = svcList.body.split('<script id="__DEALSATHI_SSR_DATA__"')[0];
      const svcH2Pos = svcHeadDom.indexOf('<h2');
      const svcH3Pos = svcHeadDom.indexOf('<h3');
      if (svcH2Pos === -1 || svcH3Pos === -1 || svcH2Pos > svcH3Pos) {
        return `Invalid heading hierarchy on /services (h2=${svcH2Pos}, h3=${svcH3Pos})`;
      }
      if (!svcHeadDom.includes('href="/services"') || !catHeadDom.includes('href="/services"')) {
        return 'Missing Navbar link href="/services" in SSR DOM';
      }

      const svcDetail = await makeRequest(baseUrl, '/services/interior-design');
      if (svcDetail.status !== 200) return `Expected 200 on /services/interior-design, got ${svcDetail.status}`;
      const svcDetailHeadDom = svcDetail.body.split('<script id="__DEALSATHI_SSR_DATA__"')[0];
      if (!svcDetailHeadDom.includes('<title>Interior Design Services in India — Dealsathi</title>')) {
        return 'ServiceDetailPage did not emit authored service.metaTitle in SSR HTML';
      }
      if (!svcDetailHeadDom.includes('<link rel="canonical" href="https://dealsathi.in/services/interior-design" />')) {
        return 'Missing canonical link on /services/interior-design';
      }
      if (svcDetailHeadDom.includes('/providers?search=')) {
        return 'Found inappropriate noindex /providers?search= link on /services/interior-design';
      }
      if (!svcDetailHeadDom.includes('/providers?category=home-construction&amp;subcategory=interior-design') && !svcDetailHeadDom.includes('/providers?category=home-construction&subcategory=interior-design')) {
        return 'Missing canonical /providers?category=home-construction&subcategory=interior-design link';
      }
      const interiorLd = extractJsonLdArray(svcDetailHeadDom).find((x) => x['@type'] === 'Service');
      if (
        !interiorLd ||
        interiorLd.serviceType !== 'Interior Design' ||
        interiorLd.category !== 'Home & Construction' ||
        !Array.isArray(interiorLd.areaServed) ||
        !interiorLd.areaServed.some((a) => a['@type'] === 'Place' && a.name === 'Mumbai') ||
        interiorLd.aggregateRating ||
        interiorLd.offers
      ) {
        return `Unexpected Interior Design Service JSON-LD: ${JSON.stringify(interiorLd)}`;
      }

      const webDev = await makeRequest(baseUrl, '/services/website-development');
      if (webDev.status !== 200) return `Expected 200 on /services/website-development, got ${webDev.status}`;
      const webLd = extractJsonLdArray(webDev.body).find((x) => x['@type'] === 'Service');
      if (!webLd || webLd.areaServed?.['@type'] !== 'Country' || webLd.areaServed?.name !== 'India') {
        return `Unexpected Website Development areaServed: ${JSON.stringify(webLd)}`;
      }

      const emptyCat = await makeRequest(baseUrl, '/categories/business-property');
      if (emptyCat.status !== 200) return `Expected 200 on /categories/business-property, got ${emptyCat.status}`;
      const emptyColLd = extractJsonLdArray(emptyCat.body).find((x) => x['@type'] === 'CollectionPage');
      if (emptyColLd?.mainEntity && Array.isArray(emptyColLd.mainEntity.itemListElement) && emptyColLd.mainEntity.itemListElement.length === 0) {
        return `Category CollectionPage emitted empty itemListElement: ${JSON.stringify(emptyColLd)}`;
      }
      return true;
    });

    await assertTest('Phase A: Public Category DTO strips internal moderation/deletion keys across API and SSR payloads', async () => {
      const apiList = await makeRequest(baseUrl, '/api/v1/categories');
      if (apiList.status !== 200) return `Expected 200 on /api/v1/categories, got ${apiList.status}`;
      const apiDetail = await makeRequest(baseUrl, '/api/v1/categories/home-construction');
      if (apiDetail.status !== 200) return `Expected 200 on /api/v1/categories/home-construction, got ${apiDetail.status}`;
      const ssrCat = await makeRequest(baseUrl, '/categories');
      const ssrData = extractSsrDataJson(ssrCat.body);

      const forbiddenKeys = [
        'isDeleted',
        'deletedAt',
        'deletedBy',
        'deleteReason',
        'createdAt',
        'updatedAt',
        'totalSubcategories',
        'activeSubcategories',
        'inactiveSubcategories',
      ];
      for (const [label, payload] of [
        ['GET /api/v1/categories', apiList.body],
        ['GET /api/v1/categories/home-construction', apiDetail.body],
        ['SSR #__DEALSATHI_SSR_DATA__.categories', JSON.stringify(ssrData?.categories || [])],
      ]) {
        if (String(payload).includes('INTERNAL_CAT_ADMIN_SHOULD_NOT_LEAK') || String(payload).includes('INTERNAL_CAT_REASON_SHOULD_NOT_LEAK')) {
          return `${label}: leaked internal deletion audit value`;
        }
        for (const key of forbiddenKeys) {
          if (new RegExp(`"${key}"\\s*:`).test(String(payload))) {
            return `${label}: exposed forbidden moderation/timestamp field "${key}"`;
          }
        }
      }
      return true;
    });

    await assertTest('Phase A: Category & Service sample-provider DB gating excludes sample & unverified records before pagination', async () => {
      const newestSample = {
        _id: oid(99),
        businessName: 'Newest Interior Sample Listing',
        slug: 'newest-interior-sample-listing',
        category: 'Home & Construction',
        categorySlug: 'home-construction',
        subcategory: 'Interior Design',
        subcategorySlug: 'interior-design',
        services: ['Interior Design'],
        keywords: ['interior design'],
        city: 'Bengaluru',
        verificationStatus: 'VERIFIED',
        publicationStatus: 'PUBLISHED',
        isDeleted: false,
        isDevSample: true,
        publishedAt: new Date('2026-12-31T00:00:00Z'),
      };
      const absentSampleUnverified = {
        _id: oid(100),
        businessName: 'Legacy Absent Flag Unverified',
        slug: 'legacy-absent-flag-unverified',
        category: 'Home & Construction',
        categorySlug: 'home-construction',
        subcategory: 'Interior Design',
        subcategorySlug: 'interior-design',
        services: ['Interior Design'],
        city: 'Bengaluru',
        verificationStatus: 'UNVERIFIED',
        publicationStatus: 'PUBLISHED',
        isDeleted: false,
        publishedAt: new Date('2026-12-30T00:00:00Z'),
      };
      providersStore.push(newestSample, absentSampleUnverified);
      try {
        const apiPaged = await makeRequest(baseUrl, '/api/v1/providers?category=home-construction&page=1&limit=1');
        if (apiPaged.status !== 200) return `Expected 200, got ${apiPaged.status}`;
        const parsed = JSON.parse(apiPaged.body);
        const list = parsed.data?.providers || [];
        if (parsed.data?.total !== 1 || list.length !== 1 || list[0].slug !== 'studio-vastu-architects') {
          return `Pre-pagination exclusion failed: total=${parsed.data?.total}, slugs=${list.map((p) => p.slug).join(',')}`;
        }

        const svcSsr = await makeRequest(baseUrl, '/services/interior-design');
        if (svcSsr.status !== 200) return `Expected 200 on /services/interior-design, got ${svcSsr.status}`;
        if (svcSsr.body.includes('Newest Interior Sample Listing') || svcSsr.body.includes('Legacy Absent Flag Unverified')) {
          return 'Sample or unverified provider leaked into /services/interior-design SSR';
        }
        return true;
      } finally {
        providersStore.splice(-2, 2);
      }
    });

    await assertTest('Phase A: Category/Service 404 headers, trailing-slash 301s, and unexpected query handling', async () => {
      for (const [badRoute, expectedTitleText] of [
        ['/categories/non-existent-cat', 'Category Not Found — Dealsathi'],
        ['/categories/non-existent-cat/', 'Category Not Found — Dealsathi'],
        ['/services/non-existent-svc', 'Service Not Found — Dealsathi'],
        ['/services/non-existent-svc/', 'Service Not Found — Dealsathi'],
      ]) {
        const res = await makeRequest(baseUrl, badRoute);
        const xRobots = String(res.headers['x-robots-tag'] || '').toLowerCase();
        if (
          res.status !== 404 ||
          !String(res.headers['content-type'] || '').toLowerCase().includes('text/html') ||
          !xRobots.includes('noindex') ||
          !xRobots.includes('nofollow') ||
          !String(res.headers['cache-control'] || '').includes('no-store') ||
          !res.body.includes('<meta name="robots" content="noindex, nofollow" />') ||
          /<link\b[^>]*rel=["']canonical["']/i.test(res.body) ||
          /property=["']og:url["']/i.test(res.body) ||
          !res.body.includes(expectedTitleText)
        ) {
          return `${badRoute}: failed 404/noindex/no-store/headers check (status=${res.status}, x-robots=${res.headers['x-robots-tag']}, cache=${res.headers['cache-control']})`;
        }
      }

      for (const [rawPath, expectedLoc] of [
        ['/categories/', '/categories'],
        ['/categories/?utm_source=meta', '/categories?utm_source=meta'],
        ['/categories/home-construction/', '/categories/home-construction'],
        ['/categories/Home-Construction', '/categories/home-construction'],
        ['/services/', '/services'],
        ['/services/?ref=nav', '/services?ref=nav'],
        ['/services/interior-design/', '/services/interior-design'],
        ['/services/Interior-Design', '/services/interior-design'],
      ]) {
        const res = await makeRequest(baseUrl, rawPath);
        if (res.status !== 301 || res.headers.location !== expectedLoc) {
          return `${rawPath}: expected 301 -> "${expectedLoc}", got ${res.status} -> "${res.headers.location}"`;
        }
      }

      const headSlash = await makeRequest(baseUrl, '/services/', { method: 'HEAD' });
      if (headSlash.status !== 301 || headSlash.headers.location !== '/services') {
        return `HEAD /services/: expected 301 -> /services, got ${headSlash.status} -> ${headSlash.headers.location}`;
      }

      for (const [paramUrl, expectedCanonical] of [
        ['/categories?utm_source=audit&foo=bar', 'https://dealsathi.in/categories'],
        ['/categories/home-construction?ref=campaign', 'https://dealsathi.in/categories/home-construction'],
        ['/services?unexpected=1', 'https://dealsathi.in/services'],
        ['/services/interior-design?utm_medium=cpc', 'https://dealsathi.in/services/interior-design'],
      ]) {
        const res = await makeRequest(baseUrl, paramUrl);
        if (res.status !== 200) return `${paramUrl}: expected 200, got ${res.status}`;
        if (!String(res.headers['cache-control'] || '').includes('no-store')) {
          return `${paramUrl}: expected Cache-Control: no-store for parameterized variant, got ${res.headers['cache-control']}`;
        }
        if (!res.body.includes(`<link rel="canonical" href="${expectedCanonical}" />`)) {
          return `${paramUrl}: missing canonical ${expectedCanonical}`;
        }
      }
      return true;
    });

    await assertTest('SSR cutover routing parity: uniform blog/provider 404 X-Robots-Tag, trailing-slash 301s with query preservation, and portal isolation', async () => {
      // 1. Invalid blog & provider 404s emit HTTP X-Robots-Tag: noindex, nofollow + no-store (GET & HEAD)
      for (const badRoute of [
        '/blog?page=0',
        '/blog?page=abc',
        '/blog?page=99',
        '/blog/missing-post-slash/',
        '/providers?category=not-a-category',
        '/providers?page=50',
        '/providers/missing-provider-slash/',
      ]) {
        for (const method of ['GET', 'HEAD']) {
          const res = await makeRequest(baseUrl, badRoute, { method });
          const xRobots = String(res.headers['x-robots-tag'] || '').toLowerCase();
          if (
            res.status !== 404 ||
            !xRobots.includes('noindex') ||
            !xRobots.includes('nofollow') ||
            !String(res.headers['cache-control'] || '').includes('no-store')
          ) {
            return `${method} ${badRoute}: expected 404 + X-Robots-Tag noindex, nofollow + no-store (got status=${res.status}, x-robots="${res.headers['x-robots-tag']}", cache="${res.headers['cache-control']}")`;
          }
        }
      }

      // 2. Trailing-slash & case normalization across /blog & /providers/:slug preserve query strings cleanly
      for (const [rawPath, expectedLoc] of [
        ['/blog/', '/blog'],
        ['/blog/?page=2', '/blog?page=2'],
        ['/blog/residential-interior-planning-1/', '/blog/residential-interior-planning-1'],
        ['/blog/Residential-Interior-Planning-1?utm_source=cutover', '/blog/residential-interior-planning-1?utm_source=cutover'],
        ['/providers/studio-vastu-architects/', '/providers/studio-vastu-architects'],
        ['/providers/Studio-Vastu-Architects?ref=dir', '/providers/studio-vastu-architects?ref=dir'],
      ]) {
        const res = await makeRequest(baseUrl, rawPath);
        if (res.status !== 301 || res.headers.location !== expectedLoc) {
          return `${rawPath}: expected 301 -> "${expectedLoc}", got ${res.status} -> "${res.headers.location}"`;
        }
      }

      // 3. Protected SPA portal namespaces and non-HTML extensions never fall into HTML 404 even if forwarded
      for (const isolatedPath of ['/admin', '/admin/login', '/provider', '/provider/dashboard', '/assets/missing-chunk.js']) {
        const res = await makeRequest(baseUrl, isolatedPath, {
          headers: { Accept: 'text/html,application/xhtml+xml' },
        });
        const ct = String(res.headers['content-type'] || '').toLowerCase();
        if (res.status !== 404 || !ct.includes('application/json')) {
          return `${isolatedPath}: expected JSON 404 isolation on backend, got ${res.status} (${ct})`;
        }
      }

      return true;
    });

    await assertTest('Provider filter URLs canonicalize alphabetically without 301 loops under Render CDN query sorting (category + city + page + subcategory)', async () => {
      // Simulates Render Static Site external rewrite proxy: sorts query parameter keys alphabetically and URL-encodes values
      const simulateRenderProxyUrl = (rawUrl) => {
        const parsed = new URL(rawUrl, 'https://dealsathi.in');
        const entries = Array.from(parsed.searchParams.entries()).sort(([a], [b]) =>
          a.localeCompare(b)
        );
        const sortedParams = new URLSearchParams();
        for (const [k, v] of entries) sortedParams.append(k, v);
        const qs = sortedParams.toString();
        return qs ? `${parsed.pathname}?${qs}` : parsed.pathname;
      };

      const baseProvLen = providersStore.length;
      try {
        // Add 12 more Bengaluru Interior Design providers + 1 Civil Engineering provider so page=2 & distinct subcategory sitemap entries are valid (200)
        for (let i = 1; i <= 12; i++) {
          providersStore.push({
            _id: oid(600 + i),
            businessName: `Bengaluru Interior Studio ${i}`,
            slug: `bengaluru-interior-studio-${i}`,
            description: 'Verified residential interior firm in Bengaluru.',
            category: 'Home & Construction',
            categorySlug: 'home-construction',
            subcategory: 'Interior Design',
            subcategorySlug: 'interior-design',
            services: ['Interior Design'],
            keywords: ['interior'],
            experienceYears: 5,
            city: 'Bengaluru',
            state: 'Karnataka',
            serviceAreas: ['Bengaluru'],
            verificationStatus: 'VERIFIED',
            publicationStatus: 'PUBLISHED',
            isDeleted: false,
            isDevSample: false,
            searchTokens: ['interior', 'design', 'bengaluru'],
            locationTokens: ['bengaluru', 'karnataka'],
            publishedAt: new Date(Date.UTC(2026, 2, 1 + i)),
            updatedAt: new Date(Date.UTC(2026, 2, 1 + i)),
          });
        }
        providersStore.push({
          _id: oid(650),
          businessName: 'Deccan Home Renovations Bengaluru',
          slug: 'deccan-home-renovations-bengaluru',
          description: 'Turnkey remodeling & renovation contractors in Bengaluru.',
          category: 'Home & Construction',
          categorySlug: 'home-construction',
          subcategory: 'Home Renovation',
          subcategorySlug: 'home-renovation',
          services: ['Home Renovation'],
          keywords: ['renovation'],
          experienceYears: 9,
          city: 'Bengaluru',
          state: 'Karnataka',
          serviceAreas: ['Bengaluru'],
          verificationStatus: 'VERIFIED',
          publicationStatus: 'PUBLISHED',
          isDeleted: false,
          isDevSample: false,
          searchTokens: ['home', 'renovation', 'remodeling'],
          locationTokens: ['bengaluru', 'karnataka'],
          publishedAt: new Date('2026-03-15T10:00:00Z'),
          updatedAt: new Date('2026-03-15T10:00:00Z'),
        });
        providersStore.push({
          _id: oid(651),
          businessName: 'Sahyadri Interior Studio Pune',
          slug: 'sahyadri-interior-studio-pune',
          description: 'Turnkey interior architects in Pune.',
          category: 'Home & Construction',
          categorySlug: 'home-construction',
          subcategory: 'Interior Design',
          subcategorySlug: 'interior-design',
          services: ['Interior Design'],
          keywords: ['interior'],
          experienceYears: 6,
          city: 'Pune',
          state: 'Maharashtra',
          serviceAreas: ['Pune'],
          verificationStatus: 'VERIFIED',
          publicationStatus: 'PUBLISHED',
          isDeleted: false,
          isDevSample: false,
          searchTokens: ['interior', 'design', 'pune'],
          locationTokens: ['pune', 'maharashtra'],
          publishedAt: new Date('2026-03-16T10:00:00Z'),
          updatedAt: new Date('2026-03-16T10:00:00Z'),
        });

        // 1. Canonical 4-param URL is already alphabetical and returns 200 on repeated requests with 0 redirects
        const expectedFourParamPath =
          '/providers?category=home-construction&city=Bengaluru&page=2&subcategory=interior-design';
        for (const attempt of [1, 2, 3]) {
          const directCanonical = await makeRequest(baseUrl, expectedFourParamPath);
          if (directCanonical.status !== 200) {
            return `Repeated canonical request #${attempt} failed: status=${directCanonical.status} loc=${directCanonical.headers.location}`;
          }
          const expectedPrevHref =
            'href="/providers?category=home-construction&amp;city=Bengaluru&amp;subcategory=interior-design"';
          if (!directCanonical.body.includes(expectedPrevHref)) {
            return `SSR pagination Previous link on ${expectedFourParamPath} did not use alphabetical parameter order`;
          }
          if (
            !directCanonical.body.includes(
              '<link rel="canonical" href="https://dealsathi.in/providers?category=home-construction&amp;city=Bengaluru&amp;page=2&amp;subcategory=interior-design" />'
            ) &&
            !directCanonical.body.includes(
              '<link rel="canonical" href="https://dealsathi.in/providers?category=home-construction&city=Bengaluru&page=2&subcategory=interior-design" />'
            )
          ) {
            return `4-param SSR page=2 canonical mismatch on attempt #${attempt}`;
          }
        }

        // 2. Permutations forwarded through simulated Render proxy resolve directly (0 redirects, 0 loops)
        const preSortedPermutations = [
          '/providers?category=home-construction&subcategory=interior-design&city=Bengaluru&page=2',
          '/providers?subcategory=interior-design&page=2&city=Bengaluru&category=home-construction',
          '/providers?page=2&city=Bengaluru&category=home-construction&subcategory=interior-design',
          '/providers?category=events-lifestyle&subcategory=wedding-planning&city=Delhi%20NCR',
          '/providers?subcategory=wedding-planning&city=Delhi+NCR&category=events-lifestyle',
        ];
        for (const rawInput of preSortedPermutations) {
          const proxiedPath = simulateRenderProxyUrl(rawInput);
          const proxiedRes = await makeRequest(baseUrl, proxiedPath);
          if (proxiedRes.status !== 200) {
            return `Render-proxied "${rawInput}" -> "${proxiedPath}" expected direct 200 (0 redirects), got ${proxiedRes.status} -> ${proxiedRes.headers.location}`;
          }
        }

        // 3. Direct un-proxied permutations & Render-proxied trailing-slash / alias / case normalizations ALWAYS terminate in <= 1 redirect without looping
        const normalizeVariants = [
          '/providers?subcategory=interior-design&page=2&city=Bengaluru&category=home-construction',
          '/providers/?location=bengaluru&subcategory=Interior-Design&category=Home-Construction&page=1',
          '/providers?location=delhi%20ncr&category=events-lifestyle&subcategory=wedding-planning',
          '/providers?subcategory=interior-design',
        ];
        for (const variant of normalizeVariants) {
          for (const viaProxy of [false, true]) {
            let cur = viaProxy ? simulateRenderProxyUrl(variant) : variant;
            let hops = 0;
            let finalRes = null;
            while (hops < 4) {
              const res = await makeRequest(baseUrl, cur);
              if (res.status >= 300 && res.status < 400 && res.headers.location) {
                cur = viaProxy
                  ? simulateRenderProxyUrl(res.headers.location)
                  : res.headers.location;
                hops++;
                continue;
              }
              finalRes = res;
              break;
            }
            if (!finalRes || finalRes.status !== 200 || hops > 1) {
              return `Redirect loop or multi-hop failure for "${variant}" (viaProxy=${viaProxy}): hops=${hops}, status=${finalRes?.status}, lastUrl=${cur}`;
            }
            // Repeated follow-up request on settled location must also stay 200 (0 redirects)
            const repeat = await makeRequest(baseUrl, viaProxy ? simulateRenderProxyUrl(cur) : cur);
            if (repeat.status !== 200) {
              return `Settled URL "${cur}" did not remain 200 on repeat: ${repeat.status} -> ${repeat.headers.location}`;
            }
          }
        }

        // 4. Unit verification on evaluateProviderFilterRequest for mixed-case / city spaces & query order
        const directEval = evaluateProviderFilterRequest({
          originalUrl:
            '/providers?subcategory=interior-design&page=2&city=New+Delhi&category=home-construction',
          query: {
            subcategory: 'interior-design',
            page: '2',
            city: 'New Delhi',
            category: 'home-construction',
          },
          categories: CANONICAL_MAIN_CATEGORIES,
          siteUrl: 'https://dealsathi.in',
        });
        if (
          directEval.action !== 'redirect' ||
          directEval.location !==
            '/providers?category=home-construction&city=New+Delhi&page=2&subcategory=interior-design'
        ) {
          return `Unexpected unit canonical location: ${JSON.stringify(directEval)}`;
        }
        const proxiedEval = evaluateProviderFilterRequest({
          originalUrl: simulateRenderProxyUrl(directEval.location),
          query: {
            category: 'home-construction',
            city: 'New Delhi',
            page: '2',
            subcategory: 'interior-design',
          },
          categories: CANONICAL_MAIN_CATEGORIES,
          siteUrl: 'https://dealsathi.in',
        });
        if (proxiedEval.action !== 'render') {
          return `Unit redirect loop detected after Render sort: ${JSON.stringify(proxiedEval)}`;
        }

        // 5. Reordered interactive search params remain 200 noindex, follow with zero redirects
        for (const searchPath of [
          '/providers?city=Bengaluru&search=Vastu',
          '/providers?search=Vastu&city=Bengaluru',
          '/providers?city=Bengaluru&service=Interior',
        ]) {
          const searchRes = await makeRequest(baseUrl, searchPath);
          if (searchRes.status !== 200 || !searchRes.body.includes('noindex, follow')) {
            return `Interactive search "${searchPath}" expected 200 + noindex, follow, got ${searchRes.status}`;
          }
        }

        // 6. Sitemap emits alphabetical category + city + subcategory URL that serves 200 directly with zero redirect
        const smRes = await makeRequest(baseUrl, '/sitemap.xml');
        const expectedSmUrl =
          'https://dealsathi.in/providers?category=home-construction&amp;city=Bengaluru&amp;subcategory=interior-design';
        if (!smRes.body.includes(expectedSmUrl)) {
          return `Sitemap missing alphabetical facet URL ${expectedSmUrl}`;
        }
        const smDirect = await makeRequest(
          baseUrl,
          '/providers?category=home-construction&city=Bengaluru&subcategory=interior-design'
        );
        if (smDirect.status !== 200) {
          return `Sitemap facet URL redirected or failed: ${smDirect.status} -> ${smDirect.headers.location}`;
        }
      } finally {
        providersStore.length = baseProvLen;
      }

      return true;
    });

    await assertTest('Phase 3: Uppercase SSR path canonicalization, /blog?page=1 301, Article headline/date/links, 404 H1, and robots.txt rules', async () => {
      // 1. Uppercase & mixed path prefix 301 canonicalization across all SSR list & detail routes + interactive search
      const caseRedirects = [
        ['/BLOG', '/blog'],
        ['/BLOG/?page=2', '/blog?page=2'],
        ['/blog?page=1', '/blog'],
        ['/blog?page=1&utm_source=audit', '/blog?utm_source=audit'],
        ['/Blog/residential-interior-planning-1', '/blog/residential-interior-planning-1'],
        ['/Categories', '/categories'],
        ['/Categories/home-construction', '/categories/home-construction'],
        ['/Services', '/services'],
        ['/Services/interior-design', '/services/interior-design'],
        ['/Providers', '/providers'],
        ['/Providers?city=Bengaluru', '/providers?city=Bengaluru'],
        ['/Providers?search=Vastu', '/providers?search=Vastu'],
        ['/providers/?search=Vastu', '/providers?search=Vastu'],
        ['/Providers/studio-vastu-architects', '/providers/studio-vastu-architects'],
      ];
      for (const [rawPath, expectedLoc] of caseRedirects) {
        const res = await makeRequest(baseUrl, rawPath);
        if (res.status !== 301 || res.headers.location !== expectedLoc) {
          return `${rawPath}: expected 301 -> "${expectedLoc}", got ${res.status} -> "${res.headers.location}"`;
        }
        const followRes = await makeRequest(baseUrl, res.headers.location);
        if (followRes.status !== 200) {
          return `Follow-up to "${res.headers.location}" from "${rawPath}" failed with ${followRes.status}`;
        }
      }

      // 2. Article JSON-LD headline uses article.title (not suffixed metaTitle), visible <time>, canonical category breadcrumb & sidebar fallback CTA
      const b1 = await makeRequest(baseUrl, '/blog/residential-interior-planning-1');
      if (b1.status !== 200) return `Expected 200 for b1, got ${b1.status}`;
      const b1Lds = extractJsonLdArray(b1.body);
      const articleLd = b1Lds.find((x) => x['@type'] === 'Article');
      const bcLd = b1Lds.find((x) => x['@type'] === 'BreadcrumbList');
      if (!articleLd || articleLd.headline !== 'Residential Interior Planning Part 1') {
        return `Expected Article.headline="Residential Interior Planning Part 1", got ${articleLd?.headline}`;
      }
      if (!bcLd?.itemListElement?.some((it) => it.item === 'https://dealsathi.in/categories/home-construction')) {
        return `Expected canonical category breadcrumb item in BlogDetailPage BreadcrumbList: ${JSON.stringify(bcLd)}`;
      }
      const b1HeadAndBody = b1.body.split('<script id="__DEALSATHI_SSR_DATA__"')[0];
      if (!/<time\b[^>]*datetime=/i.test(b1HeadAndBody)) {
        return 'Missing visible <time dateTime=...> publication date on BlogDetailPage SSR HTML';
      }
      if (b1HeadAndBody.includes('/blog?category=')) {
        return 'BlogDetailPage still emits noindex /blog?category= breadcrumb link';
      }

      // Article without relatedServiceSlug falls back cleanly to canonical category & providers CTA
      blogsStore.push({
        _id: oid(189),
        title: 'Digital Advisory Guide Without Curated Service',
        slug: 'digital-advisory-no-related-service',
        excerpt: 'Guideline for hiring digital agencies.',
        content: '## Scope\n\nCheck agency credentials.',
        category: 'Digital & Professional Services',
        tags: ['Advisory'],
        status: 'published',
        isDeleted: false,
        isDevSample: false,
        relatedServiceSlug: '',
        publishedAt: new Date(Date.UTC(2026, 2, 10)),
        updatedAt: new Date(Date.UTC(2026, 2, 10)),
        author: { name: 'Editorial Desk', role: 'Lead' },
      });
      try {
        const bNoSvc = await makeRequest(baseUrl, '/blog/digital-advisory-no-related-service');
        if (bNoSvc.status !== 200) return `Expected 200 for bNoSvc, got ${bNoSvc.status}`;
        const bNoSvcHtml = bNoSvc.body.split('<script id="__DEALSATHI_SSR_DATA__"')[0];
        if (
          !bNoSvcHtml.includes('href="/categories/digital-professional"') ||
          !bNoSvcHtml.includes('href="/providers?category=digital-professional"')
        ) {
          return 'Missing canonical category/providers fallback CTA links on BlogDetailPage without relatedServiceSlug';
        }
      } finally {
        blogsStore.pop();
      }

      // 3. Entity 404 pages render semantic <h1>
      for (const badEntity of [
        '/blog/missing-post-h1-check',
        '/providers/missing-prov-h1-check',
        '/categories/missing-cat-h1-check',
        '/services/missing-svc-h1-check',
      ]) {
        const res = await makeRequest(baseUrl, badEntity);
        const h1Count = (res.body.match(/<h1\b[^>]*>/gi) || []).length;
        if (res.status !== 404 || h1Count !== 1) {
          return `${badEntity}: expected status=404 and h1Count=1, got status=${res.status}, h1Count=${h1Count}`;
        }
      }

      // 4. robots.txt blocks private portals without accidentally blocking /providers
      const robotsTxt = fs.readFileSync(
        path.resolve(__dirname, '../frontend/public/robots.txt'),
        'utf8'
      );
      if (
        !robotsTxt.includes('Disallow: /provider/') ||
        !robotsTxt.includes('Disallow: /render/') ||
        !robotsTxt.includes('Disallow: /seo-probe') ||
        /^Disallow:\s*\/provider\s*$/im.test(robotsTxt)
      ) {
        return `Unexpected robots.txt directives:\n${robotsTxt}`;
      }

      return true;
    });
  } finally {
    _resetShellCacheForTest();
    if (origReadyStateDesc) {
      Object.defineProperty(mongoose.connection, 'readyState', origReadyStateDesc);
    }
    restoreBlog();
    restoreProvider();
    restoreService();
    restoreCategory();
    server.close();
  }

  console.log('\n============================================================');
  console.log(`  Unified SSR & Probe Suite: ${passed} PASSED, ${failed} FAILED / ${passed + failed} total`);
  console.log('============================================================\n');

  process.exit(failed > 0 ? 1 : 0);
}

run().catch((err) => {
  console.error('Fatal suite error:', err);
  process.exit(1);
});
