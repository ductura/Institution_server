-- migrate:up
-- SRV-MOJI-ZADACI-NAPREDAK (Ductus#2063 c.7411124023; owner through Design
-- Studio, 4 Dec 2026, the card "Moji zadaci" on the student's home page): per
-- assignment of the caller's open student courses, how far the caller's own
-- work is, without any text of the work:
--
--   app.student_own_work_heads             the caller's own works: document,
--                                          current revision, its content hash
--                                          and the time it was written
--   institution.student_assignment_progress  per assignment: the kind of
--                                          document, the head of the caller's
--                                          own work, and whether a teacher's
--                                          feedback exists and is unread
--
-- Rows: exactly the assignments of institution.student_assignments() (the
-- same predicate and joins: the caller's open student membership of a course
-- of the caller's institution, the assignment's current version), so no one
-- sees an assignment they did not see before (NAS-R20: no wider access).
-- The work is only ever the caller's own: evidence.project and evidence.document
-- of principal = the caller. No other student's work, no teacher and no
-- administrator gets a row of another person: the caller comes from the
-- session only (current_actor, require_actor), never a parameter. ZD401
-- without a live session.
--
-- Teacher feedback on the caller's own work, the items the student owner can
-- open and mark seen (collaboration.mark_work_items_seen, MK-11), authored by
-- someone other than the caller:
--   * a published, not deleted comment of a teacher (author_role 'teacher');
--   * a revision request that is not withdrawn;
--   * a milestone event 'revision_requested'.
-- Unread: at least one of those items has no collaboration.work_item_seen row
-- of the caller. Messages (collaboration.work_message) are a conversation with
-- their own counters and are not feedback here.
--
-- Nothing is written; both functions are STABLE and return no text of a work,
-- no comment body and no other person's id. The content hash goes to the
-- server only, which reads the word count through the existing owner read of
-- the checkpoint (app.read_replay_checkpoints) and returns only the number.
-- No table, policy or grant on a table changes.
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA app TO ductus_evidence;
GRANT CREATE ON SCHEMA institution TO ductus_identity;

SET LOCAL ROLE ductus_evidence;

CREATE FUNCTION app.student_own_work_heads()
RETURNS TABLE (
  assignment_id uuid,
  document_id text,
  current_revision bigint,
  content_hash text,
  last_edited_at timestamptz
)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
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
REVOKE ALL ON FUNCTION app.student_own_work_heads() FROM PUBLIC;
-- Only the progress function below calls it; the web role does not.
GRANT EXECUTE ON FUNCTION app.student_own_work_heads() TO ductus_identity;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
SET LOCAL ROLE ductus_identity;

CREATE FUNCTION institution.student_assignment_progress()
RETURNS TABLE (
  assignment_id uuid,
  document_kind text,
  document_id text,
  current_revision bigint,
  content_hash text,
  last_edited_at timestamptz,
  has_feedback boolean,
  feedback_unread boolean
)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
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
REVOKE ALL ON FUNCTION institution.student_assignment_progress() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION institution.student_assignment_progress() TO ductus_app;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_evidence;
REVOKE CREATE ON SCHEMA institution FROM ductus_identity;

-- migrate:down
-- Local only; staging and production only go forward (docs/BACKEND.md §6).
SET LOCAL ROLE ductus_migrator;
SET LOCAL ROLE ductus_identity;
DROP FUNCTION institution.student_assignment_progress();
RESET ROLE;
SET LOCAL ROLE ductus_migrator;
SET LOCAL ROLE ductus_evidence;
DROP FUNCTION app.student_own_work_heads();
RESET ROLE;
