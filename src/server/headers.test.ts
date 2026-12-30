import { describe, expect, it } from 'bun:test';
import { applySecurityAndCacheHeaders, SECURITY_HEADERS } from './headers';

describe('server/headers', () => {
  it.each([
    '/',
    '/login',
    '/signup',
    '/dashboard',
    '/inbox/123',
    '/settings/team',
    '/join/abc',
  ])('keeps %s out of shared caches with private, no-store', (path) => {
    const res = applySecurityAndCacheHeaders(path, new Response('ok'));
    expect(res.headers.get('cache-control')).toBe('private, no-store');
    for (const [k, v] of SECURITY_HEADERS) {
      if (k === 'Referrer-Policy' && path.startsWith('/join/')) {
        expect(res.headers.get(k)).toBe('no-referrer');
      } else {
        expect(res.headers.get(k)).toBe(v);
      }
    }
  });

  it('sets no-store on /api/* and preserves route-specific overrides', () => {
    const apiRes = applySecurityAndCacheHeaders(
      '/api/health',
      Response.json({ status: 'ok' })
    );
    expect(apiRes.headers.get('cache-control')).toBe('no-store');

    const sseRes = applySecurityAndCacheHeaders(
      '/api/realtime',
      new Response('', {
        headers: { 'Cache-Control': 'no-cache, no-transform' },
      })
    );
    expect(sseRes.headers.get('cache-control')).toBe('no-cache, no-transform');

    const mediaRes = applySecurityAndCacheHeaders(
      '/api/media/chat-media/a/b.png',
      new Response('', {
        headers: {
          'Cache-Control': 'private, max-age=120',
          'Referrer-Policy': 'no-referrer',
        },
      })
    );
    expect(mediaRes.headers.get('cache-control')).toBe('private, max-age=120');
    expect(mediaRes.headers.get('referrer-policy')).toBe('no-referrer');
  });

  it('applies immutable caching to hashed /assets/* bundles', () => {
    const res = applySecurityAndCacheHeaders(
      '/assets/app-abc123.js',
      new Response('')
    );
    expect(res.headers.get('cache-control')).toBe(
      'public, max-age=31536000, immutable'
    );
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
  });
});
