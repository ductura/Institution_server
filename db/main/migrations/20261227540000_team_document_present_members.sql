-- IP-13a (docs/contracts/work-team-v1.md, "Zajednički dokument"): a team's shared document is read
-- by the present members of the team only.
--
--   app.read_own_reconstruction_checkpoint   the text: under app.shared_document_team_of, as
--                                            app.evidence_visible_keys
--   app.student_own_work_heads               progress: under app.work_team_now, so that a holder who
--   app.student_own_work_pace_points         is in the team keeps it when the teacher turns teams off
--
-- A work with no row in evidence.team_document is its owner's, as before. Signatures, grants and
-- answers' shapes stay as they were.
-- migrate:up
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA app TO ductus_evidence;
SET LOCAL ROLE ductus_evidence;

CREATE OR REPLACE FUNCTION app.read_own_reconstruction_checkpoint(p_document_id text, p_revision bigint)
 RETURNS TABLE(revision bigint, segment_hash text, content_hash text, body text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $$
  SELECT c.revision, c.segment_hash, c.content_hash, c.body
    FROM app.current_actor() a
    JOIN evidence.reconstruction_checkpoint c
      ON c.institution_id = a.institution_id AND c.principal_id = a.user_id
   WHERE a.user_id IS NOT NULL
     AND c.document_id = p_document_id
     AND c.revision <= p_revision
     AND pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(c.body, 'UTF8')), 'hex') = c.content_hash
     AND NOT EXISTS (
       SELECT 1 FROM evidence.team_document t
        WHERE t.document_id = c.document_id AND t.institution_id = a.institution_id
          AND app.shared_document_team_of(t.assignment_id, a.user_id) IS DISTINCT FROM t.team_id)
   ORDER BY c.revision DESC
   LIMIT 1
$$;

CREATE OR REPLACE FUNCTION app.student_own_work_heads()
 RETURNS TABLE(assignment_id uuid, document_id text, current_revision bigint, content_hash text, last_edited_at timestamp with time zone)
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
  -- work (open_work writes both). The lowest document id if ever more than one.
  RETURN QUERY
  SELECT DISTINCT ON (p.assignment_id) p.assignment_id, d.id, d.current_revision,
         r.content_hash, r.created_at
    FROM evidence.project p
    JOIN evidence.document d
      ON d.project_id = p.id AND d.institution_id = p.institution_id AND d.principal_id = p.principal_id
    JOIN evidence.document_revision r
      ON r.document_id = d.id AND r.institution_id = d.institution_id AND r.revision = d.current_revision
   WHERE p.institution_id = v_actor.institution_id AND p.principal_id = v_actor.user_id
     AND p.assignment_id IS NOT NULL
     AND NOT EXISTS (
       SELECT 1 FROM evidence.team_document t
        WHERE t.document_id = d.id AND t.institution_id = v_actor.institution_id
          AND app.work_team_now(t.assignment_id, v_actor.user_id) IS DISTINCT FROM t.team_id)
   ORDER BY p.assignment_id, d.id;
END
$$;

CREATE OR REPLACE FUNCTION app.student_own_work_pace_points(p_assignment_id uuid, p_from date, p_to date)
 RETURNS TABLE(document_id text, day date, revision bigint, content_hash text)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $$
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
     AND NOT EXISTS (
       SELECT 1 FROM evidence.team_document t
        WHERE t.document_id = d.id AND t.institution_id = v_actor.institution_id
          AND app.work_team_now(t.assignment_id, v_actor.user_id) IS DISTINCT FROM t.team_id)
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

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_evidence;
RESET ROLE;

-- migrate:down
-- Local only; staging and production only go forward (docs/BACKEND.md §6).
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA app TO ductus_evidence;
SET LOCAL ROLE ductus_evidence;

CREATE OR REPLACE FUNCTION app.read_own_reconstruction_checkpoint(p_document_id text, p_revision bigint)
 RETURNS TABLE(revision bigint, segment_hash text, content_hash text, body text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $$
  SELECT c.revision, c.segment_hash, c.content_hash, c.body
    FROM app.current_actor() a
    JOIN evidence.reconstruction_checkpoint c
      ON c.institution_id = a.institution_id AND c.principal_id = a.user_id
   WHERE a.user_id IS NOT NULL
     AND c.document_id = p_document_id
     AND c.revision <= p_revision
     AND pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(c.body, 'UTF8')), 'hex') = c.content_hash
   ORDER BY c.revision DESC
   LIMIT 1
$$;

CREATE OR REPLACE FUNCTION app.student_own_work_heads()
 RETURNS TABLE(assignment_id uuid, document_id text, current_revision bigint, content_hash text, last_edited_at timestamp with time zone)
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
  -- work (open_work writes both). The lowest document id if ever more than one.
  RETURN QUERY
  SELECT DISTINCT ON (p.assignment_id) p.assignment_id, d.id, d.current_revision,
         r.content_hash, r.created_at
    FROM evidence.project p
    JOIN evidence.document d
      ON d.project_id = p.id AND d.institution_id = p.institution_id AND d.principal_id = p.principal_id
    JOIN evidence.document_revision r
      ON r.document_id = d.id AND r.institution_id = d.institution_id AND r.revision = d.current_revision
   WHERE p.institution_id = v_actor.institution_id AND p.principal_id = v_actor.user_id
     AND p.assignment_id IS NOT NULL
   ORDER BY p.assignment_id, d.id;
END
$$;

CREATE OR REPLACE FUNCTION app.student_own_work_pace_points(p_assignment_id uuid, p_from date, p_to date)
 RETURNS TABLE(document_id text, day date, revision bigint, content_hash text)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $$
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

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_evidence;
RESET ROLE;
