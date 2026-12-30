import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import {
  startFakeExternalServer,
  type FakeExternalServer,
} from '../e2e/support/fake-external-server';
import { assertSafeDistDir, assertSafeE2ETarget } from '../e2e/support/safety';

const PG_IMAGE = 'pgvector/pgvector:pg17';
const CWD = process.cwd();

async function getFreeLoopbackPort(): Promise<number> {
  return new Promise((resolvePort, reject) => {
    const srv = createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      if (!addr || typeof addr === 'string') {
        srv.close();
        reject(new Error('Failed to allocate loopback port'));
        return;
      }
      const { port } = addr;
      srv.close((err) => {
        if (err) reject(err);
        else resolvePort(port);
      });
    });
  });
}

async function allocateDistinctPorts(count: number): Promise<number[]> {
  const ports = new Set<number>();
  while (ports.size < count) {
    const p = await getFreeLoopbackPort();
    if (p !== 3000) ports.add(p);
  }
  return Array.from(ports);
}

function waitForExit(child: ChildProcess): Promise<number> {
  return new Promise((resolveExit, rejectExit) => {
    child.once('error', rejectExit);
    child.once('exit', (code, signal) => {
      resolveExit(code ?? (signal ? 1 : 0));
    });
  });
}

async function runSync(
  cmd: string[],
  env: NodeJS.ProcessEnv,
  label: string
): Promise<void> {
  const [bin, ...args] = cmd;
  const child = spawn(bin, args, {
    cwd: CWD,
    env,
    stdio: 'inherit',
  });
  const code = await waitForExit(child);
  if (code !== 0) {
    throw new Error(`${label} failed with exit code ${code}`);
  }
}

async function runCapture(
  cmd: string[]
): Promise<{ code: number; stderr: string }> {
  const [bin, ...args] = cmd;
  const child = spawn(bin, args, {
    cwd: CWD,
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  let stderr = '';
  child.stderr?.on('data', (chunk: Buffer) => {
    stderr += chunk.toString('utf8');
  });
  const code = await waitForExit(child);
  return { code, stderr };
}

async function waitForHttpOk(url: string, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  let lastError = 'unreachable';
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(2_000) });
      if (res.ok) return;
      lastError = `HTTP ${res.status}`;
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err);
    }
    await delay(250);
  }
  throw new Error(`Timed out waiting for ${url} (${lastError})`);
}

async function waitForPostgres(
  databaseUrl: string,
  timeoutMs: number
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  let lastErr = 'not ready';
  while (Date.now() < deadline) {
    const sql = new Bun.SQL(databaseUrl);
    try {
      await sql.unsafe('SELECT 1');
      await sql.close();
      return;
    } catch (err) {
      lastErr = err instanceof Error ? err.message : String(err);
      await sql.close().catch(() => {});
    }
    await delay(300);
  }
  throw new Error(`Timed out waiting for disposable PostgreSQL (${lastErr})`);
}

function buildCleanBaseEnv(): NodeJS.ProcessEnv {
  const keepKeys = [
    'PATH',
    'HOME',
    'USER',
    'LANG',
    'LC_ALL',
    'TZ',
    'TMPDIR',
    'PLAYWRIGHT_BROWSERS_PATH',
    'CI',
    'GITHUB_ACTIONS',
  ];
  const clean: Record<string, string> = {
    NODE_ENV: 'production',
  };
  for (const key of keepKeys) {
    const val = process.env[key];
    if (val !== undefined) clean[key] = val;
  }
  // Explicitly blank every app env var so Next.js @next/env never backfills
  // anything from a local .env.local file.
  const blankOverrides = [
    'DATABASE_URL',
    'AUTH_SECRET',
    'ENCRYPTION_KEY',
    'ENCRYPTION_KEYS',
    'META_APP_SECRET',
    'META_APP_ID',
    'META_API_VERSION',
    'META_API_BASE_URL',
    'STORAGE_DIR',
    'NEXT_PUBLIC_SITE_URL',
    'NEXT_PUBLIC_APP_LOCALE',
    'AUTH_EMAIL_WEBHOOK_URL',
    'AUTH_REQUIRE_EMAIL_CONFIRMATION',
    'AUTH_LOG_LINKS',
    'ALLOWED_INVITE_HOSTS',
    'AUTOMATION_CRON_SECRET',
    'WHATSAPP_TEMPLATES_DRY_RUN',
    'AI_PROVIDER_ALLOWED_PRIVATE_HOSTS',
    'TRUSTED_CLIENT_IP_HEADER',
  ];
  for (const key of blankOverrides) {
    clean[key] = '';
  }
  return clean as NodeJS.ProcessEnv;
}

async function stopProcess(child: ChildProcess | null): Promise<void> {
  if (!child || child.exitCode !== null || child.killed) return;
  try {
    child.kill('SIGTERM');
    const exited = await Promise.race([
      waitForExit(child)
        .then(() => true)
        .catch(() => true),
      delay(5_000).then(() => false),
    ]);
    if (!exited && child.exitCode === null) {
      child.kill('SIGKILL');
      await waitForExit(child).catch(() => {});
    }
  } catch {
    // process already terminated
  }
}

async function main(): Promise<number> {
  const runId = `${Date.now().toString(36)}-${randomBytes(4).toString('hex')}`;
  const distDir = `.next-e2e-${runId}`;
  const esDistDir = `.next-e2e-es-${runId}`;
  const storageDir = mkdtempSync(join(tmpdir(), `wacrm-e2e-${runId}-`));
  const containerName = `wacrm-e2e-pg-${runId}`;
  const externalDbUrl = process.env.E2E_DATABASE_URL?.trim() || null;
  const tsconfigPath = resolve(CWD, 'tsconfig.json');
  const originalTsconfig = readFileSync(tsconfigPath, 'utf8');

  const [appPort, esPort, fakePort, pgPort] = await allocateDistinctPorts(4);

  const authSecret = randomBytes(32).toString('hex');
  const encryptionKey = randomBytes(32).toString('hex');
  const metaAppSecret = `e2e-meta-secret-${randomBytes(16).toString('hex')}`;
  const automationCronSecret = randomBytes(24).toString('hex');
  const pgPassword = randomBytes(16).toString('hex');
  const dbName = `wacrm_e2e_${runId.replace(/[^a-z0-9]/gi, '_')}`;

  const databaseUrl =
    externalDbUrl ??
    `postgres://postgres:${pgPassword}@127.0.0.1:${pgPort}/${dbName}`;

  const fakeBaseUrl = `http://127.0.0.1:${fakePort}`;
  const appBaseUrl = `http://127.0.0.1:${appPort}`;
  const esBaseUrl = `http://127.0.0.1:${esPort}`;
  const authEmailWebhookUrl = `${fakeBaseUrl}/auth-email`;

  // Fail closed before starting any container, server, or build.
  assertSafeE2ETarget(
    {
      databaseUrl,
      storageDir,
      distDir,
      appPort,
      esPort,
      fakeServerPort: fakePort,
      metaApiBaseUrl: fakeBaseUrl,
      authEmailWebhookUrl,
    },
    CWD
  );

  assertSafeDistDir(esDistDir);

  let startedContainer = false;
  let fakeServer: FakeExternalServer | null = null;
  let appProc: ChildProcess | null = null;
  let esProc: ChildProcess | null = null;
  let cleanedUp = false;

  const restoreTsconfig = () => {
    const current = readFileSync(tsconfigPath, 'utf8');
    if (current !== originalTsconfig) {
      writeFileSync(tsconfigPath, originalTsconfig, 'utf8');
    }
  };

  const cleanup = async () => {
    if (cleanedUp) return;
    cleanedUp = true;

    await Promise.all([stopProcess(appProc), stopProcess(esProc)]);
    if (fakeServer) {
      await fakeServer.stop();
    }

    if (startedContainer) {
      await runCapture(['docker', 'rm', '-f', '-v', containerName]).catch(
        () => {}
      );
    }

    rmSync(resolve(CWD, distDir), { recursive: true, force: true });
    rmSync(resolve(CWD, esDistDir), { recursive: true, force: true });
    rmSync(storageDir, { recursive: true, force: true });
    restoreTsconfig();
  };

  const onSignal = (signal: NodeJS.Signals) => {
    console.error(`\n[e2e] Received ${signal}, cleaning up...`);
    void cleanup().finally(() => {
      process.exit(130);
    });
  };
  process.once('SIGINT', onSignal);
  process.once('SIGTERM', onSignal);

  try {
    console.log(`[e2e] Starting isolated run ${runId}`);
    console.log(
      `[e2e] App: ${appBaseUrl} | ES locale: ${esBaseUrl} | Fake external: ${fakeBaseUrl}`
    );
    console.log(`[e2e] Dist dir: ${distDir} | Storage dir: ${storageDir}`);

    // 1. Start disposable PostgreSQL 17 + pgvector (unless CI provided E2E_DATABASE_URL)
    if (!externalDbUrl) {
      console.log(
        `[e2e] Launching disposable ${PG_IMAGE} container ${containerName} on 127.0.0.1:${pgPort}`
      );
      const dockerRes = await runCapture([
        'docker',
        'run',
        '-d',
        '--rm',
        '--name',
        containerName,
        '--label',
        `wacrm.e2e.run=${runId}`,
        '-p',
        `127.0.0.1:${pgPort}:5432`,
        '-e',
        'POSTGRES_USER=postgres',
        '-e',
        `POSTGRES_PASSWORD=${pgPassword}`,
        '-e',
        `POSTGRES_DB=${dbName}`,
        PG_IMAGE,
      ]);
      if (dockerRes.code !== 0) {
        throw new Error(
          `Failed to start disposable PostgreSQL container: ${dockerRes.stderr.trim()}`
        );
      }
      startedContainer = true;
    }

    await waitForPostgres(databaseUrl, 30_000);

    const baseEnv = buildCleanBaseEnv();
    const sharedAppEnv: NodeJS.ProcessEnv = {
      ...baseEnv,
      NODE_ENV: 'production',
      NEXT_TELEMETRY_DISABLED: '1',
      NEXT_DIST_DIR: distDir,
      DATABASE_URL: databaseUrl,
      AUTH_SECRET: authSecret,
      ENCRYPTION_KEY: encryptionKey,
      META_APP_SECRET: metaAppSecret,
      META_API_VERSION: 'v21.0',
      META_API_BASE_URL: fakeBaseUrl,
      STORAGE_DIR: storageDir,
      AUTH_EMAIL_WEBHOOK_URL: authEmailWebhookUrl,
      AUTH_REQUIRE_EMAIL_CONFIRMATION: 'false',
      AUTOMATION_CRON_SECRET: automationCronSecret,
      WHATSAPP_TEMPLATES_DRY_RUN: 'true',
      NEXT_PUBLIC_SITE_URL: appBaseUrl,
      NEXT_PUBLIC_APP_LOCALE: 'en',
    };

    // 2. Apply all SQL migrations to disposable DB
    console.log('[e2e] Running database migrations...');
    await runSync(
      ['bun', '--no-env-file', 'scripts/db-migrate.mts'],
      sharedAppEnv,
      'db:migrate'
    );

    // 3. Start fake external services server (Meta Graph API + Auth Email webhook)
    fakeServer = await startFakeExternalServer(fakePort);

    // 4. Isolated production builds into .next-e2e-<runId> (en) and .next-e2e-es-<runId> (es)
    const esAppEnv: NodeJS.ProcessEnv = {
      ...sharedAppEnv,
      NEXT_DIST_DIR: esDistDir,
      NEXT_PUBLIC_SITE_URL: esBaseUrl,
      NEXT_PUBLIC_APP_LOCALE: 'es',
    };

    console.log(`[e2e] Building Next.js (en) into ${distDir}...`);
    await runSync(
      ['bun', '--no-env-file', '--bun', 'next', 'build'],
      sharedAppEnv,
      'next build (en)'
    );
    restoreTsconfig();

    console.log(`[e2e] Building Next.js (es) into ${esDistDir}...`);
    await runSync(
      ['bun', '--no-env-file', '--bun', 'next', 'build'],
      esAppEnv,
      'next build (es)'
    );
    restoreTsconfig();

    // 5. Start isolated primary (en) and secondary (es) servers
    console.log('[e2e] Starting isolated Next.js servers...');
    appProc = spawn(
      'bun',
      [
        '--no-env-file',
        '--bun',
        'next',
        'start',
        '-H',
        '127.0.0.1',
        '-p',
        String(appPort),
      ],
      {
        cwd: CWD,
        env: { ...sharedAppEnv, PORT: String(appPort) },
        stdio: 'inherit',
      }
    );

    esProc = spawn(
      'bun',
      [
        '--no-env-file',
        '--bun',
        'next',
        'start',
        '-H',
        '127.0.0.1',
        '-p',
        String(esPort),
      ],
      {
        cwd: CWD,
        env: {
          ...esAppEnv,
          PORT: String(esPort),
        },
        stdio: ['ignore', 'ignore', 'inherit'],
      }
    );

    await Promise.all([
      waitForHttpOk(`${appBaseUrl}/api/health`, 30_000),
      waitForHttpOk(`${esBaseUrl}/api/health`, 30_000),
    ]);

    // 6. Run Playwright Chromium suite
    const extraArgs = process.argv.slice(2);
    const pwEnv: NodeJS.ProcessEnv = {
      ...baseEnv,
      NODE_ENV: 'test',
      E2E_BASE_URL: appBaseUrl,
      E2E_ES_BASE_URL: esBaseUrl,
      E2E_FAKE_SERVER_URL: fakeBaseUrl,
      E2E_META_APP_SECRET: metaAppSecret,
      E2E_DATABASE_URL: databaseUrl,
      E2E_STORAGE_DIR: storageDir,
    };

    console.log('[e2e] Running Playwright Chromium tests...');
    const pwProc = spawn(
      'bun',
      ['--no-env-file', 'x', 'playwright', 'test', ...extraArgs],
      {
        cwd: CWD,
        env: pwEnv,
        stdio: 'inherit',
      }
    );
    return await waitForExit(pwProc);
  } finally {
    console.log('[e2e] Cleaning up isolated E2E resources...');
    await cleanup();
    console.log('[e2e] Cleanup complete.');
  }
}

main().then(
  (code) => {
    process.exitCode = code;
  },
  (err: unknown) => {
    console.error(
      '[e2e] Fatal error:',
      err instanceof Error ? err.message : err
    );
    process.exitCode = 1;
  }
);
