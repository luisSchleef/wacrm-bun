import {
  SESSION_COOKIE_NAME,
  sessionCookieOptions,
} from '@/lib/auth/cookie-token';
import { verifySession } from '@/lib/auth/session-store';
import { executeQuerySpec } from '@/lib/db/query-builder';
import type { QuerySpec } from '@/lib/db/types';
import {
  getRequestCookie,
  serializeCookie,
  withSetCookies,
} from '@/server/context';

export async function POST(request: Request) {
  const session = await verifySession(
    getRequestCookie(SESSION_COOKIE_NAME, request)
  );
  if (!session) {
    return Response.json(
      {
        data: null,
        error: { message: 'Unauthorized', code: '401' },
        count: null,
      },
      { status: 401 }
    );
  }

  let spec: QuerySpec;
  try {
    spec = (await request.json()) as QuerySpec;
  } catch {
    return Response.json(
      { data: null, error: { message: 'Invalid JSON body' }, count: null },
      { status: 400 }
    );
  }

  if (
    !spec ||
    typeof spec.table !== 'string' ||
    !Array.isArray(spec.filters) ||
    !Array.isArray(spec.orders)
  ) {
    return Response.json(
      {
        data: null,
        error: { message: 'Malformed query payload' },
        count: null,
      },
      { status: 400 }
    );
  }

  const result = await executeQuerySpec(
    { role: 'authenticated', userId: session.user.id },
    spec,
    true
  );

  const response = Response.json(result, {
    status: result.error ? 400 : 200,
    headers: { 'Cache-Control': 'no-store' },
  });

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
