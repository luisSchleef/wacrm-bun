import { NextResponse } from 'next/server';
import { getCurrentAccount, toErrorResponse } from '@/lib/auth/account';
import { requireApiKey } from '@/lib/auth/api-context';
import { toApiErrorResponse } from '@/lib/api/v1/respond';
import { getT } from '@/lib/i18n/translate';
import { parseMediaObject } from '@/lib/storage/media-ref';
import {
  accountOwnsMedia,
  adminMediaAccessDeps,
  UI_MEDIA_URL_TTL_SECONDS,
} from '@/lib/storage/media-access';
import { readStoredObject } from '@/lib/storage/local-store';

const t = getT('Api');

const CACHE_SECONDS = Math.floor(UI_MEDIA_URL_TTL_SECONDS / 3);

function notFound(): NextResponse {
  return NextResponse.json({ error: t('media.notFound') }, { status: 404 });
}

async function callerAccountId(
  request: Request
): Promise<{ accountId: string } | { response: NextResponse }> {
  if (request.headers.get('authorization')) {
    try {
      const ctx = await requireApiKey(request, 'messages:read');
      return { accountId: ctx.accountId };
    } catch (err) {
      return { response: toApiErrorResponse(err) };
    }
  }
  try {
    const ctx = await getCurrentAccount();
    return { accountId: ctx.accountId };
  } catch (err) {
    return { response: toErrorResponse(err) };
  }
}

export async function GET(
  request: Request,
  { params }: { params: Promise<{ bucket: string; path: string[] }> }
) {
  const { bucket, path } = await params;

  const caller = await callerAccountId(request);
  if ('response' in caller) return caller.response;

  const ref = parseMediaObject(bucket, path ?? []);
  if (!ref) return notFound();

  if (
    !(await accountOwnsMedia(ref.owner, caller.accountId, adminMediaAccessDeps))
  ) {
    return notFound();
  }

  const stored = await readStoredObject(ref.bucket, ref.path);
  if (!stored) return notFound();

  return new Response(Buffer.from(stored.bytes), {
    status: 200,
    headers: {
      'Content-Type': stored.contentType,
      'Content-Length': String(stored.size),
      'Cache-Control': `private, max-age=${CACHE_SECONDS}`,
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
    },
  });
}
