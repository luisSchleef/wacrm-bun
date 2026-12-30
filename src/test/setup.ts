import { beforeEach, vi } from 'bun:test';

// Guarantee unit tests never connect to a real database or read real local
// secrets, even if invoked directly with `bun test` (without `--no-env-file`).
delete process.env.DATABASE_URL;
delete process.env.SUPABASE_URL;
delete process.env.SUPABASE_SERVICE_ROLE_KEY;
delete process.env.NEXT_PUBLIC_SUPABASE_URL;
delete process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

// Dummy secrets — encryption.ts / webhook-signature.ts read these at module
// load. Tests never hit a real Meta or Postgres service, so keep them
// lexically identical to the CI build env so behaviour matches.
process.env.ENCRYPTION_KEY =
  '0000000000000000000000000000000000000000000000000000000000000000';
process.env.META_APP_SECRET = 'test-meta-app-secret';

// Match Vitest's `clearMocks: true` across all test files.
beforeEach(() => {
  vi.clearAllMocks();
});
