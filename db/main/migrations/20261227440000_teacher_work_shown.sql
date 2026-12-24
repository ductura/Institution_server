-- migrate:up
-- One work as its teacher is shown it (anonymous grading, S8c). app.teacher_work_get stays as it is
-- for the server's own reads by the permanent id; this one answers with the ids the caller may see.
-- While the names of the assignment are hidden there is no name; when the labels are in use too
-- (work_refs_hide), the ids are labels, the neighbours follow the order of the labels, and the
-- state does not tell that the work came after the deadline. Everywhere else the answer is that of
-- teacher_work_get, row for row. The parameter is the permanent id, which the server gets from
-- resolve_work_ref in the same transaction. No session: ZD401.
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA app TO ductus_identity;
SET LOCAL ROLE ductus_identity;

CREATE FUNCTION app.teacher_work_shown(p_document_id text)
RETURNS TABLE (
  document_id text, student_id uuid, given_name text, family_name text, assignment_id uuid,
  state text, prev_document_id text, next_document_id text
)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
#variable_conflict use_column
DECLARE
  v_work record;
BEGIN
  SELECT * INTO v_work FROM app.teacher_work_get(p_document_id);
  IF NOT FOUND THEN
    RETURN;
  END IF;
  IF NOT collaboration.work_refs_hide(v_work.assignment_id) THEN
    RETURN QUERY
    SELECT v_work.document_id, v_work.student_id,
           CASE WHEN h.hides THEN NULL ELSE v_work.given_name END,
           CASE WHEN h.hides THEN NULL ELSE v_work.family_name END,
           v_work.assignment_id, v_work.state, v_work.prev_document_id, v_work.next_document_id
      FROM (SELECT collaboration.anonymous_grading_hides(v_work.assignment_id) AS hides) h;
    RETURN;
  END IF;
  RETURN QUERY
  WITH shown AS (
    SELECT r.document_id AS doc_id, r.shown_id,
           pg_catalog.lag(r.shown_id) OVER (ORDER BY r.shown_id COLLATE "C") AS prev_id,
           pg_catalog.lead(r.shown_id) OVER (ORDER BY r.shown_id COLLATE "C") AS next_id
      FROM collaboration.shown_work_refs(
             ARRAY(SELECT w.document_id FROM app.assignment_works(v_work.assignment_id) w)) r
  )
  SELECT s.shown_id, t.shown_id, NULL::text, NULL::text, v_work.assignment_id,
         CASE WHEN v_work.state <> 'nakon_roka' THEN v_work.state
              WHEN r.state = 'ceka' THEN 'ceka' ELSE 'predano' END,
         s.prev_id, s.next_id
    FROM shown s
    CROSS JOIN collaboration.shown_student_refs(v_work.assignment_id, ARRAY[v_work.student_id]) t
    LEFT JOIN LATERAL app.submission_state_of(v_work.assignment_id, v_work.student_id) r ON true
   WHERE s.doc_id = v_work.document_id;
END
$$;
REVOKE ALL ON FUNCTION app.teacher_work_shown(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.teacher_work_shown(text) TO ductus_app;

SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_identity;
RESET ROLE;

-- migrate:down
-- Local only; staging and production only go forward (docs/BACKEND.md §6).
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA app TO ductus_identity;
SET LOCAL ROLE ductus_identity;
DROP FUNCTION app.teacher_work_shown(text);
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_identity;
RESET ROLE;
