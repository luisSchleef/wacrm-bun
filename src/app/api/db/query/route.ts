import { cookies } from 'next/headers';
import { NextResponse } from 'next/server';
import {
  SESSION_COOKIE_NAME,
  sessionCookieOptions,
} from '@/lib/auth/cookie-token';
import { verifySession } from '@/lib/auth/session-store';
import { executeQuerySpec } from '@/lib/db/query-builder';
import type { QuerySpec } from '@/lib/db/types';

export const dynamic = 'force-dynamic';

export async function POST(request: Request) {
  const cookieStore = await cookies();
  const session = await verifySession(
    cookieStore.get(SESSION_COOKIE_NAME)?.value
  );
  if (!session) {
    return NextResponse.json(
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
    return NextResponse.json(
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
    return NextResponse.json(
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

  const response = NextResponse.json(result, {
    status: result.error ? 400 : 200,
    headers: { 'Cache-Control': 'no-store' },
  });

  if (session.refreshedCookie) {
    response.cookies.set(
      SESSION_COOKIE_NAME,
      session.refreshedCookie.value,
      sessionCookieOptions(session.refreshedCookie.expiresAt)
    );
  }

  return response;
}
