import { createHmac, randomBytes } from 'node:crypto';
import { expect, type APIRequestContext, type Page } from '@playwright/test';

export interface E2EEnv {
  baseUrl: string;
  esBaseUrl: string;
  fakeServerUrl: string;
  metaAppSecret: string;
}

export function getE2EEnv(): E2EEnv {
  const baseUrl = process.env.E2E_BASE_URL;
  const esBaseUrl = process.env.E2E_ES_BASE_URL;
  const fakeServerUrl = process.env.E2E_FAKE_SERVER_URL;
  const metaAppSecret = process.env.E2E_META_APP_SECRET;

  if (!baseUrl || !esBaseUrl || !fakeServerUrl || !metaAppSecret) {
    throw new Error(
      'E2E environment variables are missing. Run tests via `bun run test:e2e`.'
    );
  }
  return { baseUrl, esBaseUrl, fakeServerUrl, metaAppSecret };
}

export function uniqueId(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${randomBytes(3).toString('hex')}`;
}

export function uniqueEmail(prefix: string): string {
  return `${uniqueId(prefix)}@e2e.example.test`;
}

let phoneCounter = 1000;
export function uniquePhone(): string {
  phoneCounter += 1;
  const suffix = String(phoneCounter).padStart(4, '0');
  const rand = String(Math.floor(100 + Math.random() * 899));
  return `+1555${rand}${suffix}`;
}

let metaIdCounter = 0;
export function uniqueMetaNumericId(): string {
  metaIdCounter += 1;
  const rand = randomBytes(3).readUIntBE(0, 3) % 900000;
  return `${Date.now()}${String(100000 + rand + metaIdCounter).slice(-6)}`;
}

export async function signUpViaUI(
  page: Page,
  user: { fullName: string; email: string; password: string }
): Promise<void> {
  await page.goto('/signup');
  await page.locator('#fullName').fill(user.fullName);
  await page.locator('#email').fill(user.email);
  await page.locator('#password').fill(user.password);
  await page.locator('#confirmPassword').fill(user.password);
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page.getByText('Check your email')).toBeVisible();
}

export async function loginViaUI(
  page: Page,
  user: { email: string; password: string },
  options?: { baseUrl?: string; expectedPath?: RegExp }
): Promise<void> {
  const loginUrl = options?.baseUrl ? `${options.baseUrl}/login` : '/login';
  await page.goto(loginUrl);
  await page.locator('#email').fill(user.email);
  await page.locator('#password').fill(user.password);
  await page.locator('button[type="submit"]').click();
  await expect(page).toHaveURL(options?.expectedPath ?? /\/dashboard/);
}

export async function logoutViaUI(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Open account menu' }).click();
  await page.getByRole('menuitem', { name: 'Sign out' }).click();
  await expect(page).toHaveURL(/\/login/);
}

export async function signUpAndLoginViaApi(
  request: APIRequestContext,
  user: { fullName: string; email: string; password: string }
): Promise<{ userId: string; accountId: string }> {
  const { baseUrl } = getE2EEnv();
  const signupRes = await request.post(`${baseUrl}/api/auth/signup`, {
    data: {
      email: user.email,
      password: user.password,
      fullName: user.fullName,
    },
  });
  expect(signupRes.status()).toBe(201);
  const signupJson = (await signupRes.json()) as { user: { id: string } };

  const accountRes = await request.get(`${baseUrl}/api/account`);
  expect(accountRes.status()).toBe(200);
  const accountJson = (await accountRes.json()) as {
    account: { id: string };
  };

  return {
    userId: signupJson.user.id,
    accountId: accountJson.account.id,
  };
}

export async function configureWhatsAppViaApi(
  request: APIRequestContext,
  params?: { phoneNumberId?: string; wabaId?: string }
): Promise<{ phoneNumberId: string; wabaId: string }> {
  const { baseUrl, fakeServerUrl } = getE2EEnv();
  const phoneNumberId = params?.phoneNumberId ?? uniqueMetaNumericId();
  const wabaId = params?.wabaId ?? uniqueMetaNumericId();

  const regRes = await request.post(`${fakeServerUrl}/__e2e/register-phone`, {
    data: { wabaId, phoneNumberId },
  });
  expect(regRes.ok()).toBe(true);

  const cfgRes = await request.post(`${baseUrl}/api/whatsapp/config`, {
    data: {
      phone_number_id: phoneNumberId,
      waba_id: wabaId,
      access_token: `e2e-fake-meta-token-${phoneNumberId}`,
      verify_token: `e2e-verify-${phoneNumberId}`,
    },
  });
  expect(cfgRes.status(), await cfgRes.text()).toBe(200);

  return { phoneNumberId, wabaId };
}

export async function sendSignedInboundWebhook(
  request: APIRequestContext,
  params: {
    phoneNumberId: string;
    fromPhone: string;
    contactName: string;
    text: string;
    messageId?: string;
    signatureOverride?: string;
  }
): Promise<{ status: number; body: string }> {
  const { baseUrl, metaAppSecret } = getE2EEnv();
  const digitsPhone = params.fromPhone.replace(/^\+/, '');
  const payload = {
    object: 'whatsapp_business_account',
    entry: [
      {
        id: 'waba-e2e',
        changes: [
          {
            field: 'messages',
            value: {
              messaging_product: 'whatsapp',
              metadata: {
                display_phone_number: '+1 555-0100',
                phone_number_id: params.phoneNumberId,
              },
              contacts: [
                {
                  profile: { name: params.contactName },
                  wa_id: digitsPhone,
                },
              ],
              messages: [
                {
                  from: digitsPhone,
                  id: params.messageId ?? `wamid.in.${uniqueId('msg')}`,
                  timestamp: String(Math.floor(Date.now() / 1000)),
                  type: 'text',
                  text: { body: params.text },
                },
              ],
            },
          },
        ],
      },
    ],
  };

  const rawBody = JSON.stringify(payload);
  const sig =
    params.signatureOverride ??
    `sha256=${createHmac('sha256', metaAppSecret).update(rawBody).digest('hex')}`;

  const res = await request.post(`${baseUrl}/api/whatsapp/webhook`, {
    data: rawBody,
    headers: {
      'content-type': 'application/json',
      'x-hub-signature-256': sig,
    },
  });

  return { status: res.status(), body: await res.text() };
}

export interface RecordedMetaMessage {
  id: string;
  phoneNumberId: string;
  authorization: string | null;
  body: Record<string, unknown>;
  receivedAt: string;
}

export async function getRecordedMetaMessages(
  request: APIRequestContext
): Promise<RecordedMetaMessage[]> {
  const { fakeServerUrl } = getE2EEnv();
  const res = await request.get(`${fakeServerUrl}/__e2e/meta-messages`);
  expect(res.ok()).toBe(true);
  const json = (await res.json()) as { messages: RecordedMetaMessage[] };
  return json.messages;
}

export async function clearRecordedMetaMessages(
  request: APIRequestContext
): Promise<void> {
  const { fakeServerUrl } = getE2EEnv();
  const res = await request.delete(`${fakeServerUrl}/__e2e/meta-messages`);
  expect(res.ok()).toBe(true);
}

export interface RecordedAuthEmail {
  type: string;
  to: string;
  url: string;
  receivedAt: string;
}

export async function waitForAuthEmail(
  request: APIRequestContext,
  to: string,
  type: 'signup' | 'recovery' | 'email_change'
): Promise<RecordedAuthEmail> {
  const { fakeServerUrl } = getE2EEnv();
  let found: RecordedAuthEmail | null = null;
  await expect
    .poll(
      async () => {
        const res = await request.get(
          `${fakeServerUrl}/__e2e/auth-emails?to=${encodeURIComponent(to)}&type=${encodeURIComponent(type)}`
        );
        if (!res.ok()) return false;
        const json = (await res.json()) as { emails: RecordedAuthEmail[] };
        if (json.emails.length > 0) {
          found = json.emails[json.emails.length - 1];
          return true;
        }
        return false;
      },
      { timeout: 10_000 }
    )
    .toBe(true);
  if (!found) throw new Error(`No auth email received for ${to} (${type})`);
  return found;
}

/** 1x1 transparent PNG bytes for private media upload tests. */
export const TINY_PNG_BYTES = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
  'base64'
);
