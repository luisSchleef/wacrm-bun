# syntax=docker/dockerfile:1

# ---------------------------------------------------------------
# Stage 1 — install dependencies (cached until package.json / bun.lock change)
# ---------------------------------------------------------------
FROM oven/bun:1.5.0-alpine AS deps
WORKDIR /app
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile

# ---------------------------------------------------------------
# Stage 2 — build
#
# NEXT_PUBLIC_* values are inlined into the client bundle at build
# time. Server-only secrets (DATABASE_URL, AUTH_SECRET, ENCRYPTION_KEY,
# META_APP_SECRET, ...) are read at runtime and must NOT be baked into
# the image.
# ---------------------------------------------------------------
FROM oven/bun:1.5.0-alpine AS builder
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY . .

ARG NEXT_PUBLIC_SITE_URL
ARG NEXT_PUBLIC_APP_LOCALE=en
ENV NEXT_PUBLIC_SITE_URL=$NEXT_PUBLIC_SITE_URL \
    NEXT_PUBLIC_APP_LOCALE=$NEXT_PUBLIC_APP_LOCALE \
    NEXT_TELEMETRY_DISABLED=1

RUN bun run build

# ---------------------------------------------------------------
# Stage 3 — minimal runtime (standalone output on Bun 1.5)
# ---------------------------------------------------------------
FROM oven/bun:1.5.0-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    PORT=3000 \
    HOSTNAME=0.0.0.0 \
    STORAGE_DIR=/app/data/storage

RUN addgroup -S nextjs && adduser -S nextjs -G nextjs \
    && mkdir -p /app/data/storage \
    && chown -R nextjs:nextjs /app/data

COPY --from=builder --chown=nextjs:nextjs /app/.next/standalone ./
COPY --from=builder --chown=nextjs:nextjs /app/.next/static ./.next/static
COPY --from=builder --chown=nextjs:nextjs /app/public ./public
COPY --from=builder --chown=nextjs:nextjs /app/db/migrations ./db/migrations
COPY --from=builder --chown=nextjs:nextjs /app/scripts/db-migrate.mts ./scripts/db-migrate.mts

USER nextjs
EXPOSE 3000
CMD ["sh", "-c", "bun scripts/db-migrate.mts && exec bun server.js"]
