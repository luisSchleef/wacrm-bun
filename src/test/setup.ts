import { plugin } from 'bun';
import { beforeEach, vi } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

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

// Resolve `next-intl` and `use-intl` to their `"development"` export targets
// under `bun test` so direct invocations (`bun test`, `bun --no-env-file test`)
// run the same ICU parser validation as Vitest/Next dev without requiring
// `--conditions=development` on the command line or touching production builds.
type ExportTarget =
  string | { development?: ExportTarget; default?: ExportTarget };

function resolveDevelopmentExport(
  pkgName: string,
  subpath: string
): string | null {
  const pkgDir = join(process.cwd(), 'node_modules', pkgName);
  const pkg = JSON.parse(
    readFileSync(join(pkgDir, 'package.json'), 'utf8')
  ) as {
    exports?: Record<string, ExportTarget>;
  };
  let target: ExportTarget | undefined = pkg.exports?.[subpath];
  while (target && typeof target === 'object') {
    target = target.development ?? target.default;
  }
  return typeof target === 'string' ? join(pkgDir, target) : null;
}

plugin({
  name: 'intl-development-exports',
  setup(build) {
    build.onResolve({ filter: /^(next-intl|use-intl)(\/.*)?$/ }, (args) => {
      const match = /^(next-intl|use-intl)(\/.*)?$/.exec(args.path);
      if (!match) return undefined;
      const pkgName = match[1];
      const subpath = match[2] ? `.${match[2]}` : '.';
      const resolved = resolveDevelopmentExport(pkgName, subpath);
      return resolved ? { path: resolved } : undefined;
    });
  },
});

// Match Vitest's `clearMocks: true` across all test files.
beforeEach(() => {
  vi.clearAllMocks();
});
