-- ============================================================
-- Realtime session revocation and account membership triggers.
--
-- Emits control notifications on `wacrm_realtime` whenever a session
-- is deleted/expired or a profile changes account / is deleted so
-- open SSE streams are closed immediately in addition to per-event
-- authorization re-checks.
-- ============================================================

CREATE OR REPLACE FUNCTION public._wacrm_notify_auth_change()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth
AS $$
DECLARE
  v_payload TEXT;
BEGIN
  IF TG_TABLE_SCHEMA = 'auth' AND TG_TABLE_NAME = 'sessions' THEN
    IF TG_OP = 'DELETE' THEN
      v_payload := json_build_object(
        'kind', 'session_revoked',
        'sessionId', OLD.id,
        'userId', OLD.user_id
      )::text;
      PERFORM pg_notify('wacrm_realtime', v_payload);
    ELSIF TG_OP = 'UPDATE' AND NEW.expires_at <= NOW() THEN
      v_payload := json_build_object(
        'kind', 'session_revoked',
        'sessionId', NEW.id,
        'userId', NEW.user_id
      )::text;
      PERFORM pg_notify('wacrm_realtime', v_payload);
    END IF;
    RETURN COALESCE(NEW, OLD);
  END IF;

  IF TG_TABLE_SCHEMA = 'public' AND TG_TABLE_NAME = 'profiles' THEN
    IF TG_OP = 'DELETE' THEN
      v_payload := json_build_object(
        'kind', 'membership_changed',
        'userId', OLD.user_id,
        'accountId', NULL,
        'oldAccountId', OLD.account_id
      )::text;
      PERFORM pg_notify('wacrm_realtime', v_payload);
    ELSIF TG_OP = 'UPDATE' AND (
      NEW.account_id IS DISTINCT FROM OLD.account_id
      OR NEW.account_role IS DISTINCT FROM OLD.account_role
    ) THEN
      v_payload := json_build_object(
        'kind', 'membership_changed',
        'userId', NEW.user_id,
        'accountId', NEW.account_id,
        'oldAccountId', OLD.account_id
      )::text;
      PERFORM pg_notify('wacrm_realtime', v_payload);
    END IF;
    RETURN COALESCE(NEW, OLD);
  END IF;

  RETURN COALESCE(NEW, OLD);
END;
$$;

REVOKE ALL ON FUNCTION public._wacrm_notify_auth_change() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS wacrm_notify_session_revoked ON auth.sessions;
CREATE TRIGGER wacrm_notify_session_revoked
  AFTER DELETE OR UPDATE OF expires_at ON auth.sessions
  FOR EACH ROW EXECUTE FUNCTION public._wacrm_notify_auth_change();

DROP TRIGGER IF EXISTS wacrm_notify_profile_membership ON public.profiles;
CREATE TRIGGER wacrm_notify_profile_membership
  AFTER DELETE OR UPDATE OF account_id, account_role ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public._wacrm_notify_auth_change();
