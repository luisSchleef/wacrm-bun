import {
  SESSION_COOKIE_NAME,
  sessionCookieOptions,
} from '@/lib/auth/cookie-token';
import { signUpUser } from '@/lib/auth/session-store';
import { checkRateLimit, getClientIp, RATE_LIMITS } from '@/lib/rate-limit';
import { serializeCookie, withSetCookies } from '@/server/context';

export async function POST(request: Request) {
  const ip = getClientIp(request);
  const limit = checkRateLimit(`auth-signup:${ip}`, RATE_LIMITS.publicApi);
  if (!limit.success) {
    return Response.json(
      { error: 'Too many sign-up attempts. Please try again shortly.' },
      { status: 429 }
    );
  }

  let body: {
    email?: string;
    password?: string;
    fullName?: string;
    emailRedirectTo?: string;
  };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return Response.json({ error: 'Invalid request body' }, { status: 400 });
  }

  const result = await signUpUser({
    email: String(body.email ?? ''),
    password: String(body.password ?? ''),
    fullName: typeof body.fullName === 'string' ? body.fullName : undefined,
    emailRedirectTo:
      typeof body.emailRedirectTo === 'string'
        ? body.emailRedirectTo
        : undefined,
    userAgent: request.headers.get('user-agent'),
    ip,
  });

  if (result.error || !result.user) {
    return Response.json(
      { error: result.error?.message || 'Unable to create account' },
      { status: 400 }
    );
  }

  const response = Response.json(
    {
      user: result.user,
      expires_at: result.expiresAt
        ? Math.floor(result.expiresAt.getTime() / 1000)
        : undefined,
    },
    { status: 201, headers: { 'Cache-Control': 'no-store' } }
  );

  if (result.cookieValue && result.expiresAt) {
    return withSetCookies(response, [
      serializeCookie(
        SESSION_COOKIE_NAME,
        result.cookieValue,
        sessionCookieOptions(result.expiresAt)
      ),
    ]);
  }

  return response;
}
