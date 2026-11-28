import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const TEXT_EXTENSIONS = new Set([
  '.js',
  '.jsx',
  '.mjs',
  '.cjs',
  '.json',
  '.css',
  '.html',
  '.txt',
  '.svg',
  '.md',
]);

const IGNORED_FILENAMES = new Set(['.DS_Store', 'Thumbs.db']);

function compareAscii(a, b) {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function collectFilesRecursively(baseDir, currentDir, output) {
  if (!fs.existsSync(currentDir)) return;
  const entries = fs.readdirSync(currentDir, { withFileTypes: true });
  entries.sort((a, b) => compareAscii(a.name, b.name));

  for (const entry of entries) {
    if (IGNORED_FILENAMES.has(entry.name)) continue;
    const absPath = path.join(currentDir, entry.name);
    if (entry.isDirectory()) {
      collectFilesRecursively(baseDir, absPath, output);
    } else if (entry.isFile()) {
      const relPath = path.relative(baseDir, absPath).split(path.sep).join('/');
      output.push({ relPath, absPath });
    }
  }
}

function normalizeFileBuffer(absPath) {
  const raw = fs.readFileSync(absPath);
  const ext = path.extname(absPath).toLowerCase();
  if (!TEXT_EXTENSIONS.has(ext)) {
    return raw;
  }
  const normalized = raw.toString('utf8').replace(/\r\n/g, '\n');
  return Buffer.from(normalized, 'utf8');
}

/**
 * Compute a deterministic frontend build signature BEFORE Vite builds once.
 * Both the client bundle (`__DEALSATHI_BUILD_ID__`), `dist/_spa.html`, and
 * `backend/ssr/entry-ssr.cjs` consume this exact signature in a single pass.
 */
export function computeFrontendBuildSignature(frontendRoot) {
  const rootDir = path.resolve(frontendRoot);
  const inputs = [];

  const rootFiles = [
    'package.json',
    'package-lock.json',
    'index.html',
    'vite.config.js',
    'tailwind.config.js',
    'postcss.config.js',
    'scripts/build-signature.mjs',
    'scripts/build-ssr.mjs',
    'scripts/spa-fallback.mjs',
  ];

  for (const relPath of rootFiles) {
    const absPath = path.join(rootDir, relPath);
    if (fs.existsSync(absPath) && fs.statSync(absPath).isFile()) {
      inputs.push({ relPath, absPath });
    }
  }

  collectFilesRecursively(rootDir, path.join(rootDir, 'src'), inputs);
  collectFilesRecursively(rootDir, path.join(rootDir, 'public'), inputs);

  inputs.sort((a, b) => compareAscii(a.relPath, b.relPath));

  const hash = crypto.createHash('sha256');
  for (const item of inputs) {
    const contentBuf = normalizeFileBuffer(item.absPath);
    hash.update(item.relPath, 'utf8');
    hash.update('\0');
    hash.update(String(contentBuf.length), 'utf8');
    hash.update('\0');
    hash.update(contentBuf);
    hash.update('\0');
  }

  const fullHex = hash.digest('hex');
  return {
    buildId: fullHex.slice(0, 16),
    algorithm: 'sha256-16',
    sourceInputCount: inputs.length,
  };
}
