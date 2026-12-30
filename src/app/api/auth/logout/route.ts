import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { SESSION_COOKIE_NAME } from "@/lib/auth/cookie-token";
import { signOutSession } from "@/lib/auth/session-store";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  let scope: "global" | "local" | "others" = "local";
  try {
    const body = (await request.json()) as { scope?: string };
    if (
      body.scope === "global" ||
      body.scope === "local" ||
      body.scope === "others"
    ) {
      scope = body.scope;
    }
  } catch {
    // default local
  }

  const cookieStore = await cookies();
  await signOutSession(cookieStore.get(SESSION_COOKIE_NAME)?.value, scope);

  const response = NextResponse.json(
    { ok: true },
    { status: 200, headers: { "Cache-Control": "no-store" } },
  );

  if (scope !== "others") {
    response.cookies.set(SESSION_COOKIE_NAME, "", {
      httpOnly: true,
      sameSite: "lax",
      path: "/",
      maxAge: 0,
    });
  }

  return response;
}
