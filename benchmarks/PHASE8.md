# Phase 8 Native Bun Benchmarks

Controlled, reproducible comparison of the published Next.js 16 standalone baseline (`f7e19f8`) against the native `Bun.serve` + React 19 SPA server (`src/server/index.ts`) and the single compiled native executable (`build/wacrm`).

## Reproduction

```bash
bun --no-env-file benchmarks/phase8-bench.mts
```

Raw sanitized output is stored in [`benchmarks/phase8-results.json`](./phase8-results.json).

## Environment & Isolation

- **Runtime:** Bun `1.5.0`
- **Database:** Disposable tmpfs-backed `pgvector/pgvector:pg17` container on an ephemeral loopback port
- **Isolation:** Allowlisted environment variables only (no `.env.local` or host secrets), ephemeral loopback ports (never `3000` or `54332`), published `f7e19f8` extracted via `git archive` into a temporary directory, full cleanup on exit.

## Summary Results (0% Errors Across All Targets)

| Metric                                      |                             Next.js 16 (`f7e19f8`) |                                    Native `Bun.serve` |                       Compiled Binary (`build/wacrm`) |
| ------------------------------------------- | -------------------------------------------------: | ----------------------------------------------------: | ----------------------------------------------------: |
| Build time                                  |                             32,311 ms _(incl. TS)_ |          524 ms _(+ 502 ms cold `bun check --force`)_ |          550 ms _(+ 502 ms cold `bun check --force`)_ |
| Startup to `/api/health` 200                |                                           471.0 ms |                                          **119.8 ms** |                                          **198.9 ms** |
| Idle RSS                                    |                                           89.8 MiB |                                          **53.4 MiB** |                                          **47.7 MiB** |
| `POST /api/db/query` (RLS, c=10)            |   648.9 rps · p50 14.82ms · 202.3 MiB · 121.8% CPU |  **2,990.0 rps** · p50 3.18ms · 81.3 MiB · 101.3% CPU |   **2,932.8 rps** · p50 3.25ms · 78.6 MiB · 99.6% CPU |
| `POST /api/db/query` (RLS, c=50)            |   799.4 rps · p50 62.25ms · 216.6 MiB · 111.4% CPU | **3,174.3 rps** · p50 15.49ms · 89.7 MiB · 100.9% CPU |  **3,180.4 rps** · p50 15.50ms · 88.3 MiB · 99.9% CPU |
| `GET /api/auth/session` (c=10)              |  1,027.3 rps · p50 9.17ms · 187.9 MiB · 131.1% CPU |  **3,943.1 rps** · p50 1.35ms · 76.9 MiB · 131.0% CPU |  **8,511.6 rps** · p50 1.08ms · 76.0 MiB · 122.6% CPU |
| `GET /api/auth/session` (c=50)              | 1,310.3 rps · p50 37.08ms · 225.3 MiB · 119.0% CPU | **10,005.7 rps** · p50 4.73ms · 85.2 MiB · 117.5% CPU | **10,513.5 rps** · p50 4.51ms · 84.6 MiB · 115.8% CPU |
| `GET /api/health` _(5s cached probe, c=50)_ | 1,569.8 rps · p50 31.23ms · 231.1 MiB · 118.2% CPU |  **36,257.1 rps** · p50 1.20ms · 86.1 MiB · 91.0% CPU |  **37,548.0 rps** · p50 1.15ms · 84.1 MiB · 90.0% CPU |
| `GET /login` _(SSR vs SPA shell, c=10)_     |   590.7 rps · p50 16.28ms · 218.8 MiB · 154.6% CPU |  **28,699.4 rps** · p50 0.30ms · 87.0 MiB · 96.7% CPU |  **31,040.4 rps** · p50 0.28ms · 84.8 MiB · 91.3% CPU |

## Caveats & Methodological Limitations

1. **Cached health probe:** `GET /api/health` caches the database probe for 5 seconds (`DATABASE_PROBE_CACHE_MS=5000`). Its throughput reflects HTTP routing, proxy cookie check, and security-header overhead rather than per-request SQL round-trips.
2. **Equal authenticated database routes:** `GET /api/auth/session` and `POST /api/db/query` execute real PostgreSQL 17 queries (with RLS on `/api/db/query`) on every request across all three targets and are the primary apples-to-apples server comparison.
3. **SSR HTML vs SPA HTML shell:** `GET /login` on `f7e19f8` returns Next.js server-rendered HTML with an RSC payload, whereas native `Bun.serve` returns a lightweight SPA HTML shell that renders the form client-side after loading the cached JS/CSS bundle.
4. **Build vs typecheck scope:** Next.js `next build` runs TypeScript checking as part of the build step. Native `bun run build` and `bun run build:binary` bundle assets only, so cold `bun check --force` (501.5 ms) is measured and reported separately.
5. **Single-host loopback contention:** The load generator, app server, and disposable tmpfs PostgreSQL 17 container share CPU on the same host; 3-second windows per concurrency level give directional comparisons rather than multi-hour soak measurements.
