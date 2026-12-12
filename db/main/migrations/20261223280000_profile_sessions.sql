-- migrate:up
-- POST-SRV-MOJE-SESIJE (owner 12. 12. 2026., Ductus#2071): a person sees and
-- closes the own sessions. Until now there were only auth/logout (the calling
-- session) and auth/logout-all (every session, the calling one included);
-- the live view of sessions is the operator's and an administrator's.
--
--   identity.session_device   the rough kind of browser and of system of one
--       session, each a code of a closed list ('other' for anything else),
--       noted once from the session's own request, the first note stays.
--       Never the User-Agent itself, an address or any fingerprint: the codes
--       are shared by millions of browsers. A separate table, so
--       identity.session keeps its columns (024-session-idle.sql); the row
--       goes with its session (ON DELETE CASCADE, so the purge of ended
--       sessions takes it too). Forced RLS, a policy for the owner only.
--
--   app.note_my_session_device(browser, platform)
--       notes the device of the caller's live session; true when this call
--       wrote it, false when it was noted before. ZD401 without a live
--       session, ZD422 for a code outside the lists.
--   app.my_sessions()
--       the caller's own live sessions (the state active: not closed, not
--       expired, seen within 2 hours, as app.current_actor), the calling one
--       first, then by last activity: the session's row id, issue time, last
--       activity (cut to milliseconds), the browser and system codes (NULL
--       while none was noted) and whether it is the calling session. Never the
--       token, its hash, an address or another person's session. ZD401
--       without a live session.
--   app.my_session_actor()
--       the caller's account, live session and the role it acts in for the
--       action record (institution_admin, network_engineer, teacher for a
--       teacher or a mentor, student, NULL for none of them). ZD401 without a
--       live session.
--   app.close_my_session(session_id)
--       closes one other live session of the caller's own account, as a
--       logout closes the own (close_reason 'logout'). ZD404 for a session
--       that is not the caller's, not live or not there (another's is the same
--       as none), ZD409 for the calling session (that is auth/logout, which
--       also clears the cookie), ZD401 without a live session.
--   app.close_my_other_sessions()
--       closes every other live session of the caller's account
--       (close_reason 'logout_all', as logout-all), never the calling one;
--       one row per closed session. ZD401 without a live session.
--
-- The close takes the rows of the sessions it touches FOR UPDATE, in the
-- order of their id, and only then checks that the calling session is still
-- live: two sessions of one person closing each other wait for each other
-- and the second finds its own session closed (ZD401), never a deadlock and
-- never a close by a session that is itself already closed. The login's
-- session limit locks the account row first and this never does, so there is
-- no order to invert. Every function owned by ductus_identity, SECURITY
-- DEFINER, search_path ''; only ductus_app executes the five.
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA identity, app TO ductus_identity;
SET LOCAL ROLE ductus_identity;

CREATE TABLE identity.session_device (
  session_id uuid PRIMARY KEY REFERENCES identity.session (id) ON DELETE CASCADE,
  browser text NOT NULL CHECK (browser IN ('chrome', 'edge', 'firefox', 'safari', 'opera', 'other')),
  platform text NOT NULL CHECK (platform IN ('windows', 'macos', 'linux', 'android', 'ios', 'chromeos', 'other')),
  noted_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE identity.session_device ENABLE ROW LEVEL SECURITY;
ALTER TABLE identity.session_device FORCE ROW LEVEL SECURITY;
CREATE POLICY session_device_owner ON identity.session_device TO ductus_identity USING (true) WITH CHECK (true);

-- The caller's live session (the state active), or NULL.
CREATE FUNCTION identity.my_live_session(OUT session_id uuid, OUT user_id uuid, OUT institution_id uuid)
LANGUAGE sql STABLE SET search_path = ''
AS $$
  SELECT s.id, s.user_id, s.institution_id
    FROM identity.session s
   WHERE s.token_hash = app.session_key()
     AND s.closed_at IS NULL
     AND s.expires_at > pg_catalog.now()
     AND s.last_seen_at > pg_catalog.now() - interval '2 hours'
$$;
REVOKE ALL ON FUNCTION identity.my_live_session() FROM PUBLIC;

CREATE FUNCTION app.note_my_session_device(p_browser text, p_platform text) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_session uuid;
  v_rows integer;
BEGIN
  SELECT m.session_id INTO v_session FROM identity.my_live_session() m;
  IF v_session IS NULL THEN
    RAISE EXCEPTION 'not authenticated' USING ERRCODE = 'ZD401';
  END IF;
  IF p_browser IS NULL OR p_browser NOT IN ('chrome', 'edge', 'firefox', 'safari', 'opera', 'other')
     OR p_platform IS NULL
     OR p_platform NOT IN ('windows', 'macos', 'linux', 'android', 'ios', 'chromeos', 'other') THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  INSERT INTO identity.session_device (session_id, browser, platform)
  VALUES (v_session, p_browser, p_platform)
  ON CONFLICT (session_id) DO NOTHING;
  GET DIAGNOSTICS v_rows = ROW_COUNT;
  RETURN v_rows > 0;
END
$$;
REVOKE ALL ON FUNCTION app.note_my_session_device(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.note_my_session_device(text, text) TO ductus_app;

CREATE FUNCTION app.my_sessions()
RETURNS TABLE (session_id uuid, issued_at timestamptz, last_seen_at timestamptz,
               browser text, platform text, is_current boolean)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_session uuid;
  v_user uuid;
BEGIN
  SELECT m.session_id, m.user_id INTO v_session, v_user FROM identity.my_live_session() m;
  IF v_session IS NULL THEN
    RAISE EXCEPTION 'not authenticated' USING ERRCODE = 'ZD401';
  END IF;
  RETURN QUERY
  SELECT s.id,
         pg_catalog.date_trunc('milliseconds', s.created_at),
         pg_catalog.date_trunc('milliseconds', s.last_seen_at),
         d.browser,
         d.platform,
         s.id = v_session
    FROM identity.session s
    LEFT JOIN identity.session_device d ON d.session_id = s.id
   WHERE s.user_id = v_user
     AND s.closed_at IS NULL
     AND s.expires_at > pg_catalog.now()
     AND s.last_seen_at > pg_catalog.now() - interval '2 hours'
   ORDER BY s.id = v_session DESC, s.last_seen_at DESC, s.id
   LIMIT 100;
END
$$;
REVOKE ALL ON FUNCTION app.my_sessions() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.my_sessions() TO ductus_app;

CREATE FUNCTION app.my_session_actor(OUT user_id uuid, OUT session_id uuid, OUT role text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_institution uuid;
BEGIN
  SELECT m.user_id, m.session_id, m.institution_id INTO user_id, session_id, v_institution
    FROM identity.my_live_session() m;
  IF session_id IS NULL THEN
    RAISE EXCEPTION 'not authenticated' USING ERRCODE = 'ZD401';
  END IF;
  role := CASE
    WHEN EXISTS (SELECT 1 FROM institution.institution_role r
                  WHERE r.user_id = my_session_actor.user_id AND r.institution_id = v_institution
                    AND r.role = 'admin' AND r.confirmed_at IS NOT NULL AND r.revoked_at IS NULL)
      THEN 'institution_admin'
    WHEN EXISTS (SELECT 1 FROM identity.network_engineer_appointment n
                  WHERE n.user_id = my_session_actor.user_id AND n.institution_id = v_institution
                    AND n.revoked_at IS NULL AND n.appointed_at <= pg_catalog.now())
      THEN 'network_engineer'
    WHEN EXISTS (SELECT 1 FROM institution.mentorship m
                  WHERE m.mentor_id = my_session_actor.user_id AND m.institution_id = v_institution
                    AND m.ended_at IS NULL)
      OR EXISTS (SELECT 1 FROM institution.institution_role r
                  WHERE r.user_id = my_session_actor.user_id AND r.institution_id = v_institution
                    AND r.role = 'teacher' AND r.confirmed_at IS NOT NULL AND r.revoked_at IS NULL)
      THEN 'teacher'
    WHEN EXISTS (SELECT 1 FROM identity.student_affiliation a
                  WHERE a.user_id = my_session_actor.user_id AND a.institution_id = v_institution)
      THEN 'student'
  END;
END
$$;
REVOKE ALL ON FUNCTION app.my_session_actor() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.my_session_actor() TO ductus_app;

-- The calling session's row id and account, whatever its state, or ZD401.
CREATE FUNCTION identity.my_session_row(OUT session_id uuid, OUT user_id uuid)
LANGUAGE plpgsql STABLE SET search_path = ''
AS $$
BEGIN
  SELECT s.id, s.user_id INTO session_id, user_id
    FROM identity.session s
   WHERE s.token_hash = app.session_key();
  IF session_id IS NULL THEN
    RAISE EXCEPTION 'not authenticated' USING ERRCODE = 'ZD401';
  END IF;
END
$$;
REVOKE ALL ON FUNCTION identity.my_session_row() FROM PUBLIC;

-- After the locks: ZD401 unless the calling session is still live.
CREATE FUNCTION identity.require_live_session(p_session_id uuid) RETURNS void
LANGUAGE plpgsql STABLE SET search_path = ''
AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM identity.session s
                  WHERE s.id = p_session_id
                    AND s.closed_at IS NULL
                    AND s.expires_at > pg_catalog.now()
                    AND s.last_seen_at > pg_catalog.now() - interval '2 hours') THEN
    RAISE EXCEPTION 'not authenticated' USING ERRCODE = 'ZD401';
  END IF;
END
$$;
REVOKE ALL ON FUNCTION identity.require_live_session(uuid) FROM PUBLIC;

CREATE FUNCTION app.close_my_session(p_session_id uuid) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_current uuid;
  v_user uuid;
BEGIN
  SELECT r.session_id, r.user_id INTO v_current, v_user FROM identity.my_session_row() r;
  -- Both rows, the caller's and the target (only if it is the caller's
  -- account's), in the order of their id.
  PERFORM 1 FROM identity.session s
   WHERE s.id = v_current OR (s.id = p_session_id AND s.user_id = v_user)
   ORDER BY s.id
     FOR UPDATE;
  PERFORM identity.require_live_session(v_current);
  IF p_session_id IS NULL THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;
  IF p_session_id = v_current THEN
    RAISE EXCEPTION 'the calling session closes by logout' USING ERRCODE = 'ZD409';
  END IF;
  UPDATE identity.session s
     SET closed_at = pg_catalog.now(), close_reason = 'logout'
   WHERE s.id = p_session_id
     AND s.user_id = v_user
     AND s.closed_at IS NULL
     AND s.expires_at > pg_catalog.now()
     AND s.last_seen_at > pg_catalog.now() - interval '2 hours';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;
END
$$;
REVOKE ALL ON FUNCTION app.close_my_session(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.close_my_session(uuid) TO ductus_app;

CREATE FUNCTION app.close_my_other_sessions() RETURNS TABLE (session_id uuid)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_current uuid;
  v_user uuid;
BEGIN
  SELECT r.session_id, r.user_id INTO v_current, v_user FROM identity.my_session_row() r;
  PERFORM 1 FROM identity.session s
   WHERE s.id = v_current
      OR (s.user_id = v_user AND s.closed_at IS NULL AND s.expires_at > pg_catalog.now())
   ORDER BY s.id
     FOR UPDATE;
  PERFORM identity.require_live_session(v_current);
  RETURN QUERY
  WITH closed AS (
    UPDATE identity.session s
       SET closed_at = pg_catalog.now(), close_reason = 'logout_all'
     WHERE s.user_id = v_user
       AND s.id <> v_current
       AND s.closed_at IS NULL
       AND s.expires_at > pg_catalog.now()
       AND s.last_seen_at > pg_catalog.now() - interval '2 hours'
    RETURNING s.id
  )
  SELECT c.id FROM closed c ORDER BY c.id;
END
$$;
REVOKE ALL ON FUNCTION app.close_my_other_sessions() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.close_my_other_sessions() TO ductus_app;

SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA identity, app FROM ductus_identity;

-- migrate:down
-- Local only; staging and production only go forward (docs/BACKEND.md §6).
SET LOCAL ROLE ductus_migrator;
SET LOCAL ROLE ductus_identity;
DROP FUNCTION app.close_my_other_sessions();
DROP FUNCTION app.close_my_session(uuid);
DROP FUNCTION identity.require_live_session(uuid);
DROP FUNCTION identity.my_session_row();
DROP FUNCTION app.my_session_actor();
DROP FUNCTION app.my_sessions();
DROP FUNCTION app.note_my_session_device(text, text);
DROP FUNCTION identity.my_live_session();
DROP TABLE identity.session_device;
RESET ROLE;
