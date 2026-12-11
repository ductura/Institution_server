-- migrate:up
-- SRV-TEMPO-PISANJA-RUTA (Ductus#2071, Daniel 11 Dec 2026 through Graditelj,
-- c.7627669847): the read behind the student's writing pace. For one
-- assignment the caller is an open student of, the scope and deadline of the
-- assignment and, of the caller's own work only, the saved versions that say
-- where each day ended:
--
--   app.student_own_work_pace_points   the caller's own work on the
--                                      assignment: per Europe/Zagreb day from
--                                      p_from to p_to, the highest revision
--                                      that has a kept checkpoint, and the one
--                                      highest before p_from (the starting count)
--   institution.student_writing_pace   one row: the kind of document, word_min
--                                      and word_max of the current version, the
--                                      caller's effective deadline
--                                      (institution.effective_due_at, an
--                                      extension when there is one), today's
--                                      day, the first day of the history and
--                                      the points above as arrays
--
-- Rows: one when the assignment is one institution.student_assignments() gives
-- the caller (the same predicate: an open student membership of its course in
-- the caller's institution), none otherwise, so a teacher, a student of another
-- course, another institution and an unknown assignment all read nothing (the
-- route's 404). The caller comes from the session only (current_actor,
-- require_actor), never a parameter; ZD401 without a live session.
--
-- No text of the work leaves the database here: only document id, revision,
-- content hash and day. The server reads the bodies through the existing
-- owner read of the checkpoints (app.read_replay_checkpoints; a student's read
-- writes no access log) and returns only word counts. Both functions are
-- STABLE and write nothing; no table, policy or grant on a table changes.
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA app TO ductus_evidence;
GRANT CREATE ON SCHEMA institution TO ductus_identity;

SET LOCAL ROLE ductus_evidence;

CREATE FUNCTION app.student_own_work_pace_points(p_assignment_id uuid, p_from date, p_to date)
RETURNS TABLE (document_id text, day date, revision bigint, content_hash text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
#variable_conflict use_column
DECLARE
  v_actor record;
  v_document text;
BEGIN
  SELECT * INTO v_actor FROM app.current_actor();
  IF v_actor.user_id IS NULL OR v_actor.institution_id IS NULL THEN
    RAISE EXCEPTION 'not authenticated' USING ERRCODE = 'ZD401';
  END IF;
  IF p_assignment_id IS NULL OR p_from IS NULL OR p_to IS NULL OR p_from > p_to THEN
    RETURN;
  END IF;
  -- The caller's own work on the assignment, as app.student_own_work_heads:
  -- the lowest document id if ever more than one.
  SELECT d.id INTO v_document
    FROM evidence.project p
    JOIN evidence.document d
      ON d.project_id = p.id AND d.institution_id = p.institution_id AND d.principal_id = p.principal_id
   WHERE p.institution_id = v_actor.institution_id AND p.principal_id = v_actor.user_id
     AND p.assignment_id = p_assignment_id
   ORDER BY d.id
   LIMIT 1;
  IF v_document IS NULL THEN
    RETURN;
  END IF;
  RETURN QUERY
  WITH kept AS (
    SELECT c.revision AS k_revision, c.content_hash AS k_hash,
           (r.created_at AT TIME ZONE 'Europe/Zagreb')::date AS k_day
      FROM evidence.document_checkpoint c
      JOIN evidence.document_revision r
        ON r.document_id = c.document_id AND r.institution_id = c.institution_id
       AND r.revision = c.revision AND r.content_hash = c.content_hash
     WHERE c.document_id = v_document AND c.institution_id = v_actor.institution_id
       AND r.principal_id = v_actor.user_id
  ), in_window AS (
    SELECT DISTINCT ON (k.k_day) k.k_day, k.k_revision, k.k_hash
      FROM kept k
     WHERE k.k_day BETWEEN p_from AND p_to
     ORDER BY k.k_day, k.k_revision DESC
  ), before_window AS (
    SELECT k.k_day, k.k_revision, k.k_hash
      FROM kept k
     WHERE k.k_day < p_from
     ORDER BY k.k_revision DESC
     LIMIT 1
  )
  SELECT v_document, w.k_day, w.k_revision, w.k_hash
    FROM (SELECT * FROM before_window UNION ALL SELECT * FROM in_window) w
   ORDER BY w.k_day, w.k_revision;
END
$$;
REVOKE ALL ON FUNCTION app.student_own_work_pace_points(uuid, date, date) FROM PUBLIC;
-- Only the pace function below calls it; the web role does not.
GRANT EXECUTE ON FUNCTION app.student_own_work_pace_points(uuid, date, date) TO ductus_identity;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
SET LOCAL ROLE ductus_identity;

CREATE FUNCTION institution.student_writing_pace(p_assignment_id uuid)
RETURNS TABLE (
  document_kind text,
  word_min integer,
  word_max integer,
  due_at timestamptz,
  today date,
  history_from date,
  document_id text,
  point_days date[],
  point_revisions bigint[],
  point_hashes text[]
)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
#variable_conflict use_column
DECLARE
  v_user uuid;
  v_institution uuid;
  v_today date;
  v_from date;
BEGIN
  -- ZD401 without a live session.
  SELECT r.user_id, r.institution_id INTO v_user, v_institution FROM institution.require_actor() r;
  IF p_assignment_id IS NULL THEN
    RETURN;
  END IF;
  -- The day the student asks on, and a history of 30 days ending today.
  v_today := (pg_catalog.now() AT TIME ZONE 'Europe/Zagreb')::date;
  v_from := v_today - 29;
  RETURN QUERY
  SELECT a.document_kind, v.word_min, v.word_max, institution.effective_due_at(a.id, v_user),
         v_today, v_from, pt.p_document, coalesce(pt.p_days, '{}'::date[]),
         coalesce(pt.p_revisions, '{}'::bigint[]), coalesce(pt.p_hashes, '{}'::text[])
    FROM institution.course_member m
    JOIN institution.course c
      ON c.id = m.course_id AND c.institution_id = v_institution
    JOIN institution.assignment a
      ON a.course_id = c.id AND a.institution_id = v_institution
    JOIN institution.assignment_version v
      ON v.assignment_id = a.id AND v.version_no = a.current_version
    LEFT JOIN LATERAL (
      SELECT min(x.document_id) AS p_document,
             array_agg(x.day ORDER BY x.day, x.revision) AS p_days,
             array_agg(x.revision ORDER BY x.day, x.revision) AS p_revisions,
             array_agg(x.content_hash ORDER BY x.day, x.revision) AS p_hashes
        FROM app.student_own_work_pace_points(a.id, v_from, v_today) x
    ) pt ON true
   WHERE a.id = p_assignment_id
     AND m.user_id = v_user AND m.institution_id = v_institution
     AND m.role = 'student' AND m.member_to IS NULL
   LIMIT 1;
END
$$;
REVOKE ALL ON FUNCTION institution.student_writing_pace(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION institution.student_writing_pace(uuid) TO ductus_app;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_evidence;
REVOKE CREATE ON SCHEMA institution FROM ductus_identity;

-- migrate:down
-- Local only; staging and production only go forward (docs/BACKEND.md §6).
SET LOCAL ROLE ductus_migrator;
SET LOCAL ROLE ductus_identity;
DROP FUNCTION institution.student_writing_pace(uuid);
RESET ROLE;
SET LOCAL ROLE ductus_migrator;
SET LOCAL ROLE ductus_evidence;
DROP FUNCTION app.student_own_work_pace_points(uuid, date, date);
RESET ROLE;
