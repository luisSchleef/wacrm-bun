/**
 * Single source of truth for the Meta Graph API version.
 *
 * Override with the server-side `META_API_VERSION` env var (format
 * `vNN.N`). It is not a `NEXT_PUBLIC_*` variable, so changing it only
 * needs a restart, not a rebuild.
 *
 * Note: once a version expires, Meta does not return an error — calls are
 * served by the oldest still-supported version, so behaviour can change
 * silently. Check the dates at
 * https://developers.facebook.com/docs/graph-api/changelog/versions
 */
export const DEFAULT_META_API_VERSION = 'v21.0';

const VERSION_FORMAT = /^v\d{1,3}\.\d$/;

/** Returns the configured version, falling back to the default if unset or malformed. */
export function metaApiVersion(
  raw: string | undefined = process.env.META_API_VERSION
): string {
  const value = raw?.trim();
  return value && VERSION_FORMAT.test(value) ? value : DEFAULT_META_API_VERSION;
}

export const DEFAULT_META_API_ORIGIN = 'https://graph.facebook.com';

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);

/**
 * Returns the Meta Graph API origin. Defaults to `https://graph.facebook.com`.
 * Only accepts `META_API_BASE_URL` when explicitly pointed at a local loopback
 * `http:` origin (for local E2E testing against a simulated Meta server).
 * Arbitrary remote hosts (including `https:`) are rejected so bearer tokens
 * can never be redirected off `graph.facebook.com`.
 */
export function metaApiOrigin(
  raw: string | undefined = process.env.META_API_BASE_URL
): string {
  const value = raw?.trim();
  if (!value) return DEFAULT_META_API_ORIGIN;
  try {
    const parsed = new URL(value);
    const isLoopbackHttp =
      parsed.protocol === 'http:' && LOOPBACK_HOSTS.has(parsed.hostname);
    if (
      !isLoopbackHttp ||
      parsed.username ||
      parsed.password ||
      parsed.search ||
      parsed.hash
    ) {
      return DEFAULT_META_API_ORIGIN;
    }
    return parsed.origin;
  } catch {
    return DEFAULT_META_API_ORIGIN;
  }
}

export function metaApiBase(
  version: string = metaApiVersion(),
  origin: string = metaApiOrigin()
): string {
  return `${origin}/${version}`;
}
