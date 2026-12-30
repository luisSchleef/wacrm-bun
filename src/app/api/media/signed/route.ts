import { NextResponse } from 'next/server';
import {
  readStoredObject,
  verifySignedMediaParams,
} from '@/lib/storage/local-store';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const verified = verifySignedMediaParams(
    searchParams.get('bucket'),
    searchParams.get('path'),
    searchParams.get('exp'),
    searchParams.get('sig')
  );

  if (!verified) {
    return NextResponse.json(
      { error: 'Invalid or expired media link' },
      { status: 403 }
    );
  }

  const stored = await readStoredObject(verified.bucket, verified.path);
  if (!stored) {
    return NextResponse.json({ error: 'Media not found' }, { status: 404 });
  }

  return new Response(Buffer.from(stored.bytes), {
    status: 200,
    headers: {
      'Content-Type': stored.contentType,
      'Content-Length': String(stored.size),
      'Cache-Control': 'private, max-age=300',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
    },
  });
}
