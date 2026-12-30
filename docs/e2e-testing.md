# End-to-End Testing (Playwright Chromium)

WACRM ships an isolated Playwright Chromium E2E suite that exercises the real native `Bun.serve` + React 19 SPA backend, real SQL migrations on PostgreSQL 17 with `pgvector`, private local file storage, and live SSE streams.

## Prerequisites

- Bun `1.5.0`
- Docker daemon (used locally to launch a disposable `pgvector/pgvector:pg17` container)
- Playwright Chromium browser binary:

```bash
bun run test:e2e:install
```

## Running Locally

```bash
bun run test:e2e
```

To run the exact same Playwright suite against the compiled single-file executable (`build/wacrm`):

```bash
bun run build:binary
E2E_BINARY_PATH=build/wacrm bun run test:e2e
```

Pass extra Playwright CLI flags directly through the script, for example:

```bash
bun run test:e2e e2e/auth.spec.ts
bun run test:e2e --grep "SSE"
```

## Isolation & Safety Guarantees

`scripts/e2e-run.mts` enforces fail-closed guardrails (`e2e/support/safety.ts`) before starting any resource:

- **Database**: Launches a disposable `pgvector/pgvector:pg17` container on an ephemeral loopback port with a `wacrm_e2e_*` database name and applies all migrations via `scripts/db-migrate.mts`. In CI, `E2E_DATABASE_URL` may point to a loopback `wacrm_e2e_*` service container. Non-loopback hosts or non-`wacrm_e2e_*` databases are rejected before any temp directory, container, or connection is created.
- **Environment & Secrets**: Runs with `--no-env-file` inside a disposable temporary workspace copy that excludes `.env*` files, and sets fresh per-run random test secrets (`AUTH_SECRET`, `ENCRYPTION_KEY`, `META_APP_SECRET`, `AUTOMATION_CRON_SECRET`), preventing `.env.local` leakage.
- **Workspace, Build & Ports**: Copies app sources and `bun.lock` into a temp workspace under the OS temp directory (`wacrm-e2e-*`), installs dependencies into that isolated workspace via `bun install --frozen-lockfile --ignore-scripts`, builds the React SPA into `dist/client/` inside the temp workspace (or uses `E2E_BINARY_PATH` when testing the compiled binary), and serves on ephemeral loopback ports (never port `3000`). A secondary server instance serves `NEXT_PUBLIC_APP_LOCALE=es` for locale verification.
- **Storage**: Uses a temporary directory under the OS temp folder (`wacrm-e2e-*`), never `./data`.
- **External Services**: Only external HTTP dependencies are simulated on a local loopback server (`e2e/support/fake-external-server.ts`):
  - Meta Graph API (`META_API_BASE_URL=http://127.0.0.1:<port>` — restricted strictly to local loopback `http:` origins; arbitrary remote `https:` destinations are rejected and fall back to `https://graph.facebook.com`)
  - Auth email webhook (`AUTH_EMAIL_WEBHOOK_URL=http://127.0.0.1:<port>/auth-email`)
- **Cleanup**: On success, failure, `SIGINT`, or `SIGTERM`, stops and awaits all active child process groups (builds, migrations, servers, Playwright) before stopping the fake server, removing only its own disposable Docker container (surfacing removal errors), and deleting the temp root directory.

## CI Execution

The `e2e` job in `.github/workflows/ci.yml` starts a `pgvector/pgvector:pg17` service container with database `wacrm_e2e_ci`, installs Chromium (`bunx playwright install --with-deps chromium`), and runs `bun run test:e2e`. Playwright is a `devDependency` only and is excluded from the production Docker image (`.dockerignore` + standalone runner stage).
