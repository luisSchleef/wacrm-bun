import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, rmSync } from 'node:fs';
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
const WORKSPACE_COPY_ENTRIES = [
  'src',
  'public',
  'messages',
  'db',
  'scripts/db-migrate.mts',
  'scripts/build-client.mts',
  'scripts/require-bun.mjs',
  'package.json',
  'bun.lock',
  'tsconfig.json',
  'postcss.config.mjs',
  'components.json',
] as const;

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
  if (child.exitCode !== null) return Promise.resolve(child.exitCode);
  return new Promise((resolveExit, rejectExit) => {
    child.once('error', rejectExit);
    child.once('exit', (code, signal) => {
      resolveExit(code ?? (signal ? 1 : 0));
    });
  });
}

function killProcessTree(child: ChildProcess, signal: NodeJS.Signals): void {
  const pid = child.pid;
  if (!pid) return;
  try {
    // Detached POSIX children lead their own process group (-pid), ensuring
    // nested build/test workers (Next/Turbopack/Playwright) stop together.
    if (process.platform !== 'win32') {
      process.kill(-pid, signal);
    } else {
      child.kill(signal);
    }
  } catch {
    try {
      child.kill(signal);
    } catch {
      // process already terminated
    }
  }
}

async function stopProcess(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null) return;
  const exitPromise = waitForExit(child).catch(() => 0);
  killProcessTree(child, 'SIGTERM');
  const exited = await Promise.race([
    exitPromise.then(() => true),
    delay(5_000).then(() => false),
  ]);
  if (!exited && child.exitCode === null) {
    killProcessTree(child, 'SIGKILL');
    await exitPromise;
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

async function waitForHttpOk(
  url: string,
  timeoutMs: number,
  isCancelled: () => boolean
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  let lastError = 'unreachable';
  while (Date.now() < deadline) {
    if (isCancelled()) throw new Error('Interrupted while waiting for server');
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
  timeoutMs: number,
  isCancelled: () => boolean
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  let lastErr = 'not ready';
  while (Date.now() < deadline) {
    if (isCancelled()) {
      throw new Error('Interrupted while waiting for disposable PostgreSQL');
    }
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
  // Explicitly blank every app env var so nothing can leak from ambient shell.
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

function prepareDisposableWorkspace(workspaceDir: string): void {
  mkdirSync(workspaceDir, { recursive: true });
  for (const entry of WORKSPACE_COPY_ENTRIES) {
    const srcPath = resolve(CWD, entry);
    if (!existsSync(srcPath)) continue;
    const destPath = join(workspaceDir, entry);
    mkdirSync(resolve(destPath, '..'), { recursive: true });
    cpSync(srcPath, destPath, { recursive: true });
  }
}

async function main(): Promise<number> {
  const runId = `${Date.now().toString(36)}-${randomBytes(4).toString('hex')}`;
  const distDir = `.next-e2e-${runId}`;
  const esDistDir = `.next-e2e-es-${runId}`;
  const tempRoot = join(tmpdir(), `wacrm-e2e-${runId}`);
  const workspaceDir = join(tempRoot, 'workspace');
  const storageDir = join(tempRoot, 'storage');
  const containerName = `wacrm-e2e-pg-${runId}`;
  const externalDbUrl = process.env.E2E_DATABASE_URL?.trim() || null;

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

  // Fail closed BEFORE creating any temp directory, container, or connection.
  assertSafeE2ETarget(
    {
      databaseUrl,
      storageDir,
      workspaceDir,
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

  let createdTempRoot = false;
  let containerOwned = false;
  let dockerStartPromise: Promise<void> | null = null;
  let fakeServer: FakeExternalServer | null = null;
  let interruptedSignal: NodeJS.Signals | null = null;
  let cleanupError: Error | null = null;
  let pwCode: number;
  let cleanupPromise: Promise<void> | null = null;
  const activeChildren = new Set<ChildProcess>();

  const spawnTracked = (
    cmd: string[],
    options: {
      cwd: string;
      env: NodeJS.ProcessEnv;
      stdio?:
        | 'inherit'
        | ['ignore', 'ignore', 'inherit']
        | ['ignore', 'ignore', 'pipe'];
    }
  ): ChildProcess => {
    const [bin, ...args] = cmd;
    const child = spawn(bin, args, {
      cwd: options.cwd,
      env: options.env,
      stdio: options.stdio ?? 'inherit',
      detached: process.platform !== 'win32',
    });
    activeChildren.add(child);
    child.once('exit', () => {
      activeChildren.delete(child);
    });
    child.once('error', () => {
      activeChildren.delete(child);
    });
    return child;
  };

  const runTrackedSync = async (
    cmd: string[],
    options: { cwd: string; env: NodeJS.ProcessEnv; label: string }
  ): Promise<void> => {
    if (interruptedSignal) {
      throw new Error(`Aborted before ${options.label} (${interruptedSignal})`);
    }
    const child = spawnTracked(cmd, { cwd: options.cwd, env: options.env });
    const code = await waitForExit(child);
    if (interruptedSignal) {
      throw new Error(`${options.label} interrupted by ${interruptedSignal}`);
    }
    if (code !== 0) {
      throw new Error(`${options.label} failed with exit code ${code}`);
    }
  };

  const runTrackedCapture = async (
    cmd: string[],
    env: NodeJS.ProcessEnv
  ): Promise<{ code: number; stderr: string }> => {
    const child = spawnTracked(cmd, {
      cwd: CWD,
      env,
      stdio: ['ignore', 'ignore', 'pipe'],
    });
    let stderr = '';
    child.stderr?.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8');
    });
    const code = await waitForExit(child);
    return { code, stderr };
  };

  const cleanup = (): Promise<void> => {
    if (cleanupPromise) return cleanupPromise;
    cleanupPromise = (async () => {
      // 1. Stop and await every active child process (including any in-flight docker run,
      //    workspace install, build, migrate, servers, or Playwright)
      const children = Array.from(activeChildren);
      await Promise.all(children.map((child) => stopProcess(child)));
      if (dockerStartPromise) {
        await dockerStartPromise.catch(() => {});
      }

      // 2. Stop local fake external services server
      if (fakeServer) {
        await fakeServer.stop();
        fakeServer = null;
      }

      // 3. Remove our uniquely named disposable PostgreSQL container (if creation was
      //    attempted) and surface real Docker errors
      if (containerOwned) {
        const rmRes = await runCapture([
          'docker',
          'rm',
          '-f',
          '-v',
          containerName,
        ]);
        const alreadyGone = /no such container/i.test(rmRes.stderr);
        if (rmRes.code !== 0 && !alreadyGone) {
          const msg = `Failed to remove disposable container ${containerName}: ${rmRes.stderr.trim() || `exit code ${rmRes.code}`}`;
          console.error(`[e2e] ERROR: ${msg}`);
          cleanupError = new Error(msg);
        }
        containerOwned = false;
      }

      // 4. Remove disposable temp root (workspace copy, isolated builds, temp storage)
      if (createdTempRoot) {
        rmSync(tempRoot, { recursive: true, force: true });
        createdTempRoot = false;
      }
    })();
    return cleanupPromise;
  };

  const onSignal = (signal: NodeJS.Signals) => {
    if (interruptedSignal) return;
    interruptedSignal = signal;
    console.error(
      `\n[e2e] Received ${signal}, stopping child processes and cleaning up...`
    );
    void cleanup().finally(() => {
      process.exit(signal === 'SIGINT' ? 130 : 143);
    });
  };
  process.on('SIGINT', onSignal);
  process.on('SIGTERM', onSignal);

  try {
    console.log(`[e2e] Starting isolated run ${runId}`);
    console.log(
      `[e2e] App: ${appBaseUrl} | ES locale: ${esBaseUrl} | Fake external: ${fakeBaseUrl}`
    );
    console.log(
      `[e2e] Temp workspace: ${workspaceDir} | Storage dir: ${storageDir}`
    );

    mkdirSync(storageDir, { recursive: true });
    createdTempRoot = true;
    prepareDisposableWorkspace(workspaceDir);

    const baseEnv = buildCleanBaseEnv();

    console.log('[e2e] Installing dependencies into disposable workspace...');
    await runTrackedSync(
      [
        'bun',
        '--no-env-file',
        'install',
        '--frozen-lockfile',
        '--ignore-scripts',
      ],
      {
        cwd: workspaceDir,
        env: baseEnv,
        label: 'workspace bun install',
      }
    );

    // 1. Start disposable PostgreSQL 17 + pgvector (unless CI provided E2E_DATABASE_URL)
    if (!externalDbUrl) {
      if (interruptedSignal) {
        throw new Error(
          `Aborted before container launch (${interruptedSignal})`
        );
      }
      console.log(
        `[e2e] Launching disposable ${PG_IMAGE} container ${containerName} on 127.0.0.1:${pgPort}`
      );
      containerOwned = true;
      let dockerRes: { code: number; stderr: string } = { code: 1, stderr: '' };
      const startOp = (async () => {
        dockerRes = await runTrackedCapture(
          [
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
          ],
          baseEnv
        );
      })();
      dockerStartPromise = startOp;
      try {
        await startOp;
      } finally {
        dockerStartPromise = null;
      }
      if (interruptedSignal) {
        throw new Error(`Container launch interrupted by ${interruptedSignal}`);
      }
      if (dockerRes.code !== 0) {
        throw new Error(
          `Failed to start disposable PostgreSQL container: ${dockerRes.stderr.trim()}`
        );
      }
    }

    await waitForPostgres(
      databaseUrl,
      30_000,
      () => interruptedSignal !== null
    );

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
    const binaryPath = process.env.E2E_BINARY_PATH?.trim()
      ? resolve(process.env.E2E_BINARY_PATH.trim())
      : null;

    if (binaryPath) {
      console.log(
        `[e2e] Running database migrations via binary ${binaryPath}...`
      );
      await runTrackedSync([binaryPath, 'migrate'], {
        cwd: workspaceDir,
        env: sharedAppEnv,
        label: 'binary migrate',
      });
    } else {
      console.log('[e2e] Running database migrations...');
      await runTrackedSync(['bun', '--no-env-file', 'scripts/db-migrate.mts'], {
        cwd: workspaceDir,
        env: sharedAppEnv,
        label: 'db:migrate',
      });
    }

    // 3. Start fake external services server (Meta Graph API + Auth Email webhook)
    fakeServer = await startFakeExternalServer(fakePort);

    // 4. Isolated production build inside disposable workspace (when not testing prebuilt binary)
    const esAppEnv: NodeJS.ProcessEnv = {
      ...sharedAppEnv,
      NEXT_PUBLIC_SITE_URL: esBaseUrl,
      NEXT_PUBLIC_APP_LOCALE: 'es',
    };

    if (!binaryPath) {
      console.log(`[e2e] Building native SPA bundle inside ${workspaceDir}...`);
      await runTrackedSync(
        ['bun', '--no-env-file', 'scripts/build-client.mts'],
        {
          cwd: workspaceDir,
          env: sharedAppEnv,
          label: 'build client SPA',
        }
      );
    }

    // 5. Start isolated primary (en) and secondary (es) servers
    const startCmd = binaryPath
      ? [binaryPath, 'serve']
      : ['bun', '--no-env-file', 'src/server/index.ts'];

    console.log(
      binaryPath
        ? `[e2e] Starting isolated compiled binary servers (${binaryPath})...`
        : '[e2e] Starting isolated native Bun.serve servers...'
    );
    spawnTracked(startCmd, {
      cwd: workspaceDir,
      env: { ...sharedAppEnv, PORT: String(appPort), WACRM_HOST: '127.0.0.1' },
      stdio: 'inherit',
    });

    spawnTracked(startCmd, {
      cwd: workspaceDir,
      env: { ...esAppEnv, PORT: String(esPort), WACRM_HOST: '127.0.0.1' },
      stdio: ['ignore', 'ignore', 'inherit'],
    });

    await Promise.all([
      waitForHttpOk(
        `${appBaseUrl}/api/health`,
        30_000,
        () => interruptedSignal !== null
      ),
      waitForHttpOk(
        `${esBaseUrl}/api/health`,
        30_000,
        () => interruptedSignal !== null
      ),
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
    const pwProc = spawnTracked(
      ['bun', '--no-env-file', 'x', 'playwright', 'test', ...extraArgs],
      { cwd: CWD, env: pwEnv }
    );
    pwCode = await waitForExit(pwProc);
  } finally {
    try {
      console.log('[e2e] Cleaning up isolated E2E resources...');
      await cleanup();
      console.log('[e2e] Cleanup complete.');
    } finally {
      process.off('SIGINT', onSignal);
      process.off('SIGTERM', onSignal);
    }
  }
  if (cleanupError) {
    throw cleanupError;
  }
  return pwCode;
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
