-- SRV-PREDANO-1 (Ductus#2071, LAB-EDITOR c.7667121802): the mentor's private
-- notes beside a paragraph of a submitted work (20261223430000). The access
-- matrix of the table: only the author reads a note, and only while a teacher
-- of the work; the student of the work, another teacher of the same work, a
-- stranger, an administrator and another institution never do. Nothing here
-- touches the document, its hash chain or the access log, and the notes go
-- with the document. Every person, document, paragraph and text below is
-- invented; the documents are those of the shared fixture.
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
      AND relname = 'teacher_private_note'
      AND relowner = 'ductus_identity'::regrole AND relrowsecurity AND relforcerowsecurity $$,
  $$ VALUES ('teacher_private_note') $$,
  'the identity role owns the table and RLS is forced on it');
SELECT bag_eq(
  $$ SELECT policyname::text, roles::text, cmd FROM pg_policies
      WHERE schemaname = 'collaboration' AND tablename = 'teacher_private_note' $$,
  $$ VALUES ('teacher_private_note_owner', '{ductus_identity}', 'ALL') $$,
  'the table has one policy, for its owner alone');
SELECT is_empty(
  $$ SELECT r || ' ' || p FROM unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER']) AS p
      CROSS JOIN unnest(ARRAY['ductus_app', 'ductus_worker', 'ductus_retention', 'ductus_auth', 'ductus_evidence', 'ductus_test_stranger']) AS r
      WHERE has_table_privilege(r, 'collaboration.teacher_private_note', p) $$,
  'no runtime role reads or writes a note directly');
SELECT is_empty(
  $$ SELECT p.oid::regprocedure::text FROM pg_proc p
      WHERE p.oid IN ('collaboration.list_private_notes(text)'::regprocedure,
        'collaboration.save_private_note(text,uuid,text)'::regprocedure,
        'collaboration.delete_private_notes(text,uuid)'::regprocedure)
        AND (NOT p.prosecdef OR p.proowner <> 'ductus_identity'::regrole OR NOT 'search_path=""' = ANY (p.proconfig)) $$,
  'the three functions are SECURITY DEFINER functions of the identity role with an empty search_path');
SELECT bag_eq(
  $$ SELECT r || ' ' || f FROM unnest(ARRAY['ductus_app', 'ductus_worker', 'ductus_retention', 'ductus_auth', 'ductus_evidence', 'ductus_test_stranger']) AS r
      CROSS JOIN unnest(ARRAY['collaboration.list_private_notes(text)',
        'collaboration.save_private_note(text,uuid,text)',
        'collaboration.delete_private_notes(text,uuid)']) AS f
      WHERE has_function_privilege(r, f, 'EXECUTE') $$,
  $$ VALUES ('ductus_app collaboration.list_private_notes(text)'),
            ('ductus_app collaboration.save_private_note(text,uuid,text)'),
            ('ductus_retention collaboration.delete_private_notes(text,uuid)') $$,
  'the web role reads and saves, the retention role alone deletes a document''s notes');
SELECT ok(NOT has_schema_privilege('ductus_identity', 'collaboration', 'CREATE'),
  'after the migration the identity role keeps no CREATE on the schema');
SELECT is(pg_get_function_arguments('collaboration.save_private_note(text,uuid,text)'::regprocedure),
  'p_document_id text, p_paragraph_id uuid, p_body text',
  'a save takes no author, owner, institution or time: they come from the session and the document');
SELECT is(pg_get_function_result('collaboration.list_private_notes(text)'::regprocedure),
  'TABLE(paragraph_id uuid, body text, updated_at timestamp with time zone)',
  'the listing names no person and no measure: only the caller''s own notes');
SELECT is(pg_get_function_result('collaboration.save_private_note(text,uuid,text)'::regprocedure),
  'TABLE(paragraph_id uuid, body text, updated_at timestamp with time zone)',
  'a save answers the saved note and nothing else');

-- 2. Reading: none at first.
SELECT is(pg_temp.ask('vesna', $$ SELECT count(*) FROM collaboration.list_private_notes('doc-a') $$),
  '0', 'the teacher of K1 has no note on Ana''s work at first');

-- 3. Saving: the teacher of the work alone.
SELECT is(pg_temp.ask('vesna', $$ SELECT paragraph_id || ':' || body || ':' || (updated_at IS NOT NULL)
    FROM collaboration.save_private_note('doc-a', '6f1c2a10-0000-4000-8000-000000000001', 'Pitati za izvor ovog odlomka.') $$),
  '6f1c2a10-0000-4000-8000-000000000001:Pitati za izvor ovog odlomka.:true', 'Vesna saves a note beside a paragraph');
SELECT is(pg_temp.ask('vesna', $$ SELECT paragraph_id FROM collaboration.save_private_note('doc-a', '6F1C2A10-0000-4000-8000-000000000002', 'Druga bilješka.') $$),
  '6f1c2a10-0000-4000-8000-000000000002', 'a paragraph id in capitals is the same id, answered in lower case');
SELECT is(pg_temp.ask('marko', $$ SELECT body FROM collaboration.save_private_note('doc-a', '6f1c2a10-0000-4000-8000-000000000001', 'Markova bilješka.') $$),
  'Markova bilješka.', 'a second teacher of the same work saves her own note on the same paragraph');
SELECT is(pg_temp.ask('petra', $$ SELECT body FROM collaboration.save_private_note('doc-b', '6f1c2a10-0000-4000-8000-000000000003', 'Bilješka K3.') $$),
  'Bilješka K3.', 'the teacher of K3 saves one on Tomo''s document');
SELECT is(pg_temp.ask(a.name, $$ SELECT body FROM collaboration.save_private_note('doc-a', '6f1c2a10-0000-4000-8000-000000000001', 'Tuđa bilješka.') $$),
  'ZD403: forbidden', a.name || ' cannot save a note on Ana''s document')
FROM (VALUES ('ana'), ('dora'), ('iva'), ('boris'), ('nina'), ('petra'), ('tomo'), ('lea')) AS a (name);
SELECT is(pg_temp.ask('vesna', $$ SELECT body FROM collaboration.save_private_note('doc-nema', '6f1c2a10-0000-4000-8000-000000000001', 'Nema rada.') $$),
  'ZD403: forbidden', 'a missing document reads as a forbidden one');
SELECT is(pg_temp.ask('vesna', $$ SELECT body FROM collaboration.save_private_note('doc-nema', '00000000-0000-0000-0000-000000000000', NULL) $$),
  'ZD403: forbidden', 'the relation is decided before the input: a missing document with bad input is still forbidden');
SELECT matches(pg_temp.ask(t.name, $$ SELECT body FROM collaboration.save_private_note('doc-a', '6f1c2a10-0000-4000-8000-000000000001', 'Bez sesije.') $$),
  '^ZD401', 'a save with session ' || t.name || ' is not signed in')
FROM (VALUES ('anon'), ('expired'), ('closed'), ('unknown')) AS t (name);
SELECT is(pg_temp.ask('vesna', format($$ SELECT body FROM collaboration.save_private_note('doc-a', %L::uuid, %L) $$, c.p, c.n)),
  'ZD422: invalid input', 'a save with ' || c.why || ' is refused')
FROM (VALUES ('00000000-0000-0000-0000-000000000000', 'Tekst.', 'the nil id, not a node id'),
             ('6f1c2a10-0000-9000-8000-000000000001', 'Tekst.', 'a uuid of version 9'),
             ('6f1c2a10-0000-4000-c000-000000000001', 'Tekst.', 'a uuid of another variant'),
             ('6f1c2a10-0000-4000-8000-000000000001', '', 'an empty text'),
             ('6f1c2a10-0000-4000-8000-000000000001', '   ', 'a blank text'),
             ('6f1c2a10-0000-4000-8000-000000000001', repeat('a', 2001), 'a text over 2000 characters'),
             ('6f1c2a10-0000-4000-8000-000000000001', E'a‮b', 'a text with a bidirectional override'),
             ('6f1c2a10-0000-4000-8000-000000000001', E'a\u0007b', 'a text with a control character'),
             ('6f1c2a10-0000-4000-8000-000000000001', E'é', 'a text that is not NFC')) AS c (p, n, why);
SELECT is(pg_temp.ask('vesna', $$ SELECT body FROM collaboration.save_private_note('doc-a', NULL, 'Tekst.') $$),
  'ZD422: invalid input', 'a save without a paragraph is refused');
SELECT is(pg_temp.ask('vesna', $$ SELECT length(body) FROM collaboration.save_private_note('doc-a', '6f1c2a10-0000-4000-8000-000000000004', repeat('b', 2000)) $$),
  '2000', 'a text of exactly 2000 characters is saved');
SELECT is(pg_temp.ask('vesna', $$ SELECT coalesce(body, '-') FROM collaboration.save_private_note('doc-a', '6f1c2a10-0000-4000-8000-000000000004', NULL) $$),
  '-', 'and cleared again');

-- The row: scope from the document, author from the session.
SELECT row_eq(
  $$ SELECT institution_id, document_id, assignment_id, owner_id, author_id, body
      FROM collaboration.teacher_private_note
     WHERE author_id = pg_temp.id('vesna') AND paragraph_id = '6f1c2a10-0000-4000-8000-000000000001' $$,
  ROW(pg_temp.id('fak_a'), 'doc-a'::text, pg_temp.id('z1'), pg_temp.id('ana'), pg_temp.id('vesna'), 'Pitati za izvor ovog odlomka.'::text),
  'the row takes its scope from the document and its author from the session');

-- 4. Reading back: the author alone, while a teacher of the work.
SELECT is(pg_temp.ask('vesna', $$ SELECT string_agg(paragraph_id || '=' || body, ' ' ORDER BY paragraph_id) FROM collaboration.list_private_notes('doc-a') $$),
  '6f1c2a10-0000-4000-8000-000000000001=Pitati za izvor ovog odlomka. 6f1c2a10-0000-4000-8000-000000000002=Druga bilješka.',
  'Vesna reads her two notes and not Marko''s');
SELECT is(pg_temp.ask('marko', $$ SELECT string_agg(body, ' ') FROM collaboration.list_private_notes('doc-a') $$),
  'Markova bilješka.', 'Marko reads only his own note on the same paragraph');
SELECT is(pg_temp.ask(a.name, $$ SELECT count(*) FROM collaboration.list_private_notes('doc-a') $$), 'ZD403: forbidden',
  a.name || ' reads no note on Ana''s document')
FROM (VALUES ('ana'), ('dora'), ('iva'), ('boris'), ('nina'), ('petra'), ('tomo'), ('lea')) AS a (name);
SELECT is(pg_temp.ask('vesna', $$ SELECT count(*) FROM collaboration.list_private_notes('doc-nema') $$), 'ZD403: forbidden',
  'a missing document reads as a forbidden one');
SELECT matches(pg_temp.ask('anon', $$ SELECT count(*) FROM collaboration.list_private_notes('doc-a') $$), '^ZD401',
  'reading notes needs a session');
SELECT is(pg_temp.ask('tomo', $$ SELECT count(*) FROM collaboration.list_private_notes('doc-b') $$), 'ZD403: forbidden',
  'the student of a work never reads the notes on it');
SELECT is(pg_temp.ask('petra', $$ SELECT count(*) FROM collaboration.list_private_notes('doc-b') $$), '1',
  'the teacher of K3 reads her one note on Tomo''s document');

-- 5. Replacing and clearing: a save replaces the text, a null removes the row.
SELECT is(pg_temp.ask('vesna', $$ SELECT body FROM collaboration.save_private_note('doc-a', '6f1c2a10-0000-4000-8000-000000000001', 'Izvor je pronađen.') $$),
  'Izvor je pronađen.', 'a save replaces the text of the paragraph''s note');
SELECT is((SELECT count(*) FROM collaboration.teacher_private_note
            WHERE author_id = pg_temp.id('vesna') AND paragraph_id = '6f1c2a10-0000-4000-8000-000000000001'), 1::bigint,
  'one row per author and paragraph stays');
SELECT is(pg_temp.ask('vesna', $$ SELECT paragraph_id || ':' || coalesce(body, '-') || ':' || coalesce(updated_at::text, '-')
    FROM collaboration.save_private_note('doc-a', '6f1c2a10-0000-4000-8000-000000000001', NULL) $$),
  '6f1c2a10-0000-4000-8000-000000000001:-:-', 'a null text answers the paragraph with no text and no time');
SELECT is((SELECT count(*) FROM collaboration.teacher_private_note
            WHERE author_id = pg_temp.id('vesna') AND paragraph_id = '6f1c2a10-0000-4000-8000-000000000001'), 0::bigint,
  'and removes the row');
SELECT is(pg_temp.ask('vesna', $$ SELECT coalesce(body, '-') FROM collaboration.save_private_note('doc-a', '6f1c2a10-0000-4000-8000-000000000001', NULL) $$),
  '-', 'clearing a note that is not there is no error');
SELECT is((SELECT count(*) FROM collaboration.teacher_private_note WHERE author_id = pg_temp.id('marko')), 1::bigint,
  'clearing Vesna''s note leaves Marko''s alone');

-- 6. At most 500 paragraphs of one author on one work; a note already there may still change.
INSERT INTO collaboration.teacher_private_note (institution_id, document_id, assignment_id, owner_id, author_id, paragraph_id, body)
SELECT pg_temp.id('fak_a'), 'doc-a', pg_temp.id('z1'), pg_temp.id('ana'), pg_temp.id('vesna'),
       ('7a000000-0000-4000-8000-' || lpad(to_hex(i), 12, '0'))::uuid, 'Bilješka ' || i
  FROM generate_series(1, 498) AS i;
SELECT is(pg_temp.ask('vesna', $$ SELECT body FROM collaboration.save_private_note('doc-a', '7b000000-0000-4000-8000-000000000500', 'Petstota.') $$),
  'Petstota.', 'the 500th paragraph is saved');
SELECT is(pg_temp.ask('vesna', $$ SELECT body FROM collaboration.save_private_note('doc-a', '7b000000-0000-4000-8000-000000000501', 'Previše.') $$),
  'ZD422: invalid input', 'a 501st paragraph is refused');
SELECT is(pg_temp.ask('vesna', $$ SELECT body FROM collaboration.save_private_note('doc-a', '7b000000-0000-4000-8000-000000000500', 'Promijenjena.') $$),
  'Promijenjena.', 'at the bound, a note already there still changes');
SELECT is(pg_temp.ask('marko', $$ SELECT body FROM collaboration.save_private_note('doc-a', '7b000000-0000-4000-8000-000000000501', 'Markova druga.') $$),
  'Markova druga.', 'the bound is per author: Marko still saves');
SELECT is(pg_temp.ask('vesna', $$ SELECT count(*) FROM collaboration.list_private_notes('doc-a') $$), '500',
  'Vesna reads all of her 500 notes');
DELETE FROM collaboration.teacher_private_note WHERE paragraph_id::text LIKE '7a000000-%' OR paragraph_id::text LIKE '7b000000-%';

-- 7. Nothing written in the evidence schema or the access log (D-266, PRODUCT §5 rule 17).
SELECT is(pg_temp.schema_print('evidence'), (SELECT evidence FROM print_before),
  'no note wrote anything in the evidence schema: the hash chain of the work is untouched');
SELECT is(pg_temp.schema_print('audit'), (SELECT audit FROM print_before),
  'reading and saving notes leaves no row in the access log');

-- 8. A teacher who leaves the course loses the notes at once; they stay for retention.
UPDATE institution.course_member SET member_to = now()
 WHERE course_id = pg_temp.id('k1') AND user_id = pg_temp.id('vesna') AND member_to IS NULL;
SELECT is(pg_temp.ask('vesna', $$ SELECT count(*) FROM collaboration.list_private_notes('doc-a') $$), 'ZD403: forbidden',
  'Vesna, no longer a teacher of K1, reads none of her notes');
SELECT is(pg_temp.ask('vesna', $$ SELECT body FROM collaboration.save_private_note('doc-a', '6f1c2a10-0000-4000-8000-000000000005', 'Kasno.') $$),
  'ZD403: forbidden', 'nor saves one');
SELECT is((SELECT count(*) FROM collaboration.teacher_private_note WHERE author_id = pg_temp.id('vesna')), 1::bigint,
  'her note is still stored, for the retention rule');

-- 9. The notes go with the document, only through the retention role.
SELECT matches(pg_temp.ask('marko', $$ SELECT collaboration.delete_private_notes('doc-a', {fak_a}) $$), '^42501',
  'the web role cannot call the retention delete');
SET LOCAL ROLE ductus_retention;
SELECT collaboration.delete_private_notes('doc-b', pg_temp.id('fak_b'));
SELECT collaboration.delete_private_notes('doc-a', pg_temp.id('fak_b'));
SELECT collaboration.delete_private_notes('doc-nema', pg_temp.id('fak_a'));
RESET ROLE;
SELECT is((SELECT count(*) FROM collaboration.teacher_private_note WHERE document_id = 'doc-b'), 0::bigint,
  'after the retention delete no note of the document is left');
SELECT is((SELECT count(*) FROM collaboration.teacher_private_note WHERE document_id = 'doc-a'), 2::bigint,
  'a delete with another institution leaves the other document''s notes alone');

-- 10. The orphan sweep removes the notes of a work that is gone and leaves those of an existing work.
INSERT INTO collaboration.teacher_private_note (institution_id, document_id, assignment_id, owner_id, author_id, paragraph_id, body)
VALUES (pg_temp.id('fak_a'), 'doc-private-gone', pg_temp.id('z1'), pg_temp.id('ana'), pg_temp.id('vesna'),
        '6f1c2a10-0000-4000-8000-000000000356', 'Izmišljena bilješka rada kojeg više nema.'),
       (pg_temp.id('fak_a'), 'doc-private-gone', pg_temp.id('z1'), pg_temp.id('ana'), pg_temp.id('marko'),
        '6f1c2a10-0000-4000-8000-000000000356', 'Druga izmišljena bilješka.');
SELECT is(pg_temp.ask_as('ductus_retention', 'anon', $$ SELECT collaboration.purge_orphan_work_data()::text $$),
  '2', 'the sweep counts and removes the two notes of the work that is gone');
SELECT is((SELECT count(*) FROM collaboration.teacher_private_note WHERE document_id = 'doc-private-gone'), 0::bigint,
  'no note of the gone work is left');
SELECT is((SELECT count(*) FROM collaboration.teacher_private_note WHERE document_id = 'doc-a'), 2::bigint,
  'the notes of an existing work stay');

SELECT * FROM finish();
ROLLBACK;
