# WACRM Benchmark Methodology & Results

This document describes the controlled, reproducible benchmarks comparing three milestones of WACRM on the same host:

| Target                       | Git SHA   | Runtime & Tooling                                                  | Data & Realtime Backend                                                            |
| ---------------------------- | --------- | ------------------------------------------------------------------ | ---------------------------------------------------------------------------------- |
| **Upstream Node + Supabase** | `f39a639` | Node.js `v26.15.0`, `npm`, Vitest, ESLint, Prettier, `tsc`         | Local HTTP mock of PostgREST/GoTrue (app-only lower bound)                         |
| **Bun + Supabase**           | `e9f5cfa` | Bun `1.5.0`, `bun install`, Vitest, ESLint, Prettier, `tsc`        | Local HTTP mock of PostgREST/GoTrue (app-only lower bound)                         |
| **Bun + PostgreSQL 17**      | `40bf113` | Bun `1.5.0`, native `bun test`, `bun lint`, `bun fmt`, `bun check` | Real disposable `pgvector/pgvector:pg17` container, `Bun.SQL`, `LISTEN/NOTIFY` SSE |

## Hardware & Software Environment

- **Runtimes:** Bun `1.5.0`, Node.js `v26.15.0`, npm `11.12.1`, Docker `29.10.2`
- **Database image:** `pgvector/pgvector:pg17`

## How to Reproduce

```bash
bun benchmarks/run-benchmarks.mts
bun benchmarks/generate-charts.mts
```

The runner:

1. Exports each target commit via `git archive` into isolated directories under `/tmp/wacrm-bench-<runId>/`.
2. Uses unique local ports (`13101`–`13103` for apps, `14999` for the local mock Supabase server, `15439` for disposable PostgreSQL 17) and a disposable container (`wacrm-bench-pg17-<runId>`).
3. Runs a warm-cache clean dependency install, production `next build`, and 3 runs (reporting median) of `test`, `lint`, `format:check`, and `typecheck`.
4. Builds each target's production Docker image and measures uncompressed image size via `docker image inspect`.
5. Starts each standalone Next.js production server, measures cold startup to first HTTP 200 on `/api/health`, idle RSS from `/proc/<pid>/status`, and 4-second bounded HTTP load windows at `1`, `10`, `50`, and `100` concurrent users.
6. On `40bf113` (Bun + PostgreSQL 17), applies all 77 SQL migrations, seeds 200 synthetic contacts, 1 conversation, and 100 synthetic messages, and measures authenticated `/api/auth/session` load plus end-to-end PostgreSQL `LISTEN/NOTIFY` SSE fan-out (`GET /api/realtime`) at `1`, `10`, `50`, and `100` simultaneous subscribers.
7. Removes only its own temporary files, container, and benchmark Docker images on exit.

## Summary of Measured Results

Full machine-readable output is committed in [`benchmarks/results.json`](./results.json).

### 1. Developer Tooling (Lower is Better)

| Metric                          | Node + Supabase (`f39a639`) | Bun + Supabase (`e9f5cfa`) | Bun + PG17 (`40bf113`) | Speedup (`f39a639` → `40bf113`) |
| ------------------------------- | --------------------------: | -------------------------: | ---------------------: | ------------------------------: |
| Clean Install (warm cache)      |                    8,444 ms |                     252 ms |             **243 ms** |                       **34.7×** |
| Production Build (`next build`) |                   27,019 ms |                  26,948 ms |              27,802 ms |         ~1.0× (Turbopack-bound) |
| Unit Tests (median of 3)        |                    9,450 ms |                   5,943 ms |             **874 ms** |                       **10.8×** |
| Lint (median of 3)              |                   16,898 ms |                  14,359 ms |             **793 ms** |                       **21.3×** |
| Format Check (median of 3)      |                   8,000 ms* |                  7,621 ms* |             **106 ms** |                       **75.5×** |
| Typecheck (median of 3)         |                    2,891 ms |                   2,591 ms |              **13 ms** |                        **222×** |

_\*Note: Upstream `f39a639` and `e9f5cfa` exited non-zero on `format:check` due to pre-existing Prettier formatting drift in those commits; wall-clock scan time is still reported accurately._

### 2. Startup, Memory (RSS), and Docker Image Size

| Metric                                  | Node + Supabase (`f39a639`) | Bun + Supabase (`e9f5cfa`) |        Bun + PG17 (`40bf113`) |
| --------------------------------------- | --------------------------: | -------------------------: | ----------------------------: |
| Cold Startup to `/api/health` 200       |                      552 ms |                     428 ms |                    **412 ms** |
| Idle App Process RSS                    |                    122.8 MB |                    98.0 MB |                   **88.1 MB** |
| Peak Load App RSS (`/login`, 100 users) |                    422.5 MB |                   237.7 MB |                  **217.2 MB** |
| Idle Whole-Stack RAM (App + PG17)       |     N/A (external Supabase) |    N/A (external Supabase) | **146.3 MB** (88.1 + 58.2 MB) |
| Docker Production Image Size            |                    354.9 MB |                   347.2 MB |                  **343.8 MB** |

### 3. Production HTTP Throughput & Latency (0% Errors Across All Levels)

#### `GET /login` (SSR HTML)

| Concurrency | Node + Supabase (`f39a639`) | Bun + Supabase (`e9f5cfa`)  | Bun + PG17 (`40bf113`)          |
| ----------- | --------------------------- | --------------------------- | ------------------------------- |
| 1 user      | 211.6 req/s (p95 5.53 ms)   | 420.0 req/s (p95 3.11 ms)   | **487.2 req/s (p95 2.75 ms)**   |
| 10 users    | 474.8 req/s (p95 26.32 ms)  | 686.6 req/s (p95 18.10 ms)  | **838.2 req/s (p95 14.82 ms)**  |
| 50 users    | 495.8 req/s (p95 125.73 ms) | 700.0 req/s (p95 83.73 ms)  | **843.0 req/s (p95 68.43 ms)**  |
| 100 users   | 503.4 req/s (p95 224.22 ms) | 685.8 req/s (p95 175.57 ms) | **816.0 req/s (p95 135.23 ms)** |

#### `GET /api/health` (App + Backend Probe)

| Concurrency | Node + Supabase Mock (`f39a639`) | Bun + Supabase Mock (`e9f5cfa`) | Bun + Real PG17 (`40bf113`)      |
| ----------- | -------------------------------- | ------------------------------- | -------------------------------- |
| 1 user      | 609.4 req/s (p95 2.63 ms)        | 961.4 req/s (p95 1.96 ms)       | **1,390.1 req/s (p95 1.41 ms)**  |
| 10 users    | 771.5 req/s (p95 17.57 ms)       | 1,319.3 req/s (p95 13.43 ms)    | **1,889.5 req/s (p95 9.40 ms)**  |
| 50 users    | 700.8 req/s (p95 123.84 ms)      | 1,430.1 req/s (p95 42.70 ms)    | **2,060.1 req/s (p95 30.57 ms)** |
| 100 users   | 820.3 req/s (p95 144.52 ms)      | 1,438.5 req/s (p95 84.87 ms)    | **2,059.7 req/s (p95 59.37 ms)** |

### 4. Authenticated API & SSE Realtime Scaling (`40bf113` Bun + PostgreSQL 17)

#### Authenticated `GET /api/auth/session` (Live Cookie + PostgreSQL Session Verification)

| Concurrency |    Throughput |      p50 |      p95 |      p99 | Error Rate |  App RSS |
| ----------- | ------------: | -------: | -------: | -------: | ---------: | -------: |
| 1 user      |   852.0 req/s |  1.07 ms |  1.79 ms |  2.64 ms |         0% | 177.1 MB |
| 10 users    | 1,420.2 req/s |  6.42 ms | 10.09 ms | 14.35 ms |         0% | 189.8 MB |
| 50 users    | 1,691.9 req/s | 27.99 ms | 39.99 ms | 48.35 ms |         0% | 205.0 MB |
| 100 users   | 1,752.7 req/s | 56.11 ms | 67.55 ms | 75.54 ms |         0% | 200.0 MB |

#### SSE Realtime Fan-Out (`GET /api/realtime`, 5 DB `INSERT`s × N Concurrent Subscribers)

| Subscribers | Delivered | Delivery Rate | p50 Latency | p95 Latency | p99 Latency |  App RSS |
| ----------- | --------: | ------------: | ----------: | ----------: | ----------: | -------: |
| 1 user      |     5 / 5 |          100% |     5.24 ms |    29.38 ms |    29.38 ms | 191.8 MB |
| 10 users    |   50 / 50 |          100% |     6.20 ms |    29.80 ms |    29.93 ms | 148.9 MB |
| 50 users    | 250 / 250 |          100% |     8.05 ms |    31.99 ms |    32.16 ms | 156.4 MB |
| 100 users   | 500 / 500 |          100% |    11.35 ms |    33.83 ms |    35.33 ms | 168.6 MB |

## Limitations & Fairness Disclosures

1. **Mock vs Real Database Backend:** `f39a639` and `e9f5cfa` require a Supabase project (PostgREST, GoTrue, Kong, Realtime, Storage, PostgreSQL). To avoid live external accounts and keep the benchmark reproducible offline, both Supabase targets were pointed at an in-memory local HTTP mock server. This represents a **lower-bound app-only measurement** for the Supabase targets; a real self-hosted Supabase stack adds multiple containers, network hops, and significant RAM/CPU overhead. Meanwhile, `40bf113` ran against a **real PostgreSQL 17 container** end-to-end.
2. **Whole-Stack Comparison:** Because a full self-hosted Supabase stack (~10+ containers) was not provisioned, whole-stack RAM/CPU is reported only for `40bf113` (App + `pgvector/pgvector:pg17` = 146.3 MB idle) and marked N/A for Supabase targets.
3. **Docker Build Fix for `40bf113`:** Commit `40bf113` omitted `scripts/e2e-run.mts` from `.dockerignore` while excluding `e2e/`, which caused `next build` inside Docker to fail typechecking. The benchmark script appends `scripts/e2e-run.mts` to `.dockerignore` in the temporary `40bf113` export before measuring image size; this bug is permanently fixed on the publication candidate branch (`6914667`).
4. **Single-Host Loopback Load:** Load generator and server ran on the same host over loopback (`127.0.0.1`), which bounds peak throughput by shared CPU and eliminates WAN latency. Numbers are valid for controlled relative comparisons on this hardware, not absolute production capacity guarantees.
5. **External Services Mocked:** No live Meta WhatsApp Cloud API, OpenAI, Anthropic, or Supabase accounts were contacted.
