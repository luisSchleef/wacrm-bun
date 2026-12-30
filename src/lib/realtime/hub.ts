import { getDatabaseUrl, getSqlPool } from '@/lib/db/sql';
import type { RealtimeEventType } from '@/lib/db/types';

export interface RealtimeBroadcastEvent {
  table: string;
  eventType: RealtimeEventType;
  accountId: string | null;
  userId: string | null;
  conversationId: string | null;
  id?: string | null;
  truncated?: boolean;
  new: Record<string, unknown>;
  old: Record<string, unknown>;
}

interface RealtimeControlEvent {
  kind: 'session_revoked' | 'membership_changed';
  sessionId?: string | null;
  userId?: string | null;
  accountId?: string | null;
  oldAccountId?: string | null;
}

export interface RealtimeSubscriber {
  id: string;
  sessionId: string;
  accountId: string;
  userId: string;
  send: (event: RealtimeBroadcastEvent) => void;
  close: () => void;
}

export type SubscriberAuthorizer = (sub: {
  sessionId: string;
  userId: string;
  accountId: string;
}) => Promise<boolean>;

const HYDRATE_TABLES = new Set([
  'messages',
  'conversations',
  'message_reactions',
  'notifications',
  'member_presence',
  'flow_runs',
]);

/**
 * Re-verify against PostgreSQL that the subscriber's session is still active
 * (not revoked, not expired) AND the user still belongs to the subscribed account.
 * Fails closed on any error.
 */
export async function defaultAuthorizeSubscriber(sub: {
  sessionId: string;
  userId: string;
  accountId: string;
}): Promise<boolean> {
  try {
    const pool = getSqlPool();
    const rows = (await pool.unsafe(
      `SELECT 1 AS ok
       FROM auth.sessions s
       JOIN public.profiles p ON p.user_id = s.user_id
       WHERE s.id = $1::uuid
         AND s.user_id = $2::uuid
         AND s.expires_at > NOW()
         AND p.account_id = $3::uuid
       LIMIT 1`,
      [sub.sessionId, sub.userId, sub.accountId]
    )) as Array<{ ok: number }>;
    return rows.length === 1;
  } catch {
    return false;
  }
}

export class RealtimeHub {
  private subscribers = new Map<string, RealtimeSubscriber>();
  private listenSql: InstanceType<typeof Bun.SQL> | null = null;
  private starting: Promise<void> | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly authorize: SubscriberAuthorizer;
  private readonly autoListen: boolean;

  constructor(options?: {
    authorize?: SubscriberAuthorizer;
    autoListen?: boolean;
  }) {
    this.authorize = options?.authorize ?? defaultAuthorizeSubscriber;
    this.autoListen = options?.autoListen ?? true;
  }

  subscribe(sub: RealtimeSubscriber): () => void {
    this.subscribers.set(sub.id, sub);
    if (this.autoListen) {
      this.ensureListening().catch((err) => {
        console.error('[realtime] Failed to start PG listener:', err);
        this.scheduleReconnect();
      });
    }
    return () => {
      this.subscribers.delete(sub.id);
    };
  }

  get subscriberCount(): number {
    return this.subscribers.size;
  }

  private terminateSubscriber(sub: RealtimeSubscriber): void {
    this.subscribers.delete(sub.id);
    try {
      sub.close();
    } catch {
      // ignore close errors on already-closed streams
    }
  }

  /**
   * Re-verify an active subscriber (called on heartbeat ticks). Closes and
   * removes the subscriber immediately if the session expired/revoked or
   * account membership changed.
   */
  async verifySubscriber(subId: string): Promise<boolean> {
    const sub = this.subscribers.get(subId);
    if (!sub) return false;
    const allowed = await this.authorize({
      sessionId: sub.sessionId,
      userId: sub.userId,
      accountId: sub.accountId,
    });
    if (!allowed) {
      this.terminateSubscriber(sub);
      return false;
    }
    return true;
  }

  private async ensureListening(): Promise<void> {
    if (this.listenSql) return;
    if (this.starting) return this.starting;

    this.starting = (async () => {
      const url = getDatabaseUrl();
      const conn = new Bun.SQL(url);
      this.listenSql = conn;

      await conn.listen('wacrm_realtime', (payload: string) => {
        this.handleNotification(payload).catch((err) => {
          console.error('[realtime] Failed to handle notification:', err);
        });
      });
    })().finally(() => {
      this.starting = null;
    });

    return this.starting;
  }

  private scheduleReconnect(): void {
    if (this.reconnectTimer || this.subscribers.size === 0) return;
    if (this.listenSql) {
      this.listenSql.close().catch(() => {});
      this.listenSql = null;
    }
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (this.subscribers.size > 0) {
        this.ensureListening().catch(() => this.scheduleReconnect());
      }
    }, 2000);
  }

  private handleControlEvent(ctrl: RealtimeControlEvent): void {
    for (const sub of [...this.subscribers.values()]) {
      if (ctrl.kind === 'session_revoked') {
        if (ctrl.sessionId && sub.sessionId === ctrl.sessionId) {
          this.terminateSubscriber(sub);
        }
      } else if (ctrl.kind === 'membership_changed') {
        if (
          ctrl.userId &&
          sub.userId === ctrl.userId &&
          (!ctrl.accountId || sub.accountId !== ctrl.accountId)
        ) {
          this.terminateSubscriber(sub);
        }
      }
    }
  }

  async handleNotification(rawPayload: string): Promise<void> {
    if (this.subscribers.size === 0) return;

    let parsed: RealtimeBroadcastEvent | RealtimeControlEvent;
    try {
      parsed = JSON.parse(rawPayload) as
        RealtimeBroadcastEvent | RealtimeControlEvent;
    } catch {
      return;
    }

    if (
      'kind' in parsed &&
      (parsed.kind === 'session_revoked' ||
        parsed.kind === 'membership_changed')
    ) {
      this.handleControlEvent(parsed);
      return;
    }

    const evt = parsed as RealtimeBroadcastEvent;
    // Fail closed if account scope is missing.
    if (!evt.accountId) return;

    // Notifications are strictly private per recipient user. Fail closed if
    // userId is absent on a notification event.
    if (evt.table === 'notifications' && !evt.userId) return;

    const candidates = [...this.subscribers.values()].filter((sub) => {
      if (sub.accountId !== evt.accountId) return false;
      if (evt.table === 'notifications' && evt.userId !== sub.userId) {
        return false;
      }
      return true;
    });

    if (candidates.length === 0) return;

    // If the trigger truncated a large row (>7.4 KB), hydrate full row once.
    if (
      evt.truncated &&
      evt.eventType !== 'DELETE' &&
      evt.id &&
      HYDRATE_TABLES.has(evt.table)
    ) {
      try {
        const pool = getSqlPool();
        const rows = (await pool.unsafe(
          `SELECT to_jsonb(t) AS row FROM public."${evt.table}" t WHERE id = $1::uuid LIMIT 1`,
          [evt.id]
        )) as Array<{ row: string | Record<string, unknown> }>;
        if (rows[0]?.row) {
          evt.new =
            typeof rows[0].row === 'string'
              ? JSON.parse(rows[0].row)
              : rows[0].row;
          evt.truncated = false;
        }
      } catch {
        // Deliver compact envelope if hydration fails.
      }
    }

    // Re-verify live session + account membership for each candidate right
    // before delivery so revoked/expired/removed users never receive events.
    await Promise.all(
      candidates.map(async (sub) => {
        if (!this.subscribers.has(sub.id)) return;
        const allowed = await this.authorize({
          sessionId: sub.sessionId,
          userId: sub.userId,
          accountId: sub.accountId,
        });
        if (!allowed) {
          this.terminateSubscriber(sub);
          return;
        }
        if (!this.subscribers.has(sub.id)) return;
        try {
          sub.send(evt);
        } catch {
          this.terminateSubscriber(sub);
        }
      })
    );
  }
}

const globalForHub = globalThis as unknown as {
  __wacrmRealtimeHub?: RealtimeHub;
};

export function getRealtimeHub(): RealtimeHub {
  if (!globalForHub.__wacrmRealtimeHub) {
    globalForHub.__wacrmRealtimeHub = new RealtimeHub();
  }
  return globalForHub.__wacrmRealtimeHub;
}
