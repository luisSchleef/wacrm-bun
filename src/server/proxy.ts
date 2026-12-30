import {
  SESSION_COOKIE_NAME,
  verifySessionCookieSignature,
} from '@/lib/auth/cookie-token';
import { getRequestCookie, serializeCookie } from './context';

/**
 * Top-level dashboard paths that require a valid signed session cookie.
 * Unauthenticated visitors are redirected to `/login`.
 */
export const PROTECTED_PATHS = [
  '/dashboard',
  '/inbox',
  '/contacts',
  '/pipelines',
  '/broadcasts',
  '/automations',
  '/flows',
  '/agents',
  '/notifications',
  '/settings',
] as const;

const AUTH_REDIRECT_PATHS = new Set(['/login', '/signup', '/forgot-password']);

const STATIC_SKIP_RE =
  /^(\/assets\/|\/opus\/|\/favicon\.ico$|\/icon$|.*\.(?:svg|png|jpg|jpeg|gif|webp|ico|woff2?)$)/i;

const CLEAR_SESSION_COOKIE = serializeCookie(SESSION_COOKIE_NAME, '', {
  httpOnly: true,
  sameSite: 'lax',
  path: '/',
  maxAge: 0,
});

export type ProxyOutcome =
  | { kind: 'respond'; response: Response }
  | { kind: 'continue'; clearInvalidCookie: boolean };

function relativeRedirect(location: string, clearCookie: boolean): Response {
  const headers = new Headers({
    Location: location,
    'Cache-Control': 'no-store',
  });
  if (clearCookie) {
    headers.append('Set-Cookie', CLEAR_SESSION_COOKIE);
  }
  return new Response(null, { status: 307, headers });
}

/**
 * Request gate that enforces signed-cookie redirects and API guards before
 * routing to handlers or the SPA shell.
 */
export async function runProxy(request: Request): Promise<ProxyOutcome> {
  const url = new URL(request.url);
  const { pathname, searchParams } = url;

  if (STATIC_SKIP_RE.test(pathname)) {
    return { kind: 'continue', clearInvalidCookie: false };
  }

  const rawCookie = getRequestCookie(SESSION_COOKIE_NAME, request);
  const session = await verifySessionCookieSignature(rawCookie);
  const user = session ? { id: session.userId } : null;
  const shouldClearCookie = Boolean(rawCookie && !session);

  // Root `/` always redirects to `/dashboard` (or `/login` if signed out).
  if (pathname === '/') {
    return {
      kind: 'respond',
      response: relativeRedirect(
        user ? '/dashboard' : '/login',
        shouldClearCookie
      ),
    };
  }

  // Auth pages: redirect signed-in users to dashboard, or to `/join/<token>`
  // when carrying an invite token.
  if (user && AUTH_REDIRECT_PATHS.has(pathname)) {
    const inviteToken = searchParams.get('invite');
    if (inviteToken && (pathname === '/login' || pathname === '/signup')) {
      return {
        kind: 'respond',
        response: relativeRedirect(
          `/join/${encodeURIComponent(inviteToken)}`,
          shouldClearCookie
        ),
      };
    }
    return {
      kind: 'respond',
      response: relativeRedirect('/dashboard', shouldClearCookie),
    };
  }

  // Protected dashboard pages: redirect signed-out visitors to `/login`.
  if (
    !user &&
    PROTECTED_PATHS.some(
      (path) => pathname === path || pathname.startsWith(`${path}/`)
    )
  ) {
    return {
      kind: 'respond',
      response: relativeRedirect('/login', shouldClearCookie),
    };
  }

  // WhatsApp API routes require auth (except inbound Meta webhooks).
  if (
    !user &&
    pathname.startsWith('/api/whatsapp/') &&
    !pathname.includes('/webhook')
  ) {
    const headers = new Headers({
      'Content-Type': 'application/json',
      'Cache-Control': 'no-store',
    });
    if (shouldClearCookie) {
      headers.append('Set-Cookie', CLEAR_SESSION_COOKIE);
    }
    return {
      kind: 'respond',
      response: new Response(JSON.stringify({ error: 'Unauthorized' }), {
        status: 401,
        headers,
      }),
    };
  }

  return { kind: 'continue', clearInvalidCookie: shouldClearCookie };
}

export { CLEAR_SESSION_COOKIE };
