#!/usr/bin/env bash
set -euo pipefail

# Idempotent, no-clobber Docker-only setup for WACRM Bun.
# Generates missing/placeholder secrets securely (chmod 600), validates the
# configuration, and optionally starts the Docker Compose stack.

ENV_FILE=".env.local"
ENV_ONLY=0
NO_BUILD=0
PROJECT_NAME=""
COMPOSE_FILES=("-f" "docker-compose.yml")

usage() {
  cat <<'EOF'
Usage: ./scripts/setup-docker.sh [options]

Options:
  --env-file <path>      Target env file (default: .env.local)
  --env-only             Generate/validate env file only; do not start Docker
  --no-build             Skip --build when starting Compose (e.g. prebuilt image)
  --ghcr                 Use docker-compose.ghcr.yml (pull prebuilt image)
  --project-name <name>  Override Docker Compose project name
  -h, --help             Show this help message
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --env-file)
      ENV_FILE="$2"
      shift 2
      ;;
    --env-only)
      ENV_ONLY=1
      shift
      ;;
    --no-build)
      NO_BUILD=1
      shift
      ;;
    --ghcr)
      COMPOSE_FILES+=("-f" "docker-compose.ghcr.yml")
      NO_BUILD=1
      shift
      ;;
    --project-name)
      PROJECT_NAME="$2"
      shift 2
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "Unknown option: $1" >&2
      usage >&2
      exit 1
      ;;
  esac
done

gen_hex() {
  local bytes="$1"
  if command -v openssl >/dev/null 2>&1; then
    openssl rand -hex "$bytes"
  elif [[ -r /dev/urandom ]]; then
    od -An -tx1 -N "$bytes" /dev/urandom | tr -d ' \n'
  else
    echo "Error: neither openssl nor /dev/urandom is available for secret generation." >&2
    exit 1
  fi
}

get_env_val() {
  local key="$1"
  local file="$2"
  if [[ ! -f "$file" ]]; then
    return 0
  fi
  awk -F= -v k="$key" '
    $0 ~ "^[[:space:]]*" k "=" {
      sub(/^[[:space:]]*[^=]+=/, "", $0)
      val = $0
    }
    END { print val }
  ' "$file" | sed -e 's/^"//' -e 's/"$//' -e "s/^'//" -e "s/'$//"
}

is_exact_placeholder() {
  local val="$1"
  shift
  if [[ -z "$val" ]]; then
    return 0
  fi
  local p
  for p in "$@"; do
    if [[ "$val" == "$p" ]]; then
      return 0
    fi
  done
  return 1
}

upsert_env() {
  local key="$1"
  local value="$2"
  local file="$3"
  local tmp
  tmp="$(mktemp "${file}.tmp.XXXXXX")"
  if [[ -f "$file" ]] && grep -qE "^[[:space:]]*${key}=" "$file"; then
    awk -v k="$key" -v v="$value" '
      $0 ~ "^[[:space:]]*" k "=" { print k "=" v; next }
      { print }
    ' "$file" > "$tmp"
  else
    if [[ -f "$file" ]]; then
      cat "$file" > "$tmp"
      # Ensure trailing newline before appending
      if [[ -s "$tmp" && "$(tail -c 1 "$tmp" | wc -l)" -eq 0 ]]; then
        printf '\n' >> "$tmp"
      fi
    fi
    printf '%s=%s\n' "$key" "$value" >> "$tmp"
  fi
  mv "$tmp" "$file"
  chmod 600 "$file"
}

mkdir -p "$(dirname "$ENV_FILE")"
if [[ ! -f "$ENV_FILE" ]]; then
  if [[ -f ".env.example" ]]; then
    cp ".env.example" "$ENV_FILE"
  else
    : > "$ENV_FILE"
  fi
  chmod 600 "$ENV_FILE"
  echo "[setup] Created $ENV_FILE from template."
else
  chmod 600 "$ENV_FILE"
  echo "[setup] Preserving existing $ENV_FILE (no-clobber mode)."
fi

PG_USER="$(get_env_val POSTGRES_USER "$ENV_FILE")"
if [[ -z "$PG_USER" ]]; then
  PG_USER="postgres"
  upsert_env POSTGRES_USER "$PG_USER" "$ENV_FILE"
fi

PG_DB="$(get_env_val POSTGRES_DB "$ENV_FILE")"
if [[ -z "$PG_DB" ]]; then
  PG_DB="wacrm"
  upsert_env POSTGRES_DB "$PG_DB" "$ENV_FILE"
fi

PG_PASS="$(get_env_val POSTGRES_PASSWORD "$ENV_FILE")"
if is_exact_placeholder "$PG_PASS" "wacrm_change_me"; then
  PG_PASS="$(gen_hex 24)"
  upsert_env POSTGRES_PASSWORD "$PG_PASS" "$ENV_FILE"
  echo "[setup] Generated POSTGRES_PASSWORD."
fi

DB_URL="$(get_env_val DATABASE_URL "$ENV_FILE")"
if is_exact_placeholder "$DB_URL" "postgres://postgres:wacrm_change_me@127.0.0.1:5432/wacrm"; then
  DB_URL="postgres://${PG_USER}:${PG_PASS}@127.0.0.1:5432/${PG_DB}"
  upsert_env DATABASE_URL "$DB_URL" "$ENV_FILE"
fi

AUTH_SECRET="$(get_env_val AUTH_SECRET "$ENV_FILE")"
if is_exact_placeholder "$AUTH_SECRET" "your-64-char-hex-auth-secret-here"; then
  AUTH_SECRET="$(gen_hex 32)"
  upsert_env AUTH_SECRET "$AUTH_SECRET" "$ENV_FILE"
  echo "[setup] Generated AUTH_SECRET (64 hex chars)."
fi

ENC_KEY="$(get_env_val ENCRYPTION_KEY "$ENV_FILE")"
if is_exact_placeholder "$ENC_KEY" "your-64-char-hex-key-here"; then
  ENC_KEY="$(gen_hex 32)"
  upsert_env ENCRYPTION_KEY "$ENC_KEY" "$ENV_FILE"
  echo "[setup] Generated ENCRYPTION_KEY (64 hex chars, AES-256-GCM)."
fi

CRON_SECRET="$(get_env_val AUTOMATION_CRON_SECRET "$ENV_FILE")"
if is_exact_placeholder "$CRON_SECRET" "your-cron-secret-here"; then
  CRON_SECRET="$(gen_hex 32)"
  upsert_env AUTOMATION_CRON_SECRET "$CRON_SECRET" "$ENV_FILE"
  echo "[setup] Generated AUTOMATION_CRON_SECRET."
fi

HOST_PORT="$(get_env_val HOST_PORT "$ENV_FILE")"
HOST_PORT="${HOST_PORT:-3000}"

# Validate critical secret formats
if ! [[ "$ENC_KEY" =~ ^[0-9a-fA-F]{64}$ ]]; then
  echo "Error: ENCRYPTION_KEY in $ENV_FILE must be exactly 64 hex characters (32 bytes)." >&2
  exit 1
fi
if [[ "${#AUTH_SECRET}" -lt 32 ]]; then
  echo "Error: AUTH_SECRET in $ENV_FILE must be at least 32 characters." >&2
  exit 1
fi
if [[ -z "$PG_PASS" ]]; then
  echo "Error: POSTGRES_PASSWORD in $ENV_FILE cannot be empty." >&2
  exit 1
fi

echo "[setup] Environment validated ($ENV_FILE, permissions 600)."

if [[ "$ENV_ONLY" -eq 1 ]]; then
  echo "[setup] --env-only requested; skipping Docker Compose startup."
  exit 0
fi

if ! command -v docker >/dev/null 2>&1; then
  echo "Error: docker is not installed or not in PATH." >&2
  exit 1
fi
if ! docker compose version >/dev/null 2>&1; then
  echo "Error: Docker Compose v2 plugin ('docker compose') is required." >&2
  exit 1
fi

COMPOSE_CMD=(docker compose "${COMPOSE_FILES[@]}" --env-file "$ENV_FILE")
if [[ -n "$PROJECT_NAME" ]]; then
  COMPOSE_CMD+=(-p "$PROJECT_NAME")
fi

UP_ARGS=(up -d)
if [[ "$NO_BUILD" -eq 0 ]]; then
  UP_ARGS+=(--build)
fi

echo "[setup] Starting WACRM stack via Docker Compose..."
WACRM_ENV_FILE="$ENV_FILE" "${COMPOSE_CMD[@]}" "${UP_ARGS[@]}"

echo "[setup] Waiting for http://127.0.0.1:${HOST_PORT}/api/health ..."
for _ in $(seq 1 60); do
  if command -v curl >/dev/null 2>&1; then
    if curl -fsS "http://127.0.0.1:${HOST_PORT}/api/health" >/dev/null 2>&1; then
      echo "[setup] WACRM is healthy at http://127.0.0.1:${HOST_PORT}"
      exit 0
    fi
  else
    if "${COMPOSE_CMD[@]}" exec -T app bun -e "fetch('http://127.0.0.1:3000/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))" >/dev/null 2>&1; then
      echo "[setup] WACRM is healthy at http://127.0.0.1:${HOST_PORT}"
      exit 0
    fi
  fi
  sleep 2
done

echo "Error: WACRM did not report healthy within 120 seconds. Check logs with:" >&2
echo "  ${COMPOSE_CMD[*]} logs --tail=100 app postgres" >&2
exit 1
