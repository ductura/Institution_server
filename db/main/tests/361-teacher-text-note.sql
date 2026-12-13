-- SRV-PREDANO-5 (Ductus#2071, LAB-EDITOR c.7667436658): notes beside a passage
-- of the text of a submitted work, per work and revision (20261223590000). The
-- access matrix of the table: only the author reads and changes a note, and
-- only while a teacher of the work; the student of the work reads only the
-- confirmed notes of a feedback kind, never a personal note or a draft;
-- another teacher of the same work, a stranger, an administrator and another
-- institution never read one. A change carries the rev last read (ZD409).
-- Nothing here touches the document, its hash chain or the access log, and the
-- notes go with the document. Every person, document, paragraph and text below
-- is invented; the documents are those of the shared fixture.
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

-- An invented anchor on one paragraph: the quote is the characters 0..5.
CREATE FUNCTION pg_temp.anchor(p_node text DEFAULT '6f1c2a10-0000-4000-8000-000000000001') RETURNS text
LANGUAGE sql AS $$
  SELECT format('{"nodeId":"%s","quote":"Izvor","prefix":"","suffix":" je","startHint":0,"endHint":5}', p_node)
$$;
-- The id of the newest note of an author, for the calls that name one.
CREATE FUNCTION pg_temp.last_note(p_author text) RETURNS uuid
LANGUAGE sql AS $$
  SELECT id FROM collaboration.teacher_text_note WHERE author_id = pg_temp.id(p_author)
   ORDER BY created_at DESC, id DESC LIMIT 1
$$;

-- 1. Catalogue: owner, forced RLS, one owner policy, no direct privilege.
SELECT bag_eq(
  $$ SELECT relname::text FROM pg_class WHERE relnamespace = 'collaboration'::regnamespace AND relkind = 'r'
      AND relname = 'teacher_text_note'
      AND relowner = 'ductus_identity'::regrole AND relrowsecurity AND relforcerowsecurity $$,
  $$ VALUES ('teacher_text_note') $$,
  'the identity role owns the table and RLS is forced on it');
SELECT bag_eq(
  $$ SELECT policyname::text, roles::text, cmd FROM pg_policies
      WHERE schemaname = 'collaboration' AND tablename = 'teacher_text_note' $$,
  $$ VALUES ('teacher_text_note_owner', '{ductus_identity}', 'ALL') $$,
  'the table has one policy, for its owner alone');
SELECT is_empty(
  $$ SELECT r || ' ' || p FROM unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER']) AS p
      CROSS JOIN unnest(ARRAY['ductus_app', 'ductus_worker', 'ductus_retention', 'ductus_auth', 'ductus_evidence', 'ductus_test_stranger']) AS r
      WHERE has_table_privilege(r, 'collaboration.teacher_text_note', p) $$,
  'no runtime role reads or writes a note directly');
SELECT is_empty(
  $$ SELECT p.oid::regprocedure::text FROM pg_proc p
      WHERE p.oid IN ('collaboration.list_text_notes(text,bigint)'::regprocedure,
        'collaboration.create_text_note(text,bigint,text,text,jsonb,text)'::regprocedure,
        'collaboration.update_text_note(text,uuid,integer,text,text,text)'::regprocedure,
        'collaboration.delete_text_note(text,uuid)'::regprocedure,
        'collaboration.list_student_text_notes(text,bigint)'::regprocedure,
        'collaboration.delete_text_notes(text,uuid)'::regprocedure)
        AND (NOT p.prosecdef OR p.proowner <> 'ductus_identity'::regrole OR NOT 'search_path=""' = ANY (p.proconfig)) $$,
  'the six functions are SECURITY DEFINER functions of the identity role with an empty search_path');
SELECT bag_eq(
  $$ SELECT r || ' ' || f FROM unnest(ARRAY['ductus_app', 'ductus_worker', 'ductus_retention', 'ductus_auth', 'ductus_evidence', 'ductus_test_stranger']) AS r
      CROSS JOIN unnest(ARRAY['collaboration.list_text_notes(text,bigint)',
        'collaboration.create_text_note(text,bigint,text,text,jsonb,text)',
        'collaboration.update_text_note(text,uuid,integer,text,text,text)',
        'collaboration.delete_text_note(text,uuid)',
        'collaboration.list_student_text_notes(text,bigint)',
        'collaboration.delete_text_notes(text,uuid)']) AS f
      WHERE has_function_privilege(r, f, 'EXECUTE') $$,
  $$ VALUES ('ductus_app collaboration.list_text_notes(text,bigint)'),
            ('ductus_app collaboration.create_text_note(text,bigint,text,text,jsonb,text)'),
            ('ductus_app collaboration.update_text_note(text,uuid,integer,text,text,text)'),
            ('ductus_app collaboration.delete_text_note(text,uuid)'),
            ('ductus_app collaboration.list_student_text_notes(text,bigint)'),
            ('ductus_retention collaboration.delete_text_notes(text,uuid)') $$,
  'the web role reads and writes, the retention role alone deletes a document''s notes');
SELECT ok(NOT has_schema_privilege('ductus_identity', 'collaboration', 'CREATE'),
  'after the migration the identity role keeps no CREATE on the schema');
SELECT is(pg_get_function_arguments('collaboration.create_text_note(text,bigint,text,text,jsonb,text)'::regprocedure),
  'p_document_id text, p_revision bigint, p_kind text, p_state text, p_anchor jsonb, p_body text',
  'a new note takes no author, owner, institution or time: they come from the session and the document');
SELECT is(pg_get_function_result('collaboration.list_student_text_notes(text,bigint)'::regprocedure),
  'TABLE(id uuid, kind text, anchor jsonb, body text, updated_at timestamp with time zone)',
  'the student''s read names no author and no state');

-- 2. Reading: none at first.
SELECT is(pg_temp.ask('vesna', $$ SELECT count(*) FROM collaboration.list_text_notes('doc-a', 1) $$),
  '0', 'the teacher of K1 has no note on Ana''s work at first');
SELECT is(pg_temp.ask('ana', $$ SELECT count(*) FROM collaboration.list_student_text_notes('doc-a', 1) $$),
  '0', 'nor does Ana read one');

-- 3. Writing: the teacher of the work alone.
SELECT is(pg_temp.ask('vesna', format($$ SELECT kind || ':' || state || ':' || body || ':' || rev || ':' || revision
    FROM collaboration.create_text_note('doc-a', 1, 'personal', 'draft', %L, 'Provjeriti izvor.') $$, pg_temp.anchor())),
  'personal:draft:Provjeriti izvor.:1:1', 'Vesna writes a personal draft on revision 1');
SELECT is(pg_temp.ask('vesna', format($$ SELECT kind || ':' || state
    FROM collaboration.create_text_note('doc-a', 1, 'must', 'draft', %L, 'Dodati navod.') $$, pg_temp.anchor())),
  'must:draft', 'and a feedback draft');
SELECT is(pg_temp.ask('vesna', format($$ SELECT kind || ':' || state
    FROM collaboration.create_text_note('doc-a', 1, 'sugg', 'confirmed', %L, 'Skratiti rečenicu.') $$, pg_temp.anchor())),
  'sugg:confirmed', 'and a confirmed suggestion');
SELECT is(pg_temp.ask('vesna', format($$ SELECT kind || ':' || state
    FROM collaboration.create_text_note('doc-a', 1, 'personal', 'confirmed', %L, 'Osobno, potvrđeno.') $$, pg_temp.anchor())),
  'personal:confirmed', 'and a confirmed personal note');
SELECT is(pg_temp.ask('vesna', format($$ SELECT kind FROM collaboration.create_text_note('doc-a', 2, 'praise', 'confirmed', %L, 'Dobar odlomak.') $$, pg_temp.anchor())),
  'praise', 'a note on revision 2 is its own');
SELECT is(pg_temp.ask('marko', format($$ SELECT body FROM collaboration.create_text_note('doc-a', 1, 'praise', 'confirmed', %L, 'Markova pohvala.') $$, pg_temp.anchor())),
  'Markova pohvala.', 'a second teacher of the same work writes her own');
SELECT is(pg_temp.ask(a.name, format($$ SELECT body FROM collaboration.create_text_note('doc-a', 1, 'must', 'draft', %L, 'Tuđa.') $$, pg_temp.anchor())),
  'ZD403: forbidden', a.name || ' cannot write a note on Ana''s document')
FROM (VALUES ('ana'), ('dora'), ('iva'), ('boris'), ('nina'), ('petra'), ('tomo'), ('lea')) AS a (name);
SELECT is(pg_temp.ask('vesna', format($$ SELECT body FROM collaboration.create_text_note('doc-nema', 1, 'must', 'draft', %L, 'Nema rada.') $$, pg_temp.anchor())),
  'ZD403: forbidden', 'a missing document reads as a forbidden one');
SELECT is(pg_temp.ask('vesna', $$ SELECT body FROM collaboration.create_text_note('doc-nema', 0, 'x', NULL, NULL, NULL) $$),
  'ZD403: forbidden', 'the relation is decided before the input');
SELECT matches(pg_temp.ask(t.name, format($$ SELECT body FROM collaboration.create_text_note('doc-a', 1, 'must', 'draft', %L, 'Bez sesije.') $$, pg_temp.anchor())),
  '^ZD401', 'a note with session ' || t.name || ' is not signed in')
FROM (VALUES ('anon'), ('expired'), ('closed'), ('unknown')) AS t (name);
SELECT is(pg_temp.ask('vesna', format($$ SELECT body FROM collaboration.create_text_note('doc-a', %s, %L, %L, %L, %L) $$,
    c.r, c.k, c.s, c.a, c.b)),
  'ZD422: invalid input', 'a note with ' || c.why || ' is refused')
FROM (VALUES ('0', 'must', 'draft', pg_temp.anchor(), 'Tekst.', 'revision 0'),
             ('NULL', 'must', 'draft', pg_temp.anchor(), 'Tekst.', 'no revision'),
             ('1', 'question', 'draft', pg_temp.anchor(), 'Tekst.', 'the kind question, which is not one'),
             ('1', 'must', 'published', pg_temp.anchor(), 'Tekst.', 'a state that is not one'),
             ('1', 'must', 'draft', '{"nodeId":"x"}', 'Tekst.', 'an anchor that is not a text anchor'),
             ('1', 'must', 'draft', '{"nodeId":"6f1c2a10-0000-4000-8000-000000000001","quote":"Izvor","prefix":"","suffix":"","startHint":5,"endHint":5}', 'Tekst.', 'an empty range'),
             ('1', 'must', 'draft', pg_temp.anchor(), '', 'an empty text'),
             ('1', 'must', 'draft', pg_temp.anchor(), '   ', 'a blank text'),
             ('1', 'must', 'draft', pg_temp.anchor(), repeat('a', 3201), 'a text over 3200 characters'),
             ('1', 'must', 'draft', pg_temp.anchor(), E'a‮b', 'a text with a bidirectional override'),
             ('1', 'must', 'draft', pg_temp.anchor(), E'a\u0007b', 'a text with a control character'),
             ('1', 'must', 'draft', pg_temp.anchor(), E'é', 'a text that is not NFC')) AS c (r, k, s, a, b, why);
SELECT is(pg_temp.ask('vesna', format($$ SELECT length(body) FROM collaboration.create_text_note('doc-a', 3, 'must', 'draft', %L, repeat('b', 3200)) $$, pg_temp.anchor())),
  '3200', 'a text of exactly 3200 characters is written');

-- The row: scope from the document, author from the session.
SELECT row_eq(
  $$ SELECT institution_id, document_id, assignment_id, owner_id, author_id, revision, rev
      FROM collaboration.teacher_text_note WHERE body = 'Provjeriti izvor.' $$,
  ROW(pg_temp.id('fak_a'), 'doc-a'::text, pg_temp.id('z1'), pg_temp.id('ana'), pg_temp.id('vesna'), 1::bigint, 1),
  'the row takes its scope from the document and its author from the session');

-- 4. Reading back: the author alone, all kinds and states, per revision.
SELECT is(pg_temp.ask('vesna', $$ SELECT string_agg(kind || '/' || state, ' ' ORDER BY created_at, id) FROM collaboration.list_text_notes('doc-a', 1) $$),
  'personal/draft must/draft sugg/confirmed personal/confirmed', 'Vesna reads her four notes on revision 1 and not Marko''s');
SELECT is(pg_temp.ask('vesna', $$ SELECT string_agg(body, ' ') FROM collaboration.list_text_notes('doc-a', 2) $$),
  'Dobar odlomak.', 'and her one on revision 2');
SELECT is(pg_temp.ask('marko', $$ SELECT string_agg(body, ' ') FROM collaboration.list_text_notes('doc-a', 1) $$),
  'Markova pohvala.', 'Marko reads only his own');
SELECT is(pg_temp.ask(a.name, $$ SELECT count(*) FROM collaboration.list_text_notes('doc-a', 1) $$), 'ZD403: forbidden',
  a.name || ' reads no teacher''s note on Ana''s document')
FROM (VALUES ('ana'), ('dora'), ('iva'), ('boris'), ('nina'), ('petra'), ('tomo'), ('lea')) AS a (name);
SELECT is(pg_temp.ask('vesna', $$ SELECT count(*) FROM collaboration.list_text_notes('doc-a', 0) $$), 'ZD422: invalid input',
  'a revision 0 is not one');
SELECT matches(pg_temp.ask('anon', $$ SELECT count(*) FROM collaboration.list_text_notes('doc-a', 1) $$), '^ZD401',
  'reading notes needs a session');

-- 5. The student reads only confirmed notes of a feedback kind, of every teacher, without the author.
SELECT is(pg_temp.ask('ana', $$ SELECT string_agg(kind || '=' || body, ' ' ORDER BY updated_at, id) FROM collaboration.list_student_text_notes('doc-a', 1) $$),
  'sugg=Skratiti rečenicu. praise=Markova pohvala.', 'Ana reads the confirmed suggestion and praise, never a personal note or a draft');
SELECT is(pg_temp.ask('ana', $$ SELECT count(*) FROM collaboration.list_student_text_notes('doc-a', 1) WHERE kind = 'personal' $$),
  '0', 'not even a confirmed personal note');
SELECT is(pg_temp.ask('ana', $$ SELECT string_agg(body, ' ') FROM collaboration.list_student_text_notes('doc-a', 2) $$),
  'Dobar odlomak.', 'revision 2 has its own');
SELECT is(pg_temp.ask(a.name, $$ SELECT count(*) FROM collaboration.list_student_text_notes('doc-a', 1) $$), 'ZD403: forbidden',
  a.name || ' does not read the student''s view of Ana''s document')
FROM (VALUES ('vesna'), ('marko'), ('dora'), ('iva'), ('boris'), ('nina'), ('petra'), ('tomo'), ('lea')) AS a (name);
SELECT is(pg_temp.ask('ana', $$ SELECT count(*) FROM collaboration.list_student_text_notes('doc-nema', 1) $$), 'ZD403: forbidden',
  'a missing document reads as a forbidden one');
SELECT is(pg_temp.ask('ana', $$ SELECT count(*) FROM collaboration.list_student_text_notes('doc-a', 0) $$), 'ZD422: invalid input',
  'a revision 0 is not one');
SELECT matches(pg_temp.ask('anon', $$ SELECT count(*) FROM collaboration.list_student_text_notes('doc-a', 1) $$), '^ZD401',
  'the student''s read needs a session');

-- 6. Changing: rev guarded, author only, the anchor and the revision fixed.
SELECT is(pg_temp.ask('vesna', format($$ SELECT state || ':' || rev || ':' || body FROM collaboration.update_text_note('doc-a', %L, 1, NULL, 'confirmed', NULL) $$,
    (SELECT id FROM collaboration.teacher_text_note WHERE body = 'Dodati navod.'))),
  'confirmed:2:Dodati navod.', 'confirming a draft raises rev to 2 and keeps the text');
SELECT is(pg_temp.ask('ana', $$ SELECT string_agg(body, ' ' ORDER BY updated_at, id) FROM collaboration.list_student_text_notes('doc-a', 1) $$),
  'Skratiti rečenicu. Markova pohvala. Dodati navod.', 'the confirmed note now reaches Ana');
SELECT is(pg_temp.ask('vesna', format($$ SELECT body FROM collaboration.update_text_note('doc-a', %L, 1, NULL, NULL, 'Kasno.') $$,
    (SELECT id FROM collaboration.teacher_text_note WHERE body = 'Dodati navod.'))),
  'ZD409: conflict', 'a stale rev is a conflict');
SELECT is((SELECT body || ':' || rev FROM collaboration.teacher_text_note WHERE body = 'Dodati navod.'),
  'Dodati navod.:2', 'and changes nothing');
SELECT is(pg_temp.ask('vesna', format($$ SELECT kind || ':' || rev || ':' || body FROM collaboration.update_text_note('doc-a', %L, 2, 'personal', NULL, 'Sad osobno.') $$,
    (SELECT id FROM collaboration.teacher_text_note WHERE body = 'Dodati navod.'))),
  'personal:3:Sad osobno.', 'a change of kind and text with the current rev');
SELECT is(pg_temp.ask('ana', $$ SELECT count(*) FROM collaboration.list_student_text_notes('doc-a', 1) WHERE body = 'Sad osobno.' $$),
  '0', 'a note made personal no longer reaches Ana');
SELECT is(pg_temp.ask('vesna', format($$ SELECT body FROM collaboration.update_text_note('doc-a', %L, 3, NULL, NULL, NULL) $$,
    (SELECT id FROM collaboration.teacher_text_note WHERE body = 'Sad osobno.'))),
  'ZD422: invalid input', 'an empty change is refused');
SELECT is(pg_temp.ask('vesna', format($$ SELECT body FROM collaboration.update_text_note('doc-a', %L, 3, %L, %L, %L) $$,
    (SELECT id FROM collaboration.teacher_text_note WHERE body = 'Sad osobno.'), c.k, c.s, c.b)),
  'ZD422: invalid input', 'a change with ' || c.why || ' is refused')
FROM (VALUES ('question', NULL, NULL, 'a kind that is not one'), (NULL, 'published', NULL, 'a state that is not one'),
             (NULL, NULL, '', 'an empty text'), (NULL, NULL, repeat('c', 3201), 'a text over 3200 characters')) AS c (k, s, b, why);
SELECT is(pg_temp.ask(a.name, format($$ SELECT body FROM collaboration.update_text_note('doc-a', %L, 3, NULL, NULL, 'Tuđe.') $$,
    (SELECT id FROM collaboration.teacher_text_note WHERE body = 'Sad osobno.'))),
  'ZD403: forbidden', a.name || ' cannot change Vesna''s note')
FROM (VALUES ('marko'), ('ana'), ('petra'), ('lea')) AS a (name);
SELECT is(pg_temp.ask('vesna', format($$ SELECT body FROM collaboration.update_text_note('doc-b', %L, 3, NULL, NULL, 'Drugi rad.') $$,
    (SELECT id FROM collaboration.teacher_text_note WHERE body = 'Sad osobno.'))),
  'ZD403: forbidden', 'a note named under another work is not found');
SELECT is(pg_temp.ask('vesna', $$ SELECT body FROM collaboration.update_text_note('doc-a', '00000000-0000-4000-8000-000000000357', 1, NULL, NULL, 'Nema.') $$),
  'ZD403: forbidden', 'an unknown note is not found');
SELECT is((SELECT anchor = pg_temp.anchor()::jsonb AND revision = 1 FROM collaboration.teacher_text_note WHERE body = 'Sad osobno.'),
  true, 'the anchor and the revision stayed as written');

-- 7. Deleting: author only.
SELECT is(pg_temp.ask('marko', format($$ SELECT collaboration.delete_text_note('doc-a', %L)::text $$, pg_temp.last_note('vesna'))),
  'ZD403: forbidden', 'Marko cannot delete Vesna''s note');
SELECT is(pg_temp.ask('ana', format($$ SELECT collaboration.delete_text_note('doc-a', %L)::text $$, pg_temp.last_note('vesna'))),
  'ZD403: forbidden', 'nor can Ana');
SELECT is(pg_temp.ask('vesna', format($$ SELECT count(*) FROM (SELECT collaboration.delete_text_note('doc-a', %L)) d $$,
    (SELECT id FROM collaboration.teacher_text_note WHERE body = 'Skratiti rečenicu.'))),
  '1', 'Vesna deletes her confirmed suggestion');
SELECT is(pg_temp.ask('ana', $$ SELECT string_agg(body, ' ') FROM collaboration.list_student_text_notes('doc-a', 1) $$),
  'Markova pohvala.', 'and it no longer reaches Ana');
SELECT is(pg_temp.ask('vesna', format($$ SELECT collaboration.delete_text_note('doc-a', %L)::text $$,
    '00000000-0000-4000-8000-000000000357')),
  'ZD403: forbidden', 'deleting an unknown note is not found');

-- 8. At most 500 notes of one author on one revision.
INSERT INTO collaboration.teacher_text_note (institution_id, document_id, assignment_id, owner_id, author_id, revision, kind, state, anchor, body)
SELECT pg_temp.id('fak_a'), 'doc-a', pg_temp.id('z1'), pg_temp.id('ana'), pg_temp.id('vesna'), 9, 'personal', 'draft',
       pg_temp.anchor()::jsonb, 'Bilješka ' || i
  FROM generate_series(1, 499) AS i;
SELECT is(pg_temp.ask('vesna', format($$ SELECT body FROM collaboration.create_text_note('doc-a', 9, 'must', 'draft', %L, 'Petstota.') $$, pg_temp.anchor())),
  'Petstota.', 'the 500th note is written');
SELECT is(pg_temp.ask('vesna', format($$ SELECT body FROM collaboration.create_text_note('doc-a', 9, 'must', 'draft', %L, 'Previše.') $$, pg_temp.anchor())),
  'ZD422: invalid input', 'a 501st is refused');
SELECT is(pg_temp.ask('marko', format($$ SELECT body FROM collaboration.create_text_note('doc-a', 9, 'must', 'draft', %L, 'Markova.') $$, pg_temp.anchor())),
  'Markova.', 'the bound is per author');
SELECT is(pg_temp.ask('vesna', format($$ SELECT body FROM collaboration.create_text_note('doc-a', 10, 'must', 'draft', %L, 'Druga verzija.') $$, pg_temp.anchor())),
  'Druga verzija.', 'and per revision');
DELETE FROM collaboration.teacher_text_note WHERE revision IN (9, 10);

-- 9. Nothing written in the evidence schema or the access log (D-266, PRODUCT §5 rule 17).
SELECT is(pg_temp.schema_print('evidence'), (SELECT evidence FROM print_before),
  'no note wrote anything in the evidence schema: the hash chain of the work is untouched');
SELECT is(pg_temp.schema_print('audit'), (SELECT audit FROM print_before),
  'reading and writing notes leaves no row in the access log');

-- 10. A teacher who leaves the course loses the notes at once; they stay for retention.
UPDATE institution.course_member SET member_to = now()
 WHERE course_id = pg_temp.id('k1') AND user_id = pg_temp.id('vesna') AND member_to IS NULL;
SELECT is(pg_temp.ask('vesna', $$ SELECT count(*) FROM collaboration.list_text_notes('doc-a', 1) $$), 'ZD403: forbidden',
  'Vesna, no longer a teacher of K1, reads none of her notes');
SELECT is(pg_temp.ask('vesna', format($$ SELECT collaboration.delete_text_note('doc-a', %L)::text $$, pg_temp.last_note('vesna'))),
  'ZD403: forbidden', 'nor deletes one');
SELECT ok((SELECT count(*) FROM collaboration.teacher_text_note WHERE author_id = pg_temp.id('vesna')) > 0,
  'her notes are still stored, for the retention rule');

-- 11. The notes go with the document, only through the retention role.
SELECT matches(pg_temp.ask('marko', $$ SELECT collaboration.delete_text_notes('doc-a', {fak_a}) $$), '^42501',
  'the web role cannot call the retention delete');
SET LOCAL ROLE ductus_retention;
SELECT collaboration.delete_text_notes('doc-a', pg_temp.id('fak_b'));
RESET ROLE;
SELECT ok((SELECT count(*) FROM collaboration.teacher_text_note WHERE document_id = 'doc-a') > 0,
  'a delete with another institution leaves the document''s notes alone');
SET LOCAL ROLE ductus_retention;
SELECT collaboration.delete_text_notes('doc-a', pg_temp.id('fak_a'));
RESET ROLE;
SELECT is((SELECT count(*) FROM collaboration.teacher_text_note WHERE document_id = 'doc-a'), 0::bigint,
  'after the retention delete no note of the document is left');

-- 12. The orphan sweep removes the notes of a work that is gone, with the private notes of 20261223470000.
INSERT INTO collaboration.teacher_text_note (institution_id, document_id, assignment_id, owner_id, author_id, revision, kind, state, anchor, body)
VALUES (pg_temp.id('fak_a'), 'doc-text-gone', pg_temp.id('z1'), pg_temp.id('ana'), pg_temp.id('marko'), 1, 'must', 'confirmed',
        pg_temp.anchor()::jsonb, 'Izmišljena bilješka rada kojeg više nema.');
INSERT INTO collaboration.teacher_private_note (institution_id, document_id, assignment_id, owner_id, author_id, paragraph_id, body)
VALUES (pg_temp.id('fak_a'), 'doc-text-gone', pg_temp.id('z1'), pg_temp.id('ana'), pg_temp.id('marko'),
        '6f1c2a10-0000-4000-8000-000000000357', 'Izmišljena privatna bilješka.');
SELECT is(pg_temp.ask_as('ductus_retention', 'anon', $$ SELECT collaboration.purge_orphan_work_data()::text $$),
  '2', 'the sweep counts and removes the text note and the private note of the work that is gone');
SELECT is((SELECT count(*) FROM collaboration.teacher_text_note WHERE document_id = 'doc-text-gone'), 0::bigint,
  'no text note of the gone work is left');

SELECT * FROM finish();
ROLLBACK;
