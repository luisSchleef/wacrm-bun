#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."
root="$PWD"
work="$(mktemp -d)"
container='' full='' native=''
cleanup() {
  for pid in "$native" "$full"; do
    if [[ -n "$pid" ]]; then
      kill "$pid" 2>/dev/null || true
      wait "$pid" || true
    fi
  done
  if [[ -n "$container" ]]; then docker rm -fv "$container" >/dev/null; fi
  rm -r -- "$work"
}
trap cleanup EXIT
trap 'exit 1' INT TERM
bun --no-env-file build experiments/bun/native.mts --target=bun --outfile "$work/native.mjs"
bin="$root/build/wacrm"
cd "$work"
export TMPDIR="$work"
unset AUTH_EMAIL_WEBHOOK_URL AUTH_LOG_LINKS ENCRYPTION_KEYS NEXT_DIST_DIR META_APP_SECRET META_API_BASE_URL
export STORAGE_DIR="$work/media" AUTH_REQUIRE_EMAIL_CONFIRMATION=false
password="$(openssl rand -hex 24)"
container="$(docker run -d --rm -p 127.0.0.1::5432 -e POSTGRES_PASSWORD="$password" -e POSTGRES_DB=wacrm_e2e_native pgvector/pgvector:pg17)"
pgport="$(docker port "$container" 5432/tcp | cut -d: -f2)"
export DATABASE_URL="postgres://postgres:$password@127.0.0.1:$pgport/wacrm_e2e_native"
export AUTH_SECRET="$(openssl rand -hex 32)" ENCRYPTION_KEY="$(openssl rand -hex 32)"
export PORT="$(bun --no-env-file -e 'const server=Bun.serve({port:0,hostname:"127.0.0.1",fetch(){return new Response()}});console.log(server.port);server.stop()')"
export NEXT_PUBLIC_SITE_URL="http://127.0.0.1:$PORT"
for _ in {1..40}; do
  if docker exec "$container" pg_isready -h 127.0.0.1 -U postgres >/dev/null; then break; fi
  sleep 0.5
done
PATH=/nonexistent "$bin" migrate | tail -1
PATH=/nonexistent "$bin" migrate | tail -1
PATH=/nonexistent WACRM_HOST=127.0.0.1 "$bin" >full.log 2>&1 &
full=$!
bun --no-env-file native.mjs >native.log 2>&1 &
native=$!
for _ in {1..80}; do
  kill -0 "$full" 2>/dev/null || break
  if curl --max-time 2 -fs "$NEXT_PUBLIC_SITE_URL/api/health" >health && [[ -s native.log ]]; then break; fi
  sleep 0.25
done
if ! grep -q '"database":"ok"' health; then tail -c 1000 full.log; exit 1; fi
export NATIVE_URL="$(head -1 native.log)"
bun --no-env-file "$root/experiments/bun/parity.mts"
kill -TERM "$full"
wait "$full" || [[ $? == 143 ]]
full=''
if compgen -G "$work/wacrm-server-*" >/dev/null; then
  echo "Failed to clean up the extracted server" >&2
  exit 1
fi
