import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import {
  SESSION_COOKIE_NAME,
  sessionCookieOptions,
} from "@/lib/auth/cookie-token";
import { verifySession } from "@/lib/auth/session-store";

export const dynamic = "force-dynamic";

export async function GET() {
  const cookieStore = await cookies();
  const session = await verifySession(
    cookieStore.get(SESSION_COOKIE_NAME)?.value,
  );

  if (!session) {
    return NextResponse.json(
      { user: null },
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  }

  const response = NextResponse.json(
    { user: session.user, expires_at: session.expiresAt },
    { status: 200, headers: { "Cache-Control": "no-store" } },
  );

  if (session.refreshedCookie) {
    response.cookies.set(
      SESSION_COOKIE_NAME,
      session.refreshedCookie.value,
      sessionCookieOptions(session.refreshedCookie.expiresAt),
    );
  }

  return response;
}
