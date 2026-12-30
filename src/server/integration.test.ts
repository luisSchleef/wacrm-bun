import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  SESSION_COOKIE_NAME,
  sessionCookieOptions,
  signSessionCookie,
} from '@/lib/auth/cookie-token';
import {
  createSignedMediaUrl,
  writeStoredObject,
} from '@/lib/storage/local-store';
import {
  startServer,
  validateRuntimeConfig,
  type EmbeddedAsset,
} from './index';

describe('server/index — native HTTP integration regressions', () => {
  const workDir = join(tmpdir(), `wacrm-int-${Date.now()}`);
  const storageDir = join(workDir, 'storage');
  const prevAuthSecret = process.env.AUTH_SECRET;
  const prevStorageDir = process.env.STORAGE_DIR;
  let server: ReturnType<typeof startServer>;
  let baseUrl: string;

  beforeAll(() => {
    mkdirSync(storageDir, { recursive: true });
    process.env.AUTH_SECRET =
      'integration-test-auth-secret-0123456789abcdef0123456789abcdef';
    process.env.STORAGE_DIR = storageDir;

    const assets = new Map<string, EmbeddedAsset>([
      [
        '/assets/app-test.js',
        {
          bytes: new TextEncoder().encode('console.log("ok");'),
          contentType: 'application/javascript; charset=utf-8',
        },
      ],
      [
        '/assets/app-test.css',
        {
          bytes: new TextEncoder().encode('body{color:white;}'),
          contentType: 'text/css; charset=utf-8',
        },
      ],
      [
        '/opus/encoderWorker.min.js',
        {
          bytes: new TextEncoder().encode('// opus worker'),
          contentType: 'application/javascript; charset=utf-8',
        },
      ],
    ]);

    server = startServer({
      hostname: '127.0.0.1',
      port: 0,
      manifest: {
        js: '/assets/app-test.js',
        css: '/assets/app-test.css',
      },
      embeddedAssets: assets,
      validateEnv: false,
    });
    baseUrl = `http://127.0.0.1:${server.port}`;
  });

  afterAll(() => {
    server?.stop(true);
    if (prevAuthSecret === undefined) delete process.env.AUTH_SECRET;
    else process.env.AUTH_SECRET = prevAuthSecret;
    if (prevStorageDir === undefined) delete process.env.STORAGE_DIR;
    else process.env.STORAGE_DIR = prevStorageDir;
    rmSync(workDir, { recursive: true, force: true });
  });

  async function makeSignedCookie(): Promise<string> {
    const val = await signSessionCookie({
      sessionId: '11111111-1111-1111-1111-111111111111',
      userId: '22222222-2222-2222-2222-222222222222',
      exp: Math.floor(Date.now() / 1000) + 3600,
      rawToken: 'integration-token',
    });
    return `${SESSION_COOKIE_NAME}=${val}`;
  }

  it('serves direct SPA deep links when authenticated and redirects to /login when signed out', async () => {
    const deepLinks = [
      '/dashboard',
      '/inbox',
      '/broadcasts/new',
      '/broadcasts/bc-123',
      '/automations/auto-1/edit',
      '/automations/auto-1/logs',
      '/flows/flow-1',
      '/flows/flow-1/runs',
      '/settings',
    ];

    const cookie = await makeSignedCookie();

    for (const path of deepLinks) {
      const anon = await fetch(`${baseUrl}${path}`, { redirect: 'manual' });
      expect(anon.status).toBe(307);
      expect(anon.headers.get('location')).toBe('/login');
      expect(anon.headers.get('x-frame-options')).toBe('DENY');

      const authed = await fetch(`${baseUrl}${path}`, {
        headers: { cookie },
        redirect: 'manual',
      });
      expect(authed.status).toBe(200);
      expect(authed.headers.get('cache-control')).toBe('private, no-store');
      expect(authed.headers.get('x-content-type-options')).toBe('nosniff');
      const html = await authed.text();
      expect(html).toContain('/assets/app-test.js');
      expect(html).toContain('/assets/app-test.css');
    }
  });

  it('serves /join/:token for both anonymous and signed-in visitors with Referrer-Policy: no-referrer', async () => {
    const anon = await fetch(`${baseUrl}/join/invite-xyz`, {
      redirect: 'manual',
    });
    expect(anon.status).toBe(200);
    expect(anon.headers.get('referrer-policy')).toBe('no-referrer');
    expect(await anon.text()).toContain(
      '<meta name="referrer" content="no-referrer">'
    );

    const cookie = await makeSignedCookie();
    const authed = await fetch(`${baseUrl}/join/invite-xyz`, {
      headers: { cookie },
      redirect: 'manual',
    });
    expect(authed.status).toBe(200);
    expect(authed.headers.get('referrer-policy')).toBe('no-referrer');
  });

  it('serves immutable hashed assets, /icon SVG, and /opus worker', async () => {
    const js = await fetch(`${baseUrl}/assets/app-test.js`);
    expect(js.status).toBe(200);
    expect(js.headers.get('cache-control')).toBe(
      'public, max-age=31536000, immutable'
    );
    expect(js.headers.get('x-content-type-options')).toBe('nosniff');

    const icon = await fetch(`${baseUrl}/icon`);
    expect(icon.status).toBe(200);
    expect(icon.headers.get('content-type')).toContain('image/svg+xml');

    const opus = await fetch(`${baseUrl}/opus/encoderWorker.min.js`);
    expect(opus.status).toBe(200);
  });

  it('enforces signed media verification and rejects tampered or expired links', async () => {
    const payload = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
    await writeStoredObject(
      'chat-media',
      'account-11111111-2222-3333-4444-555555555555/sample.png',
      payload,
      { contentType: 'image/png', upsert: true }
    );

    const signed = createSignedMediaUrl(
      'chat-media',
      'account-11111111-2222-3333-4444-555555555555/sample.png',
      300
    );
    const signedPath = new URL(signed).pathname + new URL(signed).search;

    const ok = await fetch(`${baseUrl}${signedPath}`);
    expect(ok.status).toBe(200);
    expect(ok.headers.get('content-type')).toBe('image/png');
    expect(ok.headers.get('referrer-policy')).toBe('no-referrer');
    expect(new Uint8Array(await ok.arrayBuffer())).toEqual(payload);

    const tampered = await fetch(`${baseUrl}${signedPath}x`);
    expect(tampered.status).toBe(403);

    const expired = createSignedMediaUrl(
      'chat-media',
      'account-11111111-2222-3333-4444-555555555555/sample.png',
      -10
    );
    const expiredPath = new URL(expired).pathname + new URL(expired).search;
    const expRes = await fetch(`${baseUrl}${expiredPath}`);
    expect(expRes.status).toBe(403);
  });

  it('enforces access boundaries on /api/whatsapp/* and clears invalid session cookies', async () => {
    const unauth = await fetch(`${baseUrl}/api/whatsapp/send`, {
      method: 'POST',
      headers: { cookie: `${SESSION_COOKIE_NAME}=tampered.bad.cookie.a.b` },
    });
    expect(unauth.status).toBe(401);
    expect(unauth.headers.get('set-cookie')).toContain('Max-Age=0');
    expect(unauth.headers.get('cache-control')).toBe('no-store');

    const unknownApi = await fetch(`${baseUrl}/api/nonexistent-endpoint`);
    expect(unknownApi.status).toBe(404);
    expect(unknownApi.headers.get('cache-control')).toBe('no-store');

    const unknownPage = await fetch(`${baseUrl}/nonexistent-spa-page`);
    expect(unknownPage.status).toBe(404);
  });

  it('fails fast before listening when required runtime secrets are missing or invalid', () => {
    expect(() => validateRuntimeConfig({})).toThrow(
      /Missing required environment variable\(s\): DATABASE_URL, AUTH_SECRET, ENCRYPTION_KEY/
    );
    expect(() =>
      validateRuntimeConfig({
        DATABASE_URL: 'http://not-postgres',
        AUTH_SECRET: 'secret',
        ENCRYPTION_KEY: 'a'.repeat(64),
      })
    ).toThrow(/Invalid DATABASE_URL/);
    expect(() =>
      validateRuntimeConfig({
        DATABASE_URL: 'postgres://u:p@127.0.0.1:5432/db',
        AUTH_SECRET: 'secret',
        ENCRYPTION_KEY: 'too-short',
      })
    ).toThrow(/Invalid ENCRYPTION_KEY/);
    expect(() =>
      validateRuntimeConfig({
        DATABASE_URL: 'postgres://u:p@127.0.0.1:5432/db',
        AUTH_SECRET: 'secret',
        ENCRYPTION_KEY: 'a'.repeat(64),
      })
    ).not.toThrow();
  });

  it('marks session cookies Secure for https NEXT_PUBLIC_SITE_URL even when NODE_ENV is unset', () => {
    const prevNodeEnv = process.env.NODE_ENV;
    const prevSiteUrl = process.env.NEXT_PUBLIC_SITE_URL;
    try {
      delete process.env.NODE_ENV;
      process.env.NEXT_PUBLIC_SITE_URL = 'https://crm.example.test';
      const opts = sessionCookieOptions(new Date(Date.now() + 3600_000));
      expect(opts.secure).toBe(true);
      expect(opts.httpOnly).toBe(true);
      expect(opts.sameSite).toBe('lax');

      process.env.NEXT_PUBLIC_SITE_URL = 'http://127.0.0.1:3000';
      expect(sessionCookieOptions(new Date(Date.now() + 3600_000)).secure).toBe(
        false
      );
    } finally {
      if (prevNodeEnv === undefined) delete process.env.NODE_ENV;
      else Object.assign(process.env, { NODE_ENV: prevNodeEnv });
      if (prevSiteUrl === undefined) delete process.env.NEXT_PUBLIC_SITE_URL;
      else process.env.NEXT_PUBLIC_SITE_URL = prevSiteUrl;
    }
  });
});

// Keep writeFileSync referenced only if needed by future fixtures; avoid unused import.
void writeFileSync;
