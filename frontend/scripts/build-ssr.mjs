import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { build as viteBuild } from 'vite';
import { computeFrontendBuildSignature, formatSignatureDiagnostics } from './build-signature.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const FRONTEND_ROOT = path.resolve(__dirname, '..');
const DIST_DIR = path.join(FRONTEND_ROOT, 'dist');
const BACKEND_SSR_DIR = path.resolve(FRONTEND_ROOT, '..', 'backend', 'ssr');
const SPA_HTML_PATH = path.join(DIST_DIR, '_spa.html');
const MANIFEST_PATH = path.join(BACKEND_SSR_DIR, 'ssr-manifest.json');
const SSR_ENTRY_SRC = path.join(FRONTEND_ROOT, 'src', 'entry-ssr.jsx');
const SSR_BUNDLE_FILENAME = 'entry-ssr.cjs';

function extractClientAssets(html) {
  const scripts = [];
  const stylesheets = [];

  const scriptRegex = /<script[^>]+src="([^"]+)"/gi;
  let match;
  while ((match = scriptRegex.exec(html)) !== null) {
    scripts.push(match[1]);
  }

  const linkRegex = /<link\b[^>]*>/gi;
  while ((match = linkRegex.exec(html)) !== null) {
    const tag = match[0];
    if (!/\brel=["']stylesheet["']/i.test(tag)) continue;
    const hrefMatch = /\bhref=["']([^"']+)["']/i.exec(tag);
    if (hrefMatch) {
      stylesheets.push(hrefMatch[1]);
    }
  }

  return { scripts, stylesheets };
}

async function run() {
  if (!fs.existsSync(SSR_ENTRY_SRC)) {
    throw new Error(`SSR entry point not found: ${SSR_ENTRY_SRC}`);
  }

  const signature = computeFrontendBuildSignature(FRONTEND_ROOT);
  fs.mkdirSync(BACKEND_SSR_DIR, { recursive: true });

  console.log(`[build-ssr] Signature (${formatSignatureDiagnostics(signature)})`);
  console.log(`[build-ssr] Compiling self-contained SSR bundle (buildId=${signature.buildId})...`);

  await viteBuild({
    root: FRONTEND_ROOT,
    configFile: false,
    // Prevent Vite from loading local frontend/.env files into committed backend/ssr/entry-ssr.cjs
    envDir: false,
    publicDir: false,
    plugins: [react()],
    logLevel: 'warn',
    define: {
      __DEALSATHI_BUILD_ID__: JSON.stringify(signature.buildId),
    },
    ssr: {
      noExternal: true,
    },
    build: {
      ssr: SSR_ENTRY_SRC,
      outDir: BACKEND_SSR_DIR,
      emptyOutDir: true,
      copyPublicDir: false,
      ssrEmitAssets: false,
      minify: false,
      sourcemap: false,
      rollupOptions: {
        output: {
          format: 'cjs',
          entryFileNames: SSR_BUNDLE_FILENAME,
          inlineDynamicImports: true,
        },
      },
    },
  });

  const bundlePath = path.join(BACKEND_SSR_DIR, SSR_BUNDLE_FILENAME);
  if (!fs.existsSync(bundlePath)) {
    throw new Error(`Expected SSR bundle was not created at ${bundlePath}`);
  }

  // Validate compiled CJS artifact exports expected API and BUILD_ID
  const require = createRequire(import.meta.url);
  delete require.cache[bundlePath];
  const ssrModule = require(bundlePath);

  if (ssrModule.SSR_BUILD_ID !== signature.buildId) {
    throw new Error(
      `SSR_BUILD_ID mismatch inside compiled bundle: expected ${signature.buildId}, got ${ssrModule.SSR_BUILD_ID}`
    );
  }
  if (typeof ssrModule.renderSsrRoute !== 'function') {
    throw new Error('Compiled entry-ssr.cjs must export renderSsrRoute(routeUrl, ssrData).');
  }

  let clientAssets = { scripts: [], stylesheets: [] };
  if (fs.existsSync(SPA_HTML_PATH)) {
    const spaHtml = fs.readFileSync(SPA_HTML_PATH, 'utf8');
    clientAssets = extractClientAssets(spaHtml);
  } else if (fs.existsSync(MANIFEST_PATH)) {
    try {
      const prev = JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf8'));
      if (prev?.clientAssets) clientAssets = prev.clientAssets;
    } catch {
      // Ignore corrupt prior manifest
    }
  }

  const stats = fs.statSync(bundlePath);
  const manifest = {
    buildId: signature.buildId,
    algorithm: signature.algorithm,
    sourceInputCount: signature.sourceInputCount,
    sourceCounts: signature.sourceCounts,
    dependencyInputs: signature.dependencyInputs,
    ssrEntry: `backend/ssr/${SSR_BUNDLE_FILENAME}`,
    ssrBundleBytes: stats.size,
    clientAssets,
    routes: [
      '/blog',
      '/blog/:slug',
      '/providers',
      '/providers/:slug',
      '/categories',
      '/categories/:slug',
      '/services',
      '/services/:slug',
    ],
  };

  fs.writeFileSync(MANIFEST_PATH, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');

  console.log(
    `[build-ssr] OK: ${MANIFEST_PATH} & ${bundlePath} (${(stats.size / 1024).toFixed(1)} KB, buildId=${signature.buildId})`
  );
}

run().catch((err) => {
  console.error('[build-ssr] FAILED:', err?.stack || err?.message || err);
  process.exit(1);
});
