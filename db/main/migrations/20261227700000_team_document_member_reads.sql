-- IP-13a (docs/contracts/work-team-v1.md, "Zajednički dokument"): every present member of a team
-- reads the team's shared document as its holder does.
--
--   app.read_own_reconstruction_checkpoint    the text of an earlier version
--   app.student_own_work_heads                progress on the assignment
--   app.student_own_work_pace_points          the pace of the work
--   institution.student_assignment_progress   whether there is feedback on the work
--   app.work_lekta_revision_texts             the saved text the server checks Lekta changes against
--
--   app.work_team_now is the team of a student of the assignment: a shared document is read, by its
-- holder too, only by a person who is both in the team and in the course.
--
-- Reads only, and only a document with a row in evidence.team_document. A work with none is its
-- owner's, as before. Signatures, grants and answers' shapes stay as they were.
-- migrate:up
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA app TO ductus_evidence, ductus_identity;
GRANT CREATE ON SCHEMA institution TO ductus_identity;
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
      ON c.institution_id = a.institution_id
    LEFT JOIN evidence.team_document t
      ON t.document_id = c.document_id AND t.institution_id = c.institution_id
   WHERE a.user_id IS NOT NULL
     AND c.document_id = p_document_id
     AND c.revision <= p_revision
     AND pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(c.body, 'UTF8')), 'hex') = c.content_hash
     -- A team's document: its present members. Any other: the person whose it is.
     AND CASE WHEN t.document_id IS NULL THEN c.principal_id = a.user_id
              ELSE t.team_id = app.shared_document_team_of(t.assignment_id, a.user_id) END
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
  v_teams uuid[];
BEGIN
  SELECT * INTO v_actor FROM app.current_actor();
  IF v_actor.user_id IS NULL OR v_actor.institution_id IS NULL THEN
    RAISE EXCEPTION 'not authenticated' USING ERRCODE = 'ZD401';
  END IF;
  v_teams := app.actor_shared_document_teams();
  -- One project per assignment, institution and person; its document is the
  -- work (open_work writes both). For a present member of a team with a shared
  -- document the work is the team's document, before any work of their own.
  -- The lowest document id if ever more than one.
  RETURN QUERY
  SELECT DISTINCT ON (w.w_assignment) w.w_assignment, d.id, d.current_revision,
         r.content_hash, r.created_at
    FROM (SELECT p.assignment_id AS w_assignment, o.id AS w_document, false AS w_team
            FROM evidence.project p
            JOIN evidence.document o
              ON o.project_id = p.id AND o.institution_id = p.institution_id AND o.principal_id = p.principal_id
           WHERE p.institution_id = v_actor.institution_id AND p.principal_id = v_actor.user_id
             AND p.assignment_id IS NOT NULL
             AND NOT EXISTS (
               SELECT 1 FROM evidence.team_document t
                WHERE t.document_id = o.id AND t.institution_id = v_actor.institution_id
                  AND app.work_team_now(t.assignment_id, v_actor.user_id) IS DISTINCT FROM t.team_id)
          UNION ALL
          SELECT t.assignment_id, t.document_id, true
            FROM evidence.team_document t
           WHERE t.institution_id = v_actor.institution_id AND t.team_id = ANY (v_teams)) w
    JOIN evidence.document d
      ON d.id = w.w_document AND d.institution_id = v_actor.institution_id
    JOIN evidence.document_revision r
      ON r.document_id = d.id AND r.institution_id = d.institution_id AND r.revision = d.current_revision
   ORDER BY w.w_assignment, w.w_team DESC, d.id;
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
  v_principal uuid;
BEGIN
  SELECT * INTO v_actor FROM app.current_actor();
  IF v_actor.user_id IS NULL OR v_actor.institution_id IS NULL THEN
    RAISE EXCEPTION 'not authenticated' USING ERRCODE = 'ZD401';
  END IF;
  IF p_assignment_id IS NULL OR p_from IS NULL OR p_to IS NULL OR p_from > p_to THEN
    RETURN;
  END IF;
  -- The work app.student_own_work_heads names: the shared document of the
  -- caller's present team, else the caller's own (the lowest document id if
  -- ever more than one). Its rows carry the document's principal.
  SELECT d.id, d.principal_id INTO v_document, v_principal
    FROM evidence.team_document t
    JOIN evidence.document d
      ON d.id = t.document_id AND d.institution_id = t.institution_id
   WHERE t.institution_id = v_actor.institution_id AND t.assignment_id = p_assignment_id
     AND t.team_id = app.shared_document_team_of(p_assignment_id, v_actor.user_id);
  IF v_document IS NULL THEN
    SELECT d.id, d.principal_id INTO v_document, v_principal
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
  END IF;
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
       AND r.principal_id = v_principal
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
SET LOCAL ROLE ductus_identity;

-- The team a student of the assignment is in now, whether or not teams are switched on.
CREATE OR REPLACE FUNCTION app.work_team_now(p_assignment_id uuid, p_user_id uuid) RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT m.team_id FROM institution.work_team_members_now(p_assignment_id) m WHERE m.student_id = p_user_id
    AND institution.work_relation(p_user_id, p_assignment_id) = 'student'
$$;

CREATE OR REPLACE FUNCTION institution.student_assignment_progress()
 RETURNS TABLE(assignment_id uuid, document_kind text, document_id text, current_revision bigint, content_hash text, last_edited_at timestamp with time zone, has_feedback boolean, feedback_unread boolean)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $$
#variable_conflict use_column
DECLARE
  v_user uuid;
  v_institution uuid;
BEGIN
  -- ZD401 without a live session.
  SELECT r.user_id, r.institution_id INTO v_user, v_institution FROM institution.require_actor() r;
  RETURN QUERY
  WITH heads AS (
    SELECT h.assignment_id AS h_assignment, h.document_id AS h_document,
           h.current_revision AS h_revision, h.content_hash AS h_hash, h.last_edited_at AS h_at
      FROM app.student_own_work_heads() h
  )
  SELECT a.id, a.document_kind, h.h_document, h.h_revision, h.h_hash, h.h_at,
         coalesce(f.f_any, false), coalesce(f.f_unread, false)
    FROM institution.course_member m
    JOIN institution.course c
      ON c.id = m.course_id AND c.institution_id = v_institution
    JOIN institution.assignment a
      ON a.course_id = c.id AND a.institution_id = v_institution
    JOIN institution.assignment_version v
      ON v.assignment_id = a.id AND v.version_no = a.current_version
    LEFT JOIN heads h ON h.h_assignment = a.id
    -- What was sent on a work is kept under the document's principal, also when
    -- a member of the team reads it; what is seen stays each person's own.
    LEFT JOIN LATERAL collaboration.document_scope(h.h_document) o ON h.h_document IS NOT NULL
    LEFT JOIN LATERAL (
      SELECT count(*) > 0 AS f_any,
             coalesce(bool_or(NOT EXISTS (
               SELECT 1 FROM collaboration.work_item_seen s
                WHERE s.item_kind = i.i_kind AND s.item_id = i.i_id AND s.viewer_id = v_user
                  AND s.institution_id = v_institution)), false) AS f_unread
        FROM (
          SELECT 'comment'::text AS i_kind, cm.id AS i_id
            FROM collaboration.comment cm
            JOIN collaboration.comment_thread t
              ON t.id = cm.thread_id AND t.institution_id = cm.institution_id
           WHERE t.document_id = h.h_document AND t.institution_id = v_institution
             AND t.owner_id = o.principal_id AND cm.author_role = 'teacher' AND cm.author_id <> v_user
             AND cm.published_at IS NOT NULL AND cm.deleted_at IS NULL
          UNION ALL
          SELECT 'revision_request'::text, rr.id
            FROM collaboration.revision_request rr
           WHERE rr.document_id = h.h_document AND rr.institution_id = v_institution
             AND rr.owner_id = o.principal_id AND rr.state <> 'withdrawn' AND rr.created_by <> v_user
          UNION ALL
          SELECT 'milestone_revision'::text, e.id
            FROM institution.work_milestone_event e
           WHERE e.document_id = h.h_document AND e.institution_id = v_institution
             AND e.kind = 'revision_requested' AND e.actor_id <> v_user
        ) i
       WHERE h.h_document IS NOT NULL
    ) f ON true
   WHERE m.user_id = v_user AND m.institution_id = v_institution
     AND m.role = 'student' AND m.member_to IS NULL
   ORDER BY a.id;
END
$$;

CREATE OR REPLACE FUNCTION app.work_lekta_revision_texts(p_document_id text, p_revision bigint)
 RETURNS TABLE(revision bigint, body text)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $$
DECLARE
  v_user uuid;
BEGIN
  SELECT q.user_id INTO v_user FROM institution.require_actor() q;
  IF p_revision IS NULL OR p_revision NOT BETWEEN 0 AND 9007199254740991 THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  -- A present member of the team reads the team's document as its student does;
  -- everyone else goes through the owner's check.
  IF NOT EXISTS (
    SELECT 1 FROM app.student_own_work_heads() h
     CROSS JOIN LATERAL collaboration.document_scope(h.document_id) o
     WHERE h.document_id = p_document_id AND o.principal_id <> v_user) THEN
    PERFORM app.origin_work_access(p_document_id, true);
  END IF;
  RETURN QUERY SELECT * FROM app.lekta_revision_texts_of(p_document_id, p_revision);
END
$$;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA institution FROM ductus_identity;
REVOKE CREATE ON SCHEMA app FROM ductus_evidence, ductus_identity;
RESET ROLE;

-- migrate:down
-- Local only; staging and production only go forward (docs/BACKEND.md §6).
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA app TO ductus_evidence, ductus_identity;
GRANT CREATE ON SCHEMA institution TO ductus_identity;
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
SET LOCAL ROLE ductus_identity;

CREATE OR REPLACE FUNCTION app.work_team_now(p_assignment_id uuid, p_user_id uuid) RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT m.team_id FROM institution.work_team_members_now(p_assignment_id) m WHERE m.student_id = p_user_id
$$;

CREATE OR REPLACE FUNCTION institution.student_assignment_progress()
 RETURNS TABLE(assignment_id uuid, document_kind text, document_id text, current_revision bigint, content_hash text, last_edited_at timestamp with time zone, has_feedback boolean, feedback_unread boolean)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $$
#variable_conflict use_column
DECLARE
  v_user uuid;
  v_institution uuid;
BEGIN
  -- ZD401 without a live session.
  SELECT r.user_id, r.institution_id INTO v_user, v_institution FROM institution.require_actor() r;
  RETURN QUERY
  WITH heads AS (
    SELECT h.assignment_id AS h_assignment, h.document_id AS h_document,
           h.current_revision AS h_revision, h.content_hash AS h_hash, h.last_edited_at AS h_at
      FROM app.student_own_work_heads() h
  )
  SELECT a.id, a.document_kind, h.h_document, h.h_revision, h.h_hash, h.h_at,
         coalesce(f.f_any, false), coalesce(f.f_unread, false)
    FROM institution.course_member m
    JOIN institution.course c
      ON c.id = m.course_id AND c.institution_id = v_institution
    JOIN institution.assignment a
      ON a.course_id = c.id AND a.institution_id = v_institution
    JOIN institution.assignment_version v
      ON v.assignment_id = a.id AND v.version_no = a.current_version
    LEFT JOIN heads h ON h.h_assignment = a.id
    LEFT JOIN LATERAL (
      SELECT count(*) > 0 AS f_any,
             coalesce(bool_or(NOT EXISTS (
               SELECT 1 FROM collaboration.work_item_seen s
                WHERE s.item_kind = i.i_kind AND s.item_id = i.i_id AND s.viewer_id = v_user
                  AND s.institution_id = v_institution)), false) AS f_unread
        FROM (
          SELECT 'comment'::text AS i_kind, cm.id AS i_id
            FROM collaboration.comment cm
            JOIN collaboration.comment_thread t
              ON t.id = cm.thread_id AND t.institution_id = cm.institution_id
           WHERE t.document_id = h.h_document AND t.institution_id = v_institution
             AND t.owner_id = v_user AND cm.author_role = 'teacher' AND cm.author_id <> v_user
             AND cm.published_at IS NOT NULL AND cm.deleted_at IS NULL
          UNION ALL
          SELECT 'revision_request'::text, rr.id
            FROM collaboration.revision_request rr
           WHERE rr.document_id = h.h_document AND rr.institution_id = v_institution
             AND rr.owner_id = v_user AND rr.state <> 'withdrawn' AND rr.created_by <> v_user
          UNION ALL
          SELECT 'milestone_revision'::text, e.id
            FROM institution.work_milestone_event e
           WHERE e.document_id = h.h_document AND e.institution_id = v_institution
             AND e.kind = 'revision_requested' AND e.actor_id <> v_user
        ) i
       WHERE h.h_document IS NOT NULL
    ) f ON true
   WHERE m.user_id = v_user AND m.institution_id = v_institution
     AND m.role = 'student' AND m.member_to IS NULL
   ORDER BY a.id;
END
$$;

CREATE OR REPLACE FUNCTION app.work_lekta_revision_texts(p_document_id text, p_revision bigint)
 RETURNS TABLE(revision bigint, body text)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $$
DECLARE
  v_access record;
BEGIN
  PERFORM institution.require_actor();
  IF p_revision IS NULL OR p_revision NOT BETWEEN 0 AND 9007199254740991 THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  SELECT * INTO v_access FROM app.origin_work_access(p_document_id, true);
  RETURN QUERY SELECT * FROM app.lekta_revision_texts_of(p_document_id, p_revision);
END
$$;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA institution FROM ductus_identity;
REVOKE CREATE ON SCHEMA app FROM ductus_evidence, ductus_identity;
RESET ROLE;
