import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { NextRequest } from 'next/server';
import {
  SESSION_COOKIE_NAME,
  signSessionCookie,
} from './lib/auth/cookie-token';
import { middleware } from './middleware';

async function makeValidCookie(
  userId = 'user-1',
  ttlSec = 3600
): Promise<string> {
  return signSessionCookie({
    sessionId: 'sess-1',
    userId,
    exp: Math.floor(Date.now() / 1000) + ttlSec,
    rawToken: 'token-abc',
  });
}

beforeEach(() => {
  process.env.AUTH_SECRET = 'test-middleware-auth-secret-0123456789abcdef';
});

afterEach(() => {
  delete process.env.AUTH_SECRET;
});

describe('middleware — signed session cookies and redirects', () => {
  it('redirects a signed-in user off /login to /dashboard', async () => {
    const token = await makeValidCookie('user-1');
    const req = new NextRequest('https://app.test/login', {
      headers: { cookie: `${SESSION_COOKIE_NAME}=${token}` },
    });

    const res = await middleware(req);

    expect(res.status).toBe(307);
    expect(res.headers.get('location')).toContain('/dashboard');
  });

  it('clears an expired or tampered session cookie when redirecting to /login', async () => {
    const expired = await makeValidCookie('user-1', -60);
    const req = new NextRequest('https://app.test/dashboard', {
      headers: { cookie: `${SESSION_COOKIE_NAME}=${expired}` },
    });

    const res = await middleware(req);

    expect(res.status).toBe(307);
    expect(res.headers.get('location')).toContain('/login');
    expect(res.cookies.get(SESSION_COOKIE_NAME)?.value).toBe('');
  });

  it('redirects a signed-in user with an invite token to /join/<token>', async () => {
    const token = await makeValidCookie('user-1');
    const req = new NextRequest('https://app.test/login?invite=abc123', {
      headers: { cookie: `${SESSION_COOKIE_NAME}=${token}` },
    });

    const res = await middleware(req);

    expect(res.headers.get('location')).toContain('/join/abc123');
  });

  it('passes through (no redirect) for a signed-in user on a protected page', async () => {
    const token = await makeValidCookie('user-1');
    const req = new NextRequest('https://app.test/dashboard', {
      headers: { cookie: `${SESSION_COOKIE_NAME}=${token}` },
    });

    const res = await middleware(req);

    expect(res.headers.get('location')).toBeNull();
  });

  it('rejects unauthenticated requests to /api/whatsapp/* with 401 but allows /webhook', async () => {
    const blocked = await middleware(
      new NextRequest('https://app.test/api/whatsapp/health')
    );
    expect(blocked.status).toBe(401);

    const webhook = await middleware(
      new NextRequest('https://app.test/api/whatsapp/webhook')
    );
    expect(webhook.status).toBe(200);
  });
});

describe('middleware — every dashboard route requires a session', () => {
  const dashboardRoutes = readdirSync(join(__dirname, 'app', '(dashboard)'), {
    withFileTypes: true,
  })
    .filter((entry) => entry.isDirectory())
    .map((entry) => `/${entry.name}`);

  it('finds the dashboard route group', () => {
    expect(dashboardRoutes).toContain('/dashboard');
  });

  it.each(dashboardRoutes)(
    'redirects a signed-out visitor from %s to /login',
    async (route) => {
      const res = await middleware(new NextRequest(`https://app.test${route}`));

      expect(res.status).toBe(307);
      expect(new URL(res.headers.get('location')!).pathname).toBe('/login');
    }
  );
});
