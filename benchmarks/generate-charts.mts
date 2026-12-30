#!/usr/bin/env bun
/**
 * Generates publication-ready SVG benchmark charts from benchmarks/results.json
 * into docs/benchmarks/*.svg. Zero external dependencies.
 */

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const REPO_ROOT = resolve(import.meta.dir, '..');
const RESULTS_PATH = join(REPO_ROOT, 'benchmarks/results.json');
const OUT_DIR = join(REPO_ROOT, 'docs/benchmarks');

interface LatencyStats {
  concurrency: number;
  rps: number;
  p50Ms: number;
  p95Ms: number;
  p99Ms: number;
  errorRatePct: number;
  appRssMb: number;
  appCpuPct: number;
  pgMemMb?: number;
}

interface RealtimeStats {
  users: number;
  deliveryRatePct: number;
  p50Ms: number;
  p95Ms: number;
  p99Ms: number;
  appRssMb: number;
  pgMemMb: number;
}

interface TargetData {
  label: string;
  tooling: {
    installMs: number;
    buildMs: number;
    test: { medianMs: number };
    lint: { medianMs: number };
    formatCheck: { medianMs: number };
    typecheck: { medianMs: number };
  };
  docker: { imageSizeMb: number; buildMs: number };
  runtimeMetrics: {
    startupMs: number;
    idleAppRssMb: number;
    idlePgMemMb: number | null;
    idleWholeStackMb: number | null;
    healthLoad: LatencyStats[];
    loginLoad: LatencyStats[];
  };
}

interface Results {
  environment: {
    bunVersion: string;
    nodeVersion: string;
  };
  targets: {
    f39a639: TargetData;
    e9f5cfa: TargetData;
    '40bf113': TargetData;
  };
  realtimeSseBunPg17: RealtimeStats[];
  authenticatedContactsBunPg17: LatencyStats[];
}

const COLORS = {
  node: '#64748b',
  bunSupa: '#f59e0b',
  bunPg: '#10b981',
  accent: '#3b82f6',
  text: '#0f172a',
  muted: '#475569',
  grid: '#e2e8f0',
  bg: '#ffffff',
};

function esc(s: string): string {
  return s
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

function fmtSec(ms: number): string {
  return ms >= 1000 ? `${(ms / 1000).toFixed(2)}s` : `${Math.round(ms)}ms`;
}

function renderGroupedHorizontalBarChart(opts: {
  title: string;
  subtitle: string;
  unit: string;
  categories: Array<{
    name: string;
    values: number[];
    formatter?: (v: number) => string;
  }>;
  series: Array<{ name: string; color: string }>;
  footer?: string;
}): string {
  const width = 820;
  const padLeft = 155;
  const padRight = 85;
  const padTop = 86;
  const padBottom = opts.footer ? 52 : 34;
  const barH = 16;
  const barGap = 5;
  const groupGap = 22;
  const groupH = opts.series.length * (barH + barGap) - barGap;
  const chartW = width - padLeft - padRight;
  const height =
    padTop +
    opts.categories.length * (groupH + groupGap) -
    groupGap +
    padBottom;

  const maxVal = Math.max(1, ...opts.categories.flatMap((c) => c.values));

  const lines: string[] = [];
  lines.push(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-label="${esc(opts.title)}">`
  );
  lines.push(
    `<rect width="${width}" height="${height}" rx="12" fill="${COLORS.bg}" stroke="${COLORS.grid}" stroke-width="1"/>`
  );
  lines.push(
    `<text x="24" y="34" font-family="ui-sans-serif, system-ui, -apple-system, sans-serif" font-size="18" font-weight="700" fill="${COLORS.text}">${esc(opts.title)}</text>`
  );
  lines.push(
    `<text x="24" y="54" font-family="ui-sans-serif, system-ui, -apple-system, sans-serif" font-size="12" fill="${COLORS.muted}">${esc(opts.subtitle)}</text>`
  );

  // Legend
  let lx = 24;
  for (const s of opts.series) {
    lines.push(
      `<rect x="${lx}" y="64" width="12" height="12" rx="3" fill="${s.color}"/>`
    );
    lines.push(
      `<text x="${lx + 18}" y="74" font-family="ui-sans-serif, system-ui, -apple-system, sans-serif" font-size="12" fill="${COLORS.text}">${esc(s.name)}</text>`
    );
    lx += s.name.length * 7.2 + 38;
  }

  // Gridlines
  for (let t = 0; t <= 4; t++) {
    const gx = padLeft + (chartW * t) / 4;
    lines.push(
      `<line x1="${gx.toFixed(1)}" y1="${padTop - 8}" x2="${gx.toFixed(1)}" y2="${height - padBottom + 6}" stroke="${COLORS.grid}" stroke-dasharray="${t === 0 ? '' : '3 3'}"/>`
    );
  }

  opts.categories.forEach((cat, ci) => {
    const gy = padTop + ci * (groupH + groupGap);
    lines.push(
      `<text x="${padLeft - 12}" y="${gy + groupH / 2 + 4}" text-anchor="end" font-family="ui-sans-serif, system-ui, -apple-system, sans-serif" font-size="12.5" font-weight="600" fill="${COLORS.text}">${esc(cat.name)}</text>`
    );
    cat.values.forEach((val, si) => {
      const by = gy + si * (barH + barGap);
      const bw = Math.max(2, (val / maxVal) * chartW);
      const label = cat.formatter ? cat.formatter(val) : `${val}${opts.unit}`;
      lines.push(
        `<rect x="${padLeft}" y="${by}" width="${bw.toFixed(1)}" height="${barH}" rx="4" fill="${opts.series[si].color}"/>`
      );
      lines.push(
        `<text x="${(padLeft + bw + 6).toFixed(1)}" y="${by + 12}" font-family="ui-monospace, SFMono-Regular, monospace" font-size="11" fill="${COLORS.text}">${esc(label)}</text>`
      );
    });
  });

  if (opts.footer) {
    lines.push(
      `<text x="24" y="${height - 16}" font-family="ui-sans-serif, system-ui, -apple-system, sans-serif" font-size="11" fill="${COLORS.muted}">${esc(opts.footer)}</text>`
    );
  }

  lines.push('</svg>');
  return `${lines.join('\n')}\n`;
}

function renderLineScalingChart(opts: {
  title: string;
  subtitle: string;
  xLabels: string[];
  leftTitle: string;
  leftSeries: Array<{
    name: string;
    color: string;
    values: number[];
    suffix: string;
  }>;
  footer: string;
}): string {
  const width = 820;
  const height = 360;
  const padLeft = 72;
  const padRight = 32;
  const padTop = 92;
  const padBottom = 64;
  const chartW = width - padLeft - padRight;
  const chartH = height - padTop - padBottom;

  const maxVal = Math.max(1, ...opts.leftSeries.flatMap((s) => s.values));
  const niceMax = Math.ceil(maxVal * 1.15);

  const lines: string[] = [];
  lines.push(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-label="${esc(opts.title)}">`
  );
  lines.push(
    `<rect width="${width}" height="${height}" rx="12" fill="${COLORS.bg}" stroke="${COLORS.grid}" stroke-width="1"/>`
  );
  lines.push(
    `<text x="24" y="34" font-family="ui-sans-serif, system-ui, -apple-system, sans-serif" font-size="18" font-weight="700" fill="${COLORS.text}">${esc(opts.title)}</text>`
  );
  lines.push(
    `<text x="24" y="54" font-family="ui-sans-serif, system-ui, -apple-system, sans-serif" font-size="12" fill="${COLORS.muted}">${esc(opts.subtitle)}</text>`
  );

  let lx = 24;
  for (const s of opts.leftSeries) {
    lines.push(
      `<rect x="${lx}" y="66" width="12" height="4" rx="2" fill="${s.color}"/>`
    );
    lines.push(
      `<text x="${lx + 18}" y="72" font-family="ui-sans-serif, system-ui, -apple-system, sans-serif" font-size="12" fill="${COLORS.text}">${esc(s.name)}</text>`
    );
    lx += s.name.length * 7.2 + 38;
  }

  for (let i = 0; i <= 4; i++) {
    const gy = padTop + (chartH * i) / 4;
    const val = Math.round(niceMax * (1 - i / 4));
    lines.push(
      `<line x1="${padLeft}" y1="${gy.toFixed(1)}" x2="${width - padRight}" y2="${gy.toFixed(1)}" stroke="${COLORS.grid}" stroke-dasharray="${i === 4 ? '' : '3 3'}"/>`
    );
    lines.push(
      `<text x="${padLeft - 10}" y="${(gy + 4).toFixed(1)}" text-anchor="end" font-family="ui-monospace, SFMono-Regular, monospace" font-size="11" fill="${COLORS.muted}">${val}</text>`
    );
  }

  lines.push(
    `<text x="16" y="${padTop + chartH / 2}" transform="rotate(-90 16 ${padTop + chartH / 2})" text-anchor="middle" font-family="ui-sans-serif, system-ui, -apple-system, sans-serif" font-size="11.5" fill="${COLORS.muted}">${esc(opts.leftTitle)}</text>`
  );

  const stepX =
    opts.xLabels.length > 1 ? chartW / (opts.xLabels.length - 1) : chartW;
  opts.xLabels.forEach((xl, idx) => {
    const x = padLeft + idx * stepX;
    lines.push(
      `<text x="${x.toFixed(1)}" y="${height - padBottom + 20}" text-anchor="middle" font-family="ui-sans-serif, system-ui, -apple-system, sans-serif" font-size="12" font-weight="600" fill="${COLORS.text}">${esc(xl)}</text>`
    );
  });

  for (const s of opts.leftSeries) {
    const pts = s.values.map((v, idx) => {
      const x = padLeft + idx * stepX;
      const y = padTop + chartH - (v / niceMax) * chartH;
      return { x, y, v };
    });
    const d = pts
      .map(
        (p, idx) =>
          `${idx === 0 ? 'M' : 'L'} ${p.x.toFixed(1)} ${p.y.toFixed(1)}`
      )
      .join(' ');
    lines.push(
      `<path d="${d}" fill="none" stroke="${s.color}" stroke-width="2.5"/>`
    );
    for (const p of pts) {
      lines.push(
        `<circle cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="4" fill="${s.color}"/>`
      );
      lines.push(
        `<text x="${p.x.toFixed(1)}" y="${(p.y - 9).toFixed(1)}" text-anchor="middle" font-family="ui-monospace, SFMono-Regular, monospace" font-size="10.5" fill="${s.color}">${p.v}${s.suffix}</text>`
      );
    }
  }

  lines.push(
    `<text x="24" y="${height - 14}" font-family="ui-sans-serif, system-ui, -apple-system, sans-serif" font-size="11" fill="${COLORS.muted}">${esc(opts.footer)}</text>`
  );
  lines.push('</svg>');
  return `${lines.join('\n')}\n`;
}

function main() {
  const data = JSON.parse(readFileSync(RESULTS_PATH, 'utf8')) as Results;
  mkdirSync(OUT_DIR, { recursive: true });

  const n = data.targets.f39a639;
  const bs = data.targets.e9f5cfa;
  const bp = data.targets['40bf113'];
  const hw = `Node ${data.environment.nodeVersion} vs Bun ${data.environment.bunVersion}`;

  const series3 = [
    { name: 'Node + Supabase (f39a639)', color: COLORS.node },
    { name: 'Bun + Supabase (e9f5cfa)', color: COLORS.bunSupa },
    { name: 'Bun + PostgreSQL 17 (40bf113)', color: COLORS.bunPg },
  ];

  // 1. Developer Tooling
  const toolingSvg = renderGroupedHorizontalBarChart({
    title: 'Developer Tooling Duration (Lower is Better)',
    subtitle: `Clean install (warm cache), production build, and median of 3 runs for checks — ${hw}`,
    unit: 'ms',
    series: series3,
    categories: [
      {
        name: 'Install',
        values: [
          n.tooling.installMs,
          bs.tooling.installMs,
          bp.tooling.installMs,
        ],
        formatter: fmtSec,
      },
      {
        name: 'Prod Build',
        values: [n.tooling.buildMs, bs.tooling.buildMs, bp.tooling.buildMs],
        formatter: fmtSec,
      },
      {
        name: 'Unit Tests',
        values: [
          n.tooling.test.medianMs,
          bs.tooling.test.medianMs,
          bp.tooling.test.medianMs,
        ],
        formatter: fmtSec,
      },
      {
        name: 'Lint',
        values: [
          n.tooling.lint.medianMs,
          bs.tooling.lint.medianMs,
          bp.tooling.lint.medianMs,
        ],
        formatter: fmtSec,
      },
      {
        name: 'Format Check',
        values: [
          n.tooling.formatCheck.medianMs,
          bs.tooling.formatCheck.medianMs,
          bp.tooling.formatCheck.medianMs,
        ],
        formatter: fmtSec,
      },
      {
        name: 'Typecheck',
        values: [
          n.tooling.typecheck.medianMs,
          bs.tooling.typecheck.medianMs,
          bp.tooling.typecheck.medianMs,
        ],
        formatter: fmtSec,
      },
    ],
    footer:
      'f39a639: npm/vitest/eslint/prettier/tsc | e9f5cfa: bun + vitest/eslint/prettier/tsc | 40bf113: native bun test/lint/fmt/check.',
  });
  writeFileSync(join(OUT_DIR, 'tooling-times.svg'), toolingSvg, 'utf8');

  // 2. Startup, Memory & Docker Image Size
  const peakNode = Math.max(
    ...n.runtimeMetrics.loginLoad.map((r) => r.appRssMb)
  );
  const peakBs = Math.max(
    ...bs.runtimeMetrics.loginLoad.map((r) => r.appRssMb)
  );
  const peakBp = Math.max(
    ...bp.runtimeMetrics.loginLoad.map((r) => r.appRssMb)
  );

  const runtimeSvg = renderGroupedHorizontalBarChart({
    title: 'Startup, App Memory (RSS), and Docker Image Size (Lower is Better)',
    subtitle: `Standalone production server on same host — ${hw}`,
    unit: '',
    series: series3,
    categories: [
      {
        name: 'Cold Startup',
        values: [
          n.runtimeMetrics.startupMs,
          bs.runtimeMetrics.startupMs,
          bp.runtimeMetrics.startupMs,
        ],
        formatter: (v) => `${v} ms`,
      },
      {
        name: 'Idle App RSS',
        values: [
          n.runtimeMetrics.idleAppRssMb,
          bs.runtimeMetrics.idleAppRssMb,
          bp.runtimeMetrics.idleAppRssMb,
        ],
        formatter: (v) => `${v} MB`,
      },
      {
        name: 'Load App RSS (Peak)',
        values: [peakNode, peakBs, peakBp],
        formatter: (v) => `${v} MB`,
      },
      {
        name: 'Docker Image Size',
        values: [
          n.docker.imageSizeMb,
          bs.docker.imageSizeMb,
          bp.docker.imageSizeMb,
        ],
        formatter: (v) => `${v} MB`,
      },
    ],
    footer: `Note: Bun+PG17 idle whole-stack (app + pgvector/pgvector:pg17) = ${bp.runtimeMetrics.idleWholeStackMb ?? 'n/a'} MB (PG17 idle ${bp.runtimeMetrics.idlePgMemMb ?? 'n/a'} MB). Supabase commits use local mock backend.`,
  });
  writeFileSync(
    join(OUT_DIR, 'runtime-memory-startup.svg'),
    runtimeSvg,
    'utf8'
  );

  // 3. HTTP Throughput (/login SSR) across 1/10/50/100 concurrent users
  const httpSvg = renderLineScalingChart({
    title: 'SSR Throughput on GET /login Across Concurrency (Higher is Better)',
    subtitle: `4-second bounded windows per level after warmup — ${hw}`,
    xLabels: ['1 user', '10 users', '50 users', '100 users'],
    leftTitle: 'Requests / sec (req/s)',
    leftSeries: [
      {
        name: 'Node + Supabase (f39a639)',
        color: COLORS.node,
        values: n.runtimeMetrics.loginLoad.map((r) => r.rps),
        suffix: '',
      },
      {
        name: 'Bun + Supabase (e9f5cfa)',
        color: COLORS.bunSupa,
        values: bs.runtimeMetrics.loginLoad.map((r) => r.rps),
        suffix: '',
      },
      {
        name: 'Bun + PostgreSQL 17 (40bf113)',
        color: COLORS.bunPg,
        values: bp.runtimeMetrics.loginLoad.map((r) => r.rps),
        suffix: '',
      },
    ],
    footer:
      'All three render /login with production Next.js standalone builds. Error rate was 0% across measured levels unless noted in results.json.',
  });
  writeFileSync(join(OUT_DIR, 'http-throughput-login.svg'), httpSvg, 'utf8');

  // 4. SSE Realtime Scaling on Bun + PostgreSQL 17
  if (data.realtimeSseBunPg17.length > 0) {
    const sseSvg = renderLineScalingChart({
      title:
        'SSE Realtime Delivery Latency (PostgreSQL LISTEN/NOTIFY on Bun + PG17)',
      subtitle: `End-to-end DB INSERT to connected SSE subscribers (5 events x N users) — ${hw}`,
      xLabels: data.realtimeSseBunPg17.map(
        (r) => `${r.users} ${r.users === 1 ? 'user' : 'users'}`
      ),
      leftTitle: 'Latency (ms)',
      leftSeries: [
        {
          name: 'p50 Latency (ms)',
          color: COLORS.bunPg,
          values: data.realtimeSseBunPg17.map((r) => r.p50Ms),
          suffix: 'ms',
        },
        {
          name: 'p95 Latency (ms)',
          color: COLORS.accent,
          values: data.realtimeSseBunPg17.map((r) => r.p95Ms),
          suffix: 'ms',
        },
        {
          name: 'p99 Latency (ms)',
          color: COLORS.bunSupa,
          values: data.realtimeSseBunPg17.map((r) => r.p99Ms),
          suffix: 'ms',
        },
      ],
      footer:
        'Measured end-to-end on live disposable PostgreSQL 17 (no external Realtime service). Delivery rate and RSS reported in benchmarks/results.json.',
    });
    writeFileSync(join(OUT_DIR, 'realtime-sse-scaling.svg'), sseSvg, 'utf8');
  }

  console.log(`[charts] Generated SVG charts in ${OUT_DIR}`);
}

main();
