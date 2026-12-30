import type { DbError } from './types';

export type DbRole = 'anon' | 'authenticated' | 'service_role';

export interface DbExecContext {
  role: DbRole;
  userId?: string | null;
  signal?: AbortSignal;
}

// Keep a process-wide Bun.SQL pool across Next.js HMR reloads in dev.
const globalForSql = globalThis as unknown as {
  __wacrmSqlPool?: InstanceType<typeof Bun.SQL>;
  __wacrmSqlUrl?: string;
};

export function getDatabaseUrl(): string {
  const url = process.env.DATABASE_URL?.trim();
  if (!url) {
    throw new Error('DATABASE_URL environment variable is not set');
  }
  return url;
}

export function getSqlPool(): InstanceType<typeof Bun.SQL> {
  const url = getDatabaseUrl();
  if (!globalForSql.__wacrmSqlPool || globalForSql.__wacrmSqlUrl !== url) {
    if (globalForSql.__wacrmSqlPool) {
      globalForSql.__wacrmSqlPool.close().catch(() => {});
    }
    globalForSql.__wacrmSqlPool = new Bun.SQL(url);
    globalForSql.__wacrmSqlUrl = url;
  }
  return globalForSql.__wacrmSqlPool;
}

export async function closeSqlPool(): Promise<void> {
  if (globalForSql.__wacrmSqlPool) {
    const pool = globalForSql.__wacrmSqlPool;
    globalForSql.__wacrmSqlPool = undefined;
    globalForSql.__wacrmSqlUrl = undefined;
    await pool.close();
  }
}

export function toDbError(err: unknown): DbError {
  if (err && typeof err === 'object') {
    const rec = err as Record<string, unknown>;
    const code =
      typeof rec.errno === 'string'
        ? rec.errno
        : typeof rec.code === 'string'
          ? rec.code
          : undefined;
    const message =
      typeof rec.message === 'string' ? rec.message : 'Database query failed';
    return {
      message,
      code,
      details: typeof rec.detail === 'string' ? rec.detail : null,
      hint: typeof rec.hint === 'string' ? rec.hint : null,
    };
  }
  return { message: String(err) };
}

/**
 * Execute `fn` inside a PostgreSQL transaction scoped to the requested role
 * and `auth.uid()` / `auth.role()` claims. All RLS policies, column grants,
 * and privilege triggers execute natively inside PostgreSQL.
 */
export async function withDbContext<T>(
  ctx: DbExecContext,
  fn: (tx: InstanceType<typeof Bun.SQL>) => Promise<T>
): Promise<T> {
  if (ctx.signal?.aborted) {
    throw (
      ctx.signal.reason ??
      new DOMException('The operation was aborted.', 'AbortError')
    );
  }

  const pool = getSqlPool();
  const run = pool.begin(async (tx) => {
    const claims: Record<string, string> = { role: ctx.role };
    if (ctx.userId) claims.sub = ctx.userId;

    await tx.unsafe(
      `SELECT set_config('request.jwt.claims', $1, true),
              set_config('request.jwt.claim.sub', $2, true),
              set_config('request.jwt.claim.role', $3, true)`,
      [JSON.stringify(claims), ctx.userId ?? '', ctx.role]
    );

    if (ctx.role === 'authenticated') {
      await tx.unsafe('SET LOCAL ROLE authenticated');
    } else if (ctx.role === 'anon') {
      await tx.unsafe('SET LOCAL ROLE anon');
    } else {
      await tx.unsafe('SET LOCAL ROLE service_role');
    }

    return fn(tx as unknown as InstanceType<typeof Bun.SQL>);
  });

  if (!ctx.signal) return run;

  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      reject(
        ctx.signal?.reason ??
          new DOMException('The operation was aborted.', 'AbortError')
      );
    };
    ctx.signal!.addEventListener('abort', onAbort, { once: true });
    run.then(
      (val) => {
        ctx.signal!.removeEventListener('abort', onAbort);
        resolve(val);
      },
      (err) => {
        ctx.signal!.removeEventListener('abort', onAbort);
        reject(err);
      }
    );
  });
}
