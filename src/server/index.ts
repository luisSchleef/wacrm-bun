import { gzipSync, serve } from 'bun';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { extname, join, normalize, resolve } from 'node:path';
import { getActiveLocale } from '@/i18n/catalogues';
import { SESSION_COOKIE_NAME } from '@/lib/auth/cookie-token';
import { matchAppRoute } from '@/lib/router';
import { dispatchApiRequest } from './api-router';
import { withSetCookies } from './context';
import { applySecurityAndCacheHeaders } from './headers';
import { BRAND_ICON_SVG, renderSpaHtml, type ClientManifest } from './html';
import { CLEAR_SESSION_COOKIE, runProxy } from './proxy';

export interface EmbeddedAsset {
  bytes: Uint8Array;
  gzipBytes?: Uint8Array;
  contentType: string;
}

export interface ServerOptions {
  port?: number;
  hostname?: string;
  rootDir?: string;
  manifest?: ClientManifest;
  embeddedAssets?: ReadonlyMap<string, EmbeddedAsset>;
  /**
   * Validate required production environment variables (DATABASE_URL,
   * AUTH_SECRET, ENCRYPTION_KEY) before binding the socket. Defaults to true.
   */
  validateEnv?: boolean;
}

const MIME_TYPES: Record<string, string> = {
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.wasm': 'application/wasm',
  '.txt': 'text/plain; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
};

const COMPRESSIBLE_RE =
  /^(application\/javascript|text\/css|image\/svg\+xml|application\/json|text\/plain)/;

const HEX_64_RE = /^[0-9a-fA-F]{64}$/;

/**
 * Validate required runtime secrets before binding a listening socket so
 * misconfigured deployments fail immediately with an actionable message.
 */
export function validateRuntimeConfig(
  env: Record<string, string | undefined> = process.env
): void {
  const missing: string[] = [];

  const dbUrl = env.DATABASE_URL?.trim();
  if (!dbUrl) {
    missing.push('DATABASE_URL');
  } else {
    try {
      const parsed = new URL(dbUrl);
      if (
        parsed.protocol !== 'postgres:' &&
        parsed.protocol !== 'postgresql:'
      ) {
        throw new Error('DATABASE_URL must use postgres:// or postgresql://');
      }
    } catch (err) {
      throw new Error(
        `Invalid DATABASE_URL: ${err instanceof Error ? err.message : String(err)}`,
        { cause: err }
      );
    }
  }

  const authSecret = env.AUTH_SECRET?.trim();
  if (!authSecret) {
    missing.push('AUTH_SECRET');
  }

  const encKey = env.ENCRYPTION_KEY?.trim();
  if (!encKey) {
    missing.push('ENCRYPTION_KEY');
  } else if (!HEX_64_RE.test(encKey)) {
    throw new Error(
      'Invalid ENCRYPTION_KEY: must be 64 hexadecimal characters (32 bytes)'
    );
  }

  if (missing.length > 0) {
    throw new Error(
      `Missing required environment variable(s): ${missing.join(', ')}. Configure them before starting wacrm.`
    );
  }
}

function responseSetsSessionCookie(response: Response): boolean {
  const prefix = `${SESSION_COOKIE_NAME}=`;
  const list =
    typeof response.headers.getSetCookie === 'function'
      ? response.headers.getSetCookie()
      : [response.headers.get('set-cookie') ?? ''];
  return list.some((header) => header.trimStart().startsWith(prefix));
}

function mimeForPath(filePath: string): string {
  return (
    MIME_TYPES[extname(filePath).toLowerCase()] ?? 'application/octet-stream'
  );
}

function loadDiskManifest(rootDir: string): ClientManifest {
  const manifestPath = join(rootDir, 'dist', 'client', 'manifest.json');
  if (!existsSync(manifestPath)) {
    throw new Error(
      `Missing client build manifest at ${manifestPath}. Run "bun run build" first.`
    );
  }
  return JSON.parse(readFileSync(manifestPath, 'utf8')) as ClientManifest;
}

function safeResolveUnder(baseDir: string, relPath: string): string | null {
  const cleaned = normalize(relPath).replace(/^(\.\.(\/|\\|$))+/, '');
  const full = resolve(baseDir, cleaned);
  if (!full.startsWith(resolve(baseDir) + '/') && full !== resolve(baseDir)) {
    return null;
  }
  return full;
}

export function createAssetResolver(options: {
  rootDir: string;
  embeddedAssets?: ReadonlyMap<string, EmbeddedAsset>;
}) {
  const { rootDir, embeddedAssets } = options;
  const distClientDir = join(rootDir, 'dist', 'client');
  const publicDir = join(rootDir, 'public');
  const diskCache = new Map<string, EmbeddedAsset>();

  const readDiskAsset = (
    pathname: string,
    fullPath: string
  ): EmbeddedAsset | null => {
    const cached = diskCache.get(pathname);
    if (cached) return cached;
    if (!existsSync(fullPath)) return null;
    try {
      if (!statSync(fullPath).isFile()) return null;
      const bytes = new Uint8Array(readFileSync(fullPath));
      const contentType = mimeForPath(fullPath);
      const gzipBytes =
        COMPRESSIBLE_RE.test(contentType) && bytes.byteLength > 1024
          ? gzipSync(bytes)
          : undefined;
      const entry: EmbeddedAsset = { bytes, gzipBytes, contentType };
      if (process.env.NODE_ENV === 'production') {
        diskCache.set(pathname, entry);
      }
      return entry;
    } catch {
      return null;
    }
  };

  return function resolveAsset(
    pathname: string,
    request: Request
  ): Response | null {
    let asset: EmbeddedAsset | null = null;
    if (embeddedAssets) {
      asset = embeddedAssets.get(pathname) ?? null;
    } else if (pathname.startsWith('/assets/')) {
      const full = safeResolveUnder(distClientDir, pathname.slice(1));
      if (full) asset = readDiskAsset(pathname, full);
    } else if (pathname.length > 1 && !pathname.startsWith('/api/')) {
      const full = safeResolveUnder(publicDir, pathname.slice(1));
      if (full) asset = readDiskAsset(pathname, full);
    }

    if (!asset) return null;

    const acceptEncoding = request.headers.get('accept-encoding') ?? '';
    const useGzip = Boolean(asset.gzipBytes && acceptEncoding.includes('gzip'));
    const body = useGzip ? asset.gzipBytes! : asset.bytes;
    const headers: Record<string, string> = {
      'Content-Type': asset.contentType,
      'Content-Length': String(body.byteLength),
      Vary: 'Accept-Encoding',
    };
    if (useGzip) {
      headers['Content-Encoding'] = 'gzip';
    }
    if (pathname.startsWith('/assets/')) {
      headers['Cache-Control'] = 'public, max-age=31536000, immutable';
    } else {
      headers['Cache-Control'] = 'public, max-age=3600';
    }
    return new Response(request.method === 'HEAD' ? null : (body as BodyInit), {
      status: 200,
      headers,
    });
  };
}

export function startServer(options: ServerOptions = {}) {
  if (!process.env.NODE_ENV) {
    Object.assign(process.env, { NODE_ENV: 'production' });
  }

  if (options.validateEnv !== false) {
    validateRuntimeConfig();
  }

  const rootDir = options.rootDir ?? process.cwd();
  const initialManifest = options.manifest ?? loadDiskManifest(rootDir);
  const getManifest = (): ClientManifest => {
    if (
      !options.manifest &&
      !options.embeddedAssets &&
      process.env.NODE_ENV === 'development'
    ) {
      try {
        return loadDiskManifest(rootDir);
      } catch {
        return initialManifest;
      }
    }
    return initialManifest;
  };

  const resolveAsset = createAssetResolver({
    rootDir,
    embeddedAssets: options.embeddedAssets,
  });

  const port =
    options.port ?? (process.env.PORT ? Number(process.env.PORT) : 3000);
  // Default to loopback 127.0.0.1 for safety (never rely on ambient HOSTNAME).
  // Containerized deployments set WACRM_HOST=0.0.0.0 explicitly.
  const hostname =
    options.hostname ?? process.env.WACRM_HOST?.trim() ?? '127.0.0.1';

  const server = serve({
    port,
    hostname,
    // Keep SSE streams (/api/realtime, 25s keepalive) alive across idle windows.
    idleTimeout: 120,
    async fetch(request, srv) {
      const url = new URL(request.url);
      const { pathname } = url;

      // 1. Proxy gate (signed cookie verification, auth/protected redirects, /api/whatsapp/* guard)
      const proxyResult = await runProxy(request);
      if (proxyResult.kind === 'respond') {
        return applySecurityAndCacheHeaders(pathname, proxyResult.response);
      }
      const clearInvalidCookie = proxyResult.clearInvalidCookie;

      const finalize = (res: Response): Response => {
        // Never clobber a fresh wacrm_session Set-Cookie emitted by login,
        // signup, callback, or sliding refresh when the request carried a
        // stale/expired cookie.
        const shouldAppendClear =
          clearInvalidCookie && !responseSetsSessionCookie(res);
        const withClear = shouldAppendClear
          ? withSetCookies(res, [CLEAR_SESSION_COOKIE])
          : res;
        return applySecurityAndCacheHeaders(pathname, withClear);
      };

      // 2. API and /auth/callback routes
      const apiResponse = await dispatchApiRequest(request);
      if (apiResponse) {
        // Disable idle timeout ONLY for live GET /api/realtime SSE streams
        // (never for HEAD, 401/403, or non-stream responses).
        if (
          request.method === 'GET' &&
          pathname === '/api/realtime' &&
          apiResponse.status === 200 &&
          (apiResponse.headers.get('content-type') ?? '').includes(
            'text/event-stream'
          )
        ) {
          srv.timeout(request, 0);
        }
        return finalize(apiResponse);
      }

      // 3. Brand icon
      if (
        (pathname === '/icon' || pathname === '/favicon.ico') &&
        (request.method === 'GET' || request.method === 'HEAD')
      ) {
        return finalize(
          new Response(request.method === 'HEAD' ? null : BRAND_ICON_SVG, {
            status: 200,
            headers: {
              'Content-Type': 'image/svg+xml',
              'Cache-Control': 'public, max-age=86400',
            },
          })
        );
      }

      // 4. Static assets (/assets/* and public/*)
      if (request.method === 'GET' || request.method === 'HEAD') {
        const assetResponse = resolveAsset(pathname, request);
        if (assetResponse) {
          return finalize(assetResponse);
        }
      }

      // 5. SPA HTML for known client routes (and 404 HTML for unknown paths)
      if (request.method === 'GET' || request.method === 'HEAD') {
        const locale = getActiveLocale();
        const isKnownRoute = matchAppRoute(pathname) !== null;
        const html = renderSpaHtml({
          manifest: getManifest(),
          locale,
          pathname,
          siteUrl: process.env.NEXT_PUBLIC_SITE_URL ?? '',
        });
        return finalize(
          new Response(request.method === 'HEAD' ? null : html, {
            status: isKnownRoute ? 200 : 404,
            headers: {
              'Content-Type': 'text/html; charset=utf-8',
              'Cache-Control': 'private, no-store',
            },
          })
        );
      }

      return finalize(new Response('Method Not Allowed', { status: 405 }));
    },
    error(err) {
      console.error('[server] unhandled request error:', err);
      return applySecurityAndCacheHeaders(
        '/api/error',
        Response.json({ error: 'Internal server error' }, { status: 500 })
      );
    },
  });

  const shutdown = () => {
    server.stop(true);
    process.exit(0);
  };
  process.once('SIGTERM', shutdown);
  process.once('SIGINT', shutdown);

  console.log(`wacrm listening on http://${server.hostname}:${server.port}`);
  return server;
}

if (import.meta.main) {
  try {
    startServer();
  } catch (err) {
    console.error(
      '[wacrm] startup failed:',
      err instanceof Error ? err.message : err
    );
    process.exit(1);
  }
}
