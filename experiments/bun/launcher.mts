import { spawn } from 'node:child_process';
import { Archive, embeddedFiles } from 'bun';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const [command = 'serve', ...extra] = process.argv.slice(2);
if (!['serve', 'migrate'].includes(command) || extra.length) {
  throw new Error('Usage: wacrm [serve|migrate]');
}
if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is required');
if (command === 'serve') {
  for (const key of ['AUTH_SECRET', 'ENCRYPTION_KEY']) {
    if (!process.env[key]) throw new Error(key + ' is required');
  }
  process.env.HOSTNAME = process.env.WACRM_HOST || '127.0.0.1';
  process.env.STORAGE_DIR = resolve(
    process.env.STORAGE_DIR?.trim() || 'data/storage'
  );
}

const [archive] = embeddedFiles;
const dir = mkdtempSync(join(tmpdir(), 'wacrm-server-'));
process.on('exit', () => rmSync(dir, { recursive: true, force: true }));
await new Archive(archive).extract(dir);
process.chdir(dir);
const entry = join(dir, command === 'serve' ? 'server.js' : 'db-migrate.mts');
// Run the traced Next.js tree with normal on-disk package resolution.
const child = spawn(process.execPath, ['--no-env-file', entry], {
  env: { ...process.env, BUN_BE_BUN: '1' },
  stdio: 'inherit',
});
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => child.kill(signal));
}
child.on('exit', (code, signal) => {
  process.exitCode = code ?? (signal === 'SIGINT' ? 130 : 143);
});
