import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'bun:test';
import {
  SESSION_COOKIE_NAME,
  signSessionCookie,
} from '@/lib/auth/cookie-token';
import { PROTECTED_PATHS, runProxy } from './proxy';

describe('server/proxy — signed session cookies and redirects', () => {
  beforeAll(() => {
    process.env.AUTH_SECRET =
      'test-auth-secret-0123456789abcdef0123456789abcdef';
  });

  async function makeValidCookie(): Promise<string> {
    return signSessionCookie({
      sessionId: '11111111-1111-1111-1111-111111111111',
      userId: '22222222-2222-2222-2222-222222222222',
      exp: Math.floor(Date.now() / 1000) + 3600,
      rawToken: 'valid-token-value',
    });
  }

  it('redirects a signed-in user off /login to /dashboard', async () => {
    const cookie = await makeValidCookie();
    const res = await runProxy(
      new Request('http://localhost:3000/login', {
        headers: { cookie: `${SESSION_COOKIE_NAME}=${cookie}` },
      })
    );
    expect(res.kind).toBe('respond');
    if (res.kind === 'respond') {
      expect(res.response.status).toBe(307);
      expect(res.response.headers.get('location')).toBe('/dashboard');
    }
  });

  it('redirects a signed-in user with an invite token to /join/<token>', async () => {
    const cookie = await makeValidCookie();
    const res = await runProxy(
      new Request('http://localhost:3000/signup?invite=tok_123', {
        headers: { cookie: `${SESSION_COOKIE_NAME}=${cookie}` },
      })
    );
    expect(res.kind).toBe('respond');
    if (res.kind === 'respond') {
      expect(res.response.status).toBe(307);
      expect(res.response.headers.get('location')).toBe('/join/tok_123');
    }
  });

  it('clears a tampered or expired session cookie when redirecting to /login', async () => {
    const res = await runProxy(
      new Request('http://localhost:3000/dashboard', {
        headers: { cookie: `${SESSION_COOKIE_NAME}=bad.token.val.x.y` },
      })
    );
    expect(res.kind).toBe('respond');
    if (res.kind === 'respond') {
      expect(res.response.status).toBe(307);
      expect(res.response.headers.get('location')).toBe('/login');
      expect(res.response.headers.get('set-cookie')).toContain('Max-Age=0');
    }
  });

  it('passes through for a signed-in user on a protected page', async () => {
    const cookie = await makeValidCookie();
    const res = await runProxy(
      new Request('http://localhost:3000/inbox', {
        headers: { cookie: `${SESSION_COOKIE_NAME}=${cookie}` },
      })
    );
    expect(res).toEqual({ kind: 'continue', clearInvalidCookie: false });
  });

  it('rejects unauthenticated requests to /api/whatsapp/* with 401 but allows /webhook', async () => {
    const blocked = await runProxy(
      new Request('http://localhost:3000/api/whatsapp/send', { method: 'POST' })
    );
    expect(blocked.kind).toBe('respond');
    if (blocked.kind === 'respond') {
      expect(blocked.response.status).toBe(401);
    }

    const webhook = await runProxy(
      new Request('http://localhost:3000/api/whatsapp/webhook', {
        method: 'POST',
      })
    );
    expect(webhook).toEqual({ kind: 'continue', clearInvalidCookie: false });
  });

  it.each(PROTECTED_PATHS)(
    'redirects signed-out visitor from %s to /login',
    async (path) => {
      const res = await runProxy(new Request(`http://localhost:3000${path}`));
      expect(res.kind).toBe('respond');
      if (res.kind === 'respond') {
        expect(res.response.status).toBe(307);
        expect(res.response.headers.get('location')).toBe('/login');
      }
    }
  );

  it('protects every top-level route directory under src/app/(dashboard)/', async () => {
    const dashboardDir = join(process.cwd(), 'src', 'app', '(dashboard)');
    const dirs = readdirSync(dashboardDir, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => `/${d.name}`)
      .sort();

    expect(dirs.length).toBeGreaterThan(0);
    for (const path of dirs) {
      const res = await runProxy(new Request(`http://localhost:3000${path}`));
      expect(res.kind).toBe('respond');
      if (res.kind === 'respond') {
        expect(res.response.status).toBe(307);
        expect(res.response.headers.get('location')).toBe('/login');
      }
    }
  });
});
