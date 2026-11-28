import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import env from '../config/env.js';
import { escapeHtml, safeJsonForHtmlScript } from '../utils/markdownRenderer.js';
import seoShellService, { SeoShellUnavailableError } from './seoShellService.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const SSR_DIR = path.resolve(__dirname, '../../ssr');
const SSR_BUNDLE_PATH = path.join(SSR_DIR, 'entry-ssr.cjs');
const SSR_MANIFEST_PATH = path.join(SSR_DIR, 'ssr-manifest.json');

export class SeoRenderUnavailableError extends Error {
  constructor(message, cause = null) {
    super(message);
    this.name = 'SeoRenderUnavailableError';
    this.statusCode = 503;
    this.cause = cause;
  }
}

let cachedSsrModule = null;
let overrideSsrModule = null;

export function _setSsrModuleForTest(mod) {
  overrideSsrModule = mod || null;
}

export function _resetRenderCacheForTest() {
  cachedSsrModule = null;
  overrideSsrModule = null;
}

export function normalizeRouteKey(pathname = '/', search = '') {
  const rawPath = String(pathname || '/');
  const cleanPath = rawPath.length > 1 ? rawPath.replace(/\/+$/, '') : rawPath;
  const rawSearch = String(search || '');
  const cleanSearch =
    rawSearch && rawSearch !== '?' ? (rawSearch.startsWith('?') ? rawSearch : `?${rawSearch}`) : '';
  return `${cleanPath || '/'}${cleanSearch}`;
}

export function loadSsrModule() {
  if (overrideSsrModule) return overrideSsrModule;
  if (cachedSsrModule) return cachedSsrModule;

  if (!fs.existsSync(SSR_BUNDLE_PATH)) {
    throw new SeoRenderUnavailableError(
      `Missing compiled SSR artifact at ${SSR_BUNDLE_PATH}. Build frontend SSR bundle first.`
    );
  }

  try {
    const require = createRequire(import.meta.url);
    const mod = require(SSR_BUNDLE_PATH);
    if (!mod || typeof mod.renderSsrRoute !== 'function' || !mod.SSR_BUILD_ID) {
      throw new Error('Compiled entry-ssr.cjs does not export renderSsrRoute and SSR_BUILD_ID.');
    }
    cachedSsrModule = mod;
    return cachedSsrModule;
  } catch (err) {
    throw new SeoRenderUnavailableError(
      `Failed loading compiled SSR bundle: ${err.message}`,
      err
    );
  }
}

export function getSsrManifest() {
  if (!fs.existsSync(SSR_MANIFEST_PATH)) return null;
  try {
    return JSON.parse(fs.readFileSync(SSR_MANIFEST_PATH, 'utf8'));
  } catch {
    return null;
  }
}

function formatMetaTitle(rawTitle, siteName = 'Dealsathi') {
  const tagline = 'Discover. Connect. Get Things Done.';
  if (!rawTitle) return `${siteName} — ${tagline}`;
  return String(rawTitle).toLowerCase().includes(siteName.toLowerCase())
    ? String(rawTitle)
    : `${rawTitle} — ${siteName}`;
}

function buildHeadTags(meta, ssrMod) {
  const siteConfig = ssrMod.siteConfig || {
    name: 'Dealsathi',
    tagline: 'Discover. Connect. Get Things Done.',
    url: env.siteUrl || 'https://dealsathi.in',
    logoUrl: `${env.siteUrl || 'https://dealsathi.in'}/dealsathi-logo.png`,
    description:
      'Dealsathi is a Pan-India service marketplace connecting customers with verified professionals.',
  };
  const resolveImage =
    typeof ssrMod.resolveAbsoluteImageUrl === 'function'
      ? ssrMod.resolveAbsoluteImageUrl
      : () => siteConfig.logoUrl;

  const formattedTitle = formatMetaTitle(meta?.title, siteConfig.name);
  const description = String(meta?.description || siteConfig.description || '');
  const ogType = meta?.ogType || 'website';
  const ogImage = resolveImage(meta?.ogImage || '/dealsathi-logo.png');

  const tags = [];
  tags.push(`  <title>${escapeHtml(formattedTitle)}</title>`);
  tags.push(`  <meta name="description" content="${escapeHtml(description)}" />`);

  if (meta?.robots) {
    tags.push(`  <meta name="robots" content="${escapeHtml(meta.robots)}" />`);
  }

  if (meta?.canonical) {
    tags.push(`  <link rel="canonical" href="${escapeHtml(meta.canonical)}" />`);
    tags.push(`  <meta property="og:url" content="${escapeHtml(meta.canonical)}" />`);
  }

  tags.push(`  <meta property="og:title" content="${escapeHtml(formattedTitle)}" />`);
  tags.push(`  <meta property="og:description" content="${escapeHtml(description)}" />`);
  tags.push(`  <meta property="og:type" content="${escapeHtml(ogType)}" />`);
  tags.push(`  <meta property="og:site_name" content="${escapeHtml(siteConfig.name)}" />`);
  tags.push(`  <meta property="og:image" content="${escapeHtml(ogImage)}" />`);

  tags.push(`  <meta name="twitter:card" content="summary_large_image" />`);
  tags.push(`  <meta name="twitter:title" content="${escapeHtml(formattedTitle)}" />`);
  tags.push(`  <meta name="twitter:description" content="${escapeHtml(description)}" />`);
  tags.push(`  <meta name="twitter:image" content="${escapeHtml(ogImage)}" />`);

  if (meta?.article && typeof meta.article === 'object') {
    if (meta.article.publishedAt) {
      tags.push(
        `  <meta property="article:published_time" content="${escapeHtml(
          new Date(meta.article.publishedAt).toISOString()
        )}" />`
      );
    }
    if (meta.article.updatedAt) {
      tags.push(
        `  <meta property="article:modified_time" content="${escapeHtml(
          new Date(meta.article.updatedAt).toISOString()
        )}" />`
      );
    }
    if (meta.article.author?.name) {
      tags.push(
        `  <meta property="article:author" content="${escapeHtml(meta.article.author.name)}" />`
      );
    }
    if (meta.article.category) {
      tags.push(
        `  <meta property="article:section" content="${escapeHtml(meta.article.category)}" />`
      );
    }
    if (Array.isArray(meta.article.tags)) {
      for (const tag of meta.article.tags) {
        if (!tag) continue;
        tags.push(`  <meta property="article:tag" content="${escapeHtml(tag)}" />`);
      }
    }
  }

  if (meta?.jsonLd) {
    const schemaList = (Array.isArray(meta.jsonLd) ? meta.jsonLd : [meta.jsonLd]).filter(Boolean);
    for (const schema of schemaList) {
      tags.push(
        `  <script type="application/ld+json" data-schema="dynamic-jsonld">${safeJsonForHtmlScript(
          schema
        )}</script>`
      );
    }
  }

  return tags.join('\n');
}

export function assembleSsrDocument({ shell, routeKey, renderedHtml, meta, ssrData, ssrMod }) {
  // Remove shell's default <title>, description, Open Graph (og:*), and Twitter (twitter:*) meta tags
  // before injecting route-specific tags, while preserving charset, viewport, theme-color, robots, and build tags.
  let doc = String(shell.html)
    .replace(/<title>[\s\S]*?<\/title>\s*/i, '')
    .replace(/<meta\b(?=[^>]*\bname\s*=\s*["']description["'])[^>]*>\s*/gi, '')
    .replace(/<meta\b(?=[^>]*\bproperty\s*=\s*["']og:[^"']*["'])[^>]*>\s*/gi, '')
    .replace(/<meta\b(?=[^>]*\bname\s*=\s*["']twitter:[^"']*["'])[^>]*>\s*/gi, '');

  const headBlock = buildHeadTags(meta, ssrMod);
  doc = doc.replace(/<\/head>/i, `${headBlock}\n</head>`);

  const isBuildCompatible = Boolean(
    shell.buildId && ssrMod.SSR_BUILD_ID && shell.buildId === ssrMod.SSR_BUILD_ID
  );

  // If deployed frontend shell hash briefly differs from backend SSR bundle during rolling deploy,
  // still serve validated shell with explicit `data-ssr-mode="csr-mismatch"` so `main.jsx` uses safe createRoot().
  const rootAttrs = isBuildCompatible
    ? `id="root" data-ssr-route="${escapeHtml(routeKey)}" data-ssr-build="${escapeHtml(
        ssrMod.SSR_BUILD_ID
      )}"`
    : `id="root" data-ssr-route="${escapeHtml(routeKey)}" data-ssr-mode="csr-mismatch"`;

  const ssrScript = `<script id="__DEALSATHI_SSR_DATA__" type="application/json">${safeJsonForHtmlScript(
    ssrData
  )}</script>`;

  const rootReplacement = `<div ${rootAttrs}>${renderedHtml}</div>\n  ${ssrScript}`;

  if (!doc.includes('<div id="root"></div>')) {
    throw new SeoShellUnavailableError('Validated shell no longer contains <div id="root"></div>.');
  }

  doc = doc.replace('<div id="root"></div>', () => rootReplacement);
  return {
    html: doc,
    isBuildCompatible,
    shellBuildId: shell.buildId,
    ssrBuildId: ssrMod.SSR_BUILD_ID,
  };
}

export const seoRenderService = {
  getCuratedServices() {
    const mod = loadSsrModule();
    return Array.isArray(mod.curatedServicesCatalog) ? mod.curatedServicesCatalog : [];
  },

  getCuratedServiceBySlug(slug) {
    const mod = loadSsrModule();
    if (typeof mod.getCuratedServiceBySlug === 'function') {
      return mod.getCuratedServiceBySlug(slug) || null;
    }
    const clean = String(slug || '').toLowerCase().trim();
    return this.getCuratedServices().find((s) => s.slug === clean) || null;
  },

  async renderPage({ routeKey, ssrData }) {
    const ssrMod = loadSsrModule();
    const shell = await seoShellService.getValidatedShell();

    let renderResult;
    try {
      renderResult = ssrMod.renderSsrRoute(routeKey, ssrData);
    } catch (err) {
      throw new SeoRenderUnavailableError(
        `SSR React render failed for route "${routeKey}": ${err.message}`,
        err
      );
    }

    if (!renderResult || typeof renderResult.html !== 'string') {
      throw new SeoRenderUnavailableError(`SSR React render returned invalid output for "${routeKey}".`);
    }

    return assembleSsrDocument({
      shell,
      routeKey,
      renderedHtml: renderResult.html,
      meta: renderResult.meta,
      ssrData,
      ssrMod,
    });
  },
};

export default seoRenderService;
