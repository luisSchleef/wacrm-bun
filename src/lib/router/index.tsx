'use client';

import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from 'react';

export interface RouteMatch {
  pattern: string;
  params: Record<string, string>;
}

/**
 * All client-side application route patterns (static routes listed before
 * dynamic siblings so `/broadcasts/new` and `/automations/new` win over `:id`).
 */
export const APP_ROUTE_PATTERNS = [
  '/',
  '/login',
  '/signup',
  '/forgot-password',
  '/reset-password',
  '/join/:token',
  '/dashboard',
  '/inbox',
  '/contacts',
  '/pipelines',
  '/broadcasts',
  '/broadcasts/new',
  '/broadcasts/:id',
  '/automations',
  '/automations/new',
  '/automations/:id/edit',
  '/automations/:id/logs',
  '/flows',
  '/flows/:id',
  '/flows/:id/runs',
  '/agents',
  '/notifications',
  '/settings',
] as const;

interface CompiledPattern {
  pattern: string;
  regex: RegExp;
  paramNames: string[];
}

const COMPILED_PATTERNS: CompiledPattern[] = APP_ROUTE_PATTERNS.map(
  (pattern) => {
    const paramNames: string[] = [];
    const regexStr = pattern
      .split('/')
      .map((seg) => {
        if (seg.startsWith(':')) {
          paramNames.push(seg.slice(1));
          return '([^/]+)';
        }
        return seg.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      })
      .join('/');
    return {
      pattern,
      regex: new RegExp(`^${regexStr}/?$`),
      paramNames,
    };
  }
);

export function matchAppRoute(rawPathname: string): RouteMatch | null {
  const pathname =
    rawPathname.length > 1 && rawPathname.endsWith('/')
      ? rawPathname.slice(0, -1)
      : rawPathname || '/';

  for (const entry of COMPILED_PATTERNS) {
    const m = entry.regex.exec(pathname);
    if (!m) continue;
    const params: Record<string, string> = {};
    for (let i = 0; i < entry.paramNames.length; i++) {
      try {
        params[entry.paramNames[i]] = decodeURIComponent(m[i + 1]);
      } catch {
        params[entry.paramNames[i]] = m[i + 1];
      }
    }
    return { pattern: entry.pattern, params };
  }
  return null;
}

export interface RouterContextValue {
  pathname: string;
  search: string;
  params: Record<string, string>;
  refreshKey: number;
  push: (href: string, options?: { scroll?: boolean }) => void;
  replace: (href: string, options?: { scroll?: boolean }) => void;
  back: () => void;
  refresh: () => void;
}

const RouterContext = createContext<RouterContextValue | null>(null);

function readWindowLocation(): { pathname: string; search: string } {
  if (typeof window === 'undefined') {
    return { pathname: '/', search: '' };
  }
  return {
    pathname: window.location.pathname || '/',
    search: window.location.search || '',
  };
}

export function RouterProvider({
  children,
  initialPathname,
  initialSearch,
}: {
  children: React.ReactNode;
  initialPathname?: string;
  initialSearch?: string;
}) {
  const [loc, setLoc] = useState<{ pathname: string; search: string }>(() =>
    initialPathname !== undefined
      ? { pathname: initialPathname, search: initialSearch ?? '' }
      : readWindowLocation()
  );
  const [refreshKey, setRefreshKey] = useState(0);

  useEffect(() => {
    const onPopState = () => {
      setLoc(readWindowLocation());
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  const navigate = useCallback(
    (
      href: string,
      mode: 'push' | 'replace',
      options?: { scroll?: boolean }
    ) => {
      if (typeof window === 'undefined') return;
      const target = new URL(href, window.location.origin);
      // External origins or server-handled auth callbacks do a full navigation.
      if (
        target.origin !== window.location.origin ||
        target.pathname === '/auth/callback'
      ) {
        if (mode === 'replace') {
          window.location.replace(target.href);
        } else {
          window.location.assign(target.href);
        }
        return;
      }

      const nextUrl = `${target.pathname}${target.search}${target.hash}`;
      const prevPathname = window.location.pathname;
      if (mode === 'replace') {
        window.history.replaceState(null, '', nextUrl);
      } else {
        window.history.pushState(null, '', nextUrl);
      }
      setLoc({ pathname: target.pathname || '/', search: target.search || '' });
      if (options?.scroll !== false && target.pathname !== prevPathname) {
        window.scrollTo(0, 0);
      }
    },
    []
  );

  const push = useCallback(
    (href: string, options?: { scroll?: boolean }) =>
      navigate(href, 'push', options),
    [navigate]
  );

  const replace = useCallback(
    (href: string, options?: { scroll?: boolean }) =>
      navigate(href, 'replace', options),
    [navigate]
  );

  const back = useCallback(() => {
    if (typeof window !== 'undefined') {
      window.history.back();
    }
  }, []);

  const refresh = useCallback(() => {
    setRefreshKey((k) => k + 1);
  }, []);

  const params = useMemo(
    () => matchAppRoute(loc.pathname)?.params ?? {},
    [loc.pathname]
  );

  const value = useMemo<RouterContextValue>(
    () => ({
      pathname: loc.pathname,
      search: loc.search,
      params,
      refreshKey,
      push,
      replace,
      back,
      refresh,
    }),
    [loc.pathname, loc.search, params, refreshKey, push, replace, back, refresh]
  );

  return (
    <RouterContext.Provider value={value}>{children}</RouterContext.Provider>
  );
}

const FALLBACK_ROUTER: RouterContextValue = {
  pathname: '/',
  search: '',
  params: {},
  refreshKey: 0,
  push: () => {},
  replace: () => {},
  back: () => {},
  refresh: () => {},
};

export function useRouter() {
  const ctx = useContext(RouterContext) ?? FALLBACK_ROUTER;
  return useMemo(
    () => ({
      push: ctx.push,
      replace: ctx.replace,
      back: ctx.back,
      refresh: ctx.refresh,
    }),
    [ctx.push, ctx.replace, ctx.back, ctx.refresh]
  );
}

export function usePathname(): string {
  const ctx = useContext(RouterContext) ?? FALLBACK_ROUTER;
  return ctx.pathname;
}

export function useSearchParams(): URLSearchParams {
  const ctx = useContext(RouterContext) ?? FALLBACK_ROUTER;
  return useMemo(() => new URLSearchParams(ctx.search), [ctx.search]);
}

export function useParams<
  T extends Record<string, string | string[]> = Record<string, string>,
>(): T {
  const ctx = useContext(RouterContext) ?? FALLBACK_ROUTER;
  return ctx.params as T;
}

export interface LinkProps extends Omit<
  React.AnchorHTMLAttributes<HTMLAnchorElement>,
  'href'
> {
  href: string;
  replace?: boolean;
  scroll?: boolean;
  prefetch?: boolean;
}

export const Link = React.forwardRef<HTMLAnchorElement, LinkProps>(
  function Link(
    { href, replace = false, scroll, prefetch, onClick, target, ...rest },
    ref
  ) {
    void prefetch;
    const ctx = useContext(RouterContext);

    const handleClick = (e: React.MouseEvent<HTMLAnchorElement>) => {
      onClick?.(e);
      if (
        e.defaultPrevented ||
        e.button !== 0 ||
        e.metaKey ||
        e.ctrlKey ||
        e.shiftKey ||
        e.altKey ||
        (target && target !== '_self') ||
        !ctx
      ) {
        return;
      }
      if (/^(mailto:|tel:|https?:\/\/)/i.test(href)) {
        return;
      }
      e.preventDefault();
      if (replace) {
        ctx.replace(href, { scroll });
      } else {
        ctx.push(href, { scroll });
      }
    };

    return (
      <a
        ref={ref}
        href={href}
        target={target}
        onClick={handleClick}
        {...rest}
      />
    );
  }
);

export default Link;
