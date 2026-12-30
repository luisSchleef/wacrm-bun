/**
 * Baseline security headers applied to every HTTP response.
 *
 * Mirrors the exact security posture previously configured in next.config.ts.
 */
export const SECURITY_HEADERS: ReadonlyArray<readonly [string, string]> = [
  ['Strict-Transport-Security', 'max-age=63072000; includeSubDomains; preload'],
  ['X-Content-Type-Options', 'nosniff'],
  ['X-Frame-Options', 'DENY'],
  ['Referrer-Policy', 'strict-origin-when-cross-origin'],
  [
    'Permissions-Policy',
    'camera=(), microphone=(self), geolocation=(), payment=(), usb=()',
  ],
  [
    'Content-Security-Policy-Report-Only',
    [
      "default-src 'self'",
      "script-src 'self' 'unsafe-inline' 'unsafe-eval'",
      "style-src 'self' 'unsafe-inline'",
      "img-src 'self' data: blob: https:",
      "media-src 'self' blob:",
      "font-src 'self' data:",
      "connect-src 'self'",
      "frame-ancestors 'none'",
      "base-uri 'self'",
      "form-action 'self'",
    ].join('; '),
  ],
];

/**
 * Default Cache-Control policy for a request pathname when the handler did
 * not already specify one:
 * - `/api/*`: `no-store` (per-user API responses must never be shared)
 * - `/assets/*`: `public, max-age=31536000, immutable` (content-hashed bundles)
 * - everything else (HTML pages, SPA routes, redirects): `private, no-store`
 */
export function defaultCacheControl(pathname: string): string {
  if (pathname.startsWith('/api/')) {
    return 'no-store';
  }
  if (pathname.startsWith('/assets/')) {
    return 'public, max-age=31536000, immutable';
  }
  return 'private, no-store';
}

/**
 * Attach baseline security headers and default Cache-Control to a Response
 * without clobbering route-specific overrides (such as `Referrer-Policy: no-referrer`
 * on `/join/*` and `/api/media/*`, or `Cache-Control: no-cache, no-transform`
 * on `/api/realtime`).
 */
export function applySecurityAndCacheHeaders(
  pathname: string,
  response: Response
): Response {
  const headers = new Headers(response.headers);

  if (pathname.startsWith('/api/') && pathname !== '/api/realtime') {
    // Enforce no-store on every API response (including private media
    // streams), matching the prior next.config.ts /api/:path* header rule.
    headers.set('Cache-Control', 'no-store');
  } else if (!headers.has('Cache-Control')) {
    headers.set('Cache-Control', defaultCacheControl(pathname));
  }

  // `/join/*` carries plaintext invite tokens in the URL path.
  if (pathname.startsWith('/join/') && !headers.has('Referrer-Policy')) {
    headers.set('Referrer-Policy', 'no-referrer');
  }

  for (const [key, value] of SECURITY_HEADERS) {
    if (!headers.has(key)) {
      headers.set(key, value);
    }
  }

  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}
