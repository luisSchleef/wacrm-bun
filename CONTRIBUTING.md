# Contributing to WACRM Bun

WACRM Bun is a self-hosted, MIT-licensed Bun 1.5 + PostgreSQL 17 edition of
[ArnasDon/wacrm](https://github.com/ArnasDon/wacrm). Bug reports, security
disclosures, documentation fixes, and focused pull requests are welcome.

## Quick Local Setup

### Option 1: Docker-only (no Bun required)

```bash
./scripts/setup-docker.sh
```

### Option 2: Bun development environment

Requires **Bun 1.5+** and **PostgreSQL 17 with `pgvector`**.

```bash
bun install --frozen-lockfile
bun run setup
bun run dev
```

## Development Commands

| Command                                   | Purpose                                                                                                        |
| ----------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| `bun run setup`                           | Idempotent `.env.local` secret generation, validation, and migration                                           |
| `bun run dev`                             | Next.js 16 dev server on Bun                                                                                   |
| `bun run build`                           | Production build (`next build`)                                                                                |
| `bun run format` / `bun run format:check` | Native `bun fmt`                                                                                               |
| `bun run lint`                            | Native `bun lint` (zero warnings enforced)                                                                     |
| `bun run typecheck`                       | Native `bun check`                                                                                             |
| `bun run test`                            | Native `bun test` unit/integration suite                                                                       |
| `bun run test:e2e`                        | Isolated Playwright Chromium E2E suite ([`docs/e2e-testing.md`](./docs/e2e-testing.md))                        |
| `bun run db:migrate`                      | Apply `db/migrations/*.sql` idempotently                                                                       |
| `bun run db:import-supabase`              | Import data and storage from Supabase ([`docs/migration-from-supabase.md`](./docs/migration-from-supabase.md)) |

## Pull Request Guidelines

1. Open an issue first for non-trivial changes to align on scope.
2. Keep PRs focused and atomic; use Conventional Commits (`feat:`, `fix:`, `docs:`, `chore:`).
3. Ensure `bun run format:check`, `bun run lint`, `bun run typecheck`, `bun run test`, and `bun run build` all pass locally.
4. Update documentation (`README.md`, `README.es.md`, `docs/*.md`) when user-facing behavior or env vars change.
5. Never commit secrets, `.env.local`, or real customer data.

## CI Runners

Workflows under `.github/workflows/` default to GitHub-hosted `ubuntu-latest`
runners so forks work with zero extra setup. Maintainers can optionally set the
repository variable `CI_RUNNER` (for example `CI_RUNNER=instabox-medium` when
using [InstaBox CI](https://instabox.sh/docs/use-cases/ci) on the Free plan):

- Only trusted events (`push`, `workflow_dispatch`, and same-repo pull requests)
  use `vars.CI_RUNNER`. Untrusted pull requests from external forks always stay
  on `ubuntu-latest`.
- Jobs in `ci.yml` (`check` → `docker` → `e2e`) and `release.yml` (`verify` →
  `publish`) run sequentially to fail fast and fit within single-box Free plan
  concurrency limits.

## Security Issues

**Do not open public issues for security vulnerabilities.** Follow the private
disclosure instructions in [`.github/SECURITY.md`](./.github/SECURITY.md).

## Licensing & Attribution

WACRM Bun is distributed under the [MIT License](./LICENSE), preserving
upstream copyright (`Arnas Donauskas`). Contributions are accepted under MIT.
