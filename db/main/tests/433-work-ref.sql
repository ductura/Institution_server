-- ARH-S8c (20261227420000): one place reads the reference of a work or of a student that a request
-- carries, and one gives the reference a caller is shown. Personas of institution.inc, all
-- invented: Vesna teaches K1 (Z1) and Marko K2 (Z2); Ana and Dora are students in K1; Marko
-- mentors Ana (ZM1); Lea, Petra and Tomo are of fak-b. doc-a is Ana's work in Z1. That a reader
-- and a teacher who turns it on wait for each other is in tests/db/work-ref-race.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
SET CONSTRAINTS institution.assignment_current_version_institution_fkey DEFERRED;
\ir fixtures/mentorship.inc
SET CONSTRAINTS institution.assignment_current_version_institution_fkey IMMEDIATE;
SELECT no_plan();

-- 1. Grants: the application calls four functions; the parts they are made of are nobody's.
CREATE TEMP TABLE fn (f text, app boolean);
INSERT INTO fn VALUES ('collaboration.resolve_work_ref(text)', true),
  ('collaboration.resolve_student_ref(uuid,uuid)', true), ('collaboration.shown_work_refs(text[])', true),
  ('collaboration.shown_student_refs(uuid,uuid[])', true), ('collaboration.work_refs_use_labels()', false),
  ('collaboration.anonymous_grading_on(uuid,uuid)', false), ('collaboration.hold_anonymous_grading(uuid)', false),
  ('collaboration.anonymous_work_ref_label(text)', false);
SELECT is(has_function_privilege('ductus_app', f, 'EXECUTE'), app, 'the app role and ' || f) FROM fn;
SELECT ok(NOT has_function_privilege(r, f, 'EXECUTE'), r || ' cannot call ' || f)
  FROM fn CROSS JOIN (VALUES ('ductus_worker'), ('ductus_auth'), ('ductus_evidence'), ('public')) AS u(r);
-- A STABLE function would keep the state from before the lock.
SELECT is(provolatile::text, 'v', proname || ' reads the state again after the lock') FROM pg_proc
 WHERE oid IN ('collaboration.resolve_work_ref(text)'::regprocedure, 'collaboration.resolve_student_ref(uuid,uuid)'::regprocedure);

CREATE FUNCTION pg_temp.begin_work(p_student text, p_assignment text, p_document text) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  v_institution uuid := (SELECT a.institution_id FROM institution.assignment a WHERE a.id = pg_temp.id(p_assignment));
  v_student uuid := pg_temp.id(p_student);
BEGIN
  SET CONSTRAINTS ALL DEFERRED;
  SET LOCAL ROLE ductus_evidence;
  INSERT INTO evidence.project (id, institution_id, assignment_id, principal_id)
  VALUES ('project-' || p_document, v_institution, pg_temp.id(p_assignment), v_student);
  INSERT INTO evidence.document (id, institution_id, project_id, principal_id, current_content_hash)
  VALUES (p_document, v_institution, 'project-' || p_document, v_student, pg_temp.h('a'));
  INSERT INTO evidence.document_revision (document_id, institution_id, revision, principal_id, content_hash)
  VALUES (p_document, v_institution, 0, v_student, pg_temp.h('a'));
  RESET ROLE;
END
$$;
/* "document|shown"; a value that is no work and was not asked for reads as "unknown". */
CREATE FUNCTION pg_temp.work(p_actor text, p_ref text) RETURNS text
LANGUAGE plpgsql AS $$
DECLARE
  v text := pg_temp.ask(p_actor, format(
    $q$ SELECT to_jsonb(r)::text FROM collaboration.resolve_work_ref(%L) r $q$, p_ref));
BEGIN
  IF v NOT LIKE '{%' THEN RETURN v; END IF;
  RETURN CASE WHEN EXISTS (SELECT 1 FROM evidence.document d WHERE d.id = v::jsonb ->> 'document_id')
              THEN v::jsonb ->> 'document_id' ELSE 'unknown' END
      || '|' || CASE WHEN v::jsonb ->> 'shown_id' = p_ref THEN 'same' ELSE v::jsonb ->> 'shown_id' END;
END
$$;
CREATE FUNCTION pg_temp.student(p_actor text, p_assignment text, p_ref text) RETURNS text
LANGUAGE plpgsql AS $$
DECLARE
  v text := pg_temp.ask(p_actor, format(
    $q$ SELECT to_jsonb(r)::text FROM collaboration.resolve_student_ref(%L::uuid, %L::uuid) r $q$,
    pg_temp.id(p_assignment), p_ref));
BEGIN
  IF v NOT LIKE '{%' THEN RETURN v; END IF;
  RETURN coalesce((SELECT name FROM ref WHERE val = v::jsonb ->> 'student_id' LIMIT 1), 'unknown')
      || '|' || CASE WHEN v::jsonb ->> 'shown_id' = p_ref THEN 'same'
                     ELSE coalesce((SELECT name FROM ref WHERE val = v::jsonb ->> 'shown_id' LIMIT 1), 'other') END;
END
$$;
CREATE FUNCTION pg_temp.shown(p_actor text, p_documents text) RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    $q$ SELECT coalesce(jsonb_object_agg(document_id, shown_id), '{}')::text FROM collaboration.shown_work_refs(%L) $q$, p_documents))
$$;
CREATE FUNCTION pg_temp.shown_student(p_actor text, p_students text) RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    $q$ SELECT coalesce(jsonb_object_agg(student_id, shown_id), '{}')::text
          FROM collaboration.shown_student_refs(%L::uuid, %L) $q$, pg_temp.id('z1'), p_students))
$$;
/* What shown_student should say: the student, and what stands for them. */
CREATE FUNCTION pg_temp.as_shown(p_student text, p_shown text) RETURNS text
LANGUAGE sql AS $$ SELECT jsonb_build_object(pg_temp.id(p_student), p_shown)::text $$;
CREATE FUNCTION pg_temp.set(p_actor text, p_assignment text, p_on boolean) RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format('SELECT collaboration.set_anonymous_grading(%L::uuid, %L)::text',
    pg_temp.id(p_assignment), p_on))
$$;
CREATE FUNCTION pg_temp.shared_lock(p_assignment text) RETURNS boolean
LANGUAGE sql AS $$
  SELECT EXISTS (
    SELECT 1 FROM pg_locks l, hashtextextended('anonymous_grading:' || pg_temp.id(p_assignment)::text, 0) AS k
     WHERE l.locktype = 'advisory' AND l.pid = pg_backend_pid() AND l.mode = 'ShareLock' AND l.objsubid = 1
       AND l.classid::bigint = (k >> 32) & 4294967295 AND l.objid::bigint = k & 4294967295)
$$;
CREATE TEMP TABLE label (name text PRIMARY KEY, work text, student text);
CREATE FUNCTION pg_temp.keep(p_name text) RETURNS void LANGUAGE sql AS $$
  INSERT INTO label VALUES (p_name, pg_temp.shown('vesna', '{doc-a}')::jsonb ->> 'doc-a',
    pg_temp.ask('vesna', format('SELECT shown_id::text FROM collaboration.anonymous_grading_shown_ids(%L::uuid, ARRAY[%L::uuid])',
      pg_temp.id('z1'), pg_temp.id('ana'))))
$$;

-- 2. The switch is on. Turned off, hidden or not, a reference is the id for everyone and nothing is held.
SELECT is(collaboration.work_refs_use_labels(), true, 'the labels are in use');
SAVEPOINT switched_off;
CREATE OR REPLACE FUNCTION collaboration.work_refs_use_labels() RETURNS boolean
LANGUAGE sql STABLE SET search_path = '' AS $$ SELECT false $$;
SELECT is(pg_temp.set('vesna', 'z1', true), 'true', 'Vesna hides the names of Z1');
SELECT is(pg_temp.work(a, 'doc-a'), 'doc-a|same', 'switched off, ' || a || ' keeps the id')
  FROM (VALUES ('ana'), ('vesna'), ('marko'), ('dora')) AS t(a);
SELECT is(pg_temp.student(a, 'z1', pg_temp.id('ana')::text), 'ana|same', 'switched off, ' || a || ' keeps the id of a student')
  FROM (VALUES ('ana'), ('vesna'), ('marko')) AS t(a);
SELECT is(pg_temp.shown('vesna', '{doc-a}'), '{"doc-a": "doc-a"}', 'switched off, a list shows the id');
SELECT is(pg_temp.shown_student('vesna', ARRAY[pg_temp.id('ana')]::text), pg_temp.as_shown('ana', pg_temp.id('ana')::text),
  'and the id of the student');
-- Beginning doc-a in this transaction holds Z1 already, so what a reader holds is seen on Z2.
SELECT is(pg_temp.student('marko', 'z2', pg_temp.id('ana')::text), 'ana|same', 'switched off, Marko reads a reference in Z2');
SELECT ok(NOT pg_temp.shared_lock('z2'), 'and holds nothing');
SELECT is(pg_temp.work('anon', 'doc-a'), 'ZD401: not authenticated', 'a session is needed all the same');
ROLLBACK TO SAVEPOINT switched_off;

-- 3. From here on it is on, as migrated. Names not hidden: a reference is the id, for everyone. Nothing is
-- decided here about who may read the work: the query that follows does that, with the same id.
SELECT is(pg_temp.work(a, 'doc-a'), 'doc-a|same', 'off, ' || a || ' keeps the id')
  FROM (VALUES ('ana'), ('vesna'), ('marko'), ('dora')) AS t(a);
SELECT ok(pg_temp.shared_lock('z1'), 'the state holds until the end of the transaction');
SELECT ok(NOT pg_temp.shared_lock('z2'), 'and only of that assignment');
SELECT is(pg_temp.student('marko', 'z2', pg_temp.id('ana')::text), 'ana|same', 'switched on, Marko reads a reference in Z2');
SELECT ok(pg_temp.shared_lock('z2'), 'and holds the state of Z2');
SELECT is(pg_temp.work('lea', 'doc-a'), 'doc-a|same', 'another institution learns nothing and holds nothing');
SELECT is(pg_temp.work('vesna', r), 'unknown|same', 'an unknown reference stays as it is: ' || r)
  FROM (VALUES ('doc-unknown'), ('00000000-0000-4000-8000-00000000dead'), ('00000000-0000-4000-8000-00000000DEAD'), ('')) AS t(r);
SELECT is(pg_temp.work('anon', 'doc-a'), 'ZD401: not authenticated', 'a reference needs a session');
SELECT is(pg_temp.student('anon', 'z1', pg_temp.id('ana')::text), 'ZD401: not authenticated', 'and so does a student');
SELECT is(pg_temp.shown('anon', '{doc-a}'), 'ZD401: not authenticated', 'and what is shown');
SELECT is(pg_temp.student(a, 'z1', pg_temp.id('ana')::text), 'ana|same', 'off, ' || a || ' keeps the id of a student')
  FROM (VALUES ('ana'), ('vesna'), ('marko'), ('lea')) AS t(a);
SELECT pg_temp.begin_work('ana', 'z2', 'doc-z2');
SELECT is(pg_temp.shown('vesna', '{doc-a,doc-a,doc-z2,doc-unknown,NULL}')::jsonb,
  '{"doc-a": "doc-a", "doc-z2": "doc-z2"}'::jsonb, 'off, a list shows ids, one row per known work');
SELECT is(pg_temp.shown('lea', '{doc-a}'), '{}', 'a work of another institution has no row');
SELECT is(pg_temp.shown_student('vesna', format('{%s,%s,NULL}', pg_temp.id('ana'), pg_temp.id('ana'))),
  pg_temp.as_shown('ana', pg_temp.id('ana')::text), 'off, a student is shown by the id, once');
SELECT is(pg_temp.shown_student('lea', ARRAY[pg_temp.id('ana')]::text), '{}', 'an assignment of another institution has no rows');
SELECT is(pg_temp.shown_student('anon', '{}'), 'ZD401: not authenticated', 'and a session is needed');
SELECT is(pg_temp.shown('vesna', '{}'), '{}', 'no works, no rows');
SELECT is(pg_temp.shown('vesna', NULL), '{}', 'nothing asked, no rows');

-- 4. On: the label finds the work, the id finds nothing, exactly like an unknown one.
SELECT is(pg_temp.set('vesna', 'z1', true), 'true', 'Vesna turns Z1 on');
SELECT pg_temp.keep('first');
SELECT isnt(work, 'doc-a', 'the work is shown by a label') FROM label;
SELECT is(pg_temp.work('vesna', work), 'doc-a|same', 'the label finds the work and stays what is shown') FROM label;
SELECT is(pg_temp.work('vesna', upper(work)), 'unknown|same', 'a label has one spelling') FROM label;
SELECT is(pg_temp.work(a, 'doc-a'), 'unknown|same', 'on, the id finds nothing for ' || a)
  FROM (VALUES ('vesna'), ('marko'), ('dora')) AS t(a);
SELECT is(pg_temp.work('ana', 'doc-a'), 'doc-a|same', 'the student keeps the id of the own work');
SELECT is(pg_temp.work(a, work), 'unknown|same', a || ' cannot use a label')
  FROM label, (VALUES ('ana'), ('dora'), ('marko'), ('lea')) AS t(a);
SELECT is(pg_temp.student('vesna', 'z1', student), 'ana|same', 'the label of a student finds the student') FROM label;
SELECT is(pg_temp.student(a, 'z1', pg_temp.id('ana')::text), 'unknown|same', 'on, the id of a student finds nobody for ' || a)
  FROM (VALUES ('vesna'), ('marko'), ('dora')) AS t(a);
SELECT is(pg_temp.student('ana', 'z1', pg_temp.id('ana')::text), 'ana|same', 'a student is the own id');
SELECT is(pg_temp.student('dora', 'z1', student), 'unknown|same', 'a student cannot use a label') FROM label;
SELECT is(pg_temp.shown('vesna', '{doc-a,doc-z2}')::jsonb, jsonb_build_object('doc-a', work, 'doc-z2', 'doc-z2'),
  'one list, a label for the work of Z1 and the id for the work of Z2') FROM label;
SELECT is(pg_temp.shown('ana', '{doc-a}'), '{"doc-a": "doc-a"}', 'the student is shown the own id');
SELECT is(pg_temp.shown(a, '{doc-a}'), '{}', a || ' is shown neither the id nor a label') FROM (VALUES ('dora'), ('marko')) AS t(a);

SELECT is(pg_temp.shown_student('vesna', ARRAY[pg_temp.id('ana')]::text), pg_temp.as_shown('ana', student),
  'the teacher is shown the label of the student') FROM label;
SELECT is(pg_temp.shown_student('ana', ARRAY[pg_temp.id('ana'), pg_temp.id('dora')]::text),
  pg_temp.as_shown('ana', pg_temp.id('ana')::text), 'a student is shown the own id and nobody else');
SELECT is(pg_temp.shown_student('marko', ARRAY[pg_temp.id('ana')]::text), '{}', 'marko is shown nobody');

-- 5. Off, and on again: a label from before and the id find nothing once it is on again.
SELECT is(pg_temp.set('vesna', 'z1', false), 'true', 'Vesna turns Z1 off');
SELECT is(pg_temp.work('vesna', 'doc-a'), 'doc-a|same', 'the id finds the work again');
SELECT is(pg_temp.work('vesna', work), 'unknown|same', 'and the label does not') FROM label;
SELECT is(pg_temp.set('vesna', 'z1', true), 'true', 'and on again');
SELECT pg_temp.keep('second');
SELECT is((SELECT count(DISTINCT v) FROM label, LATERAL (VALUES (work), (student)) AS t(v)), 4::bigint, 'no label repeats');
SELECT is(pg_temp.work('vesna', work), CASE name WHEN 'second' THEN 'doc-a|same' ELSE 'unknown|same' END, 'the work by the ' || name || ' label')
  FROM label;
SELECT is(pg_temp.student('vesna', 'z1', student), CASE name WHEN 'second' THEN 'ana|same' ELSE 'unknown|same' END,
  'the student by the ' || name || ' label') FROM label;
SELECT is(pg_temp.work('vesna', 'doc-a'), 'unknown|same', 'the id from before finds nothing');
SELECT is(pg_temp.student('vesna', 'z1', pg_temp.id('ana')::text), 'unknown|same', 'and neither does the id of the student');
SELECT is(pg_temp.student('marko', 'z2', student), 'unknown|same', 'a label means nothing in another assignment') FROM label;

-- 6. After the reveal everything finds the work, and the id is what is shown.
SELECT is(pg_temp.ask('vesna', format('SELECT collaboration.reveal_anonymous_grading(%L::uuid)::text', pg_temp.id('z1'))),
  'true', 'Vesna reveals the names of Z1');
SELECT is(pg_temp.work('vesna', work), 'doc-a|doc-a', 'the ' || name || ' label finds the work and the id is shown') FROM label;
SELECT is(pg_temp.work('vesna', 'doc-a'), 'doc-a|same', 'and so does the id');
SELECT is(pg_temp.work('ana', work), 'unknown|same', 'a label is still nothing to a student') FROM label;
SELECT is(pg_temp.student('vesna', 'z1', student), 'ana|ana', 'the second label finds the student') FROM label WHERE name = 'second';
SELECT is(pg_temp.student('vesna', 'z1', pg_temp.id('ana')::text), 'ana|same', 'and so does the id');
SELECT is(pg_temp.shown('vesna', '{doc-a}'), '{"doc-a": "doc-a"}', 'a list shows the id');
SELECT is(pg_temp.shown_student('vesna', ARRAY[pg_temp.id('ana')]::text), pg_temp.as_shown('ana', pg_temp.id('ana')::text),
  'and the id of the student');

SELECT * FROM finish();
ROLLBACK;
