import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import {
  signSessionCookie,
  verifySessionCookieSignature,
} from './cookie-token';

beforeEach(() => {
  process.env.AUTH_SECRET = 'unit-test-auth-secret-0123456789abcdef';
});

afterEach(() => {
  delete process.env.AUTH_SECRET;
});

describe('session cookie signing', () => {
  it('round-trips a valid signed session cookie', async () => {
    const exp = Math.floor(Date.now() / 1000) + 3600;
    const cookie = await signSessionCookie({
      sessionId: 'sess-123',
      userId: 'user-456',
      exp,
      rawToken: 'tok-789',
    });

    const verified = await verifySessionCookieSignature(cookie);
    expect(verified).toEqual({
      sessionId: 'sess-123',
      userId: 'user-456',
      exp,
      rawToken: 'tok-789',
    });
  });

  it('rejects tampered user ids, tokens, or signatures', async () => {
    const exp = Math.floor(Date.now() / 1000) + 3600;
    const cookie = await signSessionCookie({
      sessionId: 'sess-123',
      userId: 'user-456',
      exp,
      rawToken: 'tok-789',
    });

    const parts = cookie.split('.');
    const tamperedUser = [
      parts[0],
      'other-user',
      parts[2],
      parts[3],
      parts[4],
    ].join('.');
    const tamperedSig = [parts[0], parts[1], parts[2], parts[3], 'AAAA'].join(
      '.'
    );

    expect(await verifySessionCookieSignature(tamperedUser)).toBeNull();
    expect(await verifySessionCookieSignature(tamperedSig)).toBeNull();
  });

  it('rejects expired or malformed cookies', async () => {
    const expired = await signSessionCookie({
      sessionId: 'sess-123',
      userId: 'user-456',
      exp: Math.floor(Date.now() / 1000) - 10,
      rawToken: 'tok-789',
    });

    expect(await verifySessionCookieSignature(expired)).toBeNull();
    expect(await verifySessionCookieSignature('not-a-valid-cookie')).toBeNull();
    expect(await verifySessionCookieSignature(undefined)).toBeNull();
  });
});
