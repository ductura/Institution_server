-- ED-POB-10.a: where a student last edited her work. Everyone keeps and reads
-- only an own place: in a team's shared document each member has one and does
-- not read another's. The teacher, the mentor, another student, another
-- institution and who left get the answer of an unknown work. The place does
-- not change the work. Every person, document and block is invented.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
SELECT no_plan();

CREATE FUNCTION pg_temp.keep(p_actor text, p_block text, p_offset integer, p_document text DEFAULT 'doc-a')
RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    $q$ SELECT CASE WHEN collaboration.set_editing_place(%L, %L, %L) IS NULL THEN 'forgotten' ELSE 'kept' END $q$,
    p_document, p_block, p_offset))
$$;
CREATE FUNCTION pg_temp.place(p_actor text, p_document text DEFAULT 'doc-a') RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    $q$ SELECT coalesce(string_agg(block || '+' || block_offset, ','), 'none')
          FROM collaboration.get_editing_place(%L) $q$, p_document))
$$;
CREATE FUNCTION pg_temp.kept() RETURNS text LANGUAGE sql AS $$
  SELECT coalesce(string_agg(document_id || ':' || block, ',' ORDER BY document_id COLLATE "C", block COLLATE "C"), '')
    FROM collaboration.editing_place
$$;
-- What a place must never change.
CREATE FUNCTION pg_temp.work_rows() RETURNS text LANGUAGE sql AS $$
  SELECT concat_ws('/',
    (SELECT md5(string_agg(r::text, '|' ORDER BY r::text)) FROM evidence.document r),
    (SELECT md5(string_agg(r::text, '|' ORDER BY r::text)) FROM evidence.document_revision r),
    (SELECT md5(string_agg(r::text, '|' ORDER BY r::text)) FROM evidence.segment r),
    (SELECT md5(string_agg(r::text, '|' ORDER BY r::text)) FROM evidence.submission r))
$$;

-- Shape and rights.
SELECT ok(c.relrowsecurity AND c.relforcerowsecurity AND c.relowner = 'ductus_identity'::regrole,
  'the places have forced RLS and belong to the identity role')
  FROM pg_class c WHERE c.oid = 'collaboration.editing_place'::regclass;
SELECT is((SELECT string_agg(format('%s %s %s', policyname, cmd, roles::text), ';')
             FROM pg_policies WHERE schemaname = 'collaboration' AND tablename = 'editing_place'),
  'editing_place_owner ALL {ductus_identity}', 'the one policy is the owner''s');
SELECT is((SELECT string_agg(r.rolname || ' ' || p.priv, ', ' ORDER BY r.rolname, p.priv)
             FROM pg_roles r CROSS JOIN unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE']) AS p (priv)
            WHERE r.rolname LIKE 'ductus\_%' AND r.rolname <> 'ductus_identity' AND NOT r.rolsuper
              AND NOT pg_has_role(r.rolname, 'ductus_identity', 'USAGE')
              AND has_table_privilege(r.rolname, 'collaboration.editing_place', p.priv)),
  NULL, 'no other role touches the table');
SELECT is((SELECT string_agg(p.oid::regprocedure::text || ' ' || r.rolname, '; ' ORDER BY p.proname, r.rolname)
             FROM pg_proc p CROSS JOIN unnest(ARRAY['ductus_app', 'ductus_retention']) AS r (rolname)
            WHERE p.pronamespace = 'collaboration'::regnamespace AND p.proname LIKE '%editing\_place%'
              AND has_function_privilege(r.rolname, p.oid, 'EXECUTE')),
  'collaboration.delete_editing_places(text,uuid) ductus_retention; '
  'collaboration.get_editing_place(text) ductus_app; collaboration.set_editing_place(text,text,integer) ductus_app',
  'the app reads and keeps, only retention deletes a work''s places');
SELECT ok(NOT has_schema_privilege('ductus_identity', 'collaboration', 'CREATE'), 'the migration''s right is taken back');

-- The owner.
CREATE TEMP TABLE before_places AS SELECT pg_temp.work_rows() AS rows;
SELECT is(pg_temp.place('ana'), 'none', 'nothing is kept at first');
SELECT is(pg_temp.keep('ana', 'odlomak-1', 0), 'kept', 'the student keeps a place');
SELECT is(pg_temp.place('ana'), 'odlomak-1+0', 'and reads it back');
SELECT is(pg_temp.keep('ana', repeat('Z', 64), 1000000), 'kept', 'the longest block and the last offset');
SELECT is(pg_temp.place('ana'), repeat('Z', 64) || '+1000000', 'the last write stays');
SELECT is(pg_temp.ask('ana', $$ SELECT (saved_at = statement_timestamp() OR saved_at <= clock_timestamp())::text
                                   FROM collaboration.get_editing_place('doc-a') $$), 'true', 'with the time of the server');
SELECT is((SELECT count(*) FROM collaboration.editing_place), 1::bigint, 'one row for one person and work');
SELECT is(pg_temp.keep('ana', NULL, NULL), 'forgotten', 'she forgets it');
SELECT is(pg_temp.keep('ana', NULL, NULL), 'forgotten', 'twice is the same');
SELECT is(pg_temp.place('ana'), 'none', 'and nothing is left');
SELECT is(pg_temp.keep('ana', b, o), 'ZD422: invalid input', format('refused: %s', what))
FROM (VALUES (NULL, 1, 'no block'), ('a', NULL, 'no offset'), ('', 0, 'an empty block'), (repeat('a', 65), 0, 'a long block'),
             ('a b', 0, 'a space'), (E'a\n', 0, 'a line end'), ('č', 0, 'another letter'), ('a', -1, 'a negative offset'),
             ('a', 1000001, 'an offset past the limit')) AS t (b, o, what);
SELECT is(pg_temp.kept(), '', 'no refusal keeps anything');

-- Everyone else, on a work with a kept place.
SELECT is(pg_temp.keep('ana', 'anin', 7), 'kept', 'fixture: a kept place');
SELECT is(pg_temp.place(a), 'ZD403: forbidden', format('%s does not read it', a))
FROM unnest(ARRAY['vesna', 'dora', 'boris', 'tomo', 'iva']) AS a;
SELECT is(pg_temp.keep(a, b, o), 'ZD403: forbidden', format('%s does not %s it', a, what))
FROM unnest(ARRAY['vesna', 'dora', 'boris', 'tomo', 'iva']) AS a, (VALUES ('tudji', 1, 'change'), (NULL, NULL, 'forget')) AS t (b, o, what);
SELECT is(pg_temp.place('ana', 'unknown'), 'ZD403: forbidden', 'an unknown work has the same answer');
SELECT is(pg_temp.keep('ana', 'a', 1, 'unknown'), 'ZD403: forbidden', 'for the write too');
SELECT is(pg_temp.place('anon'), 'ZD401: not authenticated', 'no session, no reading');
SELECT is(pg_temp.keep('anon', 'a', 1), 'ZD401: not authenticated', 'nor writing');
SELECT is(pg_temp.place('ana'), 'anin+7', 'her place is as it was');
SELECT is(pg_temp.work_rows(), (SELECT rows FROM before_places), 'and the work is unchanged');

-- A team's shared document: each member has an own place. Fixture only: the
-- submission is taken back out (append-only rows, hence the replica role).
SET LOCAL session_replication_role = replica;
DELETE FROM evidence.submission_request_message WHERE request_id IN (SELECT id FROM evidence.submission_request WHERE document_id = 'doc-a');
DELETE FROM evidence.submission WHERE submission_request_id IN (SELECT id FROM evidence.submission_request WHERE document_id = 'doc-a');
DELETE FROM evidence.submission_request WHERE document_id = 'doc-a';
SET LOCAL session_replication_role = origin;
INSERT INTO institution.notice_acknowledgment (assignment_id, version_no, student_id, institution_id)
VALUES (pg_temp.id('z1'), 2, pg_temp.id('dora'), pg_temp.id('fak_a'));
SET LOCAL ROLE ductus_identity;
INSERT INTO institution.assignment_team_setting
  (institution_id, assignment_id, enabled, min_size, max_size, formation, document_mode, set_by)
VALUES (pg_temp.id('fak_a'), pg_temp.id('z1'), true, 2, 3, 'student_choice', 'shared_document', pg_temp.id('vesna'));
RESET ROLE;
SELECT ok(pg_temp.ask('ana', $$ SELECT 1 FROM app.team_action({z1}, 'create', NULL) $$) = '1', 'fixture: Ana creates a team');
SELECT ok(pg_temp.ask('dora', format($$ SELECT 1 FROM app.team_action({z1}, 'join', %L) $$,
  (SELECT team_id FROM institution.work_team_members_now(pg_temp.id('z1')) WHERE student_id = pg_temp.id('ana')))) = '1',
  'fixture: Dora joins it');
SELECT is(pg_temp.ask('ana', $$ SELECT outcome || ' ' || document_id FROM app.open_student_work({z1}, true) $$),
  'opened doc-a', 'fixture: Ana''s work becomes the team''s document');
SELECT is(pg_temp.place('dora'), 'none', 'a member does not read Ana''s place');
SELECT is(pg_temp.keep('dora', 'dorin', 3), 'kept', 'she keeps her own');
SELECT is(pg_temp.place('dora') || ' ' || pg_temp.place('ana'), 'dorin+3 anin+7', 'and each reads only her own');
SELECT is(pg_temp.keep('ana', NULL, NULL), 'forgotten', 'Ana forgets hers');
SELECT is(pg_temp.place('dora'), 'dorin+3', 'and Dora''s stays');
SELECT is(pg_temp.place('boris'), 'ZD403: forbidden', 'a student outside the team reads nothing');
SELECT is(pg_temp.place('vesna'), 'ZD403: forbidden', 'nor does the teacher');
UPDATE institution.course_member SET member_to = now()
 WHERE course_id = pg_temp.id('k1') AND user_id = pg_temp.id('dora') AND member_to IS NULL;
SELECT is(pg_temp.place('dora'), 'ZD403: forbidden', 'leaving the course ends the reading');
SELECT is(pg_temp.keep('dora', 'novi', 1), 'ZD403: forbidden', 'and the writing');

-- The work's deletion takes the places; the sweep waits for the legal holds.
INSERT INTO collaboration.editing_place (institution_id, document_id, owner_id, assignment_id, block, block_offset, saved_at)
VALUES (pg_temp.id('fak_b'), 'doc-a', pg_temp.id('tomo'), pg_temp.id('z3'), 'tomin', 1, now());
SET LOCAL ROLE ductus_retention;
SELECT collaboration.delete_editing_places('doc-a', pg_temp.id('fak_b'));
RESET ROLE;
SELECT is(pg_temp.kept(), 'doc-a:dorin', 'retention deletes the places of that work in that institution only');
INSERT INTO collaboration.editing_place (institution_id, document_id, owner_id, assignment_id, block, block_offset, saved_at)
VALUES (pg_temp.id('fak_a'), 'gone', pg_temp.id('ana'), pg_temp.id('z1'), 'x', 1, now()),
       (pg_temp.id('fak_a'), 'held', pg_temp.id('dora'), pg_temp.id('z1'), 'x', 1, now()),
       (pg_temp.id('fak_a'), 'held-task', pg_temp.id('ana'), pg_temp.id('z2'), 'x', 1, now()),
       (pg_temp.id('fak_a'), 'held-work', pg_temp.id('ana'), pg_temp.id('z1'), 'x', 1, now());
INSERT INTO evidence.legal_hold (institution_id, subject_type, subject_id, case_reference, placed_by)
VALUES (pg_temp.id('fak_a'), 'student', pg_temp.id('dora')::text, 'Predmet 1/2026', pg_temp.id('iva')),
       (pg_temp.id('fak_a'), 'assignment', pg_temp.id('z2')::text, 'Predmet 2/2026', pg_temp.id('iva')),
       (pg_temp.id('fak_a'), 'work', 'held-work', 'Predmet 3/2026', pg_temp.id('iva'));
SELECT is(pg_temp.ask_as('ductus_retention', 'anon', $$ SELECT collaboration.purge_orphan_work_data()::text $$),
  '1', 'the sweep counts only the unheld orphan');
SELECT is(pg_temp.kept(), 'doc-a:dorin,held:x,held-task:x,held-work:x', 'the current and the held places remain');
UPDATE evidence.legal_hold SET released_at = now(), release_request_ref = 'Zahtjev 9/2026', release_reason = 'Predmet zatvoren.'
 WHERE released_at IS NULL;
SELECT is(pg_temp.ask_as('ductus_retention', 'anon', $$ SELECT collaboration.purge_orphan_work_data()::text $$),
  '3', 'after release they go too');
SELECT is(pg_temp.kept(), 'doc-a:dorin', 'only the place in a living work remains');

SELECT * FROM finish();
ROLLBACK;
