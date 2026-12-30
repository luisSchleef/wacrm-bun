#!/usr/bin/env bun
import { sleep } from 'bun';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const ROOT = resolve(import.meta.dir, '..');
const BIN_PATH = resolve(
  process.env.WACRM_BINARY_PATH ?? join(ROOT, 'build', 'wacrm')
);

if (!existsSync(BIN_PATH)) {
  console.error(
    `Binary not found at ${BIN_PATH}. Run "bun run build:binary" first.`
  );
  process.exit(1);
}

async function freePort(): Promise<number> {
  return new Promise((res, rej) => {
    const s = createServer();
    s.listen(0, '127.0.0.1', () => {
      const addr = s.address();
      if (!addr || typeof addr === 'string') {
        s.close();
        rej(new Error('Failed to allocate free port'));
        return;
      }
      const p = addr.port;
      s.close(() => res(p));
    });
  });
}

const runId = randomBytes(4).toString('hex');
const workDir = join(tmpdir(), `wacrm-bin-verify-${runId}`);
const binTmpDir = join(workDir, 'tmp');
const storageDir = join(workDir, 'storage');
mkdirSync(binTmpDir, { recursive: true });
mkdirSync(storageDir, { recursive: true });

const pgPassword = randomBytes(16).toString('hex');
const pgPort = await freePort();
const appPort = await freePort();
const dbName = `wacrm_e2e_bin_${runId}`;
const containerName = `wacrm-bin-pg-${runId}`;
const dbUrl = `postgres://postgres:${pgPassword}@127.0.0.1:${pgPort}/${dbName}`;
const baseUrl = `http://127.0.0.1:${appPort}`;

let serverProc: ReturnType<typeof spawn> | null = null;

function cleanup() {
  if (serverProc && serverProc.exitCode === null) {
    try {
      serverProc.kill('SIGKILL');
    } catch {
      // ignore
    }
  }
  spawnSync('docker', ['rm', '-fv', containerName], { stdio: 'ignore' });
  rmSync(workDir, { recursive: true, force: true });
}

try {
  // 1. Start disposable PG17 (pgvector)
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
  if (pg.status !== 0) {
    throw new Error(`Failed to start PG17: ${pg.stderr}`);
  }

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

  // Run the binary with PATH=/nonexistent so it cannot rely on external bun or node.
  const isolatedEnv: Record<string, string> = {
    PATH: '/nonexistent',
    TMPDIR: binTmpDir,
    DATABASE_URL: dbUrl,
    AUTH_SECRET: randomBytes(32).toString('hex'),
    ENCRYPTION_KEY: randomBytes(32).toString('hex'),
    STORAGE_DIR: storageDir,
    PORT: String(appPort),
    WACRM_HOST: '127.0.0.1',
    NEXT_PUBLIC_SITE_URL: baseUrl,
    NEXT_PUBLIC_APP_LOCALE: 'es',
    AUTH_REQUIRE_EMAIL_CONFIRMATION: 'false',
  };

  // 2. Verify migrate twice (idempotent, no external Bun/Node)
  for (const pass of [1, 2]) {
    const mig = spawnSync(BIN_PATH, ['migrate'], {
      cwd: workDir,
      env: isolatedEnv,
      encoding: 'utf8',
    });
    if (mig.status !== 0) {
      throw new Error(
        `Binary migrate pass ${pass} failed: ${mig.stderr || mig.stdout}`
      );
    }
  }

  // 3. Start binary server with PATH=/nonexistent
  serverProc = spawn(BIN_PATH, ['serve'], {
    cwd: workDir,
    env: isolatedEnv,
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let ready = false;
  for (let i = 0; i < 80; i++) {
    if (serverProc.exitCode !== null) break;
    try {
      const r = await fetch(`${baseUrl}/api/health`);
      if (r.ok) {
        ready = true;
        break;
      }
    } catch {
      // retry
    }
    await sleep(100);
  }
  assert.equal(ready, true, 'Binary server failed to become healthy');

  // 4. Verify health, headers, embedded assets, SPA HTML, proxy redirects, and auth lifecycle
  const healthRes = await fetch(`${baseUrl}/api/health`);
  assert.equal(healthRes.status, 200);
  assert.match(healthRes.headers.get('cache-control') ?? '', /no-store/);
  assert.equal(healthRes.headers.get('x-frame-options'), 'DENY');
  const healthJson = (await healthRes.json()) as {
    status: string;
    checks: { database: string };
  };
  assert.equal(healthJson.status, 'ok');
  assert.equal(healthJson.checks.database, 'ok');

  const loginRes = await fetch(`${baseUrl}/login`);
  assert.equal(loginRes.status, 200);
  assert.match(loginRes.headers.get('cache-control') ?? '', /no-store/);
  const loginHtml = await loginRes.text();
  assert.match(loginHtml, /<html lang="es"/);
  const cssMatch = loginHtml.match(/\/assets\/app-[^"]+\.css/);
  const jsMatch = loginHtml.match(/\/assets\/app-[^"]+\.js/);
  assert.ok(cssMatch, 'Expected hashed CSS link in SPA HTML');
  assert.ok(jsMatch, 'Expected hashed JS script in SPA HTML');

  const [cssRes, jsRes, iconRes, opusRes] = await Promise.all([
    fetch(`${baseUrl}${cssMatch[0]}`),
    fetch(`${baseUrl}${jsMatch[0]}`),
    fetch(`${baseUrl}/icon`),
    fetch(`${baseUrl}/opus/encoderWorker.min.js`),
  ]);
  assert.equal(cssRes.status, 200);
  assert.equal(jsRes.status, 200);
  assert.equal(iconRes.status, 200);
  assert.equal(opusRes.status, 200);

  const dashRedirect = await fetch(`${baseUrl}/dashboard`, {
    redirect: 'manual',
  });
  assert.equal(dashRedirect.status, 307);
  assert.equal(dashRedirect.headers.get('location'), '/login');

  const anonSession = await fetch(`${baseUrl}/api/auth/session`);
  assert.deepEqual(await anonSession.json(), { user: null });

  const signup = await fetch(`${baseUrl}/api/auth/signup`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      email: 'binary@example.test',
      fullName: 'Binary Test',
      password: 'BinaryPassword123!',
    }),
  });
  assert.equal(signup.status, 201);
  const cookie = signup.headers.get('set-cookie')?.split(';')[0];
  assert.ok(cookie);

  const authedSession = await fetch(`${baseUrl}/api/auth/session`, {
    headers: { cookie },
  });
  const authedBody = (await authedSession.json()) as {
    user: { email: string };
  };
  assert.equal(authedBody.user.email, 'binary@example.test');

  const tampered = await fetch(`${baseUrl}/api/auth/session`, {
    headers: { cookie: `${cookie}x` },
  });
  assert.deepEqual(await tampered.json(), { user: null });

  const logout = await fetch(`${baseUrl}/api/auth/logout`, {
    method: 'POST',
    headers: { cookie },
  });
  assert.equal(logout.status, 200);

  const revoked = await fetch(`${baseUrl}/api/auth/session`, {
    headers: { cookie },
  });
  assert.deepEqual(await revoked.json(), { user: null });

  // 5. Verify zero self-extraction into TMPDIR
  assert.deepEqual(
    readdirSync(binTmpDir),
    [],
    'Compiled binary must not extract files to TMPDIR'
  );

  // 6. Graceful SIGTERM shutdown
  const exitPromise = new Promise<number | null>((res) =>
    serverProc!.once('exit', (code) => res(code))
  );
  serverProc.kill('SIGTERM');
  const exitCode = await exitPromise;
  assert.ok(exitCode === 0 || exitCode === 143 || exitCode === null);

  console.log(
    'Passed: standalone native binary migrate (x2), serve with PATH=/nonexistent, embedded SPA/CSS/JS/public assets, zero TMPDIR extraction, proxy redirects, and full session lifecycle.'
  );
} finally {
  cleanup();
}
