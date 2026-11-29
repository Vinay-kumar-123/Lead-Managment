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

function makeRequest(baseUrl, reqPath, { headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const url = new URL(reqPath, baseUrl);
    http
      .get(
        {
          hostname: url.hostname,
          port: url.port,
          path: url.pathname + url.search,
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
      )
      .on('error', reject);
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
    blogsStore.push({
      _id: oid(100 + i),
      title: `Residential Interior Planning Part ${i}`,
      slug: `residential-interior-planning-${i}`,
      excerpt: `Structured planning framework #${i} for homeowners.`,
      content: `## Section Heading ${i}\n\nCheck [Interior Service](/services/interior-design) and [Unsafe](javascript:alert(1)).\n\n- Milestone **one**\n- Milestone *two*`,
      category: 'Home & Construction',
      tags: ['Interior Design', 'Budgeting'],
      coverImage: '',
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
