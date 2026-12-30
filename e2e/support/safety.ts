import { resolve, sep } from 'node:path';
import { tmpdir } from 'node:os';

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);
const DISPOSABLE_DB_PREFIX = 'wacrm_e2e_';

export interface E2ESafetyTarget {
  databaseUrl: string;
  storageDir: string;
  distDir: string;
  appPort: number;
  esPort: number;
  fakeServerPort: number;
  metaApiBaseUrl: string;
  authEmailWebhookUrl: string;
}

/**
 * Fail-closed guardrails ensuring E2E runs never target live databases,
 * production `.next`, repository `data/`, external services, or port 3000.
 */
export function assertSafeE2ETarget(
  target: E2ESafetyTarget,
  cwd: string = process.cwd()
): void {
  assertSafeDatabaseUrl(target.databaseUrl);
  assertSafePort('appPort', target.appPort);
  assertSafePort('esPort', target.esPort);
  assertSafePort('fakeServerPort', target.fakeServerPort);

  const uniquePorts = new Set([
    target.appPort,
    target.esPort,
    target.fakeServerPort,
  ]);
  if (uniquePorts.size !== 3) {
    throw new Error('E2E ports must be distinct');
  }

  assertSafeDistDir(target.distDir);
  assertSafeStorageDir(target.storageDir, cwd);
  assertLoopbackUrl('META_API_BASE_URL', target.metaApiBaseUrl);
  assertLoopbackUrl('AUTH_EMAIL_WEBHOOK_URL', target.authEmailWebhookUrl);
}

export function assertSafeDatabaseUrl(rawUrl: string): void {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error('Refusing E2E run: DATABASE_URL is not a valid URL');
  }

  if (parsed.protocol !== 'postgres:' && parsed.protocol !== 'postgresql:') {
    throw new Error(
      `Refusing E2E run: unsupported DATABASE_URL protocol "${parsed.protocol}"`
    );
  }

  if (!LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase())) {
    throw new Error(
      `Refusing E2E run: DATABASE_URL host "${parsed.hostname}" is not loopback`
    );
  }

  const dbName = parsed.pathname.replace(/^\/+/, '');
  if (!dbName.startsWith(DISPOSABLE_DB_PREFIX)) {
    throw new Error(
      `Refusing E2E run: database "${dbName}" must start with "${DISPOSABLE_DB_PREFIX}"`
    );
  }
}

export function assertSafePort(label: string, port: number): void {
  if (!Number.isInteger(port) || port < 1024 || port > 65535) {
    throw new Error(`Refusing E2E run: ${label} (${port}) is out of range`);
  }
  if (port === 3000) {
    throw new Error(`Refusing E2E run: ${label} must never use port 3000`);
  }
}

export function assertSafeDistDir(distDir: string): void {
  if (
    !distDir.startsWith('.next-e2e-') ||
    distDir === '.next' ||
    distDir.includes('/') ||
    distDir.includes('\\') ||
    distDir.includes('..')
  ) {
    throw new Error(
      `Refusing E2E run: NEXT_DIST_DIR "${distDir}" must be a top-level .next-e2e-* directory`
    );
  }
}

export function assertSafeStorageDir(
  storageDir: string,
  cwd: string = process.cwd()
): void {
  const resolvedStorage = resolve(storageDir);
  const resolvedTmp = resolve(tmpdir());
  const resolvedCwd = resolve(cwd);

  const inTmp =
    resolvedStorage.startsWith(`${resolvedTmp}${sep}`) &&
    resolvedStorage.includes('wacrm-e2e-');
  if (!inTmp) {
    throw new Error(
      `Refusing E2E run: STORAGE_DIR "${resolvedStorage}" must live under system temp with prefix "wacrm-e2e-"`
    );
  }

  if (
    resolvedStorage === resolve(resolvedCwd, 'data') ||
    resolvedStorage.startsWith(`${resolve(resolvedCwd, 'data')}${sep}`)
  ) {
    throw new Error(
      `Refusing E2E run: STORAGE_DIR "${resolvedStorage}" overlaps repository data directory`
    );
  }
}

export function assertLoopbackUrl(label: string, rawUrl: string): void {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error(`Refusing E2E run: ${label} is not a valid URL`);
  }
  if (parsed.protocol !== 'http:') {
    throw new Error(`Refusing E2E run: ${label} must use local http:`);
  }
  if (!LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase())) {
    throw new Error(
      `Refusing E2E run: ${label} host "${parsed.hostname}" must be loopback`
    );
  }
  const port = Number(parsed.port);
  if (port === 3000) {
    throw new Error(`Refusing E2E run: ${label} must never target port 3000`);
  }
}
