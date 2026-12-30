import { cookies } from 'next/headers';
import {
  SESSION_COOKIE_NAME,
  sessionCookieOptions,
} from '@/lib/auth/cookie-token';
import {
  consumeAuthToken,
  signOutSession,
  verifySession,
  type VerifiedSession,
} from '@/lib/auth/session-store';
import { createQueryBuilder } from './builder';
import { executeQuerySpec, executeRpcSpec } from './query-builder';
import { toDbError } from './sql';
import type { DbClient, RealtimeChannel } from './types';
import {
  createSignedMediaUrl,
  deleteStoredObjects,
  writeStoredObject,
} from '@/lib/storage/local-store';
import { isMediaBucket } from '@/lib/storage/media-ref';

function createNoopChannel(): RealtimeChannel {
  const ch: RealtimeChannel = {
    on: () => ch,
    subscribe: () => ch,
    unsubscribe: () => {},
  };
  return ch;
}

/**
 * Request-scoped server client for Next.js Route Handlers and Server Components.
 * Resolves the caller's HTTP-only session cookie once and executes all queries
 * and RPCs under PostgreSQL `authenticated` (with `auth.uid()`) or `anon` role.
 */
export async function createClient(): Promise<DbClient> {
  const cookieStore = await cookies();
  let sessionCookie = cookieStore.get(SESSION_COOKIE_NAME)?.value;
  let cachedSession: VerifiedSession | null | undefined;

  const resolveSession = async (): Promise<VerifiedSession | null> => {
    if (cachedSession !== undefined) return cachedSession;
    cachedSession = await verifySession(sessionCookie);
    if (cachedSession?.refreshedCookie) {
      sessionCookie = cachedSession.refreshedCookie.value;
      try {
        cookieStore.set(
          SESSION_COOKIE_NAME,
          cachedSession.refreshedCookie.value,
          sessionCookieOptions(cachedSession.refreshedCookie.expiresAt)
        );
      } catch {
        // Ignore cookie writes from read-only Server Component contexts.
      }
    }
    return cachedSession;
  };

  const execContext = async (signal?: AbortSignal) => {
    const session = await resolveSession();
    if (session) {
      return {
        role: 'authenticated' as const,
        userId: session.user.id,
        signal,
      };
    }
    return { role: 'anon' as const, userId: null, signal };
  };

  return {
    from(table: string) {
      return createQueryBuilder(table, async (spec, signal) => {
        const ctx = await execContext(signal);
        return executeQuerySpec(ctx, spec, false);
      });
    },
    async rpc(fn: string, args?: Record<string, unknown>) {
      const ctx = await execContext();
      return executeRpcSpec(ctx, { fn, args }, false);
    },
    auth: {
      async getUser() {
        try {
          const session = await resolveSession();
          return { data: { user: session?.user ?? null }, error: null };
        } catch (err) {
          return { data: { user: null }, error: toDbError(err) };
        }
      },
      async getSession() {
        try {
          const session = await resolveSession();
          return {
            data: {
              session: session
                ? { user: session.user, expires_at: session.expiresAt }
                : null,
            },
            error: null,
          };
        } catch (err) {
          return { data: { session: null }, error: toDbError(err) };
        }
      },
      onAuthStateChange() {
        return { data: { subscription: { unsubscribe: () => {} } } };
      },
      async signInWithPassword() {
        return {
          data: { user: null, session: null },
          error: { message: 'Use POST /api/auth/login to sign in' },
        };
      },
      async signUp() {
        return {
          data: { user: null, session: null },
          error: { message: 'Use POST /api/auth/signup to sign up' },
        };
      },
      async signOut(options) {
        try {
          await signOutSession(sessionCookie, options?.scope ?? 'local');
          cachedSession = null;
          sessionCookie = undefined;
          try {
            cookieStore.set(SESSION_COOKIE_NAME, '', {
              httpOnly: true,
              sameSite: 'lax',
              path: '/',
              maxAge: 0,
            });
          } catch {
            // Ignore in read-only Server Components.
          }
          return { error: null };
        } catch (err) {
          return { error: toDbError(err) };
        }
      },
      async updateUser() {
        return {
          data: { user: null },
          error: { message: 'Use PATCH /api/auth/user to update user' },
        };
      },
      async resetPasswordForEmail() {
        return {
          data: null,
          error: { message: 'Use POST /api/auth/forgot-password' },
        };
      },
      async exchangeCodeForSession(code) {
        const res = await consumeAuthToken({ token: code });
        if (res.error || !res.user) {
          return { data: { user: null, session: null }, error: res.error };
        }
        sessionCookie = res.cookieValue;
        cachedSession = {
          user: res.user,
          sessionId: '',
          expiresAt: Math.floor(res.expiresAt.getTime() / 1000),
        };
        try {
          cookieStore.set(
            SESSION_COOKIE_NAME,
            res.cookieValue,
            sessionCookieOptions(res.expiresAt)
          );
        } catch {
          // Ignore in read-only contexts.
        }
        return {
          data: {
            user: res.user,
            session: {
              user: res.user,
              expires_at: Math.floor(res.expiresAt.getTime() / 1000),
            },
          },
          error: null,
        };
      },
      async verifyOtp({ type, token_hash }) {
        const res = await consumeAuthToken({ token: token_hash, type });
        if (res.error || !res.user) {
          return { data: { user: null, session: null }, error: res.error };
        }
        sessionCookie = res.cookieValue;
        cachedSession = {
          user: res.user,
          sessionId: '',
          expiresAt: Math.floor(res.expiresAt.getTime() / 1000),
        };
        try {
          cookieStore.set(
            SESSION_COOKIE_NAME,
            res.cookieValue,
            sessionCookieOptions(res.expiresAt)
          );
        } catch {
          // Ignore in read-only contexts.
        }
        return {
          data: {
            user: res.user,
            session: {
              user: res.user,
              expires_at: Math.floor(res.expiresAt.getTime() / 1000),
            },
          },
          error: null,
        };
      },
    },
    storage: {
      from(bucket: string) {
        return {
          async upload(path, file, options) {
            try {
              const res = await writeStoredObject(bucket, path, file, {
                upsert: options?.upsert,
                contentType: options?.contentType,
              });
              return { data: res, error: null };
            } catch (err) {
              return { data: null, error: toDbError(err) };
            }
          },
          async remove(paths) {
            try {
              const res = await deleteStoredObjects(bucket, paths);
              return { data: res, error: null };
            } catch (err) {
              return { data: null, error: toDbError(err) };
            }
          },
          async createSignedUrl(path, expiresIn) {
            try {
              if (!isMediaBucket(bucket)) {
                return {
                  data: null,
                  error: { message: `Unknown media bucket: ${bucket}` },
                };
              }
              return {
                data: {
                  signedUrl: createSignedMediaUrl(bucket, path, expiresIn),
                },
                error: null,
              };
            } catch (err) {
              return { data: null, error: toDbError(err) };
            }
          },
        };
      },
    },
    channel: () => createNoopChannel(),
    removeChannel: () => {},
  };
}
