import { expect, test } from '@playwright/test';
import {
  configureWhatsAppViaApi,
  getE2EEnv,
  sendSignedInboundWebhook,
  signUpAndLoginViaApi,
  uniqueEmail,
  uniquePhone,
} from './support/helpers';

test.describe('Account Isolation & Member Permissions', () => {
  test('isolates contacts and conversations between independent accounts', async ({
    browser,
  }) => {
    const { baseUrl } = getE2EEnv();
    const contextA = await browser.newContext({ baseURL: baseUrl });
    const contextB = await browser.newContext({ baseURL: baseUrl });

    try {
      await signUpAndLoginViaApi(contextA.request, {
        fullName: 'Tenant Alpha',
        email: uniqueEmail('tenant-a'),
        password: 'TenantPassword!1',
      });
      await signUpAndLoginViaApi(contextB.request, {
        fullName: 'Tenant Beta',
        email: uniqueEmail('tenant-b'),
        password: 'TenantPassword!2',
      });

      const waA = await configureWhatsAppViaApi(contextA.request);
      const waB = await configureWhatsAppViaApi(contextB.request);

      const phoneA = uniquePhone();
      const phoneB = uniquePhone();

      const hookA = await sendSignedInboundWebhook(contextA.request, {
        phoneNumberId: waA.phoneNumberId,
        fromPhone: phoneA,
        contactName: 'Secret Alpha Contact',
        text: 'Alpha confidential payload',
      });
      expect(hookA.status).toBe(200);

      const hookB = await sendSignedInboundWebhook(contextB.request, {
        phoneNumberId: waB.phoneNumberId,
        fromPhone: phoneB,
        contactName: 'Secret Beta Contact',
        text: 'Beta confidential payload',
      });
      expect(hookB.status).toBe(200);

      const pageA = await contextA.newPage();
      const pageB = await contextB.newPage();

      await pageA.goto('/contacts');
      await expect(pageA.getByText('Secret Alpha Contact')).toBeVisible();
      await expect(pageA.getByText('Secret Beta Contact')).toHaveCount(0);

      await pageB.goto('/contacts');
      await expect(pageB.getByText('Secret Beta Contact')).toBeVisible();
      await expect(pageB.getByText('Secret Alpha Contact')).toHaveCount(0);

      await pageB.goto('/inbox');
      await expect(pageB.getByText('Secret Beta Contact')).toBeVisible();
      await expect(pageB.getByText('Alpha confidential payload')).toHaveCount(
        0
      );
    } finally {
      await contextA.close();
      await contextB.close();
    }
  });

  test('owner invites a viewer via /join/[token] and teammate appears in roster', async ({
    browser,
  }) => {
    const { baseUrl } = getE2EEnv();
    const ownerCtx = await browser.newContext({ baseURL: baseUrl });
    const viewerCtx = await browser.newContext({ baseURL: baseUrl });

    try {
      await signUpAndLoginViaApi(ownerCtx.request, {
        fullName: 'Owner Roster',
        email: uniqueEmail('owner-invite'),
        password: 'OwnerPassword!1',
      });

      const inviteRes = await ownerCtx.request.post(
        `${baseUrl}/api/account/invitations`,
        {
          data: { role: 'viewer', label: 'E2E Viewer Invite' },
        }
      );
      expect(inviteRes.status()).toBe(201);
      const inviteJson = (await inviteRes.json()) as {
        url: string;
        token: string;
      };
      expect(inviteJson.url).toContain('/join/');

      const viewerEmail = uniqueEmail('viewer-join');
      await signUpAndLoginViaApi(viewerCtx.request, {
        fullName: 'Vera Viewer',
        email: viewerEmail,
        password: 'ViewerPassword!1',
      });

      const viewerPage = await viewerCtx.newPage();
      await viewerPage.goto(`/join/${encodeURIComponent(inviteJson.token)}`);
      await expect(
        viewerPage.getByRole('button', { name: 'Accept invitation' })
      ).toBeVisible();
      await viewerPage
        .getByRole('button', { name: 'Accept invitation' })
        .click();

      await expect(viewerPage).toHaveURL(/\/dashboard/);

      const ownerPage = await ownerCtx.newPage();
      await ownerPage.goto('/settings?tab=members');
      await expect(ownerPage.getByText('Vera Viewer')).toBeVisible();
    } finally {
      await ownerCtx.close();
      await viewerCtx.close();
    }
  });

  test('enforces viewer read-only permissions in UI and API', async ({
    browser,
  }) => {
    const { baseUrl } = getE2EEnv();
    const ownerCtx = await browser.newContext({ baseURL: baseUrl });
    const viewerCtx = await browser.newContext({ baseURL: baseUrl });

    try {
      await signUpAndLoginViaApi(ownerCtx.request, {
        fullName: 'Owner Perm',
        email: uniqueEmail('owner-perm'),
        password: 'OwnerPassword!1',
      });
      const wa = await configureWhatsAppViaApi(ownerCtx.request);
      const webhook = await sendSignedInboundWebhook(ownerCtx.request, {
        phoneNumberId: wa.phoneNumberId,
        fromPhone: uniquePhone(),
        contactName: 'Viewer Thread Customer',
        text: 'Hello from customer to viewer test',
      });
      expect(webhook.status).toBe(200);

      const inviteRes = await ownerCtx.request.post(
        `${baseUrl}/api/account/invitations`,
        { data: { role: 'viewer' } }
      );
      expect(inviteRes.status()).toBe(201);
      const { token } = (await inviteRes.json()) as { token: string };

      await signUpAndLoginViaApi(viewerCtx.request, {
        fullName: 'Read Only Viewer',
        email: uniqueEmail('viewer-ro'),
        password: 'ViewerPassword!1',
      });
      const redeemRes = await viewerCtx.request.post(
        `${baseUrl}/api/invitations/${encodeURIComponent(token)}/redeem`
      );
      expect(redeemRes.status()).toBe(200);

      const viewerPage = await viewerCtx.newPage();
      await viewerPage.goto('/inbox');
      await viewerPage.getByText('Viewer Thread Customer').click();
      await expect(
        viewerPage.getByText('Hello from customer to viewer test').last()
      ).toBeVisible();

      const composer = viewerPage.getByPlaceholder(
        'Read-only — viewers can browse but not reply'
      );
      await expect(composer).toBeVisible();
      await expect(composer).toBeDisabled();

      // Viewer cannot invite members (403)
      const forbiddenInvite = await viewerCtx.request.post(
        `${baseUrl}/api/account/invitations`,
        { data: { role: 'agent' } }
      );
      expect(forbiddenInvite.status()).toBe(403);

      // Viewer cannot send WhatsApp messages via API (403)
      const forbiddenSend = await viewerCtx.request.post(
        `${baseUrl}/api/whatsapp/send`,
        {
          data: {
            conversation_id: '00000000-0000-0000-0000-000000000000',
            message_type: 'text',
            content_text: 'Should be blocked',
          },
        }
      );
      expect(forbiddenSend.status()).toBe(403);
    } finally {
      await ownerCtx.close();
      await viewerCtx.close();
    }
  });

  test('allows agent to reply in inbox while blocking admin-only invitation actions', async ({
    browser,
  }) => {
    const { baseUrl } = getE2EEnv();
    const ownerCtx = await browser.newContext({ baseURL: baseUrl });
    const agentCtx = await browser.newContext({ baseURL: baseUrl });

    try {
      await signUpAndLoginViaApi(ownerCtx.request, {
        fullName: 'Owner AgentTest',
        email: uniqueEmail('owner-agent'),
        password: 'OwnerPassword!1',
      });
      const wa = await configureWhatsAppViaApi(ownerCtx.request);
      const hook = await sendSignedInboundWebhook(ownerCtx.request, {
        phoneNumberId: wa.phoneNumberId,
        fromPhone: uniquePhone(),
        contactName: 'Agent Thread Customer',
        text: 'Need agent help please',
      });
      expect(hook.status).toBe(200);

      const inviteRes = await ownerCtx.request.post(
        `${baseUrl}/api/account/invitations`,
        { data: { role: 'agent' } }
      );
      expect(inviteRes.status()).toBe(201);
      const { token } = (await inviteRes.json()) as { token: string };

      await signUpAndLoginViaApi(agentCtx.request, {
        fullName: 'Alex Agent',
        email: uniqueEmail('agent-join'),
        password: 'AgentPassword!1',
      });
      const redeemRes = await agentCtx.request.post(
        `${baseUrl}/api/invitations/${encodeURIComponent(token)}/redeem`
      );
      expect(redeemRes.status()).toBe(200);

      // Agent can reply in Inbox UI
      const agentPage = await agentCtx.newPage();
      await agentPage.goto('/inbox');
      await agentPage.getByText('Agent Thread Customer').click();
      const input = agentPage.getByPlaceholder(
        'Type a message... (Shift+Enter for new line)'
      );
      await expect(input).toBeEnabled();
      await input.fill('Agent reply confirmed');
      await input.press('Enter');
      await expect(
        agentPage.getByText('Agent reply confirmed').last()
      ).toBeVisible();

      // Agent cannot create invitations (admin-only -> 403)
      const forbiddenInvite = await agentCtx.request.post(
        `${baseUrl}/api/account/invitations`,
        { data: { role: 'viewer' } }
      );
      expect(forbiddenInvite.status()).toBe(403);
    } finally {
      await ownerCtx.close();
      await agentCtx.close();
    }
  });
});
