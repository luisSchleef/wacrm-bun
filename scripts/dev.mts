#!/usr/bin/env bun
import { watch } from 'node:fs';
import { join, resolve } from 'node:path';
import { buildClient } from './build-client.mts';
import { startServer } from '../src/server/index.ts';

if (!process.env.NODE_ENV) {
  Object.assign(process.env, { NODE_ENV: 'development' });
}

const ROOT = resolve(import.meta.dir, '..');
const manifest = await buildClient();

const server = startServer({
  rootDir: ROOT,
  manifest,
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
    const next = await buildClient();
    manifest.js = next.js;
    manifest.css = next.css;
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
  watch(join(ROOT, 'src'), { recursive: true }, scheduleRebuild),
  watch(join(ROOT, 'messages'), { recursive: true }, scheduleRebuild),
];

const cleanup = () => {
  for (const w of watchers) w.close();
  server.stop(true);
  process.exit(0);
};
process.once('SIGINT', cleanup);
process.once('SIGTERM', cleanup);
