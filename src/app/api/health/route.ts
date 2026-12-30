import { supabaseAdmin } from '@/lib/flows/admin-client';
import {
  DATABASE_PROBE_CACHE_MS,
  buildHealthReport,
  cacheProbe,
  probeDatabase,
} from '@/lib/health/report';
import { version } from '../../../../package.json';

const checkDatabase = cacheProbe(
  () => probeDatabase(supabaseAdmin),
  DATABASE_PROBE_CACHE_MS
);

export async function GET() {
  const report = buildHealthReport(version, await checkDatabase());
  return Response.json(report, {
    status: report.status === 'ok' ? 200 : 503,
    headers: { 'Cache-Control': 'no-store' },
  });
}
