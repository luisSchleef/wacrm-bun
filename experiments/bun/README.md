# Bun distribution and HTTP experiments

These opt-in experiments leave the production Docker image, Next.js routes and development server unchanged. Tested on Linux x64 with Bun 1.5.0.

## Package the CRM

From the repository root with Bash, Bun 1.5 and tar installed, run

```sh
NEXT_PUBLIC_APP_LOCALE=es bun --no-env-file run build:binary
bun --no-env-file run test:binary
```

The build uses an isolated workspace, a frozen install and an allowlist of environment variables. Set NEXT_PUBLIC_SITE_URL at build time if needed. It packages the Next.js standalone server, static files, public assets, SQL migrations and the Bun runtime in build/wacrm. Rebuild on the intended target platform. The launcher uses Bun 1.5's BUN_BE_BUN mode for on-disk module resolution, so retest after upgrading Bun.

The verification command requires Docker, curl and OpenSSL. It uses a temporary loopback PostgreSQL 17 container with pgvector, random credentials and temporary storage. It runs migrations twice, checks the packaged server without Bun or Node on PATH and compares the two HTTP implementations. It does not run the full Playwright suite.

To try the binary separately, export DATABASE_URL, AUTH_SECRET, ENCRYPTION_KEY, STORAGE_DIR and NEXT_PUBLIC_SITE_URL in the process environment. Use a persistent storage directory and an isolated PostgreSQL 17 database with pgvector. The executable does not automatically load a local environment file. Migrations modify the selected database, so back it up before upgrading.

```sh
./build/wacrm migrate
PORT=3100 WACRM_HOST=127.0.0.1 ./build/wacrm serve
```

The artifact is a self-extracting executable. Each invocation needs a writable temporary directory and space for an expanded server tree. Normal shutdown removes the tree. A hard kill may leave temporary files. It still uses Next.js and needs a separate database. Keep Docker as the default distribution until cold start, memory and packaging across target platforms are measured.

## Evaluate native HTTP

The loopback-only Bun.serve prototype implements GET /api/health and GET /api/auth/session with the existing database probe, signature checks, session store and cookie options. The verifier checks equivalent bodies and no-store caching for healthy, anonymous, authenticated, tampered and revoked cases. The prototype requires an isolated wacrm_e2e_* database. Do not expose it as a public server.

The app currently has 72 route handlers and 23 pages. The trial demonstrates that the SQL and session logic can run outside Next.js. It does not replace the framework. Moving the remaining routes requires parity for request-scoped cookies, authorization, streaming and cancellation, signed webhooks, media and proxy headers. The UI also depends on App Router layouts, navigation, localization, assets and server rendering.

Keep the existing server for production. Before moving more routes, test cookie renewal, cross-account isolation, SSE revocation and signed media access against both implementations. Compare performance on matching authenticated workloads with the same database, headers and middleware before deciding whether to split the API from the UI.
