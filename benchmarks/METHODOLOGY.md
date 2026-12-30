# WACRM Benchmark Methodology & Results

This document describes the controlled, reproducible benchmarks comparing three public commits in the ancestry of `release/wacrm-bun-candidate` on the same host:

| Target                   | Public Git SHA | Runtime & Tooling                                                  | Data & Realtime Backend                                                            |
| ------------------------ | -------------- | ------------------------------------------------------------------ | ---------------------------------------------------------------------------------- |
| **Node + Mock Supabase** | `f39a639`      | Node.js `v26.15.0`, `npm`, Vitest, ESLint, Prettier, `tsc`         | Local HTTP mock of PostgREST/GoTrue (app-only lower bound)                         |
| **Bun + Mock Supabase**  | `c342fcf`      | Bun `1.5.0`, `bun install`, Vitest, ESLint, Prettier, `tsc`        | Local HTTP mock of PostgREST/GoTrue (app-only lower bound)                         |
| **Bun + Real PG17**      | `68614e0`      | Bun `1.5.0`, native `bun test`, `bun lint`, `bun fmt`, `bun check` | Real disposable `pgvector/pgvector:pg17` container, `Bun.SQL`, `LISTEN/NOTIFY` SSE |

## Hardware & Software Environment

- **Runtimes:** Bun `1.5.0`, Node.js `v26.15.0`, npm `11.12.1`, Docker `29.10.2`
- **Database image:** `pgvector/pgvector:pg17` (tmpfs-backed disposable container)
- **Docker build platform verified locally:** `linux/amd64` only (`linux/arm64` is configured in `.github/workflows/release.yml` via QEMU/Buildx and was not built locally)

## How to Reproduce

The published commands were verified directly inside a clean `git clone --single-branch --no-local --branch release/wacrm-bun-candidate` checkout containing no private refs or objects:

```bash
bun benchmarks/run-benchmarks.mts
bun benchmarks/generate-charts.mts
```

Safety and measurement guarantees in `benchmarks/run-benchmarks.mts`:

1. **No secret inheritance:** Uses an allowlisted host environment (`PATH`, `HOME`, `USER`, `TMPDIR`, `LANG`, `LC_ALL`, `DOCKER_HOST`, `XDG_CACHE_HOME`, `BUN_INSTALL`) and `--no-env-file` so `.env.local` and host secrets are never loaded.
2. **Port-collision guard:** Probes all required loopback ports (`13101`–`13103`, `14999`, `15439`) before sending traffic and aborts if any port is occupied.
3. **Disposable resources:** Exports each commit via `git archive` into `/tmp/wacrm-bench-<runId>/`, runs `pgvector/pgvector:pg17` with `--tmpfs /var/lib/postgresql/data` (zero anonymous volumes), and removes only its own container, benchmark images, and temp directory on exit.
4. **During-load sampling:** Polls `/proc/<pid>/status` (`VmRSS`, converted to MiB via KiB / 1024) every 200 ms and `docker stats --no-stream` asynchronously _during_ active load windows to capture true peak RSS (MiB) and PG17 CPU (%).
5. **Uncached typecheck:** Clears `tsconfig.tsbuildinfo` before every trial and forces full uncached checking across all targets: `tsc --noEmit --incremental false` on `f39a639` (Node) and `c342fcf` (Bun), and `bun check --force` on `68614e0` (621 files). Warm incremental `bun check` time (`9 ms` median) is recorded separately in `benchmarks/results.json`.

## Summary of Measured Results

Full machine-readable output is committed in [`benchmarks/results.json`](./results.json).

### 1. Developer Tooling (Lower is Better)

| Metric                          |      Node + Mock Supabase (`f39a639`) |       Bun + Mock Supabase (`c342fcf`) |                 Bun + Real PG17 (`68614e0`) | Speedup (`f39a639` → `68614e0`) |
| ------------------------------- | ------------------------------------: | ------------------------------------: | ------------------------------------------: | ------------------------------: |
| Clean Install (warm cache)      |                              8,504 ms |                                282 ms |                                  **258 ms** |                       **33.0×** |
| Production Build (`next build`) |                             26,898 ms |                             26,786 ms |                                   28,948 ms |        ~0.93× (Turbopack-bound) |
| Unit Tests (median of 3)        |                              9,570 ms |                              5,945 ms |                                  **875 ms** |                       **10.9×** |
| Lint (median of 3)              |                             16,842 ms |                             14,454 ms |                                  **776 ms** |                       **21.7×** |
| Format Check (median of 3)      |                      8,070 ms (fail)* |                      7,128 ms (fail)* |                           **111 ms (pass)** |                            N/A* |
| Typecheck Cold (median of 3)    | 12,964 ms (`tsc --incremental false`) | 13,947 ms (`tsc --incremental false`) | **400 ms** (`bun check --force`, 621 files) |                       **32.4×** |

_\*`format:check` exited non-zero on `f39a639` and `c342fcf` due to pre-existing Prettier formatting drift in those commits; no speedup multiplier is claimed against failed checks. Warm incremental `bun check` on `68614e0` completed in `9 ms` median (runs `[9, 9, 9]`, recorded separately in `benchmarks/results.json` and excluded from cold speedup comparisons)._

### 2. Startup, Memory (MiB RSS), and Docker Image Size (`linux/amd64`)

| Metric                                                         | Node + Mock Supabase (`f39a639`) | Bun + Mock Supabase (`c342fcf`) |     Bun + Real PG17 (`68614e0`) |
| -------------------------------------------------------------- | -------------------------------: | ------------------------------: | ------------------------------: |
| Cold Startup to `/api/health` 200                              |                           568 ms |                          435 ms |                      **437 ms** |
| Idle App Process RSS                                           |                        121.7 MiB |                        97.9 MiB |                    **88.3 MiB** |
| Peak Load App RSS (`/login`, 100 clients, sampled during load) |                        443.9 MiB |                       314.3 MiB |                   **275.4 MiB** |
| Idle Whole-Stack RAM (App + PG17)                              |            N/A (mocked Supabase) |           N/A (mocked Supabase) | **167.8 MiB** (88.3 + 79.5 MiB) |
| Docker Production Image Size (`linux/amd64`)                   |                        354.9 MiB |                       347.2 MiB |                   **343.8 MiB** |

### 3. Production HTTP Throughput & Latency (Closed-Loop Concurrent Clients, 0% Errors)

#### `GET /login` (SSR HTML)

| Concurrent Clients | Node + Mock Supabase (`f39a639`) | Bun + Mock Supabase (`c342fcf`) | Bun + Real PG17 (`68614e0`)     |
| ------------------ | -------------------------------- | ------------------------------- | ------------------------------- |
| 1 client           | 212.6 req/s (p95 5.55 ms)        | 426.6 req/s (p95 3.10 ms)       | **471.8 req/s (p95 2.81 ms)**   |
| 10 clients         | 473.0 req/s (p95 26.68 ms)       | 705.2 req/s (p95 17.66 ms)      | **813.0 req/s (p95 15.32 ms)**  |
| 50 clients         | 504.0 req/s (p95 117.15 ms)      | 721.3 req/s (p95 78.10 ms)      | **865.4 req/s (p95 65.69 ms)**  |
| 100 clients        | 509.1 req/s (p95 223.59 ms)      | 699.5 req/s (p95 155.45 ms)     | **844.0 req/s (p95 141.43 ms)** |

#### `GET /api/health` (App + Backend Probe)

| Concurrent Clients | Node + Mock Supabase (`f39a639`) | Bun + Mock Supabase (`c342fcf`) | Bun + Real PG17 (`68614e0`)      |
| ------------------ | -------------------------------- | ------------------------------- | -------------------------------- |
| 1 client           | 619.4 req/s (p95 2.55 ms)        | 962.0 req/s (p95 1.96 ms)       | **1,405.8 req/s (p95 1.35 ms)**  |
| 10 clients         | 779.6 req/s (p95 17.63 ms)       | 1,295.1 req/s (p95 13.60 ms)    | **1,902.0 req/s (p95 9.27 ms)**  |
| 50 clients         | 796.4 req/s (p95 83.99 ms)       | 1,378.8 req/s (p95 45.74 ms)    | **2,028.9 req/s (p95 30.35 ms)** |
| 100 clients        | 808.0 req/s (p95 171.54 ms)      | 1,436.6 req/s (p95 81.76 ms)    | **1,979.8 req/s (p95 62.29 ms)** |

### 4. Authenticated API & SSE Realtime Scaling (`68614e0` Bun + Real PostgreSQL 17)

#### Authenticated `GET /api/auth/session` (Live Cookie + PostgreSQL Session Verification)

| Concurrent Clients |    Throughput |      p50 |      p95 |      p99 | Error Rate | Peak App RSS | Mean PG17 CPU |
| ------------------ | ------------: | -------: | -------: | -------: | ---------: | -----------: | ------------: |
| 1 client           |   842.1 req/s |  1.10 ms |  1.85 ms |  2.66 ms |         0% |    179.2 MiB |          4.2% |
| 10 clients         | 1,385.0 req/s |  6.72 ms | 10.38 ms | 13.99 ms |         0% |    203.3 MiB |         12.8% |
| 50 clients         | 1,667.9 req/s | 28.43 ms | 40.81 ms | 50.14 ms |         0% |    227.6 MiB |          7.8% |
| 100 clients        | 1,751.9 req/s | 55.61 ms | 66.23 ms | 76.29 ms |         0% |    206.5 MiB |         10.2% |

#### SSE Realtime Fan-Out (`GET /api/realtime`, 5 DB `INSERT`s × N Concurrent Subscribers)

| SSE Subscribers | Delivered | Delivery Rate | p50 Latency | p95 Latency | p99 Latency | Peak App RSS |
| --------------- | --------: | ------------: | ----------: | ----------: | ----------: | -----------: |
| 1 subscriber    |     5 / 5 |          100% |     1.79 ms |    27.16 ms |    27.16 ms |    202.3 MiB |
| 10 subscribers  |   50 / 50 |          100% |     2.61 ms |    25.51 ms |    25.56 ms |    150.3 MiB |
| 50 subscribers  | 250 / 250 |          100% |     5.84 ms |    30.32 ms |    30.44 ms |    159.3 MiB |
| 100 subscribers | 500 / 500 |          100% |     7.37 ms |    25.99 ms |    26.13 ms |    172.6 MiB |

## Limitations & Fairness Disclosures

1. **Mock vs Real Database Backend:** `f39a639` and `c342fcf` require a Supabase stack (PostgREST, GoTrue, Kong, Realtime, Storage, PostgreSQL). To avoid live accounts and keep benchmarks offline-reproducible, both Supabase targets hit an in-memory local HTTP mock server (app-only lower bound without multi-container Supabase overhead), while `68614e0` ran end-to-end against a real `pgvector/pgvector:pg17` container.
2. **Whole-Stack Comparison:** Whole-stack RAM/CPU is reported only for `68614e0` (App + `pgvector/pgvector:pg17`) and marked N/A for Supabase targets.
3. **Concurrent Clients vs Real Users:** HTTP load numbers measure closed-loop concurrent request workers (`1 / 10 / 50 / 100 concurrent clients`) issuing continuous requests without think time; SSE numbers measure simultaneous open `EventSource` subscribers (`1 / 10 / 50 / 100 subscribers`).
4. **Docker Build Fix for `68614e0`:** Commit `68614e0` omitted `scripts/e2e-run.mts` from `.dockerignore` while excluding `e2e/`, which caused `next build` inside Docker to fail typechecking. The benchmark script appends `scripts/e2e-run.mts` to `.dockerignore` in the temporary `68614e0` export before measuring image size; this bug is permanently fixed on the candidate branch (`6914667`).
5. **Single-Host Loopback & Architecture:** Load generator and server shared one host over loopback (`127.0.0.1`). Docker images were built and measured for `linux/amd64` only.
6. **External Services Mocked:** No live Meta WhatsApp Cloud API, OpenAI, Anthropic, or Supabase accounts were contacted.
