import { getDatabaseUrl, getSqlPool } from "@/lib/db/sql";
import type { RealtimeEventType } from "@/lib/db/types";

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

export interface RealtimeSubscriber {
  id: string;
  accountId: string;
  userId: string;
  send: (event: RealtimeBroadcastEvent) => void;
}

const HYDRATE_TABLES = new Set([
  "messages",
  "conversations",
  "message_reactions",
  "notifications",
  "member_presence",
  "flow_runs",
]);

class RealtimeHub {
  private subscribers = new Map<string, RealtimeSubscriber>();
  private listenSql: InstanceType<typeof Bun.SQL> | null = null;
  private starting: Promise<void> | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;

  subscribe(sub: RealtimeSubscriber): () => void {
    this.subscribers.set(sub.id, sub);
    this.ensureListening().catch((err) => {
      console.error("[realtime] Failed to start PG listener:", err);
      this.scheduleReconnect();
    });
    return () => {
      this.subscribers.delete(sub.id);
    };
  }

  private async ensureListening(): Promise<void> {
    if (this.listenSql) return;
    if (this.starting) return this.starting;

    this.starting = (async () => {
      const url = getDatabaseUrl();
      const conn = new Bun.SQL(url);
      this.listenSql = conn;

      await conn.listen("wacrm_realtime", (payload: string) => {
        this.handleNotification(payload).catch((err) => {
          console.error("[realtime] Failed to handle notification:", err);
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

  private async handleNotification(rawPayload: string): Promise<void> {
    if (this.subscribers.size === 0) return;

    let evt: RealtimeBroadcastEvent;
    try {
      evt = JSON.parse(rawPayload) as RealtimeBroadcastEvent;
    } catch {
      return;
    }

    // If the trigger truncated a large row (>7.4 KB), hydrate full row once.
    if (
      evt.truncated &&
      evt.eventType !== "DELETE" &&
      evt.id &&
      HYDRATE_TABLES.has(evt.table)
    ) {
      try {
        const pool = getSqlPool();
        const rows = (await pool.unsafe(
          `SELECT to_jsonb(t) AS row FROM public."${evt.table}" t WHERE id = $1::uuid LIMIT 1`,
          [evt.id],
        )) as Array<{ row: string | Record<string, unknown> }>;
        if (rows[0]?.row) {
          evt.new =
            typeof rows[0].row === "string"
              ? JSON.parse(rows[0].row)
              : rows[0].row;
          evt.truncated = false;
        }
      } catch {
        // Deliver compact envelope if hydration fails.
      }
    }

    for (const sub of this.subscribers.values()) {
      if (!evt.accountId || evt.accountId !== sub.accountId) continue;
      // Notifications are strictly user-scoped as well as account-scoped.
      if (evt.table === "notifications" && evt.userId && evt.userId !== sub.userId) {
        continue;
      }
      try {
        sub.send(evt);
      } catch {
        this.subscribers.delete(sub.id);
      }
    }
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
