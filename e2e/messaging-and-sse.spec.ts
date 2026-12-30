import { expect, test } from '@playwright/test';
import {
  clearRecordedMetaMessages,
  configureWhatsAppViaApi,
  getE2EEnv,
  getRecordedMetaMessages,
  sendSignedInboundWebhook,
  signUpAndLoginViaApi,
  uniqueEmail,
  uniquePhone,
} from './support/helpers';

test.describe('WhatsApp Messaging (Simulated Meta) & Live SSE', () => {
  test('receives signed inbound Meta webhook and sends outbound reply via simulated Meta', async ({
    page,
    request,
  }) => {
    await clearRecordedMetaMessages(request);

    await signUpAndLoginViaApi(page.context().request, {
      fullName: 'Meta Inbox Owner',
      email: uniqueEmail('meta-inbox'),
      password: 'MetaPassword!1',
    });

    const { phoneNumberId } = await configureWhatsAppViaApi(
      page.context().request
    );
    const customerPhone = uniquePhone();

    const inbound = await sendSignedInboundWebhook(request, {
      phoneNumberId,
      fromPhone: customerPhone,
      contactName: 'Maria Customer',
      text: 'Hi there, checking order #4242',
    });
    expect(inbound.status).toBe(200);

    await page.goto('/inbox');
    await expect(page.getByText('Maria Customer')).toBeVisible();
    await page.getByText('Maria Customer').click();
    await expect(
      page.getByText('Hi there, checking order #4242').last()
    ).toBeVisible();

    const composer = page.getByPlaceholder(
      'Type a message... (Shift+Enter for new line)'
    );
    await composer.fill('Order #4242 is confirmed and ready!');
    await composer.press('Enter');

    await expect(
      page.getByText('Order #4242 is confirmed and ready!').last()
    ).toBeVisible();

    // Verify simulated Meta Graph API received the outbound payload
    await expect
      .poll(async () => {
        const msgs = await getRecordedMetaMessages(request);
        return msgs.some(
          (m) =>
            m.phoneNumberId === phoneNumberId &&
            (m.body.text as { body?: string } | undefined)?.body ===
              'Order #4242 is confirmed and ready!'
        );
      })
      .toBe(true);

    // Reload and verify persistence
    await page.reload();
    await page.getByText('Maria Customer').first().click();
    await expect(
      page.getByText('Order #4242 is confirmed and ready!').last()
    ).toBeVisible();
  });

  test('rejects inbound Meta webhook with invalid HMAC signature', async ({
    request,
    browser,
  }) => {
    const { baseUrl } = getE2EEnv();
    const ctx = await browser.newContext({ baseURL: baseUrl });
    try {
      await signUpAndLoginViaApi(ctx.request, {
        fullName: 'Webhook Guard',
        email: uniqueEmail('webhook-guard'),
        password: 'GuardPassword!1',
      });
      const { phoneNumberId } = await configureWhatsAppViaApi(ctx.request);

      const forged = await sendSignedInboundWebhook(request, {
        phoneNumberId,
        fromPhone: uniquePhone(),
        contactName: 'Forged Sender',
        text: 'This forged webhook must be rejected',
        signatureOverride:
          'sha256=0000000000000000000000000000000000000000000000000000000000000000',
      });
      expect(forged.status).toBe(401);

      const page = await ctx.newPage();
      await page.goto('/inbox');
      await expect(page.getByText('Forged Sender')).toHaveCount(0);
    } finally {
      await ctx.close();
    }
  });

  test('streams live inbound and outbound messages over SSE across independent browser contexts', async ({
    browser,
    request,
  }) => {
    const { baseUrl } = getE2EEnv();
    const ownerCtx = await browser.newContext({ baseURL: baseUrl });
    const agentCtx = await browser.newContext({ baseURL: baseUrl });

    try {
      await signUpAndLoginViaApi(ownerCtx.request, {
        fullName: 'SSE Owner',
        email: uniqueEmail('sse-owner'),
        password: 'SsePassword!1',
      });
      const { phoneNumberId } = await configureWhatsAppViaApi(ownerCtx.request);

      // Invite second independent user (agent) into the same account
      const inviteRes = await ownerCtx.request.post(
        `${baseUrl}/api/account/invitations`,
        { data: { role: 'agent' } }
      );
      expect(inviteRes.status()).toBe(201);
      const { token } = (await inviteRes.json()) as { token: string };

      await signUpAndLoginViaApi(agentCtx.request, {
        fullName: 'SSE Teammate',
        email: uniqueEmail('sse-agent'),
        password: 'SsePassword!2',
      });
      const redeemRes = await agentCtx.request.post(
        `${baseUrl}/api/invitations/${encodeURIComponent(token)}/redeem`
      );
      expect(redeemRes.status()).toBe(200);

      const customerPhone = uniquePhone();
      const firstHook = await sendSignedInboundWebhook(request, {
        phoneNumberId,
        fromPhone: customerPhone,
        contactName: 'Realtime Customer',
        text: 'Initial thread opener',
      });
      expect(firstHook.status).toBe(200);

      const ownerPage = await ownerCtx.newPage();
      const agentPage = await agentCtx.newPage();

      // Open Inbox in both independent browser contexts and select the thread
      await Promise.all([ownerPage.goto('/inbox'), agentPage.goto('/inbox')]);
      await ownerPage.getByText('Realtime Customer').click();
      await agentPage.getByText('Realtime Customer').click();
      await expect(
        ownerPage.getByText('Initial thread opener').last()
      ).toBeVisible();
      await expect(
        agentPage.getByText('Initial thread opener').last()
      ).toBeVisible();

      // Wait briefly so both EventSource streams are subscribed
      await ownerPage.waitForTimeout(500);

      // 1. Trigger a new inbound webhook — both contexts must see it without reload
      const liveInbound = await sendSignedInboundWebhook(request, {
        phoneNumberId,
        fromPhone: customerPhone,
        contactName: 'Realtime Customer',
        text: 'Live SSE inbound ping',
      });
      expect(liveInbound.status).toBe(200);

      await expect(
        ownerPage.getByText('Live SSE inbound ping').last()
      ).toBeVisible({
        timeout: 10_000,
      });
      await expect(
        agentPage.getByText('Live SSE inbound ping').last()
      ).toBeVisible({
        timeout: 10_000,
      });

      // 2. Owner sends a reply — independent Agent context sees it live without reload
      const ownerComposer = ownerPage.getByPlaceholder(
        'Type a message... (Shift+Enter for new line)'
      );
      await ownerComposer.fill('Live SSE outbound reply from owner');
      await ownerComposer.press('Enter');

      await expect(
        agentPage.getByText('Live SSE outbound reply from owner').last()
      ).toBeVisible({ timeout: 10_000 });
    } finally {
      await ownerCtx.close();
      await agentCtx.close();
    }
  });
});
