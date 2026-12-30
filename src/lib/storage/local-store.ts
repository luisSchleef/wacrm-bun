import { createHmac, timingSafeEqual } from 'node:crypto';
import { mkdir, rename, rm, stat } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { isMediaBucket, parseMediaObject, type MediaBucket } from './media-ref';

export const DEFAULT_MAX_FILE_BYTES = 16 * 1024 * 1024;

const MIME_BY_EXT: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
  svg: 'image/svg+xml',
  mp4: 'video/mp4',
  '3gp': 'video/3gpp',
  ogg: 'audio/ogg',
  opus: 'audio/ogg',
  mp3: 'audio/mpeg',
  m4a: 'audio/mp4',
  aac: 'audio/aac',
  amr: 'audio/amr',
  wav: 'audio/wav',
  pdf: 'application/pdf',
  txt: 'text/plain',
  csv: 'text/csv',
  doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
};

export function getStorageRoot(): string {
  const configured = process.env.STORAGE_DIR?.trim();
  return resolve(configured || join(process.cwd(), 'data', 'storage'));
}

function resolveObjectPath(bucket: string, objectPath: string): string {
  const segments = objectPath.split('/').filter(Boolean);
  const parsed = parseMediaObject(bucket, segments);
  if (!parsed) {
    throw new Error(
      `Invalid storage object reference: ${bucket}/${objectPath}`
    );
  }
  const root = getStorageRoot();
  const full = resolve(root, parsed.bucket, parsed.path);
  if (!full.startsWith(`${root}/`) && full !== root) {
    throw new Error('Path traversal blocked');
  }
  return full;
}

export function guessContentType(objectPath: string): string {
  const ext = objectPath.split('.').pop()?.toLowerCase() ?? '';
  return MIME_BY_EXT[ext] ?? 'application/octet-stream';
}

export async function writeStoredObject(
  bucket: string,
  objectPath: string,
  data: Blob | File | ArrayBuffer | Uint8Array | Buffer,
  options?: { upsert?: boolean; contentType?: string }
): Promise<{ path: string }> {
  if (!isMediaBucket(bucket)) {
    throw new Error(`Unknown storage bucket: ${bucket}`);
  }
  const fullPath = resolveObjectPath(bucket, objectPath);
  const bytes =
    data instanceof Uint8Array
      ? data
      : data instanceof ArrayBuffer
        ? new Uint8Array(data)
        : new Uint8Array(await data.arrayBuffer());

  if (bytes.byteLength > DEFAULT_MAX_FILE_BYTES) {
    throw new Error('File exceeds maximum allowed size (16 MB)');
  }

  if (options?.upsert === false) {
    try {
      await stat(fullPath);
      throw new Error('Object already exists');
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code !== 'ENOENT') throw err;
    }
  }

  await mkdir(dirname(fullPath), { recursive: true });
  const tempPath = `${fullPath}.tmp-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  await Bun.write(tempPath, bytes);
  await rename(tempPath, fullPath);

  if (options?.contentType) {
    await Bun.write(
      `${fullPath}.meta.json`,
      JSON.stringify({ contentType: options.contentType })
    );
  }

  return { path: objectPath };
}

export async function readStoredObject(
  bucket: MediaBucket,
  objectPath: string
): Promise<{ bytes: Uint8Array; contentType: string; size: number } | null> {
  const fullPath = resolveObjectPath(bucket, objectPath);
  const file = Bun.file(fullPath);
  if (!(await file.exists())) return null;

  let contentType = guessContentType(objectPath);
  const metaFile = Bun.file(`${fullPath}.meta.json`);
  if (await metaFile.exists()) {
    try {
      const meta = (await metaFile.json()) as { contentType?: string };
      if (meta.contentType) contentType = meta.contentType;
    } catch {
      // fall back to extension guess
    }
  }

  const bytes = new Uint8Array(await file.arrayBuffer());
  return { bytes, contentType, size: bytes.byteLength };
}

export async function deleteStoredObjects(
  bucket: string,
  paths: string[]
): Promise<{ path: string }[]> {
  if (!isMediaBucket(bucket)) {
    throw new Error(`Unknown storage bucket: ${bucket}`);
  }
  const removed: { path: string }[] = [];
  for (const objectPath of paths) {
    const fullPath = resolveObjectPath(bucket, objectPath);
    await rm(fullPath, { force: true });
    await rm(`${fullPath}.meta.json`, { force: true });
    removed.push({ path: objectPath });
  }
  return removed;
}

// ------------------------------------------------------------
// Signed URLs for external fetchers (e.g. Meta Cloud API 24h media)
// ------------------------------------------------------------

function signingSecret(): string {
  const secret =
    process.env.AUTH_SECRET?.trim() || process.env.ENCRYPTION_KEY?.trim();
  if (!secret) {
    throw new Error(
      'AUTH_SECRET or ENCRYPTION_KEY must be set to sign media URLs'
    );
  }
  return secret;
}

function signMediaPayload(bucket: string, path: string, exp: number): string {
  return createHmac('sha256', signingSecret())
    .update(`media:${bucket}:${path}:${exp}`)
    .digest('base64url');
}

export function createSignedMediaUrl(
  bucket: MediaBucket,
  objectPath: string,
  ttlSeconds: number,
  origin?: string
): string {
  // Validate path shape before signing.
  resolveObjectPath(bucket, objectPath);
  const exp = Math.floor(Date.now() / 1000) + ttlSeconds;
  const sig = signMediaPayload(bucket, objectPath, exp);
  const base =
    origin?.replace(/\/$/, '') ||
    process.env.NEXT_PUBLIC_SITE_URL?.replace(/\/$/, '') ||
    'http://localhost:3000';
  const params = new URLSearchParams({
    bucket,
    path: objectPath,
    exp: String(exp),
    sig,
  });
  return `${base}/api/media/signed?${params.toString()}`;
}

export function verifySignedMediaParams(
  bucket: string | null,
  objectPath: string | null,
  expStr: string | null,
  sig: string | null,
  nowSec: number = Math.floor(Date.now() / 1000)
): { bucket: MediaBucket; path: string } | null {
  if (!bucket || !objectPath || !expStr || !sig) return null;
  if (!isMediaBucket(bucket)) return null;

  const exp = Number(expStr);
  if (!Number.isFinite(exp) || exp <= nowSec) return null;

  const segments = objectPath.split('/').filter(Boolean);
  const ref = parseMediaObject(bucket, segments);
  if (!ref) return null;

  let expected: string;
  try {
    expected = signMediaPayload(ref.bucket, ref.path, exp);
  } catch {
    return null;
  }

  const sigBuf = Buffer.from(sig);
  const expBuf = Buffer.from(expected);
  if (sigBuf.length !== expBuf.length || !timingSafeEqual(sigBuf, expBuf)) {
    return null;
  }

  return { bucket: ref.bucket, path: ref.path };
}
