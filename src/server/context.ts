import { AsyncLocalStorage } from 'node:async_hooks';

export interface CookieSerializeOptions {
  httpOnly?: boolean;
  sameSite?: 'lax' | 'strict' | 'none';
  path?: string;
  secure?: boolean;
  expires?: Date;
  maxAge?: number;
}

export type AfterCallback = () => Promise<unknown> | unknown;

export interface RequestContext {
  request: Request;
  cookies: Map<string, string>;
  setCookies: string[];
  afterTasks: AfterCallback[];
}

const requestStorage = new AsyncLocalStorage<RequestContext>();

let afterHookForTests: ((cb: AfterCallback) => void) | null = null;

/**
 * Test-only hook to intercept `scheduleAfter()` calls when a route handler
 * is invoked directly in a unit test outside `runWithRequestContext()`.
 */
export function setAfterHookForTests(
  hook: ((cb: AfterCallback) => void) | null
): void {
  afterHookForTests = hook;
}

/**
 * Parse a `Cookie` request header into a Map<name, value>.
 */
export function parseCookieHeader(
  header: string | null | undefined
): Map<string, string> {
  const map = new Map<string, string>();
  if (!header) return map;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const name = part.slice(0, idx).trim();
    if (!name) continue;
    let value = part.slice(idx + 1).trim();
    if (value.startsWith('"') && value.endsWith('"') && value.length >= 2) {
      value = value.slice(1, -1);
    }
    try {
      map.set(name, decodeURIComponent(value));
    } catch {
      map.set(name, value);
    }
  }
  return map;
}

/**
 * Serialize a cookie into an RFC 6265 `Set-Cookie` header value.
 */
export function serializeCookie(
  name: string,
  value: string,
  options: CookieSerializeOptions = {}
): string {
  const parts = [`${name}=${encodeURIComponent(value)}`];
  if (options.maxAge !== undefined) {
    parts.push(`Max-Age=${Math.floor(options.maxAge)}`);
  }
  if (options.expires) {
    parts.push(`Expires=${options.expires.toUTCString()}`);
  }
  parts.push(`Path=${options.path ?? '/'}`);
  if (options.httpOnly) {
    parts.push('HttpOnly');
  }
  if (options.secure) {
    parts.push('Secure');
  }
  if (options.sameSite) {
    const capitalized =
      options.sameSite.charAt(0).toUpperCase() + options.sameSite.slice(1);
    parts.push(`SameSite=${capitalized}`);
  }
  return parts.join('; ');
}

/**
 * Execute `fn` inside a request-scoped AsyncLocalStorage context so
 * cookie reads/writes and post-response `scheduleAfter()` tasks work
 * transparently across any depth of async calls.
 */
export async function runWithRequestContext<T>(
  request: Request,
  fn: () => Promise<T>
): Promise<{
  result: T;
  setCookies: string[];
  afterTasks: AfterCallback[];
}> {
  const ctx: RequestContext = {
    request,
    cookies: parseCookieHeader(request.headers.get('cookie')),
    setCookies: [],
    afterTasks: [],
  };
  const result = await requestStorage.run(ctx, fn);
  return {
    result,
    setCookies: ctx.setCookies,
    afterTasks: ctx.afterTasks,
  };
}

export function getRequestContext(): RequestContext | undefined {
  return requestStorage.getStore();
}

/**
 * Read a cookie from the current request context, or from an explicit
 * `Request` when called directly in unit tests without a context.
 */
export function getRequestCookie(
  name: string,
  request?: Request
): string | undefined {
  const ctx = requestStorage.getStore();
  if (ctx) {
    return ctx.cookies.get(name);
  }
  if (request) {
    return parseCookieHeader(request.headers.get('cookie')).get(name);
  }
  return undefined;
}

/**
 * Queue a `Set-Cookie` header on the current request context. Also updates
 * the in-memory cookie map so subsequent reads in the same request see the
 * new value.
 */
export function setResponseCookie(
  name: string,
  value: string,
  options: CookieSerializeOptions = {}
): void {
  const ctx = requestStorage.getStore();
  if (!ctx) return;
  if (options.maxAge === 0) {
    ctx.cookies.delete(name);
  } else {
    ctx.cookies.set(name, value);
  }
  ctx.setCookies.push(serializeCookie(name, value, options));
}

/**
 * Return a `Response` with the given `Set-Cookie` header values appended.
 * Handles immutable responses (such as `Response.redirect`) cleanly.
 */
export function withSetCookies(
  response: Response,
  setCookies: readonly string[]
): Response {
  if (setCookies.length === 0) return response;
  const headers = new Headers(response.headers);
  for (const cookie of setCookies) {
    headers.append('Set-Cookie', cookie);
  }
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

/**
 * Schedule work to run after the HTTP response is returned (replaces
 * Next.js `after()`). Inside a request context, tasks are drained by the
 * server immediately after returning the Response. In unit tests without
 * a request context, tasks are forwarded to `afterHookForTests` if set,
 * or scheduled on a microtask.
 */
export function scheduleAfter(cb: AfterCallback): void {
  const ctx = requestStorage.getStore();
  if (ctx) {
    ctx.afterTasks.push(cb);
    return;
  }
  if (afterHookForTests) {
    afterHookForTests(cb);
    return;
  }
  queueMicrotask(() => {
    Promise.resolve()
      .then(() => cb())
      .catch((err) => {
        console.error('[scheduleAfter] background task failed:', err);
      });
  });
}

/**
 * Run all queued `after()` tasks sequentially/safely without throwing
 * unhandled rejections.
 */
export function flushAfterTasks(tasks: readonly AfterCallback[]): void {
  if (tasks.length === 0) return;
  queueMicrotask(() => {
    for (const task of tasks) {
      Promise.resolve()
        .then(() => task())
        .catch((err) => {
          console.error('[after] background task failed:', err);
        });
    }
  });
}
