import { describe, expect, it } from 'bun:test';
import { Glob } from 'bun';
import {
  DYNAMIC_ROUTES,
  STATIC_ROUTES,
  dispatchApiRequest,
  matchApiRoute,
} from './api-router';

describe('server/api-router — route parity and dispatch', () => {
  it('registers every single route.ts file under src/app/api and src/app/auth', () => {
    const registered = new Set<string>([
      ...STATIC_ROUTES.keys(),
      ...DYNAMIC_ROUTES.map((r) => r.pattern),
    ]);

    const glob = new Glob('src/app/{api,auth}/**/route.ts');
    const onDisk: string[] = [];
    for (const file of glob.scanSync('.')) {
      const routePath =
        '/' + file.replace(/^src\/app\//, '').replace(/\/route\.ts$/, '');
      onDisk.push(routePath);
    }

    expect(onDisk.length).toBe(72);
    const missing = onDisk.filter((p) => !registered.has(p));
    const extra = [...registered].filter((p) => !onDisk.includes(p));
    expect(missing).toEqual([]);
    expect(extra).toEqual([]);
  });

  it('prefers static siblings over dynamic routes', () => {
    expect(matchApiRoute('/api/media/signed')?.params).toEqual({});
    expect(matchApiRoute('/api/flows/cron')?.params).toEqual({});
    expect(matchApiRoute('/api/flows/templates')?.params).toEqual({});
    expect(matchApiRoute('/api/automations/cron')?.params).toEqual({});
    expect(matchApiRoute('/api/automations/engine')?.params).toEqual({});
    expect(matchApiRoute('/api/ai/knowledge/reindex')?.params).toEqual({});
    expect(matchApiRoute('/api/whatsapp/templates/submit')?.params).toEqual({});
    expect(matchApiRoute('/api/whatsapp/templates/sync')?.params).toEqual({});
  });

  it('extracts dynamic params and catch-all media paths accurately', () => {
    expect(
      matchApiRoute('/api/v1/conversations/conv-42/messages')?.params
    ).toEqual({ id: 'conv-42' });
    expect(matchApiRoute('/api/account/members/u-9')?.params).toEqual({
      userId: 'u-9',
    });
    expect(
      matchApiRoute('/api/media/chat-media/account-1/sub/file%20name.png')
        ?.params
    ).toEqual({
      bucket: 'chat-media',
      path: ['account-1', 'sub', 'file name.png'],
    });
  });

  it('returns 405 Method Not Allowed with Allow header for unsupported methods', async () => {
    const res = await dispatchApiRequest(
      new Request('http://127.0.0.1/api/health', { method: 'DELETE' })
    );
    expect(res).not.toBeNull();
    expect(res!.status).toBe(405);
    expect(res!.headers.get('allow')).toContain('GET');
  });

  it('returns 404 JSON for unknown /api/* paths and null for non-API paths', async () => {
    const apiRes = await dispatchApiRequest(
      new Request('http://127.0.0.1/api/does-not-exist')
    );
    expect(apiRes).not.toBeNull();
    expect(apiRes!.status).toBe(404);

    const uiRes = await dispatchApiRequest(
      new Request('http://127.0.0.1/dashboard')
    );
    expect(uiRes).toBeNull();
  });
});
