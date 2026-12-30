import { beforeEach, describe, expect, it, vi } from 'bun:test';

type SubInput = {
  id: string;
  sessionId: string;
  accountId: string;
  userId: string;
  send: (evt: {
    eventType: string;
    table: string;
    new: unknown;
    old: unknown;
  }) => void;
  close: () => void;
};

const h = vi.hoisted(() => ({
  session: {
    user: { id: 'user-1', email: 'a@test.com' },
    sessionId: 'sess-1',
    expiresAt: Math.floor(Date.now() / 1000) + 3600,
  } as {
    user: { id: string; email: string };
    sessionId: string;
    expiresAt: number;
  } | null,
  account: { userId: 'user-1', accountId: 'acc-1', role: 'owner' },
  subscribers: new Map<string, SubInput>(),
  subscribeCount: 0,
  unsubscribeCount: 0,
  verifyResult: true,
}));

vi.mock('@/lib/auth/session-store', () => ({
  verifySession: async () => h.session,
}));

vi.mock('@/lib/auth/account', () => ({
  getCurrentAccount: async () => h.account,
  toErrorResponse: () => Response.json({ error: 'error' }, { status: 500 }),
}));

vi.mock('@/lib/realtime/hub', () => ({
  getRealtimeHub: () => ({
    subscribe(sub: SubInput) {
      h.subscribeCount += 1;
      h.subscribers.set(sub.id, sub);
      return () => {
        if (h.subscribers.delete(sub.id)) {
          h.unsubscribeCount += 1;
        }
      };
    },
    async verifySubscriber(id: string) {
      if (!h.verifyResult) {
        const sub = h.subscribers.get(id);
        sub?.close();
        return false;
      }
      return true;
    },
  }),
}));

import { GET, HEAD } from './route';

beforeEach(() => {
  h.session = {
    user: { id: 'user-1', email: 'a@test.com' },
    sessionId: 'sess-1',
    expiresAt: Math.floor(Date.now() / 1000) + 3600,
  };
  h.account = { userId: 'user-1', accountId: 'acc-1', role: 'owner' };
  h.subscribers.clear();
  h.subscribeCount = 0;
  h.unsubscribeCount = 0;
  h.verifyResult = true;
});

describe('/api/realtime — HEAD, disconnect cleanup, and live revocation', () => {
  it('HEAD returns 200 SSE headers without creating any hub subscription', async () => {
    const res = await HEAD(
      new Request('http://127.0.0.1/api/realtime', { method: 'HEAD' })
    );
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('text/event-stream');
    expect(res.headers.get('cache-control')).toBe('no-cache, no-transform');
    expect(res.body).toBeNull();
    expect(h.subscribeCount).toBe(0);
    expect(h.subscribers.size).toBe(0);
  });

  it('HEAD rejects unauthenticated callers with 401', async () => {
    h.session = null;
    const res = await HEAD(
      new Request('http://127.0.0.1/api/realtime', { method: 'HEAD' })
    );
    expect(res.status).toBe(401);
    expect(h.subscribeCount).toBe(0);
  });

  it('GET streams events and unsubscribes immediately when the client disconnects', async () => {
    const controller = new AbortController();
    const res = await GET(
      new Request('http://127.0.0.1/api/realtime', {
        signal: controller.signal,
      })
    );
    expect(res.status).toBe(200);
    expect(h.subscribeCount).toBe(1);
    expect(h.subscribers.size).toBe(1);

    const reader = res.body!.getReader();
    const decoder = new TextDecoder();

    const first = await reader.read();
    expect(decoder.decode(first.value)).toBe(': connected\n\n');

    // Emit an event and read it
    const sub = [...h.subscribers.values()][0];
    sub.send({
      eventType: 'INSERT',
      table: 'messages',
      new: { id: 'm1' },
      old: null,
    });
    const evtChunk = await reader.read();
    expect(decoder.decode(evtChunk.value)).toContain('"id":"m1"');

    // Client disconnects -> must unsubscribe immediately and close stream
    controller.abort();
    const done = await reader.read();
    expect(done.done).toBe(true);
    expect(h.subscribers.size).toBe(0);
    expect(h.unsubscribeCount).toBe(1);
  });

  it('closes the live SSE stream and unsubscribes when membership or session is revoked', async () => {
    const res = await GET(new Request('http://127.0.0.1/api/realtime'));
    expect(res.status).toBe(200);
    expect(h.subscribers.size).toBe(1);

    const reader = res.body!.getReader();
    await reader.read(); // ': connected\n\n'

    // Simulate hub revoking the subscriber (session revoked or membership removed)
    const sub = [...h.subscribers.values()][0];
    sub.close();

    const done = await reader.read();
    expect(done.done).toBe(true);
    expect(h.subscribers.size).toBe(0);
    expect(h.unsubscribeCount).toBe(1);
  });
});
