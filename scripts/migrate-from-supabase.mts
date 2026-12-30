/**
 * Migrate an existing Supabase WACRM database and Storage buckets to the
 * autonomous Bun + PostgreSQL 17 stack without modifying the source database.
 *
 * Environment variables:
 *   SOURCE_DATABASE_URL           Read-only Postgres URL of the source Supabase DB
 *   DATABASE_URL                  Target PostgreSQL 17 URL (migrations applied first)
 *   STORAGE_DIR                   Target local storage root (default ./data/storage)
 *   SOURCE_SUPABASE_URL           Optional: source Supabase API URL to download media
 *   SOURCE_SUPABASE_SERVICE_ROLE_KEY Optional: source service-role key for Storage downloads
 *
 * Usage:
 *   bun run db:import-supabase -- --dry-run
 *   bun run db:import-supabase
 *   bun run db:import-supabase -- --verify
 */

import { writeStoredObject } from '../src/lib/storage/local-store.ts'
import { isMediaBucket, parseMediaObject } from '../src/lib/storage/media-ref.ts'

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
] as const

const MEDIA_BUCKETS = ['avatars', 'flow-media', 'chat-media'] as const

function requiredEnv(name: string): string {
  const val = process.env[name]?.trim()
  if (!val) throw new Error(`${name} must be set`)
  return val
}

function parseFlags(argv: string[]) {
  return {
    dryRun: argv.includes('--dry-run'),
    verifyOnly: argv.includes('--verify'),
    skipStorage: argv.includes('--skip-storage'),
  }
}

async function tableColumns(
  sql: InstanceType<typeof Bun.SQL>,
  schema: string,
  table: string,
): Promise<Array<{ column_name: string; udt_name: string; is_generated: string }>> {
  const rows = (await sql.unsafe(
    `SELECT column_name, udt_name, is_generated
     FROM information_schema.columns
     WHERE table_schema = $1 AND table_name = $2
     ORDER BY ordinal_position`,
    [schema, table],
  )) as Array<{ column_name: string; udt_name: string; is_generated: string }>
  return rows.filter((r) => r.is_generated !== 'ALWAYS')
}

async function rowCount(
  sql: InstanceType<typeof Bun.SQL>,
  schema: string,
  table: string,
): Promise<number> {
  const rows = (await sql.unsafe(
    `SELECT COUNT(*)::bigint AS c FROM "${schema}"."${table}"`,
  )) as Array<{ c: string | number }>
  return Number(rows[0]?.c ?? 0)
}

async function copyTable(
  source: InstanceType<typeof Bun.SQL>,
  target: InstanceType<typeof Bun.SQL>,
  schema: string,
  table: string,
  explicitCols?: string[],
): Promise<number> {
  const srcCols = await tableColumns(source, schema, table)
  const dstCols = await tableColumns(target, schema, table)
  const dstMap = new Map(dstCols.map((c) => [c.column_name, c.udt_name]))
  const shared = srcCols
    .filter((c) => dstMap.has(c.column_name))
    .filter((c) => !explicitCols || explicitCols.includes(c.column_name))

  if (shared.length === 0) return 0

  const colNames = shared.map((c) => `"${c.column_name}"`).join(', ')
  const rows = (await source.unsafe(
    `SELECT ${colNames} FROM "${schema}"."${table}"`,
  )) as Record<string, unknown>[]

  if (rows.length === 0) return 0

  let inserted = 0
  for (const row of rows) {
    const params: unknown[] = []
    const placeholders = shared.map((c) => {
      const val = row[c.column_name]
      const udt = dstMap.get(c.column_name)!
      if (val === null || val === undefined) {
        params.push(null)
      } else if (udt === 'jsonb' || udt === 'json') {
        params.push(typeof val === 'string' ? val : JSON.stringify(val))
      } else if (val instanceof Date) {
        params.push(val.toISOString())
      } else {
        params.push(val)
      }
      const cast =
        udt === 'jsonb'
          ? '::jsonb'
          : udt === 'json'
            ? '::json'
            : udt === 'uuid'
              ? '::uuid'
              : udt === 'timestamptz'
                ? '::timestamptz'
                : udt === 'date'
                  ? '::date'
                  : udt === '_text'
                    ? '::text[]'
                    : udt === '_uuid'
                      ? '::uuid[]'
                      : udt === 'account_role_enum'
                        ? '::account_role_enum'
                        : udt === 'vector'
                          ? '::vector'
                          : ''
      return `$${params.length}${cast}`
    })

    await target.unsafe(
      `INSERT INTO "${schema}"."${table}" (${colNames}) VALUES (${placeholders.join(', ')}) ON CONFLICT DO NOTHING`,
      params,
    )
    inserted += 1
  }

  return inserted
}

async function copyStorageObjects(
  source: InstanceType<typeof Bun.SQL>,
  dryRun: boolean,
): Promise<{ total: number; copied: number; skipped: number }> {
  const supabaseUrl = process.env.SOURCE_SUPABASE_URL?.trim()?.replace(/\/$/, '')
  const serviceKey = process.env.SOURCE_SUPABASE_SERVICE_ROLE_KEY?.trim()

  const rows = (await source.unsafe(
    `SELECT bucket_id, name, metadata
     FROM storage.objects
     WHERE bucket_id = ANY($1::text[]) AND name IS NOT NULL`,
    [[...MEDIA_BUCKETS]],
  )) as Array<{ bucket_id: string; name: string; metadata: unknown }>

  if (dryRun) {
    return { total: rows.length, copied: 0, skipped: rows.length }
  }

  if (!supabaseUrl || !serviceKey) {
    if (rows.length > 0) {
      console.warn(
        `[storage] Found ${rows.length} objects in source storage.objects, but SOURCE_SUPABASE_URL / SOURCE_SUPABASE_SERVICE_ROLE_KEY are not set; skipping binary download.`,
      )
    }
    return { total: rows.length, copied: 0, skipped: rows.length }
  }

  let copied = 0
  let skipped = 0
  for (const obj of rows) {
    if (!isMediaBucket(obj.bucket_id)) {
      skipped += 1
      continue
    }
    const ref = parseMediaObject(obj.bucket_id, obj.name.split('/').filter(Boolean))
    if (!ref) {
      skipped += 1
      continue
    }
    const encodedPath = ref.path.split('/').map(encodeURIComponent).join('/')
    const downloadUrl = `${supabaseUrl}/storage/v1/object/authenticated/${ref.bucket}/${encodedPath}`
    const res = await fetch(downloadUrl, {
      headers: {
        apikey: serviceKey,
        Authorization: `Bearer ${serviceKey}`,
      },
      signal: AbortSignal.timeout(30_000),
    })
    if (!res.ok) {
      console.warn(`[storage] Failed to fetch ${ref.bucket}/${ref.path} (HTTP ${res.status})`)
      skipped += 1
      continue
    }
    const bytes = new Uint8Array(await res.arrayBuffer())
    const contentType = res.headers.get('content-type') || undefined
    await writeStoredObject(ref.bucket, ref.path, bytes, {
      upsert: true,
      contentType,
    })
    copied += 1
  }

  return { total: rows.length, copied, skipped }
}

async function verifyParity(
  source: InstanceType<typeof Bun.SQL>,
  target: InstanceType<typeof Bun.SQL>,
): Promise<boolean> {
  let ok = true
  const checks: Array<[string, string]> = [
    ['auth', 'users'],
    ...PUBLIC_TABLES_ORDERED.map((t): [string, string] => ['public', t]),
  ]

  for (const [schema, table] of checks) {
    const srcCount = await rowCount(source, schema, table)
    const dstCount = await rowCount(target, schema, table)
    const match = dstCount >= srcCount
    if (!match) ok = false
    console.log(
      `${match ? 'OK  ' : 'DIFF'} ${schema}.${table}: source=${srcCount} target=${dstCount}`,
    )
  }
  return ok
}

async function main(): Promise<number> {
  const flags = parseFlags(process.argv.slice(2))
  const sourceUrl = requiredEnv('SOURCE_DATABASE_URL')
  const targetUrl = requiredEnv('DATABASE_URL')

  if (sourceUrl === targetUrl) {
    throw new Error('SOURCE_DATABASE_URL and DATABASE_URL must point to different databases')
  }

  const source = new Bun.SQL(sourceUrl)
  const target = new Bun.SQL(targetUrl)

  try {
    if (flags.verifyOnly) {
      const ok = await verifyParity(source, target)
      return ok ? 0 : 1
    }

    if (flags.dryRun) {
      console.log('Dry run — reading source counts only (no target writes):')
      console.log(`  auth.users: ${await rowCount(source, 'auth', 'users')}`)
      for (const table of PUBLIC_TABLES_ORDERED) {
        console.log(`  public.${table}: ${await rowCount(source, 'public', table)}`)
      }
      if (!flags.skipStorage) {
        const storage = await copyStorageObjects(source, true)
        console.log(`  storage.objects (media): ${storage.total}`)
      }
      return 0
    }

    // Copy auth.users and public tables in a single transaction with triggers
    // suppressed so original account/profile UUIDs are preserved verbatim.
    await target.begin(async (tx) => {
      await tx.unsafe("SET LOCAL session_replication_role = 'replica'")

      const txSql = tx as unknown as InstanceType<typeof Bun.SQL>
      const usersCopied = await copyTable(source, txSql, 'auth', 'users', [
        'id',
        'email',
        'encrypted_password',
        'email_confirmed_at',
        'raw_user_meta_data',
        'raw_app_meta_data',
        'created_at',
        'updated_at',
      ])
      console.log(`Copied auth.users: ${usersCopied}`)

      for (const table of PUBLIC_TABLES_ORDERED) {
        const count = await copyTable(source, txSql, 'public', table)
        if (count > 0) {
          console.log(`Copied public.${table}: ${count}`)
        }
      }
    })

    if (!flags.skipStorage) {
      const storage = await copyStorageObjects(source, false)
      console.log(
        `Storage media: total=${storage.total}, copied=${storage.copied}, skipped=${storage.skipped}`,
      )
    }

    console.log('\nVerifying row-count parity:')
    const ok = await verifyParity(source, target)
    return ok ? 0 : 1
  } finally {
    await source.close()
    await target.close()
  }
}

main().then(
  (code) => {
    process.exitCode = code
  },
  (err: unknown) => {
    console.error('Import failed:', err instanceof Error ? err.message : err)
    process.exitCode = 1
  },
)
