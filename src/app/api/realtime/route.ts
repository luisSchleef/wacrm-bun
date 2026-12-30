import { getCurrentAccount, toErrorResponse } from '@/lib/auth/account';
import { SESSION_COOKIE_NAME } from '@/lib/auth/cookie-token';
import { verifySession } from '@/lib/auth/session-store';
import { getRealtimeHub } from '@/lib/realtime/hub';
import { getRequestCookie } from '@/server/context';

async function authenticateRealtime(request: Request) {
  const session = await verifySession(
    getRequestCookie(SESSION_COOKIE_NAME, request)
  );
  if (!session) {
    return {
      ok: false as const,
      response: Response.json({ error: 'Unauthorized' }, { status: 401 }),
    };
  }

  let ctx;
  try {
    ctx = await getCurrentAccount();
  } catch (err) {
    return { ok: false as const, response: toErrorResponse(err) };
  }

  if (ctx.userId !== session.user.id) {
    return {
      ok: false as const,
      response: Response.json({ error: 'Unauthorized' }, { status: 401 }),
    };
  }

  return { ok: true as const, session, ctx };
}

export async function HEAD(request: Request) {
  const auth = await authenticateRealtime(request);
  if (!auth.ok) return auth.response;

  return new Response(null, {
    status: 200,
    headers: {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    },
  });
}

export async function GET(request: Request) {
  const auth = await authenticateRealtime(request);
  if (!auth.ok) return auth.response;

  const { session, ctx } = auth;

  const encoder = new TextEncoder();
  const subId = crypto.randomUUID();
  const hub = getRealtimeHub();
  let unsubscribe: (() => void) | null = null;
  let keepalive: ReturnType<typeof setInterval> | null = null;
  let closed = false;

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const closeStream = () => {
        if (closed) return;
        closed = true;
        if (keepalive) {
          clearInterval(keepalive);
          keepalive = null;
        }
        if (unsubscribe) {
          unsubscribe();
          unsubscribe = null;
        }
        try {
          controller.close();
        } catch {
          // already closed
        }
      };

      const safeEnqueue = (text: string) => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(text));
        } catch {
          closeStream();
        }
      };

      // Initial comment so the browser EventSource opens immediately.
      safeEnqueue(': connected\n\n');

      unsubscribe = hub.subscribe({
        id: subId,
        sessionId: session.sessionId,
        accountId: ctx.accountId,
        userId: ctx.userId,
        send(evt) {
          const payload = {
            eventType: evt.eventType,
            table: evt.table,
            schema: 'public',
            new: evt.new,
            old: evt.old,
          };
          safeEnqueue(`data: ${JSON.stringify(payload)}\n\n`);
        },
        close: closeStream,
      });

      keepalive = setInterval(() => {
        if (closed) return;
        hub
          .verifySubscriber(subId)
          .then((ok) => {
            if (ok && !closed) {
              safeEnqueue(': keepalive\n\n');
            }
          })
          .catch(() => {
            closeStream();
          });
      }, 25_000);

      request.signal.addEventListener('abort', closeStream, { once: true });
    },
    cancel() {
      closed = true;
      if (keepalive) {
        clearInterval(keepalive);
        keepalive = null;
      }
      if (unsubscribe) {
        unsubscribe();
        unsubscribe = null;
      }
    },
  });

  return new Response(stream, {
    status: 200,
    headers: {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    },
  });
}
