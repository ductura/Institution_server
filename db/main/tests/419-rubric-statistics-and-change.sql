-- RUBRIKA-STATISTIKA-SRV (20261226000000): counts per criterion of the caller's own marks, and the
-- recalculation and record of a rubric changed after grading. Personas of the shared fixture, all
-- invented: Vesna teaches K1 (assignment z1), Ana's work is doc-a, Dora and Tomo are not part of it.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
SELECT no_plan();

SELECT ok(c.relrowsecurity AND c.relforcerowsecurity, 'RLS is forced on assignment_rubric_change')
  FROM pg_class c WHERE c.oid = 'institution.assignment_rubric_change'::regclass;
SELECT ok(NOT has_table_privilege(r, 'institution.assignment_rubric_change', 'SELECT,INSERT,UPDATE,DELETE'),
  r || ' has only RPC access to the record')
  FROM (VALUES ('ductus_app'), ('ductus_worker'), ('public')) AS t(r);
SELECT ok(NOT has_function_privilege(r, f, 'EXECUTE'), r || ' cannot call ' || f)
  FROM (VALUES ('ductus_worker'), ('public')) AS x(r)
  CROSS JOIN unnest(ARRAY['app.assignment_rubric_stats(uuid)', 'app.list_assignment_rubric_changes(uuid,text)',
    'institution.list_rubric_change_notifications(uuid)']) AS f;

CREATE FUNCTION pg_temp.crit(p_id text, p_title text DEFAULT 'Izmišljeni kriterij') RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
  SELECT jsonb_build_object('id', p_id, 'title', p_title, 'levels', jsonb_build_array(
    jsonb_build_object('label', 'Niže', 'descriptor', ''),
    jsonb_build_object('label', 'Srednje', 'descriptor', ''),
    jsonb_build_object('label', 'Više', 'descriptor', '')))
$$;
CREATE FUNCTION pg_temp.pub(p_actor text, p_expected int, p_list text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format('SELECT version::text FROM app.publish_assignment_rubric(%L::uuid, %s, %L::jsonb)',
    pg_temp.id('z1'), p_expected, p_list))
$$;
CREATE FUNCTION pg_temp.stats(p_actor text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format($q$ SELECT coalesce(string_agg(rubric_version || ':' || criterion_id || '=' || level_low || '/' || level_middle || '/' || level_high || '/' || works, ' '), 'none')
    FROM app.assignment_rubric_stats(%L::uuid) $q$, pg_temp.id('z1')))
$$;
CREATE FUNCTION pg_temp.changes(p_actor text, p_side text DEFAULT NULL) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format($q$ SELECT coalesce(string_agg(from_version || '>' || to_version || ' +' || array_to_string(added, ',') || ' -' || array_to_string(removed, ',')
    || ' ~' || array_to_string(reworded, ',') || ' c' || coalesce(carried::text, 'x') || ' d' || coalesce(dropped::text, 'x'), ';' ORDER BY to_version), 'none')
    FROM app.list_assignment_rubric_changes(%L::uuid, %L) $q$, pg_temp.id('z1'),
    coalesce(p_side, CASE WHEN p_actor = 'vesna' THEN 'teacher' ELSE 'student' END)))
$$;

-- Defaults: six zero rows in order; a first rubric over an unmarked assignment records nothing.
SELECT is(pg_temp.stats('vesna'), '0:topic=0/0/0/0 0:structure=0/0/0/0 0:sources=0/0/0/0 0:method=0/0/0/0 0:language=0/0/0/0 0:formatting=0/0/0/0',
  'no rubric and no mark: the six default criteria with zero counts');
SELECT is(pg_temp.pub('vesna', 0, jsonb_build_array(pg_temp.crit('a'), pg_temp.crit('b'), pg_temp.crit('c'))::text), '1', 'version 1');
SELECT is(pg_temp.changes('vesna'), 'none', 'a first rubric over nothing graded leaves no record');

-- Marks on version 1: a=low, b=high, c=middle with a note.
SELECT is(pg_temp.ask('vesna', $$ SELECT count(*) FROM collaboration.save_work_rubric_mark('doc-a', 'a', 0::smallint, NULL) $$), '1', 'mark a');
SELECT is(pg_temp.ask('vesna', $$ SELECT count(*) FROM collaboration.save_work_rubric_mark('doc-a', 'b', 2::smallint, NULL) $$), '1', 'mark b');
SELECT is(pg_temp.ask('vesna', $$ SELECT count(*) FROM collaboration.save_work_rubric_mark('doc-a', 'c', 1::smallint, 'Izmišljena bilješka') $$), '1', 'mark c');
SELECT is(pg_temp.stats('vesna'), '1:a=1/0/0/1 1:b=0/0/1/1 1:c=0/1/0/1', 'counts per criterion, in the rubric order');

-- Nobody else reads them: not the student, not a stranger, not another teacher; no session.
SELECT is(pg_temp.stats(a), 'ZD404: not found', a || ' gets the same 404') FROM (VALUES ('ana'), ('dora'), ('tomo'), ('iva'), ('petra')) AS t(a);
SELECT is(pg_temp.stats('anon'), 'ZD401: not authenticated', 'statistics need a session');
SELECT is(pg_temp.ask('vesna', format($q$ SELECT count(*) FROM app.assignment_rubric_stats(%L::uuid) $q$, '00000000-0000-4000-8000-0000000000ff')),
  'ZD404: not found', 'an unknown assignment is the same 404');

-- A published assessment makes the student a recipient of the notice.
INSERT INTO collaboration.assessment_publication (institution_id, document_id, assignment_id, owner_id, author_id, rubric_version, selected_levels, feedback)
VALUES (pg_temp.id('fak_a'), 'doc-a', pg_temp.id('z1'), pg_temp.id('ana'), pg_temp.id('vesna'), 1, '[]', 'Izmišljeno obrazloženje');

-- Change: a stays (reworded), b stays, c goes, d is new.
SELECT is(pg_temp.pub('vesna', 0, jsonb_build_array(pg_temp.crit('a'))::text), 'ZD409: conflict', 'a stale expected version is a conflict');
SELECT is(pg_temp.pub('vesna', 1, jsonb_build_array(pg_temp.crit('a', 'Drugi naslov'), pg_temp.crit('b'), pg_temp.crit('d'))::text), '2', 'version 2');
SELECT is(pg_temp.stats('vesna'), '2:a=1/0/0/1 2:b=0/0/1/1 2:d=0/0/0/0', 'the marks of the criteria that stay are carried; d starts empty; c is not counted');
SELECT is(pg_temp.ask('vesna', $$ SELECT string_agg(rubric_version || ':' || criterion_id, ' ' ORDER BY rubric_version, criterion_id) FROM collaboration.list_work_rubric('doc-a') $$),
  '2:a 2:b 2:d', 'the work reads the new version only');
SELECT is((SELECT string_agg(rubric_version || ':' || criterion_id || '=' || level, ' ' ORDER BY rubric_version, criterion_id)
             FROM collaboration.work_rubric_level WHERE document_id = 'doc-a'),
  '1:a=0 1:b=2 1:c=1 2:a=0 2:b=2', 'the old rows stay and the carried ones keep level; the dropped one is not copied');
SELECT is(pg_temp.changes('vesna'), '1>2 +d -c ~a c2 d1', 'the teacher reads the record with counts');
SELECT is(pg_temp.changes('ana'), '1>2 +d -c ~a cx dx', 'the student reads the record without counts');
SELECT is(pg_temp.changes('tomo'), 'ZD404: not found', 'a stranger reads nothing');
SELECT is(pg_temp.changes('ana', 'teacher'), 'ZD404: not found', 'a student asking for the teacher side reads the same 404');
SELECT is(pg_temp.changes('vesna', 'student'), 'ZD404: not found', 'a teacher asking for the student side reads the same 404');
SELECT is(pg_temp.changes('vesna', 'other'), 'ZD404: not found', 'an unknown side is the same 404');
SELECT is(pg_temp.changes('anon'), 'ZD401: not authenticated', 'no session, no record');

-- The notice: the student of the work with a published assessment, nobody else.
SELECT is((SELECT string_agg(u.id::text || ':' || n.kind || ':' || (n.target_id = pg_temp.id('z1'))::text, ' ')
             FROM institution.notification n JOIN identity.user_account u ON u.id = n.recipient_id WHERE n.kind = 'rubric_changed'),
  pg_temp.id('ana')::text || ':rubric_changed:true', 'only Ana is told, identifiers only');
SELECT is(pg_temp.ask('ana', $$ SELECT count(*) || ':' || min(to_version) FROM institution.list_rubric_change_notifications(NULL) $$), '1:2', 'Ana lists it');
SELECT is(pg_temp.ask('dora', $$ SELECT count(*) FROM institution.list_rubric_change_notifications(NULL) $$), '0', 'Dora lists none');
SELECT is(pg_temp.ask('vesna', $$ SELECT count(*) FROM institution.list_rubric_change_notifications(NULL) $$), '0', 'the teacher lists none');

-- Append only for every role.
SELECT throws_ok($$ UPDATE institution.assignment_rubric_change SET carried = 0 $$, 'ZD409', NULL, 'the record cannot be changed');
SELECT throws_ok($$ DELETE FROM institution.assignment_rubric_change $$, 'ZD409', NULL, 'the record cannot be deleted');

SELECT * FROM finish();
ROLLBACK;
