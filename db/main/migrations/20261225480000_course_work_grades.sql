-- migrate:up
-- SRV-OCJENE-KOLEGIJ-POPIS (Ductus#2074 c.7865232707; proposal c.7672441555): a teacher of a course
-- reads the working grades already written for the works of the course, so the ISVU screen
-- (teacher.isvu-grades-preview.post) can start from them instead of a blank form. Read only:
-- nothing is written, sent to ISVU or computed. The working grade stays what it is
-- (20261222040000): never the official grade, which is entered in ISVU (PG-10).
--
-- One row per work of the course that has a grade: the latest row of its chain (the one no other
-- row follows), as teacher.work-grade.get calls it current, published or not. No sum, average,
-- distribution or ranking, and the rows are never ordered by grade (docs/contracts/isvu-v1.md §3):
-- by assignment, then student, then work. No name and no reason: the student is an id, which the
-- course roster names.
--
-- Who: a teacher of the course (institution.isvu_grade_export_teacher, the gate of the ISVU export
-- this list serves: holder or member of the teaching team with a teacher role in force). A course
-- of another institution, or none, is ZD404; an administrator, a student, a seminar group teacher
-- who is not a teacher of the course and a teacher of another course are ZD403 (C-23: the relation
-- decides, never the role alone). Inside the course each row also needs the relation to its work
-- that the per-work read needs (collaboration.actor_role = 'teacher'): a work its student started
-- before the teacher joined the course is left out unless a seminar group gives the relation, as
-- teacher.work-grade.get answers 404 for it. A practice assignment, a mentorship and a work that
-- is gone (or no longer the same student's work on the same assignment) are left out.
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA collaboration TO ductus_identity;
SET LOCAL ROLE ductus_identity;

-- The list reads the grades of the course's assignments; the table had an index of the work only.
-- squawk-ignore require-concurrent-index-creation
CREATE INDEX work_grade_assignment ON collaboration.work_grade (assignment_id, institution_id);

CREATE FUNCTION collaboration.read_course_work_grades(p_course_id uuid)
RETURNS TABLE (assignment_id uuid, document_id text, student_id uuid, grade text,
               published boolean, recorded_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_actor record;
BEGIN
  SELECT * INTO v_actor FROM institution.isvu_grade_export_teacher(p_course_id);
  RETURN QUERY
    SELECT g.assignment_id, g.document_id, g.owner_id, g.grade, g.published, g.recorded_at
      FROM collaboration.work_grade g
      JOIN institution.assignment a
        ON a.id = g.assignment_id AND a.institution_id = g.institution_id
      CROSS JOIN LATERAL collaboration.document_scope(g.document_id) d
     WHERE g.institution_id = v_actor.institution_id
       AND a.course_id = p_course_id AND NOT a.is_practice
       AND NOT EXISTS (
         SELECT 1 FROM collaboration.work_grade n
          WHERE n.replaces_id = g.id AND n.institution_id = g.institution_id)
       AND d.institution_id = g.institution_id AND d.assignment_id = g.assignment_id
       AND d.principal_id = g.owner_id
       AND collaboration.actor_role(g.institution_id, g.assignment_id, g.owner_id) = 'teacher'
     ORDER BY g.assignment_id, g.owner_id, g.document_id;
END
$$;

REVOKE ALL ON FUNCTION collaboration.read_course_work_grades(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION collaboration.read_course_work_grades(uuid) TO ductus_app;

SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA collaboration FROM ductus_identity;
RESET ROLE;

-- migrate:down
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA collaboration TO ductus_identity;
SET LOCAL ROLE ductus_identity;
DROP FUNCTION collaboration.read_course_work_grades(uuid);
DROP INDEX collaboration.work_grade_assignment;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA collaboration FROM ductus_identity;
RESET ROLE;
