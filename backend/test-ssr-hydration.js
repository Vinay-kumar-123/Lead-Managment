/**
 * Dealsathi End-to-End Browser Hydration & Zero-Flash Playwright Verification Suite
 *
 * Boots the real Express SSR backend alongside real compiled `frontend/dist` assets
 * and verifies `ReactDOM.hydrateRoot` DOM preservation, zero console hydration warnings,
 * zero duplicate initial API calls, query-string filtered URL hydration, CLS = 0,
 * and safe `createRoot` fallback for authenticated sessions and build mismatches.
 *
 * Run: node test-ssr-hydration.js
 */

import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import mongoose from 'mongoose';
import app from './src/app.js';
import Blog from './src/models/Blog.js';
import Provider from './src/models/Provider.js';
import ProviderService from './src/models/ProviderService.js';
import Category from './src/models/Category.js';
import { CANONICAL_MAIN_CATEGORIES } from './src/services/categoryService.js';
import {
  _setShellFetchImplForTest,
  _resetShellCacheForTest,
} from './src/services/seoShellService.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const FRONTEND_DIST_DIR = path.resolve(__dirname, '../frontend/dist');
const SSR_MANIFEST_PATH = path.resolve(__dirname, './ssr/ssr-manifest.json');

const require = createRequire(import.meta.url);
const { chromium } = require(
  path.resolve(__dirname, '../frontend/node_modules/playwright')
);

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.json': 'application/json',
  '.ico': 'image/x-icon',
};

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

function oid(n) {
  return `65fd0000000000000000${String(n).padStart(4, '0')}`;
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

function installModelMock(Model, store) {
  const orig = {
    find: Model.find,
    findOne: Model.findOne,
    countDocuments: Model.countDocuments,
    distinct: Model.distinct,
  };
  Model._isMocked = true;
  Model.find = (query = {}) => {
    let data = store.filter((d) => matchesQuery(d, query)).map((d) => ({ ...d }));
    let projection = null;
    const chain = {
      sort: () => chain,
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
      lean: async () => data.map((d) => projectDoc(d, projection)),
      then: (res, rej) => Promise.resolve(data.map((d) => projectDoc(d, projection))).then(res, rej),
    };
    return chain;
  };
  Model.findOne = (query = {}) => {
    const found = store.find((d) => matchesQuery(d, query)) || null;
    let projection = null;
    const chain = {
      select: (sel) => {
        projection = sel;
        return chain;
      },
      lean: async () => (found ? projectDoc(found, projection) : null),
      then: (res, rej) => Promise.resolve(found ? projectDoc(found, projection) : null).then(res, rej),
    };
    return chain;
  };
  Model.countDocuments = async (query = {}) =>
    store.filter((d) => matchesQuery(d, query)).length;
  Model.distinct = async (field, query = {}) =>
    Array.from(new Set(store.filter((d) => matchesQuery(d, query)).map((d) => d[field]).filter(Boolean)));
  return () => {
    delete Model._isMocked;
    Model.find = orig.find;
    Model.findOne = orig.findOne;
    Model.countDocuments = orig.countDocuments;
    Model.distinct = orig.distinct;
  };
}

async function run() {
  if (!fs.existsSync(SSR_MANIFEST_PATH)) {
    throw new Error(`Missing ${SSR_MANIFEST_PATH}`);
  }
  const manifest = JSON.parse(fs.readFileSync(SSR_MANIFEST_PATH, 'utf8'));
  const spaHtmlPath = path.join(FRONTEND_DIST_DIR, '_spa.html');
  const realSpaHtml = fs.readFileSync(spaHtmlPath, 'utf8');

  const blogsStore = [
    {
      _id: oid(101),
      title: 'How to Plan Turnkey Apartment Interiors in Bengaluru',
      slug: 'plan-turnkey-interiors-bengaluru',
      excerpt: 'Detailed checklist for scoping turnkey residential interiors cleanly.',
      content:
        '## Room Scope\n\n### Material Audit\n\nVerify **turnkey milestones** and [Interior Services](/services/interior-design) plus [Safe Guide](/\\evil.com) cleanly.\n\n- Modular kitchen\n- Flooring check\n\n1. Scope sign-off\n2. Final handover',
      category: 'Home & Construction',
      tags: ['Interior Design', 'Bengaluru'],
      coverImage: '',
      readingTimeMinutes: 5,
      status: 'published',
      isDeleted: false,
      isDevSample: false,
      relatedServiceSlug: 'interior-design',
      publishedAt: new Date('2026-03-01T10:00:00Z'),
      updatedAt: new Date('2026-03-05T10:00:00Z'),
      metaTitle: 'How to Plan Turnkey Apartment Interiors in Bengaluru — Dealsathi',
      metaDescription: 'Checklist for scoping turnkey residential interiors.',
      author: { name: 'Dealsathi Editorial', role: 'Design Lead' },
    },
  ];

  const providersStore = [
    {
      _id: oid(1),
      businessName: 'Koramangala Space Designers',
      providerName: 'PRIVATE_OWNER_RAW',
      email: 'private-secret@example.com',
      contactNumber: '9880099112',
      consentToDisplayPhone: true,
      slug: 'koramangala-space-designers',
      description: 'Turnkey interior architects in Bengaluru.',
      category: 'Home & Construction',
      categorySlug: 'home-construction',
      subcategory: 'Interior Design',
      subcategorySlug: 'interior-design',
      services: ['Interior Design', 'Modular Woodwork'],
      keywords: ['interior'],
      experienceYears: 7,
      address: 'PRIVATE_HOUSE_NO',
      city: 'Bengaluru',
      state: 'Karnataka',
      pinCode: '560034',
      serviceAreas: ['Bengaluru'],
      website: 'https://kspace.example.in',
      verificationStatus: 'VERIFIED',
      publicationStatus: 'PUBLISHED',
      isDeleted: false,
      isDevSample: false,
      publishedAt: new Date('2026-03-01T10:00:00Z'),
      updatedAt: new Date('2026-03-05T10:00:00Z'),
    },
  ];

  const servicesStore = [
    {
      _id: oid(501),
      providerId: oid(1),
      accountId: oid(901),
      title: '3BHK Turnkey Interior Execution',
      slug: '3bhk-turnkey-interior',
      category: 'Home & Construction',
      categorySlug: 'home-construction',
      subcategory: 'Interior Design',
      subcategorySlug: 'interior-design',
      shortDescription: 'Complete 3BHK interior design and execution.',
      description: 'End-to-end architectural package.',
      priceLabel: '₹6.5 Lakh',
      deliverables: ['3D Models', 'BOQ & Fitout'],
      serviceAreas: ['Bengaluru'],
      approvalStatus: 'APPROVED',
      publicationStatus: 'PUBLISHED',
      isActive: true,
      isDeleted: false,
    },
  ];

  const flatCategories = [];
  for (const canon of CANONICAL_MAIN_CATEGORIES) {
    flatCategories.push({
      ...canon,
      _id: oid(700 + canon.displayOrder),
      isMain: true,
      isActive: true,
      isDeleted: false,
    });
    for (let i = 0; i < (canon.subcategories || []).length; i++) {
      const sub = canon.subcategories[i];
      flatCategories.push({
        ...sub,
        _id: oid(800 + canon.displayOrder * 10 + i),
        parentSlug: canon.slug,
        parentName: canon.name,
        isMain: false,
        isActive: true,
        isDeleted: false,
      });
    }
  }

  const restoreBlog = installModelMock(Blog, blogsStore);
  const restoreProvider = installModelMock(Provider, providersStore);
  const restoreService = installModelMock(ProviderService, servicesStore);
  const restoreCategory = installModelMock(Category, flatCategories);

  const origReadyDesc = Object.getOwnPropertyDescriptor(mongoose.connection, 'readyState');
  Object.defineProperty(mongoose.connection, 'readyState', { configurable: true, get: () => 1 });

  let simulateShellMismatch = false;
  const mockFetchFn = async (url) => {
    const parsed = new URL(url);
    if (parsed.pathname === '/_spa.html') {
      const html = simulateShellMismatch
        ? realSpaHtml.replace(
            /<meta\s+name=["']x-dealsathi-build["']\s+content=["'][^"']+["']\s*\/?>/i,
            '<meta name="x-dealsathi-build" content="olddeploy11112222" />'
          )
        : realSpaHtml;
      return {
        status: 200,
        headers: { get: (k) => (k.toLowerCase() === 'etag' ? '"hydration-etag"' : 'text/html') },
        text: async () => html,
      };
    }
    if (parsed.pathname.startsWith('/assets/')) {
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
  };
  _resetShellCacheForTest();
  _setShellFetchImplForTest(mockFetchFn);

  // Reverse proxy server forwarding static assets from frontend/dist and dynamic routes to Express SSR!
  const expressServer = await new Promise((resolve) => {
    const s = app.listen(0, () => resolve(s));
  });
  const expressPort = expressServer.address().port;

  const proxyServer = http.createServer((req, res) => {
    const cleanPath = String(req.url || '/').split('?')[0];
    if (cleanPath.startsWith('/assets/') || cleanPath === '/dealsathi-logo.png' || cleanPath === '/vite.svg') {
      const diskPath = path.join(FRONTEND_DIST_DIR, cleanPath.slice(1));
      if (fs.existsSync(diskPath) && fs.statSync(diskPath).isFile()) {
        const ext = path.extname(diskPath).toLowerCase();
        res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream' });
        return fs.createReadStream(diskPath).pipe(res);
      }
    }

    const proxyReq = http.request(
      {
        hostname: '127.0.0.1',
        port: expressPort,
        path: req.url,
        method: req.method,
        headers: req.headers,
      },
      (proxyRes) => {
        res.writeHead(proxyRes.statusCode || 200, proxyRes.headers);
        proxyRes.pipe(res);
      }
    );
    proxyReq.on('error', (err) => {
      res.writeHead(502);
      res.end(err.message);
    });
    req.pipe(proxyReq);
  });

  await new Promise((resolve) => proxyServer.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${proxyServer.address().port}`;
  const browser = await chromium.launch({ headless: true });

  try {
    console.log('\n── Playwright Live Browser Hydration Parity Suite ──');

    const routesToHydrate = [
      { path: '/blog', expectedH1: 'Guides, Checklists & Cost Breakdowns' },
      {
        path: '/blog/plan-turnkey-interiors-bengaluru',
        expectedH1: 'How to Plan Turnkey Apartment Interiors in Bengaluru',
      },
      { path: '/providers', expectedH1: 'Service Providers Directory' },
      {
        path: '/providers?category=home-construction&city=Bengaluru',
        expectedH1: 'Service Providers Directory',
      },
      {
        path: '/providers?category=home-construction&city=Bengaluru&subcategory=interior-design',
        expectedH1: 'Service Providers Directory',
      },
      { path: '/providers/koramangala-space-designers', expectedH1: 'Koramangala Space Designers' },
      { path: '/categories', expectedH1: 'Marketplace Service Categories' },
      { path: '/categories/home-construction', expectedH1: 'Home & Construction' },
      { path: '/services', expectedH1: 'Curated Marketplace Services' },
      { path: '/services/interior-design', expectedH1: 'Interior Design' },
      { path: '/non-existent-audit-path-999', expectedH1: 'Page Not Found', expectedStatus: 404 },
    ];

    for (const tc of routesToHydrate) {
      await assertTest(`Hydrates cleanly without DOM replacement, warnings, CLS, or API refetch: ${tc.path}`, async () => {
        const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
        const page = await ctx.newPage();

        const consoleIssues = [];
        const pageErrors = [];
        const apiRequests = [];

        const expectedStatus = tc.expectedStatus || 200;
        page.on('console', (msg) => {
          const text = msg.text();
          if (
            expectedStatus === 404 &&
            msg.type() === 'error' &&
            text === 'Failed to load resource: the server responded with a status of 404 (Not Found)'
          ) {
            return;
          }
          if (msg.type() === 'error' || /hydrat|mismatch|did not match/i.test(text)) {
            consoleIssues.push(`${msg.type()}: ${text}`);
          }
        });
        page.on('pageerror', (err) => pageErrors.push(err.message));
        page.on('request', (req) => {
          const u = req.url();
          if (u.includes('/api/v1/')) apiRequests.push(u);
        });

        await page.addInitScript(() => {
          window.__clsTotal = 0;
          try {
            const obs = new PerformanceObserver((list) => {
              for (const entry of list.getEntries()) {
                if (!entry.hadRecentInput) window.__clsTotal += entry.value;
              }
            });
            obs.observe({ type: 'layout-shift', buffered: true });
          } catch {}

          document.addEventListener('DOMContentLoaded', () => {
            window.__initialH1 = document.querySelector('main h1');
            window.__initialNav = document.querySelector('header nav');
            window.__rootChildRemoved = false;
            const root = document.getElementById('root');
            if (root && typeof MutationObserver !== 'undefined') {
              const mo = new MutationObserver((mutations) => {
                for (const m of mutations) {
                  for (const n of m.removedNodes) {
                    if (n.nodeType === 1 && n.tagName !== 'SCRIPT') {
                      window.__rootChildRemoved = true;
                    }
                  }
                }
              });
              mo.observe(root, { childList: true });
            }
          });
        });

        const pageResponse = await page.goto(`${baseUrl}${tc.path}`, { waitUntil: 'networkidle' });
        await page.waitForTimeout(300);

        const actualStatus = pageResponse ? pageResponse.status() : null;
        if (actualStatus !== expectedStatus) {
          await ctx.close();
          return `Expected HTTP status ${expectedStatus} on ${tc.path}, got ${actualStatus}`;
        }

        const metrics = await page.evaluate(() => {
          const root = document.getElementById('root');
          const h1 = document.querySelector('main h1');
          const nav = document.querySelector('header nav');
          return {
            ssrBuild: root?.getAttribute('data-ssr-build') || null,
            ssrRoute: root?.getAttribute('data-ssr-route') || null,
            h1Text: h1?.textContent?.trim() || '',
            h1IdentityPreserved: Boolean(window.__initialH1 && h1 === window.__initialH1),
            navIdentityPreserved: Boolean(window.__initialNav && nav === window.__initialNav),
            rootChildRemoved: Boolean(window.__rootChildRemoved),
            cls: Number(window.__clsTotal || 0),
          };
        });

        await ctx.close();

        if (pageErrors.length > 0) return `Page errors: ${pageErrors.join(' | ')}`;
        if (consoleIssues.length > 0) return `Console issues: ${consoleIssues.join(' | ')}`;
        if (metrics.ssrBuild !== manifest.buildId) return `Wrong data-ssr-build: ${metrics.ssrBuild}`;
        if (!metrics.h1IdentityPreserved || !metrics.navIdentityPreserved || metrics.rootChildRemoved) {
          return `DOM replaced during hydration (createRoot ran instead of hydrateRoot?): ${JSON.stringify(metrics)}`;
        }
        if (tc.expectedH1 && !metrics.h1Text.includes(tc.expectedH1)) {
          return `Expected H1 containing "${tc.expectedH1}", got "${metrics.h1Text}"`;
        }
        if (apiRequests.length > 0) {
          return `Expected 0 redundant initial API calls during SSR hydration, saw: ${apiRequests.join(', ')}`;
        }
        if (metrics.cls > 0.01) return `Unexpected layout shift CLS=${metrics.cls}`;
        return true;
      });
    }

    await assertTest('Authenticated session safely falls back to createRoot without hydration warnings', async () => {
      const ctx = await browser.newContext();
      const page = await ctx.newPage();
      const hydrationWarnings = [];
      const pageErrors = [];

      page.on('console', (msg) => {
        if (/hydrat|mismatch|did not match/i.test(msg.text())) {
          hydrationWarnings.push(msg.text());
        }
      });
      page.on('pageerror', (err) => pageErrors.push(err.message));

      await page.addInitScript(() => {
        localStorage.setItem('dealsathi_provider_token', 'mock-provider-token');
        localStorage.setItem(
          'dealsathi_provider_account',
          JSON.stringify({ email: 'provider@example.com', onboardingCompleted: true })
        );
        localStorage.setItem(
          'dealsathi_provider_profile',
          JSON.stringify({ _id: 'p1', businessName: 'Test Co' })
        );
      });

      await page.route('**/api/v1/provider/auth/me', (route) =>
        route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            success: true,
            data: {
              account: { email: 'provider@example.com', onboardingCompleted: true },
              provider: { _id: 'p1', businessName: 'Test Co' },
            },
          }),
        })
      );

      await page.goto(`${baseUrl}/categories`, { waitUntil: 'networkidle' });
      await page.waitForTimeout(250);
      const hasDashboardLink = await page.locator('header a[href="/provider/dashboard"]').count();
      await ctx.close();

      if (pageErrors.length > 0 || hydrationWarnings.length > 0) {
        return `Unexpected errors/warnings: ${[...pageErrors, ...hydrationWarnings].join(' | ')}`;
      }
      if (hasDashboardLink === 0) return 'Expected authenticated Provider Dashboard link after safe createRoot mount';
      return true;
    });

    await assertTest('Rolling-deploy csr-mismatch shell safely mounts via createRoot with zero hydration warnings', async () => {
      simulateShellMismatch = true;
      _setShellFetchImplForTest(mockFetchFn);
      const ctx = await browser.newContext();
      const page = await ctx.newPage();
      const hydrationWarnings = [];
      const pageErrors = [];

      page.on('console', (msg) => {
        if (/hydrat|mismatch|did not match/i.test(msg.text())) {
          hydrationWarnings.push(msg.text());
        }
      });
      page.on('pageerror', (err) => pageErrors.push(err.message));

      await page.goto(`${baseUrl}/services/interior-design`, { waitUntil: 'networkidle' });
      await page.waitForTimeout(250);
      const modeAttr = await page.locator('#root').getAttribute('data-ssr-mode');
      const h1Text = await page.locator('main h1').textContent();
      await ctx.close();

      if (modeAttr !== 'csr-mismatch') return `Expected data-ssr-mode="csr-mismatch", got ${modeAttr}`;
      if (!String(h1Text).includes('Interior Design')) return `Unexpected H1 after csr-mismatch: ${h1Text}`;
      if (pageErrors.length > 0 || hydrationWarnings.length > 0) {
        return `Unexpected warnings during mismatch mount: ${[...pageErrors, ...hydrationWarnings].join(' | ')}`;
      }
      return true;
    });
  } finally {
    await browser.close();
    proxyServer.close();
    expressServer.close();
    _resetShellCacheForTest();
    if (origReadyDesc) {
      Object.defineProperty(mongoose.connection, 'readyState', origReadyDesc);
    }
    restoreBlog();
    restoreProvider();
    restoreService();
    restoreCategory();
  }

  console.log('\n============================================================');
  console.log(`  Playwright Hydration Suite: ${passed} PASSED, ${failed} FAILED / ${passed + failed} total`);
  console.log('============================================================\n');

  process.exit(failed > 0 ? 1 : 0);
}

run().catch((err) => {
  console.error('Fatal hydration suite error:', err);
  process.exit(1);
});
