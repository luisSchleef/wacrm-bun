import { SQL } from 'bun';

export interface MigrationEntry {
  version: string;
  sql: string;
}

export async function applyMigrations(
  databaseUrl: string,
  migrations: readonly MigrationEntry[]
): Promise<{ applied: number; total: number }> {
  const ordered = [...migrations].sort((a, b) =>
    a.version.localeCompare(b.version)
  );
  const sql = new SQL(databaseUrl);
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
    const appliedSet = new Set(appliedRows.map((row) => row.version));

    let count = 0;
    for (const migration of ordered) {
      if (appliedSet.has(migration.version)) continue;
      process.stdout.write(`Applying ${migration.version}... `);
      await sql.begin(async (tx) => {
        await tx.unsafe(migration.sql);
        await tx.unsafe(
          'INSERT INTO wacrm_internal.schema_migrations (version) VALUES ($1) ON CONFLICT DO NOTHING',
          [migration.version]
        );
      });
      console.log('ok');
      count += 1;
    }

    console.log(
      count === 0
        ? `Database is up to date (${ordered.length} migrations applied).`
        : `Applied ${count} migration(s) (${ordered.length} total).`
    );
    return { applied: count, total: ordered.length };
  } finally {
    await sql.close();
  }
}
