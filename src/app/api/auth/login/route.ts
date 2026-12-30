import { NextResponse } from 'next/server';
import {
  SESSION_COOKIE_NAME,
  sessionCookieOptions,
} from '@/lib/auth/cookie-token';
import { signInWithPassword } from '@/lib/auth/session-store';
import { checkRateLimit, getClientIp, RATE_LIMITS } from '@/lib/rate-limit';

export const dynamic = 'force-dynamic';

export async function POST(request: Request) {
  const ip = getClientIp(request);
  const limit = checkRateLimit(`auth-login:${ip}`, RATE_LIMITS.publicApi);
  if (!limit.success) {
    return NextResponse.json(
      { error: 'Too many login attempts. Please try again shortly.' },
      { status: 429 }
    );
  }

  let body: { email?: string; password?: string };
  try {
    body = (await request.json()) as { email?: string; password?: string };
  } catch {
    return NextResponse.json(
      { error: 'Invalid request body' },
      { status: 400 }
    );
  }

  const result = await signInWithPassword({
    email: String(body.email ?? ''),
    password: String(body.password ?? ''),
    userAgent: request.headers.get('user-agent'),
    ip,
  });

  if (result.error || !result.user) {
    return NextResponse.json(
      { error: result.error?.message || 'Invalid login credentials' },
      { status: 401 }
    );
  }

  const response = NextResponse.json(
    {
      user: result.user,
      expires_at: Math.floor(result.expiresAt.getTime() / 1000),
    },
    { status: 200, headers: { 'Cache-Control': 'no-store' } }
  );
  response.cookies.set(
    SESSION_COOKIE_NAME,
    result.cookieValue,
    sessionCookieOptions(result.expiresAt)
  );
  return response;
}
