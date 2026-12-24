-- IP-13a (docs/contracts/work-team-v1.md, "Zajednički dokument"): the records of a team's shared
-- document. A present member sees them as the holder does; a former member keeps those made while
-- they were a member.
--
--   app.read_my_access_log, app.worker_student_data_export_access_log   who opened the work
--   app.student_workspace, app.work_submitted                           the work and its submission
--   app.student_own_archive_works, app.own_retention_works              the archive, the retention date
--   the read policies of the submission tables                          only narrower
--
-- A work with no row in evidence.team_document is its owner's, as before. Signatures, grants and
-- answers' shapes stay as they were.
-- migrate:up
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA app TO ductus_evidence, ductus_identity;
SET LOCAL ROLE ductus_identity;

CREATE FUNCTION app.work_team_member_during(p_assignment_id uuid, p_team_id uuid, p_user_id uuid, p_from timestamptz, p_until timestamptz)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $$
  -- The only place that says when a person was a member of a team with a shared document. All three
  -- hold from p_from to p_until, and the moment one of them begins or ends belongs to neither side:
  --   the team        one stretch, from a join to the next event;
  --   the work        one enrolment in the course, or the mentorship;
  --   shared writing  teams on, with a shared document. The holder keeps the document without it.
  SELECT EXISTS (
    SELECT 1 FROM (
      SELECT e.action, e.team_id, e.at, pg_catalog.lead(e.at) OVER (ORDER BY e.seq) AS next_at
        FROM institution.work_team_member_event e
       WHERE e.assignment_id = p_assignment_id AND e.student_id = p_user_id) m
     WHERE m.action = 'join' AND m.team_id = p_team_id
       AND m.at < p_from AND (m.next_at IS NULL OR m.next_at > p_until))
  AND EXISTS (
    SELECT 1 FROM institution.assignment a
      LEFT JOIN institution.mentorship ms ON ms.id = a.mentorship_id AND ms.institution_id = a.institution_id
     WHERE a.id = p_assignment_id
       AND CASE WHEN a.course_id IS NULL
             THEN ms.student_id = p_user_id AND (ms.ended_at IS NULL OR ms.ended_at > p_until)
             ELSE EXISTS (
               SELECT 1 FROM institution.course_member c
                WHERE c.course_id = a.course_id AND c.institution_id = a.institution_id
                  AND c.user_id = p_user_id AND c.role = 'student'
                  AND c.member_from < p_from AND (c.member_to IS NULL OR c.member_to > p_until)) END)
  AND (app.team_document_team(p_assignment_id, p_user_id) IS NOT DISTINCT FROM p_team_id
    OR (coalesce((SELECT s.enabled AND s.document_mode = 'shared_document'
                    FROM institution.assignment_team_setting s
                   WHERE s.assignment_id = p_assignment_id AND s.set_at < p_from
                   ORDER BY s.seq DESC LIMIT 1), false)
        AND NOT EXISTS (
          SELECT 1 FROM institution.assignment_team_setting s
           WHERE s.assignment_id = p_assignment_id AND s.set_at BETWEEN p_from AND p_until
             AND NOT (s.enabled AND s.document_mode = 'shared_document'))))
$$;
REVOKE ALL ON FUNCTION app.work_team_member_during(uuid, uuid, uuid, timestamptz, timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.work_team_member_during(uuid, uuid, uuid, timestamptz, timestamptz) TO ductus_evidence;

CREATE FUNCTION app.team_work_reach(p_assignment_id uuid, p_holder_id uuid, p_user_id uuid)
 RETURNS text
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $$
  -- 'all': their own work, or the document of the team they are in now. 'member': the document of a
  -- team they were in; only what was made while they were. 'none': anyone else.
  SELECT CASE
    WHEN t.team_id IS NULL THEN CASE WHEN p_holder_id = p_user_id THEN 'all' ELSE 'none' END
    WHEN app.shared_document_team_of(p_assignment_id, p_user_id) = t.team_id THEN 'all'
    -- Teams are switched off: the holder, still in the team and the course, keeps the document they hold.
    WHEN p_holder_id = p_user_id AND app.work_team_now(p_assignment_id, p_user_id) = t.team_id
      AND NOT ((SELECT s.o_enabled FROM institution.work_team_setting_of(p_assignment_id) s)
               AND institution.work_team_document_mode_of(p_assignment_id) = 'shared_document')
      AND institution.work_relation(p_user_id, p_assignment_id) = 'student' THEN 'all'
    WHEN p_holder_id = p_user_id OR EXISTS (
      SELECT 1 FROM institution.work_team_member_event e
       WHERE e.assignment_id = p_assignment_id AND e.student_id = p_user_id
         AND e.team_id = t.team_id AND e.action = 'join') THEN 'member'
    ELSE 'none' END
    FROM (SELECT app.team_document_team(p_assignment_id, p_holder_id) AS team_id) t
$$;
REVOKE ALL ON FUNCTION app.team_work_reach(uuid, uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.team_work_reach(uuid, uuid, uuid) TO ductus_evidence;

RESET ROLE;
SET LOCAL ROLE ductus_evidence;

CREATE FUNCTION app.team_record_shown(p_assignment_id uuid, p_holder_id uuid, p_user_id uuid, p_from timestamptz, p_until timestamptz)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $$
  -- For a person who has left the team. Before it became the team's, the work was its holder's own.
  SELECT EXISTS (
    SELECT 1 FROM evidence.team_document t
     WHERE t.assignment_id = p_assignment_id AND t.holder_id = p_holder_id
       AND ((t.holder_id = p_user_id AND p_until < t.created_at)
         OR ((t.holder_id = p_user_id OR p_from >= t.created_at)
             AND app.work_team_member_during(p_assignment_id, t.team_id, p_user_id, p_from, p_until))))
$$;
REVOKE ALL ON FUNCTION app.team_record_shown(uuid, uuid, uuid, timestamptz, timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.team_record_shown(uuid, uuid, uuid, timestamptz, timestamptz) TO ductus_identity;

CREATE FUNCTION app.team_submission_shown(p_submission_id uuid, p_user_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $$
  -- A team's submission names its members, so no time is compared: app.team_submission_left, the rule
  -- of the data export. One without that record was made by its holder alone and stays theirs.
  SELECT EXISTS (
    SELECT 1 FROM evidence.submission s
     WHERE s.id = p_submission_id
       AND CASE app.team_work_reach(s.assignment_id, s.principal_id, p_user_id)
             WHEN 'all' THEN true
             WHEN 'member' THEN
               NOT app.team_submission_left(s.id, p_user_id)
               AND (s.principal_id = p_user_id
                    OR EXISTS (SELECT 1 FROM evidence.team_submission t WHERE t.submission_id = s.id))
             ELSE false END)
$$;
REVOKE ALL ON FUNCTION app.team_submission_shown(uuid, uuid) FROM PUBLIC;

CREATE FUNCTION app.my_team_works()
 RETURNS TABLE(assignment_id uuid, document_id text, document_kind text, current_revision bigint, principal_id uuid, reach text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $$
  -- The caller's own works, the shared documents of their teams, and those of teams they have left.
  SELECT k.assignment_id, d.id, d.document_kind, d.current_revision, k.principal_id,
         app.team_work_reach(k.assignment_id, k.principal_id, a.user_id)
    FROM app.current_actor() a
    CROSS JOIN LATERAL (
      SELECT p.assignment_id, p.principal_id FROM evidence.project p
       WHERE p.principal_id = a.user_id AND p.institution_id = a.institution_id
         AND p.assignment_id IS NOT NULL
      UNION
      SELECT t.assignment_id, t.holder_id FROM evidence.team_document t
       WHERE t.team_id = ANY (ARRAY(SELECT pg_catalog.unnest(app.actor_shared_document_teams())))
         AND t.institution_id = a.institution_id
      UNION
      SELECT s.assignment_id, s.principal_id
        FROM evidence.team_submission_member m
        JOIN evidence.submission s ON s.id = m.submission_id AND s.institution_id = m.institution_id
       WHERE m.member_id = a.user_id AND m.institution_id = a.institution_id) k
    JOIN evidence.project p
      ON p.assignment_id = k.assignment_id AND p.institution_id = a.institution_id
     AND p.principal_id = k.principal_id
    JOIN evidence.document d
      ON d.project_id = p.id AND d.institution_id = p.institution_id AND d.principal_id = p.principal_id
$$;
REVOKE ALL ON FUNCTION app.my_team_works() FROM PUBLIC;

CREATE FUNCTION app.my_workspace_works()
 RETURNS TABLE(assignment_id uuid, document_id text, current_revision bigint, submitted_revision bigint, submitted_at timestamptz, after_deadline boolean, opens boolean)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $$
  -- One project per assignment, the team's before the caller's own, with its live submission. A work of
  -- a team the caller has left is not among them: nothing says which version it had when they left.
  -- opens is false for the holder while teams are switched off: they do not open the document then.
  SELECT k.assignment_id, k.document_id, k.current_revision, s.revision, s.requested_at, s.after_deadline,
         app.team_document_team(k.assignment_id, k.principal_id) IS NOT DISTINCT FROM
           CASE WHEN app.team_document_team(k.assignment_id, k.principal_id) IS NOT NULL
             THEN app.shared_document_team_of(k.assignment_id, a.user_id) END
    FROM app.current_actor() a
    CROSS JOIN LATERAL (
      SELECT w.*, pg_catalog.dense_rank() OVER (
               PARTITION BY w.assignment_id ORDER BY (w.principal_id = a.user_id), w.principal_id) AS place
        FROM app.my_team_works() w
       WHERE w.reach = 'all') k
    LEFT JOIN LATERAL (
      SELECT x.revision, x.requested_at, x.after_deadline FROM evidence.submission x
       WHERE x.assignment_id = k.assignment_id AND x.institution_id = a.institution_id
         AND x.principal_id = k.principal_id AND NOT evidence.submission_withdrawn(x.id)
       ORDER BY x.requested_at DESC, x.recorded_at DESC
       LIMIT 1) s ON true
   WHERE k.place = 1
$$;
REVOKE ALL ON FUNCTION app.my_workspace_works() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.my_workspace_works() TO ductus_app;

CREATE FUNCTION app.my_hidden_submission_records()
 RETURNS SETOF uuid
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $$
  -- For the row policies below: the records of a team's document the caller held and has left that
  -- were made without them. Empty for everyone else.
  WITH left_work AS MATERIALIZED (
    SELECT t.assignment_id, t.holder_id
      FROM app.current_actor() a
      JOIN evidence.team_document t ON t.holder_id = a.user_id AND t.institution_id = a.institution_id
     WHERE app.team_work_reach(t.assignment_id, t.holder_id, a.user_id) <> 'all'
  ), sub AS MATERIALIZED (
    SELECT s.id, s.submission_request_id, l.assignment_id, l.holder_id,
           app.team_submission_shown(s.id, l.holder_id) AS shown
      FROM left_work l
      JOIN evidence.submission s ON s.assignment_id = l.assignment_id AND s.principal_id = l.holder_id
  )
  SELECT s.id FROM sub s WHERE NOT s.shown
  UNION ALL
  SELECT r.id FROM left_work l
    JOIN evidence.submission_request r ON r.assignment_id = l.assignment_id AND r.principal_id = l.holder_id
    LEFT JOIN sub s ON s.submission_request_id = r.id
   WHERE NOT coalesce(s.shown, app.team_record_shown(
                l.assignment_id, l.holder_id, l.holder_id, r.requested_at, r.requested_at))
  UNION ALL
  SELECT i.id FROM sub s JOIN evidence.submission_receipt_issuance i ON i.submission_id = s.id
   WHERE NOT s.shown
  UNION ALL
  SELECT w.id FROM sub s JOIN evidence.submission_withdrawal w ON w.submission_id = s.id
   WHERE NOT s.shown OR NOT app.team_record_shown(
           s.assignment_id, s.holder_id, s.holder_id, w.withdrawn_at, w.withdrawn_at)
  UNION ALL
  SELECT r.id FROM sub s JOIN evidence.submission_return r ON r.submission_id = s.id
   WHERE NOT s.shown OR NOT app.team_record_shown(
           s.assignment_id, s.holder_id, s.holder_id, r.returned_at, r.returned_at)
$$;
REVOKE ALL ON FUNCTION app.my_hidden_submission_records() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.my_hidden_submission_records() TO ductus_app;

CREATE OR REPLACE FUNCTION app.student_workspace()
 RETURNS TABLE(assignment_id uuid, course_id uuid, course_name text, academic_year text, title text, opens_at timestamp with time zone, due_at timestamp with time zone, current_version integer, acknowledged boolean, document_id text, server_revision bigint, submitted_revision bigint, submitted_at timestamp with time zone, after_deadline boolean)
 LANGUAGE plpgsql
 STABLE
 SET search_path TO ''
AS $$
DECLARE
  v_user uuid := app.current_user_id();
  v_institution uuid := app.current_institution_id();
BEGIN
  IF v_user IS NULL OR v_institution IS NULL THEN
    RAISE EXCEPTION 'not authenticated' USING ERRCODE = 'ZD401';
  END IF;
  -- One project per assignment: the shared document of the caller's team, otherwise their own.
  RETURN QUERY
  SELECT a.id, c.id, c.name, c.academic_year, v.title, v.opens_at,
    coalesce(app.student_effective_due_at(a.id), v.due_at), a.current_version,
    EXISTS (
      SELECT 1 FROM institution.notice_acknowledgment n
       WHERE n.assignment_id = a.id AND n.version_no = a.current_version
         AND n.student_id = v_user AND n.institution_id = v_institution),
    CASE WHEN w.opens THEN w.document_id END, CASE WHEN w.opens THEN w.current_revision END,
    w.submitted_revision, w.submitted_at, w.after_deadline
    FROM institution.course_member m
    JOIN institution.course c
      ON c.id = m.course_id AND c.institution_id = v_institution
    JOIN institution.assignment a
      ON a.course_id = c.id AND a.institution_id = v_institution
    JOIN institution.assignment_version v
      ON v.assignment_id = a.id AND v.version_no = a.current_version
    LEFT JOIN app.my_workspace_works() w ON w.assignment_id = a.id
   WHERE m.user_id = v_user AND m.institution_id = v_institution
     AND m.role = 'student' AND m.member_to IS NULL
   ORDER BY a.id, w.document_id;
END
$$;

CREATE OR REPLACE FUNCTION app.work_submitted(p_assignment_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $$
  -- The caller's work on the assignment is their team's shared document, otherwise their own.
  SELECT EXISTS (
    SELECT 1
      FROM app.current_actor() a
      CROSS JOIN LATERAL (
        SELECT coalesce(app.team_submission_holder(p_assignment_id, a.user_id), a.user_id) AS id) h
      JOIN evidence.submission s
        ON s.principal_id = h.id AND s.institution_id = a.institution_id
     WHERE s.assignment_id = p_assignment_id
       AND app.team_work_reach(p_assignment_id, h.id, a.user_id) = 'all'
       AND NOT evidence.submission_withdrawn(s.id)
  )
$$;

CREATE OR REPLACE FUNCTION app.student_own_archive_works()
 RETURNS TABLE(assignment_id uuid, document_id text, document_kind text, submitted_at timestamp with time zone[], after_deadline boolean[], withdrawn boolean[])
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $$
#variable_conflict use_column
DECLARE
  v_actor record;
BEGIN
  SELECT * INTO v_actor FROM app.current_actor();
  IF v_actor.user_id IS NULL OR v_actor.institution_id IS NULL THEN
    RAISE EXCEPTION 'not authenticated' USING ERRCODE = 'ZD401';
  END IF;
  -- Every submission of the work the caller is shown, oldest first, the withdrawn ones too (marked);
  -- only the time and the deadline flag. A team's work the caller has left is listed only with a
  -- submission they are shown, and a withdrawal only when it happened while they were a member.
  RETURN QUERY
  SELECT k.assignment_id, k.document_id, k.document_kind,
    coalesce(s.submitted_at, '{}'::timestamptz[]),
    coalesce(s.after_deadline, '{}'::boolean[]),
    coalesce(s.withdrawn, '{}'::boolean[])
    FROM app.my_team_works() k
    LEFT JOIN LATERAL (
      SELECT array_agg(x.requested_at ORDER BY x.requested_at, x.id) AS submitted_at,
             array_agg(x.after_deadline ORDER BY x.requested_at, x.id) AS after_deadline,
             array_agg(EXISTS (
               SELECT 1 FROM evidence.submission_withdrawal w
                WHERE w.submission_id = x.id AND w.institution_id = x.institution_id
                  AND w.principal_id = x.principal_id
                  AND (k.reach = 'all' OR app.team_record_shown(
                         k.assignment_id, k.principal_id, v_actor.user_id, w.withdrawn_at, w.withdrawn_at))
               ) ORDER BY x.requested_at, x.id) AS withdrawn
        FROM evidence.submission x
       WHERE x.assignment_id = k.assignment_id AND x.institution_id = v_actor.institution_id
         AND x.principal_id = k.principal_id
         AND app.team_submission_shown(x.id, v_actor.user_id)
    ) s ON true
   WHERE k.reach = 'all' OR s.submitted_at IS NOT NULL
   ORDER BY k.assignment_id, k.document_id;
END
$$;

CREATE OR REPLACE FUNCTION app.own_retention_works()
 RETURNS TABLE(assignment_id uuid, document_id text, deletes_at timestamp with time zone)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $$
#variable_conflict use_column
DECLARE
  v_actor record;
BEGIN
  SELECT * INTO v_actor FROM app.current_actor();
  IF v_actor.user_id IS NULL OR v_actor.institution_id IS NULL THEN
    RAISE EXCEPTION 'not authenticated' USING ERRCODE = 'ZD401';
  END IF;
  -- The works of app.student_workspace(). The date runs from the last live submission of the work.
  RETURN QUERY
  SELECT DISTINCT ON (w.assignment_id) w.assignment_id, w.document_id, w.submitted_at + make_interval(days => app.work_retention_days())
    FROM app.my_workspace_works() w
   WHERE w.submitted_at IS NOT NULL AND app.work_retention_days() IS NOT NULL
   ORDER BY w.assignment_id, w.document_id;
END
$$;

ALTER POLICY evidence_submission_read ON evidence.submission USING (
  ((institution_id, principal_id) = (
    SELECT (actor_row.actor).institution_id, (actor_row.actor).user_id
      FROM (SELECT app.current_actor() AS actor OFFSET 0) actor_row))
  AND id <> ALL (ARRAY(SELECT app.my_hidden_submission_records())));
ALTER POLICY evidence_submission_request_read ON evidence.submission_request USING (
  ((institution_id, principal_id) = (
    SELECT (actor_row.actor).institution_id, (actor_row.actor).user_id
      FROM (SELECT app.current_actor() AS actor OFFSET 0) actor_row))
  AND id <> ALL (ARRAY(SELECT app.my_hidden_submission_records())));
ALTER POLICY submission_receipt_issuance_read ON evidence.submission_receipt_issuance USING (
  ((institution_id, principal_id) = (
    SELECT (actor_row.actor).institution_id, (actor_row.actor).user_id
      FROM (SELECT app.current_actor() AS actor OFFSET 0) actor_row))
  AND id <> ALL (ARRAY(SELECT app.my_hidden_submission_records())));
ALTER POLICY evidence_submission_withdrawal_read ON evidence.submission_withdrawal USING (
  (institution_id = (SELECT app.current_institution_id())
    AND principal_id = (SELECT app.current_user_id()))
  AND id <> ALL (ARRAY(SELECT app.my_hidden_submission_records())));
ALTER POLICY evidence_submission_return_read ON evidence.submission_return USING (
  (institution_id = (SELECT app.current_institution_id())
    AND principal_id = (SELECT app.current_user_id()))
  AND id <> ALL (ARRAY(SELECT app.my_hidden_submission_records())));

RESET ROLE;
SET LOCAL ROLE ductus_identity;

CREATE OR REPLACE FUNCTION app.read_my_access_log(p_document_id text, p_limit integer, p_before_at timestamp with time zone, p_before_id uuid)
 RETURNS TABLE(entry_id uuid, opened_at timestamp with time zone, surface text, reader_role text, reader_given_name text, reader_family_name text)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $$
DECLARE
  v_actor record;
  v_scope record;
  v_reach text;
BEGIN
  SELECT * INTO v_actor FROM app.current_actor();
  IF v_actor.user_id IS NULL OR v_actor.institution_id IS NULL THEN
    RAISE EXCEPTION 'not authenticated' USING ERRCODE = 'ZD401';
  END IF;
  IF p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 100
     OR (p_before_at IS NULL) <> (p_before_id IS NULL) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  IF p_document_id IS NULL OR pg_catalog.length(p_document_id) NOT BETWEEN 1 AND 256
     OR p_document_id ~ '[[:cntrl:]]' OR p_document_id <> pg_catalog.btrim(p_document_id) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  -- Who reads the log is decided once per call: the owner, every present member of the team whose
  -- document it is, and a former member for the time they were one.
  SELECT * INTO v_scope FROM collaboration.document_scope(p_document_id);
  v_reach := app.team_work_reach(v_scope.assignment_id, v_scope.principal_id, v_actor.user_id);
  IF v_reach = 'none' OR v_scope.institution_id IS DISTINCT FROM v_actor.institution_id THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  -- The owner filter holds even against a row with another owner. A page
  -- ends on an interval: it holds the whole interval of its p_limit-th row,
  -- so it may be longer than p_limit by the rest of that interval, and the
  -- next page takes only older intervals (opened_at < p_before_at). Openings
  -- are written only into the current interval, so one written after a page
  -- shows on a fresh first page, never in a continuation (QA c.6711590695).
  -- p_before_id stays the other half of the cursor, checked as a pair above.
  RETURN QUERY
  WITH mine AS (
    SELECT l.id, l.opened_at, l.surface, l.reader_role, l.reader_id, l.institution_id
      FROM audit.access_log l
     WHERE l.document_id = p_document_id AND l.institution_id = v_actor.institution_id
       AND l.owner_id = v_scope.principal_id
       -- opened_at is the start of a five-minute interval: the whole interval must fall within the
       -- membership, as nothing says at which moment of it the work was opened.
       AND (v_reach = 'all' OR app.team_record_shown(
              v_scope.assignment_id, v_scope.principal_id, v_actor.user_id,
              l.opened_at, l.opened_at + interval '5 minutes'))
       AND (p_before_at IS NULL OR l.opened_at < p_before_at)
  ), edge AS (
    SELECT pg_catalog.min(f.opened_at) AS opened_at
      FROM (SELECT m.opened_at FROM mine m ORDER BY m.opened_at DESC LIMIT p_limit) f
  )
  SELECT m.id, m.opened_at, m.surface, m.reader_role,
         CASE WHEN m.reader_role = 'peer_reviewer' THEN NULL ELSE n.given_name END,
         CASE WHEN m.reader_role = 'peer_reviewer' THEN NULL ELSE n.family_name END
    FROM mine m
    CROSS JOIN edge e
    LEFT JOIN identity.person_name n ON n.user_id = m.reader_id AND n.institution_id = m.institution_id
   WHERE m.opened_at >= e.opened_at
   ORDER BY m.opened_at DESC, m.id DESC;
END
$$;

CREATE OR REPLACE FUNCTION app.worker_student_data_export_access_log(p_export_id uuid)
 RETURNS TABLE(entry_id uuid, opened_at timestamp with time zone, surface text, reader_role text, reader_given_name text, reader_family_name text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $$
  -- As app.read_my_access_log: the person's own works, and a team's shared document for the time they
  -- were a member.
  WITH opening AS (
    SELECT l.*, s.student_id
      FROM app.student_data_export_subject(p_export_id) s
      JOIN audit.access_log l ON l.institution_id = s.institution_id AND l.owner_id = s.student_id
    UNION ALL
    SELECT l.*, s.student_id
      FROM app.student_data_export_subject(p_export_id) s
      JOIN audit.access_log l ON l.institution_id = s.institution_id AND l.owner_id <> s.student_id
     WHERE l.assignment_id IN (
       SELECT e.assignment_id FROM institution.work_team_member_event e
        WHERE e.student_id = s.student_id AND e.institution_id = s.institution_id)
  ), work AS MATERIALIZED (
    SELECT w.assignment_id, w.owner_id, w.student_id,
           app.team_work_reach(w.assignment_id, w.owner_id, w.student_id) AS reach
      FROM (SELECT DISTINCT o.assignment_id, o.owner_id, o.student_id FROM opening o) w
  )
  SELECT l.id, l.opened_at, l.surface, l.reader_role,
         CASE WHEN l.reader_role = 'peer_reviewer' THEN NULL ELSE n.given_name END,
         CASE WHEN l.reader_role = 'peer_reviewer' THEN NULL ELSE n.family_name END
    FROM opening l
    JOIN work w ON w.assignment_id IS NOT DISTINCT FROM l.assignment_id AND w.owner_id = l.owner_id
    LEFT JOIN identity.person_name n ON n.user_id = l.reader_id AND n.institution_id = l.institution_id
   WHERE w.reach = 'all'
      OR (w.reach = 'member' AND app.team_record_shown(
            l.assignment_id, l.owner_id, l.student_id, l.opened_at, l.opened_at + interval '5 minutes'))
   ORDER BY l.opened_at DESC, l.id DESC
$$;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_evidence, ductus_identity;
RESET ROLE;

-- migrate:down
-- Local only; staging and production only go forward (docs/BACKEND.md §6).
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA app TO ductus_evidence, ductus_identity;
SET LOCAL ROLE ductus_identity;

CREATE OR REPLACE FUNCTION app.read_my_access_log(p_document_id text, p_limit integer, p_before_at timestamp with time zone, p_before_id uuid)
 RETURNS TABLE(entry_id uuid, opened_at timestamp with time zone, surface text, reader_role text, reader_given_name text, reader_family_name text)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $$
DECLARE
  v_actor record;
  v_scope record;
BEGIN
  SELECT * INTO v_actor FROM app.current_actor();
  IF v_actor.user_id IS NULL OR v_actor.institution_id IS NULL THEN
    RAISE EXCEPTION 'not authenticated' USING ERRCODE = 'ZD401';
  END IF;
  IF p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 100
     OR (p_before_at IS NULL) <> (p_before_id IS NULL) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  IF p_document_id IS NULL OR pg_catalog.length(p_document_id) NOT BETWEEN 1 AND 256
     OR p_document_id ~ '[[:cntrl:]]' OR p_document_id <> pg_catalog.btrim(p_document_id) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  -- The owner is the document's principal, decided once per call.
  SELECT * INTO v_scope FROM collaboration.document_scope(p_document_id);
  IF v_scope.principal_id IS DISTINCT FROM v_actor.user_id
     OR v_scope.institution_id IS DISTINCT FROM v_actor.institution_id THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  -- The owner filter holds even against a row with another owner. A page
  -- ends on an interval: it holds the whole interval of its p_limit-th row,
  -- so it may be longer than p_limit by the rest of that interval, and the
  -- next page takes only older intervals (opened_at < p_before_at). Openings
  -- are written only into the current interval, so one written after a page
  -- shows on a fresh first page, never in a continuation (QA c.6711590695).
  -- p_before_id stays the other half of the cursor, checked as a pair above.
  RETURN QUERY
  WITH mine AS (
    SELECT l.id, l.opened_at, l.surface, l.reader_role, l.reader_id, l.institution_id
      FROM audit.access_log l
     WHERE l.document_id = p_document_id AND l.institution_id = v_actor.institution_id
       AND l.owner_id = v_actor.user_id
       AND (p_before_at IS NULL OR l.opened_at < p_before_at)
  ), edge AS (
    SELECT pg_catalog.min(f.opened_at) AS opened_at
      FROM (SELECT m.opened_at FROM mine m ORDER BY m.opened_at DESC LIMIT p_limit) f
  )
  SELECT m.id, m.opened_at, m.surface, m.reader_role,
         CASE WHEN m.reader_role = 'peer_reviewer' THEN NULL ELSE n.given_name END,
         CASE WHEN m.reader_role = 'peer_reviewer' THEN NULL ELSE n.family_name END
    FROM mine m
    CROSS JOIN edge e
    LEFT JOIN identity.person_name n ON n.user_id = m.reader_id AND n.institution_id = m.institution_id
   WHERE m.opened_at >= e.opened_at
   ORDER BY m.opened_at DESC, m.id DESC;
END
$$;

CREATE OR REPLACE FUNCTION app.worker_student_data_export_access_log(p_export_id uuid)
 RETURNS TABLE(entry_id uuid, opened_at timestamp with time zone, surface text, reader_role text, reader_given_name text, reader_family_name text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $$
  SELECT l.id, l.opened_at, l.surface, l.reader_role,
         CASE WHEN l.reader_role = 'peer_reviewer' THEN NULL ELSE n.given_name END,
         CASE WHEN l.reader_role = 'peer_reviewer' THEN NULL ELSE n.family_name END
    FROM app.student_data_export_subject(p_export_id) s
    JOIN audit.access_log l ON l.institution_id = s.institution_id AND l.owner_id = s.student_id
    LEFT JOIN identity.person_name n ON n.user_id = l.reader_id AND n.institution_id = l.institution_id
   ORDER BY l.opened_at DESC, l.id DESC
$$;

RESET ROLE;
SET LOCAL ROLE ductus_evidence;

ALTER POLICY evidence_submission_read ON evidence.submission USING (
  ((institution_id, principal_id) = (
    SELECT (actor_row.actor).institution_id, (actor_row.actor).user_id
      FROM (SELECT app.current_actor() AS actor OFFSET 0) actor_row)));
ALTER POLICY evidence_submission_request_read ON evidence.submission_request USING (
  ((institution_id, principal_id) = (
    SELECT (actor_row.actor).institution_id, (actor_row.actor).user_id
      FROM (SELECT app.current_actor() AS actor OFFSET 0) actor_row)));
ALTER POLICY submission_receipt_issuance_read ON evidence.submission_receipt_issuance USING (
  ((institution_id, principal_id) = (
    SELECT (actor_row.actor).institution_id, (actor_row.actor).user_id
      FROM (SELECT app.current_actor() AS actor OFFSET 0) actor_row)));
ALTER POLICY evidence_submission_withdrawal_read ON evidence.submission_withdrawal USING (
  (institution_id = (SELECT app.current_institution_id())
    AND principal_id = (SELECT app.current_user_id())));
ALTER POLICY evidence_submission_return_read ON evidence.submission_return USING (
  (institution_id = (SELECT app.current_institution_id())
    AND principal_id = (SELECT app.current_user_id())));

CREATE OR REPLACE FUNCTION app.student_workspace()
 RETURNS TABLE(assignment_id uuid, course_id uuid, course_name text, academic_year text, title text, opens_at timestamp with time zone, due_at timestamp with time zone, current_version integer, acknowledged boolean, document_id text, server_revision bigint, submitted_revision bigint, submitted_at timestamp with time zone, after_deadline boolean)
 LANGUAGE plpgsql
 STABLE
 SET search_path TO ''
AS $$
DECLARE
  v_user uuid := app.current_user_id();
  v_institution uuid := app.current_institution_id();
BEGIN
  IF v_user IS NULL OR v_institution IS NULL THEN
    RAISE EXCEPTION 'not authenticated' USING ERRCODE = 'ZD401';
  END IF;
  -- A project holds the caller's work on one assignment (unique per
  -- assignment, institution and person); a submission is one per the same.
  RETURN QUERY
  SELECT a.id, c.id, c.name, c.academic_year, v.title, v.opens_at,
    coalesce(app.student_effective_due_at(a.id), v.due_at), a.current_version,
    EXISTS (
      SELECT 1 FROM institution.notice_acknowledgment n
       WHERE n.assignment_id = a.id AND n.version_no = a.current_version
         AND n.student_id = v_user AND n.institution_id = v_institution),
    d.id, d.current_revision, s.revision, s.requested_at, s.after_deadline
    FROM institution.course_member m
    JOIN institution.course c
      ON c.id = m.course_id AND c.institution_id = v_institution
    JOIN institution.assignment a
      ON a.course_id = c.id AND a.institution_id = v_institution
    JOIN institution.assignment_version v
      ON v.assignment_id = a.id AND v.version_no = a.current_version
    LEFT JOIN evidence.project p
      ON p.assignment_id = a.id AND p.institution_id = v_institution AND p.principal_id = v_user
    LEFT JOIN evidence.document d
      ON d.project_id = p.id AND d.institution_id = v_institution AND d.principal_id = v_user
    LEFT JOIN evidence.submission s
      ON s.assignment_id = a.id AND s.institution_id = v_institution AND s.principal_id = v_user
     AND NOT EXISTS (SELECT 1 FROM evidence.submission_withdrawal w WHERE w.submission_id = s.id)
     AND NOT EXISTS (SELECT 1 FROM evidence.submission_return rt WHERE rt.submission_id = s.id)
   WHERE m.user_id = v_user AND m.institution_id = v_institution
     AND m.role = 'student' AND m.member_to IS NULL
   ORDER BY a.id, d.id;
END
$$;

CREATE OR REPLACE FUNCTION app.work_submitted(p_assignment_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $$
  SELECT EXISTS (
    SELECT 1
      FROM app.current_actor() a
      JOIN evidence.submission s
        ON s.principal_id = a.user_id AND s.institution_id = a.institution_id
     WHERE s.assignment_id = p_assignment_id
       AND NOT evidence.submission_withdrawn(s.id)
  )
$$;

CREATE OR REPLACE FUNCTION app.student_own_archive_works()
 RETURNS TABLE(assignment_id uuid, document_id text, document_kind text, submitted_at timestamp with time zone[], after_deadline boolean[], withdrawn boolean[])
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $$
#variable_conflict use_column
DECLARE
  v_actor record;
BEGIN
  SELECT * INTO v_actor FROM app.current_actor();
  IF v_actor.user_id IS NULL OR v_actor.institution_id IS NULL THEN
    RAISE EXCEPTION 'not authenticated' USING ERRCODE = 'ZD401';
  END IF;
  -- One project per assignment, institution and person; its document is the
  -- work. Every submission of the caller on that assignment, oldest first,
  -- the withdrawn ones too (marked); only the time and the deadline flag.
  RETURN QUERY
  SELECT p.assignment_id, d.id, d.document_kind,
    coalesce(s.submitted_at, '{}'::timestamptz[]),
    coalesce(s.after_deadline, '{}'::boolean[]),
    coalesce(s.withdrawn, '{}'::boolean[])
    FROM evidence.project p
    JOIN evidence.document d
      ON d.project_id = p.id AND d.institution_id = p.institution_id AND d.principal_id = p.principal_id
    LEFT JOIN LATERAL (
      SELECT array_agg(x.requested_at ORDER BY x.requested_at, x.id) AS submitted_at,
             array_agg(x.after_deadline ORDER BY x.requested_at, x.id) AS after_deadline,
             array_agg(EXISTS (
               SELECT 1 FROM evidence.submission_withdrawal w
                WHERE w.submission_id = x.id AND w.institution_id = x.institution_id
                  AND w.principal_id = x.principal_id) ORDER BY x.requested_at, x.id) AS withdrawn
        FROM evidence.submission x
       WHERE x.assignment_id = p.assignment_id AND x.institution_id = p.institution_id
         AND x.principal_id = p.principal_id
    ) s ON true
   WHERE p.institution_id = v_actor.institution_id AND p.principal_id = v_actor.user_id
     AND p.assignment_id IS NOT NULL
   ORDER BY p.assignment_id, d.id;
END
$$;

CREATE OR REPLACE FUNCTION app.own_retention_works()
 RETURNS TABLE(assignment_id uuid, document_id text, deletes_at timestamp with time zone)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $$
#variable_conflict use_column
DECLARE
  v_actor record;
BEGIN
  SELECT * INTO v_actor FROM app.current_actor();
  IF v_actor.user_id IS NULL OR v_actor.institution_id IS NULL THEN
    RAISE EXCEPTION 'not authenticated' USING ERRCODE = 'ZD401';
  END IF;
  -- One project per assignment, institution and person; its document is the work (as
  -- app.student_own_archive_works). The date runs from the last live submission of the caller.
  RETURN QUERY
  SELECT w.assignment_id, w.document_id, w.deletes_at FROM (
    SELECT DISTINCT ON (p.assignment_id) p.assignment_id, d.id AS document_id,
           s.requested_at + make_interval(days => app.work_retention_days()) AS deletes_at
      FROM evidence.project p
      JOIN evidence.document d
        ON d.project_id = p.id AND d.institution_id = p.institution_id AND d.principal_id = p.principal_id
      CROSS JOIN LATERAL (
        SELECT x.requested_at FROM evidence.submission x
         WHERE x.assignment_id = p.assignment_id AND x.institution_id = p.institution_id
           AND x.principal_id = p.principal_id AND NOT evidence.submission_withdrawn(x.id)
         ORDER BY x.requested_at DESC, x.recorded_at DESC
         LIMIT 1
      ) s
     WHERE p.institution_id = v_actor.institution_id AND p.principal_id = v_actor.user_id
       AND p.assignment_id IS NOT NULL
     ORDER BY p.assignment_id, d.id
  ) w
  WHERE w.deletes_at IS NOT NULL;
END
$$;

DROP FUNCTION app.my_hidden_submission_records();
DROP FUNCTION app.my_workspace_works();
DROP FUNCTION app.my_team_works();
DROP FUNCTION app.team_submission_shown(uuid, uuid);
DROP FUNCTION app.team_record_shown(uuid, uuid, uuid, timestamptz, timestamptz);
RESET ROLE;
SET LOCAL ROLE ductus_identity;

DROP FUNCTION app.team_work_reach(uuid, uuid, uuid);
DROP FUNCTION app.work_team_member_during(uuid, uuid, uuid, timestamptz, timestamptz);

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_evidence, ductus_identity;
RESET ROLE;
