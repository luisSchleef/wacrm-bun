import {
  SESSION_COOKIE_NAME,
  sessionCookieOptions,
} from '@/lib/auth/cookie-token';
import { verifySession } from '@/lib/auth/session-store';
import { executeRpcSpec } from '@/lib/db/query-builder';
import type { RpcSpec } from '@/lib/db/types';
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
      { data: null, error: { message: 'Unauthorized', code: '401' } },
      { status: 401 }
    );
  }

  let spec: RpcSpec;
  try {
    spec = (await request.json()) as RpcSpec;
  } catch {
    return Response.json(
      { data: null, error: { message: 'Invalid JSON body' } },
      { status: 400 }
    );
  }

  if (!spec || typeof spec.fn !== 'string') {
    return Response.json(
      { data: null, error: { message: 'Malformed RPC payload' } },
      { status: 400 }
    );
  }

  const result = await executeRpcSpec(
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
