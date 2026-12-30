import { serve } from 'bun';
import { version } from '../../package.json';
import { dbAdmin } from '../../src/lib/db/admin';
import {
  SESSION_COOKIE_NAME,
  sessionCookieOptions,
} from '../../src/lib/auth/cookie-token';
import { verifySession } from '../../src/lib/auth/session-store';
import {
  buildHealthReport,
  cacheProbe,
  DATABASE_PROBE_CACHE_MS,
  probeDatabase,
} from '../../src/lib/health/report';

const database = new URL(process.env.DATABASE_URL || '');
if (
  database.hostname !== '127.0.0.1' ||
  !/^\/wacrm_e2e_[a-z0-9_]+$/.test(database.pathname) ||
  database.search ||
  !process.env.AUTH_SECRET
) {
  throw new Error(
    'Use a disposable local wacrm_e2e_* database and a test AUTH_SECRET'
  );
}
const checkDatabase = cacheProbe(
  () => probeDatabase(dbAdmin),
  DATABASE_PROBE_CACHE_MS
);
const headers = { 'Cache-Control': 'no-store' };

const server = serve({
  hostname: '127.0.0.1',
  port: 0,
  routes: {
    '/api/health': {
      async GET() {
        const report = buildHealthReport(version, await checkDatabase());
        return Response.json(report, {
          headers,
          status: report.status === 'ok' ? 200 : 503,
        });
      },
    },
    '/api/auth/session': {
      async GET(req) {
        const session = await verifySession(
          req.cookies.get(SESSION_COOKIE_NAME)
        );
        if (!session) return Response.json({ user: null }, { headers });
        const refresh = session.refreshedCookie;
        if (refresh) {
          req.cookies.set(
            SESSION_COOKIE_NAME,
            refresh.value,
            sessionCookieOptions(refresh.expiresAt)
          );
        }
        return Response.json(
          { user: session.user, expires_at: session.expiresAt },
          { headers }
        );
      },
    },
  },
  fetch: () => new Response(null, { status: 404, headers }),
  error: () => new Response(null, { status: 500, headers }),
});
console.log(server.url.href);
