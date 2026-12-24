-- OC-7 (20261227730000; attack plan Ductus#2094): a working grade remembers the rubric version it was
-- given by. The numbers in the descriptions are the rows of the plan. Personas of institution.inc, all
-- invented: Vesna teaches K1 (Z1), Marko K2 and Ana's seminar group of K1; Ana and Dora are students in
-- K1; Boris co-mentors Ana's work; Nina becomes the second teacher of K1; Iva is the administrator.
-- Two open connections are in tests/db/assessment-expected-submission-race.integration.test.ts.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
SELECT no_plan();

INSERT INTO ref VALUES
  ('k-old', '00000000-0000-4000-8000-000000504a01'), ('k-new', '00000000-0000-4000-8000-000000504a02'),
  ('k-late', '00000000-0000-4000-8000-000000504a03'), ('other', '00000000-0000-4000-8000-000000504eff');

-- Names stay hidden from the start: the versions must not reveal them (9.4).
SELECT is(pg_temp.ask('vesna', $$ SELECT collaboration.set_anonymous_grading({z1}, true)::text $$), 'true',
  'Z1 is graded anonymously');

-- Ana's doc-a and Dora's doc-d on Z1, both submitted.
CREATE TEMP TABLE due AS
SELECT due_at AS z1_due FROM institution.assignment_version
 WHERE assignment_id = pg_temp.id('z1') AND version_no = 2;
GRANT SELECT ON due TO PUBLIC;
SET CONSTRAINTS ALL DEFERRED;
SET LOCAL ROLE ductus_evidence;
INSERT INTO evidence.project (id, institution_id, assignment_id, principal_id)
VALUES ('project-d', pg_temp.id('fak_a'), pg_temp.id('z1'), pg_temp.id('dora'));
INSERT INTO evidence.document (id, institution_id, project_id, principal_id, current_content_hash)
VALUES ('doc-d', pg_temp.id('fak_a'), 'project-d', pg_temp.id('dora'), pg_temp.h('d'));
INSERT INTO evidence.document_revision (document_id, institution_id, revision, base_revision, principal_id, content_hash)
VALUES ('doc-d', pg_temp.id('fak_a'), 0, NULL, pg_temp.id('dora'), pg_temp.h('d')),
       ('doc-d', pg_temp.id('fak_a'), 1, 0, pg_temp.id('dora'), pg_temp.h('g')),
       ('doc-a', pg_temp.id('fak_a'), 1, 0, pg_temp.id('ana'), pg_temp.h('g'));
INSERT INTO evidence.submission_request (
  id, institution_id, assignment_id, assignment_version, project_id, document_id, principal_id,
  revision, content_hash, requested_at)
SELECT ('00000000-0000-4000-8000-000000504e0' || n)::uuid, pg_temp.id('fak_a'), pg_temp.id('z1'), 2, project,
       document, pg_temp.id(student), 1, pg_temp.h('g'), now() - interval '1 hour'
  FROM (VALUES (1, 'project-a', 'doc-a', 'ana'), (2, 'project-d', 'doc-d', 'dora')) AS w(n, project, document, student);
INSERT INTO evidence.submission (
  submission_request_id, institution_id, principal_id, assignment_id, assignment_version, revision,
  artifact_hash, requested_at, due_at, recorded_at)
SELECT q.id, q.institution_id, q.principal_id, q.assignment_id, q.assignment_version, q.revision,
       q.content_hash, q.requested_at, (SELECT z1_due FROM due), q.requested_at + interval '2 seconds'
  FROM evidence.submission_request q WHERE q.id::text LIKE '%504e0_';
SET CONSTRAINTS ALL IMMEDIATE;
RESET ROLE;
INSERT INTO ref SELECT 's-a', s.id::text FROM evidence.submission s
 WHERE s.submission_request_id = '00000000-0000-4000-8000-000000504e01';

-- Boris co-mentors Ana's work, Nina is the second teacher of K1, Marko teaches Ana's seminar group.
INSERT INTO institution.course_member (course_id, institution_id, user_id, role)
VALUES (pg_temp.id('k2'), pg_temp.id('fak_a'), pg_temp.id('boris'), 'student');
SET LOCAL ROLE ductus_identity;
INSERT INTO institution.work_grant (institution_id, assignment_id, student_id, grantee_id, kind, actions,
                                    valid_from, valid_to, granted_by)
VALUES (pg_temp.id('fak_a'), pg_temp.id('z1'), pg_temp.id('ana'), pg_temp.id('boris'), 'co_mentor',
        '{read_text,comment}', now() - interval '1 day', now() + interval '1 day', pg_temp.id('vesna'));
RESET ROLE;
UPDATE institution.institution_role SET confirmed_at = now() WHERE user_id = pg_temp.id('nina');
INSERT INTO institution.course_member (course_id, institution_id, user_id, role)
VALUES (pg_temp.id('k1'), pg_temp.id('fak_a'), pg_temp.id('nina'), 'teacher');
INSERT INTO ref VALUES ('g1', pg_temp.ask('vesna', $$ SELECT institution.create_seminar_group({k1}, 'Grupa 1') $$));
SELECT is(
  (SELECT string_agg(pg_temp.ask('vesna', c), ' ' ORDER BY n) FROM unnest(ARRAY[
     $$ SELECT 'ok' FROM institution.set_course_holder({k1}, {vesna}) $$,
     $$ SELECT 'ok' FROM institution.assign_group_teacher({g1}, {marko}) $$,
     $$ SELECT 'ok' FROM institution.assign_group_student({g1}, {ana}) $$]) WITH ORDINALITY AS t (c, n)),
  'ok ok ok', 'Marko teaches Ana''s seminar group');

CREATE FUNCTION pg_temp.rubric(p_expected integer) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask('vesna', format('SELECT 1::text FROM app.publish_assignment_rubric({z1}, %s, %L::jsonb)', p_expected,
    jsonb_build_array(jsonb_build_object('id', 'tema', 'title', 'Izmišljena tema ' || p_expected,
      'levels', jsonb_build_array(jsonb_build_object('label', 'Slabo', 'descriptor', ''),
        jsonb_build_object('label', 'Dobro', 'descriptor', ''), jsonb_build_object('label', 'Izvrsno', 'descriptor', ''))))))
$$;
CREATE FUNCTION pg_temp.justify(p_doc text, p_version integer, p_text text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask('vesna', format('SELECT created::text FROM collaboration.publish_assessment(%L, %s, %L, %L)',
    p_doc, p_version, '[]', p_text))
$$;
-- A call that names no version, as every client before this migration sends it.
CREATE FUNCTION pg_temp.old(p_actor text, p_doc text, p_grade text, p_publish boolean, p_reason text DEFAULT NULL)
RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format('SELECT collaboration.put_work_grade(%L, %L, %L, %L)::text',
    p_doc, p_grade, p_reason, p_publish))
$$;
-- A call that names the version the teacher was shown; p_sub and p_key are names in ref, or NULL.
CREATE FUNCTION pg_temp.put(p_actor text, p_doc text, p_version text, p_grade text, p_publish boolean,
                            p_reason text DEFAULT NULL, p_key text DEFAULT NULL, p_sub text DEFAULT NULL,
                            p_points numeric DEFAULT NULL)
RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    'SELECT collaboration.put_work_grade_for_rubric(%L, %L::integer, %L, %L::uuid, %L::uuid, %L, %L, %L, %L, %L::numeric, %L::numeric)::text',
    p_doc, p_version, p_sub IS NOT NULL, (SELECT val FROM ref WHERE name = p_sub),
    (SELECT val FROM ref WHERE name = p_key), p_grade, p_reason, p_publish, p_points IS NULL, p_points,
    CASE WHEN p_points IS NOT NULL THEN 20 END))
$$;
-- grade@version, '*justification version' when published, '?' for not recorded; oldest first.
CREATE FUNCTION pg_temp.history(p_actor text, p_doc text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format($q$ SELECT string_agg(grade || '@' || coalesce(rubric_version::text, '?')
      || coalesce('*' || justification_rubric_version, ''), ' ' ORDER BY recorded_at)
    FROM collaboration.read_work_grade_history(%L) $q$, p_doc))
$$;
CREATE FUNCTION pg_temp.shown(p_actor text, p_doc text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format($q$ SELECT string_agg(grade || '@' || coalesce(rubric_version::text, '?')
      || coalesce('*' || justification_rubric_version, ''), ' ' ORDER BY published_at)
    FROM collaboration.read_work_grade(%L) $q$, p_doc))
$$;
-- Rows as they were before the migration: no version. Only the owner of the table can write them.
CREATE FUNCTION pg_temp.legacy(p_doc text, p_student text, p_grade text) RETURNS void LANGUAGE sql AS $$
  INSERT INTO collaboration.work_grade (institution_id, document_id, assignment_id, owner_id, author_id, grade,
                                        published, recorded_at)
  VALUES (pg_temp.id('fak_a'), p_doc, pg_temp.id('z1'), pg_temp.id(p_student), pg_temp.id('vesna'), p_grade,
          false, now() - interval '1 day')
$$;

-- 1. Storage and entry points.
SELECT is_empty(
  $$ SELECT r || ':' || p FROM unnest(ARRAY['ductus_app', 'ductus_worker', 'ductus_retention', 'ductus_auth',
       'ductus_evidence', 'ductus_test_stranger']) r CROSS JOIN unnest(ARRAY['SELECT', 'INSERT', 'UPDATE']) p
      WHERE has_column_privilege(r, 'collaboration.work_grade', 'rubric_version', p) $$,
  '7.4 no runtime role reads or writes the version directly');
SELECT bag_eq(
  $$ SELECT r || ':' || f FROM unnest(ARRAY['ductus_app', 'ductus_worker', 'ductus_retention', 'ductus_auth',
       'ductus_evidence', 'ductus_test_stranger']) r CROSS JOIN unnest(ARRAY[
       'collaboration.put_work_grade_for_rubric(text,integer,boolean,uuid,uuid,text,text,boolean,boolean,numeric,numeric)',
       'collaboration.write_work_grade(text,text,text,boolean,boolean,numeric,numeric,integer)',
       'collaboration.write_work_grade(text,text,text,boolean,boolean,numeric,numeric)',
       'collaboration.work_grade_chain(text,uuid)', 'collaboration.read_work_grade(text)',
       'collaboration.read_work_grade_history(text)']) f WHERE has_function_privilege(r, f, 'EXECUTE') $$,
  $$ VALUES ('ductus_app:collaboration.put_work_grade_for_rubric(text,integer,boolean,uuid,uuid,text,text,boolean,boolean,numeric,numeric)'),
            ('ductus_app:collaboration.read_work_grade(text)'), ('ductus_app:collaboration.read_work_grade_history(text)') $$,
  '7.4 only the application role calls the entry points; the writer and the chain are closed');

-- 2. Without an own rubric the version is 0, not unknown.
SELECT is(pg_temp.old('vesna', 'doc-a', '4', false), 'true', 'Vesna grades by the built-in criteria');
SELECT is(pg_temp.history('vesna', 'doc-a'), '4@0', '4.5 the version is 0');

-- 3. A grade keeps its version; the next one takes the version in force.
SELECT is(pg_temp.rubric(0), '1', 'Vesna publishes version 1');
SELECT is(pg_temp.history('vesna', 'doc-a'), '4@0', '9.1 a new version changes no grade');
SELECT is(pg_temp.old('vesna', 'doc-a', '4', false), 'false', '4.4 the same grade without a version adds nothing');
SELECT is(pg_temp.put('vesna', 'doc-a', '1', '4', false), 'true', '4.3 the same grade confirmed under version 1 is a new entry without a reason');
SELECT is(pg_temp.put('vesna', 'doc-a', '1', '4', false), 'false', '4.4 confirmed twice adds nothing');
SELECT is(pg_temp.put('vesna', 'doc-a', '1', '4', false, NULL, NULL, NULL, 15), 'true', '4.8 the first points are a new entry');
SELECT is(pg_temp.put('vesna', 'doc-a', '1', '3', false), 'ZD422: invalid input', 'a change of the grade still needs a reason');
SELECT is(pg_temp.put('vesna', 'doc-a', '1', '3', false, 'Izmišljeni razlog.'), 'true', '4.2 a changed grade');
SELECT is(pg_temp.history('vesna', 'doc-a'), '4@0 4@1 4@1 3@1', '4.1, 8.5 every entry names its own version');

CREATE FUNCTION pg_temp.reveal() RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask('vesna', $q$ SELECT collaboration.reveal_anonymous_grading({z1})::text $q$)
$$;
SELECT is(pg_temp.reveal(), 'ZD409: ungraded', '9.4c unpublished grades with a version do not reveal the names');

-- 4. Access comes first: a right and a wrong version read the same refusal (C-23).
SELECT is(pg_temp.put(a, 'doc-a', v, '3', false), 'ZD403: forbidden', '7.3 ' || a || ' is refused with version ' || v)
  FROM unnest(ARRAY['ana', 'dora', 'iva', 'boris', 'petra', 'tomo', 'lea']) a CROSS JOIN unnest(ARRAY['1', '7', '-1']) v;
SELECT is(pg_temp.put('marko', 'doc-d', v, '3', false), 'ZD403: forbidden', '7.3 the group teacher outside the group, version ' || v)
  FROM unnest(ARRAY['1', '7']) v;
SELECT is(pg_temp.put('vesna', d, v, '3', false), 'ZD403: forbidden', '7.3 ' || d || ' with version ' || v)
  FROM unnest(ARRAY['doc-missing', 'doc-b']) d CROSS JOIN unnest(ARRAY['1', '7']) v;
SELECT matches(pg_temp.put('anon', 'doc-a', '1', '3', false), '^ZD401', '7.3 a session is needed');
SELECT is(pg_temp.history(a, 'doc-a'), 'ZD403: forbidden', '§11 ' || a || ' reads no history')
  FROM unnest(ARRAY['ana', 'dora', 'iva', 'boris', 'petra', 'tomo', 'lea']) a;
SELECT is(pg_temp.history(a, 'doc-a'), '4@0 4@1 4@1 3@1', '§11 ' || a || ' reads the versions of all entries')
  FROM unnest(ARRAY['vesna', 'nina', 'marko']) a;
SELECT is(pg_temp.history('marko', 'doc-d'), 'ZD403: forbidden', '§11 the group teacher reads only the own group');

-- 5. Invalid and unknown versions.
SELECT is(pg_temp.put('vesna', 'doc-a', '-1', '3', false), 'ZD422: invalid input', '7.1 a negative version');
SELECT is(pg_temp.put('vesna', 'doc-a', NULL, '3', false), 'ZD422: invalid input', '7.1 no version on this entry point');
SELECT is(pg_temp.put('vesna', 'doc-a', v, '3', false), 'ZD409: conflict', '7.2, 6.1 version ' || v || ' is not in force')
  FROM unnest(ARRAY['0', '2', '2147483647']) v;
SELECT is(pg_temp.put('vesna', 'doc-a', '2', '3', false, NULL, NULL, 'other'), 'ZD409: conflict', '6.6 a wrong submission and version are one conflict');
SELECT is(pg_temp.put('vesna', 'doc-a', '1', '3', false, NULL, NULL, 'other'), 'ZD409: conflict', '6.6 a wrong submission alone too');
SELECT is(pg_temp.history('vesna', 'doc-a'), '4@0 4@1 4@1 3@1', 'no refusal leaves an entry');

-- 6. Request keys. k-old is sent by a client before the migration, k-new names a version.
CREATE FUNCTION pg_temp.keyed_old() RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask('vesna', $q$ SELECT collaboration.put_work_grade_with_key('doc-a', {k-old}, {s-a}, '2',
    'Izmišljeni razlog.', false, true, NULL, NULL)::text $q$)
$$;
SELECT is(pg_temp.keyed_old(), 'true', 'a request with a key and without a version');
SELECT is(pg_temp.put('vesna', 'doc-a', '1', '1', false, 'Izmišljeni razlog.', 'k-new', 's-a'), 'true', 'one with a version');
CREATE FUNCTION pg_temp.digest(p_key text) RETURNS text LANGUAGE plpgsql AS $$
DECLARE v text;
BEGIN
  SET LOCAL ROLE ductus_identity;
  SELECT encode(k.content_digest, 'hex') INTO v FROM institution.request_key k WHERE k.request_key = pg_temp.id(p_key);
  RESET ROLE;
  RETURN v;
END $$;
SELECT is(pg_temp.digest('k-old'),
  encode(sha256(convert_to(jsonb_build_array(pg_temp.id('k-old'), jsonb_build_object('document', 'doc-a',
    'submission', pg_temp.id('s-a'), 'grade', '2', 'reason', 'Izmišljeni razlog.', 'publish', false,
    'keepPoints', true, 'points', NULL::numeric, 'maxPoints', NULL::numeric))::text, 'UTF8')), 'hex'),
  '6.5a the key content without a version is as before the migration');
SELECT is(pg_temp.rubric(1), '1', 'Vesna publishes version 2');
SELECT is(pg_temp.keyed_old(), 'false', '6.4, 6.5a the request without a version repeats its first outcome');
SELECT is(pg_temp.put('vesna', 'doc-a', '1', '1', false, 'Izmišljeni razlog.', 'k-new', 's-a'), 'false',
  '6.4 the request with version 1 repeats too, not a conflict with version 2');
SELECT is(pg_temp.put('vesna', 'doc-a', '2', '1', false, 'Izmišljeni razlog.', 'k-new', 's-a'), 'ZD409: conflict',
  '6.5 the same key with another version');
SELECT is(pg_temp.put('vesna', 'doc-a', '1', '1', false, NULL, 'k-late', 's-a'), 'ZD409: conflict', '6.1 a new request with version 1');
SELECT is(pg_temp.put('vesna', 'doc-a', '2', '1', false, NULL, 'k-late', 's-a'), 'true', 'the refused request did not use its key');
SELECT is(pg_temp.history('vesna', 'doc-a'), '4@0 4@1 4@1 3@1 2@1 1@1 1@2', '6.4 a repeat writes no version 2');

-- 7. Publication: the student sees published versions only.
SELECT is(pg_temp.shown('ana', 'doc-a'), NULL, '8.1 no grade and no version before the publication');
SELECT is(pg_temp.ask('ana', $$ SELECT version::text FROM app.read_assignment_rubric_student({z1}) $$), '2',
  '8.1 the student still reads the working criteria (D-317)');
SELECT is(pg_temp.justify('doc-a', 2, 'Izmišljeno obrazloženje.'), 'true', 'a justification by version 2');
SELECT is(pg_temp.put('vesna', 'doc-a', '2', '1', true), 'true', 'the grade is published');
SELECT is(pg_temp.shown('ana', 'doc-a'), '1@2*2', '8.2 the student reads the version of the grade and of the justification');
SELECT is(pg_temp.rubric(2), '1', 'Vesna publishes version 3');
SELECT is(pg_temp.put('vesna', 'doc-a', '3', '1', false), 'true', '4.3a the published grade is confirmed under version 3, not published');
SELECT is(pg_temp.shown('ana', 'doc-a'), '1@2*2', '4.3a the student still sees version 2');
SELECT is(pg_temp.put('vesna', 'doc-a', '3', '1', true), 'true', '4.3a then it is published');
SELECT is(pg_temp.shown('ana', 'doc-a'), '1@2*2 1@3*2', '8.3 grade version 3 beside justification version 2');
SELECT is(pg_temp.shown(a, 'doc-a'), 'ZD403: forbidden', '§11 ' || a || ' does not read the student''s view')
  FROM unnest(ARRAY['dora', 'vesna', 'marko', 'iva', 'boris', 'petra', 'tomo']) a;

-- 8. An old client publishes a value already written: it keeps the version it was given by.
SELECT is(pg_temp.old('vesna', 'doc-a', '2', false, 'Izmišljeni razlog.'), 'true', '6.3 a changed grade without a version');
SELECT is(pg_temp.rubric(3), '1', 'Vesna publishes version 4');
SELECT is(pg_temp.put('vesna', 'doc-a', '3', '2', true, 'Izmišljeni razlog.'), 'ZD409: conflict', '8.4 publishing with version 3 named');
SELECT is(pg_temp.old('vesna', 'doc-a', '2', true, 'Izmišljeni razlog.'), 'true', '6.3a publishing without a version');
SELECT is(pg_temp.shown('ana', 'doc-a'), '1@2*2 1@3*2 2@3*2', '6.3, 6.3a the published grade stays by version 3');
SELECT is(pg_temp.put('vesna', 'doc-a', '4', '2', true), 'true', '8.4 publishing under version 4 confirms it');
SELECT is(pg_temp.shown('ana', 'doc-a'), '1@2*2 1@3*2 2@3*2 2@4*2', '8.4 and the student sees both');

-- 9. Grades from before the migration, on Dora's work.
SELECT pg_temp.legacy('doc-d', 'dora', '4');
SELECT is(pg_temp.history('vesna', 'doc-d'), '4@?', '5.1 an old grade names no version');
SELECT is(pg_temp.justify('doc-d', 4, 'Izmišljeno obrazloženje.'), 'true', 'a justification of Dora''s work');
SELECT is(pg_temp.old('vesna', 'doc-d', '4', true), 'true', '6.3b an old client publishes it');
SELECT is(pg_temp.shown('dora', 'doc-d'), '4@?*4', '5.2, 6.3b it stays not recorded; the justification has its own version');
SELECT is(pg_temp.put('vesna', 'doc-d', '4', '4', false), 'true', '4.3b confirmed under version 4');
SELECT is(pg_temp.history('vesna', 'doc-d'), '4@? 4@?*4 4@4', '4.3b the old entries stay not recorded');
SELECT throws_ok($$ UPDATE collaboration.work_grade SET rubric_version = 4 WHERE document_id = 'doc-d' $$,
  'ZD409', 'work grade is append-only', '5.3, 7.5 a version is never changed or filled in');
SELECT throws_ok(
  $$ INSERT INTO collaboration.work_grade (institution_id, document_id, assignment_id, owner_id, author_id, grade, published, rubric_version)
     VALUES (pg_temp.id('fak_a'), 'doc-x', pg_temp.id('z1'), pg_temp.id('ana'), pg_temp.id('vesna'), '4', false, -1) $$,
  '23514', NULL, '7.1 the table refuses a negative version');

-- 10. Hidden names: the answers name no student, and only a published grade counts (9.4).
SELECT is(pg_temp.ask('vesna', format($$ SELECT bool_or(h::text LIKE '%%%s%%')::text
    FROM collaboration.read_work_grade_history('doc-d') h $$, pg_temp.id('dora'))), 'false', '9.4a the history names no student');
CREATE FUNCTION pg_temp.hidden() RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask('vesna', $q$ SELECT state || ' ' || ungraded FROM collaboration.anonymous_grading_state({z1}) $q$)
$$;
SELECT is(pg_temp.hidden(), 'hidden 0', 'both works have a published grade');
SELECT is(pg_temp.rubric(4), '1', 'Vesna publishes version 5');
SELECT is(pg_temp.put('vesna', 'doc-d', '5', '4', false), 'true', 'and confirms a grade without publishing it');
SELECT is(pg_temp.hidden(), 'hidden 0', '9.4b the names stay hidden and the count is the same');
SELECT is(pg_temp.reveal(), 'true', '9.4c with every work graded and published the names are revealed');

-- 11. The history is full at 100 entries, also for a confirmation.
DO $$
DECLARE n integer := (SELECT count(*) FROM collaboration.work_grade WHERE document_id = 'doc-a');
BEGIN
  WHILE n < 100 LOOP
    n := n + 1;
    PERFORM pg_temp.old('vesna', 'doc-a', CASE WHEN n % 2 = 0 THEN '3' ELSE '4' END, false, 'Izmišljeno.');
  END LOOP;
END $$;
SELECT is((SELECT count(*) FROM collaboration.work_grade WHERE document_id = 'doc-a'), 100::bigint, 'the history of doc-a is full');
SELECT is(pg_temp.rubric(5), '1', 'Vesna publishes version 6');
SELECT is(pg_temp.put('vesna', 'doc-a', '6', '3', false), 'ZD409: conflict', '4.3c a confirmation of a full history is refused');

-- 12. A former teacher reads and writes nothing.
UPDATE institution.course_member SET member_to = now() WHERE user_id = pg_temp.id('nina') AND course_id = pg_temp.id('k1');
SELECT is(pg_temp.history('nina', 'doc-a'), 'ZD403: forbidden', '§11 a former teacher reads no version');
SELECT is(pg_temp.put('nina', 'doc-a', v, '3', false), 'ZD403: forbidden', '§11 nor writes with version ' || v)
  FROM unnest(ARRAY['6', '1']) v;

-- 9.3 The export of an institution that leaves carries the version with each grade.
RESET ROLE;
SELECT results_eq(
  $$ SELECT q.row_data ->> 'id', q.row_data -> 'rubric_version'
       FROM (SELECT DISTINCT institution_id FROM collaboration.work_grade) i
      CROSS JOIN LATERAL app.institution_exit_query(i.institution_id, 'collaboration.work_grade'::regclass, '{}', NULL, 1000) q
      ORDER BY 1 $$,
  $$ SELECT id::text, coalesce(to_jsonb(rubric_version), 'null') FROM collaboration.work_grade ORDER BY 1 $$,
  '9.3 the export of the institution carries the version of every grade');

SELECT * FROM finish();
ROLLBACK;
