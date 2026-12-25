-- SRV-STU-PLAN (migration 20261225100000): the student's own plan of steps for
-- one assignment. Only the owner reads and writes it, and only while an open
-- student of the assignment's course; the row policy is what guards the table.
-- Personas of institution.inc, all invented: Ana and Dora are students of K1
-- (Vesna teaches it, Z1 is its assignment); Tomo is a student of K3 at fak-b
-- (Z3); Boris is in no course.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/institution.inc
SELECT no_plan();

-- 1. The table, its policy and the calls.
SELECT is(
  (SELECT string_agg(a.attname || ' ' || format_type(a.atttypid, a.atttypmod) || CASE WHEN a.attnotnull THEN ' not null' ELSE '' END,
                     ', ' ORDER BY a.attnum)
   FROM pg_attribute a WHERE a.attrelid = 'institution.student_task_plan'::regclass AND a.attnum > 0 AND NOT a.attisdropped),
  'student_id uuid not null, assignment_id uuid not null, institution_id uuid not null, steps jsonb not null, state_version bigint not null, updated_at timestamp with time zone not null',
  'student_task_plan holds the steps, their version and nothing else'
);
SELECT ok(
  (SELECT c.relrowsecurity AND c.relforcerowsecurity AND c.relowner = 'ductus_identity'::regrole
   FROM pg_class c WHERE c.oid = 'institution.student_task_plan'::regclass),
  'student_task_plan has ENABLE and FORCE ROW LEVEL SECURITY and belongs to ductus_identity'
);
SELECT is(
  (SELECT string_agg(pol.polname || ' ' || pol.polcmd::text || ' ' || array_to_string(pol.polroles::regrole[], ','), ' | ')
   FROM pg_policy pol WHERE pol.polrelid = 'institution.student_task_plan'::regclass),
  'student_task_plan_session_owner * ductus_identity',
  'the only policy is the owner role''s, for every command'
);
SELECT is(
  (SELECT pg_get_expr(pol.polqual, pol.polrelid) || ' | ' || pg_get_expr(pol.polwithcheck, pol.polrelid)
   FROM pg_policy pol WHERE pol.polrelid = 'institution.student_task_plan'::regclass),
  '((student_id = ( SELECT app.current_user_id() AS current_user_id)) AND (institution_id = ( SELECT app.current_institution_id() AS current_institution_id)))'
  || ' | '
  || '((student_id = ( SELECT app.current_user_id() AS current_user_id)) AND (institution_id = ( SELECT app.current_institution_id() AS current_institution_id)))',
  'the policy reads and writes only the session''s student and institution'
);
SELECT is(
  (SELECT string_agg(p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ') ' || p.provolatile::text
          || CASE WHEN p.prosecdef THEN ' definer' ELSE '' END
          || ' ' || array_to_string(p.proconfig, ',')
          || CASE WHEN has_function_privilege('ductus_app', p.oid, 'EXECUTE') THEN ' app' ELSE '' END
          || CASE WHEN has_function_privilege('public', p.oid, 'EXECUTE') THEN ' public' ELSE '' END, ' | ' ORDER BY p.proname)
   FROM pg_proc p
   WHERE p.pronamespace = 'institution'::regnamespace AND p.proname ~ 'task_plan'),
  'is_task_plan_day(p_day text) i search_path="" | is_task_plan_steps(p_value jsonb) i search_path="" | set_student_task_plan(p_assignment_id uuid, p_expected_version bigint, p_steps jsonb) v definer search_path="" app | student_task_plan(p_assignment_id uuid) s definer search_path="" app | student_task_plan_basis(p_assignment_id uuid) s definer search_path="" app',
  'three calls for ductus_app, with no argument for a user or an institution, and PUBLIC calls none'
);
SELECT is(
  (SELECT string_agg(t.tgname, ',') FROM pg_trigger t WHERE t.tgrelid = 'institution.student_task_plan'::regclass AND NOT t.tgisinternal),
  NULL, 'no trigger on student_task_plan'
);

-- 2. The access matrix of the table: role by operation.
CREATE FUNCTION pg_temp.probe(p_role text, p_actor text, p_op text) RETURNS text
LANGUAGE plpgsql AS $$
DECLARE
  v_result text;
BEGIN
  v_result := pg_temp.ask_as(p_role, p_actor, CASE p_op
    WHEN 'SELECT' THEN 'SELECT ''rows='' || count(*) FROM institution.student_task_plan'
    WHEN 'INSERT' THEN 'WITH x AS (INSERT INTO institution.student_task_plan (student_id, assignment_id, institution_id, steps, state_version) VALUES ({ana}, {z1}, {fak_a}, ''[]'', 1) RETURNING 1) SELECT ''rows='' || count(*) FROM x'
    WHEN 'UPDATE' THEN 'WITH x AS (UPDATE institution.student_task_plan SET steps = ''[]'' RETURNING 1) SELECT ''rows='' || count(*) FROM x'
    WHEN 'DELETE' THEN 'WITH x AS (DELETE FROM institution.student_task_plan RETURNING 1) SELECT ''rows='' || count(*) FROM x'
  END);
  RETURN CASE
    WHEN v_result LIKE '42501: permission denied for schema %' THEN 'no schema privilege'
    WHEN v_result LIKE '42501: permission denied for table %' THEN 'no table privilege'
    WHEN v_result LIKE '42501: new row violates row-level security policy %' THEN 'policy refuses'
    ELSE v_result
  END;
END
$$;
SELECT is(pg_temp.probe(r.role, 'anon', o.op), r.expect[o.n], format('%s: %s on student_task_plan', r.role, o.op))
FROM (VALUES
  ('ductus_app', ARRAY['no table privilege', 'no table privilege', 'no table privilege', 'no table privilege']),
  ('ductus_auth', ARRAY['no schema privilege', 'no schema privilege', 'no schema privilege', 'no schema privilege']),
  ('ductus_evidence', ARRAY['no schema privilege', 'no schema privilege', 'no schema privilege', 'no schema privilege']),
  ('ductus_migrator', ARRAY['no table privilege', 'no table privilege', 'no table privilege', 'no table privilege']),
  ('ductus_retention', ARRAY['no schema privilege', 'no schema privilege', 'no schema privilege', 'no schema privilege']),
  ('ductus_worker', ARRAY['no schema privilege', 'no schema privilege', 'no schema privilege', 'no schema privilege']),
  ('ductus_test_stranger', ARRAY['no schema privilege', 'no schema privilege', 'no schema privilege', 'no schema privilege']),
  -- The owner role itself, without a session: the policy leaves it nothing.
  ('ductus_identity', ARRAY['rows=0', 'policy refuses', 'rows=0', 'rows=0'])
) AS r (role, expect)
CROSS JOIN unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE']) WITH ORDINALITY AS o (op, n);
SELECT ok(NOT has_function_privilege(r.role, f.fn, 'EXECUTE'), format('%s does not call %s', r.role, f.fn))
FROM unnest(ARRAY['ductus_auth', 'ductus_evidence', 'ductus_worker', 'ductus_retention', 'ductus_test_stranger']) AS r (role)
CROSS JOIN unnest(ARRAY['institution.student_task_plan(uuid)', 'institution.set_student_task_plan(uuid,bigint,jsonb)']) AS f (fn);
SELECT ok(NOT has_function_privilege('ductus_app', f.fn, 'EXECUTE'), format('ductus_app does not call %s', f.fn))
FROM unnest(ARRAY['institution.is_task_plan_day(text)', 'institution.is_task_plan_steps(jsonb)']) AS f (fn);

SELECT ok(NOT has_table_privilege('ductus_app', 'institution.student_task_plan', 'SELECT, INSERT, UPDATE, DELETE'),
  'ductus_app has no privilege on institution.student_task_plan');

-- 3. A plan never written, then written, read back, and replaced only at its version.
SELECT is(pg_temp.ask('ana', $$ SELECT s.steps::text || ' ' || s.state_version FROM institution.student_task_plan({z1}) s $$),
  '[] 0', 'Ana reads a plan never written: no steps, version 0');
SELECT is(pg_temp.ask('ana', $$ SELECT w.status || ' ' || w.steps::text || ' ' || w.state_version FROM institution.set_student_task_plan({z1}, 0,
  '[{"id": "s1", "text": "Izmišljeni korak", "done": false, "day": "2027-01-05"}, {"id": "s2", "text": "Drugi korak", "done": true}]') w $$),
  'ok [{"id": "s1", "day": "2027-01-05", "done": false, "text": "Izmišljeni korak"}, {"id": "s2", "done": true, "text": "Drugi korak"}] 1',
  'Ana writes two steps at version 0 and the version is 1');
SELECT is(pg_temp.ask('ana', $$ SELECT w.status || ' ' || w.state_version FROM institution.set_student_task_plan({z1}, 0, '[]') w $$),
  'conflict 1', 'a write at the old version is a conflict that answers the version kept');
SELECT is(pg_temp.ask('ana', $$ SELECT jsonb_array_length(s.steps)::text || ' ' || s.state_version FROM institution.student_task_plan({z1}) s $$),
  '2 1', 'the conflict wrote nothing: two steps at version 1');
SELECT is(pg_temp.ask('ana', $$ SELECT w.status || ' ' || w.steps::text || ' ' || w.state_version FROM institution.set_student_task_plan({z1}, 1, '[]') w $$),
  'ok [] 2', 'a write at the version read empties the plan and raises the version to 2');
SELECT is(pg_temp.ask('ana', $$ SELECT w.status || ' ' || w.state_version FROM institution.set_student_task_plan({z1}, 0, '[]') w $$),
  'conflict 2', 'the emptied plan keeps its version: version 0 stays a conflict');
SELECT is(pg_temp.ask('ana', $$ SELECT w.status || ' ' || w.state_version FROM institution.set_student_task_plan({z1}, 5, '[]') w $$),
  'conflict 2', 'a version from the future is a conflict too');
SELECT is(pg_temp.ask('ana', $$ SELECT w.status || ' ' || w.state_version FROM institution.set_student_task_plan({z1}, 2, '[{"id": "a", "text": "Ponovno", "done": false}]') w $$),
  'ok 3', 'Ana writes again at version 2');

-- 4. Each student their own: Dora of the same course, Tomo of another institution.
SELECT is(pg_temp.ask('dora', $$ SELECT s.steps::text || ' ' || s.state_version FROM institution.student_task_plan({z1}) s $$),
  '[] 0', 'Dora, same course, reads her own empty plan, never Ana''s');
SELECT is(pg_temp.ask('dora', $$ SELECT w.status || ' ' || w.state_version FROM institution.set_student_task_plan({z1}, 0, '[{"id": "d", "text": "Doraci", "done": false}]') w $$),
  'ok 1', 'Dora writes her plan at version 0 while Ana''s is at 3');
SELECT is(pg_temp.ask('ana', $$ SELECT s.steps::text FROM institution.student_task_plan({z1}) s $$),
  '[{"id": "a", "done": false, "text": "Ponovno"}]', 'Ana''s plan is untouched by Dora''s write');
SELECT is(
  (SELECT string_agg(p.name || ' ' || (u.institution_id = p.institution_id)::text || ' ' || u.state_version, ' | ' ORDER BY p.name)
     FROM institution.student_task_plan u JOIN person p ON p.id = u.student_id),
  'ana true 3 | dora true 1', 'one row per student and assignment, with the session''s institution');

-- 5. Everyone without an open student membership of the course reads and writes nothing.
SELECT is(pg_temp.ask('vesna', $$ SELECT count(*)::text FROM institution.student_task_plan({z1}) $$), '0',
  'Vesna teaches K1 and is no student: no row');
SELECT is(pg_temp.ask('vesna', $$ SELECT count(*)::text FROM institution.set_student_task_plan({z1}, 0, '[]') $$), '0',
  'Vesna writes nothing');
SELECT is(pg_temp.ask('tomo', $$ SELECT count(*)::text FROM institution.student_task_plan({z1}) $$), '0',
  'Tomo of fak-b reads nothing of Z1');
SELECT is(pg_temp.ask('tomo', $$ SELECT count(*)::text FROM institution.set_student_task_plan({z1}, 0, '[]') $$), '0',
  'Tomo writes nothing on Z1');
SELECT is(pg_temp.ask('boris', $$ SELECT count(*)::text FROM institution.student_task_plan({z1}) $$), '0',
  'Boris in no course reads nothing');
SELECT is(pg_temp.ask('ana', $$ SELECT count(*)::text FROM institution.student_task_plan({z2}) $$), '0',
  'Ana is not in K2: no row for Z2');
SELECT is(pg_temp.ask('ana', $$ SELECT count(*)::text FROM institution.set_student_task_plan({z2}, 0, '[]') $$), '0',
  'Ana writes nothing on Z2');
SELECT is(pg_temp.ask('ana', $$ SELECT count(*)::text FROM institution.student_task_plan('00000000-0000-4000-8000-00000000ffff') $$), '0',
  'an unknown assignment is no row');
SELECT is(pg_temp.ask('ana', $$ SELECT count(*)::text FROM institution.student_task_plan(NULL) $$), '0',
  'a null assignment is no row');
SELECT is(pg_temp.ask('ana', $$ SELECT count(*)::text FROM institution.set_student_task_plan(NULL, 0, '[]') $$), '0',
  'a null assignment writes nothing');
SELECT is(pg_temp.ask('anon', $$ SELECT count(*)::text FROM institution.student_task_plan({z1}) $$),
  'ZD401: not authenticated', 'without a session the read is refused');
SELECT is(pg_temp.ask('anon', $$ SELECT count(*)::text FROM institution.set_student_task_plan({z1}, 0, '[]') $$),
  'ZD401: not authenticated', 'without a session the write is refused');
SELECT is((SELECT count(*)::text FROM institution.student_task_plan), '2', 'no refused call wrote a row');

-- 6. The row policy holds even for the owner role: only the session's own rows.
SELECT is(pg_temp.ask_as('ductus_identity', 'ana', 'SELECT ''rows='' || count(*) FROM institution.student_task_plan'), 'rows=1',
  'as the owner role with Ana''s session only Ana''s row is seen');
SELECT is(pg_temp.ask_as('ductus_identity', 'ana',
  'WITH x AS (UPDATE institution.student_task_plan SET steps = ''[]'' WHERE student_id = {dora} RETURNING 1) SELECT ''rows='' || count(*) FROM x'),
  'rows=0', 'the owner role with Ana''s session changes none of Dora''s');
SELECT is(pg_temp.ask_as('ductus_identity', 'ana',
  'WITH x AS (INSERT INTO institution.student_task_plan (student_id, assignment_id, institution_id, steps, state_version) VALUES ({dora}, {z1}, {fak_a}, ''[]'', 9) RETURNING 1) SELECT ''rows='' || count(*) FROM x'),
  '42501: new row violates row-level security policy for table "student_task_plan"', 'nor adds a row for Dora');

-- 7. Steps outside the shape are ZD422, whatever the plan kept.
SELECT is(pg_temp.ask('ana', format($q$ SELECT count(*)::text FROM institution.set_student_task_plan({z1}, 3, %L) $q$, v.steps)),
  'ZD422: invalid input', v.name)
FROM (VALUES
  ('an object, not a list', '{"id": "a"}'),
  ('a step with an extra key', '[{"id": "a", "text": "T", "done": false, "x": 1}]'),
  ('a step without done', '[{"id": "a", "text": "T"}]'),
  ('done as a string', '[{"id": "a", "text": "T", "done": "da"}]'),
  ('an empty text', '[{"id": "a", "text": "", "done": false}]'),
  ('a text of white space', '[{"id": "a", "text": "   ", "done": false}]'),
  ('a control character', E'[{"id": "a", "text": "T\\u0007", "done": false}]'),
  ('a bidirectional control character', E'[{"id": "a", "text": "\\u202eT", "done": false}]'),
  ('a text of 121 characters', '[{"id": "a", "text": "' || repeat('ž', 121) || '", "done": false}]'),
  ('a day that does not exist', '[{"id": "a", "text": "T", "done": false, "day": "2027-02-30"}]'),
  ('a day written otherwise', '[{"id": "a", "text": "T", "done": false, "day": "5.1.2027"}]'),
  ('a day that is null', '[{"id": "a", "text": "T", "done": false, "day": null}]'),
  ('an id with a space', '[{"id": "a b", "text": "T", "done": false}]'),
  ('an empty id', '[{"id": "", "text": "T", "done": false}]'),
  ('a repeated id', '[{"id": "a", "text": "T", "done": false}, {"id": "a", "text": "U", "done": false}]'),
  ('21 steps', (SELECT jsonb_agg(jsonb_build_object('id', 's' || n, 'text', 'T', 'done', false))::text FROM generate_series(1, 21) n))
) AS v (name, steps);
SELECT is(pg_temp.ask('ana', $$ SELECT count(*)::text FROM institution.set_student_task_plan({z1}, -1, '[]') $$),
  'ZD422: invalid input', 'a negative version is refused');
SELECT is(pg_temp.ask('ana', $$ SELECT count(*)::text FROM institution.set_student_task_plan({z1}, NULL, '[]') $$),
  'ZD422: invalid input', 'no version is refused');
SELECT is(pg_temp.ask('ana', $$ SELECT w.state_version::text FROM institution.set_student_task_plan({z1}, 3,
  (SELECT jsonb_agg(jsonb_build_object('id', 's' || n, 'text', 'Korak ' || n, 'done', n % 2 = 0, 'day', '2027-01-0' || (n % 9 + 1))) FROM generate_series(1, 20) n)) w $$),
  '4', 'twenty steps, each with a day, are the most a plan holds');

-- 8. A membership that ended is no access.
UPDATE institution.course_member SET member_to = now()
 WHERE user_id = pg_temp.id('ana') AND course_id = pg_temp.id('k1');
SELECT is(pg_temp.ask('ana', $$ SELECT count(*)::text FROM institution.student_task_plan({z1}) $$), '0', 'Ana out of K1 reads no row');
SELECT is(pg_temp.ask('ana', $$ SELECT count(*)::text FROM institution.set_student_task_plan({z1}, 4, '[]') $$), '0', 'Ana out of K1 writes nothing');

SELECT * FROM finish();
ROLLBACK;
