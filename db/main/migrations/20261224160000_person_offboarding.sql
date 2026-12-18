-- migrate:up
-- PRISTUP-ODLAZAK-SRV: an administrator of the institution offboards a person who leaves it, in one
-- transaction, with a short reason that is kept:
--
--   every open teacher and administrator role row of the person is revoked, pending requests
--   included; a confirmed teacher role gets its audit.teacher_role_event 'revoked' row as
--   institution.revoke_teacher_role writes it, an administrator role (confirmed or pending) gets an
--   audit.institution_admin_event 'revoked' row with the administrator who acted (never a
--   teacher_role_event row: that trail holds the operator's administrator rows only);
--   the open network engineer appointment is revoked as identity.revoke_network_engineer does;
--   every live session of the person is closed with close_reason 'role_changed', so an old cookie
--   stops working at once; the person may sign in again and then holds no role.
--
-- Course memberships, mentorships and the person's own work stay as they are: offboarding takes
-- away office, not what the person did or where they study. Registry clerk appointments
-- (app.registry_clerk), infrastructure permissions and application administrator accounts are not
-- touched: they are given and taken by the operator through their own procedures.
--
--   institution.person_offboarding   one row per offboarding: who, by whom, when, why, how much
--   app.offboard_person              the offboarding itself
--   app.admin_action_log             gains the source person_offboarded; an administrator role
--                                    revoked by an administrator is attributed to that
--                                    administrator, and only an 'appointed' event names who
--                                    confirmed an administrator role
--
-- Who may (the role from the session, never an argument): only a confirmed, unrevoked administrator
-- of the institution, read again under the institution's administrator lock (the lock of
-- institution.admin_appoint_admin and of the operator's procedures), so of two administrators who
-- offboard each other at the same time the second is refused (ZD403) and one administrator always
-- remains. The administrator themself is ZD403. A person of another institution and a missing one
-- read as not there (ZD404). The deferred institution_role_keeps_admin trigger still guards the last
-- administrator at commit (ZD409).
--
-- Errors carry no input: ZD401 no session, ZD403 not allowed, ZD404 not there, ZD422 invalid input.
-- An offboarding that finds nothing to revoke or close writes nothing and answers no offboarding,
-- so a retry changes nothing.
--
-- Contract: person_offboarded is not added to institution.admin-actions(.page).get (closed against a
-- new kind of action, contracts:breaking), as mentorship_transferred; the server keeps it out of
-- the published log (UNPUBLISHED in server/database/admin-action-log).
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA institution, app, audit, identity TO ductus_identity;
SET LOCAL ROLE ductus_identity;

-- A session closed because the person lost every role. Rows are only ever added to the list, so
-- every stored row passes; validating it at once scans identity.session under this lock.
-- squawk-ignore ban-drop-constraint
ALTER TABLE identity.session DROP CONSTRAINT session_close_reason_check;
-- squawk-ignore constraint-missing-not-valid
ALTER TABLE identity.session ADD CONSTRAINT session_close_reason_check CHECK (
  close_reason IN ('logout', 'backchannel_logout', 'logout_all', 'institution_changed', 'issuer_removed', 'operator',
                   'superseded', 'role_changed')
);

-- An administrator role revoked by another administrator of the institution. The actor check
-- (check_admin_event_actor) holds for it as for an appointment: an administrator in office, not
-- the person whose row it is.
-- squawk-ignore ban-drop-constraint
ALTER TABLE audit.institution_admin_event DROP CONSTRAINT institution_admin_event_kind_check;
-- squawk-ignore constraint-missing-not-valid
ALTER TABLE audit.institution_admin_event ADD CONSTRAINT institution_admin_event_kind_check
  CHECK (kind IN ('appointed', 'revoked'));

CREATE TABLE institution.person_offboarding (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  institution_id uuid NOT NULL,
  user_id uuid NOT NULL,
  actor_id uuid NOT NULL,
  reason text NOT NULL,
  revoked_roles integer NOT NULL CHECK (revoked_roles >= 0),
  closed_sessions integer NOT NULL CHECK (closed_sessions >= 0),
  occurred_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  CHECK (actor_id <> user_id),
  CHECK (revoked_roles + closed_sessions > 0),
  CHECK (char_length(reason) BETWEEN 1 AND 500 AND reason = btrim(reason) AND reason !~ '[[:cntrl:]]'),
  FOREIGN KEY (user_id, institution_id) REFERENCES identity.user_account (id, institution_id),
  FOREIGN KEY (actor_id, institution_id) REFERENCES identity.user_account (id, institution_id)
);
CREATE INDEX person_offboarding_institution_idx ON institution.person_offboarding (institution_id, occurred_at);
CREATE INDEX person_offboarding_user_idx ON institution.person_offboarding (user_id, institution_id);
CREATE INDEX person_offboarding_actor_idx ON institution.person_offboarding (actor_id, institution_id);

-- Only ever added: no update, no delete, no truncate, for the owner too. Forced RLS with only the
-- owner's policy and no privilege for any other role: the definer below is the only way in.
ALTER TABLE institution.person_offboarding ENABLE ROW LEVEL SECURITY;
ALTER TABLE institution.person_offboarding FORCE ROW LEVEL SECURITY;
CREATE POLICY person_offboarding_owner ON institution.person_offboarding
  TO ductus_identity USING (true) WITH CHECK (true);
REVOKE ALL ON institution.person_offboarding FROM PUBLIC, ductus_app;
CREATE TRIGGER person_offboarding_append_only BEFORE UPDATE OR DELETE ON institution.person_offboarding
  FOR EACH ROW EXECUTE FUNCTION institution.reject_thesis_record_change();
CREATE TRIGGER person_offboarding_no_truncate BEFORE TRUNCATE ON institution.person_offboarding
  FOR EACH STATEMENT EXECUTE FUNCTION institution.reject_thesis_record_change();

CREATE FUNCTION app.offboard_person(p_user_id uuid, p_reason text)
RETURNS TABLE (offboarding_id uuid, revoked_roles integer, closed_sessions integer)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_actor record;
  v_roles integer := 0;
  v_count integer;
  v_sessions integer;
  v_id uuid;
BEGIN
  IF pg_catalog.current_setting('transaction_isolation') NOT IN ('read committed', 'read uncommitted') THEN
    RAISE EXCEPTION 'read committed required' USING ERRCODE = '25000';
  END IF;
  SELECT * INTO v_actor FROM institution.require_actor();
  -- Only an administrator takes the institution's lock, so no other caller can hold up the
  -- operator; the office is read again under the lock.
  IF NOT institution.actor_has_role('admin') THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
    'institution.institution_admin:' || v_actor.institution_id::text, 0));
  PERFORM 1 FROM institution.institution_role r
   WHERE r.institution_id = v_actor.institution_id AND r.user_id = v_actor.user_id
     AND r.role = 'admin' AND r.confirmed_at IS NOT NULL AND r.revoked_at IS NULL
   FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  IF p_user_id IS NULL OR p_reason IS NULL
     OR pg_catalog.char_length(p_reason) NOT BETWEEN 1 AND 500
     OR p_reason <> pg_catalog.btrim(p_reason)
     OR p_reason ~ '[[:cntrl:]]' THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  IF p_user_id = v_actor.user_id THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  PERFORM 1 FROM identity.user_account u
   WHERE u.id = p_user_id AND u.institution_id = v_actor.institution_id
   FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;

  -- Teacher roles: a confirmed one with its trail row, as revoke_teacher_role; a pending request
  -- is closed as admin_appoint_admin closes one, without a trail row (nothing was confirmed).
  WITH revoked AS (
    UPDATE institution.institution_role r SET revoked_at = pg_catalog.now()
     WHERE r.institution_id = v_actor.institution_id AND r.user_id = p_user_id
       AND r.role = 'teacher' AND r.revoked_at IS NULL
    RETURNING r.id, r.institution_id, r.user_id, r.role, r.confirmed_at
  ), trail AS (
    INSERT INTO audit.teacher_role_event (institution_id, role_id, teacher_id, role, kind, actor_id, occurred_at)
    SELECT revoked.institution_id, revoked.id, revoked.user_id, revoked.role, 'revoked', v_actor.user_id,
           pg_catalog.now()
      FROM revoked WHERE revoked.confirmed_at IS NOT NULL
  )
  SELECT count(*) INTO v_count FROM revoked;
  v_roles := v_roles + v_count;

  -- Administrator roles, pending included, each with the acting administrator in the trail.
  WITH revoked AS (
    UPDATE institution.institution_role r SET revoked_at = pg_catalog.now()
     WHERE r.institution_id = v_actor.institution_id AND r.user_id = p_user_id
       AND r.role = 'admin' AND r.revoked_at IS NULL
    RETURNING r.id, r.institution_id, r.user_id, r.role
  )
  INSERT INTO audit.institution_admin_event (institution_id, role_id, admin_id, role, kind, actor_id, occurred_at)
  SELECT revoked.institution_id, revoked.id, revoked.user_id, revoked.role, 'revoked', v_actor.user_id,
         pg_catalog.now()
    FROM revoked;
  GET DIAGNOSTICS v_count = ROW_COUNT;
  v_roles := v_roles + v_count;

  -- The network engineer appointment, as revoke_network_engineer.
  WITH revoked AS (
    UPDATE identity.network_engineer_appointment a SET revoked_at = greatest(pg_catalog.now(), a.appointed_at)
     WHERE a.institution_id = v_actor.institution_id AND a.user_id = p_user_id AND a.revoked_at IS NULL
    RETURNING a.id, a.institution_id, a.user_id, a.revoked_at
  )
  INSERT INTO audit.network_engineer_event (institution_id, appointment_id, engineer_id, kind, actor_id, occurred_at)
  SELECT revoked.institution_id, revoked.id, revoked.user_id, 'revoked', v_actor.user_id, revoked.revoked_at
    FROM revoked;
  GET DIAGNOSTICS v_count = ROW_COUNT;
  v_roles := v_roles + v_count;

  -- Least privilege: a person without any role (a student, for one) is not this route's to sign
  -- out, so nothing changes and nothing is written.
  IF v_roles = 0 THEN
    RETURN QUERY SELECT NULL::uuid, 0, 0;
    RETURN;
  END IF;

  -- Every live session of the person, as identity.close_user_sessions picks them.
  UPDATE identity.session s SET closed_at = pg_catalog.now(), close_reason = 'role_changed'
   WHERE s.user_id = p_user_id AND s.institution_id = v_actor.institution_id
     AND s.closed_at IS NULL AND s.expires_at > pg_catalog.now();
  GET DIAGNOSTICS v_sessions = ROW_COUNT;

  INSERT INTO institution.person_offboarding (institution_id, user_id, actor_id, reason, revoked_roles,
                                              closed_sessions)
  VALUES (v_actor.institution_id, p_user_id, v_actor.user_id, p_reason, v_roles, v_sessions)
  RETURNING id INTO v_id;
  RETURN QUERY SELECT v_id, v_roles, v_sessions;
END
$$;
REVOKE ALL ON FUNCTION app.offboard_person(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.offboard_person(uuid, text) TO ductus_app;

-- 20261223770000's log with (a) only an 'appointed' event naming who confirmed an administrator
-- role, (b) an administrator role revoked by an administrator attributed to that administrator
-- (the operator otherwise, as before) and (c) the source person_offboarded. The same result type,
-- so CREATE OR REPLACE keeps the grant.
CREATE OR REPLACE FUNCTION app.admin_action_log()
RETURNS TABLE (occurred_at timestamptz, actor_role text, action text, subject_role text, outcome text,
               course_id uuid, enrolled_count integer, already_enrolled_count integer, skipped_count integer,
               actor_name text, recipient_count integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_actor record;
BEGIN
  SELECT a.user_id, a.institution_id INTO v_actor FROM app.current_actor() a;
  IF v_actor.user_id IS NULL OR v_actor.institution_id IS NULL THEN
    RAISE EXCEPTION 'not authenticated' USING ERRCODE = 'ZD401';
  END IF;
  PERFORM 1 FROM institution.institution_role r
   WHERE r.institution_id = v_actor.institution_id AND r.user_id = v_actor.user_id AND r.role = 'admin'
     AND r.confirmed_at IS NOT NULL AND r.revoked_at IS NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  RETURN QUERY
  SELECT l.occurred_at, l.actor_role, l.action, l.subject_role, 'completed'::text,
         l.course_id, l.enrolled_count, l.already_enrolled_count, l.skipped_count,
         -- The operator is never a named account, whatever a source holds.
         CASE WHEN l.actor_role = 'operator' THEN NULL ELSE n.given_name || ' ' || n.family_name END,
         l.recipient_count
    FROM (
      SELECT b.occurred_at, b.actor_role, b.action, b.subject_role, b.actor_id, NULL::uuid AS course_id,
             NULL::integer AS enrolled_count, NULL::integer AS already_enrolled_count,
             NULL::integer AS skipped_count, NULL::integer AS recipient_count
        FROM (
          SELECT e.occurred_at, 'institution_admin'::text AS actor_role, 'role_' || e.kind AS action,
                 'teacher'::text AS subject_role, e.actor_id
            FROM audit.teacher_role_event e WHERE e.institution_id = v_actor.institution_id
          UNION ALL
          SELECT r.confirmed_at,
                 CASE WHEN ae.actor_id IS NOT NULL THEN 'institution_admin' ELSE 'operator' END,
                 'role_confirmed', 'institution_admin', ae.actor_id
            FROM institution.institution_role r
            LEFT JOIN LATERAL (SELECT x.actor_id FROM audit.institution_admin_event x
                                WHERE x.role_id = r.id AND x.institution_id = r.institution_id
                                  AND x.kind = 'appointed'
                                ORDER BY x.occurred_at LIMIT 1) ae ON true
           WHERE r.institution_id = v_actor.institution_id AND r.role = 'admin' AND r.confirmed_at IS NOT NULL
          UNION ALL
          -- PRISTUP-ODLAZAK-SRV: at most one 'revoked' event per role row (UNIQUE (role_id, kind)).
          SELECT r.revoked_at,
                 CASE WHEN rv.actor_id IS NOT NULL THEN 'institution_admin' ELSE 'operator' END,
                 'role_revoked', 'institution_admin', rv.actor_id
            FROM institution.institution_role r
            LEFT JOIN audit.institution_admin_event rv
              ON rv.role_id = r.id AND rv.institution_id = r.institution_id AND rv.kind = 'revoked'
           WHERE r.institution_id = v_actor.institution_id AND r.role = 'admin' AND r.revoked_at IS NOT NULL
          UNION ALL
          SELECT e.occurred_at, 'institution_admin',
                 CASE e.kind WHEN 'appointed' THEN 'role_confirmed' ELSE 'role_revoked' END, 'network_engineer',
                 e.actor_id
            FROM audit.network_engineer_event e WHERE e.institution_id = v_actor.institution_id
          UNION ALL
          SELECT c.appointed_at, 'operator', 'role_confirmed', 'registry_clerk', NULL::uuid
            FROM app.registry_clerk c WHERE c.institution_id = v_actor.institution_id
          UNION ALL
          SELECT c.revoked_at, 'operator', 'role_revoked', 'registry_clerk', NULL::uuid
            FROM app.registry_clerk c WHERE c.institution_id = v_actor.institution_id AND c.revoked_at IS NOT NULL
          UNION ALL
          SELECT e.occurred_at, 'institution_admin', 'rule_published', NULL, e.actor_id
            FROM audit.faculty_rule_event e WHERE e.institution_id = v_actor.institution_id
          UNION ALL
          SELECT e.occurred_at, 'institution_admin', 'threshold_changed', NULL, e.actor_id
            FROM audit.origin_threshold_event e WHERE e.institution_id = v_actor.institution_id
          UNION ALL
          SELECT h.occurred_at, CASE WHEN h.by_operator THEN 'operator' ELSE 'institution_admin' END, h.action, NULL,
                 h.actor_id
            FROM app.legal_hold_trail() h
          UNION ALL
          SELECT x.requested_at, 'registry_clerk', 'export_requested', NULL, x.requested_by
            FROM app.student_data_export x WHERE x.institution_id = v_actor.institution_id
          UNION ALL
          SELECT x.approved_at, 'institution_admin', 'export_approved', NULL, x.approved_by
            FROM app.student_data_export x
           WHERE x.institution_id = v_actor.institution_id AND x.approved_at IS NOT NULL
          UNION ALL
          -- OP-PRAVA-ALATI: a completed repair by the administrator of the time.
          SELECT t.finished_at, 'institution_admin', 'tool_repair_completed', NULL, t.user_id
            FROM identity.network_tool_run t
           WHERE t.institution_id = v_actor.institution_id AND t.tool = 'cache_clear'
             AND t.outcome = 'completed'
             AND EXISTS (SELECT 1 FROM institution.institution_role a
                          WHERE a.institution_id = t.institution_id AND a.user_id = t.user_id
                            AND a.role = 'admin' AND a.confirmed_at <= t.started_at
                            AND (a.revoked_at IS NULL OR a.revoked_at > t.started_at))
          UNION ALL
          -- NF-A-MENTOR-PRIJENOS-SRV: a transfer of mentorships and committee places.
          SELECT x.occurred_at, 'institution_admin', 'mentorship_transferred', 'teacher', x.actor_id
            FROM institution.mentorship_transfer x WHERE x.institution_id = v_actor.institution_id
          UNION ALL
          -- PRISTUP-ODLAZAK-SRV: an offboarding; never the reason nor the person.
          SELECT x.occurred_at, 'institution_admin', 'person_offboarded', NULL, x.actor_id
            FROM institution.person_offboarding x WHERE x.institution_id = v_actor.institution_id
        ) AS b
      UNION ALL
      SELECT i.confirmed_at, 'institution_admin'::text, 'roster_import_confirmed'::text, NULL::text, i.confirmed_by,
             i.course_id, i.enrolled_count, i.already_count, i.skipped_count, NULL::integer
        FROM institution.roster_import i
       WHERE i.institution_id = v_actor.institution_id AND i.confirmed_at IS NOT NULL
      UNION ALL
      -- NF-A-UVOZ-NASTAVNIKA-SRV: a confirmed import of teacher candidates.
      SELECT i.confirmed_at, 'institution_admin'::text, 'teacher_import_confirmed'::text, 'teacher'::text,
             i.confirmed_by, NULL::uuid, i.imported_count, i.already_count, 0, NULL::integer
        FROM institution.teacher_import i
       WHERE i.institution_id = v_actor.institution_id AND i.confirmed_at IS NOT NULL
      UNION ALL
      -- NF-A-OBAVIJEST-SRV: an announcement to the institution and how many accounts were told;
      -- the course of a course audience, never the title or the text.
      SELECT x.created_at, 'institution_admin'::text, 'institution_announcement_sent'::text, NULL::text,
             x.author_id, x.course_id, NULL::integer, NULL::integer, NULL::integer, x.recipient_count
        FROM institution.institution_announcement x
       WHERE x.institution_id = v_actor.institution_id
    ) AS l
    LEFT JOIN identity.person_name n
      ON n.user_id = l.actor_id AND n.institution_id = v_actor.institution_id
   ORDER BY l.occurred_at DESC, l.action, l.actor_role, l.subject_role NULLS FIRST, l.course_id NULLS FIRST,
            n.family_name NULLS FIRST, n.given_name NULLS FIRST;
END
$$;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA institution, app, audit, identity FROM ductus_identity;

-- migrate:down
-- Forward only, as 20261223170000: a database with a session closed for the new reason or an
-- administrator role revoked by an administrator cannot go back under the old checks. A local
-- database is made again with db:up instead.
DO $$
BEGIN
  RAISE EXCEPTION 'PRISTUP-ODLAZAK-SRV (20261224160000) does not go down; recreate the local database';
END
$$;
