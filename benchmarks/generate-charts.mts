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
  concurrentClients: number;
  rps: number;
  p50Ms: number;
  p95Ms: number;
  p99Ms: number;
  errorRatePct: number;
  peakAppRssMib: number;
  meanAppRssMib: number;
  appCpuPct: number;
  peakPgMemMib?: number;
  meanPgCpuPct?: number;
}

interface RealtimeStats {
  subscribers: number;
  deliveryRatePct: number;
  p50Ms: number;
  p95Ms: number;
  p99Ms: number;
  peakAppRssMib: number;
  peakPgMemMib: number;
}

interface ToolMetric {
  medianMs: number;
  passed: boolean;
  filesChecked?: number;
}

interface TargetData {
  label: string;
  tooling: {
    installMs: number;
    buildMs: number;
    test: ToolMetric;
    lint: ToolMetric;
    formatCheck: ToolMetric;
    typecheckCold: ToolMetric;
    typecheckIncremental?: ToolMetric;
  };
  docker: { platform: string; imageSizeMib: number; buildMs: number };
  runtimeMetrics: {
    startupMs: number;
    idleAppRssMib: number;
    idlePgMemMib: number | null;
    idleWholeStackMib: number | null;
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
    c342fcf: TargetData;
    '68614e0': TargetData;
  };
  realtimeSseBunPg17: RealtimeStats[];
  authenticatedSessionBunPg17: LatencyStats[];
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
  categories: Array<{
    name: string;
    values: number[];
    labels: string[];
  }>;
  series: Array<{ name: string; color: string }>;
  footer?: string;
}): string {
  const width = 840;
  const padLeft = 170;
  const padRight = 115;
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

  let lx = 24;
  for (const s of opts.series) {
    lines.push(
      `<rect x="${lx}" y="64" width="12" height="12" rx="3" fill="${s.color}"/>`
    );
    lines.push(
      `<text x="${lx + 18}" y="74" font-family="ui-sans-serif, system-ui, -apple-system, sans-serif" font-size="12" fill="${COLORS.text}">${esc(s.name)}</text>`
    );
    lx += s.name.length * 6.9 + 34;
  }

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
      lines.push(
        `<rect x="${padLeft}" y="${by}" width="${bw.toFixed(1)}" height="${barH}" rx="4" fill="${opts.series[si].color}"/>`
      );
      lines.push(
        `<text x="${(padLeft + bw + 6).toFixed(1)}" y="${by + 12}" font-family="ui-monospace, SFMono-Regular, monospace" font-size="11" fill="${COLORS.text}">${esc(cat.labels[si])}</text>`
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
  const width = 840;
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
    lx += s.name.length * 6.9 + 34;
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
  const bs = data.targets.c342fcf;
  const bp = data.targets['68614e0'];
  const runtimes = `Node ${data.environment.nodeVersion} vs Bun ${data.environment.bunVersion}`;

  const series3 = [
    { name: 'Node + Mock Supabase (f39a639)', color: COLORS.node },
    { name: 'Bun + Mock Supabase (c342fcf)', color: COLORS.bunSupa },
    { name: 'Bun + Real PG17 (68614e0)', color: COLORS.bunPg },
  ];

  const fmtToolLabel = (m: ToolMetric) =>
    `${fmtSec(m.medianMs)}${m.passed ? '' : ' (fail)'}`;

  // 1. Developer Tooling
  const toolingSvg = renderGroupedHorizontalBarChart({
    title: 'Developer Tooling Duration (Lower is Better)',
    subtitle: `Warm-cache clean install, production build, and median of 3 uncached runs — ${runtimes}`,
    series: series3,
    categories: [
      {
        name: 'Install',
        values: [
          n.tooling.installMs,
          bs.tooling.installMs,
          bp.tooling.installMs,
        ],
        labels: [
          fmtSec(n.tooling.installMs),
          fmtSec(bs.tooling.installMs),
          fmtSec(bp.tooling.installMs),
        ],
      },
      {
        name: 'Prod Build',
        values: [n.tooling.buildMs, bs.tooling.buildMs, bp.tooling.buildMs],
        labels: [
          fmtSec(n.tooling.buildMs),
          fmtSec(bs.tooling.buildMs),
          fmtSec(bp.tooling.buildMs),
        ],
      },
      {
        name: 'Unit Tests',
        values: [
          n.tooling.test.medianMs,
          bs.tooling.test.medianMs,
          bp.tooling.test.medianMs,
        ],
        labels: [
          fmtToolLabel(n.tooling.test),
          fmtToolLabel(bs.tooling.test),
          fmtToolLabel(bp.tooling.test),
        ],
      },
      {
        name: 'Lint',
        values: [
          n.tooling.lint.medianMs,
          bs.tooling.lint.medianMs,
          bp.tooling.lint.medianMs,
        ],
        labels: [
          fmtToolLabel(n.tooling.lint),
          fmtToolLabel(bs.tooling.lint),
          fmtToolLabel(bp.tooling.lint),
        ],
      },
      {
        name: 'Format Check',
        values: [
          n.tooling.formatCheck.medianMs,
          bs.tooling.formatCheck.medianMs,
          bp.tooling.formatCheck.medianMs,
        ],
        labels: [
          fmtToolLabel(n.tooling.formatCheck),
          fmtToolLabel(bs.tooling.formatCheck),
          fmtToolLabel(bp.tooling.formatCheck),
        ],
      },
      {
        name: 'Typecheck (Cold)',
        values: [
          n.tooling.typecheckCold.medianMs,
          bs.tooling.typecheckCold.medianMs,
          bp.tooling.typecheckCold.medianMs,
        ],
        labels: [
          fmtToolLabel(n.tooling.typecheckCold),
          fmtToolLabel(bs.tooling.typecheckCold),
          fmtToolLabel(bp.tooling.typecheckCold),
        ],
      },
    ],
    footer:
      'Typecheck (Cold): tsc --noEmit --incremental false (f39a639/c342fcf) vs bun check --force (68614e0, 621 files). Format check failed on f39a639/c342fcf (pre-existing drift).',
  });
  writeFileSync(join(OUT_DIR, 'tooling-times.svg'), toolingSvg, 'utf8');

  // 2. Startup, Memory (MiB, sampled during load), and Docker Image Size (linux/amd64)
  const peakNode = Math.max(
    ...n.runtimeMetrics.loginLoad.map((r) => r.peakAppRssMib)
  );
  const peakBs = Math.max(
    ...bs.runtimeMetrics.loginLoad.map((r) => r.peakAppRssMib)
  );
  const peakBp = Math.max(
    ...bp.runtimeMetrics.loginLoad.map((r) => r.peakAppRssMib)
  );

  const runtimeSvg = renderGroupedHorizontalBarChart({
    title:
      'Startup, App Memory (MiB RSS), and Docker Image Size (Lower is Better)',
    subtitle: `Standalone production server — ${runtimes}`,
    series: series3,
    categories: [
      {
        name: 'Cold Startup',
        values: [
          n.runtimeMetrics.startupMs,
          bs.runtimeMetrics.startupMs,
          bp.runtimeMetrics.startupMs,
        ],
        labels: [
          `${n.runtimeMetrics.startupMs} ms`,
          `${bs.runtimeMetrics.startupMs} ms`,
          `${bp.runtimeMetrics.startupMs} ms`,
        ],
      },
      {
        name: 'Idle App RSS',
        values: [
          n.runtimeMetrics.idleAppRssMib,
          bs.runtimeMetrics.idleAppRssMib,
          bp.runtimeMetrics.idleAppRssMib,
        ],
        labels: [
          `${n.runtimeMetrics.idleAppRssMib} MiB`,
          `${bs.runtimeMetrics.idleAppRssMib} MiB`,
          `${bp.runtimeMetrics.idleAppRssMib} MiB`,
        ],
      },
      {
        name: 'Peak Load App RSS',
        values: [peakNode, peakBs, peakBp],
        labels: [`${peakNode} MiB`, `${peakBs} MiB`, `${peakBp} MiB`],
      },
      {
        name: 'Docker Image (amd64)',
        values: [
          n.docker.imageSizeMib,
          bs.docker.imageSizeMib,
          bp.docker.imageSizeMib,
        ],
        labels: [
          `${n.docker.imageSizeMib} MiB`,
          `${bs.docker.imageSizeMib} MiB`,
          `${bp.docker.imageSizeMib} MiB`,
        ],
      },
    ],
    footer: `Peak Load RSS sampled every 200ms during active load. Bun+Real PG17 idle whole-stack = ${bp.runtimeMetrics.idleWholeStackMib ?? 'n/a'} MiB (PG17 idle ${bp.runtimeMetrics.idlePgMemMib ?? 'n/a'} MiB).`,
  });
  writeFileSync(
    join(OUT_DIR, 'runtime-memory-startup.svg'),
    runtimeSvg,
    'utf8'
  );

  // 3. HTTP Throughput (/login SSR) across 1/10/50/100 concurrent clients
  const httpSvg = renderLineScalingChart({
    title:
      'SSR Throughput on GET /login by Concurrent Clients (Higher is Better)',
    subtitle: `Closed-loop request workers (4s windows after warmup, 0% errors) — ${runtimes}`,
    xLabels: ['1 client', '10 clients', '50 clients', '100 clients'],
    leftTitle: 'Requests / sec (req/s)',
    leftSeries: [
      {
        name: 'Node + Mock Supabase (f39a639)',
        color: COLORS.node,
        values: n.runtimeMetrics.loginLoad.map((r) => r.rps),
        suffix: '',
      },
      {
        name: 'Bun + Mock Supabase (c342fcf)',
        color: COLORS.bunSupa,
        values: bs.runtimeMetrics.loginLoad.map((r) => r.rps),
        suffix: '',
      },
      {
        name: 'Bun + Real PG17 (68614e0)',
        color: COLORS.bunPg,
        values: bp.runtimeMetrics.loginLoad.map((r) => r.rps),
        suffix: '',
      },
    ],
    footer:
      'All three render /login with production Next.js standalone builds over loopback. Supabase targets use a local HTTP mock backend.',
  });
  writeFileSync(join(OUT_DIR, 'http-throughput-login.svg'), httpSvg, 'utf8');

  // 4. SSE Realtime Scaling on Bun + Real PostgreSQL 17
  if (data.realtimeSseBunPg17.length > 0) {
    const sseSvg = renderLineScalingChart({
      title:
        'SSE Realtime Delivery Latency (PostgreSQL LISTEN/NOTIFY on Bun + Real PG17)',
      subtitle: `End-to-end DB INSERT to N concurrent SSE subscribers (5 events x N subscribers) — ${runtimes}`,
      xLabels: data.realtimeSseBunPg17.map(
        (r) =>
          `${r.subscribers} ${r.subscribers === 1 ? 'subscriber' : 'subscribers'}`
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
        'Measured end-to-end on live disposable PostgreSQL 17 (no external Realtime service). Delivery rate and during-load RSS/CPU in benchmarks/results.json.',
    });
    writeFileSync(join(OUT_DIR, 'realtime-sse-scaling.svg'), sseSvg, 'utf8');
  }

  console.log(`[charts] Generated SVG charts in ${OUT_DIR}`);
}

main();
