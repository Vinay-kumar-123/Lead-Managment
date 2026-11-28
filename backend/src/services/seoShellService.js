import env from '../config/env.js';
import logger from '../utils/logger.js';

const SHELL_TTL_MS = 60_000;
const FETCH_TIMEOUT_MS = 5_000;

export class SeoShellUnavailableError extends Error {
  constructor(message, cause = null) {
    super(message);
    this.name = 'SeoShellUnavailableError';
    this.statusCode = 503;
    this.cause = cause;
  }
}

let cachedShell = null;
let inflightPromise = null;
let customFetchImpl = null;

export function _setShellFetchImplForTest(fn) {
  customFetchImpl = typeof fn === 'function' ? fn : null;
  cachedShell = null;
  inflightPromise = null;
}

export function _resetShellCacheForTest() {
  cachedShell = null;
  inflightPromise = null;
  customFetchImpl = null;
}

export function _expireShellCacheForTest() {
  if (cachedShell) {
    cachedShell = {
      ...cachedShell,
      fetchedAt: Date.now() - SHELL_TTL_MS - 1000,
    };
  }
  inflightPromise = null;
}

function getFetchFn() {
  if (customFetchImpl) return customFetchImpl;
  if (typeof globalThis.fetch !== 'function') {
    throw new SeoShellUnavailableError('Global fetch API unavailable in this Node runtime.');
  }
  return globalThis.fetch.bind(globalThis);
}

function resolveShellUrl() {
  const override = String(process.env.SEO_SHELL_URL || '').trim();
  if (override) return override;
  const cleanSiteUrl = String(env.siteUrl || 'https://dealsathi.in').replace(/\/+$/, '');
  return `${cleanSiteUrl}/_spa.html`;
}

export function parseAndValidateShellHtml(html, baseOrigin) {
  if (typeof html !== 'string' || !html.trim()) {
    throw new SeoShellUnavailableError('Empty /_spa.html shell response.');
  }
  if (!html.includes('<div id="root"></div>')) {
    throw new SeoShellUnavailableError('Invalid /_spa.html: missing <div id="root"></div>.');
  }
  if (/<link\s+rel=["']canonical["']/i.test(html) || /data-prerender-route/i.test(html)) {
    throw new SeoShellUnavailableError(
      'Invalid /_spa.html: shell is unexpectedly prerendered or contains canonical overrides.'
    );
  }

  const buildMatch = /<meta\s+name=["']x-dealsathi-build["']\s+content=["']([^"']+)["']/i.exec(html);
  const buildId = buildMatch ? buildMatch[1].trim() : '';
  if (!buildId) {
    throw new SeoShellUnavailableError(
      'Invalid /_spa.html: missing <meta name="x-dealsathi-build"> build signature.'
    );
  }

  const assetRefs = new Set();
  let hasJs = false;
  let hasCss = false;

  for (const match of html.matchAll(/(?:src|href)=["'](\/assets\/[^"']+)["']/gi)) {
    const assetPath = match[1];
    assetRefs.add(assetPath);
    if (/\.m?js(\?.*)?$/i.test(assetPath)) hasJs = true;
    if (/\.css(\?.*)?$/i.test(assetPath)) hasCss = true;
  }

  if (!hasJs || !hasCss || assetRefs.size === 0) {
    throw new SeoShellUnavailableError(
      'Invalid /_spa.html: expected hashed JS and CSS bundle references under /assets/.'
    );
  }

  const origin = new URL(baseOrigin).origin;
  const assetUrls = Array.from(assetRefs).map((ref) => new URL(ref, origin).toString());

  return {
    html,
    buildId,
    assetPaths: Array.from(assetRefs),
    assetUrls,
  };
}

async function fetchWithTimeout(url, options = {}) {
  const fetchFn = getFetchFn();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);

  try {
    return await fetchFn(url, {
      ...options,
      redirect: 'manual',
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timer);
  }
}

async function verifyAssetUrls(assetUrls) {
  await Promise.all(
    assetUrls.map(async (assetUrl) => {
      const res = await fetchWithTimeout(assetUrl, { method: 'HEAD' });
      if (res.status !== 200) {
        throw new SeoShellUnavailableError(
          `Frontend asset check failed (${res.status}) for ${assetUrl}`
        );
      }
      const contentType = String(
        typeof res.headers?.get === 'function' ? res.headers.get('content-type') || '' : ''
      ).toLowerCase();
      if (contentType.includes('text/html')) {
        throw new SeoShellUnavailableError(
          `Frontend asset check detected soft-404 HTML response for ${assetUrl}`
        );
      }
    })
  );
}

async function refreshShell() {
  const shellUrl = resolveShellUrl();
  const headers = {
    Accept: 'text/html',
  };
  if (cachedShell?.etag) {
    headers['If-None-Match'] = cachedShell.etag;
  }

  let res;
  try {
    res = await fetchWithTimeout(shellUrl, { method: 'GET', headers });
  } catch (err) {
    throw new SeoShellUnavailableError(`Unable to fetch ${shellUrl}: ${err.message}`, err);
  }

  if (res.status === 304 && cachedShell) {
    await verifyAssetUrls(cachedShell.assetUrls);
    cachedShell = {
      ...cachedShell,
      fetchedAt: Date.now(),
    };
    return cachedShell;
  }

  if (res.status !== 200) {
    throw new SeoShellUnavailableError(
      `Unexpected HTTP ${res.status} fetching frontend shell from ${shellUrl}`
    );
  }

  const html = await res.text();
  const parsed = parseAndValidateShellHtml(html, shellUrl);
  await verifyAssetUrls(parsed.assetUrls);

  const etag =
    typeof res.headers?.get === 'function' ? res.headers.get('etag') || null : null;

  cachedShell = {
    html: parsed.html,
    buildId: parsed.buildId,
    assetPaths: parsed.assetPaths,
    assetUrls: parsed.assetUrls,
    etag,
    shellUrl,
    fetchedAt: Date.now(),
  };

  logger.info('Validated frontend /_spa.html shell for SSR', {
    buildId: cachedShell.buildId,
    assetCount: cachedShell.assetUrls.length,
    hasEtag: Boolean(etag),
  });

  return cachedShell;
}

export const seoShellService = {
  /**
   * Returns a verified live frontend `/_spa.html` shell whose asset bundles have
   * been probed via `HEAD`. Never returns a stale local fallback on failure.
   */
  async getValidatedShell({ forceRefresh = false } = {}) {
    if (
      !forceRefresh &&
      cachedShell &&
      Date.now() - cachedShell.fetchedAt < SHELL_TTL_MS
    ) {
      return cachedShell;
    }

    if (inflightPromise) {
      return inflightPromise;
    }

    inflightPromise = refreshShell()
      .catch((err) => {
        // Do not serve expired/stale shell across failures
        cachedShell = null;
        if (err instanceof SeoShellUnavailableError) {
          throw err;
        }
        throw new SeoShellUnavailableError(err?.message || 'Frontend shell validation failed.', err);
      })
      .finally(() => {
        inflightPromise = null;
      });

    return inflightPromise;
  },

  getCacheStatus() {
    if (!cachedShell) return { cached: false };
    return {
      cached: true,
      buildId: cachedShell.buildId,
      fetchedAt: cachedShell.fetchedAt,
      ageMs: Date.now() - cachedShell.fetchedAt,
      etag: cachedShell.etag,
    };
  },
};

export default seoShellService;
