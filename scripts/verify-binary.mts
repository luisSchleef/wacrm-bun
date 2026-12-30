#!/usr/bin/env bun
import { sleep, SQL } from 'bun';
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

function getSetCookies(res: Response): string[] {
  return typeof res.headers.getSetCookie === 'function'
    ? res.headers.getSetCookie()
    : [res.headers.get('set-cookie') ?? ''].filter(Boolean);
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
const httpsPort = await freePort();
const srcHttpsPort = await freePort();
const dbName = `wacrm_e2e_bin_${runId}`;
const containerName = `wacrm-bin-pg-${runId}`;
const dbUrl = `postgres://postgres:${pgPassword}@127.0.0.1:${pgPort}/${dbName}`;
const baseUrl = `http://127.0.0.1:${appPort}`;

const procs: Array<ReturnType<typeof spawn>> = [];

function cleanup() {
  for (const p of procs) {
    if (p.exitCode === null) {
      try {
        p.kill('SIGKILL');
      } catch {
        // ignore
      }
    }
  }
  spawnSync('docker', ['rm', '-fv', containerName], { stdio: 'ignore' });
  rmSync(workDir, { recursive: true, force: true });
}

try {
  // 0. Verify missing secrets fail clearly before listening
  const missingSecrets = spawnSync(BIN_PATH, ['serve'], {
    cwd: workDir,
    env: { PATH: '/nonexistent', PORT: String(appPort) },
    encoding: 'utf8',
  });
  assert.notEqual(
    missingSecrets.status,
    0,
    'Binary must fail fast when required secrets are missing'
  );
  assert.match(
    missingSecrets.stderr,
    /Missing required environment variable\(s\): DATABASE_URL, AUTH_SECRET, ENCRYPTION_KEY/
  );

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

  const authSecret = randomBytes(32).toString('hex');
  const encryptionKey = randomBytes(32).toString('hex');

  // Deliberately omit NODE_ENV and WACRM_HOST, and set ambient HOSTNAME=0.0.0.0
  // to prove the binary defaults to loopback 127.0.0.1 and does not rely on
  // ambient HOSTNAME or caller-exported NODE_ENV.
  const isolatedEnv: Record<string, string> = {
    PATH: '/nonexistent',
    TMPDIR: binTmpDir,
    HOSTNAME: '0.0.0.0',
    DATABASE_URL: dbUrl,
    AUTH_SECRET: authSecret,
    ENCRYPTION_KEY: encryptionKey,
    STORAGE_DIR: storageDir,
    PORT: String(appPort),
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
  const serverProc = spawn(BIN_PATH, ['serve'], {
    cwd: workDir,
    env: isolatedEnv,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  procs.push(serverProc);

  let serverStdout = '';
  serverProc.stdout?.on('data', (chunk: Buffer) => {
    serverStdout += chunk.toString('utf8');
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
  assert.match(
    serverStdout,
    new RegExp(`http://127\\.0\\.0\\.1:${appPort}`),
    'Binary must default to loopback 127.0.0.1 even when ambient HOSTNAME is set'
  );

  // 4. Verify health, headers, embedded assets, SPA HTML, proxy redirects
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

  // 5. Real auth regressions: signup, stale-cookie login (no clobber!), sliding refresh, logout/revocation
  const anonSession = await fetch(`${baseUrl}/api/auth/session`);
  assert.deepEqual(await anonSession.json(), { user: null });

  const password = 'BinaryPassword123!';
  const signup = await fetch(`${baseUrl}/api/auth/signup`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      email: 'binary@example.test',
      fullName: 'Binary Test',
      password,
    }),
  });
  assert.equal(signup.status, 201);

  // Login while sending an expired/tampered wacrm_session cookie: must NOT clobber fresh cookie!
  const staleCookieLogin = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      cookie: 'wacrm_session=stale.expired.1.tok.badsig',
    },
    body: JSON.stringify({ email: 'binary@example.test', password }),
  });
  assert.equal(staleCookieLogin.status, 200);
  const loginSetCookies = getSetCookies(staleCookieLogin);
  assert.equal(
    loginSetCookies.length,
    1,
    `Expected exactly 1 Set-Cookie on stale-cookie login, got: ${JSON.stringify(loginSetCookies)}`
  );
  assert.doesNotMatch(
    loginSetCookies[0],
    /Max-Age=0/,
    'Fresh login cookie must not be clobbered by Max-Age=0'
  );
  const cookie = loginSetCookies[0].split(';')[0];

  const authedSession = await fetch(`${baseUrl}/api/auth/session`, {
    headers: { cookie },
  });
  const authedBody = (await authedSession.json()) as {
    user: { email: string };
    expires_at: number;
  };
  assert.equal(authedBody.user.email, 'binary@example.test');

  // Verify sliding refresh after half-life
  const sql = new SQL(dbUrl);
  try {
    await sql.unsafe(
      `UPDATE auth.sessions SET expires_at = NOW() + INTERVAL '1 hour'`
    );
  } finally {
    await sql.close();
  }

  const refreshedRes = await fetch(`${baseUrl}/api/auth/session`, {
    headers: { cookie },
  });
  assert.equal(refreshedRes.status, 200);
  const refreshedBody = (await refreshedRes.json()) as {
    user: { email: string };
    expires_at: number;
  };
  assert.equal(refreshedBody.user.email, 'binary@example.test');
  assert.ok(
    refreshedBody.expires_at > Math.floor(Date.now() / 1000) + 6 * 86400,
    'Refreshed session expires_at must be extended back toward 7 days'
  );
  const refreshedCookies = getSetCookies(refreshedRes);
  assert.equal(
    refreshedCookies.length,
    1,
    'Session past half-life must emit a refreshed Set-Cookie'
  );
  const refreshedCookie = refreshedCookies[0].split(';')[0];
  const afterRefresh = await fetch(`${baseUrl}/api/auth/session`, {
    headers: { cookie: refreshedCookie },
  });
  const afterRefreshBody = (await afterRefresh.json()) as {
    user: { email: string };
  };
  assert.equal(afterRefreshBody.user.email, 'binary@example.test');

  // Verify HEAD /api/realtime does not open a stream body, and live GET /api/realtime works & aborts cleanly
  const headSse = await fetch(`${baseUrl}/api/realtime`, {
    method: 'HEAD',
    headers: { cookie: refreshedCookie },
  });
  assert.equal(headSse.status, 200);
  assert.equal(headSse.headers.get('content-type'), 'text/event-stream');

  const sseAbort = new AbortController();
  const liveSse = await fetch(`${baseUrl}/api/realtime`, {
    headers: { cookie: refreshedCookie },
    signal: sseAbort.signal,
  });
  assert.equal(liveSse.status, 200);
  const reader = liveSse.body!.getReader();
  const firstChunk = await reader.read();
  assert.equal(new TextDecoder().decode(firstChunk.value), ': connected\n\n');
  sseAbort.abort();

  // Tampered cookie clears session cookie on normal request
  const tampered = await fetch(`${baseUrl}/api/auth/session`, {
    headers: { cookie: `${refreshedCookie}x` },
  });
  assert.deepEqual(await tampered.json(), { user: null });
  assert.match(getSetCookies(tampered).join(';'), /Max-Age=0/);

  // Logout revokes session
  const logout = await fetch(`${baseUrl}/api/auth/logout`, {
    method: 'POST',
    headers: { cookie: refreshedCookie },
  });
  assert.equal(logout.status, 200);
  assert.match(getSetCookies(logout).join(';'), /Max-Age=0/);

  const revoked = await fetch(`${baseUrl}/api/auth/session`, {
    headers: { cookie: refreshedCookie },
  });
  assert.deepEqual(await revoked.json(), { user: null });

  // 6. Verify HTTPS Secure cookie on BOTH compiled binary and `bun src/server/index.ts` without NODE_ENV exported
  for (const [label, cmd, port] of [
    ['compiled binary', [BIN_PATH, 'serve'], httpsPort],
    [
      'source bun server',
      ['bun', '--no-env-file', 'src/server/index.ts'],
      srcHttpsPort,
    ],
  ] as const) {
    const env: Record<string, string> = {
      PATH:
        label === 'compiled binary' ? '/nonexistent' : (process.env.PATH ?? ''),
      TMPDIR: binTmpDir,
      DATABASE_URL: dbUrl,
      AUTH_SECRET: authSecret,
      ENCRYPTION_KEY: encryptionKey,
      STORAGE_DIR: storageDir,
      PORT: String(port),
      NEXT_PUBLIC_SITE_URL: 'https://crm.example.test',
      AUTH_REQUIRE_EMAIL_CONFIRMATION: 'false',
    };
    const p = spawn(cmd[0], cmd.slice(1), {
      cwd: label === 'compiled binary' ? workDir : ROOT,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    procs.push(p);
    const url = `http://127.0.0.1:${port}`;
    let ok = false;
    for (let i = 0; i < 60; i++) {
      try {
        if ((await fetch(`${url}/api/health`)).ok) {
          ok = true;
          break;
        }
      } catch {
        // retry
      }
      await sleep(100);
    }
    assert.equal(ok, true, `${label} failed to start for HTTPS Secure check`);
    const login = await fetch(`${url}/api/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'binary@example.test', password }),
    });
    assert.equal(login.status, 200);
    const sc = getSetCookies(login);
    assert.equal(sc.length, 1);
    assert.match(
      sc[0],
      /;\s*Secure\b/,
      `${label} must set Secure cookie for https NEXT_PUBLIC_SITE_URL without caller exporting NODE_ENV`
    );
    p.kill('SIGTERM');
  }

  // 7. Verify zero self-extraction into TMPDIR
  assert.deepEqual(
    readdirSync(binTmpDir),
    [],
    'Compiled binary must not extract files to TMPDIR'
  );

  // 8. Graceful SIGTERM shutdown
  const exitPromise = new Promise<number | null>((res) =>
    serverProc.once('exit', (code) => res(code))
  );
  serverProc.kill('SIGTERM');
  const exitCode = await exitPromise;
  assert.ok(exitCode === 0 || exitCode === 143 || exitCode === null);

  console.log(
    'Passed: fail-fast secrets, loopback default, migrate (x2), serve with PATH=/nonexistent, stale-cookie login, sliding refresh, logout/revocation, HEAD+GET SSE, HTTPS Secure without NODE_ENV on source+binary, and zero TMPDIR extraction.'
  );
} finally {
  cleanup();
}
