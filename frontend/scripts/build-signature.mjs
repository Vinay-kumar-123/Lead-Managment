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

// Extensionless config files whose line endings must normalize deterministically across Windows/Linux
const TEXT_FILENAMES = new Set(['_redirects', '_headers', '.htaccess']);

const IGNORED_FILENAMES = new Set(['.DS_Store', 'Thumbs.db']);

const TRACKED_BUILD_DEV_DEPS = ['vite', '@vitejs/plugin-react', 'tailwindcss', 'postcss', 'autoprefixer'];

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
  const base = path.basename(absPath);
  if (!TEXT_EXTENSIONS.has(ext) && !TEXT_FILENAMES.has(base)) {
    return raw;
  }
  const normalized = raw.toString('utf8').replace(/\r\n/g, '\n');
  return Buffer.from(normalized, 'utf8');
}

function readJsonSafe(absPath) {
  if (!fs.existsSync(absPath)) return null;
  try {
    return JSON.parse(fs.readFileSync(absPath, 'utf8'));
  } catch {
    return null;
  }
}

/**
 * Extracts a deterministic, OS-independent dependency summary covering runtime
 * dependencies and core compiler tools without volatile lockfile formatting or test deps.
 */
function buildDeterministicDependencyInput(rootDir) {
  const pkg = readJsonSafe(path.join(rootDir, 'package.json')) || {};
  const lock = readJsonSafe(path.join(rootDir, 'package-lock.json'));
  const lockPackages = lock?.packages && typeof lock.packages === 'object' ? lock.packages : {};

  const deps = pkg.dependencies && typeof pkg.dependencies === 'object' ? pkg.dependencies : {};
  const devDeps =
    pkg.devDependencies && typeof pkg.devDependencies === 'object' ? pkg.devDependencies : {};

  const trackedNames = Array.from(
    new Set([
      ...Object.keys(deps),
      ...TRACKED_BUILD_DEV_DEPS.filter((name) => Boolean(devDeps[name])),
    ])
  ).sort(compareAscii);

  const summary = {};
  const displayVersions = {};

  for (const name of trackedNames) {
    const locked = lockPackages[`node_modules/${name}`];
    const resolvedVersion = locked?.version || deps[name] || devDeps[name] || 'unknown';
    summary[name] = {
      version: resolvedVersion,
      ...(locked?.integrity ? { integrity: locked.integrity } : {}),
    };
    displayVersions[name] = resolvedVersion;
  }

  return {
    relPath: 'virtual:dependency-manifest.json',
    contentBuf: Buffer.from(JSON.stringify(summary), 'utf8'),
    displayVersions,
  };
}

export function formatSignatureDiagnostics(signature) {
  if (!signature) return '';
  const counts = signature.sourceCounts || {};
  const depsList = Object.entries(signature.dependencyInputs || {})
    .map(([name, ver]) => `${name}@${ver}`)
    .join(', ');
  return `buildId=${signature.buildId}, inputs=${signature.sourceInputCount} (root=${counts.root || 0}, src=${counts.src || 0}, public=${counts.public || 0}, virtual=${counts.virtual || 0}), deps=[${depsList}]`;
}

/**
 * Compute a deterministic frontend build signature BEFORE Vite builds once.
 * Both the client bundle (`__DEALSATHI_BUILD_ID__`), `dist/_spa.html`, and
 * `backend/ssr/entry-ssr.cjs` consume this exact signature in a single pass.
 */
export function computeFrontendBuildSignature(frontendRoot) {
  const rootDir = path.resolve(frontendRoot);
  const inputs = [];
  const sourceCounts = { root: 0, src: 0, public: 0, virtual: 0 };

  const rootFiles = [
    'package.json',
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
      sourceCounts.root++;
    }
  }

  const srcInputs = [];
  collectFilesRecursively(rootDir, path.join(rootDir, 'src'), srcInputs);
  sourceCounts.src = srcInputs.length;
  inputs.push(...srcInputs);

  const publicInputs = [];
  collectFilesRecursively(rootDir, path.join(rootDir, 'public'), publicInputs);
  sourceCounts.public = publicInputs.length;
  inputs.push(...publicInputs);

  const depInput = buildDeterministicDependencyInput(rootDir);
  inputs.push({ relPath: depInput.relPath, contentBuf: depInput.contentBuf });
  sourceCounts.virtual = 1;

  inputs.sort((a, b) => compareAscii(a.relPath, b.relPath));

  const hash = crypto.createHash('sha256');
  const inputPaths = [];
  for (const item of inputs) {
    const contentBuf = item.contentBuf || normalizeFileBuffer(item.absPath);
    inputPaths.push(item.relPath);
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
    sourceCounts,
    dependencyInputs: depInput.displayVersions,
    inputPaths,
  };
}
