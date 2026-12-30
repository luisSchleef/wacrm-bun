-- ============================================================
-- Native Bun + PostgreSQL sessions, verification/recovery tokens,
-- and LISTEN/NOTIFY realtime change triggers.
-- ============================================================

-- ------------------------------------------------------------
-- 1. Persistent sessions (opaque token hashes, instant revocation)
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS auth.sessions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL,
  user_agent TEXT,
  ip TEXT
);

CREATE INDEX IF NOT EXISTS idx_auth_sessions_user_id ON auth.sessions(user_id);
CREATE INDEX IF NOT EXISTS idx_auth_sessions_expires_at ON auth.sessions(expires_at);

REVOKE ALL ON TABLE auth.sessions FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE auth.sessions TO service_role;

-- ------------------------------------------------------------
-- 2. Single-use auth tokens (email verification, recovery, email change)
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS auth.tokens (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  token_type TEXT NOT NULL CHECK (
    token_type IN ('signup', 'recovery', 'email_change', 'magiclink', 'invite')
  ),
  target_email TEXT,
  payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  expires_at TIMESTAMPTZ NOT NULL,
  consumed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_auth_tokens_user_type ON auth.tokens(user_id, token_type);
CREATE INDEX IF NOT EXISTS idx_auth_tokens_expires_at ON auth.tokens(expires_at);

REVOKE ALL ON TABLE auth.tokens FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE auth.tokens TO service_role;

-- ------------------------------------------------------------
-- 3. Realtime PostgreSQL NOTIFY trigger for SSE hub
--
-- Emits account-scoped change events on channel `wacrm_realtime`.
-- Payloads exceeding 7400 bytes are compacted so pg_notify never
-- fails on large message bodies (the hub hydrates or delivers
-- essential fields safely).
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public._wacrm_notify_change()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_new JSONB;
  v_old JSONB;
  v_row JSONB;
  v_account_id UUID;
  v_user_id UUID;
  v_conv_id UUID;
  v_payload TEXT;
BEGIN
  IF TG_OP = 'INSERT' THEN
    v_new := to_jsonb(NEW);
    v_old := '{}'::jsonb;
    v_row := v_new;
  ELSIF TG_OP = 'UPDATE' THEN
    v_new := to_jsonb(NEW);
    v_old := to_jsonb(OLD);
    v_row := v_new;
  ELSE
    v_new := '{}'::jsonb;
    v_old := to_jsonb(OLD);
    v_row := v_old;
  END IF;

  IF v_row ? 'account_id' AND NULLIF(v_row->>'account_id', '') IS NOT NULL THEN
    v_account_id := (v_row->>'account_id')::uuid;
  END IF;

  IF v_row ? 'user_id' AND NULLIF(v_row->>'user_id', '') IS NOT NULL THEN
    v_user_id := (v_row->>'user_id')::uuid;
  END IF;

  IF v_row ? 'conversation_id' AND NULLIF(v_row->>'conversation_id', '') IS NOT NULL THEN
    v_conv_id := (v_row->>'conversation_id')::uuid;
  END IF;

  IF v_account_id IS NULL AND TG_TABLE_NAME = 'messages' AND v_conv_id IS NOT NULL THEN
    SELECT c.account_id INTO v_account_id
    FROM public.conversations c
    WHERE c.id = v_conv_id;
  ELSIF v_account_id IS NULL AND TG_TABLE_NAME = 'message_reactions' THEN
    IF v_conv_id IS NOT NULL THEN
      SELECT c.account_id INTO v_account_id
      FROM public.conversations c
      WHERE c.id = v_conv_id;
    ELSIF v_row ? 'message_id' AND NULLIF(v_row->>'message_id', '') IS NOT NULL THEN
      SELECT c.account_id, m.conversation_id INTO v_account_id, v_conv_id
      FROM public.messages m
      JOIN public.conversations c ON c.id = m.conversation_id
      WHERE m.id = (v_row->>'message_id')::uuid;
    END IF;
  END IF;

  v_payload := json_build_object(
    'table', TG_TABLE_NAME,
    'eventType', TG_OP,
    'accountId', v_account_id,
    'userId', v_user_id,
    'conversationId', v_conv_id,
    'new', v_new,
    'old', v_old
  )::text;

  IF octet_length(v_payload) > 7400 THEN
    v_payload := json_build_object(
      'table', TG_TABLE_NAME,
      'eventType', TG_OP,
      'accountId', v_account_id,
      'userId', v_user_id,
      'conversationId', v_conv_id,
      'id', v_row->>'id',
      'truncated', true,
      'new', json_build_object('id', v_new->>'id', 'conversation_id', v_conv_id, 'account_id', v_account_id),
      'old', json_build_object('id', v_old->>'id', 'conversation_id', v_conv_id, 'account_id', v_account_id)
    )::text;
  END IF;

  PERFORM pg_notify('wacrm_realtime', v_payload);
  RETURN COALESCE(NEW, OLD);
END;
$$;

REVOKE ALL ON FUNCTION public._wacrm_notify_change() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS wacrm_notify_messages ON public.messages;
CREATE TRIGGER wacrm_notify_messages
  AFTER INSERT OR UPDATE OR DELETE ON public.messages
  FOR EACH ROW EXECUTE FUNCTION public._wacrm_notify_change();

DROP TRIGGER IF EXISTS wacrm_notify_conversations ON public.conversations;
CREATE TRIGGER wacrm_notify_conversations
  AFTER INSERT OR UPDATE OR DELETE ON public.conversations
  FOR EACH ROW EXECUTE FUNCTION public._wacrm_notify_change();

DROP TRIGGER IF EXISTS wacrm_notify_message_reactions ON public.message_reactions;
CREATE TRIGGER wacrm_notify_message_reactions
  AFTER INSERT OR UPDATE OR DELETE ON public.message_reactions
  FOR EACH ROW EXECUTE FUNCTION public._wacrm_notify_change();

DROP TRIGGER IF EXISTS wacrm_notify_notifications ON public.notifications;
CREATE TRIGGER wacrm_notify_notifications
  AFTER INSERT OR UPDATE OR DELETE ON public.notifications
  FOR EACH ROW EXECUTE FUNCTION public._wacrm_notify_change();

DROP TRIGGER IF EXISTS wacrm_notify_member_presence ON public.member_presence;
CREATE TRIGGER wacrm_notify_member_presence
  AFTER INSERT OR UPDATE OR DELETE ON public.member_presence
  FOR EACH ROW EXECUTE FUNCTION public._wacrm_notify_change();

DROP TRIGGER IF EXISTS wacrm_notify_flow_runs ON public.flow_runs;
CREATE TRIGGER wacrm_notify_flow_runs
  AFTER INSERT OR UPDATE OR DELETE ON public.flow_runs
  FOR EACH ROW EXECUTE FUNCTION public._wacrm_notify_change();
