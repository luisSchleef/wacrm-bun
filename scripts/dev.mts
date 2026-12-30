#!/usr/bin/env bun
import { spawn } from 'node:child_process';
import { watch } from 'node:fs';
import { join, resolve } from 'node:path';
import { buildClient } from './build-client.mts';

if (!process.env.NODE_ENV) {
  Object.assign(process.env, { NODE_ENV: 'development' });
}

const ROOT = resolve(import.meta.dir, '..');
await buildClient();

// Run the native HTTP server under `bun --watch` so backend route, auth,
// and server module edits restart automatically. In dev mode, the server
// also re-reads `dist/client/manifest.json` per HTML request so client SPA
// rebuilds take effect immediately without a manual restart.
const serverProc = spawn('bun', ['--watch', 'src/server/index.ts'], {
  cwd: ROOT,
  env: { ...process.env, NODE_ENV: 'development' },
  stdio: 'inherit',
});

let building = false;
let pending = false;

async function rebuild() {
  if (building) {
    pending = true;
    return;
  }
  building = true;
  try {
    await buildClient();
  } catch (err) {
    console.error('[dev] client rebuild failed:', err);
  } finally {
    building = false;
    if (pending) {
      pending = false;
      void rebuild();
    }
  }
}

let timer: ReturnType<typeof setTimeout> | null = null;
const scheduleRebuild = () => {
  if (timer) clearTimeout(timer);
  timer = setTimeout(() => {
    void rebuild();
  }, 150);
};

const watchers = [
  watch(join(ROOT, 'src', 'client'), { recursive: true }, scheduleRebuild),
  watch(join(ROOT, 'src', 'components'), { recursive: true }, scheduleRebuild),
  watch(join(ROOT, 'src', 'hooks'), { recursive: true }, scheduleRebuild),
  watch(join(ROOT, 'src', 'app'), { recursive: true }, scheduleRebuild),
  watch(join(ROOT, 'src', 'i18n'), { recursive: true }, scheduleRebuild),
  watch(join(ROOT, 'messages'), { recursive: true }, scheduleRebuild),
];

const cleanup = () => {
  for (const w of watchers) w.close();
  if (serverProc.exitCode === null) {
    serverProc.kill('SIGTERM');
  }
  process.exit(0);
};
process.once('SIGINT', cleanup);
process.once('SIGTERM', cleanup);

serverProc.once('exit', (code) => {
  for (const w of watchers) w.close();
  process.exit(code ?? 0);
});
