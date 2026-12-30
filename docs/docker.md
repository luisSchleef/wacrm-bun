# Running WACRM Bun with Docker

WACRM Bun ships a multi-stage `Dockerfile` based on `oven/bun:1.5.0-alpine`
(native `Bun.serve` HTTP server + bundled React 19 SPA running as a non-root `wacrm` user)
and a self-contained `docker-compose.yml` with two services:

- **`postgres`** (`pgvector/pgvector:pg17`) with a persistent `pgdata` volume,
  internal-only networking (not exposed to host ports by default), and healthcheck.
- **`app`** (native Bun 1.5 `Bun.serve` + React 19 SPA) with a persistent `storage` volume
  at `/app/data/storage`, `no-new-privileges`, read-only `/tmp` tmpfs, and
  automatic SQL migrations (`bun scripts/db-migrate.mts`) before starting `server.js`.

No Supabase services or external database accounts are required.

## 1. Fastest Path: Docker-Only Setup (No Bun or Node Required)

```bash
./scripts/setup-docker.sh
```

What `./scripts/setup-docker.sh` does:

- Creates `.env.local` from `.env.example` (if missing) with `chmod 600` permissions.
- Generates cryptographically random values for `POSTGRES_PASSWORD`, `AUTH_SECRET`,
  `ENCRYPTION_KEY` (64 hex chars, AES-256-GCM), and `AUTOMATION_CRON_SECRET` only
  when missing or still set to placeholders.
- **Idempotent and no-clobber:** re-running the script preserves existing secrets,
  volumes, and user customizations without rotating keys or wiping data.
- Validates required secret formats before starting containers.
- Runs `docker compose --env-file .env.local up -d --build` and waits for
  `GET /api/health` to return HTTP `200`.

Useful flags:

- `--env-only`: generate/validate `.env.local` without starting containers.
- `--env-file <path>`: use an alternate env file.
- `--project-name <name>`: isolate Compose project name, network, and volumes.
- `--ghcr`: pull and run the prebuilt GHCR image (`docker-compose.ghcr.yml`)
  without building locally.

## 2. Manual Docker Compose

1. Generate `.env.local` safely:

   ```bash
   ./scripts/setup-docker.sh --env-only
   ```

2. Build and start (`--env-file .env.local` is required because Compose reads
   `.env` by default for `${VAR}` interpolation):

   ```bash
   docker compose --env-file .env.local up --build -d
   ```

3. Open <http://127.0.0.1:3000>. To change the published port or bind address,
   set `HOST_PORT=8080` or `HOST_BIND=0.0.0.0` in `.env.local`.

> Use `HOST_PORT`, not `PORT`, to move the published host port. `PORT` is
> pinned to `3000` inside the container so port mapping and healthchecks match.

## 3. Running Prebuilt GHCR Images (Zero Local Build)

Multi-architecture images (`linux/amd64`, `linux/arm64`) are defined via
`docker-compose.ghcr.yml`:

```bash
./scripts/setup-docker.sh --ghcr
```

Or manually:

```bash
docker compose -f docker-compose.yml -f docker-compose.ghcr.yml --env-file .env.local pull
docker compose -f docker-compose.yml -f docker-compose.ghcr.yml --env-file .env.local up -d
```

## Health Check

`GET /api/health` requires no authentication and is never cached (`Cache-Control: no-store`):

```json
{ "status": "ok", "version": "0.9.0", "checks": { "database": "ok" } }
```

- Returns **200** when PostgreSQL 17 is reachable, **503** (`"status": "degraded"`,
  `"database": "unreachable"`) when it is not. Error details are never leaked.
- The database probe uses a 2-second timeout and caches the result for 5 seconds.
- Point reverse proxies (Caddy, Nginx, Traefik) or uptime monitors at `/api/health`.

## Build-Time vs Runtime Variables

- `NEXT_PUBLIC_SITE_URL` and `NEXT_PUBLIC_APP_LOCALE` (`en | ko | pt | es`) can
  be set at build time (`docker-compose.yml` build args) or overridden at runtime
  in the server environment without rebuilding the image.
- All server secrets (`DATABASE_URL`, `AUTH_SECRET`, `ENCRYPTION_KEY`,
  `META_APP_SECRET`, `AUTOMATION_CRON_SECRET`, `STORAGE_DIR`) are read at
  runtime and are never baked into the image.

## Client IP Behind a Reverse Proxy

Per-IP rate limits rely on the caller's real IP. Set `TRUSTED_CLIENT_IP_HEADER`
in `.env.local` to the header your reverse proxy overwrites:

| Proxy Setup                           | Setting                                     |
| ------------------------------------- | ------------------------------------------- |
| Cloudflare (proxied DNS)              | `TRUSTED_CLIENT_IP_HEADER=cf-connecting-ip` |
| Nginx / Caddy overwriting `X-Real-IP` | `TRUSTED_CLIENT_IP_HEADER=x-real-ip`        |
| Proxy appending to `X-Forwarded-For`  | `TRUSTED_CLIENT_IP_HEADER=x-forwarded-for`  |

## Storage, Migrations, and Cron

- **Migrations:** Applied automatically on container startup via
  `bun scripts/db-migrate.mts` against `db/migrations/*.sql`. Migrations are
  tracked in `wacrm_internal.schema_migrations` and are idempotent.
- **Media Storage:** Private buckets (`avatars`, `flow-media`, `chat-media`) are
  stored on disk inside the `storage` volume (`/app/data/storage`) and served
  through authenticated, HMAC-signed URLs (`/api/media/...`).
- **Backups:** Back up both the `pgdata` PostgreSQL volume (`pg_dump`) and the
  `storage` volume, plus keep a secure offline copy of `ENCRYPTION_KEY` (required
  to decrypt stored WhatsApp/AI credentials).
- **Scheduled Jobs:** Nothing runs cron inside the container. Point an external
  scheduler at `GET /api/automations/cron` and `GET /api/flows/cron` with header
  `x-cron-secret: $AUTOMATION_CRON_SECRET`.
