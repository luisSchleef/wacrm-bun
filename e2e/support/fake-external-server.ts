import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from 'node:http';

export interface RecordedMetaMessage {
  id: string;
  phoneNumberId: string;
  authorization: string | null;
  body: Record<string, unknown>;
  receivedAt: string;
}

export interface RecordedAuthEmail {
  type: string;
  to: string;
  url: string;
  receivedAt: string;
}

export interface FakeExternalServer {
  port: number;
  baseUrl: string;
  stop: () => Promise<void>;
}

async function readJsonBody(
  req: IncomingMessage
): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  const text = Buffer.concat(chunks).toString('utf8');
  if (!text) return {};
  try {
    const parsed = JSON.parse(text) as unknown;
    return parsed && typeof parsed === 'object'
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

function sendJson(res: ServerResponse, status: number, payload: unknown): void {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'content-type': 'application/json',
    'content-length': String(Buffer.byteLength(body)),
  });
  res.end(body);
}

/**
 * Local-only fake external services server for E2E tests.
 * Replaces ONLY external network calls:
 *  - Meta Graph API (/v21.0/...)
 *  - Auth email webhook (/auth-email)
 *
 * Exposes /__e2e/* inspection endpoints so Playwright tests can assert
 * outbound Meta requests and retrieve password-recovery links without
 * touching real external providers.
 */
export async function startFakeExternalServer(
  port: number
): Promise<FakeExternalServer> {
  const metaMessages: RecordedMetaMessage[] = [];
  const authEmails: RecordedAuthEmail[] = [];
  const wabaPhones = new Map<string, string[]>();
  let seq = 0;

  const server: Server = createServer((req, res) => {
    void (async () => {
      const method = req.method ?? 'GET';
      const url = new URL(req.url ?? '/', `http://127.0.0.1:${port}`);
      const { pathname } = url;

      // Test inspection & reset endpoints
      if (pathname === '/__e2e/health') {
        sendJson(res, 200, { ok: true });
        return;
      }

      if (pathname === '/__e2e/register-phone' && method === 'POST') {
        const body = await readJsonBody(req);
        const wabaId = typeof body.wabaId === 'string' ? body.wabaId : '';
        const phoneNumberId =
          typeof body.phoneNumberId === 'string' ? body.phoneNumberId : '';
        if (wabaId && phoneNumberId) {
          const existing = wabaPhones.get(wabaId) ?? [];
          if (!existing.includes(phoneNumberId)) {
            existing.push(phoneNumberId);
            wabaPhones.set(wabaId, existing);
          }
        }
        sendJson(res, 200, { ok: true });
        return;
      }

      if (pathname === '/__e2e/meta-messages') {
        if (method === 'DELETE') {
          metaMessages.length = 0;
          sendJson(res, 200, { cleared: true });
          return;
        }
        if (method === 'GET') {
          sendJson(res, 200, { messages: metaMessages });
          return;
        }
      }

      if (pathname === '/__e2e/auth-emails') {
        if (method === 'DELETE') {
          authEmails.length = 0;
          sendJson(res, 200, { cleared: true });
          return;
        }
        if (method === 'GET') {
          const to = url.searchParams.get('to')?.toLowerCase();
          const type = url.searchParams.get('type');
          const filtered = authEmails.filter((item) => {
            if (to && item.to.toLowerCase() !== to) return false;
            if (type && item.type !== type) return false;
            return true;
          });
          sendJson(res, 200, { emails: filtered });
          return;
        }
      }

      // Auth email webhook receiver
      if (pathname === '/auth-email' && method === 'POST') {
        const body = await readJsonBody(req);
        if (
          typeof body.type === 'string' &&
          typeof body.to === 'string' &&
          typeof body.url === 'string'
        ) {
          authEmails.push({
            type: body.type,
            to: body.to,
            url: body.url,
            receivedAt: new Date().toISOString(),
          });
        }
        sendJson(res, 200, { ok: true });
        return;
      }

      // Meta Graph API simulation (/vNN.N/...)
      const graphMatch = pathname.match(/^\/v\d+\.\d+\/(.+)$/);
      if (graphMatch) {
        const rest = graphMatch[1];

        // POST /:phoneNumberId/messages
        const sendMatch = rest.match(/^([^/]+)\/messages$/);
        if (sendMatch && method === 'POST') {
          const phoneNumberId = sendMatch[1];
          const body = await readJsonBody(req);
          seq += 1;
          const messageId = `wamid.e2e.${seq}`;
          metaMessages.push({
            id: messageId,
            phoneNumberId,
            authorization: req.headers.authorization ?? null,
            body,
            receivedAt: new Date().toISOString(),
          });
          const to = typeof body.to === 'string' ? body.to : '';
          sendJson(res, 200, {
            messaging_product: 'whatsapp',
            contacts: [{ input: to, wa_id: to }],
            messages: [{ id: messageId }],
          });
          return;
        }

        // POST /:phoneNumberId/media
        const mediaUploadMatch = rest.match(/^([^/]+)\/media$/);
        if (mediaUploadMatch && method === 'POST') {
          seq += 1;
          sendJson(res, 200, { id: `media-e2e-${seq}` });
          return;
        }

        // GET /:wabaId/phone_numbers
        const wabaPhonesMatch = rest.match(/^([^/]+)\/phone_numbers$/);
        if (wabaPhonesMatch && method === 'GET') {
          const wabaId = wabaPhonesMatch[1];
          const registered = wabaPhones.get(wabaId) ?? ['100000000000001'];
          sendJson(res, 200, {
            data: registered.map((id) => ({
              id,
              display_phone_number: '+1 555-0100',
              verified_name: 'WACRM E2E Test',
              quality_rating: 'GREEN',
            })),
          });
          return;
        }

        // GET or POST /:wabaId/subscribed_apps
        const subscribedAppsMatch = rest.match(/^([^/]+)\/subscribed_apps$/);
        if (subscribedAppsMatch) {
          if (method === 'POST') {
            sendJson(res, 200, { success: true });
            return;
          }
          sendJson(res, 200, {
            data: [
              {
                whatsapp_business_api_data: {
                  id: 'e2e-meta-app',
                  name: 'WACRM E2E',
                },
              },
            ],
          });
          return;
        }

        // POST /:phoneNumberId/register
        if (rest.endsWith('/register') && method === 'POST') {
          sendJson(res, 200, { success: true });
          return;
        }

        // GET /debug_token
        if (rest === 'debug_token' && method === 'GET') {
          sendJson(res, 200, {
            data: {
              is_valid: true,
              app_id: 'e2e-meta-app',
            },
          });
          return;
        }

        // GET /:phoneNumberId (phone info & health)
        const singleIdMatch = rest.match(/^(\d+)$/);
        if (singleIdMatch && method === 'GET') {
          sendJson(res, 200, {
            id: singleIdMatch[1],
            display_phone_number: '+1 555-0100',
            verified_name: 'WACRM E2E Test',
            quality_rating: 'GREEN',
            whatsapp_business_manager_messaging_limit: 'TIER_1K',
          });
          return;
        }
      }

      sendJson(res, 404, {
        error: `Unhandled fake external route: ${method} ${pathname}`,
      });
    })().catch((err: unknown) => {
      sendJson(res, 500, {
        error:
          err instanceof Error ? err.message : 'Internal fake server error',
      });
    });
  });

  await new Promise<void>((resolveListen, rejectListen) => {
    server.once('error', rejectListen);
    server.listen(port, '127.0.0.1', () => {
      server.off('error', rejectListen);
      resolveListen();
    });
  });

  const addr = server.address();
  const actualPort = addr && typeof addr !== 'string' ? addr.port : port;

  return {
    port: actualPort,
    baseUrl: `http://127.0.0.1:${actualPort}`,
    stop: async () => {
      await new Promise<void>((resolveClose) => {
        server.close(() => resolveClose());
      });
    },
  };
}
