export const SESSION_COOKIE_NAME = 'wacrm_session';
export const SESSION_TTL_SECONDS = 60 * 60 * 24 * 7; // 7 days

export interface ParsedSessionCookie {
  sessionId: string;
  userId: string;
  exp: number;
  rawToken: string;
}

function getAuthSecretBytes(): Uint8Array {
  const secret =
    process.env.AUTH_SECRET?.trim() || process.env.ENCRYPTION_KEY?.trim() || '';
  if (!secret) {
    throw new Error('AUTH_SECRET environment variable must be set');
  }
  return new TextEncoder().encode(secret);
}

function toBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary)
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

function timingSafeEqualStr(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

async function computeHmac(payload: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    getAuthSecretBytes() as BufferSource,
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sig = await crypto.subtle.sign(
    'HMAC',
    key,
    new TextEncoder().encode(payload)
  );
  return toBase64Url(new Uint8Array(sig));
}

export async function signSessionCookie(
  parsed: ParsedSessionCookie
): Promise<string> {
  const payload = `${parsed.sessionId}.${parsed.userId}.${parsed.exp}.${parsed.rawToken}`;
  const sig = await computeHmac(payload);
  return `${payload}.${sig}`;
}

/**
 * Cryptographically verify the session cookie structure, HMAC-SHA256 signature,
 * and expiration timestamp. Runs in both Edge and Bun/Node runtimes.
 */
export async function verifySessionCookieSignature(
  cookieValue: string | undefined | null,
  nowSec: number = Math.floor(Date.now() / 1000)
): Promise<ParsedSessionCookie | null> {
  if (!cookieValue) return null;
  const parts = cookieValue.split('.');
  if (parts.length !== 5) return null;

  const [sessionId, userId, expStr, rawToken, sig] = parts;
  if (!sessionId || !userId || !expStr || !rawToken || !sig) return null;

  const exp = Number(expStr);
  if (!Number.isFinite(exp) || exp <= nowSec) return null;

  const payload = `${sessionId}.${userId}.${expStr}.${rawToken}`;
  try {
    const expected = await computeHmac(payload);
    if (!timingSafeEqualStr(sig, expected)) return null;
  } catch {
    return null;
  }

  return { sessionId, userId, exp, rawToken };
}

export function sessionCookieOptions(expiresAt: Date, isSecure?: boolean) {
  const secure =
    isSecure ??
    (process.env.NODE_ENV !== 'development' &&
      process.env.NODE_ENV !== 'test' &&
      (process.env.NEXT_PUBLIC_SITE_URL?.startsWith('https://') ?? false));
  return {
    httpOnly: true,
    sameSite: 'lax' as const,
    path: '/',
    secure,
    expires: expiresAt,
  };
}
