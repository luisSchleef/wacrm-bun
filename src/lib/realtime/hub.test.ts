import { describe, expect, it, vi } from 'bun:test';
import { RealtimeHub, type RealtimeBroadcastEvent } from './hub';

function makeMessageEvent(accountId: string, text = 'hi'): string {
  return JSON.stringify({
    table: 'messages',
    eventType: 'INSERT',
    accountId,
    userId: null,
    conversationId: 'conv-1',
    new: { id: 'm-1', content_text: text },
    old: {},
  });
}

describe('RealtimeHub authorization and revocation', () => {
  it('blocks delivery and closes stream when session is revoked or expired before event', async () => {
    let sessionActive = true;
    const hub = new RealtimeHub({
      autoListen: false,
      authorize: async () => sessionActive,
    });

    const received: RealtimeBroadcastEvent[] = [];
    const close = vi.fn();

    hub.subscribe({
      id: 'sub-1',
      sessionId: 'sess-1',
      userId: 'user-1',
      accountId: 'acct-1',
      send: (evt) => received.push(evt),
      close,
    });

    await hub.handleNotification(makeMessageEvent('acct-1', 'before-revoke'));
    expect(received).toHaveLength(1);
    expect(close).not.toHaveBeenCalled();

    // Revoke session while SSE remains open.
    sessionActive = false;
    await hub.handleNotification(makeMessageEvent('acct-1', 'after-revoke'));

    expect(received).toHaveLength(1);
    expect(close).toHaveBeenCalledTimes(1);
    expect(hub.subscriberCount).toBe(0);
  });

  it('closes matching subscriber immediately on session_revoked control event', async () => {
    const hub = new RealtimeHub({
      autoListen: false,
      authorize: async () => true,
    });
    const closeA = vi.fn();
    const closeB = vi.fn();

    hub.subscribe({
      id: 'sub-a',
      sessionId: 'sess-a',
      userId: 'user-a',
      accountId: 'acct-1',
      send: vi.fn(),
      close: closeA,
    });
    hub.subscribe({
      id: 'sub-b',
      sessionId: 'sess-b',
      userId: 'user-a',
      accountId: 'acct-1',
      send: vi.fn(),
      close: closeB,
    });

    await hub.handleNotification(
      JSON.stringify({
        kind: 'session_revoked',
        sessionId: 'sess-a',
        userId: 'user-a',
      })
    );

    expect(closeA).toHaveBeenCalledTimes(1);
    expect(closeB).not.toHaveBeenCalled();
    expect(hub.subscriberCount).toBe(1);
  });

  it('closes subscriber immediately on membership_changed when detached/removed from account', async () => {
    const hub = new RealtimeHub({
      autoListen: false,
      authorize: async () => true,
    });
    const closeRemoved = vi.fn();
    const closeRemaining = vi.fn();

    hub.subscribe({
      id: 'sub-removed',
      sessionId: 'sess-2',
      userId: 'user-2',
      accountId: 'acct-1',
      send: vi.fn(),
      close: closeRemoved,
    });
    hub.subscribe({
      id: 'sub-owner',
      sessionId: 'sess-1',
      userId: 'user-1',
      accountId: 'acct-1',
      send: vi.fn(),
      close: closeRemaining,
    });

    await hub.handleNotification(
      JSON.stringify({
        kind: 'membership_changed',
        userId: 'user-2',
        accountId: 'acct-personal-2',
        oldAccountId: 'acct-1',
      })
    );

    expect(closeRemoved).toHaveBeenCalledTimes(1);
    expect(closeRemaining).not.toHaveBeenCalled();
    expect(hub.subscriberCount).toBe(1);
  });

  it('enforces private per-user notification isolation and fails closed when userId is missing', async () => {
    const hub = new RealtimeHub({
      autoListen: false,
      authorize: async () => true,
    });
    const gotA: RealtimeBroadcastEvent[] = [];
    const gotB: RealtimeBroadcastEvent[] = [];

    hub.subscribe({
      id: 'sub-a',
      sessionId: 'sess-a',
      userId: 'user-a',
      accountId: 'acct-1',
      send: (e) => gotA.push(e),
      close: vi.fn(),
    });
    hub.subscribe({
      id: 'sub-b',
      sessionId: 'sess-b',
      userId: 'user-b',
      accountId: 'acct-1',
      send: (e) => gotB.push(e),
      close: vi.fn(),
    });

    // Private notification addressed to user-a only.
    await hub.handleNotification(
      JSON.stringify({
        table: 'notifications',
        eventType: 'INSERT',
        accountId: 'acct-1',
        userId: 'user-a',
        conversationId: null,
        new: { id: 'n-1', user_id: 'user-a', title: 'Assigned to you' },
        old: {},
      })
    );
    expect(gotA).toHaveLength(1);
    expect(gotB).toHaveLength(0);

    // Notification missing userId fails closed (delivered to nobody).
    await hub.handleNotification(
      JSON.stringify({
        table: 'notifications',
        eventType: 'INSERT',
        accountId: 'acct-1',
        userId: null,
        conversationId: null,
        new: { id: 'n-2', title: 'Broken' },
        old: {},
      })
    );
    expect(gotA).toHaveLength(1);
    expect(gotB).toHaveLength(0);
  });

  it('verifySubscriber terminates expired subscribers on heartbeat checks', async () => {
    let valid = true;
    const hub = new RealtimeHub({
      autoListen: false,
      authorize: async () => valid,
    });
    const close = vi.fn();

    hub.subscribe({
      id: 'sub-hb',
      sessionId: 'sess-hb',
      userId: 'user-1',
      accountId: 'acct-1',
      send: vi.fn(),
      close,
    });

    expect(await hub.verifySubscriber('sub-hb')).toBe(true);
    expect(close).not.toHaveBeenCalled();

    valid = false;
    expect(await hub.verifySubscriber('sub-hb')).toBe(false);
    expect(close).toHaveBeenCalledTimes(1);
    expect(hub.subscriberCount).toBe(0);
  });
});
