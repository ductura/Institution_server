-- migrate:up
-- SRV-OP-SESIJE-UZIVO (owner 3. 12. 2026., Ductus#2063): the live view of
-- sessions for an operator and for an institution's administrator. A live
-- session is the state `active` of identity.session_state (20261116180000):
-- not closed, not expired and seen within the last 2 hours, the same
-- condition as app.current_actor. No table and no column is added.
--
--   identity.live_session_rows(p_all)  private to its owner
--       (ductus_identity): one row per live session of the caller's own
--       institution (app.current_actor), or of every institution for true;
--       no function takes an institution from its caller (U1). Each row has the session's row id, its issue time
--       and last activity cut to milliseconds, the account's internal id, the
--       institution and one role of the account. Never the token, its hash,
--       a name, an e-mail or any attribute of the login.
--   app.institution_live_sessions(after_issued_at, after_session_id)
--   app.institution_live_session_counts()
--       a confirmed administrator, for the own institution only. Without a
--       session ZD401, any other account ZD403.
--   app.operator_live_sessions(after_issued_at, after_session_id)
--   app.operator_live_session_counts()
--       every institution, for an operator only: the caller's account has a
--       row in identity.platform_operator that is not revoked. Without a
--       session ZD401, any other account ZD403. The server also mounts them
--       only behind an operator path (/api/v1/ops, steps 3 and 8 of the
--       pipeline); the check here holds even if a route ever calls them
--       elsewhere.
--
--   identity.platform_operator  the accounts of the platform's operators
--       (DAN-1092-1: an existing account the operator list names; whether the
--       operator becomes an account kind of its own stays open, D-305). Like
--       identity.app_admin (V-7) no application role writes it, the owner
--       included: only the owner of the platform, outside the application, as
--       a superuser. Only its owner reads it, through the check above.
--
-- A page is at most 100 sessions in the order of (issue time, id), after the
-- pair given, both or neither (ZD422 for one alone). The counts are one row
-- per institution and role with at least one live session.
--
-- A live session is exactly the state `active` of identity.session_state:
-- not closed, now before both the expiry and 2 hours after the last activity.
-- session_state reads one session for an administrator, so the condition is
-- written again here; 311-operator-sessions-live.sql compares the two over
-- every session of an institution, so a change of either fails that file.
--
-- The role of a session is the first that holds for its account, in this
-- order: institution_admin (confirmed administrator), network_engineer
-- (appointment in force), mentor (an open mentorship as mentor), teacher
-- (confirmed teacher role), student (the student affiliation of the last
-- login), none. One role per session, so the counts add up to the total.
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA identity, app TO ductus_identity;
SET LOCAL ROLE ductus_identity;

CREATE TABLE identity.platform_operator (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL,
  institution_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  revoked_at timestamptz,
  CHECK (revoked_at >= created_at)
);
CREATE INDEX platform_operator_user_idx ON identity.platform_operator (user_id, institution_id);

ALTER TABLE identity.platform_operator ENABLE ROW LEVEL SECURITY;
ALTER TABLE identity.platform_operator FORCE ROW LEVEL SECURITY;
CREATE POLICY platform_operator_owner_read ON identity.platform_operator FOR SELECT TO ductus_identity USING (true);
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON identity.platform_operator FROM ductus_identity;

-- SECURITY INVOKER, so current_user is the role that writes, not the owner.
-- No foreign key to identity.user_account: its check locks the row FOR KEY
-- SHARE, which needs a write right the owner does not hold, so deleting any
-- account would fail. The row's account is checked here instead, on each
-- write; a row whose account is later deleted matches no session.
CREATE FUNCTION identity.refuse_platform_operator_write() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = ''
AS $$
BEGIN
  IF NOT coalesce((SELECT r.rolsuper FROM pg_catalog.pg_roles r WHERE r.rolname = current_user), false) THEN
    RAISE EXCEPTION 'platform_operator is written only outside the application' USING ERRCODE = 'ZD409';
  END IF;
  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  IF TG_OP IN ('INSERT', 'UPDATE') AND NOT EXISTS (
      SELECT 1 FROM identity.user_account u WHERE u.id = NEW.user_id AND u.institution_id = NEW.institution_id) THEN
    RAISE EXCEPTION 'no such account' USING ERRCODE = '23503';
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION identity.refuse_platform_operator_write() FROM PUBLIC;
CREATE TRIGGER platform_operator_refuse_row_write BEFORE INSERT OR UPDATE OR DELETE ON identity.platform_operator
  FOR EACH ROW EXECUTE FUNCTION identity.refuse_platform_operator_write();
CREATE TRIGGER platform_operator_refuse_truncate BEFORE TRUNCATE ON identity.platform_operator
  FOR EACH STATEMENT EXECUTE FUNCTION identity.refuse_platform_operator_write();

CREATE FUNCTION identity.live_session_rows(p_all boolean)
RETURNS TABLE (session_id uuid, issued_at timestamptz, last_seen_at timestamptz,
               user_id uuid, institution_id uuid, role text)
LANGUAGE sql STABLE SET search_path = ''
AS $$
  SELECT s.id,
         pg_catalog.date_trunc('milliseconds', s.created_at),
         pg_catalog.date_trunc('milliseconds', s.last_seen_at),
         s.user_id,
         s.institution_id,
         CASE
           WHEN EXISTS (SELECT 1 FROM institution.institution_role r
                         WHERE r.user_id = s.user_id AND r.institution_id = s.institution_id
                           AND r.role = 'admin' AND r.confirmed_at IS NOT NULL AND r.revoked_at IS NULL)
             THEN 'institution_admin'
           WHEN EXISTS (SELECT 1 FROM identity.network_engineer_appointment n
                         WHERE n.user_id = s.user_id AND n.institution_id = s.institution_id
                           AND n.revoked_at IS NULL AND n.appointed_at <= pg_catalog.now())
             THEN 'network_engineer'
           WHEN EXISTS (SELECT 1 FROM institution.mentorship m
                         WHERE m.mentor_id = s.user_id AND m.institution_id = s.institution_id
                           AND m.ended_at IS NULL)
             THEN 'mentor'
           WHEN EXISTS (SELECT 1 FROM institution.institution_role r
                         WHERE r.user_id = s.user_id AND r.institution_id = s.institution_id
                           AND r.role = 'teacher' AND r.confirmed_at IS NOT NULL AND r.revoked_at IS NULL)
             THEN 'teacher'
           WHEN EXISTS (SELECT 1 FROM identity.student_affiliation a
                         WHERE a.user_id = s.user_id AND a.institution_id = s.institution_id)
             THEN 'student'
           ELSE 'none'
         END
    FROM identity.session s
   WHERE (p_all OR s.institution_id = (SELECT a.institution_id FROM app.current_actor() a))
     AND s.closed_at IS NULL
     AND s.expires_at > pg_catalog.now()
     AND s.last_seen_at > pg_catalog.now() - interval '2 hours'
$$;
REVOKE ALL ON FUNCTION identity.live_session_rows(boolean) FROM PUBLIC;

-- Nothing when the caller may read the own institution, else an error: ZD401
-- without a session, ZD403 for an account that is not a confirmed administrator.
CREATE FUNCTION identity.live_sessions_admin_scope() RETURNS void
LANGUAGE plpgsql STABLE SET search_path = ''
AS $$
DECLARE
  v_user uuid;
BEGIN
  SELECT a.user_id INTO v_user FROM app.current_actor() a;
  IF v_user IS NULL THEN
    RAISE EXCEPTION 'not authenticated' USING ERRCODE = 'ZD401';
  END IF;
  IF NOT institution.actor_has_role('admin') THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
END
$$;
REVOKE ALL ON FUNCTION identity.live_sessions_admin_scope() FROM PUBLIC;

-- Nothing when the caller is an operator, else an error: ZD401 without a
-- session, ZD403 for an account without a row in platform_operator that is
-- not revoked. The account and institution come from the session only.
CREATE FUNCTION identity.live_sessions_operator_scope() RETURNS void
LANGUAGE plpgsql STABLE SET search_path = ''
AS $$
DECLARE
  v_user uuid;
  v_institution uuid;
BEGIN
  SELECT a.user_id, a.institution_id INTO v_user, v_institution FROM app.current_actor() a;
  IF v_user IS NULL THEN
    RAISE EXCEPTION 'not authenticated' USING ERRCODE = 'ZD401';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM identity.platform_operator o
                  WHERE o.user_id = v_user AND o.institution_id = v_institution
                    AND o.revoked_at IS NULL AND o.created_at <= pg_catalog.now()) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
END
$$;
REVOKE ALL ON FUNCTION identity.live_sessions_operator_scope() FROM PUBLIC;

-- One page of at most 100 rows after the pair (p_after_issued_at, p_after_session_id).
CREATE FUNCTION identity.live_sessions_page(p_all boolean, p_after_issued_at timestamptz,
                                            p_after_session_id uuid)
RETURNS TABLE (session_id uuid, issued_at timestamptz, last_seen_at timestamptz,
               user_id uuid, institution_id uuid, role text)
LANGUAGE plpgsql STABLE SET search_path = ''
AS $$
BEGIN
  IF (p_after_issued_at IS NULL) <> (p_after_session_id IS NULL) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  RETURN QUERY
  SELECT r.session_id, r.issued_at, r.last_seen_at, r.user_id, r.institution_id, r.role
    FROM identity.live_session_rows(p_all) r
   WHERE p_after_issued_at IS NULL
      OR (r.issued_at, r.session_id) > (p_after_issued_at, p_after_session_id)
   ORDER BY r.issued_at, r.session_id
   LIMIT 100;
END
$$;
REVOKE ALL ON FUNCTION identity.live_sessions_page(boolean, timestamptz, uuid) FROM PUBLIC;

CREATE FUNCTION identity.live_sessions_counts(p_all boolean)
RETURNS TABLE (institution_id uuid, role text, sessions integer)
LANGUAGE sql STABLE SET search_path = ''
AS $$
  SELECT r.institution_id, r.role, count(*)::integer
    FROM identity.live_session_rows(p_all) r
   GROUP BY r.institution_id, r.role
   ORDER BY r.institution_id, r.role
$$;
REVOKE ALL ON FUNCTION identity.live_sessions_counts(boolean) FROM PUBLIC;

CREATE FUNCTION app.institution_live_sessions(p_after_issued_at timestamptz, p_after_session_id uuid)
RETURNS TABLE (session_id uuid, issued_at timestamptz, last_seen_at timestamptz,
               user_id uuid, institution_id uuid, role text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  PERFORM identity.live_sessions_admin_scope();
  RETURN QUERY SELECT * FROM identity.live_sessions_page(false, p_after_issued_at, p_after_session_id);
END
$$;
REVOKE ALL ON FUNCTION app.institution_live_sessions(timestamptz, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.institution_live_sessions(timestamptz, uuid) TO ductus_app;

CREATE FUNCTION app.institution_live_session_counts()
RETURNS TABLE (institution_id uuid, role text, sessions integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  PERFORM identity.live_sessions_admin_scope();
  RETURN QUERY SELECT * FROM identity.live_sessions_counts(false);
END
$$;
REVOKE ALL ON FUNCTION app.institution_live_session_counts() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.institution_live_session_counts() TO ductus_app;

CREATE FUNCTION app.operator_live_sessions(p_after_issued_at timestamptz, p_after_session_id uuid)
RETURNS TABLE (session_id uuid, issued_at timestamptz, last_seen_at timestamptz,
               user_id uuid, institution_id uuid, role text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  PERFORM identity.live_sessions_operator_scope();
  RETURN QUERY SELECT * FROM identity.live_sessions_page(true, p_after_issued_at, p_after_session_id);
END
$$;
REVOKE ALL ON FUNCTION app.operator_live_sessions(timestamptz, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.operator_live_sessions(timestamptz, uuid) TO ductus_app;

CREATE FUNCTION app.operator_live_session_counts()
RETURNS TABLE (institution_id uuid, role text, sessions integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  PERFORM identity.live_sessions_operator_scope();
  RETURN QUERY SELECT * FROM identity.live_sessions_counts(true);
END
$$;
REVOKE ALL ON FUNCTION app.operator_live_session_counts() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.operator_live_session_counts() TO ductus_app;

SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA identity, app FROM ductus_identity;

-- migrate:down

SET LOCAL ROLE ductus_migrator;
SET LOCAL ROLE ductus_identity;
DROP FUNCTION app.operator_live_session_counts();
DROP FUNCTION app.operator_live_sessions(timestamptz, uuid);
DROP FUNCTION app.institution_live_session_counts();
DROP FUNCTION app.institution_live_sessions(timestamptz, uuid);
DROP FUNCTION identity.live_sessions_counts(boolean);
DROP FUNCTION identity.live_sessions_page(boolean, timestamptz, uuid);
DROP FUNCTION identity.live_sessions_operator_scope();
DROP FUNCTION identity.live_sessions_admin_scope();
DROP FUNCTION identity.live_session_rows(boolean);
DROP TABLE identity.platform_operator;
DROP FUNCTION identity.refuse_platform_operator_write();
RESET ROLE;
