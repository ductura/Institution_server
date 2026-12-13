-- SRV-PREDANO-3 (Ductus#2071 c.7667121802): the mentor's reading progress on a work, the
-- chapters the teacher marked as read (20261223450000). The access matrix of the table: only the
-- author reads a row, and only while a teacher of the work; the student of the work, another
-- teacher of the same work, a stranger, an administrator and another institution never do.
-- Nothing here touches the document, its hash chain or the access log, and the rows go with the
-- document. Every person, document and node below is invented; the documents are those of the
-- shared fixture.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
SELECT no_plan();

-- Marko teaches K1 too, so a second teacher of the same work is there to be refused.
INSERT INTO institution.course_member (course_id, institution_id, user_id, role, member_from)
VALUES (pg_temp.id('k1'), pg_temp.id('fak_a'), pg_temp.id('marko'), 'teacher', now() - interval '1 day');

CREATE FUNCTION pg_temp.schema_print(p_schema text) RETURNS text LANGUAGE plpgsql AS $$
DECLARE
  t text;
  part text;
  acc text := '';
BEGIN
  FOR t IN SELECT relname FROM pg_class WHERE relnamespace = p_schema::regnamespace AND relkind IN ('r', 'p') ORDER BY relname LOOP
    EXECUTE format('SELECT string_agg(row_to_json(x)::text, ''|'' ORDER BY row_to_json(x)::text) FROM %I.%I x', p_schema, t) INTO part;
    acc := acc || t || ':' || coalesce(part, '') || ';';
  END LOOP;
  RETURN md5(acc);
END
$$;
CREATE TEMP TABLE print_before AS SELECT pg_temp.schema_print('evidence') AS evidence, pg_temp.schema_print('audit') AS audit;

-- 1. Catalogue: owner, forced RLS, one owner policy, no direct privilege.
SELECT bag_eq(
  $$ SELECT relname::text FROM pg_class WHERE relnamespace = 'collaboration'::regnamespace AND relkind = 'r'
      AND relname = 'teacher_reading_progress'
      AND relowner = 'ductus_identity'::regrole AND relrowsecurity AND relforcerowsecurity $$,
  $$ VALUES ('teacher_reading_progress') $$,
  'the identity role owns the table and RLS is forced on it');
SELECT bag_eq(
  $$ SELECT policyname::text, roles::text, cmd FROM pg_policies
      WHERE schemaname = 'collaboration' AND tablename = 'teacher_reading_progress' $$,
  $$ VALUES ('teacher_reading_progress_owner', '{ductus_identity}', 'ALL') $$,
  'the table has one policy, for its owner alone');
SELECT is_empty(
  $$ SELECT r || ' ' || p FROM unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER']) AS p
      CROSS JOIN unnest(ARRAY['ductus_app', 'ductus_worker', 'ductus_retention', 'ductus_auth', 'ductus_evidence', 'ductus_test_stranger']) AS r
      WHERE has_table_privilege(r, 'collaboration.teacher_reading_progress', p) $$,
  'no runtime role reads or writes the reading progress directly');
SELECT is_empty(
  $$ SELECT p.oid::regprocedure::text FROM pg_proc p
      WHERE p.oid IN ('collaboration.list_reading_progress(text)'::regprocedure,
        'collaboration.save_reading_progress(text,uuid[])'::regprocedure,
        'collaboration.delete_reading_progress(text,uuid)'::regprocedure)
        AND (NOT p.prosecdef OR p.proowner <> 'ductus_identity'::regrole OR NOT 'search_path=""' = ANY (p.proconfig)) $$,
  'the three functions are SECURITY DEFINER functions of the identity role with an empty search_path');
SELECT bag_eq(
  $$ SELECT r || ' ' || f FROM unnest(ARRAY['ductus_app', 'ductus_worker', 'ductus_retention', 'ductus_auth', 'ductus_evidence', 'ductus_test_stranger']) AS r
      CROSS JOIN unnest(ARRAY['collaboration.list_reading_progress(text)',
        'collaboration.save_reading_progress(text,uuid[])',
        'collaboration.delete_reading_progress(text,uuid)']) AS f
      WHERE has_function_privilege(r, f, 'EXECUTE') $$,
  $$ VALUES ('ductus_app collaboration.list_reading_progress(text)'),
            ('ductus_app collaboration.save_reading_progress(text,uuid[])'),
            ('ductus_retention collaboration.delete_reading_progress(text,uuid)') $$,
  'the web role reads and saves, the retention role alone deletes a document''s reading progress');
SELECT ok(NOT has_schema_privilege('ductus_identity', 'collaboration', 'CREATE'),
  'after the migration the identity role keeps no CREATE on the schema');
SELECT is(pg_get_function_arguments('collaboration.save_reading_progress(text,uuid[])'::regprocedure),
  'p_document_id text, p_node_ids uuid[]',
  'a save takes no author, owner, institution or time: they come from the session and the document');
SELECT is(pg_get_function_result('collaboration.list_reading_progress(text)'::regprocedure),
  'TABLE(node_id uuid, read_at timestamp with time zone)',
  'the listing names no person, no text and no measure: only the caller''s own chapters');

-- 2. Reading: nothing at first.
SELECT is(pg_temp.ask('vesna', $$ SELECT count(*) FROM collaboration.list_reading_progress('doc-a') $$),
  '0', 'the teacher of K1 reads no chapter of Ana''s work at first');

-- 3. Saving: the teacher of the work alone.
SELECT is(pg_temp.ask('vesna', $$ SELECT string_agg(node_id::text, ',' ORDER BY node_id) FROM collaboration.save_reading_progress('doc-a',
    ARRAY['11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222']::uuid[]) $$),
  '11111111-1111-4111-8111-111111111111,22222222-2222-4222-8222-222222222222', 'Vesna marks two chapters as read');
SELECT is(pg_temp.ask('marko', $$ SELECT count(*) FROM collaboration.save_reading_progress('doc-a',
    ARRAY['33333333-3333-4333-8333-333333333333']::uuid[]) $$),
  '1', 'a second teacher of the same work marks her own');
SELECT is(pg_temp.ask('petra', $$ SELECT count(*) FROM collaboration.save_reading_progress('doc-b',
    ARRAY['44444444-4444-4444-8444-444444444444']::uuid[]) $$),
  '1', 'the teacher of K3 marks one on Tomo''s document');
SELECT is(pg_temp.ask(a.name, $$ SELECT count(*) FROM collaboration.save_reading_progress('doc-a',
    ARRAY['55555555-5555-4555-8555-555555555555']::uuid[]) $$), 'ZD403: forbidden',
  a.name || ' cannot mark a chapter on Ana''s document')
FROM (VALUES ('ana'), ('dora'), ('iva'), ('boris'), ('nina'), ('petra'), ('tomo'), ('lea')) AS a (name);
SELECT is(pg_temp.ask('vesna', $$ SELECT count(*) FROM collaboration.save_reading_progress('doc-nema', ARRAY[]::uuid[]) $$), 'ZD403: forbidden',
  'a missing document reads as a forbidden one');
SELECT matches(pg_temp.ask(t.name, $$ SELECT count(*) FROM collaboration.save_reading_progress('doc-a', ARRAY[]::uuid[]) $$), '^ZD401',
  'a save with session ' || t.name || ' is not signed in')
FROM (VALUES ('anon'), ('expired'), ('closed'), ('unknown')) AS t (name);
SELECT is(pg_temp.ask('vesna', format($$ SELECT count(*) FROM collaboration.save_reading_progress('doc-a', %s) $$, c.arr)),
  'ZD422: invalid input', 'a save with ' || c.why || ' is refused')
FROM (VALUES ('NULL::uuid[]', 'no list'),
             ('ARRAY[NULL]::uuid[]', 'a null chapter'),
             ($a$ARRAY['11111111-1111-4111-8111-111111111111', '11111111-1111-4111-8111-111111111111']::uuid[]$a$, 'a repeated chapter'),
             ($a$ARRAY[ARRAY['11111111-1111-4111-8111-111111111111'], ARRAY['22222222-2222-4222-8222-222222222222']]::uuid[]$a$, 'a two-dimensional list'),
             ('(SELECT array_agg(gen_random_uuid()) FROM generate_series(1, 501))', '501 chapters')) AS c (arr, why);
SELECT is(pg_temp.ask('vesna', $$ SELECT count(*) FROM collaboration.list_reading_progress('doc-a') $$), '2',
  'a refused save changes nothing');
SELECT is(pg_temp.ask('marko', $$ SELECT count(*) FROM collaboration.save_reading_progress('doc-a',
    (SELECT array_agg(gen_random_uuid()) FROM generate_series(1, 500))) $$), '500',
  '500 chapters, the most, are kept whole');
SELECT is(pg_temp.ask('marko', $$ SELECT count(*) FROM collaboration.save_reading_progress('doc-a',
    ARRAY['33333333-3333-4333-8333-333333333333']::uuid[]) $$), '1',
  'and a smaller list replaces them');

-- The row: scope from the document, author from the session.
SELECT row_eq(
  $$ SELECT institution_id, document_id, assignment_id, owner_id, author_id
      FROM collaboration.teacher_reading_progress
      WHERE author_id = pg_temp.id('vesna') AND node_id = '11111111-1111-4111-8111-111111111111' $$,
  ROW(pg_temp.id('fak_a'), 'doc-a'::text, pg_temp.id('z1'), pg_temp.id('ana'), pg_temp.id('vesna')),
  'the row takes its scope from the document and its author from the session');

-- 4. Reading back: the author alone, while a teacher of the work.
SELECT is(pg_temp.ask('vesna', $$ SELECT string_agg(node_id::text, ',' ORDER BY node_id) FROM collaboration.list_reading_progress('doc-a') $$),
  '11111111-1111-4111-8111-111111111111,22222222-2222-4222-8222-222222222222',
  'Vesna reads her two chapters and not Marko''s');
SELECT is(pg_temp.ask('marko', $$ SELECT string_agg(node_id::text, ',') FROM collaboration.list_reading_progress('doc-a') $$),
  '33333333-3333-4333-8333-333333333333', 'Marko reads his own');
SELECT is(pg_temp.ask(a.name, $$ SELECT count(*) FROM collaboration.list_reading_progress('doc-a') $$), 'ZD403: forbidden',
  a.name || ' reads no reading progress on Ana''s document')
FROM (VALUES ('ana'), ('dora'), ('iva'), ('boris'), ('nina'), ('petra'), ('tomo'), ('lea')) AS a (name);
SELECT matches(pg_temp.ask('anon', $$ SELECT count(*) FROM collaboration.list_reading_progress('doc-a') $$), '^ZD401',
  'reading the progress needs a session');
SELECT is(pg_temp.ask('tomo', $$ SELECT count(*) FROM collaboration.list_reading_progress('doc-b') $$), 'ZD403: forbidden',
  'the student of a work never reads the reading progress on it');

-- 5. Replacing: a chapter that stays keeps its read_at, one left out is unmarked, empty clears.
UPDATE collaboration.teacher_reading_progress SET read_at = '2026-12-01T08:00:00Z'
 WHERE author_id = pg_temp.id('vesna') AND node_id = '11111111-1111-4111-8111-111111111111';
SELECT is(pg_temp.ask('vesna', $$ SELECT string_agg(node_id::text || '@' || (read_at = '2026-12-01T08:00:00Z')::text, ',' ORDER BY read_at, node_id)
    FROM collaboration.save_reading_progress('doc-a',
      ARRAY['11111111-1111-4111-8111-111111111111', '66666666-6666-4666-8666-666666666666']::uuid[]) $$),
  '11111111-1111-4111-8111-111111111111@true,66666666-6666-4666-8666-666666666666@false',
  'the kept chapter keeps its time and comes first, the left-out one is gone, the new one is read now');
SELECT is(pg_temp.ask('vesna', $$ SELECT count(*) FROM collaboration.save_reading_progress('doc-a', ARRAY[]::uuid[]) $$), '0',
  'an empty list clears them');
SELECT is((SELECT count(*) FROM collaboration.teacher_reading_progress WHERE author_id = pg_temp.id('vesna')), 0::bigint,
  'and removes the rows');
SELECT is((SELECT count(*) FROM collaboration.teacher_reading_progress WHERE author_id = pg_temp.id('marko')), 1::bigint,
  'clearing Vesna''s leaves Marko''s alone');
SELECT is(pg_temp.ask('vesna', $$ SELECT count(*) FROM collaboration.save_reading_progress('doc-a',
    ARRAY['11111111-1111-4111-8111-111111111111']::uuid[]) $$), '1', 'Vesna marks one again');

-- 5b. A save holds a transaction lock per institution, work and author, so two concurrent saves
-- of one teacher replace one after another instead of keeping the union of both sets.
SELECT is(
  (SELECT count(*) FROM pg_locks WHERE locktype = 'advisory' AND pid = pg_backend_pid()
      AND objid = (pg_catalog.hashtextextended('collaboration.save_reading_progress:' || pg_temp.id('fak_a') || ':'
        || pg_temp.id('vesna') || ':doc-a', 0) & 4294967295)::oid),
  1::bigint, 'the save holds the lock of its teacher and work until the transaction ends');

-- 6. Nothing written in the evidence schema or the access log (D-266, PRODUCT §5 rule 17).
SELECT is(pg_temp.schema_print('evidence'), (SELECT evidence FROM print_before),
  'no reading progress wrote anything in the evidence schema: the hash chain of the work is untouched');
SELECT is(pg_temp.schema_print('audit'), (SELECT audit FROM print_before),
  'reading and saving the progress leaves no row in the access log');

-- 7. A teacher who leaves the course loses it at once; it stays for retention.
UPDATE institution.course_member SET member_to = now()
 WHERE course_id = pg_temp.id('k1') AND user_id = pg_temp.id('vesna') AND member_to IS NULL;
SELECT is(pg_temp.ask('vesna', $$ SELECT count(*) FROM collaboration.list_reading_progress('doc-a') $$), 'ZD403: forbidden',
  'Vesna, no longer a teacher of K1, reads none of her chapters');
SELECT is(pg_temp.ask('vesna', $$ SELECT count(*) FROM collaboration.save_reading_progress('doc-a', ARRAY[]::uuid[]) $$), 'ZD403: forbidden',
  'nor changes them');
SELECT is((SELECT count(*) FROM collaboration.teacher_reading_progress WHERE author_id = pg_temp.id('vesna')), 1::bigint,
  'her chapter is still stored, for the retention rule');

-- 8. The reading progress goes with the document, only through the retention role.
SELECT matches(pg_temp.ask('marko', $$ SELECT collaboration.delete_reading_progress('doc-a', {fak_a}) $$), '^42501',
  'the web role cannot call the retention delete');
SET LOCAL ROLE ductus_retention;
SELECT collaboration.delete_reading_progress('doc-b', pg_temp.id('fak_b'));
SELECT collaboration.delete_reading_progress('doc-a', pg_temp.id('fak_b'));
SELECT collaboration.delete_reading_progress('doc-nema', pg_temp.id('fak_a'));
RESET ROLE;
SELECT is((SELECT count(*) FROM collaboration.teacher_reading_progress WHERE document_id = 'doc-b'), 0::bigint,
  'after the retention delete no chapter of the document is left');
SELECT is((SELECT count(*) FROM collaboration.teacher_reading_progress WHERE document_id = 'doc-a'), 2::bigint,
  'a delete with another institution leaves the other document''s chapters alone');

-- 9. The shared sweep counts and removes the reading progress of a work that is gone.
INSERT INTO collaboration.teacher_reading_progress (institution_id, document_id, assignment_id, owner_id, author_id, node_id)
VALUES (pg_temp.id('fak_a'), 'doc-otisao', pg_temp.id('z1'), pg_temp.id('ana'), pg_temp.id('marko'),
        '77777777-7777-4777-8777-777777777777');
SELECT is(collaboration.purge_orphan_work_data(), 1::bigint, 'the sweep counts the one chapter of a work that is gone');
SELECT is((SELECT count(*) FROM collaboration.teacher_reading_progress WHERE document_id = 'doc-otisao'), 0::bigint,
  'and removes it');
SELECT is((SELECT count(*) FROM collaboration.teacher_reading_progress WHERE document_id = 'doc-a'), 2::bigint,
  'the reading progress of a work that is there stays');

SELECT * FROM finish();
ROLLBACK;
