import { createHash, randomBytes } from "node:crypto";
import { getSqlPool, toDbError } from "@/lib/db/sql";
import type { AuthUser, DbError, EmailOtpType } from "@/lib/db/types";
import {
  SESSION_TTL_SECONDS,
  signSessionCookie,
  verifySessionCookieSignature,
} from "./cookie-token";

const TOKEN_TTL_SECONDS = 60 * 60; // 1 hour for recovery/verification links
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

interface UserRow {
  id: string;
  email: string;
  encrypted_password: string;
  email_confirmed_at: Date | string | null;
  raw_user_meta_data: Record<string, unknown> | string | null;
  raw_app_meta_data: Record<string, unknown> | string | null;
  created_at: Date | string;
  updated_at: Date | string;
}

function sha256Hex(raw: string): string {
  return createHash("sha256").update(raw).digest("hex");
}

function toIso(val: Date | string | null | undefined): string | null {
  if (!val) return null;
  return val instanceof Date ? val.toISOString() : val;
}

function parseJsonObj(
  val: Record<string, unknown> | string | null | undefined,
): Record<string, unknown> {
  if (!val) return {};
  if (typeof val === "string") {
    try {
      const parsed = JSON.parse(val);
      return parsed && typeof parsed === "object" ? parsed : {};
    } catch {
      return {};
    }
  }
  return val;
}

function rowToAuthUser(row: UserRow): AuthUser {
  return {
    id: row.id,
    email: row.email,
    email_confirmed_at: toIso(row.email_confirmed_at),
    created_at: toIso(row.created_at) ?? undefined,
    updated_at: toIso(row.updated_at) ?? undefined,
    user_metadata: parseJsonObj(row.raw_user_meta_data),
    app_metadata: parseJsonObj(row.raw_app_meta_data),
  };
}

export async function createSessionForUser(
  userId: string,
  meta?: { userAgent?: string | null; ip?: string | null },
): Promise<{ cookieValue: string; expiresAt: Date; sessionId: string }> {
  const sql = getSqlPool();
  const rawToken = randomBytes(32).toString("base64url");
  const tokenHash = sha256Hex(rawToken);
  const expiresAt = new Date(Date.now() + SESSION_TTL_SECONDS * 1000);
  const exp = Math.floor(expiresAt.getTime() / 1000);

  const rows = (await sql.unsafe(
    `INSERT INTO auth.sessions (user_id, token_hash, expires_at, user_agent, ip)
     VALUES ($1::uuid, $2, $3::timestamptz, $4, $5)
     RETURNING id`,
    [
      userId,
      tokenHash,
      expiresAt.toISOString(),
      meta?.userAgent ?? null,
      meta?.ip ?? null,
    ],
  )) as Array<{ id: string }>;

  const sessionId = rows[0].id;
  const cookieValue = await signSessionCookie({
    sessionId,
    userId,
    exp,
    rawToken,
  });

  return { cookieValue, expiresAt, sessionId };
}

export interface VerifiedSession {
  user: AuthUser;
  sessionId: string;
  expiresAt: number;
  refreshedCookie?: { value: string; expiresAt: Date };
}

export async function verifySession(
  cookieValue: string | undefined | null,
): Promise<VerifiedSession | null> {
  const parsed = await verifySessionCookieSignature(cookieValue);
  if (!parsed) return null;

  const sql = getSqlPool();
  const tokenHash = sha256Hex(parsed.rawToken);

  const rows = (await sql.unsafe(
    `SELECT s.id AS session_id, s.expires_at,
            u.id, u.email, u.encrypted_password, u.email_confirmed_at,
            u.raw_user_meta_data, u.raw_app_meta_data, u.created_at, u.updated_at
     FROM auth.sessions s
     JOIN auth.users u ON u.id = s.user_id
     WHERE s.id = $1::uuid
       AND s.user_id = $2::uuid
       AND s.token_hash = $3
       AND s.expires_at > NOW()
     LIMIT 1`,
    [parsed.sessionId, parsed.userId, tokenHash],
  )) as Array<UserRow & { session_id: string; expires_at: Date | string }>;

  const row = rows[0];
  if (!row) return null;

  const expDate =
    row.expires_at instanceof Date ? row.expires_at : new Date(row.expires_at);
  const nowMs = Date.now();
  const halfLifeMs = (SESSION_TTL_SECONDS * 1000) / 2;

  let refreshedCookie: { value: string; expiresAt: Date } | undefined;
  let expiresAtSec = Math.floor(expDate.getTime() / 1000);

  // Sliding refresh when past half-life.
  if (expDate.getTime() - nowMs < halfLifeMs) {
    const newExpiresAt = new Date(nowMs + SESSION_TTL_SECONDS * 1000);
    expiresAtSec = Math.floor(newExpiresAt.getTime() / 1000);
    await sql.unsafe(
      `UPDATE auth.sessions SET expires_at = $1::timestamptz, updated_at = NOW() WHERE id = $2::uuid`,
      [newExpiresAt.toISOString(), row.session_id],
    );
    const signed = await signSessionCookie({
      sessionId: row.session_id,
      userId: row.id,
      exp: expiresAtSec,
      rawToken: parsed.rawToken,
    });
    refreshedCookie = { value: signed, expiresAt: newExpiresAt };
  }

  return {
    user: rowToAuthUser(row),
    sessionId: row.session_id,
    expiresAt: expiresAtSec,
    refreshedCookie,
  };
}

export async function signUpUser(params: {
  email: string;
  password: string;
  fullName?: string;
  emailRedirectTo?: string;
  userAgent?: string | null;
  ip?: string | null;
}): Promise<
  | {
      user: AuthUser;
      cookieValue?: string;
      expiresAt?: Date;
      verificationToken?: string;
      error: null;
    }
  | { user: null; error: DbError }
> {
  const email = params.email.trim().toLowerCase();
  if (!EMAIL_RE.test(email)) {
    return { user: null, error: { message: "Invalid email address" } };
  }
  if (!params.password || params.password.length < 6) {
    return {
      user: null,
      error: { message: "Password must be at least 6 characters" },
    };
  }

  const sql = getSqlPool();
  const requireConfirmation =
    process.env.AUTH_REQUIRE_EMAIL_CONFIRMATION === "true";

  try {
    const existing = (await sql.unsafe(
      "SELECT id FROM auth.users WHERE lower(email) = $1 LIMIT 1",
      [email],
    )) as Array<{ id: string }>;
    if (existing.length > 0) {
      return {
        user: null,
        error: { message: "An account with this email already exists" },
      };
    }

    const passwordHash = await Bun.password.hash(params.password, {
      algorithm: "argon2id",
    });
    const metadata = params.fullName ? { full_name: params.fullName.trim() } : {};

    // Inserting into auth.users fires the `on_auth_user_created` trigger
    // (migration 017), atomically provisioning `accounts` and `profiles`.
    const rows = (await sql.unsafe(
      `INSERT INTO auth.users (email, encrypted_password, email_confirmed_at, raw_user_meta_data)
       VALUES ($1, $2, $3::timestamptz, $4::text::jsonb)
       RETURNING id, email, encrypted_password, email_confirmed_at,
                 raw_user_meta_data, raw_app_meta_data, created_at, updated_at`,
      [
        email,
        passwordHash,
        requireConfirmation ? null : new Date().toISOString(),
        JSON.stringify(metadata),
      ],
    )) as UserRow[];

    const user = rowToAuthUser(rows[0]);

    if (requireConfirmation) {
      const token = await issueAuthToken(user.id, "signup", email);
      await dispatchAuthEmail({
        type: "signup",
        to: email,
        token,
        redirectTo: params.emailRedirectTo,
      });
      return { user, verificationToken: token, error: null };
    }

    const session = await createSessionForUser(user.id, {
      userAgent: params.userAgent,
      ip: params.ip,
    });
    return {
      user,
      cookieValue: session.cookieValue,
      expiresAt: session.expiresAt,
      error: null,
    };
  } catch (err) {
    return { user: null, error: toDbError(err) };
  }
}

export async function signInWithPassword(params: {
  email: string;
  password: string;
  userAgent?: string | null;
  ip?: string | null;
}): Promise<
  | { user: AuthUser; cookieValue: string; expiresAt: Date; error: null }
  | { user: null; error: DbError }
> {
  const email = params.email.trim().toLowerCase();
  if (!email || !params.password) {
    return { user: null, error: { message: "Invalid login credentials" } };
  }

  const sql = getSqlPool();
  try {
    const rows = (await sql.unsafe(
      `SELECT id, email, encrypted_password, email_confirmed_at,
              raw_user_meta_data, raw_app_meta_data, created_at, updated_at
       FROM auth.users
       WHERE lower(email) = $1
       LIMIT 1`,
      [email],
    )) as UserRow[];

    const row = rows[0];
    if (!row || !row.encrypted_password) {
      return { user: null, error: { message: "Invalid login credentials" } };
    }

    const valid = await Bun.password.verify(
      params.password,
      row.encrypted_password,
    );
    if (!valid) {
      return { user: null, error: { message: "Invalid login credentials" } };
    }

    if (
      process.env.AUTH_REQUIRE_EMAIL_CONFIRMATION === "true" &&
      !row.email_confirmed_at
    ) {
      return { user: null, error: { message: "Email not confirmed" } };
    }

    // Transparently upgrade migrated Supabase bcrypt hashes ($2a$/$2b$/$2y$)
    // to argon2id on successful login.
    if (row.encrypted_password.startsWith("$2")) {
      const upgraded = await Bun.password.hash(params.password, {
        algorithm: "argon2id",
      });
      await sql.unsafe(
        "UPDATE auth.users SET encrypted_password = $1, updated_at = NOW() WHERE id = $2::uuid",
        [upgraded, row.id],
      );
    }

    const session = await createSessionForUser(row.id, {
      userAgent: params.userAgent,
      ip: params.ip,
    });

    return {
      user: rowToAuthUser(row),
      cookieValue: session.cookieValue,
      expiresAt: session.expiresAt,
      error: null,
    };
  } catch (err) {
    return { user: null, error: toDbError(err) };
  }
}

export async function signOutSession(
  cookieValue: string | undefined | null,
  scope: "global" | "local" | "others" = "local",
): Promise<void> {
  const parsed = await verifySessionCookieSignature(cookieValue);
  if (!parsed) return;

  const sql = getSqlPool();
  const tokenHash = sha256Hex(parsed.rawToken);

  if (scope === "global") {
    await sql.unsafe("DELETE FROM auth.sessions WHERE user_id = $1::uuid", [
      parsed.userId,
    ]);
  } else if (scope === "others") {
    await sql.unsafe(
      "DELETE FROM auth.sessions WHERE user_id = $1::uuid AND id <> $2::uuid",
      [parsed.userId, parsed.sessionId],
    );
  } else {
    await sql.unsafe(
      "DELETE FROM auth.sessions WHERE id = $1::uuid AND token_hash = $2",
      [parsed.sessionId, tokenHash],
    );
  }
}

export async function updateAuthUser(
  userId: string,
  currentSessionId: string,
  attrs: {
    email?: string;
    password?: string;
    data?: Record<string, unknown>;
  },
): Promise<{ user: AuthUser | null; error: DbError | null }> {
  const sql = getSqlPool();
  try {
    const sets: string[] = ["updated_at = NOW()"];
    const params: unknown[] = [];

    if (attrs.password !== undefined) {
      if (attrs.password.length < 6) {
        return {
          user: null,
          error: { message: "Password must be at least 6 characters" },
        };
      }
      const hash = await Bun.password.hash(attrs.password, {
        algorithm: "argon2id",
      });
      params.push(hash);
      sets.push(`encrypted_password = $${params.length}`);
    }

    let nextEmail: string | null = null;
    if (attrs.email !== undefined) {
      const normalized = attrs.email.trim().toLowerCase();
      if (!EMAIL_RE.test(normalized)) {
        return { user: null, error: { message: "Invalid email address" } };
      }
      const conflict = (await sql.unsafe(
        "SELECT id FROM auth.users WHERE lower(email) = $1 AND id <> $2::uuid LIMIT 1",
        [normalized, userId],
      )) as Array<{ id: string }>;
      if (conflict.length > 0) {
        return {
          user: null,
          error: { message: "Email address is already in use" },
        };
      }
      nextEmail = normalized;
      params.push(normalized);
      sets.push(`email = $${params.length}`);
    }

    if (attrs.data !== undefined) {
      params.push(JSON.stringify(attrs.data));
      sets.push(
        `raw_user_meta_data = COALESCE(raw_user_meta_data, '{}'::jsonb) || $${params.length}::text::jsonb`,
      );
    }

    params.push(userId);
    const rows = (await sql.unsafe(
      `UPDATE auth.users
       SET ${sets.join(", ")}
       WHERE id = $${params.length}::uuid
       RETURNING id, email, encrypted_password, email_confirmed_at,
                 raw_user_meta_data, raw_app_meta_data, created_at, updated_at`,
      params,
    )) as UserRow[];

    if (!rows[0]) {
      return { user: null, error: { message: "User not found" } };
    }

    if (nextEmail) {
      await sql.unsafe(
        "UPDATE public.profiles SET email = $1, updated_at = NOW() WHERE user_id = $2::uuid",
        [nextEmail, userId],
      );
    }

    // Revoke other sessions when password changes.
    if (attrs.password !== undefined) {
      await sql.unsafe(
        "DELETE FROM auth.sessions WHERE user_id = $1::uuid AND id <> $2::uuid",
        [userId, currentSessionId],
      );
    }

    return { user: rowToAuthUser(rows[0]), error: null };
  } catch (err) {
    return { user: null, error: toDbError(err) };
  }
}

export async function issueAuthToken(
  userId: string,
  tokenType: "signup" | "recovery" | "email_change" | "magiclink" | "invite",
  targetEmail?: string,
): Promise<string> {
  const sql = getSqlPool();
  const rawToken = randomBytes(32).toString("base64url");
  const tokenHash = sha256Hex(rawToken);
  const expiresAt = new Date(Date.now() + TOKEN_TTL_SECONDS * 1000);

  await sql.unsafe(
    `INSERT INTO auth.tokens (user_id, token_hash, token_type, target_email, expires_at)
     VALUES ($1::uuid, $2, $3, $4, $5::timestamptz)`,
    [userId, tokenHash, tokenType, targetEmail ?? null, expiresAt.toISOString()],
  );

  return rawToken;
}

export async function requestPasswordReset(
  email: string,
  redirectTo?: string,
): Promise<{ ok: true }> {
  const normalized = email.trim().toLowerCase();
  if (!EMAIL_RE.test(normalized)) {
    return { ok: true };
  }

  const sql = getSqlPool();
  const rows = (await sql.unsafe(
    "SELECT id, email FROM auth.users WHERE lower(email) = $1 LIMIT 1",
    [normalized],
  )) as Array<{ id: string; email: string }>;

  const user = rows[0];
  if (!user) {
    // Never leak whether an account exists.
    return { ok: true };
  }

  const token = await issueAuthToken(user.id, "recovery", user.email);
  await dispatchAuthEmail({
    type: "recovery",
    to: user.email,
    token,
    redirectTo,
  });
  return { ok: true };
}

export async function consumeAuthToken(params: {
  token: string;
  type?: EmailOtpType;
  userAgent?: string | null;
  ip?: string | null;
}): Promise<
  | { user: AuthUser; cookieValue: string; expiresAt: Date; error: null }
  | { user: null; error: DbError }
> {
  const sql = getSqlPool();
  const tokenHash = sha256Hex(params.token);
  const mappedType =
    params.type === "email" ? "magiclink" : params.type ?? null;

  try {
    const rows = (await sql.unsafe(
      `UPDATE auth.tokens
       SET consumed_at = NOW()
       WHERE token_hash = $1
         AND consumed_at IS NULL
         AND expires_at > NOW()
         AND ($2::text IS NULL OR token_type = $2)
       RETURNING user_id, token_type, target_email`,
      [tokenHash, mappedType],
    )) as Array<{
      user_id: string;
      token_type: string;
      target_email: string | null;
    }>;

    const tokenRow = rows[0];
    if (!tokenRow) {
      return { user: null, error: { message: "Link is invalid or expired" } };
    }

    if (tokenRow.token_type === "signup") {
      await sql.unsafe(
        "UPDATE auth.users SET email_confirmed_at = COALESCE(email_confirmed_at, NOW()), updated_at = NOW() WHERE id = $1::uuid",
        [tokenRow.user_id],
      );
    } else if (tokenRow.token_type === "email_change" && tokenRow.target_email) {
      await sql.unsafe(
        "UPDATE auth.users SET email = $1, email_confirmed_at = NOW(), updated_at = NOW() WHERE id = $2::uuid",
        [tokenRow.target_email, tokenRow.user_id],
      );
      await sql.unsafe(
        "UPDATE public.profiles SET email = $1, updated_at = NOW() WHERE user_id = $2::uuid",
        [tokenRow.target_email, tokenRow.user_id],
      );
    }

    const userRows = (await sql.unsafe(
      `SELECT id, email, encrypted_password, email_confirmed_at,
              raw_user_meta_data, raw_app_meta_data, created_at, updated_at
       FROM auth.users WHERE id = $1::uuid LIMIT 1`,
      [tokenRow.user_id],
    )) as UserRow[];

    if (!userRows[0]) {
      return { user: null, error: { message: "User not found" } };
    }

    const session = await createSessionForUser(tokenRow.user_id, {
      userAgent: params.userAgent,
      ip: params.ip,
    });

    return {
      user: rowToAuthUser(userRows[0]),
      cookieValue: session.cookieValue,
      expiresAt: session.expiresAt,
      error: null,
    };
  } catch (err) {
    return { user: null, error: toDbError(err) };
  }
}

async function dispatchAuthEmail(params: {
  type: "signup" | "recovery" | "email_change";
  to: string;
  token: string;
  redirectTo?: string;
}): Promise<void> {
  const baseUrl =
    process.env.NEXT_PUBLIC_SITE_URL?.replace(/\/$/, "") ||
    "http://localhost:3000";
  const next =
    params.type === "recovery" ? "/reset-password" : "/dashboard";
  let callbackUrl: string;
  if (params.redirectTo) {
    const sep = params.redirectTo.includes("?") ? "&" : "?";
    callbackUrl = `${params.redirectTo}${sep}token_hash=${encodeURIComponent(params.token)}&type=${params.type}`;
  } else {
    callbackUrl = `${baseUrl}/auth/callback?token_hash=${encodeURIComponent(params.token)}&type=${params.type}&next=${encodeURIComponent(next)}`;
  }

  const webhookUrl = process.env.AUTH_EMAIL_WEBHOOK_URL?.trim();
  if (webhookUrl) {
    try {
      await fetch(webhookUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          type: params.type,
          to: params.to,
          url: callbackUrl,
        }),
        signal: AbortSignal.timeout(5_000),
      });
      return;
    } catch (err) {
      console.error("[auth] Failed to dispatch auth email webhook:", err);
    }
  }

  // Never print tokens in production logs; allow explicit local dev debugging
  // only when AUTH_LOG_LINKS=true.
  if (
    process.env.NODE_ENV !== "production" &&
    process.env.AUTH_LOG_LINKS === "true"
  ) {
    console.info(`[auth:${params.type}] ${params.to} -> ${callbackUrl}`);
  }
}
