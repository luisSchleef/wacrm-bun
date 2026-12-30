import { createQueryBuilder } from "./builder";
import { executeQuerySpec, executeRpcSpec } from "./query-builder";
import { toDbError } from "./sql";
import type { DbClient, RealtimeChannel } from "./types";
import {
  createSignedMediaUrl,
  deleteStoredObjects,
  writeStoredObject,
} from "@/lib/storage/local-store";
import { isMediaBucket } from "@/lib/storage/media-ref";

function createNoopChannel(): RealtimeChannel {
  const ch: RealtimeChannel = {
    on: () => ch,
    subscribe: () => ch,
    unsubscribe: () => {},
  };
  return ch;
}

let cachedAdminClient: DbClient | null = null;

/**
 * Server-only PostgreSQL client running with `service_role` (bypasses RLS).
 * Used strictly by server routes (webhooks, cron jobs, automation/flow engines,
 * public API key auth, health check, secret rotation) and NEVER exposed to the browser.
 */
export function dbAdmin(): DbClient {
  if (cachedAdminClient) return cachedAdminClient;

  cachedAdminClient = {
    from(table: string) {
      return createQueryBuilder(table, (spec, signal) =>
        executeQuerySpec({ role: "service_role", signal }, spec, false),
      );
    },
    rpc(fn: string, args?: Record<string, unknown>) {
      return executeRpcSpec({ role: "service_role" }, { fn, args }, false);
    },
    auth: {
      async getUser() {
        return { data: { user: null }, error: null };
      },
      async getSession() {
        return { data: { session: null }, error: null };
      },
      onAuthStateChange() {
        return { data: { subscription: { unsubscribe: () => {} } } };
      },
      async signInWithPassword() {
        return {
          data: { user: null, session: null },
          error: { message: "Not available on admin client" },
        };
      },
      async signUp() {
        return {
          data: { user: null, session: null },
          error: { message: "Not available on admin client" },
        };
      },
      async signOut() {
        return { error: null };
      },
      async updateUser() {
        return {
          data: { user: null },
          error: { message: "Not available on admin client" },
        };
      },
      async resetPasswordForEmail() {
        return {
          data: null,
          error: { message: "Not available on admin client" },
        };
      },
      async exchangeCodeForSession() {
        return {
          data: { user: null, session: null },
          error: { message: "Not available on admin client" },
        };
      },
      async verifyOtp() {
        return {
          data: { user: null, session: null },
          error: { message: "Not available on admin client" },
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
              const signedUrl = createSignedMediaUrl(bucket, path, expiresIn);
              return { data: { signedUrl }, error: null };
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

  return cachedAdminClient;
}
