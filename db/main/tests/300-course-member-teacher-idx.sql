-- SRV-NAST-INDEKS (20261221130000): the open teachers of a course have their own partial index,
-- so a teacher lookup does not read every open member of the course. The index changes how rows
-- are found, never who may read them: the table's policies and grants are covered by 030.
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap;
SET LOCAL lc_messages TO 'C';

SELECT plan(4);

SELECT has_index('institution', 'course_member', 'course_member_teacher_idx', ARRAY['course_id'],
  'the open teachers of a course have their own index on course_id');

SELECT is(
  (SELECT pg_get_expr(i.indpred, i.indrelid) FROM pg_index i
    WHERE i.indexrelid = 'institution.course_member_teacher_idx'::regclass),
  '((role = ''teacher''::text) AND (member_to IS NULL))',
  'the index holds only open teacher rows');

SELECT ok(
  NOT (SELECT i.indisunique FROM pg_index i
    WHERE i.indexrelid = 'institution.course_member_teacher_idx'::regclass),
  'the index is not unique: a course may have several teachers');

SELECT is(
  (SELECT pg_get_userbyid(c.relowner) FROM pg_class c
    WHERE c.oid = 'institution.course_member_teacher_idx'::regclass),
  'ductus_identity',
  'the index has the owner of its table');

SELECT * FROM finish();
ROLLBACK;
