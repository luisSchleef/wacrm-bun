# Migrating from Supabase to Autonomous Bun + PostgreSQL 17

This guide migrates an existing Supabase-backed WACRM deployment to the
autonomous Bun 1.5 + PostgreSQL 17 (`pgvector`) stack while preserving:

- All user accounts and existing passwords (Supabase `bcrypt` hashes are
  verified natively by `Bun.password.verify` and transparently upgraded
  to `argon2id` on each user's next login).
- All accounts, roles, contacts, conversations, messages, templates,
  broadcasts, pipelines, deals, automations, flows, API keys, webhooks,
  AI configs, and `pgvector` knowledge chunks with their exact UUIDs.
- All encrypted tokens/secrets (keep the exact same `ENCRYPTION_KEY` /
  `ENCRYPTION_KEYS` and `META_APP_SECRET`).
- All private media objects (`avatars`, `flow-media`, `chat-media`).

The migration tool is **strictly read-only** against the source Supabase
database and Storage source; your original Supabase instance remains
intact during migration and verification.

## Prerequisites

1. Provision a clean PostgreSQL 17 + `pgvector` database (e.g.
   `pgvector/pgvector:pg17`) and a writable `STORAGE_DIR` directory or
   Docker volume.
2. Keep the same `ENCRYPTION_KEY` (and `ENCRYPTION_KEYS` if rotated) and
   `META_APP_SECRET` in the target environment. Generate a new 32-byte
   `AUTH_SECRET` and store secrets in a `chmod 600` env file outside Git:
   ```bash
   bun -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
   ```

## Step 1 — Apply schema migrations to the target database

```bash
DATABASE_URL="postgres://postgres:<pass>@<target-host>:5432/wacrm" \
  bun run db:migrate
```

## Step 2 — Dry run against the source Supabase database

```bash
SOURCE_DATABASE_URL="postgres://postgres:<src-pass>@<src-host>:5432/postgres" \
DATABASE_URL="postgres://postgres:<pass>@<target-host>:5432/wacrm" \
  bun run db:import-supabase -- --dry-run
```

Confirm the printed row counts and media object count match your source
deployment.

## Step 3 — Pause writes on the source instance and run the import

**Pause all writes on the source deployment** (put the old app in
maintenance mode / stop inbound webhook processing and cron triggers)
before running Step 3. Running the import against an actively changing
source database can produce missing/mismatched rows during verification.

Provide a media source using either:

- `SOURCE_SUPABASE_URL` + `SOURCE_SUPABASE_SERVICE_ROLE_KEY` (downloads
  private buckets from Supabase Storage API), OR
- `SOURCE_STORAGE_DIR` (copies files directly from a local/mounted
  `<bucket>/<path>` directory).

```bash
SOURCE_DATABASE_URL="postgres://postgres:<src-pass>@<src-host>:5432/postgres" \
DATABASE_URL="postgres://postgres:<pass>@<target-host>:5432/wacrm" \
STORAGE_DIR="/path/to/storage" \
SOURCE_SUPABASE_URL="https://<project>.supabase.co" \
SOURCE_SUPABASE_SERVICE_ROLE_KEY="<source-service-role-key>" \
  bun run db:import-supabase
```

### Integrity guarantees, retries, and media exclusion

- **Atomic transaction & conflict detection**: All `auth.users` and
  `public.*` tables are copied inside one transaction with
  `session_replication_role = replica` so original UUIDs are preserved.
  Every `INSERT ... ON CONFLICT DO NOTHING RETURNING 1` is checked:
  - Newly inserted rows are counted under `inserted`.
  - Existing rows with the **exact same primary key and canonical row
    digest** are counted under `unchanged`, making retries after a
    transient error safe and idempotent.
  - Any conflict where the target row differs (or another row occupies a
    unique constraint) **aborts and rolls back the entire transaction**
    with a non-zero exit code.
- **Strict key + row-digest + file verification**: After copying, the
  script verifies exact parity for `auth.users` and all 37 `public.*`
  tables (`missing=0`, `extra=0`, `mismatched=0` by primary key and
  canonical row digest) plus SHA-256 checksums for every media object.
- **Fail-closed media handling**: If `storage.objects` contains media
  files and no media source is configured, or if any object fails to
  download/write/verify, the script exits **non-zero** (`1`). Pass
  `--skip-storage` **only** when you intentionally exclude media files
  from a database-only run.

## Step 4 — Verify parity and smoke test

1. Re-run parity verification independently (exits `0` only on exact
   key, row-digest, and storage checksum parity):
   ```bash
   SOURCE_DATABASE_URL="..." \
   DATABASE_URL="..." \
   STORAGE_DIR="/path/to/storage" \
   SOURCE_SUPABASE_URL="..." \
   SOURCE_SUPABASE_SERVICE_ROLE_KEY="..." \
     bun run db:import-supabase -- --verify
   ```
2. Start the new Bun + PostgreSQL instance on a staging port and verify:
   - `GET /api/health` returns `200` with `"database": "ok"`.
   - Existing users sign in with their original password on `/login`.
   - Dashboard metrics, contacts, inbox history, private media previews
     (`/api/media/...`), and realtime updates (`/api/realtime`) work.
   - `bun run secrets:reencrypt -- --dry-run` exits `0` with `failed 0`,
     confirming all encrypted WhatsApp/AI/webhook secrets decrypt cleanly.

## Cutover & Rollback Limits

- **Cutover**: Point your reverse proxy / DNS / Meta webhook URL to the
  new Bun + PostgreSQL deployment. Keep the original Supabase instance
  stopped (or read-only) as a warm fallback during initial soak testing.
- **Rollback before traffic cutover**: Because the import never mutates
  the source Supabase database, volumes, or credentials, aborting before
  switching traffic leaves Supabase completely unchanged.
- **Rollback limits after traffic cutover**: Once live users, Meta
  webhooks, or automations write new messages, contacts, deals, or files
  to the new Bun + PostgreSQL deployment, those **post-cutover writes
  are NOT automatically replicated back to Supabase**. Rolling back to
  Supabase after cutover will lose data created after cutover unless you
  first pause traffic and export/back up the new PostgreSQL database and
  `STORAGE_DIR` for manual reconciliation.
