#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."
root="$PWD"
work="$(mktemp -d)"
trap 'rm -r -- "$work"' EXIT
mkdir -p build
cp -R src messages public package.json bun.lock tsconfig.json next.config.ts postcss.config.mjs "$work/"
cd "$work"
# Only public build inputs should reach the distributable.
export NEXT_PUBLIC_APP_LOCALE="${NEXT_PUBLIC_APP_LOCALE:-en}"
export NEXT_PUBLIC_SITE_URL="${NEXT_PUBLIC_SITE_URL:-}"
env -i PATH="$PATH" HOME="$HOME" bun --no-env-file install --frozen-lockfile --ignore-scripts
env -i PATH="$PATH" HOME="$HOME" NEXT_TELEMETRY_DISABLED=1 \
  NEXT_PUBLIC_APP_LOCALE="$NEXT_PUBLIC_APP_LOCALE" NEXT_PUBLIC_SITE_URL="$NEXT_PUBLIC_SITE_URL" \
  bun --no-env-file run build
cp -R public .next/standalone/
cp -R .next/static .next/standalone/.next/
mkdir -p .next/standalone/db
cp -R "$root/db/migrations" .next/standalone/db/migrations
cp "$root/scripts/db-migrate.mts" .next/standalone/
tar -czf server.tgz -C .next/standalone .
cp "$root/experiments/bun/launcher.mts" .
env -i PATH="$PATH" HOME="$HOME" bun --no-env-file build --compile --no-compile-autoload-dotenv --no-compile-autoload-bunfig \
  --asset=server.tgz launcher.mts --outfile "$root/build/wacrm"
