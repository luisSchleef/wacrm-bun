import { randomUUID } from "node:crypto";
import { getCurrentAccount, toErrorResponse } from "@/lib/auth/account";
import { getRealtimeHub } from "@/lib/realtime/hub";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  let ctx;
  try {
    ctx = await getCurrentAccount();
  } catch (err) {
    return toErrorResponse(err);
  }

  const encoder = new TextEncoder();
  const subId = randomUUID();
  let unsubscribe: (() => void) | null = null;
  let keepalive: ReturnType<typeof setInterval> | null = null;

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const cleanup = () => {
        if (keepalive) {
          clearInterval(keepalive);
          keepalive = null;
        }
        if (unsubscribe) {
          unsubscribe();
          unsubscribe = null;
        }
      };

      const safeEnqueue = (text: string) => {
        try {
          controller.enqueue(encoder.encode(text));
        } catch {
          cleanup();
        }
      };

      // Initial comment so the browser EventSource opens immediately.
      safeEnqueue(": connected\n\n");

      unsubscribe = getRealtimeHub().subscribe({
        id: subId,
        accountId: ctx.accountId,
        userId: ctx.userId,
        send(evt) {
          const payload = {
            eventType: evt.eventType,
            table: evt.table,
            schema: "public",
            new: evt.new,
            old: evt.old,
          };
          safeEnqueue(`data: ${JSON.stringify(payload)}\n\n`);
        },
      });

      keepalive = setInterval(() => {
        safeEnqueue(": keepalive\n\n");
      }, 25_000);

      request.signal.addEventListener(
        "abort",
        () => {
          cleanup();
          try {
            controller.close();
          } catch {
            // already closed
          }
        },
        { once: true },
      );
    },
    cancel() {
      if (keepalive) clearInterval(keepalive);
      if (unsubscribe) unsubscribe();
    },
  });

  return new Response(stream, {
    status: 200,
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
}
