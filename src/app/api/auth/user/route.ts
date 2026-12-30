import { cookies } from 'next/headers';
import { NextResponse } from 'next/server';
import { SESSION_COOKIE_NAME } from '@/lib/auth/cookie-token';
import { updateAuthUser, verifySession } from '@/lib/auth/session-store';

export const dynamic = 'force-dynamic';

export async function PATCH(request: Request) {
  const cookieStore = await cookies();
  const session = await verifySession(
    cookieStore.get(SESSION_COOKIE_NAME)?.value
  );
  if (!session) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  let body: {
    email?: string;
    password?: string;
    data?: Record<string, unknown>;
  };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return NextResponse.json(
      { error: 'Invalid request body' },
      { status: 400 }
    );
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
    return NextResponse.json(
      { error: res.error?.message || 'Failed to update user' },
      { status: 400 }
    );
  }

  return NextResponse.json(
    { user: res.user },
    { status: 200, headers: { 'Cache-Control': 'no-store' } }
  );
}
