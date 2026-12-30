#!/usr/bin/env bun
/**
 * Reproducible, isolated Phase 8 benchmark suite comparing:
 *   1. Published Next.js 16 baseline (`f7e19f8` via `git archive`) on Bun 1.5
 *   2. Native `Bun.serve` + React 19 SPA (`src/server/index.ts`)
 *   3. Single compiled native executable (`build/wacrm serve`)
 *
 * Isolation guarantees:
 * - Allowlisted env only (never reads `.env.local` or inherits host secrets).
 * - Ephemeral loopback ports only (never 3000 or 54332).
 * - Disposable tmpfs-backed `pgvector/pgvector:pg17` container & temp dirs.
 * - Cleans up all containers and temp directories on exit.
 */

import { sleep, version as bunVersion } from 'bun';
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { join, resolve } from 'node:path';

const REPO_ROOT = resolve(import.meta.dir, '..');
const NEXT_BASELINE_REF = 'f7e19f8';
const OUT_JSON = join(REPO_ROOT, 'benchmarks', 'phase8-results.json');
const LOAD_DURATION_MS = 3000;
const CONCURRENCY_LEVELS = [10, 50] as const;

interface LoadMetrics {
  concurrency: number;
  durationMs: number;
  requests: number;
  errors: number;
  errorRatePct: number;
  rps: number;
  p50Ms: number;
  p95Ms: number;
  p99Ms: number;
  peakAppRssMib: number;
  meanAppRssMib: number;
  appCpuPct: number;
}

interface TargetResult {
  label: string;
  buildMs: number;
  typecheckMs?: number;
  startupMs: number;
  idleRssMib: number;
  workloads: {
    health: LoadMetrics[];
    authSession: LoadMetrics[];
    dbQueryRls: LoadMetrics[];
    loginHtml: LoadMetrics[];
  };
}

async function freePort(): Promise<number> {
  return new Promise((res, rej) => {
    const s = createServer();
    s.listen(0, '127.0.0.1', () => {
      const addr = s.address();
      if (!addr || typeof addr === 'string') {
        s.close();
        rej(new Error('Failed to allocate loopback port'));
        return;
      }
      const p = addr.port;
      s.close(() => res(p));
    });
  });
}

function readRssMib(pid: number): number {
  try {
    const status = readFileSync(`/proc/${pid}/status`, 'utf8');
    const m = /VmRSS:\s+(\d+)\s+kB/.exec(status);
    return m ? Number(m[1]) / 1024 : 0;
  } catch {
    return 0;
  }
}

function readCpuTicks(pid: number): number {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
    const closeParen = stat.lastIndexOf(')');
    if (closeParen === -1) return 0;
    const fields = stat.slice(closeParen + 2).split(' ');
    const utime = Number(fields[11] ?? 0);
    const stime = Number(fields[12] ?? 0);
    return utime + stime;
  } catch {
    return 0;
  }
}

const CLK_TCK = 100;

async function waitForHealth(url: string, timeoutMs = 25_000): Promise<number> {
  const t0 = performance.now();
  while (performance.now() - t0 < timeoutMs) {
    try {
      const r = await fetch(url);
      if (r.ok) return Math.round((performance.now() - t0) * 10) / 10;
    } catch {
      // retry
    }
    await sleep(20);
  }
  throw new Error(`Timed out waiting for ${url}`);
}

async function runWorkload(
  url: string,
  init: RequestInit,
  concurrency: number,
  pid: number
): Promise<LoadMetrics> {
  const latencies: number[] = [];
  let errors = 0;
  const rssSamples: number[] = [];
  const startTicks = readCpuTicks(pid);
  const start = performance.now();
  const deadline = start + LOAD_DURATION_MS;

  const sampler = setInterval(() => {
    const r = readRssMib(pid);
    if (r > 0) rssSamples.push(r);
  }, 100);

  const worker = async () => {
    while (performance.now() < deadline) {
      const t0 = performance.now();
      try {
        const res = await fetch(url, init);
        await res.arrayBuffer();
        if (!res.ok) errors += 1;
        latencies.push(performance.now() - t0);
      } catch {
        errors += 1;
      }
    }
  };

  await Promise.all(Array.from({ length: concurrency }, () => worker()));
  clearInterval(sampler);

  const elapsedMs = performance.now() - start;
  const endTicks = readCpuTicks(pid);
  const cpuSec = Math.max(0, endTicks - startTicks) / CLK_TCK;
  const appCpuPct = Math.round((cpuSec / (elapsedMs / 1000)) * 100 * 10) / 10;

  latencies.sort((a, b) => a - b);
  const pct = (p: number) =>
    latencies.length === 0
      ? 0
      : latencies[
          Math.min(latencies.length - 1, Math.floor(latencies.length * p))
        ];

  const total = latencies.length + errors;
  const meanRss =
    rssSamples.length > 0
      ? rssSamples.reduce((a, b) => a + b, 0) / rssSamples.length
      : readRssMib(pid);

  return {
    concurrency,
    durationMs: Math.round(elapsedMs),
    requests: latencies.length,
    errors,
    errorRatePct:
      total === 0 ? 0 : Math.round((errors / total) * 100 * 100) / 100,
    rps: Math.round((latencies.length / elapsedMs) * 1000 * 10) / 10,
    p50Ms: Math.round(pct(0.5) * 100) / 100,
    p95Ms: Math.round(pct(0.95) * 100) / 100,
    p99Ms: Math.round(pct(0.99) * 100) / 100,
    peakAppRssMib: Math.round(Math.max(0, ...rssSamples) * 10) / 10,
    meanAppRssMib: Math.round(meanRss * 10) / 10,
    appCpuPct,
  };
}

function runSyncTimed(
  cmd: string[],
  cwd: string,
  env: Record<string, string>
): number {
  const t0 = performance.now();
  const res = spawnSync(cmd[0], cmd.slice(1), {
    cwd,
    env,
    encoding: 'utf8',
  });
  if (res.status !== 0) {
    throw new Error(
      `Command "${cmd.join(' ')}" failed (${res.status}): ${res.stderr || res.stdout}`
    );
  }
  return Math.round((performance.now() - t0) * 10) / 10;
}

const runId = randomBytes(4).toString('hex');
const tmpRoot = `/tmp/wacrm-phase8-bench-${runId}`;
const nextDir = join(tmpRoot, 'next-baseline');
const storageDir = join(tmpRoot, 'storage');
mkdirSync(nextDir, { recursive: true });
mkdirSync(storageDir, { recursive: true });

const pgPassword = randomBytes(16).toString('hex');
const pgPort = await freePort();
const nextPort = await freePort();
const bunPort = await freePort();
const binPort = await freePort();
const dbName = `wacrm_e2e_p8_${runId}`;
const containerName = `wacrm-p8-pg-${runId}`;
const dbUrl = `postgres://postgres:${pgPassword}@127.0.0.1:${pgPort}/${dbName}`;
const authSecret = randomBytes(32).toString('hex');
const encKey = randomBytes(32).toString('hex');

const children: Array<ReturnType<typeof spawn>> = [];

function cleanup() {
  for (const c of children) {
    if (c.exitCode === null) {
      try {
        c.kill('SIGKILL');
      } catch {
        // ignore
      }
    }
  }
  spawnSync('docker', ['rm', '-fv', containerName], { stdio: 'ignore' });
  rmSync(tmpRoot, { recursive: true, force: true });
}

async function measureServer(options: {
  label: string;
  cmd: string[];
  cwd: string;
  port: number;
  env: Record<string, string>;
  buildMs: number;
  typecheckMs?: number;
  cookieRef: { value: string };
}): Promise<TargetResult> {
  const t0 = performance.now();
  const proc = spawn(options.cmd[0], options.cmd.slice(1), {
    cwd: options.cwd,
    env: {
      ...options.env,
      PORT: String(options.port),
      HOSTNAME: '127.0.0.1',
      WACRM_HOST: '127.0.0.1',
      NEXT_PUBLIC_SITE_URL: `http://127.0.0.1:${options.port}`,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  children.push(proc);

  const baseUrl = `http://127.0.0.1:${options.port}`;
  await waitForHealth(`${baseUrl}/api/health`);
  const startupMs = Math.round((performance.now() - t0) * 10) / 10;
  const idleRssMib = Math.round(readRssMib(proc.pid!) * 10) / 10;

  if (!options.cookieRef.value) {
    const signup = await fetch(`${baseUrl}/api/auth/signup`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        email: 'phase8bench@example.test',
        fullName: 'Phase 8 Bench',
        password: 'BenchPassword123!',
      }),
    });
    if (signup.status !== 201) {
      throw new Error(`Signup failed on ${options.label}: ${signup.status}`);
    }
    options.cookieRef.value =
      signup.headers.get('set-cookie')?.split(';')[0] ?? '';
  }

  const queryBody = JSON.stringify({
    table: 'profiles',
    action: 'select',
    columns: 'id,email,role',
    filters: [],
    orders: [],
    limit: 1,
  });

  const health: LoadMetrics[] = [];
  const authSession: LoadMetrics[] = [];
  const dbQueryRls: LoadMetrics[] = [];
  const loginHtml: LoadMetrics[] = [];

  for (const c of CONCURRENCY_LEVELS) {
    health.push(await runWorkload(`${baseUrl}/api/health`, {}, c, proc.pid!));
    authSession.push(
      await runWorkload(
        `${baseUrl}/api/auth/session`,
        { headers: { cookie: options.cookieRef.value } },
        c,
        proc.pid!
      )
    );
    dbQueryRls.push(
      await runWorkload(
        `${baseUrl}/api/db/query`,
        {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            cookie: options.cookieRef.value,
          },
          body: queryBody,
        },
        c,
        proc.pid!
      )
    );
    loginHtml.push(await runWorkload(`${baseUrl}/login`, {}, c, proc.pid!));
  }

  proc.kill('SIGTERM');
  await sleep(250);

  return {
    label: options.label,
    buildMs: options.buildMs,
    typecheckMs: options.typecheckMs,
    startupMs,
    idleRssMib,
    workloads: {
      health,
      authSession,
      dbQueryRls,
      loginHtml,
    },
  };
}

try {
  // 1. Start disposable PG17
  const pg = spawnSync(
    'docker',
    [
      'run',
      '-d',
      '--rm',
      '--name',
      containerName,
      '--tmpfs',
      '/var/lib/postgresql/data:rw,noexec,nosuid,size=512m',
      '-p',
      `127.0.0.1:${pgPort}:5432`,
      '-e',
      `POSTGRES_PASSWORD=${pgPassword}`,
      '-e',
      `POSTGRES_DB=${dbName}`,
      'pgvector/pgvector:pg17',
    ],
    { encoding: 'utf8' }
  );
  if (pg.status !== 0) throw new Error(pg.stderr);

  for (let i = 0; i < 60; i++) {
    const ready = spawnSync('docker', [
      'exec',
      containerName,
      'pg_isready',
      '-h',
      '127.0.0.1',
      '-U',
      'postgres',
      '-d',
      dbName,
    ]);
    if (ready.status === 0) break;
    await sleep(250);
  }

  const baseEnv: Record<string, string> = {
    PATH: process.env.PATH ?? '',
    HOME: process.env.HOME ?? '',
    NODE_ENV: 'production',
    DATABASE_URL: dbUrl,
    AUTH_SECRET: authSecret,
    ENCRYPTION_KEY: encKey,
    STORAGE_DIR: storageDir,
    AUTH_REQUIRE_EMAIL_CONFIRMATION: 'false',
    NEXT_TELEMETRY_DISABLED: '1',
  };

  // Apply SQL migrations
  runSyncTimed(
    ['bun', '--no-env-file', 'scripts/db-migrate.mts'],
    REPO_ROOT,
    baseEnv
  );

  // 2. Extract and build published Next.js 16 baseline (`f7e19f8`)
  console.log(
    `[bench] Extracting published Next.js baseline ${NEXT_BASELINE_REF}...`
  );
  const archive = spawnSync(
    'bash',
    [
      '-euo',
      'pipefail',
      '-c',
      `git archive ${NEXT_BASELINE_REF} | tar -x -C "${nextDir}"`,
    ],
    { cwd: REPO_ROOT, encoding: 'utf8' }
  );
  if (archive.status !== 0) throw new Error(archive.stderr);

  runSyncTimed(
    [
      'bun',
      '--no-env-file',
      'install',
      '--frozen-lockfile',
      '--ignore-scripts',
    ],
    nextDir,
    baseEnv
  );
  const nextBuildMs = runSyncTimed(
    ['bun', '--no-env-file', 'run', 'build'],
    nextDir,
    baseEnv
  );

  // 3. Measure native SPA build, cold typecheck, and compiled binary build
  const nativeBuildMs = runSyncTimed(
    ['bun', '--no-env-file', 'run', 'build'],
    REPO_ROOT,
    baseEnv
  );
  const nativeTypecheckMs = runSyncTimed(
    ['bun', '--no-env-file', 'check', '--force'],
    REPO_ROOT,
    baseEnv
  );
  const binaryBuildMs = runSyncTimed(
    ['bun', '--no-env-file', 'run', 'build:binary'],
    REPO_ROOT,
    baseEnv
  );

  const cookieRef = { value: '' };

  console.log('[bench] Measuring Next.js 16 standalone (f7e19f8)...');
  const nextBaseline = await measureServer({
    label: `Next.js 16 standalone (${NEXT_BASELINE_REF})`,
    cmd: ['bun', '--no-env-file', '.next/standalone/server.js'],
    cwd: nextDir,
    port: nextPort,
    env: baseEnv,
    buildMs: nextBuildMs,
    cookieRef,
  });

  console.log('[bench] Measuring Native Bun.serve...');
  const nativeBun = await measureServer({
    label: 'Native Bun.serve + React 19 SPA',
    cmd: ['bun', '--no-env-file', 'src/server/index.ts'],
    cwd: REPO_ROOT,
    port: bunPort,
    env: baseEnv,
    buildMs: nativeBuildMs,
    typecheckMs: nativeTypecheckMs,
    cookieRef,
  });

  console.log('[bench] Measuring Compiled Native Binary (build/wacrm)...');
  const compiledBinary = await measureServer({
    label: 'Compiled Native Executable (build/wacrm)',
    cmd: [join(REPO_ROOT, 'build', 'wacrm'), 'serve'],
    cwd: tmpRoot,
    port: binPort,
    env: { ...baseEnv, PATH: '/nonexistent' },
    buildMs: binaryBuildMs,
    typecheckMs: nativeTypecheckMs,
    cookieRef,
  });

  const payload = {
    capturedAt: new Date().toISOString(),
    environment: {
      bunVersion,
      postgresImage: 'pgvector/pgvector:pg17',
    },
    baselineRef: NEXT_BASELINE_REF,
    caveats: [
      'GET /api/health uses a 5-second cached database probe (DATABASE_PROBE_CACHE_MS=5000), so health throughput measures HTTP routing and header overhead rather than per-request SQL round-trips.',
      'GET /api/auth/session and POST /api/db/query execute real authenticated PostgreSQL 17 queries (with RLS on /api/db/query) on every request across all three targets.',
      'GET /login compares Next.js SSR HTML (with RSC payload) against a lightweight SPA HTML shell (which renders client-side after loading the cached JS/CSS bundle).',
      'Next.js `next build` includes TypeScript checking inside the build step, whereas native `bun run build` bundles assets only; cold `bun check --force` is reported separately alongside `buildMs`.',
      'Load generator, app process, and disposable tmpfs PostgreSQL 17 share CPU on the same loopback host; c=50 reflects shared-host contention.',
    ],
    targets: {
      nextBaseline,
      nativeBun,
      compiledBinary,
    },
  };

  writeFileSync(OUT_JSON, JSON.stringify(payload, null, 2) + '\n', 'utf8');
  console.log(`[bench] Wrote ${OUT_JSON}`);
} finally {
  cleanup();
}
