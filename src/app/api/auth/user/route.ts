import { SESSION_COOKIE_NAME } from '@/lib/auth/cookie-token';
import { updateAuthUser, verifySession } from '@/lib/auth/session-store';
import { getRequestCookie } from '@/server/context';

export async function PATCH(request: Request) {
  const session = await verifySession(
    getRequestCookie(SESSION_COOKIE_NAME, request)
  );
  if (!session) {
    return Response.json({ error: 'Unauthorized' }, { status: 401 });
  }

  let body: {
    email?: string;
    password?: string;
    data?: Record<string, unknown>;
  };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return Response.json({ error: 'Invalid request body' }, { status: 400 });
  }

  const res = await updateAuthUser(session.user.id, session.sessionId, {
    email: typeof body.email === 'string' ? body.email : undefined,
    password: typeof body.password === 'string' ? body.password : undefined,
    data:
      body.data && typeof body.data === 'object'
        ? (body.data as Record<string, unknown>)
        : undefined,
  });

  if (res.error || !res.user) {
    return Response.json(
      { error: res.error?.message || 'Failed to update user' },
      { status: 400 }
    );
  }

  return Response.json(
    { user: res.user },
    { status: 200, headers: { 'Cache-Control': 'no-store' } }
  );
}
