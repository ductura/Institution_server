-- migrate:up
-- PRISTUP-ROK-SRV (part A): a role at the institution may end on a date, and
-- every check of a role in force asks one predicate.
--
--   institution.institution_role.expires_at    when the role ends; NULL for a
--                                              role with no end date
--   institution.institution_role.grant_reason  why the role was given for a
--                                              time; plain text of 1 to 500
--                                              characters, trimmed, no control
--                                              characters
--   institution.role_in_force(row)             confirmed, not revoked and not
--                                              past its end date
--
-- Every function whose newest body asked "confirmed and not revoked" of
-- institution.institution_role is declared again here with the body of its
-- newest migration, the in-force check alone replaced by the predicate. A
-- role past its end date is then out of force everywhere at once, with no job
-- that closes it. db/main/tests/395-role-in-force.sql holds the guard: a
-- function that reads institution.institution_role without the predicate is
-- one of a closed list, each with its reason. Writers and triggers that ask
-- about the open row (revoked_at IS NULL), not the role in force, are on it.
--
-- Three traps of an end date, closed here:
--   * A lapsed row is still open and holds institution_role_open_idx, so a
--     new confirmation would find it ON CONFLICT and change nothing. Before
--     any insert, institution.close_lapsed_role closes a lapsed open row of
--     the same person and role at its end date (revoked_at = expires_at); the
--     new row is then a new confirmation, as after a revocation.
--   * The last administrator: an administrator with an end date needs another
--     administrator in force with no end date (institution.check_durable_admin,
--     at commit under the lock of the institution, as check_last_admin), and
--     a revocation must leave one with no end date behind. So an end date
--     never leaves the institution without an administrator.
--   * app.admin_action_log: a repair counts only while the administrator's
--     role had not ended, and a lapsed row closed at its end date is no
--     revocation by the operator.
--
-- The predicate is a SQL function with search_path pinned, as every function
-- of the application (010); a function with a SET clause is never inlined,
-- so the partial index institution_role_open_idx no longer matches the
-- checks. institution_role_holder_idx gives them the same columns. The table
-- has one row per role binding; the index is built under this transaction's
-- lock.
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA institution, app, identity, collaboration TO ductus_identity;
SET LOCAL ROLE ductus_identity;

ALTER TABLE institution.institution_role
  ADD COLUMN expires_at timestamptz,
  ADD COLUMN grant_reason text;
ALTER TABLE institution.institution_role
  -- squawk-ignore constraint-missing-not-valid
  ADD CONSTRAINT institution_role_expiry_check
    CHECK (expires_at IS NULL OR (confirmed_at IS NOT NULL AND expires_at > confirmed_at)),
  -- squawk-ignore constraint-missing-not-valid
  ADD CONSTRAINT institution_role_grant_reason_check
    CHECK (grant_reason IS NULL OR (char_length(grant_reason) BETWEEN 1 AND 500
                                    AND grant_reason = btrim(grant_reason) AND grant_reason !~ '[[:cntrl:]]'));

-- squawk-ignore require-concurrent-index-creation
CREATE INDEX institution_role_holder_idx ON institution.institution_role (institution_id, user_id, role);

-- Is this role row in force now: confirmed, not revoked and not past its end
-- date? It reads no table: the caller passes a row it may already read.
CREATE FUNCTION institution.role_in_force(r institution.institution_role) RETURNS boolean
LANGUAGE sql STABLE SET search_path = ''
AS $$
  SELECT r.confirmed_at IS NOT NULL AND r.revoked_at IS NULL
     AND (r.expires_at IS NULL OR r.expires_at > pg_catalog.now())
$$;
REVOKE ALL ON FUNCTION institution.role_in_force(institution.institution_role) FROM PUBLIC;

-- Before a role row is written, a lapsed open row of the same person and role
-- is closed at its end date, so that the new row is a new confirmation and
-- ON CONFLICT of the open row finds nothing. It asks about the open row, not
-- the role in force (on the list of 395).
CREATE FUNCTION institution.close_lapsed_role() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  UPDATE institution.institution_role r SET revoked_at = r.expires_at
   WHERE r.institution_id = NEW.institution_id AND r.user_id = NEW.user_id AND r.role = NEW.role
     AND r.revoked_at IS NULL AND r.expires_at <= pg_catalog.now();
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION institution.close_lapsed_role() FROM PUBLIC;
CREATE TRIGGER institution_role_closes_lapsed BEFORE INSERT ON institution.institution_role
  FOR EACH ROW EXECUTE FUNCTION institution.close_lapsed_role();

-- At commit, under the lock of the institution (as check_last_admin): an
-- administrator in force with an end date needs another administrator in
-- force with none, so that the end date cannot leave the institution without
-- one. The last administrator is never given an end date.
CREATE FUNCTION institution.check_durable_admin() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  IF pg_catalog.current_setting('transaction_isolation') NOT IN ('read committed', 'read uncommitted') THEN
    RAISE EXCEPTION 'read committed required' USING ERRCODE = '25000';
  END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
    'institution.institution_admin:' || NEW.institution_id::text, 0));
  IF EXISTS (SELECT 1 FROM institution.institution_role r
             WHERE r.id = NEW.id AND r.role = 'admin' AND institution.role_in_force(r)
               AND r.expires_at IS NOT NULL)
     AND NOT EXISTS (SELECT 1 FROM institution.institution_role r
                     WHERE r.institution_id = NEW.institution_id AND r.role = 'admin'
                       AND institution.role_in_force(r) AND r.expires_at IS NULL) THEN
    RAISE EXCEPTION 'last administrator' USING ERRCODE = 'ZD409';
  END IF;
  RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION institution.check_durable_admin() FROM PUBLIC;
CREATE CONSTRAINT TRIGGER institution_role_keeps_durable_admin AFTER INSERT OR UPDATE ON institution.institution_role
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  WHEN (NEW.role = 'admin' AND NEW.expires_at IS NOT NULL)
  EXECUTE FUNCTION institution.check_durable_admin();

-- app.admin_action_log(): the body of 20261224160000, the in-force check through the predicate.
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

-- app.appoint_registry_clerk(uuid,text): the body of 20261210100000, the in-force check through the predicate.
CREATE OR REPLACE FUNCTION app.appoint_registry_clerk(p_user_id uuid, p_request_ref text) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path = ''
AS $$
DECLARE
  v_institution uuid;
  v_id uuid;
BEGIN
  IF p_user_id IS NULL OR p_request_ref IS NULL OR p_request_ref <> pg_catalog.btrim(p_request_ref)
     OR pg_catalog.char_length(p_request_ref) NOT BETWEEN 1 AND 200 OR p_request_ref ~ '[[:cntrl:]]' THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  SELECT u.institution_id INTO v_institution FROM identity.user_account u WHERE u.id = p_user_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;
  IF EXISTS (SELECT 1 FROM institution.institution_role r
              WHERE r.institution_id = v_institution AND r.user_id = p_user_id AND r.role = 'admin'
                AND institution.role_in_force(r))
     OR EXISTS (SELECT 1 FROM app.registry_clerk c
                 WHERE c.institution_id = v_institution AND c.user_id = p_user_id AND c.revoked_at IS NULL) THEN
    RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
  END IF;
  INSERT INTO app.registry_clerk (institution_id, user_id, appoint_request_ref)
  VALUES (v_institution, p_user_id, p_request_ref)
  RETURNING id INTO v_id;
  RETURN v_id;
END
$$;

-- app.institution_operator_action_log(integer): the body of 20261223180000, the in-force check through the predicate.
CREATE OR REPLACE FUNCTION app.institution_operator_action_log(p_limit integer)
RETURNS TABLE (entry_id uuid, operator_id uuid, action text, institution_id uuid, outcome text,
               occurred_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_user uuid;
  v_institution uuid;
BEGIN
  SELECT a.user_id, a.institution_id INTO v_user, v_institution FROM app.current_actor() a;
  IF v_user IS NULL OR v_institution IS NULL THEN
    RAISE EXCEPTION 'not authenticated' USING ERRCODE = 'ZD401';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM institution.institution_role r
                  WHERE r.institution_id = v_institution AND r.user_id = v_user AND r.role = 'admin'
                    AND institution.role_in_force(r)) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  IF p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 1001 THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  RETURN QUERY
  SELECT l.id, l.operator_id, l.action, l.institution_id, l.outcome,
         pg_catalog.date_trunc('milliseconds', l.occurred_at)
    FROM audit.operator_action_log l
   WHERE l.institution_id = v_institution
   ORDER BY l.occurred_at DESC, l.id
   LIMIT p_limit;
END
$$;

-- app.institution_usage(text,date): the body of 20261222140000, the in-force check through the predicate.
CREATE OR REPLACE FUNCTION app.institution_usage(p_slug text, p_month date)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_actor record;
  v_institution uuid;
  v_today timestamptz := pg_catalog.date_trunc('day', pg_catalog.statement_timestamp(), 'Europe/Zagreb');
  v_current date := (pg_catalog.date_trunc('month', pg_catalog.statement_timestamp() AT TIME ZONE 'Europe/Zagreb'))::date;
  v_from timestamptz;
  v_to timestamptz;
  v_is_current boolean;
  v_seats jsonb;
  v_providers jsonb;
  v_refused bigint;
BEGIN
  SELECT * INTO v_actor FROM app.current_actor();
  IF v_actor.user_id IS NULL OR v_actor.institution_id IS NULL THEN
    RAISE EXCEPTION 'not authenticated' USING ERRCODE = 'ZD401';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM identity.platform_operator o
                  WHERE o.user_id = v_actor.user_id AND o.institution_id = v_actor.institution_id
                    AND o.revoked_at IS NULL AND o.created_at <= pg_catalog.now()) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  p_month := coalesce(p_month, v_current);
  IF p_month < DATE '2000-01-01' OR p_month > v_current
     OR p_month <> (pg_catalog.date_trunc('month', p_month))::date THEN
    RAISE EXCEPTION 'invalid month' USING ERRCODE = 'ZD422';
  END IF;
  SELECT i.id INTO v_institution FROM identity.institution i WHERE i.slug = p_slug;
  IF v_institution IS NULL THEN
    RETURN NULL;
  END IF;

  v_is_current := p_month = v_current;
  v_from := p_month::timestamp AT TIME ZONE 'Europe/Zagreb';
  v_to := least((p_month + interval '1 month')::timestamp AT TIME ZONE 'Europe/Zagreb', v_today);

  IF v_is_current THEN
    WITH held AS (
      SELECT ir.user_id, CASE ir.role WHEN 'admin' THEN 'institution_admin' ELSE ir.role END AS role
        FROM institution.institution_role ir
       WHERE ir.institution_id = v_institution
         AND institution.role_in_force(ir)
      UNION
      SELECT ne.user_id, 'network_engineer'
        FROM identity.network_engineer_appointment ne
       WHERE ne.institution_id = v_institution
         AND ne.revoked_at IS NULL AND ne.appointed_at <= pg_catalog.now()
      UNION
      SELECT m.user_id, 'student'
        FROM institution.course_member m
       WHERE m.institution_id = v_institution AND m.role = 'student' AND m.member_to IS NULL
      UNION
      SELECT a.id, 'student'
        FROM identity.user_account a
       WHERE a.institution_id = v_institution
         AND NOT EXISTS (SELECT 1 FROM institution.institution_role ir
                          WHERE ir.user_id = a.id AND ir.institution_id = v_institution
                            AND institution.role_in_force(ir))
         AND NOT EXISTS (SELECT 1 FROM identity.network_engineer_appointment ne
                          WHERE ne.user_id = a.id AND ne.institution_id = v_institution
                            AND ne.revoked_at IS NULL AND ne.appointed_at <= pg_catalog.now())
    )
    SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
             'role', r.role,
             'allowed', s.seats,
             'occupied', (SELECT count(*) FROM held h WHERE h.role = r.role))
           ORDER BY r.ord)
      INTO v_seats
      FROM (VALUES ('student', 1), ('teacher', 2), ('network_engineer', 3), ('institution_admin', 4)) r (role, ord)
      LEFT JOIN identity.institution_seat s ON s.institution_id = v_institution AND s.role = r.role;
  END IF;

  SELECT coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
           'provider', p.provider_id, 'requests', p.requests, 'costMicro', p.cost_micro)
           ORDER BY p.provider_id), '[]'::jsonb)
    INTO v_providers
    FROM (
      SELECT u.provider_id, count(*) AS requests, coalesce(sum(u.cost_micro), 0) AS cost_micro
        FROM (
          SELECT q.provider_id,
                 CASE l.state WHEN 'settled' THEN l.actual_micro
                              WHEN 'reserved' THEN l.reserved_micro
                              ELSE 0 END AS cost_micro
            FROM assistant.request q
            LEFT JOIN assistant.cost_ledger l ON l.request_id = q.id
           WHERE q.institution_id = v_institution AND q.state <> 'rejected'
             AND q.requested_at >= v_from AND q.requested_at < v_to
          UNION ALL
          SELECT s.provider_id,
                 CASE s.state WHEN 'settled' THEN s.actual_micro
                              WHEN 'reserved' THEN s.reserved_micro
                              ELSE 0 END
            FROM assistant.interview_suggestion_request s
           WHERE s.institution_id = v_institution AND s.provider_id IS NOT NULL
             AND s.requested_at >= v_from AND s.requested_at < v_to
        ) u
       GROUP BY u.provider_id
    ) p;
  SELECT count(*) INTO v_refused
    FROM assistant.request q
   WHERE q.institution_id = v_institution AND q.state = 'rejected'
     AND q.requested_at >= v_from AND q.requested_at < v_to;

  RETURN pg_catalog.jsonb_build_object(
    'asOf', v_to,
    'month', pg_catalog.to_char(p_month, 'YYYY-MM'),
    'seats', v_seats,
    'providers', v_providers,
    'refusedRequests', v_refused,
    'databaseBytes', CASE WHEN v_is_current THEN
      (SELECT coalesce(sum(pg_catalog.pg_total_relation_size(c.oid)), 0)
         FROM pg_catalog.pg_class c WHERE c.relkind IN ('r', 'm')) END,
    'objectBytes', NULL
  );
END
$$;

-- app.institution_work_access(text,uuid,timestamptz,timestamptz,integer,integer): the body of 20261223040000, the in-force check through the predicate.
CREATE OR REPLACE FUNCTION app.institution_work_access(
  p_document_id text, p_person_id uuid, p_from timestamptz, p_to timestamptz, p_limit integer, p_offset integer
)
RETURNS TABLE (
  entry_id uuid, opened_at timestamptz, surface text, reader_role text, reader_id uuid,
  reader_given_name text, reader_family_name text, document_id text, assignment_title text,
  owner_given_name text, owner_family_name text, course_id uuid, course_name text, academic_year text
)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_actor record;
  v_scope record;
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
  IF p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 101
     OR p_offset IS NULL OR p_offset NOT BETWEEN 0 AND 10000000
     OR (p_from IS NOT NULL AND p_to IS NOT NULL AND p_from >= p_to) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  IF p_document_id IS NOT NULL THEN
    IF pg_catalog.length(p_document_id) NOT BETWEEN 1 AND 256
       OR p_document_id ~ '[[:cntrl:]]' OR p_document_id <> pg_catalog.btrim(p_document_id) THEN
      RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
    END IF;
    SELECT * INTO v_scope FROM collaboration.document_scope(p_document_id);
    IF v_scope.institution_id IS DISTINCT FROM v_actor.institution_id THEN
      RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
    END IF;
  END IF;
  IF p_person_id IS NOT NULL THEN
    PERFORM 1 FROM identity.user_account u
     WHERE u.id = p_person_id AND u.institution_id = v_actor.institution_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
    END IF;
  END IF;
  -- The newest first; id breaks a tie, so LIMIT and OFFSET cut one sequence.
  RETURN QUERY
  WITH page AS (
    SELECT l.id, l.opened_at, l.surface, l.reader_role, l.reader_id, l.owner_id, l.document_id,
           l.assignment_id, l.institution_id
      FROM audit.access_log l
     WHERE l.institution_id = v_actor.institution_id
       AND (p_document_id IS NULL OR l.document_id = p_document_id)
       AND (p_person_id IS NULL OR (l.reader_id = p_person_id AND l.reader_role <> 'peer_reviewer'))
       AND (p_from IS NULL OR l.opened_at >= p_from)
       AND (p_to IS NULL OR l.opened_at < p_to)
     ORDER BY l.opened_at DESC, l.id DESC
     LIMIT p_limit OFFSET p_offset
  )
  SELECT p.id, p.opened_at, p.surface, p.reader_role,
         CASE WHEN p.reader_role = 'peer_reviewer' THEN NULL ELSE p.reader_id END,
         CASE WHEN p.reader_role = 'peer_reviewer' THEN NULL ELSE rn.given_name END,
         CASE WHEN p.reader_role = 'peer_reviewer' THEN NULL ELSE rn.family_name END,
         p.document_id, v.title, onm.given_name, onm.family_name, c.id, c.name, c.academic_year
    FROM page p
    JOIN institution.assignment s ON s.id = p.assignment_id AND s.institution_id = p.institution_id
    JOIN institution.course c ON c.id = s.course_id
    LEFT JOIN institution.assignment_version v ON v.assignment_id = s.id AND v.version_no = s.current_version
    LEFT JOIN identity.person_name rn ON rn.user_id = p.reader_id AND rn.institution_id = p.institution_id
    LEFT JOIN identity.person_name onm ON onm.user_id = p.owner_id AND onm.institution_id = p.institution_id
   ORDER BY p.opened_at DESC, p.id DESC;
END
$$;

-- app.lock_student_assignment(uuid): the body of 20261101150000, the in-force check through the predicate.
CREATE OR REPLACE FUNCTION app.lock_student_assignment(p_assignment_id uuid)
RETURNS TABLE (current_version integer, opens_at timestamptz, acknowledged boolean)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_actor record;
  v_assignment institution.assignment%ROWTYPE;
BEGIN
  SELECT * INTO v_actor FROM app.current_actor();
  IF v_actor.user_id IS NULL OR v_actor.institution_id IS NULL THEN
    RETURN;
  END IF;
  SELECT a.* INTO v_assignment FROM institution.assignment a
   WHERE a.id = p_assignment_id AND a.institution_id = v_actor.institution_id
   FOR SHARE;
  IF NOT FOUND THEN
    RETURN;
  END IF;
  IF v_assignment.course_id IS NOT NULL THEN
    PERFORM 1 FROM institution.course_member m
     WHERE m.course_id = v_assignment.course_id AND m.institution_id = v_actor.institution_id
       AND m.user_id = v_actor.user_id AND m.role = 'student' AND m.member_to IS NULL
     FOR SHARE;
  ELSE
    -- Only while the mentor holds the teacher role, confirmed and not revoked
    -- (#916, invariant 3): a mentor without it closes the student's path as
    -- it closes the mentor's lists. The role row is held FOR SHARE with the
    -- mentorship, so revoking the role waits for an acceptance in progress.
    PERFORM 1 FROM institution.mentorship s
      JOIN institution.institution_role r
        ON r.user_id = s.mentor_id AND r.institution_id = s.institution_id AND r.role = 'teacher'
       AND institution.role_in_force(r)
     WHERE s.id = v_assignment.mentorship_id AND s.institution_id = v_actor.institution_id
       AND s.student_id = v_actor.user_id AND s.ended_at IS NULL
     FOR SHARE;
  END IF;
  IF NOT FOUND THEN
    RETURN;
  END IF;
  RETURN QUERY
  SELECT v.version_no, v.opens_at, EXISTS (
           SELECT 1 FROM institution.notice_acknowledgment n
            WHERE n.assignment_id = v.assignment_id AND n.version_no = v.version_no
              AND n.student_id = v_actor.user_id AND n.institution_id = v_actor.institution_id)
    FROM institution.assignment_version v
   WHERE v.assignment_id = v_assignment.id AND v.version_no = v_assignment.current_version;
END
$$;

-- app.my_account(): the body of 20261118200000, the in-force check through the predicate.
CREATE OR REPLACE FUNCTION app.my_account(
  OUT institution_slug text,
  OUT institution_display_name text,
  OUT display_name text,
  OUT roles text[]
)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_user uuid;
  v_institution uuid;
BEGIN
  SELECT a.user_id, a.institution_id INTO v_user, v_institution FROM app.current_actor() a;
  IF v_user IS NULL THEN
    RAISE EXCEPTION 'not authenticated' USING ERRCODE = 'ZD401';
  END IF;
  SELECT i.slug, s.display_name INTO institution_slug, institution_display_name
  FROM identity.institution i
  LEFT JOIN institution.institution_settings s ON s.institution_id = i.id
  WHERE i.id = v_institution;
  SELECT n.given_name || ' ' || n.family_name INTO display_name
  FROM identity.person_name n WHERE n.user_id = v_user AND n.institution_id = v_institution;

  SELECT pg_catalog.array_agg(r.role ORDER BY r.role) INTO roles FROM (
    SELECT CASE ir.role WHEN 'admin' THEN 'institution_admin' ELSE ir.role END AS role
      FROM institution.institution_role ir
     WHERE ir.user_id = v_user AND ir.institution_id = v_institution
       AND institution.role_in_force(ir)
    UNION
    SELECT 'network_engineer' FROM identity.network_engineer_appointment ne
     WHERE ne.user_id = v_user AND ne.institution_id = v_institution
       AND ne.revoked_at IS NULL AND ne.appointed_at <= pg_catalog.now()
    UNION
    SELECT 'student' FROM institution.course_member m
     WHERE m.user_id = v_user AND m.institution_id = v_institution
       AND m.role = 'student' AND m.member_to IS NULL
  ) r;
  roles := coalesce(roles, ARRAY['student']);
END
$$;

-- app.offboard_person(uuid,text): the body of 20261224160000, the in-force check through the predicate.
CREATE OR REPLACE FUNCTION app.offboard_person(p_user_id uuid, p_reason text)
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
     AND r.role = 'admin' AND institution.role_in_force(r)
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

-- app.open_mentorship(uuid,text,text): the body of 20261216130000, the in-force check through the predicate.
CREATE OR REPLACE FUNCTION app.open_mentorship(p_student_id uuid, p_work_type text, p_topic text)
RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  actor record;
  work_rule institution.faculty_work_rule;
  v_mentorship uuid;
  v_assignment uuid;
BEGIN
  SELECT * INTO actor FROM institution.require_actor();
  IF institution.lock_teacher_role(actor.user_id) IS NULL THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  IF p_work_type IS NULL
     OR p_work_type NOT IN ('bachelor_thesis', 'master_thesis', 'specialist_thesis', 'doctoral_thesis')
     OR (p_topic IS NOT NULL AND NOT coalesce(collaboration.is_consultation_text(p_topic, 1, 300), false)) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  IF p_student_id IS NULL OR p_student_id = actor.user_id
     OR NOT EXISTS (SELECT 1 FROM identity.user_account u
                    WHERE u.id = p_student_id AND u.institution_id = actor.institution_id)
     OR EXISTS (SELECT 1 FROM institution.institution_role r
                WHERE r.institution_id = actor.institution_id AND r.user_id = p_student_id
                  AND r.role = 'teacher' AND institution.role_in_force(r)) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  -- The lock of request_mentorship and of an approval: one decision about a
  -- student's kind of work at a time.
  PERFORM pg_advisory_xact_lock(hashtextextended(
    'institution.mentorship_request:' || actor.institution_id || ':' || p_student_id || ':' || p_work_type, 0));
  IF EXISTS (SELECT 1 FROM institution.mentorship m
             WHERE m.institution_id = actor.institution_id AND m.student_id = p_student_id
               AND m.work_type = p_work_type AND m.ended_at IS NULL) THEN
    RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
  END IF;
  SELECT * INTO work_rule FROM institution.faculty_work_rule r
  WHERE r.institution_id = actor.institution_id AND r.work_type = p_work_type
  FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not set up' USING ERRCODE = 'ZD503';
  END IF;

  INSERT INTO institution.mentorship (institution_id, mentor_id, student_id, work_type, confirmed_by)
  VALUES (actor.institution_id, actor.user_id, p_student_id, p_work_type, actor.user_id)
  RETURNING id INTO v_mentorship;
  INSERT INTO institution.mentorship_opening (mentorship_id, institution_id, teacher_id, student_id, topic)
  VALUES (v_mentorship, actor.institution_id, actor.user_id, p_student_id, p_topic);
  INSERT INTO institution.assignment (institution_id, mentorship_id, created_by)
  VALUES (actor.institution_id, v_mentorship, actor.user_id)
  RETURNING id INTO v_assignment;
  INSERT INTO institution.assignment_version (
    assignment_id, version_no, title, instructions, work_type, opens_at, due_at,
    ai_policy, ai_purposes, evidence_profile, import_allowed, created_by
  ) VALUES (
    v_assignment, 1,
    CASE p_work_type
      WHEN 'bachelor_thesis' THEN 'Završni rad'
      WHEN 'master_thesis' THEN 'Diplomski rad'
      WHEN 'specialist_thesis' THEN 'Specijalistički rad'
      WHEN 'doctoral_thesis' THEN 'Doktorski rad'
    END,
    '', p_work_type, now(), now() + interval '365 days',
    work_rule.ai_policy, work_rule.ai_purposes, work_rule.evidence_profile, work_rule.import_allowed, actor.user_id
  );
  INSERT INTO institution.notification (institution_id, recipient_id, kind, event_key, target_id)
  VALUES (actor.institution_id, p_student_id, 'mentorship_opened', 'mentorship_opened:' || v_mentorship, v_mentorship)
  ON CONFLICT (recipient_id, event_key) DO NOTHING;
  RETURN v_mentorship;
END
$$;

-- app.operator_appoint_first_admin(text,text,text): the body of 20261223050000, the in-force check through the predicate.
CREATE OR REPLACE FUNCTION app.operator_appoint_first_admin(p_slug text, p_hr_edu_person_unique_id text,
                                                 p_request_ref text)
RETURNS TABLE (user_id uuid, appointed boolean, operator_id uuid, occurred_at timestamptz)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_operator uuid := identity.infrastructure_operator();
  v_request text := identity.onboarding_request(p_request_ref);
  v_institution uuid := identity.onboarding_institution(p_slug);
  v_user uuid;
BEGIN
  IF p_hr_edu_person_unique_id IS NULL
     OR char_length(p_hr_edu_person_unique_id) NOT BETWEEN 1 AND 255
     OR p_hr_edu_person_unique_id ~ '[[:space:][:cntrl:]]' THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  -- An account of another institution with the same identifier is no account
  -- of this one: 404 either way.
  SELECT u.id INTO v_user FROM identity.user_account u
   WHERE u.institution_id = v_institution AND u.hr_edu_person_unique_id = p_hr_edu_person_unique_id;
  IF v_user IS NULL THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;
  -- The lock of institution.require_admin_request, taken first so the check of
  -- the administrators in office and the appointment see the same rows.
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
    'institution.institution_admin:' || v_institution::text, 0));
  IF EXISTS (SELECT 1 FROM institution.institution_role r
              WHERE r.institution_id = v_institution AND r.user_id = v_user AND r.role = 'admin'
                AND institution.role_in_force(r)) THEN
    RETURN QUERY SELECT v_user, false, v_operator, NULL::timestamptz;
    RETURN;
  END IF;
  IF EXISTS (SELECT 1 FROM institution.institution_role r
              WHERE r.institution_id = v_institution AND r.role = 'admin'
                AND institution.role_in_force(r)) THEN
    RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
  END IF;
  -- The log row first: the trail's policy admits the administrator's row
  -- only beside it.
  INSERT INTO audit.institution_onboarding_event (institution_id, kind, operator_id, request_ref, user_id)
  VALUES (v_institution, 'admin_appointed', v_operator, v_request, v_user);
  IF NOT institution.appoint_institution_admin(v_user, v_request) THEN
    RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
  END IF;
  RETURN QUERY SELECT v_user, true, v_operator, pg_catalog.date_trunc('milliseconds', pg_catalog.now());
END
$$;

-- app.operator_institutions(integer): the body of 20261223050000, the in-force check through the predicate.
CREATE OR REPLACE FUNCTION app.operator_institutions(p_limit integer)
RETURNS TABLE (slug text, display_name text, aai_home_org text, student_seats integer,
               teacher_seats integer, engineer_seats integer, admin_seats integer,
               administrators integer, branded boolean, created_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  PERFORM identity.infrastructure_operator();
  IF p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 1001 THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  RETURN QUERY
  SELECT i.slug, s.display_name, i.aai_home_org,
         coalesce((SELECT st.seats FROM identity.institution_seat st WHERE st.institution_id = i.id AND st.role = 'student'), 0),
         coalesce((SELECT st.seats FROM identity.institution_seat st WHERE st.institution_id = i.id AND st.role = 'teacher'), 0),
         coalesce((SELECT st.seats FROM identity.institution_seat st WHERE st.institution_id = i.id AND st.role = 'network_engineer'), 0),
         coalesce((SELECT st.seats FROM identity.institution_seat st WHERE st.institution_id = i.id AND st.role = 'institution_admin'), 0),
         (SELECT count(*)::integer FROM institution.institution_role r
           WHERE r.institution_id = i.id AND r.role = 'admin'
             AND institution.role_in_force(r)),
         EXISTS (SELECT 1 FROM institution.branding b WHERE b.institution_id = i.id),
         pg_catalog.date_trunc('milliseconds', i.created_at)
    FROM identity.institution i
    LEFT JOIN institution.institution_settings s ON s.institution_id = i.id
   ORDER BY i.slug
   LIMIT p_limit;
END
$$;

-- app.origin_threshold_admin(): the body of 20261213100400, the in-force check through the predicate.
CREATE OR REPLACE FUNCTION app.origin_threshold_admin() RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  actor record;
BEGIN
  SELECT * INTO actor FROM institution.require_actor();
  PERFORM 1 FROM institution.institution_role r
   WHERE r.institution_id = actor.institution_id AND r.user_id = actor.user_id AND r.role = 'admin'
     AND institution.role_in_force(r)
   FOR SHARE OF r;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  RETURN actor.institution_id;
END
$$;

-- app.retention_candidates(): the body of 20261210130400, the in-force check through the predicate.
CREATE OR REPLACE FUNCTION app.retention_candidates()
RETURNS TABLE (class_key text, candidates bigint)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_actor record;
BEGIN
  SELECT * INTO v_actor FROM app.current_actor();
  IF v_actor.user_id IS NULL OR v_actor.institution_id IS NULL THEN
    RAISE EXCEPTION 'not authenticated' USING ERRCODE = 'ZD401';
  END IF;
  -- Only the institution of the session, and only for its administrator.
  IF NOT EXISTS (
       SELECT 1 FROM institution.institution_role r
        WHERE r.institution_id = v_actor.institution_id AND r.user_id = v_actor.user_id
          AND r.role = 'admin' AND institution.role_in_force(r)) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  RETURN QUERY
  WITH e AS (
    SELECT * FROM app.retention_evidence_candidates()
  )
  SELECT 'sessions', (
           SELECT pg_catalog.count(*) FROM identity.session s
            WHERE s.institution_id = v_actor.institution_id
              AND LEAST(s.closed_at, s.expires_at, s.last_seen_at + interval '2 hours')
                  < pg_catalog.now() - interval '30 days')
  UNION ALL
  SELECT 'live-state', (
           SELECT pg_catalog.count(*) FROM collaboration.live_state l
            WHERE l.institution_id = v_actor.institution_id
              AND EXISTS (SELECT 1 FROM e WHERE e.assignment_id = l.assignment_id
                                            AND e.principal_id = l.owner_id))
  UNION ALL
  SELECT 'versions', (SELECT coalesce(sum(e.versions), 0)::bigint FROM e)
  UNION ALL
  SELECT 'change-times', NULL::bigint
  UNION ALL
  SELECT 'access-log', (
           SELECT pg_catalog.count(*) FROM audit.access_log a
            WHERE a.institution_id = v_actor.institution_id);
END
$$;

-- app.student_data_export_actor(): the body of 20261210100000, the in-force check through the predicate.
CREATE OR REPLACE FUNCTION app.student_data_export_actor(OUT user_id uuid, OUT institution_id uuid, OUT is_clerk boolean,
  OUT is_admin boolean)
LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path = ''
AS $$
BEGIN
  SELECT a.user_id, a.institution_id INTO user_id, institution_id FROM institution.require_actor() a;
  is_clerk := EXISTS (SELECT 1 FROM app.registry_clerk c
                       WHERE c.institution_id = student_data_export_actor.institution_id
                         AND c.user_id = student_data_export_actor.user_id AND c.revoked_at IS NULL);
  is_admin := EXISTS (SELECT 1 FROM institution.institution_role r
                       WHERE r.institution_id = student_data_export_actor.institution_id
                         AND r.user_id = student_data_export_actor.user_id AND r.role = 'admin'
                         AND institution.role_in_force(r));
END
$$;

-- app.student_mentor_candidates(): the body of 20261203100000, the in-force check through the predicate.
CREATE OR REPLACE FUNCTION app.student_mentor_candidates()
RETURNS TABLE (teacher_id uuid, given_name text, family_name text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  actor record;
BEGIN
  SELECT * INTO actor FROM institution.require_actor();
  IF institution.actor_has_role('teacher') THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  -- The same conditions as institution.lock_teacher_role, which
  -- request_mentorship checks: a confirmed, unrevoked teacher role here.
  RETURN QUERY
  SELECT u.id, n.given_name, n.family_name
  FROM identity.user_account u
  LEFT JOIN identity.person_name n ON n.institution_id = u.institution_id AND n.user_id = u.id
  WHERE u.institution_id = actor.institution_id AND u.id <> actor.user_id
    AND EXISTS (
      SELECT 1 FROM institution.institution_role r
      WHERE r.institution_id = u.institution_id AND r.user_id = u.id AND r.role = 'teacher'
        AND institution.role_in_force(r)
    )
  ORDER BY n.family_name NULLS LAST, n.given_name NULLS LAST, u.id;
END
$$;

-- collaboration.create_comment_template(text,text): the body of 20261121120000, the in-force check through the predicate.
CREATE OR REPLACE FUNCTION collaboration.create_comment_template(p_body text, p_kind text DEFAULT 'must')
RETURNS TABLE (template_id uuid, created_at timestamptz)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
#variable_conflict use_column
DECLARE
  actor record;
BEGIN
  SELECT * INTO actor FROM institution.require_actor();
  IF NOT EXISTS (
    SELECT 1 FROM institution.institution_role r
     WHERE r.institution_id = actor.institution_id AND r.user_id = actor.user_id AND r.role = 'teacher'
       AND institution.role_in_force(r)
  ) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  IF NOT coalesce(collaboration.is_comment_body(p_body), false)
     OR NOT coalesce(p_kind IN ('must', 'sugg', 'q', 'praise'), false) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('comment_template:' || actor.user_id, 0));
  IF (SELECT count(*) >= 200 FROM collaboration.comment_template t
       WHERE t.author_id = actor.user_id AND t.institution_id = actor.institution_id) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  RETURN QUERY
    INSERT INTO collaboration.comment_template AS t (institution_id, author_id, kind, body)
    VALUES (actor.institution_id, actor.user_id, p_kind, p_body)
    RETURNING t.id, t.created_at;
END
$$;

-- collaboration.create_comment_template(text,text,text): the body of 20261219150000, the in-force check through the predicate.
CREATE OR REPLACE FUNCTION collaboration.create_comment_template(p_body text, p_kind text, p_label text)
RETURNS TABLE (template_id uuid, created_at timestamptz)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
#variable_conflict use_column
DECLARE
  actor record;
BEGIN
  SELECT * INTO actor FROM institution.require_actor();
  IF NOT EXISTS (
    SELECT 1 FROM institution.institution_role r
     WHERE r.institution_id = actor.institution_id AND r.user_id = actor.user_id AND r.role = 'teacher'
       AND institution.role_in_force(r)
  ) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  IF NOT coalesce(collaboration.is_comment_body(p_body), false)
     OR NOT coalesce(p_kind IN ('must', 'sugg', 'q', 'praise'), false)
     OR NOT coalesce(p_label IS NULL OR (char_length(p_label) BETWEEN 1 AND 40
                                         AND p_label !~ '[[:cntrl:]]' AND btrim(p_label) <> ''), false) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('comment_template:' || actor.user_id, 0));
  IF (SELECT count(*) >= 200 FROM collaboration.comment_template t
       WHERE t.author_id = actor.user_id AND t.institution_id = actor.institution_id) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  RETURN QUERY
    INSERT INTO collaboration.comment_template AS t (institution_id, author_id, kind, body, label)
    VALUES (actor.institution_id, actor.user_id, p_kind, p_body, p_label)
    RETURNING t.id, t.created_at;
END
$$;

-- collaboration.post_assessment_objection(text,uuid,text,text,uuid): the body of 20261223210000, the in-force check through the predicate.
CREATE OR REPLACE FUNCTION collaboration.post_assessment_objection(
  p_document_id text, p_publication_id uuid, p_body text, p_criterion_id text, p_node_id uuid
) RETURNS TABLE (id uuid, publication_id uuid, criterion_id text, node_id uuid, body text,
                 state text, answer text, corrected_publication_id uuid, created_at timestamptz,
                 answered_at timestamptz)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
#variable_conflict use_column
DECLARE
  v_scope record;
  v_latest record;
  v_id uuid;
BEGIN
  SELECT * INTO v_scope FROM collaboration.objection_owner_scope(p_document_id);
  IF p_publication_id IS NULL OR NOT coalesce(collaboration.is_comment_body(p_body), false)
     OR (p_criterion_id IS NOT NULL AND p_criterion_id !~ '^[a-z0-9][a-z0-9_-]{0,31}$') THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  -- One objection of a work at a time, so "none open" and the bound hold when it is written.
  PERFORM pg_advisory_xact_lock(
    hashtextextended('collaboration.assessment_objection:' || v_scope.institution_id || ':' || p_document_id, 0));

  SELECT * INTO v_latest
    FROM collaboration.latest_assessment_publication(p_document_id, v_scope.institution_id) l
   WHERE l.owner_id = v_scope.owner_id AND l.assignment_id = v_scope.assignment_id;
  -- Nothing published yet: there is nothing of the student's to object to.
  IF NOT FOUND THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  IF v_latest.id IS DISTINCT FROM p_publication_id THEN
    RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
  END IF;
  IF statement_timestamp() > collaboration.assessment_objection_until(v_scope.institution_id,
                                                                      v_latest.published_at) THEN
    RAISE EXCEPTION 'not open' USING ERRCODE = 'ZD410';
  END IF;
  IF p_criterion_id IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM jsonb_array_elements(v_latest.selected_levels) AS e(level_entry)
        WHERE e.level_entry ->> 'criterionId' = p_criterion_id) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  IF EXISTS (
       SELECT 1 FROM collaboration.assessment_objection o
        WHERE o.document_id = p_document_id AND o.institution_id = v_scope.institution_id
          AND NOT EXISTS (SELECT 1 FROM collaboration.assessment_objection_answer a
                           WHERE a.objection_id = o.id AND a.institution_id = o.institution_id)) THEN
    RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
  END IF;
  IF (SELECT count(*) FROM collaboration.assessment_objection o
       WHERE o.document_id = p_document_id AND o.institution_id = v_scope.institution_id) >= 20 THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;

  INSERT INTO collaboration.assessment_objection AS o
    (institution_id, document_id, assignment_id, owner_id, publication_id, criterion_id, node_id, body)
  VALUES (v_scope.institution_id, p_document_id, v_scope.assignment_id, v_scope.owner_id,
          v_latest.id, p_criterion_id, p_node_id, p_body)
  RETURNING o.id INTO v_id;

  BEGIN
    INSERT INTO institution.notification (institution_id, recipient_id, kind, event_key, target_id)
    SELECT v_scope.institution_id, t.user_id, 'assessment_objection', 'assessment_objection:' || v_id, v_id
      FROM (SELECT w.user_id FROM institution.work_teachers(v_scope.assignment_id, v_scope.owner_id,
                                                            v_scope.owner_id) w
            UNION
            -- The open teachers of the student's open seminar group in the course of the work,
            -- with a confirmed, unrevoked teacher role: they publish and answer too.
            SELECT gt.user_id
              FROM institution.assignment a
              JOIN institution.seminar_group_member gm
                ON gm.course_id = a.course_id AND gm.institution_id = a.institution_id
               AND gm.user_id = v_scope.owner_id AND gm.valid_to IS NULL
              JOIN institution.seminar_group_teacher gt
                ON gt.group_id = gm.group_id AND gt.course_id = gm.course_id
               AND gt.institution_id = gm.institution_id AND gt.valid_to IS NULL
              JOIN institution.institution_role r
                ON r.user_id = gt.user_id AND r.institution_id = gt.institution_id
               AND r.role = 'teacher' AND institution.role_in_force(r)
             WHERE a.id = v_scope.assignment_id AND a.institution_id = v_scope.institution_id) t
     WHERE t.user_id <> v_scope.owner_id
    ON CONFLICT (recipient_id, event_key) DO NOTHING;
  EXCEPTION WHEN OTHERS THEN
    -- No input in the message: the objection stands without the teachers' notice.
    RAISE WARNING 'assessment_objection notification not written';
  END;

  RETURN QUERY SELECT * FROM collaboration.own_assessment_objection_rows(
    p_document_id, v_scope.institution_id, v_scope.owner_id, v_id);
END
$$;

-- identity.infrastructure_eligible(uuid,uuid): the body of 20261221910000, the in-force check through the predicate.
CREATE OR REPLACE FUNCTION identity.infrastructure_eligible(p_user_id uuid, p_home uuid)
RETURNS boolean
LANGUAGE sql STABLE SET search_path = ''
AS $$
  SELECT EXISTS (SELECT 1 FROM identity.network_engineer_appointment n
                  WHERE n.user_id = p_user_id AND n.institution_id = p_home
                    AND n.revoked_at IS NULL AND n.appointed_at <= pg_catalog.now())
      OR EXISTS (SELECT 1 FROM institution.institution_role r
                  WHERE r.user_id = p_user_id AND r.institution_id = p_home
                    AND r.role = 'admin' AND institution.role_in_force(r))
$$;

-- identity.live_session_rows(boolean): the body of 20261221460000, the in-force check through the predicate.
CREATE OR REPLACE FUNCTION identity.live_session_rows(p_all boolean)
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
                           AND r.role = 'admin' AND institution.role_in_force(r))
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
                           AND r.role = 'teacher' AND institution.role_in_force(r))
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

-- identity.mentor_workload_rows(): the body of 20261222210000, the in-force check through the predicate.
CREATE OR REPLACE FUNCTION identity.mentor_workload_rows()
RETURNS TABLE (mentor_id uuid, given_name text, family_name text, mentees integer, awaiting_review integer)
LANGUAGE sql STABLE SET search_path = ''
AS $$
  WITH scope AS (
    SELECT a.institution_id FROM app.current_actor() a
  ), open_mentorship AS (
    SELECT m.id, m.mentor_id, m.student_id
      FROM institution.mentorship m
     WHERE m.institution_id = (SELECT scope.institution_id FROM scope) AND m.ended_at IS NULL
  ), mentor AS (
    SELECT u.id
      FROM identity.user_account u
     WHERE u.institution_id = (SELECT scope.institution_id FROM scope)
       AND (EXISTS (SELECT 1 FROM institution.institution_role r
                     WHERE r.institution_id = u.institution_id AND r.user_id = u.id AND r.role = 'teacher'
                       AND institution.role_in_force(r))
            OR EXISTS (SELECT 1 FROM open_mentorship o WHERE o.mentor_id = u.id))
  ), waiting AS (
    SELECT o.mentor_id, pg_catalog.count(*) AS n
      FROM open_mentorship o
      JOIN institution.assignment a
        ON a.mentorship_id = o.id AND a.institution_id = (SELECT scope.institution_id FROM scope)
      JOIN app.mentor_workload_submissions() s
        ON s.assignment_id = a.id AND s.principal_id = o.student_id
     WHERE NOT EXISTS (
       SELECT 1 FROM collaboration.work_review w
        WHERE w.teacher_id = o.mentor_id AND w.assignment_id = a.id AND w.owner_id = o.student_id
          AND w.institution_id = (SELECT scope.institution_id FROM scope)
          AND w.reviewed_revision >= s.revision)
     GROUP BY o.mentor_id
  )
  SELECT x.id, n.given_name, n.family_name,
         (SELECT pg_catalog.count(DISTINCT o.student_id) FROM open_mentorship o WHERE o.mentor_id = x.id)::integer,
         COALESCE((SELECT w.n FROM waiting w WHERE w.mentor_id = x.id), 0)::integer
    FROM mentor x
    LEFT JOIN identity.person_name n
      ON n.user_id = x.id AND n.institution_id = (SELECT scope.institution_id FROM scope)
   ORDER BY n.family_name NULLS LAST, n.given_name NULLS LAST, x.id
$$;

-- identity.network_tool_actor(): the body of 20261221820000, the in-force check through the predicate.
CREATE OR REPLACE FUNCTION identity.network_tool_actor(OUT user_id uuid, OUT institution_id uuid, OUT role text)
LANGUAGE plpgsql STABLE SET search_path = ''
AS $$
BEGIN
  SELECT a.user_id, a.institution_id INTO user_id, institution_id FROM app.current_actor() a;
  IF user_id IS NULL OR institution_id IS NULL THEN
    RAISE EXCEPTION 'not authenticated' USING ERRCODE = 'ZD401';
  END IF;
  IF EXISTS (SELECT 1 FROM institution.institution_role r
              WHERE r.user_id = network_tool_actor.user_id
                AND r.institution_id = network_tool_actor.institution_id
                AND r.role = 'admin' AND institution.role_in_force(r)) THEN
    role := 'institution_admin';
  ELSIF EXISTS (SELECT 1 FROM identity.network_engineer_appointment n
                 WHERE n.user_id = network_tool_actor.user_id
                   AND n.institution_id = network_tool_actor.institution_id
                   AND n.revoked_at IS NULL AND n.appointed_at <= pg_catalog.now()) THEN
    role := 'network_engineer';
  ELSE
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
END
$$;

-- identity.problem_report_reader(): the body of 20261215100000, the in-force check through the predicate.
CREATE OR REPLACE FUNCTION identity.problem_report_reader(
  OUT user_id uuid, OUT institution_id uuid, OUT is_admin boolean, OUT is_engineer boolean, OUT is_teacher boolean)
LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path = ''
AS $$
BEGIN
  SELECT a.user_id, a.institution_id INTO user_id, institution_id FROM app.current_actor() a;
  IF user_id IS NULL OR institution_id IS NULL THEN
    RAISE EXCEPTION 'not authenticated' USING ERRCODE = 'ZD401';
  END IF;
  is_admin := EXISTS (SELECT 1 FROM institution.institution_role r
                       WHERE r.institution_id = problem_report_reader.institution_id
                         AND r.user_id = problem_report_reader.user_id AND r.role = 'admin'
                         AND institution.role_in_force(r));
  is_engineer := EXISTS (SELECT 1 FROM identity.network_engineer_appointment n
                          WHERE n.institution_id = problem_report_reader.institution_id
                            AND n.user_id = problem_report_reader.user_id AND n.revoked_at IS NULL);
  is_teacher := EXISTS (SELECT 1 FROM institution.institution_role r
                         WHERE r.institution_id = problem_report_reader.institution_id
                           AND r.user_id = problem_report_reader.user_id AND r.role = 'teacher'
                           AND institution.role_in_force(r));
END
$$;

-- identity.usage_account_role(uuid): the body of 20261222150000, the in-force check through the predicate.
CREATE OR REPLACE FUNCTION identity.usage_account_role(p_user uuid) RETURNS text
LANGUAGE sql STABLE SET search_path = ''
AS $$
  SELECT CASE
           WHEN EXISTS (SELECT 1 FROM institution.institution_role r
                         WHERE r.user_id = p_user AND r.institution_id = u.institution_id
                           AND r.role = 'admin' AND institution.role_in_force(r))
             THEN 'institution_admin'
           WHEN EXISTS (SELECT 1 FROM identity.network_engineer_appointment n
                         WHERE n.user_id = p_user AND n.institution_id = u.institution_id
                           AND n.revoked_at IS NULL AND n.appointed_at <= pg_catalog.now())
             THEN 'network_engineer'
           WHEN EXISTS (SELECT 1 FROM institution.mentorship m
                         WHERE m.mentor_id = p_user AND m.institution_id = u.institution_id
                           AND m.ended_at IS NULL)
             THEN 'mentor'
           WHEN EXISTS (SELECT 1 FROM institution.institution_role r
                         WHERE r.user_id = p_user AND r.institution_id = u.institution_id
                           AND r.role = 'teacher' AND institution.role_in_force(r))
             THEN 'teacher'
           WHEN EXISTS (SELECT 1 FROM identity.student_affiliation a
                         WHERE a.user_id = p_user AND a.institution_id = u.institution_id)
             THEN 'student'
           ELSE 'none'
         END
    FROM identity.user_account u
   WHERE u.id = p_user
$$;

-- institution.actor_group_access(uuid): the body of 20261119170000, the in-force check through the predicate.
CREATE OR REPLACE FUNCTION institution.actor_group_access(p_course_id uuid) RETURNS text
LANGUAGE sql STABLE SET search_path = ''
AS $$
  SELECT CASE
    WHEN institution.actor_course_role(p_course_id) = 'teacher' THEN 'teacher'
    WHEN EXISTS (
      SELECT 1 FROM institution.course c
        JOIN institution.institution_role r ON r.institution_id = c.institution_id
       WHERE c.id = p_course_id AND c.institution_id = a.institution_id
         AND r.user_id = a.user_id AND r.role = 'admin'
         AND institution.role_in_force(r)
    ) THEN 'admin'
    WHEN institution.is_course_team_member(a.user_id, p_course_id) THEN 'collaborator'
  END
  FROM app.current_actor() a
$$;

-- institution.actor_group_student(uuid,uuid): the body of 20261126100300, the in-force check through the predicate.
CREATE OR REPLACE FUNCTION institution.actor_group_student(p_course_id uuid, p_student_id uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1
      FROM app.current_actor() a
      JOIN institution.institution_role r ON r.user_id = a.user_id AND r.institution_id = a.institution_id
       AND r.role = 'teacher' AND institution.role_in_force(r)
      JOIN institution.seminar_group_teacher t ON t.user_id = a.user_id AND t.institution_id = a.institution_id
       AND t.course_id = p_course_id AND t.valid_to IS NULL
      JOIN institution.seminar_group_member g ON g.group_id = t.group_id AND g.institution_id = t.institution_id
       AND g.user_id = p_student_id AND g.valid_to IS NULL
      JOIN institution.course_member m ON m.course_id = p_course_id AND m.institution_id = a.institution_id
       AND m.user_id = p_student_id AND m.role = 'student' AND m.member_to IS NULL
     WHERE p_student_id IS DISTINCT FROM a.user_id
       AND NOT EXISTS (
         SELECT 1 FROM institution.course_assistant x
          WHERE x.course_id = t.course_id AND x.institution_id = t.institution_id
            AND x.user_id = a.user_id AND x.revoked_at IS NOT NULL
       )
  )
$$;

-- institution.actor_has_role(text): the body of 20261010180000, the in-force check through the predicate.
CREATE OR REPLACE FUNCTION institution.actor_has_role(p_role text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM app.current_actor() a
    JOIN institution.institution_role r ON r.user_id = a.user_id AND r.institution_id = a.institution_id
    WHERE r.role = p_role AND institution.role_in_force(r)
  )
$$;

-- institution.admin_appoint_admin(uuid): the body of 20261116150000, the in-force check through the predicate.
CREATE OR REPLACE FUNCTION institution.admin_appoint_admin(p_user_id uuid) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  actor record;
  v_written integer;
BEGIN
  IF pg_catalog.current_setting('transaction_isolation') NOT IN ('read committed', 'read uncommitted') THEN
    RAISE EXCEPTION 'read committed required' USING ERRCODE = '25000';
  END IF;
  SELECT * INTO actor FROM institution.require_actor();
  -- Only an administrator takes the institution's lock, so no other caller
  -- can hold up the operator; the office is read again under the lock.
  IF NOT institution.actor_has_role('admin') THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  -- The operator procedure's lock first; the statements below then see every
  -- revocation committed before it.
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
    'institution.institution_admin:' || actor.institution_id::text, 0));
  PERFORM 1 FROM institution.institution_role r
   WHERE r.institution_id = actor.institution_id AND r.user_id = actor.user_id
     AND r.role = 'admin' AND institution.role_in_force(r)
   FOR SHARE;
  IF NOT FOUND
     OR p_user_id IS NULL
     OR p_user_id = actor.user_id
     OR NOT EXISTS (
       SELECT 1 FROM identity.user_account u
       WHERE u.id = p_user_id AND u.institution_id = actor.institution_id
       FOR SHARE
     ) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  UPDATE institution.institution_role r SET revoked_at = now()
   WHERE r.institution_id = actor.institution_id AND r.user_id = p_user_id AND r.role = 'admin'
     AND r.confirmed_at IS NULL AND r.revoked_at IS NULL
     AND (EXISTS (SELECT 1 FROM audit.teacher_role_event e WHERE e.role_id = r.id AND e.kind = 'confirmed')
          OR EXISTS (SELECT 1 FROM audit.institution_admin_event e WHERE e.role_id = r.id));
  WITH appointed AS (
    INSERT INTO institution.institution_role AS r (institution_id, user_id, role, confirmed_by, confirmed_at)
    VALUES (actor.institution_id, p_user_id, 'admin', actor.user_id, now())
    ON CONFLICT (institution_id, user_id, role) WHERE revoked_at IS NULL
    DO UPDATE SET confirmed_by = EXCLUDED.confirmed_by, confirmed_at = EXCLUDED.confirmed_at
    WHERE r.confirmed_at IS NULL
    RETURNING r.id, r.institution_id, r.user_id, r.role, r.confirmed_at
  )
  INSERT INTO audit.institution_admin_event (institution_id, role_id, admin_id, role, kind, actor_id, occurred_at)
  SELECT appointed.institution_id, appointed.id, appointed.user_id, appointed.role, 'appointed', actor.user_id,
         appointed.confirmed_at
  FROM appointed;
  GET DIAGNOSTICS v_written = ROW_COUNT;
  RETURN v_written > 0;
END
$$;

-- institution.admin_create_course(text,text,text,uuid): the body of 20261119150000, the in-force check through the predicate.
CREATE OR REPLACE FUNCTION institution.admin_create_course(
  p_name text, p_academic_year text, p_ai_policy text, p_holder_id uuid
) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  actor record;
  v_course uuid;
  v_ai_policy text;
  v_holder uuid;
BEGIN
  SELECT * INTO actor FROM institution.require_actor();
  -- The administrator role row FOR SHARE until the end, as hand_over_course
  -- (20261111233000): a revocation waits for this transaction, and one that
  -- committed first, even while this call waited for the row, leaves no row.
  PERFORM 1 FROM institution.institution_role r
   WHERE r.institution_id = actor.institution_id AND r.user_id = actor.user_id AND r.role = 'admin'
     AND institution.role_in_force(r)
   FOR SHARE OF r;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  -- Checked here, before the table constraints, whose errors quote the row.
  IF NOT coalesce(
       institution.is_plain_label(p_name)
       AND p_ai_policy IN ('prohibited', 'partially_allowed', 'encouraged')
       AND CASE WHEN p_academic_year ~ '^[0-9]{4}/[0-9]{4}$'
                THEN right(p_academic_year, 4)::integer = left(p_academic_year, 4)::integer + 1
                ELSE false END,
       false)
     -- A confirmed, unrevoked teacher of the caller's institution, held FOR
     -- SHARE so the role cannot be revoked until this commits.
     OR institution.lock_teacher_role(p_holder_id) IS NULL THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;

  INSERT INTO institution.course (institution_id, name, academic_year, ai_policy, created_by)
  VALUES (actor.institution_id, p_name, p_academic_year, p_ai_policy, actor.user_id)
  ON CONFLICT (institution_id, created_by, academic_year, name) DO NOTHING
  RETURNING id INTO v_course;
  IF v_course IS NULL THEN
    SELECT c.id, c.ai_policy INTO v_course, v_ai_policy
      FROM institution.course c
     WHERE c.institution_id = actor.institution_id AND c.created_by = actor.user_id
       AND c.academic_year = p_academic_year AND c.name = p_name;
    SELECT h.user_id INTO v_holder FROM institution.course_holder h
     WHERE h.course_id = v_course AND h.valid_to IS NULL;
    IF v_ai_policy <> p_ai_policy OR v_holder IS DISTINCT FROM p_holder_id THEN
      RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
    END IF;
    RETURN v_course;
  END IF;
  INSERT INTO institution.course_member (course_id, institution_id, user_id, role)
  VALUES (v_course, actor.institution_id, p_holder_id, 'teacher');
  INSERT INTO institution.course_holder (course_id, institution_id, user_id, assigned_by)
  VALUES (v_course, actor.institution_id, p_holder_id, actor.user_id);
  RETURN v_course;
END
$$;

-- institution.admin_teacher_courses(): the body of 20261221280000, the in-force check through the predicate.
CREATE OR REPLACE FUNCTION institution.admin_teacher_courses()
RETURNS TABLE (
  course_id uuid, course_name text, academic_year text, ai_policy text, opened_by uuid,
  opened_at timestamptz, state text, resolved_at timestamptz, merged_into uuid, similar_course_id uuid
)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  actor record;
BEGIN
  SELECT * INTO actor FROM institution.require_actor();
  IF NOT EXISTS (SELECT 1 FROM institution.institution_role r
                  WHERE r.institution_id = actor.institution_id AND r.user_id = actor.user_id
                    AND r.role = 'admin' AND institution.role_in_force(r)) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  RETURN QUERY
  SELECT c.id, c.name, c.academic_year, c.ai_policy, o.actor_id, o.occurred_at,
         coalesce(r.kind, 'pending'), r.occurred_at, r.target_course_id,
         CASE WHEN r.kind IS NULL THEN (
           SELECT s.id FROM institution.course s
            WHERE s.institution_id = c.institution_id AND s.academic_year = c.academic_year
              AND s.id <> c.id AND institution.course_label_key(s.name) = institution.course_label_key(c.name)
              AND NOT EXISTS (SELECT 1 FROM audit.teacher_course_event e WHERE e.course_id = s.id)
            ORDER BY s.created_at, s.id LIMIT 1)
         END
    FROM audit.teacher_course_event o
    JOIN institution.course c ON c.id = o.course_id AND c.institution_id = o.institution_id
    LEFT JOIN audit.teacher_course_event r ON r.course_id = o.course_id AND r.kind <> 'opened'
   WHERE o.institution_id = actor.institution_id AND o.kind = 'opened'
   ORDER BY o.occurred_at DESC, c.id;
END
$$;

-- institution.admin_year_opening_preview(text): the body of 20261222100000, the in-force check through the predicate.
CREATE OR REPLACE FUNCTION institution.admin_year_opening_preview(p_academic_year text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  actor record;
  v_source text;
  v_key text;
  v_courses jsonb;
  v_count bigint;
BEGIN
  SELECT * INTO actor FROM institution.require_actor();
  IF NOT EXISTS (
    SELECT 1 FROM institution.institution_role r
     WHERE r.institution_id = actor.institution_id AND r.user_id = actor.user_id AND r.role = 'admin'
       AND institution.role_in_force(r)) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  IF NOT coalesce(
       CASE WHEN p_academic_year ~ '^[0-9]{4}/[0-9]{4}$'
            THEN right(p_academic_year, 4)::integer = left(p_academic_year, 4)::integer + 1
                 AND left(p_academic_year, 4)::integer >= 2000
            ELSE false END,
       false) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  v_source := (left(p_academic_year, 4)::integer - 1)::text || '/' || left(p_academic_year, 4);

  PERFORM pg_advisory_xact_lock(hashtextextended(
    'institution.year_opening:' || actor.institution_id || ':' || p_academic_year, 0));
  FOR v_key IN
    SELECT DISTINCT institution.course_label_key(c.name) AS k
      FROM institution.course c
     WHERE c.institution_id = actor.institution_id AND c.academic_year = v_source
     ORDER BY k
  LOOP
    PERFORM pg_advisory_xact_lock(hashtextextended(
      'institution.teacher_open_course:' || actor.institution_id || ':' || p_academic_year || ':' || v_key, 0));
  END LOOP;

  WITH src AS (
    SELECT c.id, c.name, c.ai_policy, c.created_at,
           institution.course_label_key(c.name) AS k,
           h.user_id AS holder_id,
           (h.user_id IS NOT NULL AND EXISTS (
              SELECT 1 FROM institution.institution_role r
               WHERE r.institution_id = actor.institution_id AND r.user_id = h.user_id AND r.role = 'teacher'
                 AND institution.role_in_force(r))) AS holder_ok,
           coalesce((SELECT jsonb_agg(g.name ORDER BY g.name) FROM institution.seminar_group g
                      WHERE g.course_id = c.id AND g.institution_id = actor.institution_id), '[]'::jsonb) AS groups
      FROM institution.course c
      LEFT JOIN institution.course_holder h
        ON h.course_id = c.id AND h.institution_id = actor.institution_id AND h.valid_to IS NULL
     WHERE c.institution_id = actor.institution_id AND c.academic_year = v_source
       AND NOT EXISTS (SELECT 1 FROM audit.teacher_course_event e
                        WHERE e.course_id = c.id AND e.institution_id = actor.institution_id AND e.kind = 'merged')
  ), ranked AS (
    SELECT s.*, row_number() OVER (PARTITION BY s.k ORDER BY s.created_at, s.id) AS rn,
           (SELECT t.id FROM institution.course t
             WHERE t.institution_id = actor.institution_id AND t.academic_year = p_academic_year
               AND institution.course_label_key(t.name) = s.k
               AND NOT EXISTS (SELECT 1 FROM audit.teacher_course_event e
                                WHERE e.course_id = t.id AND e.institution_id = actor.institution_id
                                  AND e.kind = 'merged')
             ORDER BY t.created_at, t.id
             LIMIT 1) AS existing_id
      FROM src s
  )
  SELECT coalesce(jsonb_agg(jsonb_build_object(
           'sourceCourseId', r.id, 'name', r.name, 'aiPolicy', r.ai_policy, 'holderId', r.holder_id,
           'groups', r.groups,
           'action', CASE WHEN r.existing_id IS NOT NULL THEN 'exists'
                          WHEN r.rn > 1 THEN 'same_name'
                          WHEN NOT r.holder_ok THEN 'no_holder'
                          ELSE 'create' END,
           'courseId', r.existing_id) ORDER BY r.k, r.created_at, r.id), '[]'::jsonb),
         count(*)
    INTO v_courses, v_count
    FROM ranked r;
  IF v_count > 1000 OR EXISTS (SELECT 1 FROM jsonb_array_elements(v_courses) AS x
                                 WHERE jsonb_array_length(x -> 'groups') > 200) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;

  RETURN jsonb_build_object(
    'academicYear', p_academic_year,
    'sourceYear', v_source,
    'courses', v_courses,
    'settings', jsonb_build_object(
      'facultyRules', coalesce((
        SELECT jsonb_agg(jsonb_build_object('workType', v.work_type, 'version', v.version) ORDER BY v.work_type)
          FROM (SELECT f.work_type, max(f.version_no) AS version FROM institution.faculty_rule_version f
                 WHERE f.institution_id = actor.institution_id GROUP BY f.work_type) v), '[]'::jsonb),
      'milestoneTemplate', (SELECT max(m.version) FROM institution.milestone_template_version m
                             WHERE m.institution_id = actor.institution_id),
      'workTemplates', coalesce((
        SELECT jsonb_agg(jsonb_build_object('workType', v.work_type, 'version', v.version) ORDER BY v.work_type)
          FROM (SELECT w.work_type, max(w.version) AS version FROM institution.work_template_version w
                 WHERE w.institution_id = actor.institution_id GROUP BY w.work_type) v), '[]'::jsonb)));
END
$$;

-- institution.assignment_rubric_role(uuid): the body of 20261223600000, the in-force check through the predicate.
CREATE OR REPLACE FUNCTION institution.assignment_rubric_role(p_assignment_id uuid) RETURNS text
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_actor record;
  v_assignment institution.assignment%ROWTYPE;
BEGIN
  SELECT a.user_id, a.institution_id INTO v_actor FROM app.current_actor() a;
  IF v_actor.user_id IS NULL THEN
    RETURN NULL;
  END IF;
  SELECT a.* INTO v_assignment FROM institution.assignment a
   WHERE a.id = p_assignment_id AND a.institution_id = v_actor.institution_id;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  IF v_assignment.course_id IS NOT NULL THEN
    IF EXISTS (SELECT 1 FROM institution.course_member m
                WHERE m.course_id = v_assignment.course_id AND m.institution_id = v_actor.institution_id
                  AND m.user_id = v_actor.user_id AND m.role = 'teacher' AND m.member_to IS NULL)
       AND EXISTS (SELECT 1 FROM institution.institution_role r
                    WHERE r.institution_id = v_actor.institution_id AND r.user_id = v_actor.user_id
                      AND r.role = 'teacher' AND institution.role_in_force(r)) THEN
      RETURN 'teacher';
    END IF;
    IF EXISTS (SELECT 1 FROM institution.course_member m
                WHERE m.course_id = v_assignment.course_id AND m.institution_id = v_actor.institution_id
                  AND m.user_id = v_actor.user_id AND m.role = 'student' AND m.member_to IS NULL) THEN
      RETURN 'student';
    END IF;
  ELSE
    IF EXISTS (SELECT 1 FROM institution.mentorship s
                WHERE s.id = v_assignment.mentorship_id AND s.institution_id = v_actor.institution_id
                  AND (s.mentor_id = v_actor.user_id OR institution.live_substitute(s.id, v_actor.user_id))
                  AND s.ended_at IS NULL)
       AND EXISTS (SELECT 1 FROM institution.institution_role r
                    WHERE r.institution_id = v_actor.institution_id AND r.user_id = v_actor.user_id
                      AND r.role = 'teacher' AND institution.role_in_force(r)) THEN
      RETURN 'teacher';
    END IF;
    IF EXISTS (SELECT 1 FROM institution.mentorship s
                WHERE s.id = v_assignment.mentorship_id AND s.institution_id = v_actor.institution_id
                  AND s.student_id = v_actor.user_id AND s.ended_at IS NULL) THEN
      RETURN 'student';
    END IF;
  END IF;
  RETURN NULL;
END
$$;

-- institution.calendar_feed_events(bytea): the body of 20261223000000, the in-force check through the predicate.
CREATE OR REPLACE FUNCTION institution.calendar_feed_events(p_token_sha256 bytea) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
#variable_conflict use_column
DECLARE
  v_user uuid;
  v_institution uuid;
  v_since timestamptz := pg_catalog.statement_timestamp() - interval '90 days';
BEGIN
  IF p_token_sha256 IS NULL OR pg_catalog.octet_length(p_token_sha256) <> 32 THEN
    RETURN NULL;
  END IF;
  SELECT f.user_id, f.institution_id INTO v_user, v_institution
    FROM institution.student_calendar_feed f
   WHERE f.token_sha256 = p_token_sha256;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  RETURN (
    WITH student_work AS (
      SELECT a.id AS w_id, c.name AS w_course_name, v.title AS w_title,
             institution.effective_due_at(a.id, v_user) AS w_due
        FROM institution.course_member m
        JOIN institution.course c ON c.id = m.course_id AND c.institution_id = v_institution
        JOIN institution.assignment a ON a.course_id = c.id AND a.institution_id = v_institution
        JOIN institution.assignment_version v ON v.assignment_id = a.id AND v.version_no = a.current_version
       WHERE m.user_id = v_user AND m.institution_id = v_institution
         AND m.role = 'student' AND m.member_to IS NULL
      UNION ALL
      SELECT a.id, NULL::text, v.title, institution.effective_due_at(a.id, v_user)
        FROM institution.mentorship s
        JOIN institution.institution_role r
          ON r.user_id = s.mentor_id AND r.institution_id = s.institution_id AND r.role = 'teacher'
         AND institution.role_in_force(r)
        JOIN institution.assignment a
          ON a.mentorship_id = s.id AND a.institution_id = v_institution AND a.course_id IS NULL
        JOIN institution.assignment_version v ON v.assignment_id = a.id AND v.version_no = a.current_version
       WHERE s.student_id = v_user AND s.institution_id = v_institution AND s.ended_at IS NULL
    ), newest AS (
      SELECT w.w_id, w.w_course_name, w.w_title, w.w_due
        FROM student_work w
       WHERE w.w_due >= v_since
       ORDER BY w.w_due, w.w_id
       LIMIT 500
    )
    SELECT pg_catalog.jsonb_build_object('events', COALESCE(
      pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object('assignmentId', n.w_id, 'courseName', n.w_course_name,
                                      'title', n.w_title, 'dueAt', n.w_due)
        ORDER BY n.w_due, n.w_id),
      '[]'::pg_catalog.jsonb))
      FROM newest n
  );
END
$$;

-- institution.can(text,text): the body of 20261223600000, the in-force check through the predicate.
CREATE OR REPLACE FUNCTION institution.can(p_action text, p_document_id text) RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_user uuid;
  v_institution uuid;
  v_scope record;
  v_confirmed boolean;
  v_relation text;
  v_teacher boolean;
  v_owner boolean;
  v_team uuid;
BEGIN
  IF p_action IS NULL OR p_action NOT IN ('read', 'comment', 'open_fast_path', 'write', 'propose') THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;

  SELECT a.user_id, a.institution_id INTO v_user, v_institution FROM app.current_actor() a;
  IF v_user IS NULL OR p_document_id IS NULL THEN
    RETURN false;
  END IF;

  SELECT s.institution_id, s.assignment_id, s.principal_id INTO v_scope
  FROM collaboration.document_scope(p_document_id) s;
  IF v_scope.institution_id IS DISTINCT FROM v_institution THEN
    RETURN false;
  END IF;

  v_confirmed := EXISTS (
    SELECT 1 FROM institution.institution_role r
    WHERE r.user_id = v_user AND r.institution_id = v_institution AND r.role = 'teacher'
      AND institution.role_in_force(r)
  );

  -- The actor's relation to the assignment of the work: through the course,
  -- or through the mentorship. An assignment has exactly one of the two.
  -- A teacher of the course only for a work not started before her
  -- membership (actor_course_work). Otherwise through a seminar group of it
  -- whose teacher the actor is and whose member the owner is, also when the
  -- actor is a student of the course; never for the actor's own work (as
  -- actor_role). NF-A-MENTOR-ZAMJENA-SRV: the live substitute of the
  -- mentorship is its teacher as the mentor is.
  SELECT CASE
           WHEN a.course_id IS NOT NULL THEN (
             SELECT CASE
                      WHEN m.role = 'teacher'
                           AND institution.actor_course_work(a.id, v_scope.principal_id) THEN 'teacher'
                      WHEN institution.actor_group_work(a.id, v_scope.principal_id) THEN 'teacher'
                      WHEN m.role = 'teacher' THEN NULL
                      ELSE m.role
                    END
             FROM (SELECT) one
             LEFT JOIN institution.course_member m
               ON m.course_id = a.course_id AND m.institution_id = v_institution
              AND m.user_id = v_user AND m.member_to IS NULL)
           ELSE (
             SELECT CASE WHEN ms.mentor_id = v_user OR institution.live_substitute(ms.id, v_user) THEN 'teacher'
                         WHEN ms.student_id = v_user THEN 'student' END
             FROM institution.mentorship ms
             WHERE ms.id = a.mentorship_id AND ms.institution_id = v_institution AND ms.ended_at IS NULL)
         END
  INTO v_relation
  FROM institution.assignment a
  WHERE a.id = v_scope.assignment_id AND a.institution_id = v_institution;

  v_teacher := v_relation IS NOT DISTINCT FROM 'teacher' AND v_confirmed;
  -- NF-S-TIM-DOK-SRV-2: as actor_role, the work of the holder of a team's
  -- shared document belongs to its current members.
  v_team := app.team_document_team(v_scope.assignment_id, v_scope.principal_id);
  v_owner := v_relation IS NOT DISTINCT FROM 'student'
    AND CASE WHEN v_team IS NULL THEN v_scope.principal_id = v_user
             ELSE coalesce(app.shared_document_team_of(v_scope.assignment_id, v_user) = v_team, false) END;

  RETURN CASE p_action
           WHEN 'read' THEN v_teacher OR v_owner
           WHEN 'write' THEN v_owner
           ELSE v_teacher
         END;
END
$$;

-- institution.check_admin_event_actor(): the body of 20261116150000, the in-force check through the predicate.
CREATE OR REPLACE FUNCTION institution.check_admin_event_actor() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  IF NEW.actor_id = NEW.admin_id
     OR NOT EXISTS (SELECT 1 FROM institution.institution_role r
                    WHERE r.institution_id = NEW.institution_id AND r.user_id = NEW.actor_id
                      AND r.role = 'admin' AND institution.role_in_force(r)
                      AND r.id <> NEW.role_id) THEN
    RAISE EXCEPTION 'appointing administrator not in office' USING ERRCODE = 'ZD409';
  END IF;
  RETURN NEW;
END
$$;

-- institution.check_last_admin(): the body of 20261104130000, the in-force check through the predicate.
CREATE OR REPLACE FUNCTION institution.check_last_admin() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  IF pg_catalog.current_setting('transaction_isolation') NOT IN ('read committed', 'read uncommitted') THEN
    RAISE EXCEPTION 'read committed required' USING ERRCODE = '25000';
  END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
    'institution.institution_admin:' || OLD.institution_id::text, 0));
  -- PRISTUP-ROK-SRV: a row that had lapsed was not in force; closing it
  -- takes no administrator away.
  IF OLD.expires_at IS NOT NULL AND OLD.expires_at <= pg_catalog.now() THEN
    RETURN NULL;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM institution.institution_role r
                 WHERE r.institution_id = OLD.institution_id AND r.role = 'admin'
                   AND institution.role_in_force(r)
                   -- PRISTUP-ROK-SRV: one with no end date.
                   AND r.expires_at IS NULL)
     AND NOT EXISTS (SELECT 1 FROM audit.teacher_role_event e
                     WHERE e.role_id = OLD.id AND e.role = 'admin' AND e.kind = 'revoked') THEN
    RAISE EXCEPTION 'last administrator' USING ERRCODE = 'ZD409';
  END IF;
  RETURN NULL;
END
$$;

-- institution.grant_can(text,text): the body of 20261126100400, the in-force check through the predicate.
CREATE OR REPLACE FUNCTION institution.grant_can(p_action text, p_document_id text) RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_user uuid;
  v_institution uuid;
  v_scope record;
BEGIN
  IF p_action IS NULL OR p_action NOT IN ('read_text', 'comment') THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;

  SELECT a.user_id, a.institution_id INTO v_user, v_institution FROM app.current_actor() a;
  IF v_user IS NULL OR p_document_id IS NULL THEN
    RETURN false;
  END IF;

  SELECT s.institution_id, s.assignment_id, s.principal_id INTO v_scope
  FROM collaboration.document_scope(p_document_id) s;
  IF v_scope.institution_id IS DISTINCT FROM v_institution THEN
    RETURN false;
  END IF;

  RETURN EXISTS (
    SELECT 1
    FROM institution.work_grant g
    JOIN institution.assignment a ON a.id = g.assignment_id AND a.institution_id = g.institution_id
    JOIN institution.institution_role ge ON ge.id = g.grantee_role_id
     AND ge.user_id = g.grantee_id AND ge.institution_id = g.institution_id AND ge.role = 'teacher'
     AND institution.role_in_force(ge)
    JOIN institution.institution_role gr ON gr.id = g.granter_role_id
     AND gr.user_id = g.granted_by AND gr.institution_id = g.institution_id AND gr.role = 'teacher'
     AND institution.role_in_force(gr)
    WHERE g.institution_id = v_institution
      AND g.grantee_id = v_user
      AND g.assignment_id = v_scope.assignment_id
      AND g.student_id = v_scope.principal_id
      AND g.revoked_at IS NULL
      AND statement_timestamp() >= g.valid_from
      AND statement_timestamp() < g.valid_to
      AND p_action = ANY (g.actions)
      AND CASE
            WHEN a.mentorship_id IS NOT NULL AND g.kind = 'committee'
              THEN app.document_submitted(p_document_id)
            ELSE true
          END
      AND CASE
            WHEN a.course_id IS NOT NULL THEN EXISTS (
              SELECT 1 FROM institution.course_member m
              WHERE m.id = g.granter_member_id AND m.course_id = a.course_id
                AND m.institution_id = a.institution_id AND m.user_id = g.granted_by
                AND m.role = 'teacher' AND m.member_to IS NULL)
            ELSE EXISTS (
              SELECT 1 FROM institution.mentorship ms
              WHERE ms.id = a.mentorship_id AND ms.institution_id = a.institution_id
                AND ms.mentor_id = g.granted_by AND ms.ended_at IS NULL)
          END
  );
END
$$;

-- institution.grant_work_access(uuid,uuid,uuid,text,text[],timestamptz,timestamptz): the body of 20261103010000, the in-force check through the predicate.
CREATE OR REPLACE FUNCTION institution.grant_work_access(
  p_assignment_id uuid,
  p_student_id uuid,
  p_grantee_id uuid,
  p_kind text,
  p_actions text[],
  p_valid_from timestamptz,
  p_valid_to timestamptz
) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  actor record;
  v_from timestamptz;
  v_id uuid;
BEGIN
  SELECT * INTO actor FROM institution.require_actor();

  IF institution.work_relation(actor.user_id, p_assignment_id)
       IS DISTINCT FROM 'teacher' THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = 'ZD403';
  END IF;

  IF p_valid_from IS NOT NULL AND NOT isfinite(p_valid_from) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  -- A start in the past is the start of the call: a grant never reaches back.
  v_from := greatest(coalesce(p_valid_from, statement_timestamp()), statement_timestamp());

  IF p_kind IS NULL OR p_kind NOT IN ('co_mentor', 'committee')
     OR NOT institution.is_grant_action_set(p_actions)
     OR p_valid_to IS NULL OR NOT isfinite(p_valid_to)
     OR p_valid_to <= v_from
     OR p_valid_to - v_from > interval '366 days'
     OR institution.work_relation(p_student_id, p_assignment_id)
          IS DISTINCT FROM 'student'
     OR p_grantee_id IS NULL
     OR p_grantee_id = p_student_id
     OR p_grantee_id = actor.user_id
     OR NOT EXISTS (
       SELECT 1 FROM institution.institution_role r
       WHERE r.user_id = p_grantee_id AND r.institution_id = actor.institution_id
         AND r.role = 'teacher' AND institution.role_in_force(r))
  THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;

  INSERT INTO institution.work_grant
    (institution_id, assignment_id, student_id, grantee_id, kind, actions, valid_from, valid_to, granted_by)
  VALUES
    (actor.institution_id, p_assignment_id, p_student_id, p_grantee_id, p_kind, p_actions, v_from, p_valid_to, actor.user_id)
  RETURNING id INTO v_id;
  RETURN v_id;
END
$$;

-- institution.hand_over_course(uuid,uuid): the body of 20261111233000, the in-force check through the predicate.
CREATE OR REPLACE FUNCTION institution.hand_over_course(p_course_id uuid, p_holder_id uuid) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  actor record;
  v_from uuid;
  v_ended timestamptz;
  v_handover uuid;
BEGIN
  SELECT * INTO actor FROM institution.require_actor();
  -- The administrator role row FOR SHARE until the end, taken before the
  -- course: a revocation waits for this transaction, and one that committed
  -- first, even while this call waited for the row, leaves no row to find.
  PERFORM 1 FROM institution.institution_role r
   WHERE r.institution_id = actor.institution_id AND r.user_id = actor.user_id AND r.role = 'admin'
     AND institution.role_in_force(r)
   FOR SHARE OF r;
  IF NOT FOUND OR p_holder_id IS NOT DISTINCT FROM actor.user_id THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  -- Two handovers, or a handover and a first naming, of the same course wait
  -- for each other here; course_holder_open_idx is the last barrier.
  PERFORM 1 FROM institution.course c
   WHERE c.id = p_course_id AND c.institution_id = actor.institution_id FOR NO KEY UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  -- The new holder's teacher role row FOR SHARE until the end, taken after
  -- the course (the course is already known to be in the actor's institution):
  -- a revocation waits for this transaction, and one that committed first,
  -- even while this call waited for the row, leaves no row to find.
  -- revoke_teacher_role locks only that row, so the order cannot deadlock.
  IF institution.lock_teacher_role(p_holder_id) IS NULL OR NOT EXISTS (
       SELECT 1 FROM institution.course_member m
       WHERE m.course_id = p_course_id AND m.user_id = p_holder_id AND m.role = 'teacher' AND m.member_to IS NULL
     ) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  SELECT h.user_id INTO v_from FROM institution.course_holder h
   WHERE h.course_id = p_course_id AND h.valid_to IS NULL;
  IF v_from = p_holder_id THEN
    RETURN NULL;
  END IF;
  UPDATE institution.course_holder h SET valid_to = greatest(now(), h.valid_from)
   WHERE h.course_id = p_course_id AND h.valid_to IS NULL
  RETURNING h.valid_to INTO v_ended;
  INSERT INTO institution.course_holder (course_id, institution_id, user_id, assigned_by, valid_from)
  VALUES (p_course_id, actor.institution_id, p_holder_id, actor.user_id, greatest(now(), v_ended));
  INSERT INTO audit.course_handover (institution_id, course_id, from_holder_id, to_holder_id, actor_id, occurred_at)
  VALUES (actor.institution_id, p_course_id, v_from, p_holder_id, actor.user_id, now())
  RETURNING id INTO v_handover;
  INSERT INTO institution.notification (institution_id, recipient_id, kind, event_key, target_id)
  SELECT m.institution_id, m.user_id, 'course_handover', 'course_handover:' || v_handover::text, p_course_id
  FROM institution.course_member m
  WHERE m.course_id = p_course_id AND m.role = 'student' AND m.member_to IS NULL
  ON CONFLICT (recipient_id, event_key) DO NOTHING;
  RETURN v_handover;
END
$$;

-- institution.institution_announcement_audience(text,integer,uuid): the body of 20261223770000, the in-force check through the predicate.
CREATE OR REPLACE FUNCTION institution.institution_announcement_audience(p_audience text, p_study_year integer,
                                                              p_course_id uuid)
RETURNS TABLE (user_id uuid)
LANGUAGE sql STABLE SET search_path = ''
AS $$
  WITH actor AS (SELECT a.institution_id AS actor_institution FROM app.current_actor() a)
  SELECT r.user_id FROM actor, institution.institution_role r
   WHERE p_audience = 'teachers' AND r.institution_id = actor_institution AND r.role = 'teacher'
     AND institution.role_in_force(r)
  UNION
  SELECT m.user_id FROM actor, institution.course_member m
   WHERE p_audience = 'students' AND m.institution_id = actor_institution
     AND m.role = 'student' AND m.member_to IS NULL
  UNION
  SELECT m.user_id FROM actor, institution.course_member m
    JOIN identity.student_study_status s
      ON s.user_id = m.user_id AND s.institution_id = m.institution_id
   WHERE p_audience = 'study_year' AND m.institution_id = actor_institution
     AND m.role = 'student' AND m.member_to IS NULL AND s.year_of_study = p_study_year
  UNION
  SELECT m.user_id FROM actor, institution.course_member m
   WHERE p_audience = 'course' AND m.institution_id = actor_institution AND m.course_id = p_course_id
     AND m.role = 'student' AND m.member_to IS NULL
$$;

-- institution.institution_overview(): the body of 20261102210000, the in-force check through the predicate.
CREATE OR REPLACE FUNCTION institution.institution_overview()
RETURNS TABLE (
  institution_name text,
  confirmed_teachers integer,
  teacher_candidates integer,
  teachers_without_affiliation integer,
  courses integer,
  students integer
)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  actor record;
BEGIN
  SELECT * INTO actor FROM institution.require_actor();
  IF NOT institution.actor_has_role('admin') THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  RETURN QUERY
  SELECT
    (SELECT s.display_name FROM institution.institution_settings s WHERE s.institution_id = actor.institution_id),
    (SELECT count(*)::integer FROM institution.institution_role r
     WHERE r.institution_id = actor.institution_id AND r.role = 'teacher'
       AND institution.role_in_force(r)),
    -- A candidate is whom confirm_teacher_role would confirm and has not yet:
    -- an account of this institution, not the caller, with the teacher right
    -- of its last login recorded under this institution.
    (SELECT count(*)::integer FROM identity.user_account u
     WHERE u.institution_id = actor.institution_id AND u.id <> actor.user_id
       AND EXISTS (SELECT 1 FROM identity.teacher_eligibility e
                   WHERE e.user_id = u.id AND e.institution_id = actor.institution_id)
       AND NOT EXISTS (SELECT 1 FROM institution.institution_role r
                       WHERE r.institution_id = actor.institution_id AND r.user_id = u.id AND r.role = 'teacher'
                         AND institution.role_in_force(r))),
    -- The same rows the administrator gets from the mark itself (DAN-478).
    (SELECT count(*)::integer FROM institution.teachers_without_affiliation()),
    (SELECT count(*)::integer FROM institution.course c WHERE c.institution_id = actor.institution_id),
    -- A person is counted once however many courses they are enrolled in.
    (SELECT count(DISTINCT m.user_id)::integer FROM institution.course_member m
     WHERE m.institution_id = actor.institution_id AND m.role = 'student' AND m.member_to IS NULL);
END
$$;

-- institution.is_confirmed_teacher(uuid,uuid): the body of 20261102160000, the in-force check through the predicate.
CREATE OR REPLACE FUNCTION institution.is_confirmed_teacher(p_user_id uuid, p_course_id uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1 FROM institution.institution_role r JOIN institution.course c ON c.institution_id = r.institution_id
    WHERE c.id = p_course_id AND r.user_id = p_user_id AND r.role = 'teacher'
      AND institution.role_in_force(r)
  )
$$;

-- institution.list_teacher_candidates(): the body of 20261102190000, the in-force check through the predicate.
CREATE OR REPLACE FUNCTION institution.list_teacher_candidates()
RETURNS TABLE (user_id uuid)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  actor record;
BEGIN
  SELECT * INTO actor FROM institution.require_actor();
  IF NOT institution.actor_has_role('admin') THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  -- The same three conditions as confirm_teacher_role: the account belongs to
  -- this institution, its right is recorded under it, and it is not the actor.
  RETURN QUERY
  SELECT e.user_id
  FROM identity.teacher_eligibility e
  JOIN identity.user_account u ON u.id = e.user_id AND u.institution_id = actor.institution_id
  WHERE e.institution_id = actor.institution_id
    AND e.user_id <> actor.user_id
    AND NOT EXISTS (
      SELECT 1 FROM institution.institution_role r
      WHERE r.institution_id = actor.institution_id AND r.user_id = e.user_id
        AND r.role = 'teacher' AND institution.role_in_force(r)
    )
  ORDER BY e.user_id;
END
$$;

-- institution.lock_admin_role(): the body of 20261221280000, the in-force check through the predicate.
CREATE OR REPLACE FUNCTION institution.lock_admin_role() RETURNS void
LANGUAGE plpgsql VOLATILE SET search_path = ''
AS $$
BEGIN
  PERFORM 1 FROM app.current_actor() a
    JOIN institution.institution_role r ON r.institution_id = a.institution_id AND r.user_id = a.user_id
   WHERE r.role = 'admin' AND institution.role_in_force(r)
   FOR SHARE OF r;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
END
$$;

-- institution.lock_teacher_role(uuid): the body of 20261104090000, the in-force check through the predicate.
CREATE OR REPLACE FUNCTION institution.lock_teacher_role(p_user_id uuid) RETURNS uuid
LANGUAGE sql VOLATILE SET search_path = ''
AS $$
  SELECT r.id FROM app.current_actor() a
  JOIN institution.institution_role r ON r.institution_id = a.institution_id
  WHERE r.user_id = p_user_id AND r.role = 'teacher'
    AND institution.role_in_force(r)
  FOR SHARE OF r
$$;

-- institution.publish_faculty_rule_version(text,integer,text,text[],text,boolean): the body of 20261104110000, the in-force check through the predicate.
CREATE OR REPLACE FUNCTION institution.publish_faculty_rule_version(
  p_work_type text, p_expected_version integer, p_ai_policy text, p_ai_purposes text[],
  p_evidence_profile text, p_import_allowed boolean
) RETURNS integer
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  actor record;
  v_latest institution.faculty_rule_version;
  v_current integer;
BEGIN
  SELECT * INTO actor FROM institution.require_actor();
  -- The role row FOR SHARE: a revocation waits for this transaction, and one
  -- that committed first leaves no row to find.
  PERFORM 1 FROM institution.institution_role r
   WHERE r.institution_id = actor.institution_id AND r.user_id = actor.user_id AND r.role = 'admin'
     AND institution.role_in_force(r)
   FOR SHARE OF r;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;

  IF p_work_type IS NULL OR p_work_type NOT IN ('short_paper', 'essay', 'seminar_paper', 'bachelor_thesis',
                                                'master_thesis', 'specialist_thesis', 'doctoral_thesis')
     OR institution.ai_policy_rank(p_ai_policy) IS NULL
     OR p_evidence_profile IS NULL OR p_evidence_profile NOT IN ('basic', 'extended')
     OR p_import_allowed IS NULL
     OR p_expected_version IS NULL OR p_expected_version < 0
     OR p_ai_purposes IS NULL OR coalesce(pg_catalog.array_ndims(p_ai_purposes), 1) <> 1 THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  -- One dimension from here on, so array_position and unnest are safe.
  IF coalesce(pg_catalog.array_lower(p_ai_purposes, 1), 1) <> 1
     OR pg_catalog.cardinality(p_ai_purposes) > 5
     OR pg_catalog.array_position(p_ai_purposes, NULL) IS NOT NULL
     OR NOT p_ai_purposes <@ ARRAY['formatting', 'proofreading', 'literature_search', 'transcription', 'translation']
     OR (SELECT count(DISTINCT u) FROM pg_catalog.unnest(p_ai_purposes) AS u) <> pg_catalog.cardinality(p_ai_purposes)
     OR (p_ai_policy = 'prohibited' AND pg_catalog.cardinality(p_ai_purposes) > 0) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;

  -- Publications of one rule run one at a time; the next statement reads
  -- what the one before committed.
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
    'faculty_rule_version:' || actor.institution_id::text || ':' || p_work_type, 0));
  SELECT * INTO v_latest FROM institution.faculty_rule_version v
   WHERE v.institution_id = actor.institution_id AND v.work_type = p_work_type
   ORDER BY v.version_no DESC LIMIT 1;
  v_current := coalesce(v_latest.version_no, 0);

  IF p_expected_version <> v_current THEN
    IF p_expected_version = v_current - 1
       AND v_latest.published_by = actor.user_id
       AND v_latest.ai_policy = p_ai_policy AND v_latest.ai_purposes = p_ai_purposes
       AND v_latest.evidence_profile = p_evidence_profile AND v_latest.import_allowed = p_import_allowed THEN
      RETURN v_current;
    END IF;
    RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
  END IF;

  WITH published AS (
    INSERT INTO institution.faculty_rule_version
      (institution_id, work_type, version_no, ai_policy, ai_purposes, evidence_profile, import_allowed,
       origin, published_by)
    VALUES (actor.institution_id, p_work_type, v_current + 1, p_ai_policy, p_ai_purposes, p_evidence_profile,
            p_import_allowed, 'administrator', actor.user_id)
    RETURNING institution_id, work_type, version_no, published_by, published_at
  )
  INSERT INTO audit.faculty_rule_event (institution_id, work_type, version_no, kind, actor_id, occurred_at)
  SELECT institution_id, work_type, version_no, 'published', published_by, published_at FROM published;

  INSERT INTO institution.faculty_work_rule
    (institution_id, work_type, ai_policy, ai_purposes, evidence_profile, import_allowed, updated_at)
  VALUES (actor.institution_id, p_work_type, p_ai_policy, p_ai_purposes, p_evidence_profile, p_import_allowed, now())
  ON CONFLICT (institution_id, work_type) DO UPDATE
    SET ai_policy = EXCLUDED.ai_policy, ai_purposes = EXCLUDED.ai_purposes,
        evidence_profile = EXCLUDED.evidence_profile, import_allowed = EXCLUDED.import_allowed,
        updated_at = EXCLUDED.updated_at;
  RETURN v_current + 1;
END
$$;

-- institution.read_teaching_team_candidates(uuid): the body of 20261220170000, the in-force check through the predicate.
CREATE OR REPLACE FUNCTION institution.read_teaching_team_candidates(p_course_id uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  actor record;
  v_holder uuid;
BEGIN
  SELECT * INTO actor FROM institution.require_actor();
  SELECT h.user_id INTO v_holder FROM institution.course_holder h
   WHERE h.course_id = p_course_id AND h.institution_id = actor.institution_id AND h.valid_to IS NULL;
  IF v_holder IS NULL OR actor.user_id IS DISTINCT FROM v_holder
     OR institution.actor_course_role(p_course_id) IS DISTINCT FROM 'teacher' THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;

  RETURN coalesce((
    SELECT jsonb_agg(jsonb_build_object('id', c.id, 'name', c.name) ORDER BY c.name, c.id)
      FROM (
        SELECT r.user_id AS id,
               coalesce(nullif(btrim(concat_ws(' ', n.given_name, n.family_name)), ''), '') AS name
          FROM institution.institution_role r
          LEFT JOIN identity.person_name n ON n.user_id = r.user_id AND n.institution_id = actor.institution_id
         WHERE r.institution_id = actor.institution_id AND r.role = 'teacher'
           AND institution.role_in_force(r)
           AND r.user_id IS DISTINCT FROM v_holder
           AND NOT EXISTS (
             SELECT 1 FROM institution.course_member m
              WHERE m.course_id = p_course_id AND m.institution_id = actor.institution_id
                AND m.user_id = r.user_id AND m.role = 'teacher' AND m.member_to IS NULL)
           AND NOT EXISTS (
             SELECT 1 FROM institution.course_assistant x
              WHERE x.course_id = p_course_id AND x.institution_id = actor.institution_id
                AND x.user_id = r.user_id AND x.revoked_at IS NULL)
         ORDER BY name, id
         LIMIT 5000
      ) c
  ), '[]'::jsonb);
END
$$;

-- institution.require_exam_term_admin(): the body of 20261221570000, the in-force check through the predicate.
CREATE OR REPLACE FUNCTION institution.require_exam_term_admin(OUT user_id uuid, OUT institution_id uuid)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  SELECT a.user_id, a.institution_id INTO user_id, institution_id FROM institution.require_actor() a;
  PERFORM 1 FROM institution.institution_role r
   WHERE r.institution_id = require_exam_term_admin.institution_id
     AND r.user_id = require_exam_term_admin.user_id AND r.role = 'admin'
     AND institution.role_in_force(r)
   FOR SHARE OF r;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
END
$$;

-- institution.require_group_manager(uuid,boolean): the body of 20261119170000, the in-force check through the predicate.
CREATE OR REPLACE FUNCTION institution.require_group_manager(
  p_course_id uuid, p_collaborator boolean, OUT user_id uuid, OUT institution_id uuid
)
LANGUAGE plpgsql VOLATILE SET search_path = ''
AS $$
DECLARE
  v_access text;
BEGIN
  SELECT a.user_id, a.institution_id INTO user_id, institution_id FROM institution.require_actor() a;
  v_access := institution.actor_group_access(p_course_id);
  IF v_access = 'admin' THEN
    PERFORM 1 FROM institution.institution_role r
     WHERE r.institution_id = require_group_manager.institution_id
       AND r.user_id = require_group_manager.user_id AND r.role = 'admin'
       AND institution.role_in_force(r)
     FOR SHARE OF r;
    IF NOT FOUND THEN
      v_access := NULL;
    END IF;
  END IF;
  IF v_access IS NULL OR (v_access = 'collaborator' AND NOT coalesce(p_collaborator, false)) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
END
$$;

-- institution.require_legal_hold_admin(): the body of 20261209110000, the in-force check through the predicate.
CREATE OR REPLACE FUNCTION institution.require_legal_hold_admin(OUT user_id uuid, OUT institution_id uuid)
LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path = ''
AS $$
BEGIN
  SELECT a.user_id, a.institution_id INTO user_id, institution_id FROM institution.require_actor() a;
  PERFORM 1 FROM institution.institution_role r
   WHERE r.institution_id = require_legal_hold_admin.institution_id
     AND r.user_id = require_legal_hold_admin.user_id AND r.role = 'admin'
     AND institution.role_in_force(r)
   FOR SHARE OF r;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
END
$$;

-- institution.revoke_institution_admin(uuid,text): the body of 20261104130000, the in-force check through the predicate.
CREATE OR REPLACE FUNCTION institution.revoke_institution_admin(p_user_id uuid, p_request_ref text)
RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path = ''
AS $$
DECLARE
  v_institution_id uuid := institution.require_admin_request(p_user_id, p_request_ref);
  v_written integer;
BEGIN
  WITH revoked AS (
    UPDATE institution.institution_role r SET revoked_at = now()
     WHERE r.institution_id = v_institution_id AND r.user_id = p_user_id
       AND r.role = 'admin' AND institution.role_in_force(r)
    RETURNING r.id, r.institution_id, r.user_id, r.role
  )
  INSERT INTO audit.teacher_role_event
    (institution_id, role_id, teacher_id, role, kind, actor_id, request_ref, occurred_at)
  SELECT revoked.institution_id, revoked.id, revoked.user_id, revoked.role, 'revoked', NULL, p_request_ref, now()
  FROM revoked;
  GET DIAGNOSTICS v_written = ROW_COUNT;
  RETURN v_written > 0;
END
$$;

-- institution.revoke_teacher_role(uuid): the body of 20261102220000, the in-force check through the predicate.
CREATE OR REPLACE FUNCTION institution.revoke_teacher_role(p_teacher_id uuid) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  actor record;
  v_written integer;
BEGIN
  SELECT * INTO actor FROM institution.require_actor();
  IF NOT institution.actor_has_role('admin') THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  WITH revoked AS (
    UPDATE institution.institution_role r SET revoked_at = now()
     WHERE r.institution_id = actor.institution_id AND r.user_id = p_teacher_id
       AND r.role = 'teacher' AND institution.role_in_force(r)
    RETURNING r.id, r.institution_id, r.user_id, r.role
  )
  INSERT INTO audit.teacher_role_event (institution_id, role_id, teacher_id, role, kind, actor_id, occurred_at)
  SELECT revoked.institution_id, revoked.id, revoked.user_id, revoked.role, 'revoked', actor.user_id, now()
  FROM revoked;
  GET DIAGNOSTICS v_written = ROW_COUNT;
  RETURN v_written > 0;
END
$$;

-- institution.roster_import_admin(): the body of 20261215120000, the in-force check through the predicate.
CREATE OR REPLACE FUNCTION institution.roster_import_admin(OUT user_id uuid, OUT institution_id uuid)
LANGUAGE plpgsql VOLATILE SET search_path = ''
AS $$
BEGIN
  SELECT a.user_id, a.institution_id INTO user_id, institution_id FROM institution.require_actor() a;
  PERFORM 1 FROM institution.institution_role r
   WHERE r.institution_id = roster_import_admin.institution_id AND r.user_id = roster_import_admin.user_id
     AND r.role = 'admin' AND institution.role_in_force(r)
   FOR SHARE OF r;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
END
$$;

-- institution.student_mentored_assignments(): the body of 20261219350000, the in-force check through the predicate.
CREATE OR REPLACE FUNCTION institution.student_mentored_assignments()
RETURNS TABLE (
  assignment_id uuid,
  mentorship_id uuid,
  title text,
  work_type text,
  opens_at timestamptz,
  due_at timestamptz,
  extended_due_at timestamptz,
  current_version integer,
  acknowledged boolean,
  mentor_id uuid,
  mentor_given_name text,
  mentor_family_name text
)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_user uuid;
  v_institution uuid;
BEGIN
  -- ZD401 without a live session.
  SELECT r.user_id, r.institution_id INTO v_user, v_institution FROM institution.require_actor() r;
  RETURN QUERY
  SELECT a.id, s.id, v.title, v.work_type, v.opens_at, v.due_at,
    nullif(institution.effective_due_at(a.id, v_user), v.due_at),
    a.current_version,
    EXISTS (
      SELECT 1 FROM institution.notice_acknowledgment n
       WHERE n.assignment_id = a.id AND n.version_no = a.current_version
         AND n.student_id = v_user AND n.institution_id = v_institution),
    s.mentor_id, pn.given_name, pn.family_name
    FROM institution.mentorship s
    JOIN institution.institution_role r
      ON r.user_id = s.mentor_id AND r.institution_id = s.institution_id AND r.role = 'teacher'
     AND institution.role_in_force(r)
    JOIN institution.assignment a
      ON a.mentorship_id = s.id AND a.institution_id = v_institution AND a.course_id IS NULL
    JOIN institution.assignment_version v
      ON v.assignment_id = a.id AND v.version_no = a.current_version
    LEFT JOIN identity.person_name pn
      ON pn.user_id = s.mentor_id AND pn.institution_id = v_institution
   WHERE s.student_id = v_user AND s.institution_id = v_institution AND s.ended_at IS NULL
   ORDER BY v.due_at, a.id;
END
$$;

-- institution.teacher_roles(): the body of 20261106120000, the in-force check through the predicate.
CREATE OR REPLACE FUNCTION institution.teacher_roles()
RETURNS TABLE (
  user_id uuid, list text, given_name text, family_name text,
  confirmed_at timestamptz, revoked_at timestamptz, for_review boolean
)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  actor record;
BEGIN
  SELECT * INTO actor FROM institution.require_actor();
  IF NOT institution.actor_has_role('admin') THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  RETURN QUERY
  WITH member AS (
    -- The same conditions as list_teacher_candidates and confirm_teacher_role.
    SELECT 'candidate'::text AS list, e.user_id, NULL::timestamptz AS confirmed_at,
           (SELECT max(o.revoked_at) FROM institution.institution_role o
             WHERE o.institution_id = actor.institution_id AND o.user_id = e.user_id
               AND o.role = 'teacher' AND o.revoked_at IS NOT NULL) AS revoked_at,
           NULL::boolean AS for_review
    FROM identity.teacher_eligibility e
    JOIN identity.user_account u ON u.id = e.user_id AND u.institution_id = actor.institution_id
    WHERE e.institution_id = actor.institution_id
      AND e.user_id <> actor.user_id
      AND NOT EXISTS (
        SELECT 1 FROM institution.institution_role r
        WHERE r.institution_id = actor.institution_id AND r.user_id = e.user_id
          AND r.role = 'teacher' AND institution.role_in_force(r)
      )
    UNION ALL
    -- The same conditions as teachers_without_affiliation, without the filter.
    SELECT 'confirmed', r.user_id, r.confirmed_at, NULL::timestamptz,
           NOT EXISTS (
             SELECT 1 FROM identity.teacher_eligibility e
             WHERE e.user_id = r.user_id AND e.institution_id = actor.institution_id
           )
    FROM institution.institution_role r
    WHERE r.institution_id = actor.institution_id
      AND r.role = 'teacher' AND institution.role_in_force(r)
  )
  SELECT m.user_id, m.list, n.given_name, n.family_name, m.confirmed_at, m.revoked_at, m.for_review
  FROM member m
  LEFT JOIN identity.person_name n ON n.user_id = m.user_id AND n.institution_id = actor.institution_id
  ORDER BY m.list, m.user_id;
END
$$;

-- institution.teachers_without_affiliation(): the body of 20261102120000, the in-force check through the predicate.
CREATE OR REPLACE FUNCTION institution.teachers_without_affiliation()
RETURNS TABLE (user_id uuid, confirmed_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  actor record;
BEGIN
  SELECT * INTO actor FROM institution.require_actor();
  IF NOT institution.actor_has_role('admin') THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  -- A right recorded under another institution does not count; the account
  -- is the one of this issuer and unique id, so another account of the same
  -- person never lifts the mark.
  RETURN QUERY
  SELECT r.user_id, r.confirmed_at
  FROM institution.institution_role r
  WHERE r.institution_id = actor.institution_id
    AND r.role = 'teacher' AND institution.role_in_force(r)
    AND NOT EXISTS (
      SELECT 1 FROM identity.teacher_eligibility e
      WHERE e.user_id = r.user_id AND e.institution_id = actor.institution_id
    )
  ORDER BY r.confirmed_at, r.user_id;
END
$$;

-- institution.upcoming_deadlines(integer): the body of 20261221190000, the in-force check through the predicate.
CREATE OR REPLACE FUNCTION institution.upcoming_deadlines(p_limit integer)
RETURNS TABLE (
  kind text,
  assignment_id uuid,
  course_id uuid,
  course_name text,
  title text,
  due_at timestamptz,
  extended boolean,
  pending_count integer
)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
#variable_conflict use_column
DECLARE
  v_user uuid;
  v_institution uuid;
  v_today timestamptz;
  v_review uuid[] := '{}';
  v_pending integer[] := '{}';
  v_candidate record;
  v_count integer;
BEGIN
  IF p_limit IS NULL OR p_limit < 1 OR p_limit > 5 THEN
    RAISE EXCEPTION 'limit must be between 1 and 5' USING ERRCODE = '22023';
  END IF;
  -- ZD401 without a live session.
  SELECT r.user_id, r.institution_id INTO v_user, v_institution FROM institution.require_actor() r;
  v_today := pg_catalog.date_trunc('day', pg_catalog.statement_timestamp(), 'Europe/Zagreb');

  -- Review rows: the candidates in the order of the answer, counted until
  -- p_limit of them have a work waiting.
  FOR v_candidate IN
    SELECT a.id AS c_id, v.due_at AS c_due
      FROM (SELECT tm.course_id AS t_course
              FROM institution.course_member tm
             WHERE tm.user_id = v_user AND tm.institution_id = v_institution
               AND tm.role = 'teacher' AND tm.member_to IS NULL
            UNION
            SELECT gt.course_id
              FROM institution.seminar_group_teacher gt
             WHERE gt.user_id = v_user AND gt.institution_id = v_institution AND gt.valid_to IS NULL) t
      JOIN institution.assignment a ON a.course_id = t.t_course AND a.institution_id = v_institution
      JOIN institution.assignment_version v ON v.assignment_id = a.id AND v.version_no = a.current_version
     ORDER BY v.due_at < v_today, CASE WHEN v.due_at >= v_today THEN v.due_at END, v.due_at DESC, a.id
  LOOP
    SELECT count(*)::integer INTO v_count
      FROM app.assignment_submissions(v_candidate.c_id) s
     WHERE s.submitted
       AND NOT EXISTS (
         SELECT 1 FROM collaboration.work_review w
          WHERE w.teacher_id = v_user AND w.assignment_id = v_candidate.c_id
            AND w.owner_id = s.student_id AND w.institution_id = v_institution
            AND w.reviewed_revision >= s.revision);
    IF v_count > 0 THEN
      v_review := v_review || v_candidate.c_id;
      v_pending := v_pending || v_count;
      EXIT WHEN pg_catalog.cardinality(v_review) >= p_limit;
    END IF;
  END LOOP;

  RETURN QUERY
  WITH student_work AS (
    SELECT a.id AS w_id, c.id AS w_course, c.name AS w_course_name, v.title AS w_title,
           v.due_at AS w_version_due, institution.effective_due_at(a.id, v_user) AS w_due
      FROM institution.course_member m
      JOIN institution.course c ON c.id = m.course_id AND c.institution_id = v_institution
      JOIN institution.assignment a ON a.course_id = c.id AND a.institution_id = v_institution
      JOIN institution.assignment_version v ON v.assignment_id = a.id AND v.version_no = a.current_version
     WHERE m.user_id = v_user AND m.institution_id = v_institution
       AND m.role = 'student' AND m.member_to IS NULL
    UNION ALL
    SELECT a.id, NULL::uuid, NULL::text, v.title, v.due_at, institution.effective_due_at(a.id, v_user)
      FROM institution.mentorship s
      JOIN institution.institution_role r
        ON r.user_id = s.mentor_id AND r.institution_id = s.institution_id AND r.role = 'teacher'
       AND institution.role_in_force(r)
      JOIN institution.assignment a
        ON a.mentorship_id = s.id AND a.institution_id = v_institution AND a.course_id IS NULL
      JOIN institution.assignment_version v ON v.assignment_id = a.id AND v.version_no = a.current_version
     WHERE s.student_id = v_user AND s.institution_id = v_institution AND s.ended_at IS NULL
  ), student_open AS (
    SELECT 'submission'::text AS u_kind, w.w_id AS u_id, w.w_course AS u_course,
           w.w_course_name AS u_course_name, w.w_title AS u_title, w.w_due AS u_due,
           w.w_due > w.w_version_due AS u_extended, NULL::integer AS u_pending
      FROM student_work w
     WHERE w.w_due >= v_today
       AND NOT EXISTS (
         SELECT 1 FROM app.submission_state_of(w.w_id, v_user) x WHERE x.state <> 'none')
     ORDER BY w.w_due, w.w_id
     LIMIT p_limit
  ), teacher_pending AS (
    SELECT 'review'::text AS u_kind, a.id AS u_id, c.id AS u_course, c.name AS u_course_name,
           v.title AS u_title, v.due_at AS u_due, false AS u_extended, r.n AS u_pending
      FROM unnest(v_review, v_pending) AS r (id, n)
      JOIN institution.assignment a ON a.id = r.id AND a.institution_id = v_institution
      JOIN institution.course c ON c.id = a.course_id AND c.institution_id = v_institution
      JOIN institution.assignment_version v ON v.assignment_id = a.id AND v.version_no = a.current_version
  )
  SELECT u.u_kind, u.u_id, u.u_course, u.u_course_name, u.u_title, u.u_due, u.u_extended, u.u_pending
    FROM (SELECT * FROM student_open UNION ALL SELECT * FROM teacher_pending) u
   ORDER BY u.u_due < v_today, CASE WHEN u.u_due >= v_today THEN u.u_due END, u.u_due DESC,
            u.u_id, u.u_kind
   LIMIT p_limit;
END
$$;

-- institution.work_grant_binding_fill(): the body of 20261111221500, the in-force check through the predicate.
CREATE OR REPLACE FUNCTION institution.work_grant_binding_fill() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = 'ZD403';
  END IF;
  NEW.grantee_role_id := (
    SELECT r.id FROM institution.institution_role r
    WHERE r.user_id = NEW.grantee_id AND r.institution_id = NEW.institution_id AND r.role = 'teacher'
      AND institution.role_in_force(r));
  NEW.granter_role_id := (
    SELECT r.id FROM institution.institution_role r
    WHERE r.user_id = NEW.granted_by AND r.institution_id = NEW.institution_id AND r.role = 'teacher'
      AND institution.role_in_force(r));
  NEW.granter_member_id := (
    SELECT m.id FROM institution.assignment a
    JOIN institution.course_member m ON m.course_id = a.course_id AND m.institution_id = a.institution_id
    WHERE a.id = NEW.assignment_id AND a.institution_id = NEW.institution_id
      AND m.user_id = NEW.granted_by AND m.role = 'teacher' AND m.member_to IS NULL);
  RETURN NEW;
END
$$;

-- institution.work_relation(uuid,uuid): the body of 20261223600000, the in-force check through the predicate.
CREATE OR REPLACE FUNCTION institution.work_relation(p_user_id uuid, p_assignment_id uuid) RETURNS text
LANGUAGE sql STABLE SET search_path = ''
AS $$
  SELECT CASE
           WHEN r.relation = 'teacher' AND NOT EXISTS (
             SELECT 1 FROM institution.institution_role ir
             WHERE ir.user_id = p_user_id AND ir.institution_id = r.institution_id
               AND ir.role = 'teacher' AND institution.role_in_force(ir))
             THEN NULL
           ELSE r.relation
         END
  FROM (
    SELECT a.institution_id,
           CASE
             WHEN a.course_id IS NOT NULL THEN (
               SELECT m.role FROM institution.course_member m
               WHERE m.course_id = a.course_id AND m.institution_id = a.institution_id
                 AND m.user_id = p_user_id AND m.member_to IS NULL)
             ELSE (
               SELECT CASE WHEN ms.mentor_id = p_user_id OR institution.live_substitute(ms.id, p_user_id) THEN 'teacher'
                           WHEN ms.student_id = p_user_id THEN 'student' END
               FROM institution.mentorship ms
               WHERE ms.id = a.mentorship_id AND ms.institution_id = a.institution_id
                 AND ms.ended_at IS NULL)
           END AS relation
    FROM institution.assignment a
    WHERE a.id = p_assignment_id
  ) r
$$;

-- app.institution_access_list(): the body of 20261224300000, the in-force check through the predicate.
CREATE OR REPLACE FUNCTION app.institution_access_list()
RETURNS TABLE (
  person_id uuid, given_name text, family_name text, role text, granted_at timestamptz,
  granted_by uuid, granted_by_given_name text, granted_by_family_name text
)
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
  WITH held AS (
    SELECT r.user_id AS who, r.role::text AS what, r.confirmed_at AS since, r.confirmed_by AS by_whom
      FROM institution.institution_role r
     WHERE r.institution_id = v_actor.institution_id
       AND institution.role_in_force(r)
    UNION ALL
    SELECT e.user_id, 'network_engineer', e.appointed_at, e.appointed_by
      FROM identity.network_engineer_appointment e
     WHERE e.institution_id = v_actor.institution_id AND e.revoked_at IS NULL
  )
  SELECT h.who, n.given_name, n.family_name, h.what, h.since, h.by_whom, g.given_name, g.family_name
    FROM held h
    LEFT JOIN identity.person_name n ON n.user_id = h.who AND n.institution_id = v_actor.institution_id
    LEFT JOIN identity.person_name g ON g.user_id = h.by_whom AND g.institution_id = v_actor.institution_id
   ORDER BY CASE h.what WHEN 'admin' THEN 0 WHEN 'network_engineer' THEN 1 ELSE 2 END, h.who;
END
$$;

SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA institution, app, identity, collaboration FROM ductus_identity;

-- migrate:down
-- Forward only. Staging and production only go forward (docs/BACKEND.md §6),
-- and a role that has ended cannot be brought back by dropping its end date.
-- A local database is made again with db:up instead.
DO $$
BEGIN
  RAISE EXCEPTION 'PRISTUP-ROK-SRV (20261224320000) does not go down; recreate the local database';
END
$$;
