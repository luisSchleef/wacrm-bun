# syntax=docker/dockerfile:1

# ---------------------------------------------------------------
# Stage 1 — install dependencies (cached until package.json / bun.lock change)
# ---------------------------------------------------------------
FROM oven/bun:1.5.0-alpine AS deps
WORKDIR /app
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile

# ---------------------------------------------------------------
# Stage 2 — build client SPA and native Bun server bundle
#
# NEXT_PUBLIC_* values can be provided at build time or overridden at
# runtime. Server-only secrets (DATABASE_URL, AUTH_SECRET, ENCRYPTION_KEY,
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
    NEXT_PUBLIC_APP_LOCALE=$NEXT_PUBLIC_APP_LOCALE

RUN bun --no-env-file run build \
    && bun --no-env-file build src/server/index.ts --target=bun --outdir dist/server \
    && bun --no-env-file build scripts/db-migrate.mts --target=bun --outdir dist/server

# ---------------------------------------------------------------
# Stage 3 — minimal runtime (native Bun.serve + static SPA assets)
# ---------------------------------------------------------------
FROM oven/bun:1.5.0-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production \
    PORT=3000 \
    WACRM_HOST=0.0.0.0 \
    STORAGE_DIR=/app/data/storage

RUN addgroup -S wacrm && adduser -S wacrm -G wacrm \
    && mkdir -p /app/data/storage \
    && chown -R wacrm:wacrm /app/data

COPY --from=builder --chown=wacrm:wacrm /app/dist/server/index.js ./server.js
COPY --from=builder --chown=wacrm:wacrm /app/dist/server/db-migrate.js ./db-migrate.js
COPY --from=builder --chown=wacrm:wacrm /app/dist/client ./dist/client
COPY --from=builder --chown=wacrm:wacrm /app/public ./public
COPY --from=builder --chown=wacrm:wacrm /app/db/migrations ./db/migrations

USER wacrm
EXPOSE 3000
CMD ["sh", "-c", "bun db-migrate.js && exec bun server.js"]
