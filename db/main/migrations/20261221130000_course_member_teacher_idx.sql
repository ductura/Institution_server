-- migrate:up
-- SRV-NAST-INDEKS (finding docs/nalazi/nacionalni-opseg/nac-f3-1000.md, section 2): the
-- teachers of a course are looked up by (course_id, role = 'teacher', member_to IS NULL), for
-- example in institution.student_assignments (20261220890000), once per assignment row of every
-- student's list. The only index on course_id was course_member_open_idx (course_id, user_id)
-- WHERE member_to IS NULL, so the lookup read every open member of the course and dropped the
-- students afterwards: the cost grew with the size of the course (about 2 100 rows read for one
-- teacher in the local 1000 student measurement).
--
-- A partial index on the open teacher rows only. It holds a few rows per course, so the lookup
-- reads the teachers and nothing else.
--
-- Nothing else changes: no table, column, policy, grant or function. Who may read a course
-- member is the same (C-23); the index only changes how the rows are found.
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA institution TO ductus_identity;
SET LOCAL ROLE ductus_identity;

CREATE INDEX course_member_teacher_idx
  ON institution.course_member (course_id) WHERE role = 'teacher' AND member_to IS NULL;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA institution FROM ductus_identity;

-- migrate:down
-- Local only: staging and production migrate forward (docs/BACKEND.md 6).
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA institution TO ductus_identity;
SET LOCAL ROLE ductus_identity;

DROP INDEX institution.course_member_teacher_idx;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA institution FROM ductus_identity;
