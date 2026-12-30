#!/usr/bin/env bun
/**
 * Idempotent, no-clobber Bun setup script for WACRM.
 * - Generates missing or placeholder secrets in .env.local (chmod 600)
 * - Validates secret lengths and required settings
 * - Optionally verifies database connectivity and applies migrations
 */

import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { resolve } from 'node:path';

const args = process.argv.slice(2);
let envFile = '.env.local';
let envOnly = false;
let skipMigrate = false;

for (let i = 0; i < args.length; i++) {
  const a = args[i];
  if (a === '--env-file' && args[i + 1]) {
    envFile = args[++i];
  } else if (a === '--env-only') {
    envOnly = true;
  } else if (a === '--skip-migrate') {
    skipMigrate = true;
  } else if (a === '-h' || a === '--help') {
    console.log(
      'Usage: bun run setup [--env-file <path>] [--env-only] [--skip-migrate]'
    );
    process.exit(0);
  }
}

const envPath = resolve(process.cwd(), envFile);
const examplePath = resolve(process.cwd(), '.env.example');

function genHex(bytes: number): string {
  const buf = new Uint8Array(bytes);
  crypto.getRandomValues(buf);
  return Array.from(buf, (b) => b.toString(16).padStart(2, '0')).join('');
}

function isExactPlaceholder(
  val: string | undefined,
  placeholders: string[]
): boolean {
  if (!val) return true;
  const trimmed = val.trim();
  return trimmed.length === 0 || placeholders.includes(trimmed);
}

function parseEnv(content: string): Map<string, string> {
  const map = new Map<string, string>();
  for (const line of content.split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (!m) continue;
    let val = m[2].trim();
    if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1);
    }
    map.set(m[1], val);
  }
  return map;
}

function upsertEnvLine(content: string, key: string, value: string): string {
  const re = new RegExp(`^\\s*${key}=.*$`, 'm');
  if (re.test(content)) {
    return content.replace(re, `${key}=${value}`);
  }
  const suffix = content.length > 0 && !content.endsWith('\n') ? '\n' : '';
  return `${content}${suffix}${key}=${value}\n`;
}

if (!existsSync(envPath)) {
  if (existsSync(examplePath)) {
    copyFileSync(examplePath, envPath);
  } else {
    writeFileSync(envPath, '', 'utf8');
  }
  chmodSync(envPath, 0o600);
  console.log(`[setup] Created ${envFile} from .env.example.`);
} else {
  chmodSync(envPath, 0o600);
  console.log(`[setup] Preserving existing ${envFile} (no-clobber mode).`);
}

let content = readFileSync(envPath, 'utf8');
const env = parseEnv(content);

const pgUser = env.get('POSTGRES_USER') || 'postgres';
if (!env.get('POSTGRES_USER')) {
  content = upsertEnvLine(content, 'POSTGRES_USER', pgUser);
}

const pgDb = env.get('POSTGRES_DB') || 'wacrm';
if (!env.get('POSTGRES_DB')) {
  content = upsertEnvLine(content, 'POSTGRES_DB', pgDb);
}

let pgPass = env.get('POSTGRES_PASSWORD') ?? '';
if (isExactPlaceholder(pgPass, ['wacrm_change_me'])) {
  pgPass = genHex(24);
  content = upsertEnvLine(content, 'POSTGRES_PASSWORD', pgPass);
  console.log('[setup] Generated POSTGRES_PASSWORD.');
}

let dbUrl = env.get('DATABASE_URL') ?? '';
if (
  isExactPlaceholder(dbUrl, [
    'postgres://postgres:wacrm_change_me@127.0.0.1:5432/wacrm',
  ])
) {
  dbUrl = `postgres://${pgUser}:${pgPass}@127.0.0.1:5432/${pgDb}`;
  content = upsertEnvLine(content, 'DATABASE_URL', dbUrl);
}

let authSecret = env.get('AUTH_SECRET') ?? '';
if (isExactPlaceholder(authSecret, ['your-64-char-hex-auth-secret-here'])) {
  authSecret = genHex(32);
  content = upsertEnvLine(content, 'AUTH_SECRET', authSecret);
  console.log('[setup] Generated AUTH_SECRET (64 hex chars).');
}

let encKey = env.get('ENCRYPTION_KEY') ?? '';
if (isExactPlaceholder(encKey, ['your-64-char-hex-key-here'])) {
  encKey = genHex(32);
  content = upsertEnvLine(content, 'ENCRYPTION_KEY', encKey);
  console.log('[setup] Generated ENCRYPTION_KEY (64 hex chars, AES-256-GCM).');
}

let cronSecret = env.get('AUTOMATION_CRON_SECRET') ?? '';
if (isExactPlaceholder(cronSecret, ['your-cron-secret-here'])) {
  cronSecret = genHex(32);
  content = upsertEnvLine(content, 'AUTOMATION_CRON_SECRET', cronSecret);
  console.log('[setup] Generated AUTOMATION_CRON_SECRET.');
}

writeFileSync(envPath, content, 'utf8');
chmodSync(envPath, 0o600);

if (!/^[0-9a-fA-F]{64}$/.test(encKey)) {
  console.error(
    `Error: ENCRYPTION_KEY in ${envFile} must be exactly 64 hex characters (32 bytes).`
  );
  process.exit(1);
}
if (authSecret.length < 32) {
  console.error(
    `Error: AUTH_SECRET in ${envFile} must be at least 32 characters.`
  );
  process.exit(1);
}

console.log(`[setup] Environment validated (${envFile}, permissions 600).`);

if (envOnly) {
  process.exit(0);
}

if (!skipMigrate) {
  console.log('[setup] Checking database and applying migrations...');
  const mig = spawnSync('bun', ['scripts/db-migrate.mts'], {
    stdio: 'inherit',
    env: { ...process.env, DATABASE_URL: dbUrl },
  });
  if (mig.status !== 0) {
    console.warn(
      '[setup] Database migration did not succeed (PostgreSQL may not be running yet).'
    );
    console.warn(
      '[setup] Start PostgreSQL 17 (+ pgvector) or run ./scripts/setup-docker.sh, then run `bun run db:migrate`.'
    );
  }
}

console.log('\n[setup] Next steps:');
console.log(
  '  1. Add META_APP_SECRET to .env.local when connecting WhatsApp Business API.'
);
console.log('  2. Start development server: bun run dev');
console.log('  3. Or run with Docker:       ./scripts/setup-docker.sh');
