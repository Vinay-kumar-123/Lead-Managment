import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { computeFrontendBuildSignature } from './build-signature.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const FRONTEND_ROOT = path.resolve(__dirname, '..');
const DIST_DIR = path.join(FRONTEND_ROOT, 'dist');
const SPA_HTML_PATH = path.join(DIST_DIR, '_spa.html');
const BACKEND_SSR_DIR = path.resolve(FRONTEND_ROOT, '..', 'backend', 'ssr');
const MANIFEST_PATH = path.join(BACKEND_SSR_DIR, 'ssr-manifest.json');
const SSR_BUNDLE_PATH = path.join(BACKEND_SSR_DIR, 'entry-ssr.cjs');

const args = new Set(process.argv.slice(2));
const requireDist = args.has('--require-dist');
const artifactOnly = args.has('--artifact-only');

function fail(message) {
  console.error(`[verify-ssr-parity] FAIL: ${message}`);
  process.exit(1);
}

function main() {
  const expected = computeFrontendBuildSignature(FRONTEND_ROOT);

  if (!fs.existsSync(MANIFEST_PATH)) {
    fail(`Missing SSR manifest: ${MANIFEST_PATH}. Run "npm run build:ssr" in frontend/.`);
  }
  if (!fs.existsSync(SSR_BUNDLE_PATH)) {
    fail(`Missing SSR bundle: ${SSR_BUNDLE_PATH}. Run "npm run build:ssr" in frontend/.`);
  }

  let manifest;
  try {
    manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf8'));
  } catch (err) {
    fail(`Invalid JSON in ${MANIFEST_PATH}: ${err.message}`);
  }

  if (manifest.buildId !== expected.buildId) {
    fail(
      `Stale SSR manifest! Expected buildId=${expected.buildId} from frontend sources, found manifest.buildId=${manifest.buildId}. Run "npm run build" in frontend/.`
    );
  }

  // Ensure entry-ssr.cjs does not rely on Vite dev globals or frontend/node_modules at runtime
  const require = createRequire(import.meta.url);
  delete require.cache[SSR_BUNDLE_PATH];
  const ssrModule = require(SSR_BUNDLE_PATH);

  if (ssrModule.SSR_BUILD_ID !== expected.buildId) {
    fail(
      `Stale SSR bundle! Expected SSR_BUILD_ID=${expected.buildId}, found ${ssrModule.SSR_BUILD_ID}.`
    );
  }
  if (typeof ssrModule.renderSsrRoute !== 'function') {
    fail('SSR bundle does not export renderSsrRoute().');
  }

  // Smoke render core SSR route using empty payload
  const smoke = ssrModule.renderSsrRoute('/categories', {
    route: '/categories',
    year: 2026,
    categories: [],
    page: { categories: [] },
  });
  if (!smoke || typeof smoke.html !== 'string' || !smoke.html.includes('id="main-content"')) {
    fail('Smoke render of /categories returned invalid HTML.');
  }
  if (/<!--\$\?-->|id="S:|"__NEXT_DATA__"/.test(smoke.html)) {
    fail('Smoke render emitted unexpected Suspense placeholder markers.');
  }

  if (!artifactOnly && (requireDist || fs.existsSync(SPA_HTML_PATH))) {
    if (!fs.existsSync(SPA_HTML_PATH)) {
      fail(`Missing ${SPA_HTML_PATH}. Run "npm run build" in frontend/.`);
    }
    const spaHtml = fs.readFileSync(SPA_HTML_PATH, 'utf8');
    const buildMetaMatch = /<meta\s+name=["']x-dealsathi-build["']\s+content=["']([^"']+)["']/i.exec(
      spaHtml
    );
    if (!buildMetaMatch) {
      fail(`Missing <meta name="x-dealsathi-build"> in ${SPA_HTML_PATH}.`);
    }
    if (buildMetaMatch[1] !== expected.buildId) {
      fail(
        `dist/_spa.html build signature (${buildMetaMatch[1]}) does not match frontend sources (${expected.buildId}).`
      );
    }

    // Verify all asset references in dist/_spa.html exist inside dist/
    const assetMatches = [
      ...spaHtml.matchAll(/<(?:script[^>]+src|link[^>]+href)=["'](\/assets\/[^"']+)["']/gi),
    ];
    if (assetMatches.length === 0) {
      fail(`No /assets/* references found in ${SPA_HTML_PATH}.`);
    }
    for (const m of assetMatches) {
      const relAsset = m[1].replace(/^\/+/, '');
      const absAsset = path.join(DIST_DIR, relAsset);
      if (!fs.existsSync(absAsset)) {
        fail(`Missing built client asset referenced by dist/_spa.html: ${absAsset}`);
      }
    }
  }

  console.log(
    `[verify-ssr-parity] OK: buildId=${expected.buildId}, sourceInputs=${expected.sourceInputCount}, smokeHtmlBytes=${smoke.html.length}`
  );
}

main();
