import { expect, test } from '@playwright/test';
import {
  loginViaUI,
  logoutViaUI,
  signUpViaUI,
  uniqueEmail,
  waitForAuthEmail,
} from './support/helpers';

test.describe('Authentication & Password Recovery', () => {
  test('redirects unauthenticated visitors from protected routes to /login', async ({
    page,
  }) => {
    for (const route of ['/dashboard', '/inbox', '/contacts']) {
      await page.goto(route);
      await expect(page).toHaveURL(/\/login/);
      await expect(page.getByText('Welcome back')).toBeVisible();
    }
  });

  test('completes full signup, login, and logout lifecycle through the UI', async ({
    page,
  }) => {
    const email = uniqueEmail('auth-lifecycle');
    const password = 'E2ePassword!123';

    await signUpViaUI(page, {
      fullName: 'Alice Lifecycle',
      email,
      password,
    });

    // Clear the signup session so we explicitly exercise the /login UI form
    await page.context().clearCookies();
    await loginViaUI(page, { email, password });

    await expect(page).toHaveURL(/\/dashboard/);
    await expect(
      page.getByRole('heading', { name: 'Dashboard' })
    ).toBeVisible();

    await logoutViaUI(page);
    await page.goto('/dashboard');
    await expect(page).toHaveURL(/\/login/);

    // Sign back in with the created credentials
    await loginViaUI(page, { email, password });
    await expect(
      page.getByRole('heading', { name: 'Dashboard' })
    ).toBeVisible();
  });

  test('rejects invalid credentials on /login', async ({ page }) => {
    const email = uniqueEmail('auth-invalid');
    await signUpViaUI(page, {
      fullName: 'Bob Invalid',
      email,
      password: 'CorrectPassword!1',
    });

    // Clear session cookie so /login does not auto-redirect
    await page.context().clearCookies();

    await page.goto('/login');
    await page.locator('#email').fill(email);
    await page.locator('#password').fill('WrongPassword!999');
    await page.getByRole('button', { name: 'Sign in' }).click();

    await expect(page).toHaveURL(/\/login/);
    await expect(page.locator('.text-red-400')).toBeVisible();
  });

  test('recovers password end-to-end via forgot-password email webhook and reset form', async ({
    page,
    request,
  }) => {
    const email = uniqueEmail('auth-recovery');
    const oldPassword = 'OldPassword!123';
    const newPassword = 'NewPassword!456';

    await signUpViaUI(page, {
      fullName: 'Carol Recovery',
      email,
      password: oldPassword,
    });
    await page.context().clearCookies();

    await page.goto('/forgot-password');
    await page.locator('#email').fill(email);
    await page.getByRole('button', { name: 'Send reset link' }).click();
    await expect(page.getByText('Check your email')).toBeVisible();

    const recoveryEmail = await waitForAuthEmail(request, email, 'recovery');
    expect(recoveryEmail.url).toContain('/auth/callback');

    await page.goto(recoveryEmail.url);
    await expect(page).toHaveURL(/\/reset-password/);

    await page.locator('#password').fill(newPassword);
    await page.locator('#confirmPassword').fill(newPassword);
    await page.getByRole('button', { name: 'Update password' }).click();
    await expect(page.getByText('Password updated')).toBeVisible();

    await page.getByRole('button', { name: 'Continue to dashboard' }).click();
    await expect(page).toHaveURL(/\/dashboard/);

    await logoutViaUI(page);

    // Old password must fail
    await page.locator('#email').fill(email);
    await page.locator('#password').fill(oldPassword);
    await page.getByRole('button', { name: 'Sign in' }).click();
    await expect(page.locator('.text-red-400')).toBeVisible();

    // New password must succeed
    await loginViaUI(page, { email, password: newPassword });
    await expect(
      page.getByRole('heading', { name: 'Dashboard' })
    ).toBeVisible();
  });
});
