import * as accountApiKeysId from '@/app/api/account/api-keys/[id]/route';
import * as accountApiKeys from '@/app/api/account/api-keys/route';
import * as accountInvitationsId from '@/app/api/account/invitations/[id]/route';
import * as accountInvitations from '@/app/api/account/invitations/route';
import * as accountLeave from '@/app/api/account/leave/route';
import * as accountMembers from '@/app/api/account/members/route';
import * as accountMembersUserId from '@/app/api/account/members/[userId]/route';
import * as accountRoot from '@/app/api/account/route';
import * as accountTransferOwnership from '@/app/api/account/transfer-ownership/route';
import * as aiAutoreplyConversationId from '@/app/api/ai/autoreply/[conversationId]/route';
import * as aiConfig from '@/app/api/ai/config/route';
import * as aiDraft from '@/app/api/ai/draft/route';
import * as aiKnowledgeId from '@/app/api/ai/knowledge/[id]/route';
import * as aiKnowledgeReindex from '@/app/api/ai/knowledge/reindex/route';
import * as aiKnowledge from '@/app/api/ai/knowledge/route';
import * as aiPlayground from '@/app/api/ai/playground/route';
import * as aiTest from '@/app/api/ai/test/route';
import * as aiUsage from '@/app/api/ai/usage/route';
import * as authForgotPassword from '@/app/api/auth/forgot-password/route';
import * as authLogin from '@/app/api/auth/login/route';
import * as authLogout from '@/app/api/auth/logout/route';
import * as authSession from '@/app/api/auth/session/route';
import * as authSignup from '@/app/api/auth/signup/route';
import * as authUser from '@/app/api/auth/user/route';
import * as automationsCron from '@/app/api/automations/cron/route';
import * as automationsEngine from '@/app/api/automations/engine/route';
import * as automationsIdDuplicate from '@/app/api/automations/[id]/duplicate/route';
import * as automationsId from '@/app/api/automations/[id]/route';
import * as automationsRoot from '@/app/api/automations/route';
import * as contactsIdTags from '@/app/api/contacts/[id]/tags/route';
import * as dbQuery from '@/app/api/db/query/route';
import * as dbRpc from '@/app/api/db/rpc/route';
import * as flowsCron from '@/app/api/flows/cron/route';
import * as flowsIdActivate from '@/app/api/flows/[id]/activate/route';
import * as flowsId from '@/app/api/flows/[id]/route';
import * as flowsIdRuns from '@/app/api/flows/[id]/runs/route';
import * as flowsRoot from '@/app/api/flows/route';
import * as flowsTemplates from '@/app/api/flows/templates/route';
import * as health from '@/app/api/health/route';
import * as invitationsTokenPeek from '@/app/api/invitations/[token]/peek/route';
import * as invitationsTokenRedeem from '@/app/api/invitations/[token]/redeem/route';
import * as mediaBucketPath from '@/app/api/media/[bucket]/[...path]/route';
import * as mediaSigned from '@/app/api/media/signed/route';
import * as quickRepliesId from '@/app/api/quick-replies/[id]/route';
import * as quickRepliesRoot from '@/app/api/quick-replies/route';
import * as realtime from '@/app/api/realtime/route';
import * as storageObject from '@/app/api/storage/object/route';
import * as storageUpload from '@/app/api/storage/upload/route';
import * as v1BroadcastsId from '@/app/api/v1/broadcasts/[id]/route';
import * as v1Broadcasts from '@/app/api/v1/broadcasts/route';
import * as v1ContactsId from '@/app/api/v1/contacts/[id]/route';
import * as v1Contacts from '@/app/api/v1/contacts/route';
import * as v1ConversationsIdMessages from '@/app/api/v1/conversations/[id]/messages/route';
import * as v1ConversationsId from '@/app/api/v1/conversations/[id]/route';
import * as v1Conversations from '@/app/api/v1/conversations/route';
import * as v1Me from '@/app/api/v1/me/route';
import * as v1Messages from '@/app/api/v1/messages/route';
import * as v1WebhooksId from '@/app/api/v1/webhooks/[id]/route';
import * as v1Webhooks from '@/app/api/v1/webhooks/route';
import * as whatsappBroadcastIdResume from '@/app/api/whatsapp/broadcast/[id]/resume/route';
import * as whatsappBroadcast from '@/app/api/whatsapp/broadcast/route';
import * as whatsappConfig from '@/app/api/whatsapp/config/route';
import * as whatsappConfigVerifyRegistration from '@/app/api/whatsapp/config/verify-registration/route';
import * as whatsappHealth from '@/app/api/whatsapp/health/route';
import * as whatsappMediaId from '@/app/api/whatsapp/media/[mediaId]/route';
import * as whatsappReact from '@/app/api/whatsapp/react/route';
import * as whatsappSend from '@/app/api/whatsapp/send/route';
import * as whatsappTemplatesId from '@/app/api/whatsapp/templates/[id]/route';
import * as whatsappTemplatesSubmit from '@/app/api/whatsapp/templates/submit/route';
import * as whatsappTemplatesSync from '@/app/api/whatsapp/templates/sync/route';
import * as whatsappWebhook from '@/app/api/whatsapp/webhook/route';
import * as authCallback from '@/app/auth/callback/route';

import {
  flushAfterTasks,
  runWithRequestContext,
  withSetCookies,
} from './context';

type HttpMethod =
  'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE' | 'HEAD' | 'OPTIONS';

const HTTP_METHODS: readonly HttpMethod[] = [
  'GET',
  'POST',
  'PUT',
  'PATCH',
  'DELETE',
  'HEAD',
  'OPTIONS',
];

type RouteHandler = (
  request: Request,
  context: { params: Promise<never> }
) => Promise<Response> | Response;

export type RouteModule = Partial<Record<HttpMethod, RouteHandler>>;

/**
 * Exact static routes (checked in O(1) before dynamic patterns so static
 * segments like `/api/media/signed` or `/api/flows/cron` always take
 * precedence over dynamic siblings).
 */
export const STATIC_ROUTES: ReadonlyMap<string, RouteModule> = new Map<
  string,
  RouteModule
>([
  ['/api/account', accountRoot],
  ['/api/account/api-keys', accountApiKeys],
  ['/api/account/invitations', accountInvitations],
  ['/api/account/leave', accountLeave],
  ['/api/account/members', accountMembers],
  ['/api/account/transfer-ownership', accountTransferOwnership],
  ['/api/ai/config', aiConfig],
  ['/api/ai/draft', aiDraft],
  ['/api/ai/knowledge', aiKnowledge],
  ['/api/ai/knowledge/reindex', aiKnowledgeReindex],
  ['/api/ai/playground', aiPlayground],
  ['/api/ai/test', aiTest],
  ['/api/ai/usage', aiUsage],
  ['/api/auth/forgot-password', authForgotPassword],
  ['/api/auth/login', authLogin],
  ['/api/auth/logout', authLogout],
  ['/api/auth/session', authSession],
  ['/api/auth/signup', authSignup],
  ['/api/auth/user', authUser],
  ['/api/automations', automationsRoot],
  ['/api/automations/cron', automationsCron],
  ['/api/automations/engine', automationsEngine],
  ['/api/db/query', dbQuery],
  ['/api/db/rpc', dbRpc],
  ['/api/flows', flowsRoot],
  ['/api/flows/cron', flowsCron],
  ['/api/flows/templates', flowsTemplates],
  ['/api/health', health],
  ['/api/media/signed', mediaSigned],
  ['/api/quick-replies', quickRepliesRoot],
  ['/api/realtime', realtime],
  ['/api/storage/object', storageObject],
  ['/api/storage/upload', storageUpload],
  ['/api/v1/broadcasts', v1Broadcasts],
  ['/api/v1/contacts', v1Contacts],
  ['/api/v1/conversations', v1Conversations],
  ['/api/v1/me', v1Me],
  ['/api/v1/messages', v1Messages],
  ['/api/v1/webhooks', v1Webhooks],
  ['/api/whatsapp/broadcast', whatsappBroadcast],
  ['/api/whatsapp/config', whatsappConfig],
  [
    '/api/whatsapp/config/verify-registration',
    whatsappConfigVerifyRegistration,
  ],
  ['/api/whatsapp/health', whatsappHealth],
  ['/api/whatsapp/react', whatsappReact],
  ['/api/whatsapp/send', whatsappSend],
  ['/api/whatsapp/templates/submit', whatsappTemplatesSubmit],
  ['/api/whatsapp/templates/sync', whatsappTemplatesSync],
  ['/api/whatsapp/webhook', whatsappWebhook],
  ['/auth/callback', authCallback],
]);

export interface DynamicRouteEntry {
  pattern: string;
  regex: RegExp;
  params: Array<{ name: string; catchAll: boolean }>;
  mod: RouteModule;
}

function compileDynamicRoute(
  pattern: string,
  mod: RouteModule
): DynamicRouteEntry {
  const segments = pattern.split('/').filter(Boolean);
  const params: Array<{ name: string; catchAll: boolean }> = [];
  const regexParts = segments.map((seg) => {
    if (seg.startsWith('[...') && seg.endsWith(']')) {
      params.push({ name: seg.slice(4, -1), catchAll: true });
      return '(.+)';
    }
    if (seg.startsWith('[') && seg.endsWith(']')) {
      params.push({ name: seg.slice(1, -1), catchAll: false });
      return '([^/]+)';
    }
    return seg.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  });
  return {
    pattern,
    regex: new RegExp(`^/${regexParts.join('/')}$`),
    params,
    mod,
  };
}

export const DYNAMIC_ROUTES: readonly DynamicRouteEntry[] = [
  // Multi-segment dynamic routes first (most specific)
  compileDynamicRoute('/api/account/api-keys/[id]', accountApiKeysId),
  compileDynamicRoute('/api/account/invitations/[id]', accountInvitationsId),
  compileDynamicRoute('/api/account/members/[userId]', accountMembersUserId),
  compileDynamicRoute(
    '/api/ai/autoreply/[conversationId]',
    aiAutoreplyConversationId
  ),
  compileDynamicRoute('/api/ai/knowledge/[id]', aiKnowledgeId),
  compileDynamicRoute(
    '/api/automations/[id]/duplicate',
    automationsIdDuplicate
  ),
  compileDynamicRoute('/api/automations/[id]', automationsId),
  compileDynamicRoute('/api/contacts/[id]/tags', contactsIdTags),
  compileDynamicRoute('/api/flows/[id]/activate', flowsIdActivate),
  compileDynamicRoute('/api/flows/[id]/runs', flowsIdRuns),
  compileDynamicRoute('/api/flows/[id]', flowsId),
  compileDynamicRoute('/api/invitations/[token]/peek', invitationsTokenPeek),
  compileDynamicRoute(
    '/api/invitations/[token]/redeem',
    invitationsTokenRedeem
  ),
  compileDynamicRoute('/api/quick-replies/[id]', quickRepliesId),
  compileDynamicRoute('/api/v1/broadcasts/[id]', v1BroadcastsId),
  compileDynamicRoute('/api/v1/contacts/[id]', v1ContactsId),
  compileDynamicRoute(
    '/api/v1/conversations/[id]/messages',
    v1ConversationsIdMessages
  ),
  compileDynamicRoute('/api/v1/conversations/[id]', v1ConversationsId),
  compileDynamicRoute('/api/v1/webhooks/[id]', v1WebhooksId),
  compileDynamicRoute(
    '/api/whatsapp/broadcast/[id]/resume',
    whatsappBroadcastIdResume
  ),
  compileDynamicRoute('/api/whatsapp/media/[mediaId]', whatsappMediaId),
  compileDynamicRoute('/api/whatsapp/templates/[id]', whatsappTemplatesId),
  // Catch-all route last
  compileDynamicRoute('/api/media/[bucket]/[...path]', mediaBucketPath),
];

function decodeSegment(seg: string): string {
  try {
    return decodeURIComponent(seg);
  } catch {
    return seg;
  }
}

export interface MatchedRoute {
  mod: RouteModule;
  params: Record<string, string | string[]>;
}

/**
 * Match a normalized pathname (without trailing slash except `/`) against
 * static and dynamic API/auth routes.
 */
export function matchApiRoute(rawPathname: string): MatchedRoute | null {
  const pathname =
    rawPathname.length > 1 && rawPathname.endsWith('/')
      ? rawPathname.slice(0, -1)
      : rawPathname;

  const staticMod = STATIC_ROUTES.get(pathname);
  if (staticMod) {
    return { mod: staticMod, params: {} };
  }

  for (const entry of DYNAMIC_ROUTES) {
    const match = entry.regex.exec(pathname);
    if (!match) continue;
    const params: Record<string, string | string[]> = {};
    for (let i = 0; i < entry.params.length; i++) {
      const spec = entry.params[i];
      const raw = match[i + 1];
      if (spec.catchAll) {
        params[spec.name] = raw.split('/').map(decodeSegment);
      } else {
        params[spec.name] = decodeSegment(raw);
      }
    }
    return { mod: entry.mod, params };
  }

  return null;
}

/**
 * Dispatch an incoming HTTP request to the matching API or `/auth/callback`
 * handler, running inside a request context so cookies and `scheduleAfter()`
 * tasks propagate automatically. Returns `null` if the pathname is not an
 * API/callback route (allowing the caller to serve SPA/static assets).
 */
export async function dispatchApiRequest(
  request: Request
): Promise<Response | null> {
  const { pathname } = new URL(request.url);
  const matched = matchApiRoute(pathname);

  if (!matched) {
    if (pathname.startsWith('/api/')) {
      return Response.json({ error: 'Not found' }, { status: 404 });
    }
    return null;
  }

  const method = request.method.toUpperCase() as HttpMethod;
  let handler = matched.mod[method];
  let isHeadFallback = false;

  if (!handler && method === 'HEAD' && matched.mod.GET) {
    handler = matched.mod.GET;
    isHeadFallback = true;
  }

  if (!handler) {
    const allowed = HTTP_METHODS.filter(
      (m) => typeof matched.mod[m] === 'function'
    );
    if (allowed.includes('GET') && !allowed.includes('HEAD')) {
      allowed.push('HEAD');
    }
    return new Response(JSON.stringify({ error: 'Method not allowed' }), {
      status: 405,
      headers: {
        'Content-Type': 'application/json',
        Allow: allowed.join(', '),
      },
    });
  }

  const { result, setCookies, afterTasks } = await runWithRequestContext(
    request,
    async () => {
      const ctx = { params: Promise.resolve(matched.params) as Promise<never> };
      return await handler(request, ctx);
    }
  );

  flushAfterTasks(afterTasks);

  let response = withSetCookies(result, setCookies);
  if (isHeadFallback) {
    // Cancel any readable stream body (e.g. SSE or file stream) so HEAD
    // fallback never leaks live subscriptions, timers, or file handles.
    if (response.body) {
      await response.body.cancel().catch(() => {});
    }
    response = new Response(null, {
      status: response.status,
      statusText: response.statusText,
      headers: response.headers,
    });
  }
  return response;
}
