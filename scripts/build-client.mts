#!/usr/bin/env bun
import { build } from 'bun';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import postcss from 'postcss';
import tailwindcss from '@tailwindcss/postcss';

const ROOT = resolve(import.meta.dir, '..');
const OUT_DIR = join(ROOT, 'dist', 'client');
const ASSETS_DIR = join(OUT_DIR, 'assets');

export async function buildClient(): Promise<{ js: string; css: string }> {
  const t0 = performance.now();
  rmSync(OUT_DIR, { recursive: true, force: true });
  mkdirSync(ASSETS_DIR, { recursive: true });

  // 1. Bundle React 19 SPA with Bun.build
  const isProd = process.env.NODE_ENV !== 'development';
  const buildResult = await build({
    entrypoints: [join(ROOT, 'src', 'client', 'main.tsx')],
    outdir: ASSETS_DIR,
    target: 'browser',
    format: 'esm',
    minify: isProd,
    sourcemap: isProd ? 'none' : 'linked',
    naming: 'app-[hash].[ext]',
    define: {
      'process.env.NODE_ENV': JSON.stringify(
        isProd ? 'production' : 'development'
      ),
      'process.env.NEXT_PUBLIC_APP_LOCALE': JSON.stringify(
        process.env.NEXT_PUBLIC_APP_LOCALE ?? ''
      ),
      'process.env.NEXT_PUBLIC_SITE_URL': JSON.stringify(
        process.env.NEXT_PUBLIC_SITE_URL ?? ''
      ),
    },
  });

  if (!buildResult.success) {
    for (const log of buildResult.logs) {
      console.error(log);
    }
    throw new Error('Client bundle build failed');
  }

  const jsOutput = buildResult.outputs.find(
    (o) => o.kind === 'entry-point' && o.path.endsWith('.js')
  );
  if (!jsOutput) {
    throw new Error('Client bundle produced no JS entry-point');
  }
  const jsFilename = jsOutput.path.split('/').pop()!;

  // Collect any library CSS emitted by Bun.build (e.g. @xyflow/react/dist/style.css)
  // and merge it with our Tailwind v4 stylesheet into a single hashed CSS file.
  let extraCss = '';
  for (const output of buildResult.outputs) {
    if (output.path.endsWith('.css')) {
      extraCss += '\n' + readFileSync(output.path, 'utf8');
      rmSync(output.path, { force: true });
    }
  }

  // 2. Compile Tailwind v4 CSS via PostCSS
  const cssInputPath = join(ROOT, 'src', 'app', 'globals.css');
  const cssSource = readFileSync(cssInputPath, 'utf8');
  const cssResult = await postcss([tailwindcss()]).process(cssSource, {
    from: cssInputPath,
  });
  const combinedCss = `${cssResult.css}${extraCss}`;
  const cssHash = createHash('sha256')
    .update(combinedCss)
    .digest('hex')
    .slice(0, 12);
  const cssFilename = `app-${cssHash}.css`;
  writeFileSync(join(ASSETS_DIR, cssFilename), combinedCss, 'utf8');

  const manifest = {
    js: `/assets/${jsFilename}`,
    css: `/assets/${cssFilename}`,
  };
  writeFileSync(
    join(OUT_DIR, 'manifest.json'),
    JSON.stringify(manifest, null, 2),
    'utf8'
  );

  const elapsed = Math.round(performance.now() - t0);
  console.log(
    `Built client SPA in ${elapsed}ms -> ${manifest.js}, ${manifest.css}`
  );
  return manifest;
}

if (import.meta.main) {
  await buildClient();
}
