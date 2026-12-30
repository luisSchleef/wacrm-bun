/**
 * Migrate an existing Supabase WACRM database and Storage buckets to the
 * autonomous Bun + PostgreSQL 17 stack without modifying the source database.
 *
 * Environment variables:
 *   SOURCE_DATABASE_URL              Read-only Postgres URL of the source DB
 *   DATABASE_URL                     Target PostgreSQL 17 URL (migrations applied first)
 *   STORAGE_DIR                      Target local storage root (default ./data/storage)
 *   SOURCE_STORAGE_DIR               Optional: local directory containing <bucket>/<path> files
 *   SOURCE_SUPABASE_URL              Optional: source Supabase API URL to download media
 *   SOURCE_SUPABASE_SERVICE_ROLE_KEY Optional: source service-role key for Storage downloads
 *
 * Usage:
 *   bun run db:import-supabase -- --dry-run
 *   bun run db:import-supabase [--skip-storage]
 *   bun run db:import-supabase -- --verify [--skip-storage]
 */

import { CryptoHasher } from 'bun';
import { join, resolve } from 'node:path';
import {
  readStoredObject,
  writeStoredObject,
} from '../src/lib/storage/local-store.ts';
import {
  isMediaBucket,
  parseMediaObject,
} from '../src/lib/storage/media-ref.ts';

// Tables ordered parent-before-child so FK constraints stay satisfied.
const PUBLIC_TABLES_ORDERED = [
  'accounts',
  'profiles',
  'account_invitations',
  'tags',
  'custom_fields',
  'contacts',
  'contact_tags',
  'contact_custom_values',
  'contact_notes',
  'whatsapp_config',
  'message_templates',
  'pipelines',
  'pipeline_stages',
  'conversations',
  'messages',
  'message_reactions',
  'deals',
  'broadcasts',
  'broadcast_recipients',
  'automations',
  'automation_steps',
  'automation_logs',
  'automation_pending_executions',
  'flows',
  'flow_nodes',
  'flow_runs',
  'flow_run_events',
  'member_presence',
  'api_keys',
  'notifications',
  'webhook_endpoints',
  'ai_configs',
  'ai_knowledge_documents',
  'ai_knowledge_chunks',
  'ai_usage_log',
  'quick_replies',
  'pending_message_statuses',
] as const;

const PRIMARY_KEY_COL: Record<string, string> = {
  member_presence: 'user_id',
};

const AUTH_USER_COLS = [
  'id',
  'email',
  'encrypted_password',
  'email_confirmed_at',
  'raw_user_meta_data',
  'raw_app_meta_data',
  'created_at',
  'updated_at',
];

const MEDIA_BUCKETS = ['avatars', 'flow-media', 'chat-media'] as const;

interface ColumnMeta {
  column_name: string;
  udt_name: string;
  is_generated: string;
}

interface TableCopyStats {
  schema: string;
  table: string;
  sourceRows: number;
  inserted: number;
  unchanged: number;
  conflicts: number;
}

interface TableParityResult {
  schema: string;
  table: string;
  sourceCount: number;
  targetCount: number;
  missingKeys: number;
  extraKeys: number;
  mismatchedRows: number;
  ok: boolean;
}

interface StorageCopyResult {
  total: number;
  copied: number;
  verified: number;
  failed: number;
  missing: number;
  mismatched: number;
  errors: string[];
  ok: boolean;
}

function requiredEnv(name: string): string {
  const val = process.env[name]?.trim();
  if (!val) throw new Error(`${name} must be set`);
  return val;
}

function parseFlags(argv: string[]) {
  return {
    dryRun: argv.includes('--dry-run'),
    verifyOnly: argv.includes('--verify'),
    skipStorage: argv.includes('--skip-storage'),
  };
}

function pkFor(table: string): string {
  return PRIMARY_KEY_COL[table] ?? 'id';
}

function sha256Bytes(bytes: Uint8Array): string {
  return new CryptoHasher('sha256').update(bytes).digest('hex');
}

function pgCastForUdt(udt: string): string {
  switch (udt) {
    case 'jsonb':
      return '::text::jsonb';
    case 'json':
      return '::text::json';
    case 'uuid':
      return '::uuid';
    case 'timestamptz':
      return '::timestamptz';
    case 'date':
      return '::date';
    case '_text':
      return '::text[]';
    case '_uuid':
      return '::uuid[]';
    case 'account_role_enum':
      return '::account_role_enum';
    case 'vector':
      return '::vector';
    default:
      return '';
  }
}

async function tableColumns(
  sql: InstanceType<typeof Bun.SQL>,
  schema: string,
  table: string
): Promise<ColumnMeta[]> {
  const rows = (await sql.unsafe(
    `SELECT column_name, udt_name, is_generated
     FROM information_schema.columns
     WHERE table_schema = $1 AND table_name = $2
     ORDER BY ordinal_position`,
    [schema, table]
  )) as ColumnMeta[];
  return rows.filter((r) => r.is_generated !== 'ALWAYS');
}

async function sharedColumns(
  source: InstanceType<typeof Bun.SQL>,
  target: InstanceType<typeof Bun.SQL>,
  schema: string,
  table: string,
  explicitCols?: string[]
): Promise<Array<{ column_name: string; udt_name: string }>> {
  const srcCols = await tableColumns(source, schema, table);
  const dstCols = await tableColumns(target, schema, table);
  const dstMap = new Map(dstCols.map((c) => [c.column_name, c.udt_name]));
  return srcCols
    .filter((c) => dstMap.has(c.column_name))
    .filter((c) => !explicitCols || explicitCols.includes(c.column_name))
    .map((c) => ({
      column_name: c.column_name,
      udt_name: dstMap.get(c.column_name)!,
    }));
}

function buildDigestExpr(
  cols: Array<{ column_name: string; udt_name: string }>
): string {
  // Concatenate chunks of jsonb_build_object (Postgres limits any single function
  // call to 100 args, i.e. 50 key/value pairs).
  const chunks: string[] = [];
  for (let i = 0; i < cols.length; i += 40) {
    const slice = cols.slice(i, i + 40);
    const pairs = slice
      .map((c) => `'${c.column_name}', to_jsonb("${c.column_name}")`)
      .join(', ');
    chunks.push(`jsonb_build_object(${pairs})`);
  }
  const combined = chunks.join(' || ');
  return `md5((${combined})::text)`;
}

async function fetchRowDigests(
  sql: InstanceType<typeof Bun.SQL>,
  schema: string,
  table: string,
  cols: Array<{ column_name: string; udt_name: string }>
): Promise<Map<string, string>> {
  const pk = pkFor(table);
  const digestExpr = buildDigestExpr(cols);
  const rows = (await sql.unsafe(
    `SELECT "${pk}"::text AS pk, ${digestExpr} AS digest
     FROM "${schema}"."${table}"
     ORDER BY "${pk}"::text`
  )) as Array<{ pk: string; digest: string }>;
  return new Map(rows.map((r) => [r.pk, r.digest]));
}

async function rowCount(
  sql: InstanceType<typeof Bun.SQL>,
  schema: string,
  table: string
): Promise<number> {
  const rows = (await sql.unsafe(
    `SELECT COUNT(*)::bigint AS c FROM "${schema}"."${table}"`
  )) as Array<{ c: string | number }>;
  return Number(rows[0]?.c ?? 0);
}

async function copyTable(
  source: InstanceType<typeof Bun.SQL>,
  target: InstanceType<typeof Bun.SQL>,
  schema: string,
  table: string,
  explicitCols?: string[]
): Promise<TableCopyStats> {
  const shared = await sharedColumns(
    source,
    target,
    schema,
    table,
    explicitCols
  );
  if (shared.length === 0) {
    return {
      schema,
      table,
      sourceRows: 0,
      inserted: 0,
      unchanged: 0,
      conflicts: 0,
    };
  }

  const pk = pkFor(table);
  const colNames = shared.map((c) => `"${c.column_name}"`).join(', ');
  // Cast timestamptz/jsonb/json to text when reading from source so PostgreSQL
  // preserves microsecond timestamps and exact JSONB structures verbatim.
  const selectCols = shared
    .map((c) =>
      c.udt_name === 'timestamptz' ||
      c.udt_name === 'jsonb' ||
      c.udt_name === 'json'
        ? `"${c.column_name}"::text AS "${c.column_name}"`
        : `"${c.column_name}"`
    )
    .join(', ');
  const digestExpr = buildDigestExpr(shared);
  const rows = (await source.unsafe(
    `SELECT ${selectCols}, "${pk}"::text AS __pk, ${digestExpr} AS __digest
     FROM "${schema}"."${table}"
     ORDER BY "${pk}"::text`
  )) as Array<Record<string, unknown> & { __pk: string; __digest: string }>;

  if (rows.length === 0) {
    return {
      schema,
      table,
      sourceRows: 0,
      inserted: 0,
      unchanged: 0,
      conflicts: 0,
    };
  }

  let inserted = 0;
  let unchanged = 0;
  let conflicts = 0;

  for (const row of rows) {
    const params: unknown[] = [];
    const placeholders = shared.map((c) => {
      const val = row[c.column_name];
      if (val === null || val === undefined) {
        params.push(null);
      } else if (c.udt_name === 'jsonb' || c.udt_name === 'json') {
        params.push(typeof val === 'string' ? val : JSON.stringify(val));
      } else if (val instanceof Date) {
        params.push(val.toISOString());
      } else {
        params.push(val);
      }
      return `$${params.length}${pgCastForUdt(c.udt_name)}`;
    });

    const res = (await target.unsafe(
      `INSERT INTO "${schema}"."${table}" (${colNames})
       VALUES (${placeholders.join(', ')})
       ON CONFLICT DO NOTHING
       RETURNING 1`,
      params
    )) as unknown[];

    if (res.length === 1) {
      inserted += 1;
      continue;
    }

    // Conflict occurred: check whether the existing target row has identical
    // canonical content for the same primary key (safe idempotent retry).
    const existing = (await target.unsafe(
      `SELECT ${digestExpr} AS __digest
       FROM "${schema}"."${table}"
       WHERE "${pk}"::text = $1
       LIMIT 1`,
      [row.__pk]
    )) as Array<{ __digest: string }>;

    if (existing[0] && existing[0].__digest === row.__digest) {
      unchanged += 1;
    } else {
      conflicts += 1;
      throw new Error(
        `Data conflict in ${schema}.${table} for ${pk}=${row.__pk}: target already has a conflicting or different row`
      );
    }
  }

  return {
    schema,
    table,
    sourceRows: rows.length,
    inserted,
    unchanged,
    conflicts,
  };
}

interface SourceStorageObject {
  bucket_id: string;
  name: string;
}

async function listSourceStorageObjects(
  source: InstanceType<typeof Bun.SQL>
): Promise<SourceStorageObject[]> {
  const hasTable = (await source.unsafe(
    `SELECT to_regclass('storage.objects') IS NOT NULL AS ok`
  )) as Array<{ ok: boolean }>;
  if (!hasTable[0]?.ok) return [];

  return (await source.unsafe(
    `SELECT bucket_id, name
     FROM storage.objects
     WHERE bucket_id = ANY($1::text[]) AND name IS NOT NULL
     ORDER BY bucket_id, name`,
    [[...MEDIA_BUCKETS]]
  )) as SourceStorageObject[];
}

async function readSourceMediaBytes(
  bucket: string,
  objectPath: string
): Promise<{ bytes: Uint8Array; contentType?: string } | { error: string }> {
  const localSrcDir = process.env.SOURCE_STORAGE_DIR?.trim();
  if (localSrcDir) {
    const root = resolve(localSrcDir);
    const full = resolve(root, bucket, objectPath);
    if (!full.startsWith(`${root}/`)) {
      return { error: `Unsafe source path: ${bucket}/${objectPath}` };
    }
    const file = Bun.file(full);
    if (!(await file.exists())) {
      return { error: `Missing source file: ${bucket}/${objectPath}` };
    }
    const bytes = new Uint8Array(await file.arrayBuffer());
    let contentType: string | undefined;
    const metaFile = Bun.file(`${full}.meta.json`);
    if (await metaFile.exists()) {
      try {
        const meta = (await metaFile.json()) as { contentType?: string };
        contentType = meta.contentType;
      } catch {
        // optional
      }
    }
    return { bytes, contentType };
  }

  const supabaseUrl = process.env.SOURCE_SUPABASE_URL?.trim()?.replace(
    /\/$/,
    ''
  );
  const serviceKey = process.env.SOURCE_SUPABASE_SERVICE_ROLE_KEY?.trim();
  if (!supabaseUrl || !serviceKey) {
    return {
      error:
        'Storage source not configured (set SOURCE_STORAGE_DIR or SOURCE_SUPABASE_URL + SOURCE_SUPABASE_SERVICE_ROLE_KEY, or pass --skip-storage explicitly)',
    };
  }

  const encodedPath = objectPath.split('/').map(encodeURIComponent).join('/');
  const downloadUrl = `${supabaseUrl}/storage/v1/object/authenticated/${bucket}/${encodedPath}`;
  const res = await fetch(downloadUrl, {
    headers: {
      apikey: serviceKey,
      Authorization: `Bearer ${serviceKey}`,
    },
    signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok) {
    return { error: `HTTP ${res.status} fetching ${bucket}/${objectPath}` };
  }
  const bytes = new Uint8Array(await res.arrayBuffer());
  return { bytes, contentType: res.headers.get('content-type') || undefined };
}

function hasStorageSourceConfigured(): boolean {
  if (process.env.SOURCE_STORAGE_DIR?.trim()) return true;
  return Boolean(
    process.env.SOURCE_SUPABASE_URL?.trim() &&
    process.env.SOURCE_SUPABASE_SERVICE_ROLE_KEY?.trim()
  );
}

async function copyStorageObjects(
  source: InstanceType<typeof Bun.SQL>
): Promise<StorageCopyResult> {
  const objects = await listSourceStorageObjects(source);
  const result: StorageCopyResult = {
    total: objects.length,
    copied: 0,
    verified: 0,
    failed: 0,
    missing: 0,
    mismatched: 0,
    errors: [],
    ok: true,
  };

  if (objects.length === 0) return result;

  if (!hasStorageSourceConfigured()) {
    result.failed = objects.length;
    result.ok = false;
    result.errors.push(
      `Found ${objects.length} media object(s) in source storage.objects, but neither SOURCE_STORAGE_DIR nor SOURCE_SUPABASE_URL + SOURCE_SUPABASE_SERVICE_ROLE_KEY is set. Configure a source or pass --skip-storage explicitly.`
    );
    return result;
  }

  for (const obj of objects) {
    if (!isMediaBucket(obj.bucket_id)) {
      result.failed += 1;
      result.errors.push(`Unsupported bucket: ${obj.bucket_id}/${obj.name}`);
      continue;
    }
    const ref = parseMediaObject(
      obj.bucket_id,
      obj.name.split('/').filter(Boolean)
    );
    if (!ref) {
      result.failed += 1;
      result.errors.push(
        `Invalid media object path: ${obj.bucket_id}/${obj.name}`
      );
      continue;
    }

    const loaded = await readSourceMediaBytes(ref.bucket, ref.path);
    if ('error' in loaded) {
      result.failed += 1;
      result.errors.push(loaded.error);
      continue;
    }

    try {
      const expectedHash = sha256Bytes(loaded.bytes);
      await writeStoredObject(ref.bucket, ref.path, loaded.bytes, {
        upsert: true,
        contentType: loaded.contentType,
      });
      const stored = await readStoredObject(ref.bucket, ref.path);
      if (!stored || sha256Bytes(stored.bytes) !== expectedHash) {
        result.mismatched += 1;
        result.errors.push(
          `Checksum mismatch after writing ${ref.bucket}/${ref.path}`
        );
        continue;
      }
      result.copied += 1;
      result.verified += 1;
    } catch (err) {
      result.failed += 1;
      result.errors.push(
        `Failed to write ${ref.bucket}/${ref.path}: ${err instanceof Error ? err.message : String(err)}`
      );
    }
  }

  result.ok =
    result.failed === 0 && result.missing === 0 && result.mismatched === 0;
  return result;
}

async function verifyStorageParity(
  source: InstanceType<typeof Bun.SQL>
): Promise<StorageCopyResult> {
  const objects = await listSourceStorageObjects(source);
  const result: StorageCopyResult = {
    total: objects.length,
    copied: 0,
    verified: 0,
    failed: 0,
    missing: 0,
    mismatched: 0,
    errors: [],
    ok: true,
  };

  if (objects.length === 0) return result;

  const canReadSource = hasStorageSourceConfigured();

  for (const obj of objects) {
    if (!isMediaBucket(obj.bucket_id)) {
      result.failed += 1;
      result.errors.push(`Unsupported bucket: ${obj.bucket_id}/${obj.name}`);
      continue;
    }
    const ref = parseMediaObject(
      obj.bucket_id,
      obj.name.split('/').filter(Boolean)
    );
    if (!ref) {
      result.failed += 1;
      result.errors.push(
        `Invalid media object path: ${obj.bucket_id}/${obj.name}`
      );
      continue;
    }

    const stored = await readStoredObject(ref.bucket, ref.path);
    if (!stored) {
      result.missing += 1;
      result.errors.push(
        `Missing target media file: ${join(ref.bucket, ref.path)}`
      );
      continue;
    }

    if (canReadSource) {
      const src = await readSourceMediaBytes(ref.bucket, ref.path);
      if ('error' in src) {
        result.failed += 1;
        result.errors.push(src.error);
        continue;
      }
      if (sha256Bytes(src.bytes) !== sha256Bytes(stored.bytes)) {
        result.mismatched += 1;
        result.errors.push(`Checksum mismatch for ${ref.bucket}/${ref.path}`);
        continue;
      }
    }

    result.verified += 1;
  }

  result.ok =
    result.failed === 0 && result.missing === 0 && result.mismatched === 0;
  return result;
}

async function verifyDatabaseParity(
  source: InstanceType<typeof Bun.SQL>,
  target: InstanceType<typeof Bun.SQL>
): Promise<{ ok: boolean; results: TableParityResult[] }> {
  const checks: Array<{
    schema: string;
    table: string;
    explicitCols?: string[];
  }> = [
    { schema: 'auth', table: 'users', explicitCols: AUTH_USER_COLS },
    ...PUBLIC_TABLES_ORDERED.map((table) => ({ schema: 'public', table })),
  ];

  const results: TableParityResult[] = [];
  let allOk = true;

  for (const check of checks) {
    const cols = await sharedColumns(
      source,
      target,
      check.schema,
      check.table,
      check.explicitCols
    );
    const srcDigests = await fetchRowDigests(
      source,
      check.schema,
      check.table,
      cols
    );
    const dstDigests = await fetchRowDigests(
      target,
      check.schema,
      check.table,
      cols
    );

    let missingKeys = 0;
    let mismatchedRows = 0;
    for (const [pk, srcHash] of srcDigests.entries()) {
      const dstHash = dstDigests.get(pk);
      if (dstHash === undefined) missingKeys += 1;
      else if (dstHash !== srcHash) mismatchedRows += 1;
    }

    let extraKeys = 0;
    for (const pk of dstDigests.keys()) {
      if (!srcDigests.has(pk)) extraKeys += 1;
    }

    const ok = missingKeys === 0 && extraKeys === 0 && mismatchedRows === 0;
    if (!ok) allOk = false;

    const res: TableParityResult = {
      schema: check.schema,
      table: check.table,
      sourceCount: srcDigests.size,
      targetCount: dstDigests.size,
      missingKeys,
      extraKeys,
      mismatchedRows,
      ok,
    };
    results.push(res);

    console.log(
      `${ok ? 'OK  ' : 'FAIL'} ${check.schema}.${check.table}: src=${res.sourceCount} dst=${res.targetCount} missing=${missingKeys} extra=${extraKeys} mismatched=${mismatchedRows}`
    );
  }

  return { ok: allOk, results };
}

async function main(): Promise<number> {
  const flags = parseFlags(process.argv.slice(2));
  const sourceUrl = requiredEnv('SOURCE_DATABASE_URL');
  const targetUrl = requiredEnv('DATABASE_URL');

  if (sourceUrl === targetUrl) {
    throw new Error(
      'SOURCE_DATABASE_URL and DATABASE_URL must point to different databases'
    );
  }

  const source = new Bun.SQL(sourceUrl);
  const target = new Bun.SQL(targetUrl);

  try {
    if (flags.verifyOnly) {
      const dbParity = await verifyDatabaseParity(source, target);
      let storageOk = true;
      if (flags.skipStorage) {
        console.log(
          'Storage verification explicitly skipped (--skip-storage).'
        );
      } else {
        const storage = await verifyStorageParity(source);
        storageOk = storage.ok;
        console.log(
          `${storage.ok ? 'OK  ' : 'FAIL'} storage.objects: total=${storage.total} verified=${storage.verified} missing=${storage.missing} mismatched=${storage.mismatched} failed=${storage.failed}`
        );
        for (const err of storage.errors) {
          console.error(`  - ${err}`);
        }
      }
      return dbParity.ok && storageOk ? 0 : 1;
    }

    if (flags.dryRun) {
      console.log('Dry run — reading source counts only (no target writes):');
      console.log(`  auth.users: ${await rowCount(source, 'auth', 'users')}`);
      for (const table of PUBLIC_TABLES_ORDERED) {
        console.log(
          `  public.${table}: ${await rowCount(source, 'public', table)}`
        );
      }
      if (!flags.skipStorage) {
        const objects = await listSourceStorageObjects(source);
        console.log(`  storage.objects (media): ${objects.length}`);
        if (objects.length > 0 && !hasStorageSourceConfigured()) {
          console.warn(
            '  warning: media objects exist in source; set SOURCE_STORAGE_DIR or SOURCE_SUPABASE_URL + SOURCE_SUPABASE_SERVICE_ROLE_KEY before running import (or pass --skip-storage).'
          );
        }
      }
      return 0;
    }

    // Fail fast before writing to target DB if source has media objects and
    // neither a storage source nor --skip-storage was specified.
    if (!flags.skipStorage) {
      const objects = await listSourceStorageObjects(source);
      if (objects.length > 0 && !hasStorageSourceConfigured()) {
        console.error(
          `Found ${objects.length} media object(s) in source storage.objects, but neither SOURCE_STORAGE_DIR nor SOURCE_SUPABASE_URL + SOURCE_SUPABASE_SERVICE_ROLE_KEY is set. Configure a source or pass --skip-storage explicitly.`
        );
        return 1;
      }
    }

    // Copy auth.users and public tables in a single atomic transaction with
    // triggers suppressed so original account/profile UUIDs are preserved verbatim.
    // Any conflicting row with different content aborts and rolls back the transaction.
    await target.begin(async (tx) => {
      await tx.unsafe("SET LOCAL session_replication_role = 'replica'");
      const txSql = tx as unknown as InstanceType<typeof Bun.SQL>;

      const users = await copyTable(
        source,
        txSql,
        'auth',
        'users',
        AUTH_USER_COLS
      );
      console.log(
        `auth.users: source=${users.sourceRows} inserted=${users.inserted} unchanged=${users.unchanged}`
      );

      for (const table of PUBLIC_TABLES_ORDERED) {
        const stats = await copyTable(source, txSql, 'public', table);
        if (stats.sourceRows > 0) {
          console.log(
            `public.${table}: source=${stats.sourceRows} inserted=${stats.inserted} unchanged=${stats.unchanged}`
          );
        }
      }
    });

    let storageOk = true;
    if (flags.skipStorage) {
      console.log('Storage copy explicitly skipped (--skip-storage).');
    } else {
      const storage = await copyStorageObjects(source);
      storageOk = storage.ok;
      console.log(
        `${storage.ok ? 'OK  ' : 'FAIL'} storage.objects: total=${storage.total} copied=${storage.copied} verified=${storage.verified} mismatched=${storage.mismatched} failed=${storage.failed}`
      );
      for (const err of storage.errors) {
        console.error(`  - ${err}`);
      }
    }

    console.log('\nVerifying exact key + row-digest parity:');
    const dbParity = await verifyDatabaseParity(source, target);

    return dbParity.ok && storageOk ? 0 : 1;
  } finally {
    await source.close();
    await target.close();
  }
}

main().then(
  (code) => {
    process.exitCode = code;
  },
  (err: unknown) => {
    console.error('Import failed:', err instanceof Error ? err.message : err);
    process.exitCode = 1;
  }
);
