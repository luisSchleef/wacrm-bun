'use client';

import { createQueryBuilder } from './builder';
import type {
  AuthChangeEvent,
  AuthSession,
  AuthUser,
  DbClient,
  DbResult,
  QuerySpec,
  RealtimeChannel,
  RealtimePayload,
  RealtimePostgresChangesFilter,
} from './types';

type AuthListener = (
  event: AuthChangeEvent,
  session: AuthSession | null
) => void;

interface ChannelHandler {
  filter: RealtimePostgresChangesFilter;
  callback: (payload: RealtimePayload) => void;
}

interface InternalChannel extends RealtimeChannel {
  readonly _id: number;
  readonly _handlers: ChannelHandler[];
  _statusCb?: (status: string) => void;
  _subscribed: boolean;
}

function matchesFilter(
  filter: RealtimePostgresChangesFilter,
  payload: RealtimePayload
): boolean {
  if (filter.table !== payload.table) return false;
  if (filter.event !== '*' && filter.event !== payload.eventType) return false;
  if (!filter.filter) return true;

  // Support standard `column=eq.value` realtime filters used by hooks.
  const eqMatch = /^([a-zA-Z0-9_]+)=eq\.(.+)$/.exec(filter.filter.trim());
  if (!eqMatch) return true;
  const [, col, expected] = eqMatch;
  const candidate = payload.eventType === 'DELETE' ? payload.old : payload.new;
  const actual = (candidate as Record<string, unknown>)?.[col];
  return actual !== undefined && String(actual) === expected;
}

let browserClient: DbClient | undefined;

export function createClient(): DbClient {
  if (browserClient) return browserClient;

  const authListeners = new Set<AuthListener>();
  let inflightSession: Promise<{
    session: AuthSession | null;
    error: { message: string } | null;
  }> | null = null;

  const notifyAuth = (event: AuthChangeEvent, session: AuthSession | null) => {
    for (const listener of authListeners) {
      try {
        listener(event, session);
      } catch {
        // Ignore subscriber errors.
      }
    }
  };

  const fetchSession = async (): Promise<{
    session: AuthSession | null;
    error: { message: string } | null;
  }> => {
    if (inflightSession) return inflightSession;
    inflightSession = fetch('/api/auth/session', {
      method: 'GET',
      credentials: 'same-origin',
      cache: 'no-store',
    })
      .then(async (res) => {
        if (!res.ok) {
          return { session: null, error: null };
        }
        const json = (await res.json()) as {
          user: AuthUser | null;
          expires_at?: number;
        };
        const session: AuthSession | null = json.user
          ? { user: json.user, expires_at: json.expires_at }
          : null;
        return { session, error: null };
      })
      .catch((err) => ({
        session: null,
        error: {
          message: err instanceof Error ? err.message : 'Network error',
        },
      }))
      .finally(() => {
        inflightSession = null;
      });
    return inflightSession;
  };

  // Shared single EventSource for all Realtime channels in this tab.
  const activeChannels = new Set<InternalChannel>();
  let eventSource: EventSource | null = null;
  let sseOpen = false;
  let nextChannelId = 1;

  const closeSseIfIdle = () => {
    if (activeChannels.size === 0 && eventSource) {
      eventSource.close();
      eventSource = null;
      sseOpen = false;
    }
  };

  const ensureSse = () => {
    if (typeof window === 'undefined' || typeof EventSource === 'undefined') {
      return;
    }
    if (eventSource) return;

    const es = new EventSource('/api/realtime');
    eventSource = es;

    es.onopen = () => {
      sseOpen = true;
      for (const ch of activeChannels) {
        ch._statusCb?.('SUBSCRIBED');
      }
    };

    es.onmessage = (event) => {
      let parsed: RealtimePayload;
      try {
        parsed = JSON.parse(event.data) as RealtimePayload;
      } catch {
        return;
      }
      for (const ch of activeChannels) {
        for (const h of ch._handlers) {
          if (matchesFilter(h.filter, parsed)) {
            try {
              h.callback(parsed);
            } catch (err) {
              console.error('[realtime] subscriber error:', err);
            }
          }
        }
      }
    };

    es.onerror = () => {
      sseOpen = false;
      for (const ch of activeChannels) {
        ch._statusCb?.('CHANNEL_ERROR');
      }
    };
  };

  const executeQuery = async (
    spec: QuerySpec,
    signal?: AbortSignal
  ): Promise<DbResult> => {
    try {
      const res = await fetch('/api/db/query', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(spec),
        signal,
      });
      const json = (await res.json()) as DbResult;
      return json;
    } catch (err) {
      return {
        data: null,
        error: {
          message: err instanceof Error ? err.message : 'Network error',
        },
        count: null,
      };
    }
  };

  browserClient = {
    from(table: string) {
      return createQueryBuilder(table, executeQuery);
    },
    async rpc(fn: string, args?: Record<string, unknown>) {
      try {
        const res = await fetch('/api/db/rpc', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ fn, args }),
        });
        return (await res.json()) as DbResult;
      } catch (err) {
        return {
          data: null,
          error: {
            message: err instanceof Error ? err.message : 'Network error',
          },
        };
      }
    },
    auth: {
      async getUser() {
        const { session, error } = await fetchSession();
        return { data: { user: session?.user ?? null }, error };
      },
      async getSession() {
        const { session, error } = await fetchSession();
        return { data: { session }, error };
      },
      onAuthStateChange(callback) {
        authListeners.add(callback);
        return {
          data: {
            subscription: {
              unsubscribe: () => {
                authListeners.delete(callback);
              },
            },
          },
        };
      },
      async signInWithPassword(credentials) {
        try {
          const res = await fetch('/api/auth/login', {
            method: 'POST',
            credentials: 'same-origin',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(credentials),
          });
          const json = (await res.json()) as {
            user?: AuthUser | null;
            expires_at?: number;
            error?: string;
          };
          if (!res.ok || json.error || !json.user) {
            return {
              data: { user: null, session: null },
              error: { message: json.error || 'Invalid login credentials' },
            };
          }
          const session: AuthSession = {
            user: json.user,
            expires_at: json.expires_at,
          };
          notifyAuth('SIGNED_IN', session);
          return { data: { user: json.user, session }, error: null };
        } catch (err) {
          return {
            data: { user: null, session: null },
            error: {
              message: err instanceof Error ? err.message : 'Sign in failed',
            },
          };
        }
      },
      async signUp({ email, password, options }) {
        try {
          const res = await fetch('/api/auth/signup', {
            method: 'POST',
            credentials: 'same-origin',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              email,
              password,
              fullName:
                typeof options?.data?.full_name === 'string'
                  ? options.data.full_name
                  : undefined,
              emailRedirectTo: options?.emailRedirectTo,
            }),
          });
          const json = (await res.json()) as {
            user?: AuthUser | null;
            expires_at?: number;
            error?: string;
          };
          if (!res.ok || json.error) {
            return {
              data: { user: null, session: null },
              error: { message: json.error || 'Sign up failed' },
            };
          }
          const session: AuthSession | null =
            json.user && json.expires_at
              ? { user: json.user, expires_at: json.expires_at }
              : null;
          if (session) notifyAuth('SIGNED_IN', session);
          return { data: { user: json.user ?? null, session }, error: null };
        } catch (err) {
          return {
            data: { user: null, session: null },
            error: {
              message: err instanceof Error ? err.message : 'Sign up failed',
            },
          };
        }
      },
      async signOut(options) {
        try {
          await fetch('/api/auth/logout', {
            method: 'POST',
            credentials: 'same-origin',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ scope: options?.scope ?? 'local' }),
          });
          if ((options?.scope ?? 'local') !== 'others') {
            notifyAuth('SIGNED_OUT', null);
          }
          return { error: null };
        } catch (err) {
          return {
            error: {
              message: err instanceof Error ? err.message : 'Sign out failed',
            },
          };
        }
      },
      async updateUser(attributes) {
        try {
          const res = await fetch('/api/auth/user', {
            method: 'PATCH',
            credentials: 'same-origin',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(attributes),
          });
          const json = (await res.json()) as {
            user?: AuthUser | null;
            error?: string;
          };
          if (!res.ok || json.error || !json.user) {
            return {
              data: { user: null },
              error: { message: json.error || 'Failed to update user' },
            };
          }
          notifyAuth('USER_UPDATED', { user: json.user });
          return { data: { user: json.user }, error: null };
        } catch (err) {
          return {
            data: { user: null },
            error: {
              message: err instanceof Error ? err.message : 'Update failed',
            },
          };
        }
      },
      async resetPasswordForEmail(email, options) {
        try {
          const res = await fetch('/api/auth/forgot-password', {
            method: 'POST',
            credentials: 'same-origin',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              email,
              redirectTo: options?.redirectTo,
            }),
          });
          const json = (await res.json()) as { error?: string };
          if (!res.ok || json.error) {
            return {
              data: null,
              error: { message: json.error || 'Failed to send reset link' },
            };
          }
          return { data: {}, error: null };
        } catch (err) {
          return {
            data: null,
            error: {
              message: err instanceof Error ? err.message : 'Reset failed',
            },
          };
        }
      },
      async exchangeCodeForSession() {
        return {
          data: { user: null, session: null },
          error: { message: 'Use /auth/callback' },
        };
      },
      async verifyOtp() {
        return {
          data: { user: null, session: null },
          error: { message: 'Use /auth/callback' },
        };
      },
    },
    storage: {
      from(bucket: string) {
        return {
          async upload(path, file, options) {
            try {
              const form = new FormData();
              form.append('bucket', bucket);
              form.append('path', path);
              form.append('upsert', String(options?.upsert ?? false));
              const blob =
                file instanceof Blob
                  ? file
                  : new Blob(
                      [
                        file instanceof ArrayBuffer
                          ? file
                          : new Uint8Array(file),
                      ],
                      {
                        type:
                          options?.contentType || 'application/octet-stream',
                      }
                    );
              form.append('file', blob, path.split('/').pop() || 'upload');
              const res = await fetch('/api/storage/upload', {
                method: 'POST',
                credentials: 'same-origin',
                body: form,
              });
              const json = (await res.json()) as {
                path?: string;
                error?: string;
              };
              if (!res.ok || json.error) {
                return {
                  data: null,
                  error: { message: json.error || 'Upload failed' },
                };
              }
              return { data: { path: json.path ?? path }, error: null };
            } catch (err) {
              return {
                data: null,
                error: {
                  message: err instanceof Error ? err.message : 'Upload failed',
                },
              };
            }
          },
          async remove(paths) {
            try {
              const res = await fetch('/api/storage/object', {
                method: 'DELETE',
                credentials: 'same-origin',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ bucket, paths }),
              });
              const json = (await res.json()) as {
                removed?: { path: string }[];
                error?: string;
              };
              if (!res.ok || json.error) {
                return {
                  data: null,
                  error: { message: json.error || 'Delete failed' },
                };
              }
              return { data: json.removed ?? [], error: null };
            } catch (err) {
              return {
                data: null,
                error: {
                  message: err instanceof Error ? err.message : 'Delete failed',
                },
              };
            }
          },
          async createSignedUrl() {
            return {
              data: null,
              error: { message: 'Signed URLs are server-only' },
            };
          },
        };
      },
    },
    channel(): RealtimeChannel {
      const ch: InternalChannel = {
        _id: nextChannelId++,
        _handlers: [],
        _subscribed: false,
        on(_type, filter, callback) {
          ch._handlers.push({ filter, callback });
          return ch;
        },
        subscribe(cb) {
          ch._statusCb = cb;
          if (!ch._subscribed) {
            ch._subscribed = true;
            activeChannels.add(ch);
            ensureSse();
          }
          if (sseOpen) {
            cb?.('SUBSCRIBED');
          }
          return ch;
        },
        unsubscribe() {
          if (ch._subscribed) {
            ch._subscribed = false;
            activeChannels.delete(ch);
            closeSseIfIdle();
          }
        },
      };
      return ch;
    },
    removeChannel(channel: RealtimeChannel) {
      channel.unsubscribe();
    },
  };

  return browserClient;
}
