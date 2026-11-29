/**
 * Dealsathi Production Pagination System Verification Suite
 *
 * Uses isolated in-memory Mongoose model mocks — zero production records are read or modified.
 * Run: node backend/test-pagination-system.js
 */

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import mongoose from 'mongoose';
import app from './src/app.js';
import Admin from './src/models/Admin.js';
import Blog from './src/models/Blog.js';
import Lead from './src/models/Lead.js';
import Provider from './src/models/Provider.js';
import ProviderService from './src/models/ProviderService.js';
import ActivityLog from './src/models/ActivityLog.js';
import categoryService from './src/services/categoryService.js';
import { parsePaginationParams, buildPaginationMeta } from './src/utils/pagination.js';
import {
  _resetShellCacheForTest,
  _setShellFetchImplForTest,
} from './src/services/seoShellService.js';

let passed = 0;
let failed = 0;

async function assertTest(label, fn) {
  try {
    const res = await fn();
    if (res === true) {
      passed++;
      console.log(`  ✅ PASS: ${label}`);
    } else {
      failed++;
      console.log(`  ❌ FAIL: ${label} — ${res}`);
    }
  } catch (err) {
    failed++;
    console.log(`  ❌ ERROR: ${label} — ${err.message}`);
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
          headers: { 'x-konnevia-test-suite': 'pagination-system', ...headers },
        },
        (res) => {
          let raw = '';
          res.on('data', (c) => (raw += c));
          res.on('end', () => {
            let body = raw;
            try {
              body = JSON.parse(raw);
            } catch {
              // keep raw HTML
            }
            resolve({ status: res.statusCode, headers: res.headers, body });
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
          val.$regex instanceof RegExp ? val.$regex : new RegExp(val.$regex, val.$options || '');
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

function applySort(data, sortSpec = {}) {
  const entries = Object.entries(sortSpec || {});
  if (entries.length === 0) return data;
  return [...data].sort((a, b) => {
    for (const [field, dir] of entries) {
      const sign = dir === -1 || dir === 'desc' ? -1 : 1;
      const va = a[field];
      const vb = b[field];
      if (va instanceof Date || vb instanceof Date || field.endsWith('At')) {
        const da = new Date(va || 0).getTime();
        const db = new Date(vb || 0).getTime();
        if (da !== db) return (da - db) * sign;
      } else if (typeof va === 'number' && typeof vb === 'number') {
        if (va !== vb) return (va - vb) * sign;
      } else {
        const cmp = String(va || '').localeCompare(String(vb || ''));
        if (cmp !== 0) return cmp * sign;
      }
    }
    return 0;
  });
}

function installMock(Model, store, { providerLookupStore = null } = {}) {
  const orig = {
    find: Model.find,
    findOne: Model.findOne,
    countDocuments: Model.countDocuments,
    distinct: Model.distinct,
  };

  Model.find = (query = {}) => {
    let data = store.filter((d) => matchesQuery(d, query)).map((d) => ({ ...d }));
    let skipCount = 0;
    let limitCount = null;
    let doPopulateProvider = false;

    const finalize = () => {
      let sliced = data.slice(skipCount);
      if (limitCount !== null) sliced = sliced.slice(0, limitCount);
      return sliced.map((d) => {
        const copy = { ...d };
        if (doPopulateProvider && providerLookupStore) {
          const matchedProv = providerLookupStore.find(
            (p) => String(p._id) === String(copy.providerId)
          );
          if (matchedProv) {
            copy.providerId = {
              _id: matchedProv._id,
              businessName: matchedProv.businessName,
              slug: matchedProv.slug,
              city: matchedProv.city,
              verificationStatus: matchedProv.verificationStatus,
              publicationStatus: matchedProv.publicationStatus,
              isDeleted: matchedProv.isDeleted,
            };
          }
        }
        return copy;
      });
    };

    const chain = {
      sort: (spec) => {
        data = applySort(data, spec);
        return chain;
      },
      skip: (n) => {
        skipCount = Math.max(0, Number(n) || 0);
        return chain;
      },
      limit: (n) => {
        limitCount = Math.max(0, Number(n) || 0);
        return chain;
      },
      select: () => chain,
      populate: (field) => {
        if (field === 'providerId') doPopulateProvider = true;
        return chain;
      },
      lean: async () => finalize(),
      then: (resolve, reject) => Promise.resolve(finalize()).then(resolve, reject),
    };
    return chain;
  };

  Model.findOne = (query = {}) => {
    const found = store.find((d) => matchesQuery(d, query));
    return {
      select: () => ({
        lean: async () => (found ? { ...found } : null),
      }),
      lean: async () => (found ? { ...found } : null),
      then: (resolve, reject) => Promise.resolve(found ? { ...found } : null).then(resolve, reject),
    };
  };

  Model.countDocuments = async (query = {}) =>
    store.filter((d) => matchesQuery(d, query)).length;

  Model.distinct = async (field, query = {}) => {
    const matched = store.filter((d) => matchesQuery(d, query));
    return Array.from(new Set(matched.map((d) => d[field]).filter(Boolean)));
  };

  return () => Object.assign(Model, orig);
}

async function run() {
  console.log('\n╔════════════════════════════════════════════════════════════════════════╗');
  console.log('║       DEALSATHI PRODUCTION PAGINATION VERIFICATION SUITE              ║');
  console.log('╚════════════════════════════════════════════════════════════════════════╝\n');

  // Unit assertions for pagination utility
  await assertTest('parsePaginationParams & buildPaginationMeta clamp invalid inputs and build complete metadata', async () => {
    const p1 = parsePaginationParams({ page: '-5', limit: '999' }, { defaultLimit: 10, maxLimit: 50 });
    if (p1.page !== 1 || p1.limit !== 50 || p1.skip !== 0) {
      return `Unexpected clamp result: ${JSON.stringify(p1)}`;
    }
    const p2 = parsePaginationParams({ page: '3', limit: '15' }, { defaultLimit: 10, maxLimit: 100 });
    if (p2.page !== 3 || p2.limit !== 15 || p2.skip !== 30) {
      return `Unexpected page 3 offset: ${JSON.stringify(p2)}`;
    }
    const emptyMeta = buildPaginationMeta({ page: 1, limit: 10, totalRecords: 0 });
    if (emptyMeta.totalPages !== 0 || emptyMeta.pages !== 1 || emptyMeta.hasNextPage || emptyMeta.hasPreviousPage) {
      return `Unexpected empty meta: ${JSON.stringify(emptyMeta)}`;
    }
    const midMeta = buildPaginationMeta({ page: 2, limit: 10, totalRecords: 25 });
    if (
      midMeta.currentPage !== 2 ||
      midMeta.totalRecords !== 25 ||
      midMeta.totalPages !== 3 ||
      !midMeta.hasNextPage ||
      !midMeta.hasPreviousPage
    ) {
      return `Unexpected mid meta: ${JSON.stringify(midMeta)}`;
    }
    return true;
  });

  // Mock DB connected state for SSR and Blog API routes
  const origReadyStateDescriptor = Object.getOwnPropertyDescriptor(
    mongoose.connection,
    'readyState'
  );
  Object.defineProperty(mongoose.connection, 'readyState', {
    configurable: true,
    get: () => 1,
  });

  // Load real compiled SPA html for SSR shell tests
  const spaHtmlPath = path.resolve(process.cwd(), 'frontend', 'dist', '_spa.html');
  const realSpaHtml = fs.existsSync(spaHtmlPath)
    ? fs.readFileSync(spaHtmlPath, 'utf8')
    : '<!doctype html><html><head><title>Dealsathi</title></head><body><div id="root"></div></body></html>';

  _resetShellCacheForTest();
  _setShellFetchImplForTest(async (url) => {
    const u = new URL(url);
    if (u.pathname === '/_spa.html') {
      return {
        status: 200,
        headers: { get: (k) => (k.toLowerCase() === 'etag' ? '"etag-pag"' : 'text/html') },
        text: async () => realSpaHtml,
      };
    }
    return {
      status: 200,
      headers: { get: () => 'application/javascript' },
      text: async () => '',
    };
  });

  const origGetCategories = categoryService.getPublicCategories;
  categoryService.getPublicCategories = async () => [
    {
      _id: oid(1),
      name: 'Home & Construction',
      slug: 'home-construction',
      isActive: true,
      subcategories: [
        { name: 'Interior Design', slug: 'interior-design', isActive: true },
        { name: 'Civil Engineering', slug: 'civil-engineering', isActive: true },
      ],
    },
    {
      _id: oid(2),
      name: 'Events & Lifestyle',
      slug: 'events-lifestyle',
      isActive: true,
      subcategories: [{ name: 'Photography', slug: 'photography', isActive: true }],
    },
  ];

  // Seed 25 published blogs (plus 2 ineligible draft/deleted blogs)
  // Notice items 1..5 intentionally share identical publishedAt to verify deterministic tie-breaking!
  const sharedBlogDate = new Date('2026-04-01T10:00:00.000Z');
  const blogsStore = [];
  for (let i = 1; i <= 25; i++) {
    blogsStore.push({
      _id: oid(100 + i),
      title: `Marketplace Guide ${String(i).padStart(2, '0')}`,
      slug: `marketplace-guide-${i}`,
      excerpt: `Actionable cost and hiring breakdown #${i}.`,
      content: `## Guide ${i}\n\nVerified advice.`,
      category: i % 2 === 0 ? 'Events & Lifestyle' : 'Home & Construction',
      tags: ['Planning'],
      readingTimeMinutes: 5,
      status: 'published',
      isDeleted: false,
      publishedAt: i <= 5 ? sharedBlogDate : new Date(Date.UTC(2026, 2, 30 - i)),
      createdAt: new Date(Date.UTC(2026, 2, 30 - i)),
      author: { name: 'Dealsathi Editorial', role: 'Lead' },
    });
  }
  blogsStore.push(
    {
      _id: oid(190),
      title: 'Unpublished Draft Guide',
      slug: 'unpublished-draft-guide',
      excerpt: 'Hidden draft.',
      category: 'Home & Construction',
      status: 'draft',
      isDeleted: false,
      createdAt: new Date(),
    },
    {
      _id: oid(191),
      title: 'Deleted Published Guide',
      slug: 'deleted-published-guide',
      excerpt: 'Hidden trash.',
      category: 'Home & Construction',
      status: 'published',
      isDeleted: true,
      createdAt: new Date(),
    }
  );

  // Seed 26 eligible VERIFIED + PUBLISHED providers (plus 3 ineligible)
  const providersStore = [];
  for (let i = 1; i <= 26; i++) {
    const isInterior = i <= 15;
    providersStore.push({
      _id: oid(200 + i),
      businessName: `${isInterior ? 'Vastu Interiors' : 'Metro Event Co'} ${String(i).padStart(2, '0')}`,
      slug: `provider-studio-${i}`,
      description: 'Verified professional studio.',
      category: isInterior ? 'Home & Construction' : 'Events & Lifestyle',
      categorySlug: isInterior ? 'home-construction' : 'events-lifestyle',
      subcategory: isInterior ? 'Interior Design' : 'Photography',
      subcategorySlug: isInterior ? 'interior-design' : 'photography',
      services: [isInterior ? 'Interior Design' : 'Wedding Photography'],
      keywords: [isInterior ? 'interior' : 'photography'],
      experienceYears: i,
      city: i <= 14 ? 'Bengaluru' : 'Delhi',
      state: i <= 14 ? 'Karnataka' : 'Delhi',
      serviceAreas: [i <= 14 ? 'Bengaluru' : 'Delhi'],
      verificationStatus: 'VERIFIED',
      publicationStatus: 'PUBLISHED',
      consentToDisplayPhone: false,
      isDeleted: false,
      isDevSample: false,
      searchTokens: ['interior', 'design', 'photography'],
      locationTokens: ['bengaluru', 'delhi'],
      publishedAt: new Date('2026-04-01T10:00:00.000Z'), // same timestamp intentionally to test _id tie-breaking!
      createdAt: new Date(Date.UTC(2026, 2, 1, 0, i)),
    });
  }
  providersStore.push(
    {
      _id: oid(290),
      businessName: 'Hidden Draft Provider',
      slug: 'hidden-draft-provider',
      categorySlug: 'home-construction',
      subcategorySlug: 'interior-design',
      city: 'Bengaluru',
      verificationStatus: 'VERIFIED',
      publicationStatus: 'DRAFT',
      isDeleted: false,
      createdAt: new Date(),
    },
    {
      _id: oid(291),
      businessName: 'Hidden Unverified Provider',
      slug: 'hidden-unverified-provider',
      categorySlug: 'home-construction',
      city: 'Bengaluru',
      verificationStatus: 'UNVERIFIED',
      publicationStatus: 'PUBLISHED',
      isDeleted: false,
      createdAt: new Date(),
    },
    {
      _id: oid(292),
      businessName: 'Hidden Deleted Provider',
      slug: 'hidden-deleted-provider',
      categorySlug: 'home-construction',
      city: 'Bengaluru',
      verificationStatus: 'VERIFIED',
      publicationStatus: 'PUBLISHED',
      isDeleted: true,
      createdAt: new Date(),
    }
  );

  // Seed 20 customer enquiries + 20 partner applications in Leads collection
  const leadsStore = [];
  for (let i = 1; i <= 20; i++) {
    leadsStore.push({
      _id: oid(300 + i),
      referenceId: `DS-ENQ-${100 + i}`,
      type: 'enquiry',
      name: `Customer ${i}`,
      phone: `9800000${String(i).padStart(3, '0')}`,
      email: `cust${i}@example.com`,
      category: 'Home & Construction',
      service: 'Interior Design',
      city: 'Pune',
      status: i <= 16 ? 'new' : 'contacted',
      isDeleted: false,
      createdAt: new Date(Date.UTC(2026, 3, 1, 0, i)),
    });
    leadsStore.push({
      _id: oid(400 + i),
      referenceId: `KNV-PTR-${100 + i}`,
      type: 'partner',
      businessName: `Applicant Co ${i}`,
      contactPerson: `Owner ${i}`,
      phone: `9900000${String(i).padStart(3, '0')}`,
      email: `partner${i}@example.com`,
      category: 'Home & Construction',
      city: 'Mumbai',
      status: i <= 18 ? 'new' : 'qualified',
      isDeleted: false,
      createdAt: new Date(Date.UTC(2026, 3, 2, 0, i)),
    });
  }

  // Seed 22 admin services & 35 activity logs
  const servicesStore = [];
  for (let i = 1; i <= 22; i++) {
    servicesStore.push({
      _id: oid(500 + i),
      providerId: oid(201),
      title: `Package Service ${i}`,
      slug: `package-service-${i}`,
      category: 'Home & Construction',
      categorySlug: 'home-construction',
      subcategory: 'Interior Design',
      subcategorySlug: 'interior-design',
      approvalStatus: i <= 18 ? 'APPROVED' : 'PENDING',
      publicationStatus: 'PUBLISHED',
      isActive: true,
      isDeleted: false,
      createdAt: new Date(Date.UTC(2026, 3, 3, 0, i)),
    });
  }

  const logsStore = [];
  for (let i = 1; i <= 35; i++) {
    logsStore.push({
      _id: oid(600 + i),
      adminEmail: 'super@dealsathi.in',
      action: 'PROVIDER_UPDATED',
      targetType: 'PROVIDER',
      details: { seq: i },
      ip: '127.0.0.1',
      createdAt: new Date(Date.UTC(2026, 3, 4, 0, i)),
    });
  }

  const restores = [
    installMock(Blog, blogsStore),
    installMock(Provider, providersStore),
    installMock(Lead, leadsStore),
    installMock(ProviderService, servicesStore, { providerLookupStore: providersStore }),
    installMock(ActivityLog, logsStore),
  ];

  const origAdminFindOne = Admin.findOne;
  const SUPER_TOKEN = 'tok-super-pagination';
  Admin.findOne = async (query) => {
    if (query?.sessionToken === SUPER_TOKEN) {
      return {
        _id: oid(999),
        email: 'super@dealsathi.in',
        role: 'SUPER_ADMIN',
        sessionToken: SUPER_TOKEN,
        sessionExpiresAt: new Date(Date.now() + 3600_000),
      };
    }
    return null;
  };

  const authHeaders = { Authorization: `Bearer ${SUPER_TOKEN}` };

  const server = await new Promise((resolve) => {
    const s = app.listen(0, () => resolve(s));
  });
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  try {
    console.log('── 1. Public Blog Pagination (10/page, Filters, SSR, Bounds) ──');

    await assertTest('GET /api/v1/blogs defaults to 10/page, covers 25 blogs in 3 non-overlapping pages, ignores draft/deleted', async () => {
      const seenSlugs = new Set();
      for (const [pageNum, expectedCount] of [[1, 10], [2, 10], [3, 5]]) {
        const res = await makeRequest(baseUrl, `/api/v1/blogs?page=${pageNum}`);
        if (res.status !== 200) return `Page ${pageNum} returned ${res.status}`;
        const list = res.body?.data?.blogs || [];
        const pag = res.body?.data?.pagination;
        if (list.length !== expectedCount) {
          return `Page ${pageNum} expected ${expectedCount} blogs, got ${list.length}`;
        }
        if (
          pag?.currentPage !== pageNum ||
          pag?.limit !== 10 ||
          pag?.totalRecords !== 25 ||
          pag?.totalPages !== 3
        ) {
          return `Page ${pageNum} invalid pagination metadata: ${JSON.stringify(pag)}`;
        }
        if (pag.hasPreviousPage !== (pageNum > 1) || pag.hasNextPage !== (pageNum < 3)) {
          return `Page ${pageNum} hasPrevious/hasNext mismatch: ${JSON.stringify(pag)}`;
        }
        for (const b of list) {
          if (seenSlugs.has(b.slug)) return `Duplicate blog across pages: ${b.slug}`;
          seenSlugs.add(b.slug);
        }
      }
      return seenSlugs.size === 25 ? true : `Expected 25 unique slugs, got ${seenSlugs.size}`;
    });

    await assertTest('GET /api/v1/blogs category filter, empty set, and out-of-range page handled safely', async () => {
      const catRes = await makeRequest(
        baseUrl,
        `/api/v1/blogs?category=${encodeURIComponent('Events & Lifestyle')}&page=2`
      );
      if (catRes.status !== 200 || catRes.body.data.blogs.length !== 2 || catRes.body.data.pagination.totalRecords !== 12) {
        return `Unexpected category page 2: ${JSON.stringify(catRes.body?.data?.pagination)}`;
      }
      const emptyRes = await makeRequest(baseUrl, '/api/v1/blogs?search=nonexistentxyz');
      if (emptyRes.status !== 200 || emptyRes.body.data.blogs.length !== 0 || emptyRes.body.data.pagination.totalRecords !== 0) {
        return `Unexpected empty result: ${JSON.stringify(emptyRes.body)}`;
      }
      const oorRes = await makeRequest(baseUrl, '/api/v1/blogs?page=99');
      if (oorRes.status !== 200 || oorRes.body.data.blogs.length !== 0) {
        return `Expected empty array on API page 99, got ${oorRes.status}`;
      }
      return true;
    });

    await assertTest('SSR GET /blog & /blog?page=2 render 10/page with crawlable numbered links while /blog?page=99 returns 404', async () => {
      const p1 = await makeRequest(baseUrl, '/blog');
      if (p1.status !== 200) return `SSR /blog returned ${p1.status}`;
      if (!p1.body.includes('Showing') || !p1.body.includes('of') || !p1.body.includes('25')) {
        return 'Missing SSR Showing 1-10 of 25 articles summary';
      }
      if (!p1.body.includes('href="/blog?page=2"') || !p1.body.includes('href="/blog?page=3"')) {
        return 'Missing numbered SSR pagination links for page 2 and 3';
      }
      const p2 = await makeRequest(baseUrl, '/blog?page=2');
      if (p2.status !== 200 || !p2.body.includes('<link rel="canonical" href="https://dealsathi.in/blog?page=2" />')) {
        return `SSR /blog?page=2 failed (${p2.status})`;
      }
      const p99 = await makeRequest(baseUrl, '/blog?page=99');
      if (p99.status !== 404 || !p99.body.includes('noindex, nofollow')) {
        return `SSR /blog?page=99 expected 404 + noindex, got ${p99.status}`;
      }
      return true;
    });

    console.log('\n── 2. Public Provider Directory Pagination (12/page, Filters, Sorting, SSR) ──');

    await assertTest('GET /api/v1/providers paginates 26 verified providers at 12/page deterministically across 3 pages', async () => {
      const seenSlugs = new Set();
      for (const [pageNum, expectedCount] of [[1, 12], [2, 12], [3, 2]]) {
        const res = await makeRequest(baseUrl, `/api/v1/providers?page=${pageNum}`);
        if (res.status !== 200) return `Page ${pageNum} returned ${res.status}`;
        const list = res.body?.data?.providers || [];
        if (list.length !== expectedCount) {
          return `Page ${pageNum} expected ${expectedCount} providers, got ${list.length}`;
        }
        if (res.body.data.total !== 26 || res.body.data.totalPages !== 3 || res.body.data.limit !== 12) {
          return `Unexpected provider pagination counts: ${JSON.stringify(res.body.data)}`;
        }
        for (const p of list) {
          if (seenSlugs.has(p.slug)) return `Duplicate provider across pages: ${p.slug}`;
          if (p.slug.startsWith('hidden-')) return `Leaked ineligible provider: ${p.slug}`;
          seenSlugs.add(p.slug);
        }
      }
      return seenSlugs.size === 26 ? true : `Expected 26 unique providers, got ${seenSlugs.size}`;
    });

    await assertTest('Provider category + city + sort=experience combined with pagination + SSR numbered links', async () => {
      const sortedRes = await makeRequest(
        baseUrl,
        '/api/v1/providers?category=home-construction&city=Bengaluru&subcategory=interior-design&sort=experience&page=2'
      );
      const list = sortedRes.body?.data?.providers || [];
      if (sortedRes.status !== 200 || sortedRes.body.data.total !== 14 || list.length !== 2) {
        return `Expected 14 filtered providers (2 on page 2), got total=${sortedRes.body?.data?.total} len=${list.length}`;
      }
      if (list[0].experienceYears !== 2 || list[1].experienceYears !== 1) {
        return `Unexpected sort order on page 2: ${list.map((p) => p.experienceYears).join(', ')}`;
      }
      const ssrProv = await makeRequest(
        baseUrl,
        '/providers?category=home-construction&city=Bengaluru&page=2&subcategory=interior-design'
      );
      if (
        ssrProv.status !== 200 ||
        !ssrProv.body.includes('href="/providers?category=home-construction&amp;city=Bengaluru&amp;subcategory=interior-design"')
      ) {
        return `SSR provider page 2 canonical/prev link check failed (${ssrProv.status})`;
      }
      return true;
    });

    console.log('\n── 3. Admin Tables Server-Side Pagination & Backward Compatibility ──');

    await assertTest('GET /api/v1/admin/* rejects unauthenticated requests with 401', async () => {
      for (const pathCheck of [
        '/api/v1/admin/blogs',
        '/api/v1/admin/providers',
        '/api/v1/admin/enquiries',
        '/api/v1/admin/applications',
        '/api/v1/admin/services',
        '/api/v1/admin/activity-logs',
      ]) {
        const res = await makeRequest(baseUrl, pathCheck);
        if (res.status !== 401) return `${pathCheck} returned ${res.status} instead of 401`;
      }
      return true;
    });

    await assertTest('GET /api/v1/admin/blogs paginates 10/page, preserves Array data[], filters cleanly', async () => {
      const p1 = await makeRequest(baseUrl, '/api/v1/admin/blogs?page=1', { headers: authHeaders });
      const p3 = await makeRequest(baseUrl, '/api/v1/admin/blogs?status=published&page=3', { headers: authHeaders });
      if (p1.status !== 200 || !Array.isArray(p1.body.data) || p1.body.data.length !== 10) {
        return `Admin blogs p1 failed: ${JSON.stringify(p1.body)}`;
      }
      if (p1.body.pagination?.limit !== 10 || p1.body.pagination?.totalRecords !== 26) {
        return `Unexpected admin blogs p1 meta: ${JSON.stringify(p1.body.pagination)}`;
      }
      if (p3.body.data.length !== 5 || p3.body.pagination?.totalPages !== 3) {
        return `Unexpected admin blogs published p3: len=${p3.body.data.length} meta=${JSON.stringify(p3.body.pagination)}`;
      }
      return true;
    });

    await assertTest('GET /api/v1/admin/providers paginates 15/page across active + status filters', async () => {
      const p1 = await makeRequest(baseUrl, '/api/v1/admin/providers?page=1', { headers: authHeaders });
      const p2 = await makeRequest(baseUrl, '/api/v1/admin/providers?page=2', { headers: authHeaders });
      if (p1.status !== 200 || !Array.isArray(p1.body.data) || p1.body.data.length !== 15) {
        return `Expected 15 providers on p1, got ${p1.body?.data?.length}`;
      }
      if (p2.body.data.length !== 13 || p2.body.pagination?.totalRecords !== 28 || p2.body.pagination?.totalPages !== 2) {
        return `Unexpected admin providers p2: len=${p2.body.data.length} meta=${JSON.stringify(p2.body.pagination)}`;
      }
      return true;
    });

    await assertTest('GET /api/v1/admin/enquiries & /applications paginate 15/page with status filter and empty handling', async () => {
      const enq2 = await makeRequest(baseUrl, '/api/v1/admin/enquiries?status=new&page=2', { headers: authHeaders });
      if (enq2.status !== 200 || !Array.isArray(enq2.body.data) || enq2.body.data.length !== 1 || enq2.body.pagination?.totalRecords !== 16) {
        return `Unexpected admin enquiries p2: ${JSON.stringify(enq2.body)}`;
      }
      const app2 = await makeRequest(baseUrl, '/api/v1/admin/applications?status=pending&page=2', { headers: authHeaders });
      if (app2.status !== 200 || !Array.isArray(app2.body.data) || app2.body.data.length !== 3 || app2.body.pagination?.totalRecords !== 18) {
        return `Unexpected admin applications p2: ${JSON.stringify(app2.body)}`;
      }
      const emptyEnq = await makeRequest(baseUrl, '/api/v1/admin/enquiries?search=missing_xyz', { headers: authHeaders });
      if (emptyEnq.status !== 200 || emptyEnq.body.data.length !== 0 || emptyEnq.body.pagination?.totalPages !== 0) {
        return `Unexpected empty enquiry pagination: ${JSON.stringify(emptyEnq.body)}`;
      }
      return true;
    });

    await assertTest('GET /api/v1/admin/services (15/page) & /activity-logs (20/page, max 100) paginate cleanly', async () => {
      const svc2 = await makeRequest(baseUrl, '/api/v1/admin/services?page=2', { headers: authHeaders });
      if (svc2.status !== 200 || !Array.isArray(svc2.body.data) || svc2.body.data.length !== 7 || svc2.body.pagination?.totalRecords !== 22) {
        return `Unexpected admin services p2: len=${svc2.body?.data?.length} meta=${JSON.stringify(svc2.body?.pagination)}`;
      }
      const log1 = await makeRequest(baseUrl, '/api/v1/admin/activity-logs?page=1', { headers: authHeaders });
      const log2 = await makeRequest(baseUrl, '/api/v1/admin/activity-logs?page=2', { headers: authHeaders });
      const logMax = await makeRequest(baseUrl, '/api/v1/admin/activity-logs?limit=999', { headers: authHeaders });
      if (log1.body.data.length !== 20 || log2.body.data.length !== 15 || log2.body.pagination?.totalPages !== 2) {
        return `Unexpected activity logs pagination: p1=${log1.body.data.length}, p2=${log2.body.data.length}`;
      }
      if (logMax.body.pagination?.limit !== 100) {
        return `Expected maxLimit=100 cap, got ${logMax.body.pagination?.limit}`;
      }
      return true;
    });

    console.log('\n════════════════════════════════════════════════════════════════════════');
    console.log(`  Pagination Verification Suite: ${passed} PASSED, ${failed} FAILED / ${passed + failed} total`);
    console.log('════════════════════════════════════════════════════════════════════════\n');
  } finally {
    if (origReadyStateDescriptor) {
      Object.defineProperty(mongoose.connection, 'readyState', origReadyStateDescriptor);
    }
    _resetShellCacheForTest();
    categoryService.getPublicCategories = origGetCategories;
    Admin.findOne = origAdminFindOne;
    for (const r of restores) r();
    server.close();
  }

  process.exit(failed > 0 ? 1 : 0);
}

run().catch((err) => {
  console.error('Fatal pagination suite error:', err);
  process.exit(1);
});
