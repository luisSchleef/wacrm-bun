#!/usr/bin/env bun
import { Glob } from 'bun';
import { spawnSync } from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { extname, join, relative, resolve } from 'node:path';
import { buildClient } from './build-client.mts';

const ROOT = resolve(import.meta.dir, '..');
const OUT_FILE = join(ROOT, 'build', 'wacrm');

const MIME_TYPES: Record<string, string> = {
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.wasm': 'application/wasm',
  '.txt': 'text/plain; charset=utf-8',
};

function mimeFor(path: string): string {
  return MIME_TYPES[extname(path).toLowerCase()] ?? 'application/octet-stream';
}

async function main() {
  const t0 = performance.now();
  mkdirSync(join(ROOT, 'build'), { recursive: true });

  // 1. Build the client SPA assets cleanly
  const manifest = await buildClient();

  // 2. Discover all static assets (dist/client/assets/* and public/**)
  const assetEntries: Array<{
    urlPath: string;
    absPath: string;
    contentType: string;
  }> = [];

  const clientAssetsDir = join(ROOT, 'dist', 'client', 'assets');
  for (const rel of new Glob('**/*').scanSync(clientAssetsDir)) {
    const absPath = join(clientAssetsDir, rel);
    if (!statSync(absPath).isFile()) continue;
    assetEntries.push({
      urlPath: `/assets/${rel.replace(/\\/g, '/')}`,
      absPath,
      contentType: mimeFor(absPath),
    });
  }

  const publicDir = join(ROOT, 'public');
  for (const rel of new Glob('**/*').scanSync(publicDir)) {
    const absPath = join(publicDir, rel);
    if (!statSync(absPath).isFile()) continue;
    assetEntries.push({
      urlPath: `/${rel.replace(/\\/g, '/')}`,
      absPath,
      contentType: mimeFor(absPath),
    });
  }

  // 3. Discover all SQL migrations (db/migrations/*.sql)
  const migrationsDir = join(ROOT, 'db', 'migrations');
  const migrationFiles = Array.from(
    new Glob('*.sql').scanSync(migrationsDir)
  ).sort();
  const migrationEntries = migrationFiles.map((file) => ({
    version: file,
    absPath: join(migrationsDir, file),
  }));

  // 4. Generate a temporary standalone entrypoint that statically imports
  //    every asset and SQL migration via Bun's native `{ type: "file" }`
  //    embedding (served directly from $bunfs in memory — zero extraction).
  const workDir = mkdtempSync(join(tmpdir(), 'wacrm-compile-'));
  try {
    const entryPath = join(workDir, 'entry.ts');
    const pkg = JSON.parse(
      readFileSync(join(ROOT, 'package.json'), 'utf8')
    ) as { version: string };

    const lines: string[] = [
      `import { gzipSync } from 'bun';`,
      `import { applyMigrations } from ${JSON.stringify(join(ROOT, 'src', 'lib', 'db', 'migrate.ts'))};`,
      `import { startServer, type EmbeddedAsset } from ${JSON.stringify(join(ROOT, 'src', 'server', 'index.ts'))};`,
    ];

    assetEntries.forEach((entry, idx) => {
      lines.push(
        `import assetFile${idx} from ${JSON.stringify(entry.absPath)} with { type: 'file' };`
      );
    });
    migrationEntries.forEach((entry, idx) => {
      lines.push(
        `import migrationFile${idx} from ${JSON.stringify(entry.absPath)} with { type: 'file' };`
      );
    });

    lines.push(`
const VERSION = ${JSON.stringify(pkg.version)};
const MANIFEST = ${JSON.stringify(manifest)};
const COMPRESSIBLE_RE = /^(application\\/javascript|text\\/css|image\\/svg\\+xml|application\\/json|text\\/plain)/;

async function loadEmbeddedAssets(): Promise<Map<string, EmbeddedAsset>> {
  const specs: Array<[string, string, string]> = [
${assetEntries
  .map(
    (entry, idx) =>
      `    [${JSON.stringify(entry.urlPath)}, assetFile${idx}, ${JSON.stringify(entry.contentType)}],`
  )
  .join('\n')}
  ];
  const map = new Map<string, EmbeddedAsset>();
  for (const [urlPath, filePath, contentType] of specs) {
    const bytes = new Uint8Array(await Bun.file(filePath).arrayBuffer());
    const gzipBytes =
      COMPRESSIBLE_RE.test(contentType) && bytes.byteLength > 1024
        ? gzipSync(bytes)
        : undefined;
    map.set(urlPath, { bytes, gzipBytes, contentType });
  }
  return map;
}

async function loadEmbeddedMigrations() {
  const specs: Array<[string, string]> = [
${migrationEntries
  .map(
    (entry, idx) =>
      `    [${JSON.stringify(entry.version)}, migrationFile${idx}],`
  )
  .join('\n')}
  ];
  const entries = [];
  for (const [version, filePath] of specs) {
    entries.push({ version, sql: await Bun.file(filePath).text() });
  }
  return entries;
}

const cmd = process.argv[2] ?? 'serve';

if (cmd === '--version' || cmd === '-v') {
  console.log(\`wacrm \${VERSION}\`);
  process.exit(0);
}

if (cmd === '--help' || cmd === '-h') {
  console.log(\`wacrm \${VERSION}

Usage:
  wacrm serve     Start the HTTP server (default)
  wacrm migrate   Apply embedded SQL migrations to DATABASE_URL
  wacrm --version Print version\`);
  process.exit(0);
}

if (cmd === 'migrate') {
  const databaseUrl = process.env.DATABASE_URL?.trim();
  if (!databaseUrl) {
    console.error('DATABASE_URL must be set');
    process.exit(1);
  }
  try {
    const migrations = await loadEmbeddedMigrations();
    await applyMigrations(databaseUrl, migrations);
    process.exit(0);
  } catch (err) {
    console.error('Migration failed:', err instanceof Error ? err.message : err);
    process.exit(1);
  }
}

if (cmd === 'serve') {
  if (!process.env.NODE_ENV) {
    Object.assign(process.env, { NODE_ENV: 'production' });
  }
  try {
    const embeddedAssets = await loadEmbeddedAssets();
    startServer({
      manifest: MANIFEST,
      embeddedAssets,
    });
  } catch (err) {
    console.error('[wacrm] startup failed:', err instanceof Error ? err.message : err);
    process.exit(1);
  }
} else {
  console.error(\`Unknown command: \${cmd}. Use "serve" or "migrate".\`);
  process.exit(1);
}
`);

    writeFileSync(entryPath, lines.join('\n'), 'utf8');

    // 5. Compile with Bun into a single native executable (no dotenv/bunfig autoload)
    const compileArgs = [
      '--no-env-file',
      'build',
      '--compile',
      '--minify',
      '--no-compile-autoload-dotenv',
      '--no-compile-autoload-bunfig',
      entryPath,
      '--outfile',
      OUT_FILE,
    ];
    const res = spawnSync('bun', compileArgs, {
      cwd: ROOT,
      stdio: 'inherit',
      env: {
        PATH: process.env.PATH ?? '',
        HOME: process.env.HOME ?? '',
        NODE_ENV: 'production',
        NEXT_PUBLIC_APP_LOCALE: process.env.NEXT_PUBLIC_APP_LOCALE ?? '',
        NEXT_PUBLIC_SITE_URL: process.env.NEXT_PUBLIC_SITE_URL ?? '',
      },
    });
    if (res.status !== 0) {
      throw new Error(`bun build --compile exited with code ${res.status}`);
    }

    const sizeMib = (statSync(OUT_FILE).size / (1024 * 1024)).toFixed(1);
    const elapsed = Math.round(performance.now() - t0);
    console.log(
      `Compiled native binary ${relative(ROOT, OUT_FILE)} (${sizeMib} MiB, ${assetEntries.length} embedded assets, ${migrationEntries.length} embedded migrations) in ${elapsed}ms`
    );
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
}

await main();
