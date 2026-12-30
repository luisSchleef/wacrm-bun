#!/usr/bin/env bun
/**
 * Reproducible controlled benchmark suite for WACRM (public ancestry only):
 *   1. f39a639 — Upstream Node.js + Mock Supabase (PostgREST/GoTrue HTTP mock)
 *   2. c342fcf — Bun 1.5 + Mock Supabase (public equivalent of intermediate Bun port)
 *   3. 68614e0 — Bun 1.5 + Real PostgreSQL 17 (standalone, native Bun tooling)
 *
 * Security & isolation guarantees:
 * - Never reads .env.local or inherits host secrets (allowlisted base env only).
 * - Refuses to run if any required loopback port is already occupied.
 * - Uses disposable temp directories, tmpfs-backed disposable pgvector/pgvector:pg17
 *   container (zero anonymous Docker volumes), synthetic data, and cleans up only
 *   its own resources on exit.
 * - Samples process RSS (MiB) and Docker PG17 memory (MiB) / CPU (%) DURING active
 *   load windows rather than post-load.
 * - Forces uncached full-project typecheck (`bun check --force`) on 68614e0.
 */

import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createServer, type Server } from 'node:http';
import { createServer as createNetServer } from 'node:net';
import { join, resolve } from 'node:path';

const REPO_ROOT = resolve(import.meta.dir, '..');
const RUN_ID = `${Date.now().toString(36)}-${randomBytes(2).toString('hex')}`;
const TMP_ROOT = `/tmp/wacrm-bench-${RUN_ID}`;
const PG_CONTAINER = `wacrm-bench-pg17-${RUN_ID}`;
const PG_PORT = 15439;
const MOCK_PORT = 14999;
const APP_PORTS = {
  f39a639: 13101,
  c342fcf: 13102,
  '68614e0': 13103,
} as const;

const CONCURRENCY_LEVELS = [1, 10, 50, 100] as const;
const LOAD_DURATION_MS = 4000;

interface TargetSpec {
  id: 'f39a639' | 'c342fcf' | '68614e0';
  label: string;
  runtime: 'node' | 'bun';
  backend: 'supabase-mock' | 'postgres17';
  port: number;
}

const ONLY_TYPECHECK = process.argv.includes('--only-typecheck');

const TARGETS: TargetSpec[] = [
  {
    id: 'f39a639',
    label: 'Node + Mock Supabase (f39a639)',
    runtime: 'node',
    backend: 'supabase-mock',
    port: APP_PORTS.f39a639,
  },
  {
    id: 'c342fcf',
    label: 'Bun + Mock Supabase (c342fcf)',
    runtime: 'bun',
    backend: 'supabase-mock',
    port: APP_PORTS.c342fcf,
  },
  {
    id: '68614e0',
    label: 'Bun + Real PG17 (68614e0)',
    runtime: 'bun',
    backend: 'postgres17',
    port: APP_PORTS['68614e0'],
  },
];

interface LatencyStats {
  concurrentClients: number;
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
  peakPgMemMib?: number;
  meanPgCpuPct?: number;
}

interface RealtimeStats {
  subscribers: number;
  eventsPublished: number;
  expectedDeliveries: number;
  receivedDeliveries: number;
  deliveryRatePct: number;
  p50Ms: number;
  p95Ms: number;
  p99Ms: number;
  peakAppRssMib: number;
  meanAppRssMib: number;
  appCpuPct: number;
  peakPgMemMib: number;
  meanPgCpuPct: number;
}

const builtImages: string[] = [];
let pgStarted = false;
const activeChildren: Array<ReturnType<typeof spawn>> = [];

/** Allowlisted host env so benchmark runs never inherit real secrets or .env.local vars. */
function cleanHostEnv(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const allowlist = [
    'PATH',
    'HOME',
    'USER',
    'TMPDIR',
    'LANG',
    'LC_ALL',
    'DOCKER_HOST',
    'XDG_CACHE_HOME',
    'BUN_INSTALL',
  ];
  const env: Record<string, string> = {
    NEXT_TELEMETRY_DISABLED: '1',
    CI: 'true',
  };
  for (const key of allowlist) {
    const val = process.env[key];
    if (val !== undefined) env[key] = val;
  }
  return { ...env, ...extra } as NodeJS.ProcessEnv;
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

async function assertPortAvailable(port: number): Promise<void> {
  await new Promise<void>((resolveOk, rejectBusy) => {
    const srv = createNetServer();
    srv.unref();
    srv.once('error', () => {
      rejectBusy(
        new Error(
          `Refusing to run benchmark: loopback port 127.0.0.1:${port} is already occupied.`
        )
      );
    });
    srv.listen(port, '127.0.0.1', () => {
      srv.close(() => resolveOk());
    });
  });
}

function runCmd(
  cmd: string,
  args: string[],
  opts: { cwd?: string; env?: Record<string, string> } = {}
): {
  ok: boolean;
  durationMs: number;
  stdout: string;
  stderr: string;
  code: number;
} {
  const start = performance.now();
  const res = spawnSync(cmd, args, {
    cwd: opts.cwd ?? REPO_ROOT,
    env: cleanHostEnv(opts.env),
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
  });
  const durationMs = Math.round(performance.now() - start);
  return {
    ok: res.status === 0,
    durationMs,
    stdout: res.stdout ?? '',
    stderr: res.stderr ?? '',
    code: res.status ?? -1,
  };
}

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0
    ? Number(((sorted[mid - 1] + sorted[mid]) / 2).toFixed(2))
    : Number(sorted[mid].toFixed(2));
}

function mean(values: number[]): number {
  if (values.length === 0) return 0;
  return Number(
    (values.reduce((acc, v) => acc + v, 0) / values.length).toFixed(1)
  );
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(
    sorted.length - 1,
    Math.max(0, Math.ceil((p / 100) * sorted.length) - 1)
  );
  return Number(sorted[idx].toFixed(2));
}

function readProcessRssMib(pid: number): number {
  try {
    const status = readFileSync(`/proc/${pid}/status`, 'utf8');
    const match = status.match(/VmRSS:\s+(\d+)\s+kB/);
    if (!match) return 0;
    return Number((Number(match[1]) / 1024).toFixed(1));
  } catch {
    return 0;
  }
}

function readProcessCpuTicks(pid: number): number {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
    const rparen = stat.lastIndexOf(')');
    const fields = stat.slice(rparen + 2).split(' ');
    return Number(fields[11] ?? 0) + Number(fields[12] ?? 0);
  } catch {
    return 0;
  }
}

function parseDockerMemMib(memUsage: string): number {
  const first = memUsage.split('/')[0]?.trim() ?? '';
  const m = first.match(/^([\d.]+)\s*(B|KiB|MiB|GiB|kB|MB|GB)$/i);
  if (!m) return 0;
  const val = Number(m[1]);
  const unit = m[2].toLowerCase();
  if (unit === 'gib') return Number((val * 1024).toFixed(1));
  if (unit === 'gb') return Number(((val * 1000 ** 3) / 1024 ** 2).toFixed(1));
  if (unit === 'mib') return Number(val.toFixed(1));
  if (unit === 'mb') return Number(((val * 1000 ** 2) / 1024 ** 2).toFixed(1));
  if (unit === 'kib') return Number((val / 1024).toFixed(2));
  if (unit === 'kb') return Number(((val * 1000) / 1024 ** 2).toFixed(2));
  return Number((val / 1024 ** 2).toFixed(3));
}

function readDockerContainerStats(name: string): {
  memMib: number;
  cpuPct: number;
} {
  const res = runCmd('docker', [
    'stats',
    '--no-stream',
    '--format',
    '{{.MemUsage}}|{{.CPUPerc}}',
    name,
  ]);
  if (!res.ok) return { memMib: 0, cpuPct: 0 };
  const [memPart = '', cpuPart = '0%'] = res.stdout.trim().split('|');
  return {
    memMib: parseDockerMemMib(memPart),
    cpuPct: Number(cpuPart.replace('%', '').trim()) || 0,
  };
}

/** Background sampler that collects live app RSS and Docker PG17 stats DURING load. */
function startLoadSampler(pid: number, pgContainer?: string) {
  const appRssSamples: number[] = [];
  const pgMemSamples: number[] = [];
  const pgCpuSamples: number[] = [];
  let stopped = false;

  const sampleRss = () => {
    const v = readProcessRssMib(pid);
    if (v > 0) appRssSamples.push(v);
  };
  sampleRss();
  const rssTimer = setInterval(sampleRss, 200);

  let pgLoopPromise: Promise<void> = Promise.resolve();
  if (pgContainer) {
    pgLoopPromise = (async () => {
      while (!stopped) {
        const proc = spawn(
          'docker',
          [
            'stats',
            '--no-stream',
            '--format',
            '{{.MemUsage}}|{{.CPUPerc}}',
            pgContainer,
          ],
          { env: cleanHostEnv(), stdio: ['ignore', 'pipe', 'ignore'] }
        );
        let out = '';
        proc.stdout?.on('data', (chunk: Buffer) => {
          out += chunk.toString('utf8');
        });
        await new Promise<void>((res) => proc.once('close', () => res()));
        const [memPart = '', cpuPart = '0%'] = out.trim().split('|');
        const memMib = parseDockerMemMib(memPart);
        const cpuPct = Number(cpuPart.replace('%', '').trim()) || 0;
        if (memMib > 0) {
          pgMemSamples.push(memMib);
          pgCpuSamples.push(cpuPct);
        }
        if (!stopped) await sleep(200);
      }
    })();
  }

  return {
    async stop() {
      stopped = true;
      clearInterval(rssTimer);
      sampleRss();
      await pgLoopPromise;
      return {
        peakAppRssMib:
          appRssSamples.length > 0 ? Math.max(...appRssSamples) : 0,
        meanAppRssMib: mean(appRssSamples),
        peakPgMemMib: pgMemSamples.length > 0 ? Math.max(...pgMemSamples) : 0,
        meanPgCpuPct: mean(pgCpuSamples),
      };
    },
  };
}

function exportCommit(sha: string, destDir: string): void {
  mkdirSync(destDir, { recursive: true });
  const archive = spawnSync(
    'bash',
    ['-c', `git -C "${REPO_ROOT}" archive "${sha}" | tar -x -C "${destDir}"`],
    { env: cleanHostEnv() }
  );
  if (archive.status !== 0) {
    throw new Error(
      `Failed to export commit ${sha} from current repository ancestry: ${archive.stderr?.toString()}`
    );
  }
}

function startMockSupabaseServer(): Server {
  const server = createServer((req, res) => {
    const pathname = new URL(req.url ?? '/', `http://127.0.0.1:${MOCK_PORT}`)
      .pathname;
    if (pathname.startsWith('/rest/v1/')) {
      res.writeHead(200, {
        'Content-Type': 'application/json',
        'Content-Range': '0-0/1',
      });
      res.end(JSON.stringify([{ id: '00000000-0000-0000-0000-000000000001' }]));
      return;
    }
    if (pathname.startsWith('/auth/v1/')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ user: null }));
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true }));
  });
  server.listen(MOCK_PORT, '127.0.0.1');
  return server;
}

async function startDisposablePostgres(): Promise<string> {
  const dbUrl = `postgres://postgres:bench_secret@127.0.0.1:${PG_PORT}/wacrm_bench`;
  const start = runCmd('docker', [
    'run',
    '-d',
    '--rm',
    '--name',
    PG_CONTAINER,
    '--tmpfs',
    '/var/lib/postgresql/data:rw,noexec,nosuid',
    '-e',
    'POSTGRES_USER=postgres',
    '-e',
    'POSTGRES_PASSWORD=bench_secret',
    '-e',
    'POSTGRES_DB=wacrm_bench',
    '-p',
    `127.0.0.1:${PG_PORT}:5432`,
    'pgvector/pgvector:pg17',
  ]);
  if (!start.ok) {
    throw new Error(`Failed to start disposable PG17: ${start.stderr}`);
  }
  pgStarted = true;

  for (let i = 0; i < 40; i++) {
    const ready = runCmd('docker', [
      'exec',
      PG_CONTAINER,
      'pg_isready',
      '-U',
      'postgres',
      '-d',
      'wacrm_bench',
    ]);
    if (ready.ok) return dbUrl;
    await sleep(500);
  }
  throw new Error('Disposable PG17 did not become ready in time');
}

async function waitForHealth(
  port: number,
  timeoutMs = 30_000
): Promise<number> {
  const start = performance.now();
  while (performance.now() - start < timeoutMs) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/api/health`);
      if (res.ok) {
        return Math.round(performance.now() - start);
      }
    } catch {
      // not ready yet
    }
    await sleep(50);
  }
  throw new Error(
    `Server on port ${port} did not become healthy within ${timeoutMs}ms`
  );
}

async function runHttpLoad(opts: {
  url: string;
  concurrentClients: number;
  durationMs: number;
  pid: number;
  headers?: Record<string, string>;
  pgContainer?: string;
}): Promise<LatencyStats> {
  const latencies: number[] = [];
  let errors = 0;
  let requests = 0;

  await Promise.all(
    Array.from({ length: Math.min(opts.concurrentClients, 5) }, async () => {
      try {
        await fetch(opts.url, { headers: opts.headers });
      } catch {
        // ignore warmup
      }
    })
  );

  const sampler = startLoadSampler(opts.pid, opts.pgContainer);
  const cpuStart = readProcessCpuTicks(opts.pid);
  const t0 = performance.now();
  const endAt = t0 + opts.durationMs;

  const workers = Array.from({ length: opts.concurrentClients }, async () => {
    while (performance.now() < endAt) {
      const reqStart = performance.now();
      try {
        const res = await fetch(opts.url, { headers: opts.headers });
        await res.arrayBuffer();
        const dt = performance.now() - reqStart;
        requests += 1;
        if (res.ok) {
          latencies.push(dt);
        } else {
          errors += 1;
        }
      } catch {
        requests += 1;
        errors += 1;
      }
    }
  });

  await Promise.all(workers);
  const elapsedMs = performance.now() - t0;
  const cpuEnd = readProcessCpuTicks(opts.pid);
  const sampled = await sampler.stop();
  const appCpuPct = Number(
    ((cpuEnd - cpuStart) / (elapsedMs / 1000)).toFixed(1)
  );

  latencies.sort((a, b) => a - b);
  const stats: LatencyStats = {
    concurrentClients: opts.concurrentClients,
    durationMs: Math.round(elapsedMs),
    requests,
    errors,
    errorRatePct:
      requests > 0 ? Number(((errors / requests) * 100).toFixed(2)) : 0,
    rps: Number((requests / (elapsedMs / 1000)).toFixed(1)),
    p50Ms: percentile(latencies, 50),
    p95Ms: percentile(latencies, 95),
    p99Ms: percentile(latencies, 99),
    peakAppRssMib: sampled.peakAppRssMib,
    meanAppRssMib: sampled.meanAppRssMib,
    appCpuPct,
  };

  if (opts.pgContainer) {
    stats.peakPgMemMib = sampled.peakPgMemMib;
    stats.meanPgCpuPct = sampled.meanPgCpuPct;
  }
  return stats;
}

async function seedSyntheticData(
  baseUrl: string,
  dbUrl: string
): Promise<{
  cookie: string;
  accountId: string;
  userId: string;
  conversationId: string;
}> {
  const email = 'bench-admin@synthetic.example.test';
  const password = 'BenchPassword123!';
  const signupRes = await fetch(`${baseUrl}/api/auth/signup`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password, fullName: 'Bench Admin' }),
  });
  if (!signupRes.ok) {
    throw new Error(
      `Synthetic signup failed: ${signupRes.status} ${await signupRes.text()}`
    );
  }
  const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password }),
  });
  if (!loginRes.ok) {
    throw new Error(
      `Synthetic login failed: ${loginRes.status} ${await loginRes.text()}`
    );
  }
  const setCookies = loginRes.headers.getSetCookie();
  const cookie = setCookies.map((c) => c.split(';')[0]).join('; ');

  const sessionRes = await fetch(`${baseUrl}/api/auth/session`, {
    headers: { Cookie: cookie },
  });
  const sessionData = (await sessionRes.json()) as {
    user?: { id: string };
  };
  const userId = sessionData.user?.id;
  if (!userId) throw new Error('Could not resolve synthetic userId');

  const accountRes = await fetch(`${baseUrl}/api/account`, {
    headers: { Cookie: cookie },
  });
  if (!accountRes.ok) {
    throw new Error(
      `GET /api/account failed: ${accountRes.status} ${await accountRes.text()}`
    );
  }
  const accountJson = (await accountRes.json()) as { account?: { id: string } };
  const accountId = accountJson.account?.id;
  if (!accountId) {
    throw new Error('Could not resolve synthetic accountId from /api/account');
  }

  const sql = new Bun.SQL(dbUrl);
  try {
    await sql.unsafe(
      `INSERT INTO public.contacts (account_id, user_id, name, phone, email)
       SELECT
         $1::uuid,
         $2::uuid,
         'Synthetic Contact ' || g,
         '+1555000' || lpad(g::text, 4, '0'),
         'contact' || g || '@synthetic.example.test'
       FROM generate_series(1, 200) AS g
       ON CONFLICT DO NOTHING`,
      [accountId, userId]
    );

    const contactRows = await sql.unsafe<{ id: string }>(
      'SELECT id FROM public.contacts WHERE account_id = $1::uuid ORDER BY created_at ASC LIMIT 1',
      [accountId]
    );
    const contactId = contactRows[0]?.id;
    if (!contactId) throw new Error('Could not resolve synthetic contactId');

    const convRows = await sql.unsafe<{ id: string }>(
      `INSERT INTO public.conversations (account_id, user_id, contact_id, status)
       VALUES ($1::uuid, $2::uuid, $3::uuid, 'open')
       RETURNING id`,
      [accountId, userId, contactId]
    );
    const conversationId = convRows[0]?.id;
    if (!conversationId) {
      throw new Error('Could not resolve synthetic conversationId');
    }

    await sql.unsafe(
      `INSERT INTO public.messages (conversation_id, sender_type, content_type, content_text, status)
       SELECT
         $1::uuid,
         CASE WHEN g % 2 = 0 THEN 'customer' ELSE 'agent' END,
         'text',
         'Synthetic benchmark message #' || g,
         'delivered'
       FROM generate_series(1, 100) AS g`,
      [conversationId]
    );

    return { cookie, accountId, userId, conversationId };
  } finally {
    await sql.close();
  }
}

async function runRealtimeBenchmark(opts: {
  baseUrl: string;
  cookie: string;
  dbUrl: string;
  accountId: string;
  conversationId: string;
  subscribers: number;
  pid: number;
}): Promise<RealtimeStats> {
  const eventsToPublish = 5;
  const controllers: AbortController[] = [];
  const connectedPromises: Array<Promise<void>> = [];
  const publishTimes = new Map<string, number>();
  const latencies: number[] = [];

  for (let i = 0; i < opts.subscribers; i++) {
    const ac = new AbortController();
    controllers.push(ac);
    const connected = new Promise<void>((resolveConn, rejectConn) => {
      (async () => {
        try {
          const res = await fetch(`${opts.baseUrl}/api/realtime`, {
            headers: { Cookie: opts.cookie, Accept: 'text/event-stream' },
            signal: ac.signal,
          });
          if (!res.ok || !res.body) {
            rejectConn(new Error(`SSE HTTP ${res.status}`));
            return;
          }
          const reader = res.body.getReader();
          const decoder = new TextDecoder();
          let buf = '';
          let isConnected = false;
          while (true) {
            const { value, done } = await reader.read();
            if (done) break;
            buf += decoder.decode(value, { stream: true });
            const chunks = buf.split('\n\n');
            buf = chunks.pop() ?? '';
            for (const chunk of chunks) {
              if (!isConnected && chunk.includes(': connected')) {
                isConnected = true;
                resolveConn();
              }
              if (chunk.startsWith('data:')) {
                const now = performance.now();
                const jsonStr = chunk.slice(5).trim();
                try {
                  const parsed = JSON.parse(jsonStr) as {
                    table?: string;
                    new?: { content_text?: string };
                  };
                  const content = parsed.new?.content_text;
                  if (content && publishTimes.has(content)) {
                    latencies.push(now - (publishTimes.get(content) ?? now));
                  }
                } catch {
                  // ignore non-json comments
                }
              }
            }
          }
        } catch {
          if (!ac.signal.aborted) {
            rejectConn(new Error('SSE stream failed'));
          }
        }
      })();
    });
    connectedPromises.push(connected);
  }

  await Promise.all(connectedPromises);
  await sleep(150);

  const sampler = startLoadSampler(opts.pid, PG_CONTAINER);
  const cpuStart = readProcessCpuTicks(opts.pid);
  const t0 = performance.now();
  const sql = new Bun.SQL(opts.dbUrl);
  try {
    for (let e = 0; e < eventsToPublish; e++) {
      const marker = `sse-bench-${opts.subscribers}-${e}-${randomBytes(3).toString('hex')}`;
      publishTimes.set(marker, performance.now());
      await sql.unsafe(
        `INSERT INTO public.messages (conversation_id, sender_type, content_type, content_text, status)
         VALUES ($1::uuid, 'customer', 'text', $2, 'delivered')`,
        [opts.conversationId, marker]
      );
      await sleep(250);
    }
  } finally {
    await sql.close();
  }

  const expected = opts.subscribers * eventsToPublish;
  const waitEnd = performance.now() + 1500;
  while (latencies.length < expected && performance.now() < waitEnd) {
    await sleep(50);
  }

  const elapsedMs = performance.now() - t0;
  const cpuEnd = readProcessCpuTicks(opts.pid);
  const sampled = await sampler.stop();
  const appCpuPct = Number(
    ((cpuEnd - cpuStart) / (elapsedMs / 1000)).toFixed(1)
  );

  for (const ac of controllers) ac.abort();
  await sleep(100);

  latencies.sort((a, b) => a - b);
  return {
    subscribers: opts.subscribers,
    eventsPublished: eventsToPublish,
    expectedDeliveries: expected,
    receivedDeliveries: latencies.length,
    deliveryRatePct:
      expected > 0
        ? Number(((latencies.length / expected) * 100).toFixed(2))
        : 0,
    p50Ms: percentile(latencies, 50),
    p95Ms: percentile(latencies, 95),
    p99Ms: percentile(latencies, 99),
    peakAppRssMib: sampled.peakAppRssMib,
    meanAppRssMib: sampled.meanAppRssMib,
    appCpuPct,
    peakPgMemMib: sampled.peakPgMemMib,
    meanPgCpuPct: sampled.meanPgCpuPct,
  };
}

function cleanup(): void {
  for (const child of activeChildren) {
    try {
      child.kill('SIGTERM');
    } catch {
      // ignore
    }
  }
  if (pgStarted) {
    spawnSync('docker', ['rm', '-f', PG_CONTAINER], {
      env: cleanHostEnv(),
      stdio: 'ignore',
    });
  }
  for (const img of builtImages) {
    spawnSync('docker', ['rmi', '-f', img], {
      env: cleanHostEnv(),
      stdio: 'ignore',
    });
  }
  if (existsSync(TMP_ROOT)) {
    rmSync(TMP_ROOT, { recursive: true, force: true });
  }
}

process.on('SIGINT', () => {
  cleanup();
  process.exit(130);
});
process.on('SIGTERM', () => {
  cleanup();
  process.exit(143);
});

async function main() {
  console.log(`[bench] Run ID: ${RUN_ID}`);

  if (!ONLY_TYPECHECK) {
    // Refuse to run if any benchmark port is already occupied before sending traffic.
    for (const port of [
      PG_PORT,
      MOCK_PORT,
      APP_PORTS.f39a639,
      APP_PORTS.c342fcf,
      APP_PORTS['68614e0'],
    ]) {
      await assertPortAvailable(port);
    }
  }

  mkdirSync(TMP_ROOT, { recursive: true });
  const mockServer = ONLY_TYPECHECK ? null : startMockSupabaseServer();

  const results: Record<string, unknown> = {
    generatedAt: new Date().toISOString(),
    environment: {
      bunVersion: process.versions.bun ?? 'unknown',
      nodeVersion: runCmd('node', ['--version']).stdout.trim(),
      npmVersion: runCmd('npm', ['--version']).stdout.trim(),
      dockerVersion: runCmd('docker', ['--version']).stdout.trim(),
    },
    targets: {} as Record<string, unknown>,
    realtimeSseBunPg17: [] as RealtimeStats[],
    authenticatedSessionBunPg17: [] as LatencyStats[],
  };

  try {
    const dbUrl = ONLY_TYPECHECK
      ? `postgres://postgres:bench_secret@127.0.0.1:${PG_PORT}/wacrm_bench`
      : await startDisposablePostgres();
    if (!ONLY_TYPECHECK) {
      const pgIdle = readDockerContainerStats(PG_CONTAINER);
      results.pg17Idle = pgIdle;
      console.log(`[bench] Disposable PG17 ready (idle ${pgIdle.memMib} MiB)`);
    }

    for (const target of TARGETS) {
      console.log(`\n[bench] === Benchmarking ${target.label} ===`);
      const workDir = join(TMP_ROOT, target.id);
      exportCommit(target.id, workDir);

      // 1. Clean dependency install (warm package cache, clean node_modules)
      const pkgMgr = target.runtime === 'node' ? 'npm' : 'bun';
      const installArgs =
        target.runtime === 'node'
          ? ['ci', '--no-audit', '--no-fund']
          : ['install', '--frozen-lockfile'];
      const warmInstall = runCmd(pkgMgr, installArgs, { cwd: workDir });
      if (!warmInstall.ok) {
        throw new Error(
          `Install failed for ${target.id}: ${warmInstall.stderr.slice(-500)}`
        );
      }
      rmSync(join(workDir, 'node_modules'), { recursive: true, force: true });
      const installRun = runCmd(pkgMgr, installArgs, { cwd: workDir });
      console.log(`[bench]   install: ${installRun.durationMs} ms`);

      const baseEnv: Record<string, string> =
        target.backend === 'supabase-mock'
          ? {
              NEXT_PUBLIC_SUPABASE_URL: `http://127.0.0.1:${MOCK_PORT}`,
              NEXT_PUBLIC_SUPABASE_ANON_KEY: 'bench-anon-key-synthetic',
              SUPABASE_SERVICE_ROLE_KEY: 'bench-service-role-key-synthetic',
              ENCRYPTION_KEY: '0'.repeat(64),
              META_APP_SECRET: 'bench-meta-secret',
            }
          : {
              DATABASE_URL: dbUrl,
              AUTH_SECRET: 'a'.repeat(64),
              ENCRYPTION_KEY: '0'.repeat(64),
              META_APP_SECRET: 'bench-meta-secret',
              STORAGE_DIR: join(workDir, 'data/storage'),
            };

      // 2. Production build (also generates next-env.d.ts / .next/types just like full run)
      const buildRun = runCmd(pkgMgr, ['run', 'build'], {
        cwd: workDir,
        env: baseEnv,
      });
      if (!buildRun.ok) {
        throw new Error(
          `Build failed for ${target.id}: ${buildRun.stderr.slice(-800)}`
        );
      }
      if (!ONLY_TYPECHECK) {
        console.log(`[bench]   build: ${buildRun.durationMs} ms`);
      }

      // 3. Tooling checks (median of 3 runs; truly uncached full-project check for typecheck)
      const measureTool = (
        cmd: string,
        cmdArgs: string[],
        runs = 3,
        beforeEach?: () => void
      ): {
        medianMs: number;
        runsMs: number[];
        passed: boolean;
        filesChecked?: number;
      } => {
        const times: number[] = [];
        let passed = true;
        let filesChecked: number | undefined;
        for (let i = 0; i < runs; i++) {
          beforeEach?.();
          const r = runCmd(cmd, cmdArgs, { cwd: workDir, env: baseEnv });
          if (!r.ok) passed = false;
          times.push(r.durationMs);
          const m = `${r.stdout}\n${r.stderr}`.match(
            /No type errors in (\d+) files/
          );
          if (m) filesChecked = Number(m[1]);
        }
        return {
          medianMs: median(times),
          runsMs: times,
          passed,
          ...(filesChecked !== undefined ? { filesChecked } : {}),
        };
      };

      const clearTsBuildInfo = () => {
        const tsbi = join(workDir, 'tsconfig.tsbuildinfo');
        if (existsSync(tsbi)) rmSync(tsbi, { force: true });
      };

      // Force full uncached typecheck on EVERY trial for all targets:
      // - f39a639: node ./node_modules/typescript/bin/tsc --noEmit --incremental false
      // - c342fcf: bun --bun ./node_modules/typescript/bin/tsc --noEmit --incremental false
      // - 68614e0: bun --no-env-file check --force
      const typecheckColdMetric =
        target.id === '68614e0'
          ? measureTool(
              'bun',
              ['--no-env-file', 'check', '--force'],
              3,
              clearTsBuildInfo
            )
          : target.runtime === 'node'
            ? measureTool(
                'node',
                [
                  './node_modules/typescript/bin/tsc',
                  '--noEmit',
                  '--incremental',
                  'false',
                ],
                3,
                clearTsBuildInfo
              )
            : measureTool(
                'bun',
                [
                  '--bun',
                  './node_modules/typescript/bin/tsc',
                  '--noEmit',
                  '--incremental',
                  'false',
                ],
                3,
                clearTsBuildInfo
              );

      // Warm incremental typecheck on 68614e0 (1 warmup pass, then 3 measured passes)
      let typecheckIncrementalMetric:
        | {
            medianMs: number;
            runsMs: number[];
            passed: boolean;
            filesChecked?: number;
          }
        | undefined;
      if (target.id === '68614e0') {
        runCmd('bun', ['--no-env-file', 'check'], {
          cwd: workDir,
          env: baseEnv,
        });
        typecheckIncrementalMetric = measureTool('bun', [
          '--no-env-file',
          'check',
        ]);
      }

      if (ONLY_TYPECHECK) {
        console.log(
          `[bench]   typecheck_cold=${typecheckColdMetric.medianMs}ms runs=${JSON.stringify(typecheckColdMetric.runsMs)} passed=${typecheckColdMetric.passed}${typecheckColdMetric.filesChecked ? ` (${typecheckColdMetric.filesChecked} files)` : ''}${typecheckIncrementalMetric ? ` | incremental=${typecheckIncrementalMetric.medianMs}ms runs=${JSON.stringify(typecheckIncrementalMetric.runsMs)}` : ''}`
        );
        (results.targets as Record<string, unknown>)[target.id] = {
          typecheckCold: typecheckColdMetric,
          ...(typecheckIncrementalMetric
            ? { typecheckIncremental: typecheckIncrementalMetric }
            : {}),
        };
        continue;
      }

      const testMetric = measureTool(pkgMgr, ['run', 'test']);
      const lintMetric = measureTool(pkgMgr, ['run', 'lint']);
      const fmtMetric = measureTool(pkgMgr, ['run', 'format:check']);

      console.log(
        `[bench]   test=${testMetric.medianMs}ms(${testMetric.passed}) lint=${lintMetric.medianMs}ms(${lintMetric.passed}) fmt=${fmtMetric.medianMs}ms(${fmtMetric.passed}) typecheck_cold=${typecheckColdMetric.medianMs}ms(${typecheckColdMetric.passed}${typecheckColdMetric.filesChecked ? `, ${typecheckColdMetric.filesChecked} files` : ''})`
      );

      // 4. Docker image size & build time (linux/amd64 local build)
      const imgTag = `wacrm-bench:${target.id}-${RUN_ID}`;
      const dockerArgs = ['build', '-t', imgTag];
      if (target.backend === 'supabase-mock') {
        dockerArgs.push(
          '--build-arg',
          `NEXT_PUBLIC_SUPABASE_URL=http://127.0.0.1:${MOCK_PORT}`,
          '--build-arg',
          'NEXT_PUBLIC_SUPABASE_ANON_KEY=bench-anon-key-synthetic'
        );
      } else {
        dockerArgs.push(
          '--build-arg',
          'NEXT_PUBLIC_SITE_URL=http://127.0.0.1:3000'
        );
      }
      dockerArgs.push('.');
      // 68614e0 lacked scripts/e2e-run.mts in .dockerignore (fixed in 6914667);
      // apply the same .dockerignore line in the temp export so 68614e0 builds cleanly.
      if (target.id === '68614e0') {
        const diPath = join(workDir, '.dockerignore');
        const di = readFileSync(diPath, 'utf8');
        if (!di.includes('scripts/e2e-run.mts')) {
          writeFileSync(
            diPath,
            `${di.trimEnd()}\nscripts/e2e-run.mts\n`,
            'utf8'
          );
        }
      }
      const imgBuild = runCmd('docker', dockerArgs, { cwd: workDir });
      let imageSizeBytes = 0;
      if (imgBuild.ok) {
        builtImages.push(imgTag);
        const inspect = runCmd('docker', [
          'image',
          'inspect',
          '--format={{.Size}}',
          imgTag,
        ]);
        imageSizeBytes = Number(inspect.stdout.trim()) || 0;
      }
      const imageSizeMib = Number((imageSizeBytes / 1024 ** 2).toFixed(1));
      console.log(
        `[bench]   docker image (linux/amd64): ${imageSizeMib} MiB (build ${imgBuild.durationMs} ms)`
      );

      // 5. Production runtime startup + idle RSS + HTTP load (during-load sampling)
      if (target.backend === 'postgres17') {
        const mig = runCmd('bun', ['--no-env-file', 'scripts/db-migrate.mts'], {
          cwd: workDir,
          env: baseEnv,
        });
        if (!mig.ok) throw new Error(`db:migrate failed: ${mig.stderr}`);
      }

      const standaloneDir = join(workDir, '.next/standalone');
      runCmd('cp', [
        '-r',
        join(workDir, '.next/static'),
        join(standaloneDir, '.next/static'),
      ]);
      if (existsSync(join(workDir, 'public'))) {
        runCmd('cp', [
          '-r',
          join(workDir, 'public'),
          join(standaloneDir, 'public'),
        ]);
      }

      const serverCmd = target.runtime === 'node' ? 'node' : 'bun';
      const serverArgs =
        target.runtime === 'bun'
          ? ['--no-env-file', 'server.js']
          : ['server.js'];
      const serverChild = spawn(serverCmd, serverArgs, {
        cwd: standaloneDir,
        env: cleanHostEnv({
          ...baseEnv,
          NODE_ENV: 'production',
          PORT: String(target.port),
          HOSTNAME: '127.0.0.1',
        }),
        stdio: 'ignore',
      });
      activeChildren.push(serverChild);

      const startupMs = await waitForHealth(target.port);
      await sleep(500);
      const idleRssMib = readProcessRssMib(serverChild.pid!);
      const idlePg =
        target.backend === 'postgres17'
          ? readDockerContainerStats(PG_CONTAINER)
          : undefined;
      console.log(
        `[bench]   startup=${startupMs}ms idleRss=${idleRssMib}MiB${idlePg ? ` pgIdle=${idlePg.memMib}MiB` : ''}`
      );

      const healthLoad: LatencyStats[] = [];
      const loginLoad: LatencyStats[] = [];
      for (const c of CONCURRENCY_LEVELS) {
        const h = await runHttpLoad({
          url: `http://127.0.0.1:${target.port}/api/health`,
          concurrentClients: c,
          durationMs: LOAD_DURATION_MS,
          pid: serverChild.pid!,
          pgContainer:
            target.backend === 'postgres17' ? PG_CONTAINER : undefined,
        });
        healthLoad.push(h);

        const l = await runHttpLoad({
          url: `http://127.0.0.1:${target.port}/login`,
          concurrentClients: c,
          durationMs: LOAD_DURATION_MS,
          pid: serverChild.pid!,
          pgContainer:
            target.backend === 'postgres17' ? PG_CONTAINER : undefined,
        });
        loginLoad.push(l);
        console.log(
          `[bench]   clients=${c}: /api/health ${h.rps} rps (p95 ${h.p95Ms}ms, err ${h.errorRatePct}%) | /login ${l.rps} rps (p95 ${l.p95Ms}ms, err ${l.errorRatePct}%) | peakRSS ${l.peakAppRssMib}MiB`
        );
      }

      // 6. Authenticated session + SSE Realtime scaling on 68614e0 (Bun + Real PG17)
      if (target.id === '68614e0') {
        console.log(
          '[bench]   Seeding synthetic data for authenticated API & SSE Realtime...'
        );
        const seeded = await seedSyntheticData(
          `http://127.0.0.1:${target.port}`,
          dbUrl
        );

        for (const c of CONCURRENCY_LEVELS) {
          const authStats = await runHttpLoad({
            url: `http://127.0.0.1:${target.port}/api/auth/session`,
            concurrentClients: c,
            durationMs: LOAD_DURATION_MS,
            pid: serverChild.pid!,
            headers: { Cookie: seeded.cookie },
            pgContainer: PG_CONTAINER,
          });
          (results.authenticatedSessionBunPg17 as LatencyStats[]).push(
            authStats
          );
          console.log(
            `[bench]   auth /api/auth/session clients=${c}: ${authStats.rps} rps (p95 ${authStats.p95Ms}ms, err ${authStats.errorRatePct}%, peakRSS ${authStats.peakAppRssMib}MiB, pgCPU ${authStats.meanPgCpuPct}%)`
          );
        }

        for (const subscribers of CONCURRENCY_LEVELS) {
          const sse = await runRealtimeBenchmark({
            baseUrl: `http://127.0.0.1:${target.port}`,
            cookie: seeded.cookie,
            dbUrl,
            accountId: seeded.accountId,
            conversationId: seeded.conversationId,
            subscribers,
            pid: serverChild.pid!,
          });
          (results.realtimeSseBunPg17 as RealtimeStats[]).push(sse);
          console.log(
            `[bench]   SSE realtime subscribers=${subscribers}: delivered ${sse.receivedDeliveries}/${sse.expectedDeliveries} (${sse.deliveryRatePct}%), p50=${sse.p50Ms}ms p95=${sse.p95Ms}ms p99=${sse.p99Ms}ms, peakRSS=${sse.peakAppRssMib}MiB`
          );
        }
      }

      serverChild.kill('SIGTERM');
      await sleep(300);

      (results.targets as Record<string, unknown>)[target.id] = {
        label: target.label,
        runtime: target.runtime,
        backend: target.backend,
        tooling: {
          installMs: installRun.durationMs,
          buildMs: buildRun.durationMs,
          test: testMetric,
          lint: lintMetric,
          formatCheck: fmtMetric,
          typecheckCold: typecheckColdMetric,
          ...(typecheckIncrementalMetric
            ? { typecheckIncremental: typecheckIncrementalMetric }
            : {}),
        },
        docker: {
          platform: 'linux/amd64',
          imageSizeBytes,
          imageSizeMib,
          buildMs: imgBuild.durationMs,
        },
        runtimeMetrics: {
          startupMs,
          idleAppRssMib: idleRssMib,
          idlePgMemMib: idlePg?.memMib ?? null,
          idleWholeStackMib: idlePg
            ? Number((idleRssMib + idlePg.memMib).toFixed(1))
            : null,
          healthLoad,
          loginLoad,
        },
      };
    }

    const outPath = join(REPO_ROOT, 'benchmarks/results.json');
    mkdirSync(join(REPO_ROOT, 'benchmarks'), { recursive: true });
    if (ONLY_TYPECHECK && existsSync(outPath)) {
      const existing = JSON.parse(readFileSync(outPath, 'utf8')) as {
        targets: Record<string, { tooling: Record<string, unknown> }>;
      };
      const updated = results.targets as Record<
        string,
        { typecheckCold: unknown; typecheckIncremental?: unknown }
      >;
      for (const [id, tc] of Object.entries(updated)) {
        if (existing.targets[id]?.tooling) {
          existing.targets[id].tooling.typecheckCold = tc.typecheckCold;
          if (tc.typecheckIncremental) {
            existing.targets[id].tooling.typecheckIncremental =
              tc.typecheckIncremental;
          }
        }
      }
      writeFileSync(outPath, `${JSON.stringify(existing, null, 2)}\n`, 'utf8');
      console.log(`\n[bench] Updated typecheck metrics in ${outPath}`);
    } else {
      writeFileSync(outPath, `${JSON.stringify(results, null, 2)}\n`, 'utf8');
      console.log(`\n[bench] Saved sanitized results to ${outPath}`);
    }
  } finally {
    mockServer?.close();
    cleanup();
    console.log('[bench] Cleaned up disposable benchmark resources.');
  }
}

await main();
