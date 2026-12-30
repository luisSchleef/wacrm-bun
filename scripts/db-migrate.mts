import { Glob } from 'bun';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { applyMigrations, type MigrationEntry } from '../src/lib/db/migrate.ts';

function requiredEnv(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`${name} must be set`);
  return value;
}

async function main(): Promise<number> {
  const databaseUrl = requiredEnv('DATABASE_URL');
  const migrationsDir = join(process.cwd(), 'db', 'migrations');
  const files = Array.from(new Glob('*.sql').scanSync(migrationsDir)).sort();
  const migrations: MigrationEntry[] = files.map((file) => ({
    version: file,
    sql: readFileSync(join(migrationsDir, file), 'utf8'),
  }));
  await applyMigrations(databaseUrl, migrations);
  return 0;
}

main().then(
  (code) => {
    process.exitCode = code;
  },
  (err: unknown) => {
    console.error(
      'Migration failed:',
      err instanceof Error ? err.message : err
    );
    process.exitCode = 1;
  }
);
