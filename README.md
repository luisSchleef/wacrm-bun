<p align="center">
  <img src="./docs/assets/social-banner.svg" alt="WACRM Bun — Self-Hosted WhatsApp CRM on Bun 1.5 and PostgreSQL 17" width="920" />
</p>

<p align="center">
  <strong>English</strong> · <a href="./README.es.md">Español</a>
</p>

<p align="center">
  <a href="./LICENSE"><img src="https://img.shields.io/badge/License-MIT-10b981.svg" alt="License: MIT" /></a>
  <img src="https://img.shields.io/badge/Bun-1.5%2B-f9f1e1?logo=bun&logoColor=000" alt="Bun 1.5+" />
  <img src="https://img.shields.io/badge/React-19-61dafb?logo=react&logoColor=000" alt="React 19" />
  <img src="https://img.shields.io/badge/PostgreSQL-17%20%2B%20pgvector-336791?logo=postgresql&logoColor=white" alt="PostgreSQL 17 + pgvector" />
  <img src="https://img.shields.io/badge/Supabase-Not%20Required-10b981" alt="No Supabase Required" />
</p>

# WACRM Bun

**Self-hosted, MIT-licensed WhatsApp Business CRM powered by native Bun 1.5 (`Bun.serve` + `Bun.SQL`), React 19, and standalone PostgreSQL 17 (`pgvector`).**

WACRM Bun is a standalone Bun + PostgreSQL 17 edition of [ArnasDon/wacrm](https://github.com/ArnasDon/wacrm). It removes the Supabase platform dependency (no GoTrue, PostgREST, Kong, Supabase Realtime, or Supabase Storage required) and replaces it with native `Bun.SQL`, HTTP-only signed sessions, PostgreSQL `LISTEN/NOTIFY` SSE realtime, local private media storage, and native Bun tooling (`bun test`, `bun lint`, `bun fmt`, `bun check`).

> **Note:** Not affiliated with the WACRM Chrome extension, Shopify app, or hosted SaaS offerings. This repository is a self-hosted open-source fork preserving upstream MIT licensing and attribution.

---

## Screenshots

<p align="center">
  <img src="./docs/assets/screenshot-login.png" alt="WACRM Bun Login" width="48%" />
  <img src="./docs/assets/screenshot-dashboard.png" alt="WACRM Bun Dashboard" width="48%" />
</p>
<p align="center">
  <img src="./docs/assets/screenshot-inbox.png" alt="WACRM Bun Shared Inbox" width="96%" />
</p>

---

## Features

- **Shared WhatsApp Inbox** — Multi-agent inbox on the official Meta WhatsApp Cloud API with assignment, statuses, internal notes, media attachments, reactions, and live SSE updates.
- **Contacts, Tags & Custom Fields** — Deduplication, custom fields, tag filtering, and CSV import.
- **Sales Pipelines (Kanban)** — Deals linked directly to contacts and conversations with analytics.
- **Template Broadcasts** — Meta-approved templates, variable substitution, delivery/read tracking, and resumable runs.
- **No-Code Automations & Flows** — Visual node builder with inbound triggers, keyword matching, conditional branches, wait steps, tags, and outbound webhooks.
- **AI Reply Assistant & Knowledge Base** — Bring your own OpenAI, Anthropic, or OpenAI-compatible key (encrypted with AES-256-GCM). Supports hybrid full-text + `pgvector` semantic retrieval and human handoff.
- **Team Accounts & RBAC** — Owner, admin, agent, and viewer roles, invite links, PostgreSQL Row-Level Security (RLS), and ownership transfer.
- **Public REST API (`/api/v1`) & MCP Server** — Scoped, revocable API keys ([`docs/public-api.md`](./docs/public-api.md)) and an included Model Context Protocol server ([`docs/mcp.md`](./docs/mcp.md), [`mcp-server/`](./mcp-server)).
- **Multilingual UI** — English (`en`), Spanish (`es`), Brazilian Portuguese (`pt`), and Korean (`ko`).

---

## Comparison

| Capability       | WACRM Bun (This Repo)                            | Upstream WACRM (`f39a639`)                   | Hosted SaaS CRMs |
| ---------------- | ------------------------------------------------ | -------------------------------------------- | ---------------- |
| License          | MIT (self-hosted)                                | MIT (self-hosted)                            | Proprietary      |
| Runtime          | Bun 1.5 (`Bun.SQL`)                              | Node.js 22                                   | Vendor cloud     |
| Database & Infra | 1 container (`pgvector/pgvector:pg17`)           | Supabase Cloud or 10+ self-hosted containers | Vendor-managed   |
| Realtime         | Native PostgreSQL `LISTEN/NOTIFY` → SSE          | Supabase Realtime                            | Vendor-managed   |
| Media Storage    | Local private disk + HMAC-signed URLs            | Supabase Storage                             | Vendor-managed   |
| Auth & Sessions  | Native PostgreSQL + Argon2id + HTTP-only cookies | Supabase GoTrue                              | Vendor-managed   |
| Tooling          | Native `bun test` / `lint` / `fmt` / `check`     | Vitest / ESLint / Prettier / `tsc`           | N/A              |
| Per-seat Fees    | None                                             | None                                         | Per seat / tier  |

---

## Controlled Benchmarks

### Phase 8: Native `Bun.serve` & Single Binary vs Next.js 16 (`f7e19f8`)

Measured on the same environment (Bun `1.5.0`, disposable tmpfs `pgvector/pgvector:pg17`) with 0% errors across all targets. Full methodology, caveats, and raw JSON: [`benchmarks/PHASE8.md`](./benchmarks/PHASE8.md), [`benchmarks/phase8-results.json`](./benchmarks/phase8-results.json), and `bun --no-env-file benchmarks/phase8-bench.mts`.

| Metric                                      |           Next.js 16 (`f7e19f8`) |                          Native `Bun.serve` |             Compiled Binary (`build/wacrm`) |
| ------------------------------------------- | -------------------------------: | ------------------------------------------: | ------------------------------------------: |
| Build time                                  |           32,311 ms _(incl. TS)_ | 524 ms _(+502 ms cold `bun check --force`)_ | 550 ms _(+502 ms cold `bun check --force`)_ |
| Startup to `/api/health` 200                |                         471.0 ms |                                **119.8 ms** |                                **198.9 ms** |
| Idle RSS                                    |                         89.8 MiB |                                **53.4 MiB** |                                **47.7 MiB** |
| `POST /api/db/query` (RLS, c=50)            |   799 rps · p50 62.3ms · 217 MiB |         **3,174 rps** · p50 15.5ms · 90 MiB |         **3,180 rps** · p50 15.5ms · 88 MiB |
| `GET /api/auth/session` (c=50)              | 1,310 rps · p50 37.1ms · 225 MiB |         **10,006 rps** · p50 4.7ms · 85 MiB |         **10,514 rps** · p50 4.5ms · 85 MiB |
| `GET /api/health` _(5s cached probe, c=50)_ |           1,570 rps · p50 31.2ms |                  **36,257 rps** · p50 1.2ms |                  **37,548 rps** · p50 1.2ms |
| `GET /login` _(SSR vs SPA shell, c=10)_     |             591 rps · p50 16.3ms |                  **28,699 rps** · p50 0.3ms |                  **31,040 rps** · p50 0.3ms |

> **Caveats:** `GET /api/health` caches its DB probe for 5 seconds; `GET /login` compares Next.js SSR HTML against a client-rendered SPA shell; Next.js `next build` includes TypeScript checking while native `bun run build` bundles assets only (cold `bun check --force` is reported separately); all targets share loopback CPU with disposable PG17.

### Historical Benchmarks (Next.js 16 Era: `f39a639` / `c342fcf` / `68614e0`)

The charts below preserve the earlier Next.js 16 era comparison between upstream Node + Supabase mock (`f39a639`), Bun + Supabase mock (`c342fcf`), and Bun + real PostgreSQL 17 (`68614e0`). See [`benchmarks/METHODOLOGY.md`](./benchmarks/METHODOLOGY.md) and [`benchmarks/results.json`](./benchmarks/results.json).

### Developer Tooling

<p align="center">
  <img src="./docs/benchmarks/tooling-times.svg" alt="Developer Tooling Duration Benchmark" width="820" />
</p>

### Startup, App Memory (RSS), and Docker Image Size

<p align="center">
  <img src="./docs/benchmarks/runtime-memory-startup.svg" alt="Startup, Memory, and Docker Image Size Benchmark" width="820" />
</p>

### HTTP Throughput & SSE Realtime Scaling

<p align="center">
  <img src="./docs/benchmarks/http-throughput-login.svg" alt="HTTP Throughput on GET /login" width="820" />
</p>

<p align="center">
  <img src="./docs/benchmarks/realtime-sse-scaling.svg" alt="SSE Realtime Scaling on Bun + PostgreSQL 17" width="820" />
</p>

Reproduce locally:

```bash
bun benchmarks/run-benchmarks.mts
bun benchmarks/generate-charts.mts
```

---

## Quick Start

### Option A: Docker-Only (Recommended — No Bun or Node Required)

```bash
git clone https://github.com/luisSchleef/wacrm-bun.git
cd wacrm-bun
./scripts/setup-docker.sh
```

`./scripts/setup-docker.sh` safely creates `.env.local` (`chmod 600`), generates random `POSTGRES_PASSWORD`, `AUTH_SECRET`, `ENCRYPTION_KEY`, and `AUTOMATION_CRON_SECRET` without clobbering existing values, builds and starts PostgreSQL 17 + WACRM, runs SQL migrations automatically, and waits for `GET /api/health` to report `200 OK`.

Open <http://127.0.0.1:3000>.

To run prebuilt multi-arch GHCR images without building locally:

```bash
./scripts/setup-docker.sh --ghcr
```

See [`docs/docker.md`](./docs/docker.md) for reverse-proxy headers, port binding, backups, and cron setup.

### Option B: Local Bun Development

Requires **Bun 1.5+** and **PostgreSQL 17 with `pgvector`**.

```bash
git clone https://github.com/luisSchleef/wacrm-bun.git
cd wacrm-bun
bun install --frozen-lockfile
bun run setup
bun run dev
```

`bun run setup` generates missing secrets in `.env.local` (idempotent, `chmod 600`) and applies `db/migrations/*.sql` if PostgreSQL is reachable.

### Option C: Single Native Executable (No Bun or Node Required at Runtime)

Download prebuilt `wacrm-linux-x64` or `wacrm-linux-arm64` binaries and `SHA256SUMS` from [GitHub Releases](https://github.com/luisSchleef/wacrm-bun/releases), or compile locally with embedded SPA assets and all 75 SQL migrations (no temporary extraction directory required):

```bash
bun run build:binary
bun run test:binary

# Run migrations and start the server against an external PostgreSQL 17 (pgvector) database
DATABASE_URL="postgres://..." ./build/wacrm migrate
DATABASE_URL="postgres://..." AUTH_SECRET="..." ENCRYPTION_KEY="..." STORAGE_DIR="./data/storage" PORT=3000 ./build/wacrm serve
```

---

## Architecture

```text
Browser / Agents
   │  HTTPS + HTTP-only Session Cookie + SSE (/api/realtime)
   ▼
Native Bun 1.5 Server (Bun.serve + React 19 SPA)
   ├── Proxy Gate & Security Headers (signed cookies, CSP, HSTS, Cache-Control)
   ├── Auth & Sessions (Argon2id + PostgreSQL sessions)
   ├── Data Layer (Bun.SQL + PostgreSQL RLS + SQL RPCs)
   ├── Realtime Hub (PostgreSQL LISTEN/NOTIFY → SSE fan-out)
   ├── Private Media Storage (Disk volume + HMAC-signed URLs)
   ├── Public REST API (/api/v1) & MCP Server (mcp-server/)
   └── Outbound / Inbound Integrations
         ├── Meta WhatsApp Cloud API (HMAC-SHA256 verified webhooks)
         └── Optional AI Providers (OpenAI / Anthropic / OpenAI-compatible)
   │
   ▼
PostgreSQL 17 + pgvector (75 SQL migrations in db/migrations/)
```

---

## Meta WhatsApp Business API Setup

1. Create a Meta App at [developers.facebook.com](https://developers.facebook.com/) with the **WhatsApp** product enabled.
2. Copy your **App Secret** (App Settings → Basic) into `META_APP_SECRET` in `.env.local` and restart the app.
3. In WACRM **Settings → WhatsApp**, enter your **Phone Number ID**, **WABA ID**, **Permanent System User Access Token**, and choose a **Verify Token**.
4. Configure the Meta Webhook callback URL to `https://<your-domain>/api/whatsapp/webhook` with the same Verify Token and subscribe to `messages`.

Additional guides:

- [`docs/multi-waba.md`](./docs/multi-waba.md) — Connecting multiple WABAs / Meta Apps
- [`docs/whatsapp-connection-troubleshooting.md`](./docs/whatsapp-connection-troubleshooting.md) — Diagnosing Meta API errors
- [`docs/encryption-key-rotation.md`](./docs/encryption-key-rotation.md) — Rotating `ENCRYPTION_KEY` safely
- [`docs/auth-emails.md`](./docs/auth-emails.md) — Confirmation and password-reset email webhooks

---

## Migrating from Upstream Supabase WACRM

If you already run upstream WACRM on Supabase, use the built-in migration script to import users, domain tables, and private Storage files into standalone PostgreSQL 17:

```bash
bun run db:import-supabase
```

Full step-by-step guide, verification queries, and rollback instructions: [`docs/migration-from-supabase.md`](./docs/migration-from-supabase.md).

---

## Development & Testing

| Command                           | Description                                                                                 |
| --------------------------------- | ------------------------------------------------------------------------------------------- |
| `bun run dev`                     | Start native Bun.serve dev server with client rebuild watcher                               |
| `bun run build`                   | Build production React 19 SPA + Tailwind v4 CSS (`dist/client/`)                            |
| `bun run build:binary`            | Compile single native executable (`build/wacrm`) with embedded assets and migrations        |
| `bun run test:binary`             | Verify compiled binary (`migrate` x2, `serve` with `PATH=/nonexistent`, zero extraction)    |
| `bun run test`                    | Run unit/integration tests with native `bun test`                                           |
| `bun run test:e2e`                | Run isolated Playwright Chromium E2E suite ([`docs/e2e-testing.md`](./docs/e2e-testing.md)) |
| `bun run lint`                    | Native `bun lint` (zero warnings enforced)                                                  |
| `bun run typecheck`               | Native `bun check` across TypeScript files                                                  |
| `bun run format` / `format:check` | Native `bun fmt`                                                                            |
| `bun run db:migrate`              | Apply SQL migrations idempotently                                                           |

MCP server (`mcp-server/`):

```bash
cd mcp-server && bun install --frozen-lockfile && bun run typecheck && bun run build
```

---

## Roadmap

- Multi-arch (`linux/amd64`, `linux/arm64`) automated GHCR container releases on version tags.
- Optional S3-compatible object storage adapter alongside local disk storage.
- Built-in Prometheus/OpenTelemetry metrics endpoint for larger self-hosted deployments.
- Automated PostgreSQL backup helper script for Docker Compose deployments.

---

## Credits & License

- **Upstream project:** Built on [wacrm](https://github.com/ArnasDon/wacrm) by **Arnas Donauskas**, preserving full upstream commit history and copyright.
- **License:** [MIT License](./LICENSE).
