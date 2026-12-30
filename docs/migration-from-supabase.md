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
database and Storage API; your original Supabase instance remains intact
for verification and rollback.

## Prerequisites

1. Provision a clean PostgreSQL 17 + `pgvector` database (e.g.
   `pgvector/pgvector:pg17`) and a writable `STORAGE_DIR` directory or
   Docker volume.
2. Keep the same `ENCRYPTION_KEY` (and `ENCRYPTION_KEYS` if rotated) and
   `META_APP_SECRET` in the target environment. Generate a new 32-byte
   `AUTH_SECRET`:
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

## Step 3 — Run the data + media import

Pause writes to the old instance (or schedule a brief cutover window) so
no new messages land in the source database during copy:

```bash
SOURCE_DATABASE_URL="postgres://postgres:<src-pass>@<src-host>:5432/postgres" \
DATABASE_URL="postgres://postgres:<pass>@<target-host>:5432/wacrm" \
STORAGE_DIR="/path/to/storage" \
SOURCE_SUPABASE_URL="https://<project>.supabase.co" \
SOURCE_SUPABASE_SERVICE_ROLE_KEY="<source-service-role-key>" \
  bun run db:import-supabase
```

The script copies `auth.users` and all 37 `public.*` tables in a single
transaction (`session_replication_role = replica` so original UUIDs are
preserved without re-running `handle_new_user`), downloads private media
objects into `STORAGE_DIR`, and prints a per-table parity report.

## Step 4 — Verify parity and smoke test

1. Re-run parity verification independently:
   ```bash
   SOURCE_DATABASE_URL="..." DATABASE_URL="..." \
     bun run db:import-supabase -- --verify
   ```
2. Start the new Bun + PostgreSQL instance on a staging port and verify:
   - `GET /api/health` returns `200` with `"database": "ok"`.
   - Existing users sign in with their original password on `/login`.
   - Dashboard metrics, contacts, inbox history, private media previews
     (`/api/media/...`), and realtime updates (`/api/realtime`) work.
   - `bun run secrets:reencrypt -- --dry-run` exits `0` with `failed 0`,
     confirming all encrypted WhatsApp/AI/webhook secrets decrypt cleanly.

## Cutover & Rollback

- **Cutover**: Point your reverse proxy / DNS / Meta webhook URL to the
  new Bun + PostgreSQL deployment. Keep the original Supabase instance
  stopped or read-only as a warm standby until post-cutover checks pass.
- **Rollback**: Because the import never mutates the source Supabase
  database, volumes, or credentials, rolling back simply routes traffic
  back to the previous deployment (e.g. branch `feat/bun-runtime`) and
  re-enables the previous service.
