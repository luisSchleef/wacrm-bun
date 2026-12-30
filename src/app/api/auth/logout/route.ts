import { SESSION_COOKIE_NAME } from '@/lib/auth/cookie-token';
import { signOutSession } from '@/lib/auth/session-store';
import {
  getRequestCookie,
  serializeCookie,
  withSetCookies,
} from '@/server/context';

export async function POST(request: Request) {
  let scope: 'global' | 'local' | 'others' = 'local';
  try {
    const body = (await request.json()) as { scope?: string };
    if (
      body.scope === 'global' ||
      body.scope === 'local' ||
      body.scope === 'others'
    ) {
      scope = body.scope;
    }
  } catch {
    // default local
  }

  await signOutSession(getRequestCookie(SESSION_COOKIE_NAME, request), scope);

  const response = Response.json(
    { ok: true },
    { status: 200, headers: { 'Cache-Control': 'no-store' } }
  );

  if (scope !== 'others') {
    return withSetCookies(response, [
      serializeCookie(SESSION_COOKIE_NAME, '', {
        httpOnly: true,
        sameSite: 'lax',
        path: '/',
        maxAge: 0,
      }),
    ]);
  }

  return response;
}
