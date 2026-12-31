-- 5-M21-SRV (20261231040000): the rule of an assignment about a submission after its deadline is whether it is
-- allowed and what follows from it in the teacher's words, with every value in force recorded with its time.
-- Only the teacher of the assignment sets it and reads it back; a student of the assignment reads the same;
-- anyone else reads the same not_found as for an assignment that does not exist (C-23). Synthetic rows only;
-- everything is rolled back.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/institution.inc
SELECT no_plan();

CREATE FUNCTION pg_temp.set_rule(p_actor text, p_assignment text, p_allowed text, p_text text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    'SELECT late_submission_allowed::text || %L || coalesce(consequence, %L) FROM institution.set_assignment_late_rule({%s}, %s, %L)',
    ' ', '-', p_assignment, p_allowed, p_text))
$$;
CREATE FUNCTION pg_temp.read_rule(p_actor text, p_read text, p_assignment text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    'SELECT outcome || coalesce(%L || late_submission_allowed::text || %L || coalesce(consequence, %L), %L) FROM app.%s({%s})',
    ' ', ' ', '-', '', p_read, p_assignment))
$$;
CREATE FUNCTION pg_temp.set_at(p_actor text, p_read text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format('SELECT set_at::text FROM app.%s({z1})', p_read))
$$;
CREATE FUNCTION pg_temp.record(p_assignment text) RETURNS text LANGUAGE sql AS $$
  SELECT string_agg(c.late_submission_allowed::text || ' ' || coalesce(c.consequence, '-'), ', ' ORDER BY c.change_seq)
    FROM institution.assignment_late_rule_change c WHERE c.assignment_id = pg_temp.id(p_assignment)
$$;

-- The record: forced RLS, no role but the owner; the inner functions are the owner's.
SELECT ok(c.relrowsecurity AND c.relforcerowsecurity, 'the record has forced row security')
  FROM pg_class c WHERE c.oid = 'institution.assignment_late_rule_change'::regclass;
SELECT ok(NOT has_table_privilege(r, 'institution.assignment_late_rule_change', p), format('%s has no %s on the record', r, p))
  FROM unnest(ARRAY['ductus_app', 'ductus_worker', 'ductus_evidence', 'public']) r
  CROSS JOIN unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE']) p;
SELECT is(has_function_privilege(r, f, 'EXECUTE'), r = 'ductus_app', format('%s: %s', r, f))
  FROM unnest(ARRAY['ductus_app', 'ductus_worker', 'ductus_evidence', 'public']) r
  CROSS JOIN unnest(ARRAY['institution.set_assignment_late_rule(uuid,boolean,text)', 'app.my_assignment_late_rule(uuid)',
                          'app.teacher_assignment_late_rule(uuid)']) f;
SELECT ok(NOT has_function_privilege(r, f, 'EXECUTE'), format('%s cannot execute %s', r, f))
  FROM unnest(ARRAY['ductus_app', 'ductus_worker', 'public']) r
  CROSS JOIN unnest(ARRAY['institution.record_assignment_late_rule()', 'institution.reject_assignment_late_rule_change()']) f;

-- Every assignment has its rule on record from the start: allowed, with no text.
SELECT is((SELECT count(*) FROM institution.assignment a WHERE pg_temp.record((SELECT o.key FROM (VALUES ('z1'), ('z2'), ('z3')) o(key)
             WHERE pg_temp.id(o.key) = a.id)) IS DISTINCT FROM 'true -' AND a.id IN (pg_temp.id('z1'), pg_temp.id('z2'), pg_temp.id('z3'))),
  0::bigint, 'a new assignment is recorded with its default rule');
SELECT is((SELECT count(*) FROM institution.assignment a WHERE NOT EXISTS (
             SELECT 1 FROM institution.assignment_late_rule_change c WHERE c.assignment_id = a.id)),
  0::bigint, 'no assignment is without a recorded rule');

-- Who reads: a student of the assignment and its teacher, each with the own read.
SELECT is(pg_temp.read_rule(c.actor, 'my_assignment_late_rule', c.assignment), c.result,
  format('student read: %s reads %s: %s', c.actor, c.assignment, c.result))
FROM (VALUES
  ('ana', 'z1', 'found true -'), ('dora', 'z1', 'found true -'), ('tomo', 'z3', 'found true -'),
  ('ana', 'z2', 'not_found'), ('ana', 'z3', 'not_found'), ('ana', 'nobody', 'not_found'), ('tomo', 'z1', 'not_found'),
  ('boris', 'z1', 'not_found'), ('vesna', 'z1', 'not_found'), ('marko', 'z1', 'not_found'), ('nina', 'z1', 'not_found'),
  ('petra', 'z1', 'not_found'), ('iva', 'z1', 'not_found'), ('anon', 'z1', 'ZD401: not authenticated')
) AS c (actor, assignment, result);
SELECT is(pg_temp.read_rule(c.actor, 'teacher_assignment_late_rule', c.assignment), c.result,
  format('teacher read: %s reads %s: %s', c.actor, c.assignment, c.result))
FROM (VALUES
  ('vesna', 'z1', 'found true -'), ('petra', 'z3', 'found true -'),
  ('vesna', 'z3', 'not_found'), ('vesna', 'nobody', 'not_found'), ('marko', 'z1', 'not_found'), ('nina', 'z1', 'not_found'),
  ('petra', 'z1', 'not_found'), ('iva', 'z1', 'not_found'), ('ana', 'z1', 'not_found'), ('dora', 'z1', 'not_found'),
  ('boris', 'z1', 'not_found'), ('tomo', 'z1', 'not_found'), ('anon', 'z1', 'ZD401: not authenticated')
) AS c (actor, assignment, result);

-- Who sets: only the teacher of the assignment.
SELECT is(pg_temp.set_rule(c.actor, c.assignment, 'false', 'Tekst.'), c.result, format('%s cannot set %s', c.actor, c.assignment))
FROM (VALUES
  ('ana', 'z1', 'ZD403: forbidden'), ('dora', 'z1', 'ZD403: forbidden'), ('boris', 'z1', 'ZD403: forbidden'),
  ('marko', 'z1', 'ZD403: forbidden'), ('nina', 'z1', 'ZD403: forbidden'), ('petra', 'z1', 'ZD403: forbidden'),
  ('iva', 'z1', 'ZD403: forbidden'), ('tomo', 'z1', 'ZD403: forbidden'), ('vesna', 'z3', 'ZD403: forbidden'),
  ('vesna', 'nobody', 'ZD403: forbidden'), ('anon', 'z1', 'ZD401: not authenticated')
) AS c (actor, assignment, result);

-- The text: null or a visible NFC text of at most 1000 characters.
SELECT is(pg_temp.set_rule('vesna', 'z1', c.allowed, c.consequence), 'ZD422: invalid input', c.what)
FROM (VALUES
  ('NULL', 'Tekst.', 'the rule says whether it is allowed'), ('true', '', 'an empty text is invalid'),
  ('true', E' \n\t', 'a blank text is invalid'), ('true', U&'\200B', 'an invisible text is invalid'),
  ('true', U&'s\030C', 'a text that is not NFC is invalid'), ('true', repeat('a', 1001), '1001 characters are too many')
) AS c (allowed, consequence, what);
SELECT is(pg_temp.record('z1'), 'true -', 'no refused call changed or recorded anything');
SELECT is(pg_temp.set_rule('vesna', 'z1', 'true', repeat('š', 1000)), 'true ' || repeat('š', 1000), '1000 characters are accepted');
SELECT is(pg_temp.set_rule('vesna', 'z1', 'true', NULL), 'true -', 'the text can be taken away');

-- The rule the teacher sets is what both sides read, with the same time.
CREATE TEMP TABLE before_change AS SELECT pg_temp.set_at('ana', 'my_assignment_late_rule')::timestamptz AS at;
SELECT is(pg_temp.set_rule('vesna', 'z1', 'true', 'Manje bodova.'), 'true Manje bodova.', 'the teacher sets the rule');
SELECT is(pg_temp.read_rule('ana', 'my_assignment_late_rule', 'z1'), 'found true Manje bodova.', 'the student reads it');
SELECT is(pg_temp.read_rule('vesna', 'teacher_assignment_late_rule', 'z1'), 'found true Manje bodova.', 'the teacher reads the same');
SELECT is(pg_temp.read_rule('petra', 'teacher_assignment_late_rule', 'z3'), 'found true -', 'another assignment is as it was');
SELECT is(pg_temp.set_at('ana', 'my_assignment_late_rule'), pg_temp.set_at('vesna', 'teacher_assignment_late_rule'), 'since the same time');
SELECT cmp_ok(pg_temp.set_at('ana', 'my_assignment_late_rule')::timestamptz, '>', (SELECT at FROM before_change), 'which is the time of the change');

-- The rule in force again keeps its time and writes nothing; a change in either part is recorded.
CREATE TEMP TABLE unchanged AS SELECT pg_temp.set_at('ana', 'my_assignment_late_rule') AS at, pg_temp.record('z1') AS record;
SELECT is(pg_temp.set_rule('vesna', 'z1', 'true', 'Manje bodova.'), 'true Manje bodova.', 'the rule in force again is answered');
SELECT is(pg_temp.set_at('ana', 'my_assignment_late_rule'), (SELECT at FROM unchanged), 'and keeps its time');
SELECT is(pg_temp.record('z1'), (SELECT record FROM unchanged), 'and is not recorded twice');

-- The older setter of the boolean keeps the text and is recorded too.
SELECT is(pg_temp.ask('vesna', 'SELECT late_submission_allowed::text FROM institution.set_late_submission_allowed({z1}, false)'), 'false', 'the older setter forbids it');
SELECT is(pg_temp.read_rule('ana', 'my_assignment_late_rule', 'z1'), 'found false Manje bodova.', 'the text stays');
SELECT is(pg_temp.record('z1'), (SELECT record FROM unchanged) || ', false Manje bodova.', 'and the change is recorded');
SELECT is(pg_temp.ask('ana', 'SELECT late_submission_allowed::text FROM app.my_assignment_late_submission({z1})'), 'false', 'the older read agrees');
SELECT ok((SELECT bool_and(c.set_at >= c.previous) FROM (
    SELECT set_at, lag(set_at, 1, set_at) OVER (ORDER BY change_seq) AS previous FROM institution.assignment_late_rule_change
     WHERE assignment_id = pg_temp.id('z1')) c), 'the times of the record follow its order');

-- The record never changes, not even for its owner; the application cannot write the column.
SELECT is(pg_temp.ask_as('ductus_identity', 'vesna', stmt), 'ZD409: assignment late rule change is immutable', what)
FROM (VALUES
  ('UPDATE institution.assignment_late_rule_change SET late_submission_allowed = true', 'a record cannot be updated'),
  ('DELETE FROM institution.assignment_late_rule_change', 'a record cannot be deleted'),
  ('TRUNCATE institution.assignment_late_rule_change', 'the record cannot be truncated')
) AS t (stmt, what);
SELECT alike(pg_temp.ask('vesna', 'UPDATE institution.assignment SET late_submission_consequence = NULL RETURNING 1'), '42501:%',
  'the application cannot write the column directly');

SELECT * FROM finish();
ROLLBACK;
