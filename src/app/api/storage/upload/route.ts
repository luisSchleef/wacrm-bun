import { NextResponse } from 'next/server';
import { getCurrentAccount, toErrorResponse } from '@/lib/auth/account';
import { hasMinRole } from '@/lib/auth/roles';
import { writeStoredObject } from '@/lib/storage/local-store';
import { parseMediaObject } from '@/lib/storage/media-ref';

export const dynamic = 'force-dynamic';

export async function POST(request: Request) {
  let ctx;
  try {
    ctx = await getCurrentAccount();
  } catch (err) {
    return toErrorResponse(err);
  }

  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return NextResponse.json(
      { error: 'Expected multipart form data' },
      { status: 400 }
    );
  }

  const bucket = String(form.get('bucket') ?? '');
  const path = String(form.get('path') ?? '');
  const upsert = String(form.get('upsert') ?? 'false') === 'true';
  const file = form.get('file');

  if (!(file instanceof Blob)) {
    return NextResponse.json({ error: 'Missing file' }, { status: 400 });
  }

  const segments = path.split('/').filter(Boolean);
  const ref = parseMediaObject(bucket, segments);
  if (!ref) {
    return NextResponse.json(
      { error: 'Invalid storage path' },
      { status: 400 }
    );
  }

  if (ref.bucket === 'avatars') {
    if (
      ref.owner.kind !== 'user' ||
      ref.owner.id !== ctx.userId.toLowerCase()
    ) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    }
  } else {
    // Mirrors migration 055: chat-media and flow-media writes require agent+.
    if (!hasMinRole(ctx.role, 'agent')) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    }
    const ownsAccount =
      ref.owner.kind === 'account' &&
      ref.owner.id === ctx.accountId.toLowerCase();
    const ownsLegacyFlow =
      ref.bucket === 'flow-media' &&
      ref.owner.kind === 'user' &&
      ref.owner.id === ctx.userId.toLowerCase();
    if (!ownsAccount && !ownsLegacyFlow) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    }
  }

  try {
    const saved = await writeStoredObject(ref.bucket, ref.path, file, {
      upsert,
      contentType: file.type || undefined,
    });
    return NextResponse.json(
      { path: saved.path },
      { status: 201, headers: { 'Cache-Control': 'no-store' } }
    );
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Upload failed' },
      { status: 400 }
    );
  }
}
