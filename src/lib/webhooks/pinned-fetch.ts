import dns from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import { isIP, type LookupFunction } from 'node:net';
import type { Readable, Transform } from 'node:stream';
import zlib from 'node:zlib';
import {
  isPrivateOrReservedIp,
  normalizedHostSet,
  type DeliverableUrlOptions,
} from './ssrf';

export const BLOCKED_DESTINATION_CODE = 'ERR_BLOCKED_DESTINATION';

export class BlockedDestinationError extends Error {
  readonly code = BLOCKED_DESTINATION_CODE;

  constructor(host: string) {
    super(`Refusing to connect to non-public destination ${host}`);
    this.name = 'BlockedDestinationError';
  }
}

export class ResponseTooLargeError extends Error {
  constructor(readonly maxBytes: number) {
    super(`Response is larger than ${maxBytes} bytes`);
    this.name = 'ResponseTooLargeError';
  }
}

export const DEFAULT_RESPONSE_MAX_BYTES = 1024 * 1024;

const NULL_BODY_STATUSES = new Set([101, 204, 205, 304]);

export function isBlockedDestinationError(err: unknown): boolean {
  let current: unknown = err;
  for (let depth = 0; current instanceof Error && depth < 5; depth++) {
    if ((current as { code?: unknown }).code === BLOCKED_DESTINATION_CODE)
      return true;
    current = current.cause;
  }
  return false;
}

export interface PinnedFetchOptions extends DeliverableUrlOptions {
  maxResponseBytes?: number;
}

export interface PinnedFetchInit {
  method?: string;
  headers?: Record<string, string>;
  body?: string;
  redirect: 'manual';
  signal?: AbortSignal;
}

function bareHost(host: string): string {
  return host
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, '')
    .replace(/\.$/, '');
}

function pinnedLookup(allowed: Set<string>): LookupFunction {
  return (hostname, options, callback) => {
    dns.lookup(hostname, { ...options, all: true }, (err, addresses) => {
      if (err) {
        callback(err, '');
        return;
      }
      const isAllowed = allowed.has(bareHost(hostname));
      if (
        !isAllowed &&
        (addresses.length === 0 ||
          addresses.some((a) => isPrivateOrReservedIp(a.address)))
      ) {
        callback(new BlockedDestinationError(hostname), '');
        return;
      }
      if (options.all) {
        callback(null, addresses);
        return;
      }
      callback(null, addresses[0].address, addresses[0].family);
    });
  };
}

function toWebHeaders(rawHeaders: string[]): Headers {
  const headers = new Headers();
  for (let i = 0; i < rawHeaders.length; i += 2) {
    const key = rawHeaders[i];
    const value = rawHeaders[i + 1];
    if (key !== undefined && value !== undefined) {
      headers.append(key, value);
    }
  }
  return headers;
}

function decodeBodyStream(
  incoming: Readable,
  contentEncoding: string | null
): Readable[] {
  const streams: Readable[] = [incoming];
  if (!contentEncoding) return streams;

  const encodings = contentEncoding
    .split(',')
    .map((part) => part.trim().toLowerCase())
    .filter((part) => part && part !== 'identity')
    .reverse();

  let current: Readable = incoming;
  for (const encoding of encodings) {
    let decoder: Transform;
    if (encoding === 'gzip' || encoding === 'x-gzip') {
      decoder = zlib.createGunzip();
    } else if (encoding === 'deflate') {
      decoder = zlib.createInflate();
    } else if (encoding === 'br') {
      decoder = zlib.createBrotliDecompress();
    } else {
      break;
    }
    current.pipe(decoder);
    streams.push(decoder);
    current = decoder;
  }

  return streams;
}

function toCappedResponse(
  incoming: http.IncomingMessage,
  method: string,
  maxBytes: number,
  signal?: AbortSignal
): Response {
  const status = incoming.statusCode ?? 500;
  const statusText = incoming.statusMessage ?? '';
  const headers = toWebHeaders(incoming.rawHeaders);

  if (method.toUpperCase() === 'HEAD' || NULL_BODY_STATUSES.has(status)) {
    incoming.resume();
    return new Response(null, { status, statusText, headers });
  }

  const pipelineStreams = decodeBodyStream(
    incoming,
    headers.get('content-encoding')
  );
  const leaf = pipelineStreams[pipelineStreams.length - 1];

  const destroyAll = () => {
    for (const stream of pipelineStreams) {
      if (!stream.destroyed) stream.destroy();
    }
  };

  let receivedBytes = 0;
  let closed = false;

  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      const cleanup = () => {
        if (signal) signal.removeEventListener('abort', onAbort);
      };
      const fail = (err: unknown) => {
        if (closed) return;
        closed = true;
        cleanup();
        destroyAll();
        controller.error(err);
      };
      const onAbort = () => {
        fail(
          signal?.reason ??
            new DOMException('The operation was aborted.', 'AbortError')
        );
      };

      if (signal) {
        if (signal.aborted) {
          onAbort();
          return;
        }
        signal.addEventListener('abort', onAbort, { once: true });
      }

      for (const stream of pipelineStreams) {
        stream.on('error', fail);
      }

      leaf.on('data', (chunk: Buffer | Uint8Array | string) => {
        if (closed) return;
        const bytes =
          typeof chunk === 'string'
            ? new TextEncoder().encode(chunk)
            : new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength);
        receivedBytes += bytes.byteLength;
        if (receivedBytes > maxBytes) {
          fail(new ResponseTooLargeError(maxBytes));
          return;
        }
        controller.enqueue(bytes);
      });

      leaf.on('end', () => {
        if (closed) return;
        closed = true;
        cleanup();
        controller.close();
      });
    },
    cancel() {
      closed = true;
      destroyAll();
    },
  });

  return new Response(body, { status, statusText, headers });
}

export async function pinnedFetch(
  url: string,
  init: PinnedFetchInit,
  options: PinnedFetchOptions = {}
): Promise<Response> {
  if (init.signal?.aborted) {
    throw (
      init.signal.reason ??
      new DOMException('The operation was aborted.', 'AbortError')
    );
  }

  const parsed = new URL(url);
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new TypeError(`Unsupported protocol: ${parsed.protocol}`);
  }

  const allowed = normalizedHostSet(options.allowPrivateHosts);
  const host = bareHost(parsed.hostname);
  if (isIP(host) && !allowed.has(host) && isPrivateOrReservedIp(host)) {
    throw new BlockedDestinationError(host);
  }

  const method = (init.method ?? 'GET').toUpperCase();
  const headers: Record<string, string> = { ...(init.headers ?? {}) };
  const hasHeader = (name: string) =>
    Object.keys(headers).some((key) => key.toLowerCase() === name);

  if (!hasHeader('accept-encoding')) {
    headers['accept-encoding'] = 'gzip, deflate, br';
  }
  if (init.body !== undefined && !hasHeader('content-length')) {
    headers['content-length'] = String(Buffer.byteLength(init.body));
  }

  const isHttps = parsed.protocol === 'https:';
  const transport = isHttps ? https : http;
  const maxBytes = options.maxResponseBytes ?? DEFAULT_RESPONSE_MAX_BYTES;

  return new Promise<Response>((resolve, reject) => {
    let settled = false;
    const doneResolve = (res: Response) => {
      if (settled) return;
      settled = true;
      resolve(res);
    };
    const doneReject = (err: unknown) => {
      if (settled) return;
      settled = true;
      reject(err);
    };

    const requestOptions: https.RequestOptions = {
      protocol: parsed.protocol,
      hostname: host,
      port: parsed.port ? Number(parsed.port) : isHttps ? 443 : 80,
      path: `${parsed.pathname}${parsed.search}`,
      method,
      headers,
      // Disable connection pooling so connect-time DNS pinning runs per request
      // and sockets are never shared across different allow-lists.
      agent: false,
      signal: init.signal,
      lookup: pinnedLookup(allowed),
      ...(isHttps && !isIP(host) ? { servername: host } : {}),
    };

    const req = transport.request(requestOptions, (incoming) => {
      doneResolve(toCappedResponse(incoming, method, maxBytes, init.signal));
    });

    req.on('error', doneReject);

    if (init.body !== undefined) {
      req.end(init.body);
    } else {
      req.end();
    }
  });
}
