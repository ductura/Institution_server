-- migrate:up
-- PRISTUP-ROK-SRV (part B): a confirmed administrator in force gives a role of
-- the own institution an end date and a reason, or takes the end date away.
--
--   app.set_role_expiry(user, role, expires_at, reason)
--       role is 'teacher' or 'admin'; expires_at NULL takes the end date away;
--       reason NULL takes the reason away, otherwise 1 to 500 characters,
--       trimmed, no control characters. Answers true when the row changed,
--       false when it already stood so (nothing written).
--   audit.institution_role_expiry_event
--       one append-only row per change, owner-only and forced RLS, bound to
--       the role row it records: kind 'set' when the role now has an end
--       date, 'cleared' when it has none, with the end date and the reason as
--       they now stand.
--   app.admin_action_log()
--       gains role_expiry_set and role_expiry_cleared (never the reason). The
--       route institution.admin-actions.get does not publish them yet, as
--       roster_import_confirmed (docs/contracts/operator-admin-v1.md).
--
-- Who may: the caller and the institution come only from the session. Under
-- the lock of the institution (as offboarding and appointments), the caller's
-- own administrator row in force is held FOR SHARE. The caller's own roles are
-- refused (ZD403), so nobody lengthens or frees their own time. The target is
-- the person's role row in force; a pending, revoked or lapsed row is not
-- found (ZD404), so taking an end date away never brings back a role that has
-- ended: that takes a new confirmation. An end date in the past is ZD422. An
-- administrator is given an end date only while another administrator in
-- force has none (ZD409, also checked at commit by check_durable_admin of
-- part A).
--
-- Errors carry no input: ZD401 no session, ZD403 refused, ZD404 no such role,
-- ZD409 the last administrator with no end date, ZD422 invalid input, 25000 a
-- level other than READ COMMITTED.
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA audit, app TO ductus_identity;
SET LOCAL ROLE ductus_identity;

CREATE TABLE audit.institution_role_expiry_event (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  institution_id uuid NOT NULL,
  role_id uuid NOT NULL,
  user_id uuid NOT NULL,
  role text NOT NULL CHECK (role IN ('teacher', 'admin')),
  kind text NOT NULL CHECK (kind IN ('set', 'cleared')),
  expires_at timestamptz,
  reason text CHECK (reason IS NULL OR (char_length(reason) BETWEEN 1 AND 500
                                        AND reason = btrim(reason) AND reason !~ '[[:cntrl:]]')),
  actor_id uuid NOT NULL,
  occurred_at timestamptz NOT NULL,
  CHECK ((kind = 'set') = (expires_at IS NOT NULL)),
  CHECK (actor_id <> user_id),
  CONSTRAINT institution_role_expiry_event_role_fkey FOREIGN KEY (role_id, institution_id, user_id, role)
    REFERENCES institution.institution_role (id, institution_id, user_id, role),
  FOREIGN KEY (user_id, institution_id) REFERENCES identity.user_account (id, institution_id),
  FOREIGN KEY (actor_id, institution_id) REFERENCES identity.user_account (id, institution_id)
);
CREATE INDEX institution_role_expiry_event_institution_idx
  ON audit.institution_role_expiry_event (institution_id, occurred_at);
CREATE INDEX institution_role_expiry_event_role_idx
  ON audit.institution_role_expiry_event (role_id, institution_id, user_id, role);
CREATE INDEX institution_role_expiry_event_user_idx ON audit.institution_role_expiry_event (user_id, institution_id);
CREATE INDEX institution_role_expiry_event_actor_idx ON audit.institution_role_expiry_event (actor_id, institution_id);

CREATE TRIGGER institution_role_expiry_event_append_only BEFORE UPDATE OR DELETE ON audit.institution_role_expiry_event
  FOR EACH ROW EXECUTE FUNCTION audit.reject_change();
CREATE TRIGGER institution_role_expiry_event_no_truncate BEFORE TRUNCATE ON audit.institution_role_expiry_event
  FOR EACH STATEMENT EXECUTE FUNCTION audit.reject_change();

ALTER TABLE audit.institution_role_expiry_event ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit.institution_role_expiry_event FORCE ROW LEVEL SECURITY;
CREATE POLICY institution_role_expiry_event_owner ON audit.institution_role_expiry_event
  TO ductus_identity USING (true) WITH CHECK (true);
REVOKE ALL ON audit.institution_role_expiry_event FROM PUBLIC, ductus_app;

CREATE FUNCTION app.set_role_expiry(p_user_id uuid, p_role text, p_expires_at timestamptz, p_reason text)
RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_actor record;
  v_role record;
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
     AND r.role = 'admin' AND institution.role_in_force(r)
   FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  IF p_user_id IS NULL OR p_role IS NULL OR p_role NOT IN ('teacher', 'admin')
     OR (p_expires_at IS NOT NULL AND (p_expires_at <= pg_catalog.now() OR NOT pg_catalog.isfinite(p_expires_at)))
     OR (p_reason IS NOT NULL
         AND (pg_catalog.char_length(p_reason) NOT BETWEEN 1 AND 500
              OR p_reason <> pg_catalog.btrim(p_reason)
              OR p_reason ~ '[[:cntrl:]]')) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  IF p_user_id = v_actor.user_id THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  SELECT r.id, r.expires_at, r.grant_reason INTO v_role
    FROM institution.institution_role r
   WHERE r.institution_id = v_actor.institution_id AND r.user_id = p_user_id AND r.role = p_role
     AND institution.role_in_force(r)
   FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;
  IF v_role.expires_at IS NOT DISTINCT FROM p_expires_at AND v_role.grant_reason IS NOT DISTINCT FROM p_reason THEN
    RETURN false;
  END IF;
  -- The last administrator with no end date keeps none; the commit-time trigger checks again.
  IF p_role = 'admin' AND p_expires_at IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM institution.institution_role r
                      WHERE r.institution_id = v_actor.institution_id AND r.role = 'admin'
                        AND r.id <> v_role.id AND institution.role_in_force(r) AND r.expires_at IS NULL) THEN
    RAISE EXCEPTION 'last administrator' USING ERRCODE = 'ZD409';
  END IF;

  UPDATE institution.institution_role r SET expires_at = p_expires_at, grant_reason = p_reason
   WHERE r.id = v_role.id;
  INSERT INTO audit.institution_role_expiry_event
    (institution_id, role_id, user_id, role, kind, expires_at, reason, actor_id, occurred_at)
  VALUES (v_actor.institution_id, v_role.id, p_user_id, p_role,
          CASE WHEN p_expires_at IS NULL THEN 'cleared' ELSE 'set' END,
          p_expires_at, p_reason, v_actor.user_id, pg_catalog.now());
  RETURN true;
END
$$;
REVOKE ALL ON FUNCTION app.set_role_expiry(uuid, text, timestamptz, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.set_role_expiry(uuid, text, timestamptz, text) TO ductus_app;

-- app.admin_action_log(): the body of 20261224320000 (part A), with the changes of an end date.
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
     AND institution.role_in_force(r);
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
             -- PRISTUP-ROK-SRV: a lapsed row closed when the role is given again is
             -- no revocation by the operator.
             AND r.revoked_at IS DISTINCT FROM r.expires_at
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
                            AND (a.revoked_at IS NULL OR a.revoked_at > t.started_at)
                            AND (a.expires_at IS NULL OR a.expires_at > t.started_at))
          UNION ALL
          -- NF-A-MENTOR-PRIJENOS-SRV: a transfer of mentorships and committee places.
          SELECT x.occurred_at, 'institution_admin', 'mentorship_transferred', 'teacher', x.actor_id
            FROM institution.mentorship_transfer x WHERE x.institution_id = v_actor.institution_id
          UNION ALL
          -- PRISTUP-ODLAZAK-SRV: an offboarding; never the reason nor the person.
          SELECT x.occurred_at, 'institution_admin', 'person_offboarded', NULL, x.actor_id
            FROM institution.person_offboarding x WHERE x.institution_id = v_actor.institution_id
          UNION ALL
          -- PRISTUP-ROK-SRV: an end date of a role given or taken away; never the date nor the reason.
          SELECT e.occurred_at, 'institution_admin', 'role_expiry_' || e.kind,
                 CASE e.role WHEN 'admin' THEN 'institution_admin' ELSE 'teacher' END, e.actor_id
            FROM audit.institution_role_expiry_event e WHERE e.institution_id = v_actor.institution_id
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

SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA audit, app FROM ductus_identity;

-- migrate:down
-- Forward only. Staging and production only go forward (docs/BACKEND.md §6),
-- and the trail of end dates is append-only. A local database is made again
-- with db:up instead.
DO $$
BEGIN
  RAISE EXCEPTION 'PRISTUP-ROK-SRV (20261224330000) does not go down; recreate the local database';
END
$$;
