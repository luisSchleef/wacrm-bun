# End-to-End Testing (Playwright Chromium)

WACRM ships an isolated Playwright Chromium E2E suite that exercises the real Next.js + Bun backend, real SQL migrations on PostgreSQL 17 with `pgvector`, private local file storage, and live SSE streams.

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

Pass extra Playwright CLI flags directly through the script, for example:

```bash
bun run test:e2e e2e/auth.spec.ts
bun run test:e2e --grep "SSE"
```

## Isolation & Safety Guarantees

`scripts/e2e-run.mts` enforces fail-closed guardrails (`e2e/support/safety.ts`) before starting any resource:

- **Database**: Launches a disposable `pgvector/pgvector:pg17` container on an ephemeral loopback port with a `wacrm_e2e_*` database name and applies all migrations via `scripts/db-migrate.mts`. In CI, `E2E_DATABASE_URL` may point to a loopback `wacrm_e2e_*` service container. Non-loopback hosts or non-`wacrm_e2e_*` databases are rejected.
- **Environment & Secrets**: Runs with `--no-env-file` and explicitly overrides app env vars with fresh per-run random test secrets (`AUTH_SECRET`, `ENCRYPTION_KEY`, `META_APP_SECRET`, `AUTOMATION_CRON_SECRET`), preventing `.env.local` leakage.
- **Build & Ports**: Builds into an isolated `.next-e2e-<runId>` directory and serves on ephemeral loopback ports (never port `3000` and never `.next`). A secondary server instance serves `NEXT_PUBLIC_APP_LOCALE=es` for locale verification.
- **Storage**: Uses a temporary directory under the OS temp folder (`wacrm-e2e-*`), never `./data`.
- **External Services**: Only external HTTP dependencies are simulated on a local loopback server (`e2e/support/fake-external-server.ts`):
  - Meta Graph API (`META_API_BASE_URL=http://127.0.0.1:<port>`)
  - Auth email webhook (`AUTH_EMAIL_WEBHOOK_URL=http://127.0.0.1:<port>/auth-email`)
- **Cleanup**: Stops its child servers, removes only its own disposable Docker container, `.next-e2e-<runId>` build dir, and temp storage dir on both success and failure (including `SIGINT`/`SIGTERM`).

## CI Execution

The `e2e` job in `.github/workflows/ci.yml` starts a `pgvector/pgvector:pg17` service container with database `wacrm_e2e_ci`, installs Chromium (`bunx playwright install --with-deps chromium`), and runs `bun run test:e2e`. Playwright is a `devDependency` only and is excluded from the production Docker image (`.dockerignore` + standalone runner stage).
