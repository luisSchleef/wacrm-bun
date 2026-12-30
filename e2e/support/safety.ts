import { resolve, sep } from 'node:path';
import { tmpdir } from 'node:os';

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);
const DISPOSABLE_DB_PREFIX = 'wacrm_e2e_';

export interface E2ESafetyTarget {
  databaseUrl: string;
  storageDir: string;
  workspaceDir: string;
  distDir: string;
  appPort: number;
  esPort: number;
  fakeServerPort: number;
  metaApiBaseUrl: string;
  authEmailWebhookUrl: string;
}

/**
 * Fail-closed guardrails ensuring E2E runs never target live databases,
 * production `.next`, repository config/files, repository `data/`,
 * external services, or port 3000.
 *
 * Pure validation only — must be called before creating any temp directory,
 * container, or network connection.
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
  assertSafeTempDir('STORAGE_DIR', target.storageDir, cwd);
  assertSafeTempDir('E2E workspace', target.workspaceDir, cwd);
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

export function assertSafeTempDir(
  label: string,
  dirPath: string,
  cwd: string = process.cwd()
): void {
  const resolvedPath = resolve(dirPath);
  const resolvedTmp = resolve(tmpdir());
  const resolvedCwd = resolve(cwd);

  const inTmp =
    resolvedPath.startsWith(`${resolvedTmp}${sep}`) &&
    resolvedPath.includes('wacrm-e2e-');
  if (!inTmp) {
    throw new Error(
      `Refusing E2E run: ${label} "${resolvedPath}" must live under system temp with prefix "wacrm-e2e-"`
    );
  }

  if (
    resolvedPath === resolvedCwd ||
    resolvedPath.startsWith(`${resolvedCwd}${sep}`)
  ) {
    throw new Error(
      `Refusing E2E run: ${label} "${resolvedPath}" overlaps repository workspace`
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
