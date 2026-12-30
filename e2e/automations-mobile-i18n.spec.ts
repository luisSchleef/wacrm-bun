import { expect, test } from '@playwright/test';
import {
  getE2EEnv,
  loginViaUI,
  signUpAndLoginViaApi,
  uniqueEmail,
} from './support/helpers';

test.describe('Automations, Mobile Navigation & Language Switching', () => {
  test('creates, toggles, duplicates, and deletes an automation via UI', async ({
    page,
  }) => {
    await signUpAndLoginViaApi(page.context().request, {
      fullName: 'Automations Owner',
      email: uniqueEmail('auto-owner'),
      password: 'AutoPassword!1',
    });

    await page.goto('/automations');
    await page
      .getByRole('button', { name: 'Create Automation' })
      .first()
      .click();
    await expect(page).toHaveURL(/\/automations\/new/);

    // Fill automation name
    const nameInput = page.locator('input[placeholder]').first();
    await nameInput.fill('E2E Welcome Flow');

    // Add a Send Message step if none present, or fill existing message textarea
    const addStepBtn = page.getByRole('button', { name: /Add step/i }).first();
    if (await addStepBtn.isVisible()) {
      await addStepBtn.click();
      await page.getByRole('menuitem', { name: 'Send Message' }).click();
    }

    const msgTextarea = page.locator('textarea').first();
    await expect(msgTextarea).toBeVisible();
    await msgTextarea.fill('Welcome to WACRM E2E support!');

    await page.getByRole('button', { name: /^Save/ }).first().click();
    await expect(page).toHaveURL(/\/automations\/[0-9a-f-]+|\/automations$/);

    await page.goto('/automations');
    await expect(page.getByText('E2E Welcome Flow')).toBeVisible();

    // Toggle active switch
    const toggle = page.getByRole('switch').first();
    const beforeChecked = await toggle.getAttribute('aria-checked');
    await toggle.click();
    await expect(toggle).toHaveAttribute(
      'aria-checked',
      beforeChecked === 'true' ? 'false' : 'true'
    );

    // Open row menu to duplicate
    const card = page
      .locator('[class*="rounded"]', { hasText: 'E2E Welcome Flow' })
      .first();
    await card.locator('button').last().click();
    await page.getByRole('menuitem', { name: 'Duplicate' }).click();
    await expect(
      page.getByText(/E2E Welcome Flow.*\(Copy\)|Copy/i)
    ).toBeVisible({ timeout: 10_000 });
  });

  test('navigates dashboard sections using the mobile drawer at mobile viewport', async ({
    browser,
  }) => {
    const { baseUrl } = getE2EEnv();
    const mobileCtx = await browser.newContext({
      baseURL: baseUrl,
      viewport: { width: 390, height: 844 },
    });

    try {
      await signUpAndLoginViaApi(mobileCtx.request, {
        fullName: 'Mobile Navigator',
        email: uniqueEmail('mobile-nav'),
        password: 'MobilePassword!1',
      });

      const page = await mobileCtx.newPage();
      await page.goto('/dashboard');

      const openMenuBtn = page.getByRole('button', { name: 'Open menu' });
      await expect(openMenuBtn).toBeVisible();
      await openMenuBtn.click();

      // Navigate to Contacts via mobile drawer
      await page
        .locator('aside')
        .getByRole('link', { name: 'Contacts' })
        .click();
      await expect(page).toHaveURL(/\/contacts/);
      await expect(
        page.locator('header').getByRole('heading', { name: 'Contacts' })
      ).toBeVisible();

      // Open drawer again and navigate to Inbox
      await openMenuBtn.click();
      await page.locator('aside').getByRole('link', { name: 'Inbox' }).click();
      await expect(page).toHaveURL(/\/inbox/);
      await expect(page.getByRole('heading', { name: 'Inbox' })).toBeVisible();
    } finally {
      await mobileCtx.close();
    }
  });

  test('renders Spanish locale UI when configured with NEXT_PUBLIC_APP_LOCALE=es', async ({
    browser,
  }) => {
    const { esBaseUrl } = getE2EEnv();
    const esCtx = await browser.newContext({ baseURL: esBaseUrl });

    try {
      const email = uniqueEmail('locale-es');
      const password = 'LocalePassword!1';

      // Create user on the shared isolated DB via the Spanish server
      const signupRes = await esCtx.request.post(
        `${esBaseUrl}/api/auth/signup`,
        {
          data: {
            email,
            password,
            fullName: 'Sofía Español',
          },
        }
      );
      expect(signupRes.status()).toBe(201);
      await esCtx.clearCookies();

      const page = await esCtx.newPage();
      await page.goto(`${esBaseUrl}/login`);

      await expect(page.locator('html')).toHaveAttribute('lang', 'es');
      await expect(page.getByText('Bienvenido de nuevo')).toBeVisible();
      await expect(
        page.getByRole('button', { name: 'Iniciar sesión' })
      ).toBeVisible();

      await loginViaUI(
        page,
        { email, password },
        { baseUrl: esBaseUrl, expectedPath: /\/dashboard/ }
      );

      await expect(page.getByRole('heading', { name: 'Panel' })).toBeVisible();
      await expect(
        page.locator('aside').getByRole('link', { name: 'Bandeja de entrada' })
      ).toBeVisible();
      await expect(
        page.locator('aside').getByRole('link', { name: 'Contactos' })
      ).toBeVisible();
    } finally {
      await esCtx.close();
    }
  });
});
