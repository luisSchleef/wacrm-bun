import { expect, test } from '@playwright/test';
import {
  configureWhatsAppViaApi,
  getE2EEnv,
  sendSignedInboundWebhook,
  signUpAndLoginViaApi,
  TINY_PNG_BYTES,
  uniqueEmail,
  uniquePhone,
} from './support/helpers';

test.describe('Private File Upload, Download & Access Control', () => {
  test('uploads and downloads private chat media with security headers', async ({
    browser,
  }) => {
    const { baseUrl } = getE2EEnv();
    const ctx = await browser.newContext({ baseURL: baseUrl });

    try {
      const { accountId } = await signUpAndLoginViaApi(ctx.request, {
        fullName: 'Media Owner',
        email: uniqueEmail('media-owner'),
        password: 'MediaPassword!1',
      });

      const objectPath = `account-${accountId}/e2e-sample.png`;
      const uploadRes = await ctx.request.post(
        `${baseUrl}/api/storage/upload`,
        {
          multipart: {
            bucket: 'chat-media',
            path: objectPath,
            upsert: 'true',
            file: {
              name: 'e2e-sample.png',
              mimeType: 'image/png',
              buffer: TINY_PNG_BYTES,
            },
          },
        }
      );
      expect(uploadRes.status(), await uploadRes.text()).toBe(201);

      const downloadRes = await ctx.request.get(
        `${baseUrl}/api/media/chat-media/${objectPath}`
      );
      expect(downloadRes.status()).toBe(200);
      expect(downloadRes.headers()['content-type']).toContain('image/png');
      expect(downloadRes.headers()['x-content-type-options']).toBe('nosniff');
      expect(downloadRes.headers()['cache-control']).toBe('no-store');

      const downloadedBytes = await downloadRes.body();
      expect(Buffer.compare(downloadedBytes, TINY_PNG_BYTES)).toBe(0);
    } finally {
      await ctx.close();
    }
  });

  test('blocks unauthenticated, cross-account, viewer-upload, and tampered signed media requests', async ({
    browser,
    request,
  }) => {
    const { baseUrl } = getE2EEnv();
    const ownerCtx = await browser.newContext({ baseURL: baseUrl });
    const otherCtx = await browser.newContext({ baseURL: baseUrl });
    const viewerCtx = await browser.newContext({ baseURL: baseUrl });

    try {
      const { accountId } = await signUpAndLoginViaApi(ownerCtx.request, {
        fullName: 'Private Vault Owner',
        email: uniqueEmail('vault-owner'),
        password: 'VaultPassword!1',
      });
      await signUpAndLoginViaApi(otherCtx.request, {
        fullName: 'Foreign Account User',
        email: uniqueEmail('vault-foreign'),
        password: 'VaultPassword!2',
      });

      // Invite a viewer into Owner's account
      const inviteRes = await ownerCtx.request.post(
        `${baseUrl}/api/account/invitations`,
        { data: { role: 'viewer' } }
      );
      expect(inviteRes.status()).toBe(201);
      const { token } = (await inviteRes.json()) as { token: string };

      await signUpAndLoginViaApi(viewerCtx.request, {
        fullName: 'Vault Viewer',
        email: uniqueEmail('vault-viewer'),
        password: 'VaultPassword!3',
      });
      const redeemRes = await viewerCtx.request.post(
        `${baseUrl}/api/invitations/${encodeURIComponent(token)}/redeem`
      );
      expect(redeemRes.status()).toBe(200);

      const objectPath = `account-${accountId}/confidential.png`;
      const uploadRes = await ownerCtx.request.post(
        `${baseUrl}/api/storage/upload`,
        {
          multipart: {
            bucket: 'chat-media',
            path: objectPath,
            upsert: 'true',
            file: {
              name: 'confidential.png',
              mimeType: 'image/png',
              buffer: TINY_PNG_BYTES,
            },
          },
        }
      );
      expect(uploadRes.status()).toBe(201);

      // 1. Unauthenticated request -> 401
      const unauthRes = await request.get(
        `${baseUrl}/api/media/chat-media/${objectPath}`
      );
      expect(unauthRes.status()).toBe(401);

      // 2. Foreign account request -> 404 (hides existence)
      const foreignRes = await otherCtx.request.get(
        `${baseUrl}/api/media/chat-media/${objectPath}`
      );
      expect(foreignRes.status()).toBe(404);

      // 3. Same-account viewer CAN read private media (200)
      const viewerReadRes = await viewerCtx.request.get(
        `${baseUrl}/api/media/chat-media/${objectPath}`
      );
      expect(viewerReadRes.status()).toBe(200);

      // 4. Viewer CANNOT upload to chat-media (403)
      const viewerUploadRes = await viewerCtx.request.post(
        `${baseUrl}/api/storage/upload`,
        {
          multipart: {
            bucket: 'chat-media',
            path: `account-${accountId}/viewer-blocked.png`,
            upsert: 'true',
            file: {
              name: 'viewer-blocked.png',
              mimeType: 'image/png',
              buffer: TINY_PNG_BYTES,
            },
          },
        }
      );
      expect(viewerUploadRes.status()).toBe(403);

      // 5. Tampered signed URL -> 403
      const tamperedSigned = await request.get(
        `${baseUrl}/api/media/signed?bucket=chat-media&path=${encodeURIComponent(objectPath)}&exp=${Math.floor(Date.now() / 1000) + 300}&sig=tampered`
      );
      expect(tamperedSigned.status()).toBe(403);
    } finally {
      await ownerCtx.close();
      await otherCtx.close();
      await viewerCtx.close();
    }
  });

  test('uploads and sends an image attachment from the Inbox UI', async ({
    page,
    request,
  }) => {
    await signUpAndLoginViaApi(page.context().request, {
      fullName: 'Inbox Media Agent',
      email: uniqueEmail('inbox-media'),
      password: 'MediaPassword!1',
    });
    const { phoneNumberId } = await configureWhatsAppViaApi(
      page.context().request
    );
    const hook = await sendSignedInboundWebhook(request, {
      phoneNumberId,
      fromPhone: uniquePhone(),
      contactName: 'Media Thread Customer',
      text: 'Please send me the receipt image',
    });
    expect(hook.status).toBe(200);

    await page.goto('/inbox');
    await page.getByText('Media Thread Customer').click();
    await expect(
      page.getByText('Please send me the receipt image').last()
    ).toBeVisible();

    // Attach a PNG via the hidden image file input
    const fileInput = page.locator('input[type="file"][accept*="image"]');
    await fileInput.setInputFiles({
      name: 'receipt.png',
      mimeType: 'image/png',
      buffer: TINY_PNG_BYTES,
    });

    const captionInput = page.getByPlaceholder('Add a caption…');
    await expect(captionInput).toBeVisible();
    await captionInput.fill('Here is your receipt');
    await captionInput.press('Enter');

    await expect(page.getByText('Here is your receipt').last()).toBeVisible();
    await expect(
      page.locator('img[src*="/api/media/chat-media/"]')
    ).toBeVisible();
  });
});
