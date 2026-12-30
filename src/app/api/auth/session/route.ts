import {
  SESSION_COOKIE_NAME,
  sessionCookieOptions,
} from '@/lib/auth/cookie-token';
import { verifySession } from '@/lib/auth/session-store';
import {
  getRequestCookie,
  serializeCookie,
  withSetCookies,
} from '@/server/context';

export async function GET(request?: Request) {
  const session = await verifySession(
    getRequestCookie(SESSION_COOKIE_NAME, request)
  );

  if (!session) {
    return Response.json(
      { user: null },
      { status: 200, headers: { 'Cache-Control': 'no-store' } }
    );
  }

  const response = Response.json(
    { user: session.user, expires_at: session.expiresAt },
    { status: 200, headers: { 'Cache-Control': 'no-store' } }
  );

  if (session.refreshedCookie) {
    return withSetCookies(response, [
      serializeCookie(
        SESSION_COOKIE_NAME,
        session.refreshedCookie.value,
        sessionCookieOptions(session.refreshedCookie.expiresAt)
      ),
    ]);
  }

  return response;
}
