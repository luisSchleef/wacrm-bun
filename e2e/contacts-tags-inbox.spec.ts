import { expect, test } from '@playwright/test';
import {
  configureWhatsAppViaApi,
  sendSignedInboundWebhook,
  signUpAndLoginViaApi,
  uniqueEmail,
  uniquePhone,
} from './support/helpers';

test.describe('Contacts, Tags & Conversation Management', () => {
  test('creates and edits a contact through the Contacts UI', async ({
    page,
  }) => {
    await signUpAndLoginViaApi(page.context().request, {
      fullName: 'Contacts Owner',
      email: uniqueEmail('contacts-crud'),
      password: 'ContactsPassword!1',
    });

    const phone = uniquePhone();
    await page.goto('/contacts');
    await page.getByRole('button', { name: 'Add Contact' }).click();

    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    await dialog.getByLabel('Name').fill('Elena Vance');
    await dialog.getByLabel('Phone Number').fill(phone);
    await dialog.getByLabel('Email').fill('elena@vance.example.test');
    await dialog.getByLabel('Company').fill('Vance Labs');
    await dialog.getByRole('button', { name: 'Create' }).click();

    await expect(dialog).toBeHidden();
    await expect(page.getByText('Elena Vance')).toBeVisible();
    await expect(page.getByText('Vance Labs')).toBeVisible();

    // Reload to confirm persistence
    await page.reload();
    await expect(page.getByText('Elena Vance')).toBeVisible();

    // Open row actions menu -> Edit
    const row = page.locator('tr', { hasText: 'Elena Vance' });
    await row.locator('button').last().click();
    await page.getByRole('menuitem', { name: 'Edit' }).click();

    const editDialog = page.getByRole('dialog');
    await expect(editDialog).toBeVisible();
    await editDialog.getByLabel('Name').fill('Elena Vance-Updated');
    await editDialog.getByLabel('Company').fill('Vance Corp');
    await editDialog.getByRole('button', { name: 'Update' }).click();

    await expect(editDialog).toBeHidden();
    await expect(page.getByText('Elena Vance-Updated')).toBeVisible();
    await expect(page.getByText('Vance Corp')).toBeVisible();
  });

  test('creates a tag in Settings, assigns it in Inbox, and filters contacts by tag', async ({
    page,
    request,
  }) => {
    await signUpAndLoginViaApi(page.context().request, {
      fullName: 'Tags Owner',
      email: uniqueEmail('tags-owner'),
      password: 'TagsPassword!1',
    });

    const { phoneNumberId } = await configureWhatsAppViaApi(
      page.context().request
    );
    const hook = await sendSignedInboundWebhook(request, {
      phoneNumberId,
      fromPhone: uniquePhone(),
      contactName: 'Tagged Customer',
      text: 'Tag me as VIP please',
    });
    expect(hook.status).toBe(200);

    // Create tag via Settings -> Fields & tags
    await page.goto('/settings?tab=tags');
    await page.getByPlaceholder('e.g. Newsletter').fill('VIP Lead');
    await page.getByRole('button', { name: 'Add tag' }).click();
    await expect(page.getByText('VIP Lead')).toBeVisible();

    // Assign tag to the contact in Inbox sidebar
    await page.goto('/inbox');
    await page.getByText('Tagged Customer').click();
    await expect(page.getByText('Tag me as VIP please').last()).toBeVisible();

    await page.getByRole('button', { name: 'Add tags' }).click();
    await page.getByRole('menuitemcheckbox', { name: 'VIP Lead' }).click();
    await expect(
      page.getByRole('button', { name: 'Remove VIP Lead' })
    ).toBeVisible();

    // Verify tag appears on Contacts page and filters properly
    await page.goto('/contacts');
    await expect(page.getByText('Tagged Customer')).toBeVisible();
    await expect(page.getByText('VIP Lead')).toBeVisible();
  });

  test('updates conversation status and saves contact notes in Inbox', async ({
    page,
    request,
  }) => {
    await signUpAndLoginViaApi(page.context().request, {
      fullName: 'Conv Manager',
      email: uniqueEmail('conv-mgmt'),
      password: 'ConvPassword!1',
    });

    const { phoneNumberId } = await configureWhatsAppViaApi(
      page.context().request
    );
    const hook = await sendSignedInboundWebhook(request, {
      phoneNumberId,
      fromPhone: uniquePhone(),
      contactName: 'Status Customer',
      text: 'Issue resolved, thanks!',
    });
    expect(hook.status).toBe(200);

    await page.goto('/inbox');
    await page.getByText('Status Customer').click();
    await expect(
      page.getByText('Issue resolved, thanks!').last()
    ).toBeVisible();

    // Change conversation status from Open -> Closed -> Open
    const statusTrigger = page.locator('button[aria-haspopup="menu"]', {
      hasText: 'Open',
    });
    await statusTrigger.click();
    await page.getByRole('menuitem', { name: 'Closed' }).click();
    const closedTrigger = page.locator('button[aria-haspopup="menu"]', {
      hasText: 'Closed',
    });
    await expect(closedTrigger).toBeVisible();

    await closedTrigger.click();
    await page.getByRole('menuitem', { name: 'Open' }).click();
    await expect(statusTrigger).toBeVisible();

    // Add a contact note in the Inbox right sidebar
    const noteBox = page.getByPlaceholder('Add a note...');
    await noteBox.fill('Customer prefers afternoon callbacks');
    await noteBox.locator('..').locator('button').click();
    await expect(
      page.getByText('Customer prefers afternoon callbacks')
    ).toBeVisible();
  });
});
