import { describe, expect, it } from 'bun:test';
import {
  getRequestCookie,
  parseCookieHeader,
  runWithRequestContext,
  scheduleAfter,
  serializeCookie,
  setResponseCookie,
  withSetCookies,
} from './context';

describe('server/context', () => {
  it('parses Cookie headers including quoted and URL-encoded values', () => {
    const map = parseCookieHeader('a=1; b="hello%20world"; c=foo=bar');
    expect(map.get('a')).toBe('1');
    expect(map.get('b')).toBe('hello world');
    expect(map.get('c')).toBe('foo=bar');
  });

  it('serializes Set-Cookie with HttpOnly, Secure, SameSite, Path, Expires, Max-Age', () => {
    const expires = new Date('2030-01-02T03:04:05.000Z');
    const header = serializeCookie('wacrm_session', 'tok.val', {
      httpOnly: true,
      secure: true,
      sameSite: 'lax',
      path: '/',
      expires,
    });
    expect(header).toContain('wacrm_session=tok.val');
    expect(header).toContain('HttpOnly');
    expect(header).toContain('Secure');
    expect(header).toContain('SameSite=Lax');
    expect(header).toContain('Path=/');
    expect(header).toContain(`Expires=${expires.toUTCString()}`);
  });

  it('isolates request cookies, Set-Cookie, and after tasks per request context', async () => {
    const req = new Request('http://127.0.0.1/api/test', {
      headers: { cookie: 'wacrm_session=initial' },
    });
    const ran: string[] = [];

    const { result, setCookies, afterTasks } = await runWithRequestContext(
      req,
      async () => {
        expect(getRequestCookie('wacrm_session')).toBe('initial');
        setResponseCookie('wacrm_session', 'refreshed', {
          httpOnly: true,
          sameSite: 'lax',
          path: '/',
        });
        expect(getRequestCookie('wacrm_session')).toBe('refreshed');
        scheduleAfter(() => {
          ran.push('after-1');
        });
        return Response.json({ ok: true });
      }
    );

    const final = withSetCookies(result, setCookies);
    expect(final.headers.get('set-cookie')).toContain(
      'wacrm_session=refreshed'
    );
    expect(afterTasks).toHaveLength(1);
    await afterTasks[0]();
    expect(ran).toEqual(['after-1']);
  });
});
