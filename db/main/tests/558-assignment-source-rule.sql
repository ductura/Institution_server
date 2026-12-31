-- ED-NOV-16-SRV (20261231060000): which types of sources the instructions of an assignment allow, with a short
-- note, every value in force recorded with its time; nothing set means every type. Only the teacher of the
-- assignment sets it and reads it back; a student of the assignment reads the same; anyone else reads the same
-- not_found as for an assignment that does not exist (C-23). Only shown: nothing else in the database reads it.
-- Synthetic rows only; everything is rolled back.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/institution.inc
SELECT no_plan();

CREATE FUNCTION pg_temp.set_rule(p_actor text, p_assignment text, p_types text, p_note text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    'SELECT allowed_types::text || %L || coalesce(note, %L) FROM institution.set_assignment_source_rule({%s}, %s, %L)',
    ' ', '-', p_assignment, p_types, p_note))
$$;
CREATE FUNCTION pg_temp.read_rule(p_actor text, p_read text, p_assignment text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    'SELECT outcome || coalesce(%L || allowed_types::text || %L || coalesce(note, %L), %L) FROM app.%s({%s})',
    ' ', ' ', '-', '', p_read, p_assignment))
$$;
CREATE FUNCTION pg_temp.set_at(p_actor text, p_read text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format('SELECT coalesce(set_at::text, %L) FROM app.%s({z1})', 'never', p_read))
$$;
CREATE FUNCTION pg_temp.record(p_assignment text) RETURNS text LANGUAGE sql AS $$
  SELECT string_agg(c.allowed_types::text || ' ' || coalesce(c.note, '-'), ', ' ORDER BY c.change_seq)
    FROM institution.assignment_source_rule_change c WHERE c.assignment_id = pg_temp.id(p_assignment)
$$;

-- The record: forced RLS, no role but the owner; the inner functions are the owner's.
SELECT ok(c.relrowsecurity AND c.relforcerowsecurity, 'the record has forced row security')
  FROM pg_class c WHERE c.oid = 'institution.assignment_source_rule_change'::regclass;
SELECT ok(NOT has_table_privilege(r, 'institution.assignment_source_rule_change', p), format('%s has no %s on the record', r, p))
  FROM unnest(ARRAY['ductus_app', 'ductus_worker', 'ductus_evidence', 'public']) r
  CROSS JOIN unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE']) p;
SELECT is(has_function_privilege(r, f, 'EXECUTE'), r = 'ductus_app', format('%s: %s', r, f))
  FROM unnest(ARRAY['ductus_app', 'ductus_worker', 'ductus_evidence', 'public']) r
  CROSS JOIN unnest(ARRAY['institution.set_assignment_source_rule(uuid,text[],text)', 'app.my_assignment_source_rule(uuid)',
                          'app.teacher_assignment_source_rule(uuid)']) f;
SELECT ok(NOT has_function_privilege(r, f, 'EXECUTE'), format('%s cannot execute %s', r, f))
  FROM unnest(ARRAY['ductus_app', 'ductus_worker', 'public']) r
  CROSS JOIN unnest(ARRAY['institution.is_source_type_list(text[])', 'institution.reject_assignment_source_rule_change()',
                          'institution.assignment_source_rule_in_force(uuid)']) f;

-- Only a warning: no function outside the three routes and their helper names the rule, so none can refuse for it.
SELECT is_empty($$
  SELECT p.oid::regprocedure::text FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
   WHERE n.nspname IN ('app', 'institution', 'collaboration', 'evidence')
     AND p.prosrc ~ 'assignment_source_rule'
     AND p.oid::regprocedure::text NOT IN ('institution.set_assignment_source_rule(uuid,text[],text)',
       'institution.assignment_source_rule_in_force(uuid)', 'app.my_assignment_source_rule(uuid)',
       'app.teacher_assignment_source_rule(uuid)', 'app.institution_exit_sources()')
$$, 'no submission and no work depends on the rule');

-- Who reads: a student of the assignment and its teacher, each with the own read. Nothing set: every type, no time.
SELECT is(pg_temp.read_rule(c.actor, 'my_assignment_source_rule', c.assignment), c.result,
  format('student read: %s reads %s: %s', c.actor, c.assignment, c.result))
FROM (VALUES
  ('ana', 'z1', 'found {} -'), ('dora', 'z1', 'found {} -'), ('tomo', 'z3', 'found {} -'),
  ('ana', 'z2', 'not_found'), ('ana', 'z3', 'not_found'), ('ana', 'nobody', 'not_found'), ('tomo', 'z1', 'not_found'),
  ('boris', 'z1', 'not_found'), ('vesna', 'z1', 'not_found'), ('marko', 'z1', 'not_found'), ('nina', 'z1', 'not_found'),
  ('petra', 'z1', 'not_found'), ('iva', 'z1', 'not_found'), ('anon', 'z1', 'ZD401: not authenticated')
) AS c (actor, assignment, result);
SELECT is(pg_temp.read_rule(c.actor, 'teacher_assignment_source_rule', c.assignment), c.result,
  format('teacher read: %s reads %s: %s', c.actor, c.assignment, c.result))
FROM (VALUES
  ('vesna', 'z1', 'found {} -'), ('petra', 'z3', 'found {} -'),
  ('vesna', 'z3', 'not_found'), ('vesna', 'nobody', 'not_found'), ('marko', 'z1', 'not_found'), ('nina', 'z1', 'not_found'),
  ('petra', 'z1', 'not_found'), ('iva', 'z1', 'not_found'), ('ana', 'z1', 'not_found'), ('dora', 'z1', 'not_found'),
  ('boris', 'z1', 'not_found'), ('tomo', 'z1', 'not_found'), ('anon', 'z1', 'ZD401: not authenticated')
) AS c (actor, assignment, result);
SELECT is(pg_temp.set_at('ana', 'my_assignment_source_rule'), 'never', 'a rule never set has no time');

-- Who sets: only the teacher of the assignment.
SELECT is(pg_temp.set_rule(c.actor, c.assignment, $$'{book}'$$, 'Tekst.'), c.result, format('%s cannot set %s', c.actor, c.assignment))
FROM (VALUES
  ('ana', 'z1', 'ZD403: forbidden'), ('dora', 'z1', 'ZD403: forbidden'), ('boris', 'z1', 'ZD403: forbidden'),
  ('marko', 'z1', 'ZD403: forbidden'), ('nina', 'z1', 'ZD403: forbidden'), ('petra', 'z1', 'ZD403: forbidden'),
  ('iva', 'z1', 'ZD403: forbidden'), ('tomo', 'z1', 'ZD403: forbidden'), ('vesna', 'z3', 'ZD403: forbidden'),
  ('vesna', 'nobody', 'ZD403: forbidden'), ('anon', 'z1', 'ZD401: not authenticated')
) AS c (actor, assignment, result);

-- The list: at most 50 different names; the note: null or a visible NFC text of at most 500 characters.
SELECT is(pg_temp.set_rule('vesna', 'z1', c.types, c.note), 'ZD422: invalid input', c.what)
FROM (VALUES
  ('NULL', NULL, 'the list is never null'), ($$'{NULL}'$$, NULL, 'a null name is invalid'),
  ($$'{book,book}'$$, NULL, 'a name twice is invalid'), ($$'{Book}'$$, NULL, 'a name starts with a small letter'),
  ($$'{"book web"}'$$, NULL, 'a name has only letters'), ($$'{{book},{web}}'$$, NULL, 'a list of lists is invalid'),
  ($$ARRAY[repeat('a', 41)]$$, NULL, 'a name of 41 letters is too long'),
  ($$(SELECT array_agg(repeat('a', n)|| 'b') FROM generate_series(1, 39) n) || (SELECT array_agg(repeat('c', n)) FROM generate_series(1, 12) n)$$,
   NULL, '51 names are too many'),
  ($$'{book}'$$, '', 'an empty note is invalid'), ($$'{book}'$$, E' \n\t', 'a blank note is invalid'),
  ($$'{book}'$$, U&'\200B', 'an invisible note is invalid'), ($$'{book}'$$, U&'s\030C', 'a note that is not NFC is invalid'),
  ($$'{book}'$$, repeat('a', 501), '501 characters are too many')
) AS c (types, note, what);
SELECT is(pg_temp.record('z1'), NULL, 'no refused call recorded anything');
SELECT is(pg_temp.set_rule('vesna', 'z1', $$'{}'$$, NULL), '{} -', 'the default can be set');
SELECT is(pg_temp.record('z1'), NULL, 'and, being in force already, is not recorded');
SELECT is(pg_temp.set_rule('vesna', 'z1', $$'{}'$$, repeat('š', 500)), '{} ' || repeat('š', 500), 'a note alone, of 500 characters');

-- The rule the teacher sets is what both sides read, with the same time.
SELECT is(pg_temp.set_rule('vesna', 'z1', $$'{book,article}'$$, 'Samo recenzirano.'), '{book,article} Samo recenzirano.', 'the teacher sets the rule');
SELECT is(pg_temp.read_rule('ana', 'my_assignment_source_rule', 'z1'), 'found {book,article} Samo recenzirano.', 'the student reads it');
SELECT is(pg_temp.read_rule('vesna', 'teacher_assignment_source_rule', 'z1'), 'found {book,article} Samo recenzirano.', 'the teacher reads the same');
SELECT is(pg_temp.read_rule('petra', 'teacher_assignment_source_rule', 'z3'), 'found {} -', 'another assignment is as it was');
SELECT is(pg_temp.set_at('ana', 'my_assignment_source_rule'), pg_temp.set_at('vesna', 'teacher_assignment_source_rule'), 'since the same time');

-- The rule in force again keeps its time and writes nothing; a change in either part, and taking it back, is recorded.
CREATE TEMP TABLE unchanged AS SELECT pg_temp.set_at('ana', 'my_assignment_source_rule') AS at, pg_temp.record('z1') AS record;
SELECT is(pg_temp.set_rule('vesna', 'z1', $$'{book,article}'$$, 'Samo recenzirano.'), '{book,article} Samo recenzirano.', 'the rule in force again is answered');
SELECT is(pg_temp.set_at('ana', 'my_assignment_source_rule'), (SELECT at FROM unchanged), 'and keeps its time');
SELECT is(pg_temp.record('z1'), (SELECT record FROM unchanged), 'and is not recorded twice');
SELECT is(pg_temp.set_rule('vesna', 'z1', $$'{book,article}'$$, NULL), '{book,article} -', 'the note can be taken away');
SELECT is(pg_temp.set_rule('vesna', 'z1', $$'{}'$$, NULL), '{} -', 'and the types');
SELECT is(pg_temp.record('z1'), (SELECT record FROM unchanged) || ', {book,article} -, {} -', 'each change is recorded');
SELECT cmp_ok(pg_temp.set_at('ana', 'my_assignment_source_rule')::timestamptz, '>', (SELECT at::timestamptz FROM unchanged), 'with its own time');

-- The record never changes, not even for its owner.
SELECT is(pg_temp.ask_as('ductus_identity', 'vesna', stmt), 'ZD409: assignment source rule change is immutable', what)
FROM (VALUES
  ('UPDATE institution.assignment_source_rule_change SET note = NULL', 'a record cannot be updated'),
  ('DELETE FROM institution.assignment_source_rule_change', 'a record cannot be deleted'),
  ('TRUNCATE institution.assignment_source_rule_change', 'the record cannot be truncated')
) AS t (stmt, what);

SELECT * FROM finish();
ROLLBACK;
