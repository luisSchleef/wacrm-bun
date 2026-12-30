import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

function requiredEnv(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`${name} must be set`);
  return value;
}

async function main(): Promise<number> {
  const databaseUrl = requiredEnv('DATABASE_URL');
  const migrationsDir = join(process.cwd(), 'db', 'migrations');
  const files = readdirSync(migrationsDir)
    .filter((f) => f.endsWith('.sql'))
    .sort();

  const sql = new Bun.SQL(databaseUrl);
  try {
    await sql.unsafe(`
      CREATE SCHEMA IF NOT EXISTS wacrm_internal;
      REVOKE ALL ON SCHEMA wacrm_internal FROM PUBLIC;
      CREATE TABLE IF NOT EXISTS wacrm_internal.schema_migrations (
        version TEXT PRIMARY KEY,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      REVOKE ALL ON TABLE wacrm_internal.schema_migrations FROM PUBLIC;
    `);

    const appliedRows = (await sql.unsafe(
      'SELECT version FROM wacrm_internal.schema_migrations'
    )) as Array<{ version: string }>;
    const applied = new Set(appliedRows.map((row) => row.version));

    let count = 0;
    for (const file of files) {
      if (applied.has(file)) continue;
      const content = readFileSync(join(migrationsDir, file), 'utf8');
      process.stdout.write(`Applying ${file}... `);
      await sql.begin(async (tx) => {
        await tx.unsafe(content);
        await tx.unsafe(
          'INSERT INTO wacrm_internal.schema_migrations (version) VALUES ($1) ON CONFLICT DO NOTHING',
          [file]
        );
      });
      console.log('ok');
      count += 1;
    }

    console.log(
      count === 0
        ? `Database is up to date (${files.length} migrations applied).`
        : `Applied ${count} migration(s) (${files.length} total).`
    );
    return 0;
  } finally {
    await sql.close();
  }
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
