import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import {
  SESSION_COOKIE_NAME,
  sessionCookieOptions,
} from "@/lib/auth/cookie-token";
import { verifySession } from "@/lib/auth/session-store";
import { executeRpcSpec } from "@/lib/db/query-builder";
import type { RpcSpec } from "@/lib/db/types";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const cookieStore = await cookies();
  const session = await verifySession(
    cookieStore.get(SESSION_COOKIE_NAME)?.value,
  );
  if (!session) {
    return NextResponse.json(
      { data: null, error: { message: "Unauthorized", code: "401" } },
      { status: 401 },
    );
  }

  let spec: RpcSpec;
  try {
    spec = (await request.json()) as RpcSpec;
  } catch {
    return NextResponse.json(
      { data: null, error: { message: "Invalid JSON body" } },
      { status: 400 },
    );
  }

  if (!spec || typeof spec.fn !== "string") {
    return NextResponse.json(
      { data: null, error: { message: "Malformed RPC payload" } },
      { status: 400 },
    );
  }

  const result = await executeRpcSpec(
    { role: "authenticated", userId: session.user.id },
    spec,
    true,
  );

  const response = NextResponse.json(result, {
    status: result.error ? 400 : 200,
    headers: { "Cache-Control": "no-store" },
  });

  if (session.refreshedCookie) {
    response.cookies.set(
      SESSION_COOKIE_NAME,
      session.refreshedCookie.value,
      sessionCookieOptions(session.refreshedCookie.expiresAt),
    );
  }

  return response;
}
