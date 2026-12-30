import { describe, expect, it } from 'bun:test';
import {
  assertValidColumn,
  assertValidTable,
  RPC_ALLOWLIST,
  visibleColumnsFor,
} from './schema-meta';
import { executeQuerySpec, executeRpcSpec } from './query-builder';

describe('query builder allow-list and browser isolation', () => {
  it('blocks auth, storage, and arbitrary SQL table names', () => {
    expect(() => assertValidTable('auth.users', true)).toThrow();
    expect(() => assertValidTable('auth.sessions', false)).toThrow();
    expect(() =>
      assertValidTable('contacts; DROP TABLE contacts--', true)
    ).toThrow();
    expect(() => assertValidTable('pending_message_statuses', true)).toThrow();
  });

  it('blocks secret columns from browser queries while allowing safe columns', () => {
    expect(() =>
      assertValidColumn('whatsapp_config', 'access_token', true)
    ).toThrow();
    expect(() =>
      assertValidColumn('whatsapp_config', 'verify_token', true)
    ).toThrow();
    expect(() => assertValidColumn('ai_configs', 'api_key', true)).toThrow();
    expect(() =>
      assertValidColumn('ai_configs', 'embeddings_api_key', true)
    ).toThrow();
    expect(() =>
      assertValidColumn('webhook_endpoints', 'secret', true)
    ).toThrow();
    expect(() => assertValidColumn('api_keys', 'key_hash', true)).toThrow();
    expect(() =>
      assertValidColumn('account_invitations', 'token_hash', true)
    ).toThrow();

    expect(visibleColumnsFor('whatsapp_config', true)).not.toContain(
      'access_token'
    );
    expect(visibleColumnsFor('whatsapp_config', true)).toContain(
      'phone_number_id'
    );
    expect(assertValidColumn('whatsapp_config', 'access_token', false)).toBe(
      'text'
    );
  });

  it('rejects browser access to server-only RPCs and unknown RPCs before touching DB', async () => {
    const res1 = await executeRpcSpec(
      { role: 'authenticated', userId: '11111111-2222-3333-4444-555555555555' },
      { fn: 'claimable_automation_executions', args: {} },
      true
    );
    expect(res1.error?.message).toMatch(/not accessible from browser/i);

    const res2 = await executeRpcSpec(
      { role: 'authenticated', userId: '11111111-2222-3333-4444-555555555555' },
      { fn: 'pg_terminate_backend', args: {} },
      true
    );
    expect(res2.error?.message).toMatch(/not allowed/i);

    expect(RPC_ALLOWLIST.dashboard_overview.browserAllowed).toBe(true);
    expect(RPC_ALLOWLIST.filter_contacts_by_tags.browserAllowed).toBe(true);
    expect(RPC_ALLOWLIST.touch_presence.browserAllowed).toBe(true);
  });

  it('rejects arbitrary table injection in executeQuerySpec before opening a connection', async () => {
    const res = await executeQuerySpec(
      { role: 'authenticated', userId: '11111111-2222-3333-4444-555555555555' },
      {
        table: 'contacts WHERE 1=1; --',
        action: 'select',
        filters: [],
        orders: [],
      },
      true
    );
    expect(res.error?.message).toMatch(/Unknown table/i);
  });
});
