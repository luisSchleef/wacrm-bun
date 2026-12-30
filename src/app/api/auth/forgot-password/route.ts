import { NextResponse } from 'next/server';
import { requestPasswordReset } from '@/lib/auth/session-store';
import { checkRateLimit, getClientIp, RATE_LIMITS } from '@/lib/rate-limit';

export const dynamic = 'force-dynamic';

export async function POST(request: Request) {
  const ip = getClientIp(request);
  const limit = checkRateLimit(`auth-forgot:${ip}`, RATE_LIMITS.publicApi);
  if (!limit.success) {
    return NextResponse.json(
      { error: 'Too many password reset requests. Please try again later.' },
      { status: 429 }
    );
  }

  let body: { email?: string; redirectTo?: string };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return NextResponse.json(
      { error: 'Invalid request body' },
      { status: 400 }
    );
  }

  await requestPasswordReset(
    String(body.email ?? ''),
    typeof body.redirectTo === 'string' ? body.redirectTo : undefined
  );

  return NextResponse.json(
    { ok: true },
    { status: 200, headers: { 'Cache-Control': 'no-store' } }
  );
}
