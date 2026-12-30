<p align="center">
  <img src="./docs/assets/social-banner.svg" alt="WACRM Bun — CRM de WhatsApp autoalojado en Bun 1.5 y PostgreSQL 17" width="920" />
</p>

<p align="center">
  <a href="./README.md">English</a> · <strong>Español</strong>
</p>

<p align="center">
  <a href="./LICENSE"><img src="https://img.shields.io/badge/Licencia-MIT-10b981.svg" alt="Licencia: MIT" /></a>
  <img src="https://img.shields.io/badge/Bun-1.5%2B-f9f1e1?logo=bun&logoColor=000" alt="Bun 1.5+" />
  <img src="https://img.shields.io/badge/React-19-61dafb?logo=react&logoColor=000" alt="React 19" />
  <img src="https://img.shields.io/badge/PostgreSQL-17%20%2B%20pgvector-336791?logo=postgresql&logoColor=white" alt="PostgreSQL 17 + pgvector" />
  <img src="https://img.shields.io/badge/Supabase-No%20requerido-10b981" alt="Sin Supabase" />
</p>

# WACRM Bun

**CRM autoalojado de código abierto (licencia MIT) para WhatsApp Business API, impulsado por Bun 1.5 nativo (`Bun.serve` + `Bun.SQL`), React 19 y PostgreSQL 17 (`pgvector`) independiente.**

WACRM Bun es la edición independiente con Bun + PostgreSQL 17 de [ArnasDon/wacrm](https://github.com/ArnasDon/wacrm). Elimina por completo la dependencia de Supabase (sin GoTrue, PostgREST, Kong, Supabase Realtime ni Supabase Storage) y la reemplaza por `Bun.SQL` nativo, sesiones firmadas HTTP-only, tiempo real vía PostgreSQL `LISTEN/NOTIFY` + SSE, almacenamiento privado local en disco y herramientas nativas de Bun (`bun test`, `bun lint`, `bun fmt`, `bun check`).

> **Nota:** Este proyecto no está afiliado con la extensión WACRM de Chrome, la app de Shopify ni servicios SaaS alojados. Es un fork de código abierto que preserva la licencia MIT y la atribución del proyecto original.

---

## Capturas de pantalla

<p align="center">
  <img src="./docs/assets/screenshot-login.png" alt="Inicio de sesión de WACRM Bun" width="48%" />
  <img src="./docs/assets/screenshot-dashboard.png" alt="Panel principal de WACRM Bun" width="48%" />
</p>
<p align="center">
  <img src="./docs/assets/screenshot-inbox.png" alt="Bandeja compartida de WACRM Bun" width="96%" />
</p>

---

## Funcionalidades principales

- **Bandeja compartida de WhatsApp** — Múltiples agentes en la API oficial de WhatsApp Business (Meta Cloud API) con asignación, estados, notas internas, adjuntos multimedia, reacciones y actualizaciones SSE en vivo.
- **Contactos, etiquetas y campos personalizados** — Deduplicación por teléfono, campos personalizados, filtrado por etiquetas e importación CSV.
- **Pipelines de ventas (Kanban)** — Negocios vinculados a contactos y conversaciones con analíticas.
- **Difusiones (Broadcasts)** — Plantillas aprobadas por Meta, sustitución de variables, seguimiento de entrega/lectura y reanudación.
- **Automatizaciones y flujos sin código** — Constructor visual con disparadores de mensajes entrantes, palabras clave, ramas condicionales, esperas, etiquetas y webhooks salientes.
- **Asistente de respuestas con IA y base de conocimiento** — Usa tu propia clave de OpenAI, Anthropic o proveedor compatible con OpenAI (cifrada con AES-256-GCM). Soporta búsqueda híbrida de texto completo + semántica con `pgvector` y traspaso a humano.
- **Cuentas de equipo y control de acceso (RBAC)** — Roles propietario, administrador, agente y lector, enlaces de invitación, Row-Level Security (RLS) en PostgreSQL y transferencia de propiedad.
- **API REST pública (`/api/v1`) y servidor MCP** — Claves API revocables con permisos granulares ([`docs/public-api.md`](./docs/public-api.md)) y servidor Model Context Protocol incluido ([`docs/mcp.md`](./docs/mcp.md), [`mcp-server/`](./mcp-server)).
- **Interfaz multilingüe** — Español (`es`), inglés (`en`), portugués de Brasil (`pt`) y coreano (`ko`).

---

## Comparativa

| Capacidad             | WACRM Bun (Este repo)                            | WACRM original (`f39a639`)         | CRMs SaaS alojados |
| --------------------- | ------------------------------------------------ | ---------------------------------- | ------------------ |
| Licencia              | MIT (autoalojado)                                | MIT (autoalojado)                  | Propietaria        |
| Runtime               | Bun 1.5 (`Bun.SQL`)                              | Node.js 22                         | Nube del proveedor |
| Base de datos e infra | 1 contenedor (`pgvector/pgvector:pg17`)          | Supabase Cloud o 10+ contenedores  | Gestionada         |
| Tiempo real           | PostgreSQL `LISTEN/NOTIFY` → SSE nativo          | Supabase Realtime                  | Gestionado         |
| Almacenamiento        | Disco local privado + URLs firmadas HMAC         | Supabase Storage                   | Gestionado         |
| Autenticación         | PostgreSQL nativo + Argon2id + cookies HTTP-only | Supabase GoTrue                    | Gestionada         |
| Herramientas dev      | `bun test` / `lint` / `fmt` / `check` nativos    | Vitest / ESLint / Prettier / `tsc` | N/A                |
| Costo por usuario     | Ninguno                                          | Ninguno                            | Por asiento / plan |

---

## Benchmarks controlados

### Fase 8: `Bun.serve` nativo y ejecutable único frente a Next.js 16 (`f7e19f8`)

Medido en el mismo entorno (Bun `1.5.0`, contenedor desechable tmpfs `pgvector/pgvector:pg17`) con 0% de errores en todos los objetivos. Metodología completa, limitaciones y datos crudos en [`benchmarks/PHASE8.md`](./benchmarks/PHASE8.md), [`benchmarks/phase8-results.json`](./benchmarks/phase8-results.json) y `bun --no-env-file benchmarks/phase8-bench.mts`.

| Métrica                                       |           Next.js 16 (`f7e19f8`) |                     `Bun.serve` nativo |      Binario compilado (`build/wacrm`) |
| --------------------------------------------- | -------------------------------: | -------------------------------------: | -------------------------------------: |
| Tiempo de build                               |           32,311 ms _(incl. TS)_ | 524 ms _(+502 ms `bun check --force`)_ | 550 ms _(+502 ms `bun check --force`)_ |
| Arranque hasta `/api/health` 200              |                         471.0 ms |                           **119.8 ms** |                           **198.9 ms** |
| RAM en reposo (RSS)                           |                         89.8 MiB |                           **53.4 MiB** |                           **47.7 MiB** |
| `POST /api/db/query` (RLS, c=50)              |   799 rps · p50 62.3ms · 217 MiB |    **3,174 rps** · p50 15.5ms · 90 MiB |    **3,180 rps** · p50 15.5ms · 88 MiB |
| `GET /api/auth/session` (c=50)                | 1,310 rps · p50 37.1ms · 225 MiB |    **10,006 rps** · p50 4.7ms · 85 MiB |    **10,514 rps** · p50 4.5ms · 85 MiB |
| `GET /api/health` _(sonda cacheada 5s, c=50)_ |           1,570 rps · p50 31.2ms |             **36,257 rps** · p50 1.2ms |             **37,548 rps** · p50 1.2ms |
| `GET /login` _(SSR vs SPA shell, c=10)_       |             591 rps · p50 16.3ms |             **28,699 rps** · p50 0.3ms |             **31,040 rps** · p50 0.3ms |

> **Limitaciones:** `GET /api/health` cachea la sonda de base de datos durante 5 segundos; `GET /login` compara HTML SSR de Next.js contra un shell SPA renderizado en cliente; `next build` incluye verificación de tipos mientras `bun run build` solo empaqueta recursos (el `bun check --force` en frío se reporta aparte); todos los objetivos comparten CPU local con PG17 desechable.

### Benchmarks históricos (era Next.js 16: `f39a639` / `c342fcf` / `68614e0`)

Los gráficos siguientes conservan la comparativa histórica de la etapa Next.js 16 entre Node + mock de Supabase (`f39a639`), Bun + mock de Supabase (`c342fcf`) y Bun + PostgreSQL 17 real (`68614e0`). Consulta [`benchmarks/METHODOLOGY.md`](./benchmarks/METHODOLOGY.md) y [`benchmarks/results.json`](./benchmarks/results.json).

### Herramientas de desarrollo

<p align="center">
  <img src="./docs/benchmarks/tooling-times.svg" alt="Benchmark de herramientas de desarrollo" width="820" />
</p>

### Arranque, memoria RAM (RSS) y tamaño de imagen Docker

<p align="center">
  <img src="./docs/benchmarks/runtime-memory-startup.svg" alt="Benchmark de arranque, memoria y tamaño Docker" width="820" />
</p>

### Rendimiento HTTP y escalado SSE en tiempo real

<p align="center">
  <img src="./docs/benchmarks/http-throughput-login.svg" alt="Throughput HTTP en GET /login" width="820" />
</p>

<p align="center">
  <img src="./docs/benchmarks/realtime-sse-scaling.svg" alt="Latencia SSE en tiempo real con Bun y PostgreSQL 17" width="820" />
</p>

Para reproducir los benchmarks localmente:

```bash
bun benchmarks/run-benchmarks.mts
bun benchmarks/generate-charts.mts
```

---

## Inicio rápido

### Opción A: Solo Docker (recomendado — no requiere Bun ni Node)

```bash
git clone https://github.com/luisSchleef/wacrm-bun.git
cd wacrm-bun
./scripts/setup-docker.sh
```

`./scripts/setup-docker.sh` crea `.env.local` con permisos `chmod 600`, genera secretos criptográficos seguros (`POSTGRES_PASSWORD`, `AUTH_SECRET`, `ENCRYPTION_KEY`, `AUTOMATION_CRON_SECRET`) sin sobrescribir valores existentes, levanta PostgreSQL 17 + WACRM, ejecuta las migraciones SQL automáticamente y espera a que `GET /api/health` responda `200 OK`.

Abre <http://127.0.0.1:3000>.

Para usar imágenes preconstruidas multiarquitectura de GHCR sin compilar localmente:

```bash
./scripts/setup-docker.sh --ghcr
```

Consulta [`docs/docker.md`](./docs/docker.md) para cabeceras de proxy inverso, puertos, copias de seguridad y cron.

### Opción B: Desarrollo local con Bun

Requiere **Bun 1.5+** y **PostgreSQL 17 con `pgvector`**.

```bash
git clone https://github.com/luisSchleef/wacrm-bun.git
cd wacrm-bun
bun install --frozen-lockfile
bun run setup
bun run dev
```

`bun run setup` genera secretos faltantes en `.env.local` (idempotente, `chmod 600`) y aplica `db/migrations/*.sql` si PostgreSQL está disponible.

### Opción C: Ejecutable nativo único (sin Bun ni Node en tiempo de ejecución)

Descarga los binarios precompilados `wacrm-linux-x64` o `wacrm-linux-arm64` y `SHA256SUMS` desde [GitHub Releases](https://github.com/luisSchleef/wacrm-bun/releases), o compílalo localmente con los recursos SPA y las 75 migraciones SQL incrustadas (sin extracción temporal a disco):

```bash
bun run build:binary
bun run test:binary

# Ejecutar migraciones e iniciar el servidor contra una base PostgreSQL 17 (pgvector) externa
DATABASE_URL="postgres://..." ./build/wacrm migrate
DATABASE_URL="postgres://..." AUTH_SECRET="..." ENCRYPTION_KEY="..." STORAGE_DIR="./data/storage" PORT=3000 ./build/wacrm serve
```

---

## Arquitectura

```text
Navegador / Agentes
   │  HTTPS + Cookie de sesión HTTP-only + SSE (/api/realtime)
   ▼
Servidor nativo Bun 1.5 (Bun.serve + React 19 SPA)
   ├── Proxy y cabeceras de seguridad (cookies firmadas, CSP, HSTS, Cache-Control)
   ├── Autenticación y sesiones (Argon2id + sesiones en PostgreSQL)
   ├── Capa de datos (Bun.SQL + RLS en PostgreSQL + RPCs SQL)
   ├── Hub Realtime (PostgreSQL LISTEN/NOTIFY → SSE)
   ├── Almacenamiento privado (volumen en disco + URLs firmadas HMAC)
   ├── API REST pública (/api/v1) y servidor MCP (mcp-server/)
   └── Integraciones
         ├── Meta WhatsApp Cloud API (webhooks verificados con HMAC-SHA256)
         └── Proveedores de IA opcionales (OpenAI / Anthropic / compatibles)
   │
   ▼
PostgreSQL 17 + pgvector (75 migraciones SQL en db/migrations/)
```

---

## Configuración de Meta WhatsApp Business API

1. Crea una app en [developers.facebook.com](https://developers.facebook.com/) y habilita el producto **WhatsApp**.
2. Copia el **App Secret** (Configuración de la app → Básica) en `META_APP_SECRET` dentro de `.env.local` y reinicia la app.
3. En WACRM **Configuración → WhatsApp**, ingresa tu **Phone Number ID**, **WABA ID**, **Access Token permanente** y un **Verify Token**.
4. Configura el Webhook en Meta apuntando a `https://<tu-dominio>/api/whatsapp/webhook` con el mismo Verify Token y suscríbete al campo `messages`.

Guías adicionales:

- [`docs/multi-waba.md`](./docs/multi-waba.md) — Múltiples cuentas WABA / apps de Meta
- [`docs/whatsapp-connection-troubleshooting.md`](./docs/whatsapp-connection-troubleshooting.md) — Resolución de errores de Meta API
- [`docs/encryption-key-rotation.md`](./docs/encryption-key-rotation.md) — Rotación segura de `ENCRYPTION_KEY`
- [`docs/auth-emails.md`](./docs/auth-emails.md) — Webhooks de correos de confirmación y restablecimiento

---

## Migración desde WACRM en Supabase

Si ya ejecutas la versión original en Supabase, usa el script de importación incluido para migrar usuarios, tablas de dominio y archivos privados a PostgreSQL 17:

```bash
bun run db:import-supabase
```

Guía completa, verificación y rollback en [`docs/migration-from-supabase.md`](./docs/migration-from-supabase.md).

---

## Desarrollo y pruebas

| Comando                           | Descripción                                                                                |
| --------------------------------- | ------------------------------------------------------------------------------------------ |
| `bun run dev`                     | Servidor de desarrollo nativo `Bun.serve` con recompilación automática                     |
| `bun run build`                   | Compilación de producción React 19 SPA + Tailwind v4 CSS (`dist/client/`)                  |
| `bun run build:binary`            | Compila ejecutable nativo único (`build/wacrm`) con assets y migraciones incrustadas       |
| `bun run test:binary`             | Verifica el binario compilado (`migrate` x2, `serve` con `PATH=/nonexistent`, sin extraer) |
| `bun run test`                    | Pruebas unitarias e integración con `bun test` nativo                                      |
| `bun run test:e2e`                | Suite E2E aislada con Playwright Chromium ([`docs/e2e-testing.md`](./docs/e2e-testing.md)) |
| `bun run lint`                    | Linter nativo `bun lint` (cero advertencias)                                               |
| `bun run typecheck`               | Verificación de tipos nativa con `bun check`                                               |
| `bun run format` / `format:check` | Formateo nativo con `bun fmt`                                                              |
| `bun run db:migrate`              | Aplica migraciones SQL de forma idempotente                                                |

Servidor MCP (`mcp-server/`):

```bash
cd mcp-server && bun install --frozen-lockfile && bun run typecheck && bun run build
```

---

## Hoja de ruta (Roadmap)

- Publicación automatizada de imágenes multiarquitectura (`linux/amd64`, `linux/arm64`) en GHCR por etiqueta de versión.
- Adaptador opcional de almacenamiento S3-compatible junto al almacenamiento local en disco.
- Endpoint opcional de métricas Prometheus/OpenTelemetry para despliegues de mayor escala.
- Script auxiliar de respaldo automatizado de PostgreSQL para despliegues con Docker Compose.

---

## Créditos y licencia

- **Proyecto original:** Basado en [wacrm](https://github.com/ArnasDon/wacrm) de **Arnas Donauskas**, preservando el historial original y el copyright.
- **Licencia:** [MIT License](./LICENSE).
