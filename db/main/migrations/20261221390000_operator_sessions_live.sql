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
--       every institution. The database knows no operator account (D-172 is
--       open; server/roles/account-kinds.ts), so these check only a signed-in
--       caller (ZD401), as app.pilot_metrics does; the server mounts them only
--       behind an operator path (/api/v1/ops, steps 3 and 8 of the pipeline).
--
-- A page is at most 100 sessions in the order of (issue time, id), after the
-- pair given, both or neither (ZD422 for one alone). The counts are one row
-- per institution and role with at least one live session.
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
     -- The state active of identity.session_state (20261116180000): not
     -- closed, not expired, seen within 2 hours. Kept equal to it by
     -- db/main/tests/311-operator-sessions-live.sql.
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

-- Only a signed-in caller; the operator gate is the server's (see above).
CREATE FUNCTION identity.live_sessions_require_session() RETURNS void
LANGUAGE plpgsql STABLE SET search_path = ''
AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM app.current_actor() a WHERE a.user_id IS NOT NULL) THEN
    RAISE EXCEPTION 'not authenticated' USING ERRCODE = 'ZD401';
  END IF;
END
$$;
REVOKE ALL ON FUNCTION identity.live_sessions_require_session() FROM PUBLIC;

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
  PERFORM identity.live_sessions_require_session();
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
  PERFORM identity.live_sessions_require_session();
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
DROP FUNCTION identity.live_sessions_require_session();
DROP FUNCTION identity.live_sessions_admin_scope();
DROP FUNCTION identity.live_session_rows(boolean);
RESET ROLE;
