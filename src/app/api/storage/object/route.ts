import { NextResponse } from 'next/server';
import { getCurrentAccount, toErrorResponse } from '@/lib/auth/account';
import { hasMinRole } from '@/lib/auth/roles';
import { deleteStoredObjects } from '@/lib/storage/local-store';
import { parseMediaObject } from '@/lib/storage/media-ref';

export const dynamic = 'force-dynamic';

export async function DELETE(request: Request) {
  let ctx;
  try {
    ctx = await getCurrentAccount();
  } catch (err) {
    return toErrorResponse(err);
  }

  let body: { bucket?: string; paths?: string[] };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
  }

  const bucket = String(body.bucket ?? '');
  const paths = Array.isArray(body.paths) ? body.paths : [];
  if (!bucket || paths.length === 0) {
    return NextResponse.json(
      { error: 'bucket and paths are required' },
      { status: 400 }
    );
  }

  const validatedPaths: string[] = [];
  for (const rawPath of paths) {
    if (typeof rawPath !== 'string') continue;
    const ref = parseMediaObject(bucket, rawPath.split('/').filter(Boolean));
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
    validatedPaths.push(ref.path);
  }

  const removed = await deleteStoredObjects(bucket, validatedPaths);
  return NextResponse.json(
    { removed },
    { status: 200, headers: { 'Cache-Control': 'no-store' } }
  );
}
