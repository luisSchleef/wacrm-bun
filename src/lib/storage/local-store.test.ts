import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import {
  createSignedMediaUrl,
  deleteStoredObjects,
  getStorageRoot,
  readStoredObject,
  verifySignedMediaParams,
  writeStoredObject,
} from './local-store';

const ACCOUNT = '11111111-2222-3333-4444-555555555555';
let tempRoot = '';

beforeEach(() => {
  tempRoot = mkdtempSync(join(tmpdir(), 'wacrm-storage-test-'));
  process.env.STORAGE_DIR = tempRoot;
  process.env.AUTH_SECRET = 'storage-test-secret-0123456789abcdef';
});

afterEach(() => {
  delete process.env.STORAGE_DIR;
  delete process.env.AUTH_SECRET;
  rmSync(tempRoot, { recursive: true, force: true });
});

describe('local private storage', () => {
  it('resolves absolute, relative and default storage roots at runtime', () => {
    expect(getStorageRoot()).toBe(tempRoot);
    process.env.STORAGE_DIR = ' uploads ';
    expect(getStorageRoot()).toBe(join(process.cwd(), 'uploads'));
    delete process.env.STORAGE_DIR;
    expect(getStorageRoot()).toBe(join(process.cwd(), 'data', 'storage'));
  });

  it('writes, reads, and deletes account-scoped objects', async () => {
    const path = `account-${ACCOUNT}/1700000000000-photo.png`;
    const payload = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);

    await writeStoredObject('chat-media', path, payload, {
      contentType: 'image/png',
      upsert: false,
    });

    const loaded = await readStoredObject('chat-media', path);
    expect(loaded).not.toBeNull();
    expect(loaded!.contentType).toBe('image/png');
    expect(loaded!.bytes).toEqual(payload);

    await expect(
      writeStoredObject('chat-media', path, payload, { upsert: false })
    ).rejects.toThrow(/already exists/i);

    await deleteStoredObjects('chat-media', [path]);
    expect(await readStoredObject('chat-media', path)).toBeNull();
  });

  it('blocks path traversal and unknown buckets', async () => {
    await expect(
      writeStoredObject(
        'chat-media',
        `account-${ACCOUNT}/../escape.png`,
        new Uint8Array([1])
      )
    ).rejects.toThrow();

    await expect(
      writeStoredObject(
        'secrets',
        `account-${ACCOUNT}/x.png`,
        new Uint8Array([1])
      )
    ).rejects.toThrow();
  });

  it('signs and verifies temporary media URLs and rejects tampered/expired links', () => {
    const path = `account-${ACCOUNT}/doc.pdf`;
    const url = new URL(
      createSignedMediaUrl('chat-media', path, 300, 'https://crm.example.com')
    );

    const ok = verifySignedMediaParams(
      url.searchParams.get('bucket'),
      url.searchParams.get('path'),
      url.searchParams.get('exp'),
      url.searchParams.get('sig')
    );
    expect(ok).toEqual({ bucket: 'chat-media', path });

    // Tampered path fails HMAC.
    expect(
      verifySignedMediaParams(
        url.searchParams.get('bucket'),
        `account-${ACCOUNT}/other.pdf`,
        url.searchParams.get('exp'),
        url.searchParams.get('sig')
      )
    ).toBeNull();

    // Expired timestamp fails.
    expect(
      verifySignedMediaParams(
        url.searchParams.get('bucket'),
        url.searchParams.get('path'),
        url.searchParams.get('exp'),
        url.searchParams.get('sig'),
        Number(url.searchParams.get('exp')) + 1
      )
    ).toBeNull();
  });
});
