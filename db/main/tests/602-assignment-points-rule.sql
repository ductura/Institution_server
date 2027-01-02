-- OC-9, OC-45 (20270102250000): two settings of an assignment, both off by default: the sum of the points of the
-- levels the teacher marked, and a percentage for a late submission. The teacher of the assignment sets and reads
-- both, a student of it reads the deduction only, and everyone else reads what an assignment that does not exist
-- gives (C-23). The calculation is read by the teacher of the work, from the caller's own marks and from the rule
-- that stood at the deadline of each late submission; it writes nothing, and no grade changes. Every person,
-- assignment and date is invented (fixtures/institution.inc); everything is rolled back.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
SELECT no_plan();

CREATE FUNCTION pg_temp.set_rule(p_actor text, p_sum text, p_deduction text DEFAULT 'NULL, NULL, NULL', p_assignment text DEFAULT 'z1')
RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    $q$ SELECT concat_ws(' ', sum_points, kind, percent, after_hours) FROM institution.set_assignment_points_rule({%s}, %s, %s) $q$,
    p_assignment, p_sum, p_deduction))
$$;
CREATE FUNCTION pg_temp.as_teacher(p_actor text, p_assignment text DEFAULT 'z1') RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    'SELECT concat_ws(%L, outcome, sum_points, kind, percent, after_hours) FROM app.teacher_assignment_points_rule({%s})', ' ', p_assignment))
$$;
CREATE FUNCTION pg_temp.as_student(p_actor text, p_assignment text DEFAULT 'z1') RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    'SELECT concat_ws(%L, outcome, kind, percent, after_hours) FROM app.my_assignment_points_rule({%s})', ' ', p_assignment))
$$;
CREATE FUNCTION pg_temp.since(p_actor text, p_read text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format('SELECT coalesce(deduction_set_at::text, %L) FROM app.%s({z1})', 'never', p_read))
$$;
CREATE FUNCTION pg_temp.rows() RETURNS bigint LANGUAGE sql AS $$
  SELECT count(*) FROM institution.assignment_points_rule_change WHERE assignment_id = pg_temp.id('z1')
$$;
CREATE FUNCTION pg_temp.sum(p_actor text, p_document text DEFAULT 'doc-a') RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    $q$ SELECT concat_ws(' ', sum_points, rubric_version,
                 (SELECT string_agg(concat_ws('/', c ->> 'id', coalesce(c ->> 'level', '-'), coalesce(c ->> 'points', '-')), ',' ORDER BY o)
                    FROM jsonb_array_elements(criteria) WITH ORDINALITY t (c, o)), 'withheld=' || late_withheld)
          FROM app.teacher_work_points(%L) $q$, p_document))
$$;
CREATE FUNCTION pg_temp.late(p_actor text, p_document text DEFAULT 'doc-a') RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    $q$ SELECT coalesce(string_agg(concat_ws(':', attempt, requested_at - due_at, coalesce(kind, 'none'), percent, after_hours,
                 due_at - deduction_set_at), ' | ' ORDER BY attempt), 'nothing') FROM app.teacher_work_late_deductions(%L) $q$, p_document))
$$;

-- The record: forced RLS, no role but the owner; the application calls five functions.
SELECT ok(c.relrowsecurity AND c.relforcerowsecurity, 'the record has forced row security')
  FROM pg_class c WHERE c.oid = 'institution.assignment_points_rule_change'::regclass;
SELECT ok(NOT has_table_privilege(r, 'institution.assignment_points_rule_change', p), format('%s has no %s on the record', r, p))
  FROM unnest(ARRAY['ductus_app', 'ductus_worker', 'ductus_evidence', 'public']) r
  CROSS JOIN unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE']) p;
SELECT is(has_function_privilege(r, f, 'EXECUTE'), r = 'ductus_app', format('%s: %s', r, f))
  FROM unnest(ARRAY['ductus_app', 'ductus_worker', 'ductus_evidence', 'public']) r
  CROSS JOIN unnest(ARRAY['institution.set_assignment_points_rule(uuid,boolean,text,integer,integer)',
    'app.teacher_assignment_points_rule(uuid)', 'app.my_assignment_points_rule(uuid)', 'app.teacher_work_points(text)',
    'app.teacher_work_late_deductions(text)']) f;
SELECT ok(NOT has_function_privilege(r, f, 'EXECUTE'), format('%s cannot execute %s', r, f))
  FROM unnest(ARRAY['ductus_app', 'ductus_worker', 'public']) r
  CROSS JOIN unnest(ARRAY['institution.assignment_points_rule(uuid)', 'institution.reject_assignment_points_rule_change()']) f;

-- Off by default, and who reads what.
SELECT is(pg_temp.as_teacher(c.actor, c.assignment), c.result, format('teacher read: %s of %s: %s', c.actor, c.assignment, c.result))
FROM (VALUES
  ('vesna', 'z1', 'found f'), ('petra', 'z3', 'found f'), ('vesna', 'z3', 'not_found'), ('vesna', 'nobody', 'not_found'),
  ('marko', 'z1', 'not_found'), ('nina', 'z1', 'not_found'), ('petra', 'z1', 'not_found'), ('iva', 'z1', 'not_found'),
  ('ana', 'z1', 'not_found'), ('boris', 'z1', 'not_found'), ('tomo', 'z1', 'not_found'), ('anon', 'z1', 'ZD401: not authenticated')
) AS c (actor, assignment, result);
SELECT is(pg_temp.as_student(c.actor, c.assignment), c.result, format('student read: %s of %s: %s', c.actor, c.assignment, c.result))
FROM (VALUES
  ('ana', 'z1', 'found'), ('dora', 'z1', 'found'), ('tomo', 'z3', 'found'), ('ana', 'z3', 'not_found'), ('ana', 'nobody', 'not_found'),
  ('vesna', 'z1', 'not_found'), ('marko', 'z1', 'not_found'), ('nina', 'z1', 'not_found'), ('iva', 'z1', 'not_found'),
  ('boris', 'z1', 'not_found'), ('tomo', 'z1', 'not_found'), ('anon', 'z1', 'ZD401: not authenticated')
) AS c (actor, assignment, result);

-- Who sets: only the teacher of the assignment, whatever the input.
SELECT is(pg_temp.set_rule(c.actor, 'true', d, c.assignment), c.result, format('%s cannot set %s (%s)', c.actor, c.assignment, d))
FROM (VALUES
  ('ana', 'z1', 'ZD403: forbidden'), ('boris', 'z1', 'ZD403: forbidden'), ('marko', 'z1', 'ZD403: forbidden'),
  ('nina', 'z1', 'ZD403: forbidden'), ('petra', 'z1', 'ZD403: forbidden'), ('iva', 'z1', 'ZD403: forbidden'),
  ('tomo', 'z1', 'ZD403: forbidden'), ('vesna', 'z3', 'ZD403: forbidden'), ('vesna', 'nobody', 'ZD403: forbidden'),
  ('anon', 'z1', 'ZD401: not authenticated')
) AS c (actor, assignment, result)
CROSS JOIN unnest(ARRAY[$$'per_day', 10, NULL$$, $$'per_day', 0, NULL$$]) d;
SELECT is(pg_temp.set_rule('vesna', c.sum, c.deduction), 'ZD422: invalid input', c.what)
FROM (VALUES
  ('NULL', 'NULL, NULL, NULL', 'the sum is on or off'), ('true', $$'per_day', NULL, NULL$$, 'a deduction has a percentage'),
  ('true', $$'per_day', 0, NULL$$, '0 percent is no deduction'), ('true', $$'per_day', 101, NULL$$, 'more than everything'),
  ('true', $$'per_day', 10, 24$$, 'every day has no threshold'), ('true', $$'threshold', 10, NULL$$, 'a threshold has its hours'),
  ('true', $$'threshold', 10, -1$$, 'not before the deadline'), ('true', $$'threshold', 10, 721$$, 'at most 30 days'),
  ('true', $$'sometimes', 10, NULL$$, 'an unknown kind'), ('true', 'NULL, 10, NULL', 'a percentage without a kind'),
  ('true', 'NULL, NULL, 24', 'hours without a kind')
) AS c (sum, deduction, what);
SELECT is(pg_temp.rows(), 0::bigint, 'no refused call wrote anything');
SELECT is(pg_temp.set_rule('vesna', 'false'), 'f', 'turning off what is off is answered');
SELECT is(pg_temp.rows(), 0::bigint, 'and writes nothing');

-- A practice work has no points, and it stays one (its practice status never changes).
INSERT INTO ref VALUES ('zp', '00000000-0000-4000-8000-0000000000ae');
WITH made AS (
  INSERT INTO institution.assignment (id, course_id, institution_id, created_by, is_practice)
  VALUES (pg_temp.id('zp'), pg_temp.id('k1'), pg_temp.id('fak_a'), pg_temp.id('vesna'), true) RETURNING id)
INSERT INTO institution.assignment_version (assignment_id, version_no, title, instructions, work_type, opens_at, due_at,
  ai_policy, ai_purposes, evidence_profile, import_allowed, created_by)
SELECT id, 1, 'Vježba', 'Izmišljene upute.', 'essay', now(), now() + interval '30 days', 'prohibited', '{}', 'basic', false,
       pg_temp.id('vesna') FROM made;
SELECT is(pg_temp.set_rule('vesna', s, d, 'zp'), 'ZD422: invalid input', format('a practice work cannot have %s, %s', s, d))
  FROM (VALUES ('true', 'NULL, NULL, NULL'), ('false', $$'per_day', 10, NULL$$)) t (s, d);
SELECT is(pg_temp.set_rule('vesna', 'false', 'NULL, NULL, NULL', 'zp'), 'f', 'and has both off');

-- The two settings are apart: the student reads the deduction only, since when it stands, and never the sum.
SELECT is(pg_temp.set_rule('vesna', 'true'), 't', 'the teacher turns the sum on');
SELECT is(pg_temp.as_student('ana'), 'found', 'the student is not told of the sum');
SELECT is(pg_temp.since('ana', 'my_assignment_points_rule'), 'never', 'and no deduction was ever set');
SELECT is(pg_temp.set_rule('vesna', 'true', $$'threshold', 20, 48$$), 't threshold 20 48', 'the teacher sets a threshold');
SELECT is(pg_temp.as_student('ana'), 'found threshold 20 48', 'which the student reads before submitting');
SELECT is(pg_temp.as_teacher('vesna'), 'found t threshold 20 48', 'and the teacher reads back');
SELECT is(pg_temp.as_teacher('petra', 'z3'), 'found f', 'another assignment is as it was');
CREATE TEMP TABLE before_change AS SELECT pg_temp.since('ana', 'my_assignment_points_rule') AS at, pg_temp.rows() AS n;
SELECT is(pg_temp.set_rule('vesna', 'true', $$'threshold', 20, 48$$), 't threshold 20 48', 'the same settings again are answered');
SELECT is(pg_temp.rows(), (SELECT n FROM before_change), 'and not recorded twice');
SELECT is(pg_temp.set_rule('vesna', 'false', $$'threshold', 20, 48$$), 'f threshold 20 48', 'the sum alone is turned off');
SELECT is(pg_temp.rows(), (SELECT n + 1 FROM before_change), 'which is recorded');
SELECT is(pg_temp.since('ana', 'my_assignment_points_rule'), (SELECT at FROM before_change), 'and the deduction keeps its time');
SELECT is(pg_temp.since('vesna', 'teacher_assignment_points_rule'), (SELECT at FROM before_change), 'for the teacher too');
SELECT is(pg_temp.set_rule('vesna', 'false', $$'per_day', 100, NULL$$), 'f per_day 100', 'another deduction');
SELECT cmp_ok(pg_temp.since('ana', 'my_assignment_points_rule')::timestamptz, '>', (SELECT at::timestamptz FROM before_change), 'has its own time');

-- The record never changes, not even for its owner.
SELECT is(pg_temp.ask_as('ductus_identity', 'vesna', stmt), 'ZD409: assignment points rule change is immutable', what)
FROM (VALUES
  ('UPDATE institution.assignment_points_rule_change SET sum_points = true', 'a record cannot be updated'),
  ('DELETE FROM institution.assignment_points_rule_change', 'a record cannot be deleted'),
  ('TRUNCATE institution.assignment_points_rule_change', 'the record cannot be truncated')
) AS t (stmt, what);

-- The sum: the caller's own levels with the points of the rubric they belong to, only while it is on.
SELECT is(pg_temp.ask('vesna', format('SELECT version::text FROM app.publish_scaled_assignment_rubric({z1}, 0, %L::jsonb, %L::jsonb)',
  (SELECT jsonb_agg(jsonb_build_object('id', i, 'title', 'Izmišljeni kriterij', 'levels', jsonb_build_array(
     jsonb_build_object('label', 'Niže', 'descriptor', ''), jsonb_build_object('label', 'Srednje', 'descriptor', ''),
     jsonb_build_object('label', 'Više', 'descriptor', ''))) ORDER BY i) FROM unnest(ARRAY['a', 'b', 'c']) i),
  '[{"id": "a", "weight": 40, "points": [0, 2.5, 5]}, {"id": "b", "weight": null, "points": [1, 2, 3]}]')), '1', 'a rubric with points');
SELECT is(pg_temp.ask('vesna', $$SELECT level::text FROM collaboration.save_work_rubric_mark('doc-a', 'a', 1::smallint, 'Bilješka.')$$), '1', 'a mark');
SELECT is(pg_temp.sum('vesna'), 'f withheld=false', 'off: neither the marks nor the points are given');
SELECT is(pg_temp.set_rule('vesna', 'true', $$'per_day', 100, NULL$$), 't per_day 100', 'the sum is on');
SELECT is(pg_temp.sum('vesna'), 't 1 a/1/[0, 2.5, 5],b/-/[1, 2, 3],c/-/- withheld=false', 'on: every criterion, its level and its points');
SELECT is(pg_temp.ask('vesna', $$SELECT (criteria::text LIKE '%Bilješka%')::text FROM app.teacher_work_points('doc-a')$$), 'false', 'never the note');
SELECT is(f.result, CASE c.actor WHEN 'anon' THEN 'ZD401: not authenticated' ELSE 'ZD403: forbidden' END,
  format('%s reads no calculation of %s', c.actor, c.document))
FROM (VALUES ('ana', 'doc-a'), ('dora', 'doc-a'), ('marko', 'doc-a'), ('nina', 'doc-a'), ('petra', 'doc-a'), ('iva', 'doc-a'),
  ('boris', 'doc-a'), ('tomo', 'doc-a'), ('vesna', 'nothing'), ('anon', 'doc-a')) AS c (actor, document)
CROSS JOIN LATERAL (VALUES (pg_temp.sum(c.actor, c.document)), (pg_temp.late(c.actor, c.document))) AS f (result);

-- Ana submits 90 seconds and 25 hours late, each after a deadline of its own.
SELECT is(pg_temp.late('vesna'), 'nothing', 'nothing was late');
SET CONSTRAINTS ALL DEFERRED;
SET LOCAL ROLE ductus_evidence;
INSERT INTO evidence.document_revision (document_id, institution_id, revision, base_revision, principal_id, content_hash)
SELECT 'doc-a', pg_temp.id('fak_a'), n, n - 1, pg_temp.id('ana'), pg_temp.h('a') FROM generate_series(1, 2) n;
DO $$
DECLARE
  m record;
  v_id uuid;
BEGIN
  FOR m IN SELECT * FROM (VALUES (1, now() - interval '10 days', interval '90 seconds'), (2, now() - interval '2 days', interval '25 hours'))
             AS t (attempt, due_at, late) ORDER BY attempt LOOP
    INSERT INTO evidence.submission_request (institution_id, assignment_id, assignment_version, project_id, document_id,
      principal_id, revision, content_hash, requested_at, due_at, attempt)
    VALUES (pg_temp.id('fak_a'), pg_temp.id('z1'), 2, 'project-a', 'doc-a', pg_temp.id('ana'), m.attempt, pg_temp.h('a'),
            m.due_at + m.late, m.due_at, m.attempt) RETURNING id INTO v_id;
    INSERT INTO evidence.submission (submission_request_id, institution_id, principal_id, assignment_id, assignment_version,
      revision, artifact_hash, requested_at, due_at, request_due_at, recorded_at)
    VALUES (v_id, pg_temp.id('fak_a'), pg_temp.id('ana'), pg_temp.id('z1'), 2, m.attempt, pg_temp.h('a'),
            m.due_at + m.late, m.due_at, m.due_at, m.due_at + m.late + interval '2 seconds');
  END LOOP;
END
$$;
SET CONSTRAINTS ALL IMMEDIATE;
RESET ROLE;
SELECT is(pg_temp.late('vesna'), '1:00:01:30:none | 2:1 day 01:00:00:none', 'the deduction in force today was set after both deadlines, so it is the rule of neither');
SET LOCAL ROLE ductus_identity;
INSERT INTO institution.assignment_points_rule_change
  (assignment_id, institution_id, sum_points, late_deduction_kind, late_deduction_percent, late_deduction_after_hours, late_deduction_set_at, set_at)
VALUES (pg_temp.id('z1'), pg_temp.id('fak_a'), true, 'threshold', 15, 24, now() - interval '20 days', now() - interval '20 days'),
       (pg_temp.id('z1'), pg_temp.id('fak_a'), true, NULL, NULL, NULL, now() - interval '5 days', now() - interval '5 days'),
       (pg_temp.id('z1'), pg_temp.id('fak_a'), true, 'per_day', 10, NULL, now() - interval '2 days', now() - interval '2 days'),
       (pg_temp.id('z1'), pg_temp.id('fak_a'), false, 'per_day', 50, NULL, now() - interval '1 day', now() - interval '1 day');
RESET ROLE;
SELECT is(pg_temp.late('vesna'), '1:00:01:30:threshold:15:24:10 days | 2:1 day 01:00:00:per_day:10:00:00:00',
  'each late submission has the deduction that stood at its deadline, one set exactly at it too');
SET LOCAL ROLE ductus_identity;
INSERT INTO institution.assignment_points_rule_change
  (assignment_id, institution_id, sum_points, late_deduction_set_at, set_at)
VALUES (pg_temp.id('z1'), pg_temp.id('fak_a'), true, now() - interval '11 days', now() - interval '11 days');
RESET ROLE;
SELECT is(pg_temp.late('vesna'), '1:00:01:30:none | 2:1 day 01:00:00:none', 'a deduction taken away before the deadline is no rule at it');

-- Reading the calculation enters no grade.
SELECT is((SELECT count(*) FROM collaboration.work_grade WHERE document_id = 'doc-a'), 0::bigint, 'no grade was written');

SELECT * FROM finish();
ROLLBACK;
