-- R-3 (20261231235000): the teacher's private notes of 158 and 367 on one step of
-- the replay of a work. The access matrix of create_teacher_step_note and
-- list_teacher_notes_v3: only a teacher of the work writes, only the author
-- reads, while still a teacher of it. The two older listings leave such a note
-- out. Nothing here touches the document, its hash chain or the access log.
-- Every person, document and text below is invented.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
SELECT no_plan();

INSERT INTO ref VALUES
  ('step', 'step-note/a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1/12/3'),
  ('step_first', 'step-note/b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2/0/0'),
  ('para', '0f0e0d0c-0b0a-4000-8000-000000000002');

-- Marko teaches K1 too, so a second teacher of the same work is there.
INSERT INTO institution.course_member (course_id, institution_id, user_id, role, member_from)
VALUES (pg_temp.id('k1'), pg_temp.id('fak_a'), pg_temp.id('marko'), 'teacher', now() - interval '1 day');

-- The evidence schema and the access log as one value each, to show that
-- nothing below writes them.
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

-- 1. Catalogue: definer functions of the identity role, the web role alone executes.
SELECT is_empty(
  $$ SELECT p.oid::regprocedure::text FROM pg_proc p
      WHERE p.oid IN ('collaboration.create_teacher_step_note(text,text,text)'::regprocedure,
        'collaboration.list_teacher_notes_v3(text)'::regprocedure, 'collaboration.list_teacher_notes_v2(text)'::regprocedure,
        'collaboration.list_teacher_notes(text)'::regprocedure)
        AND (NOT p.prosecdef OR p.proowner <> 'ductus_identity'::regrole OR NOT 'search_path=""' = ANY (p.proconfig)) $$,
  'the functions are SECURITY DEFINER functions of the identity role with an empty search_path');
SELECT bag_eq(
  $$ SELECT r || ' ' || f FROM unnest(ARRAY['ductus_app', 'ductus_worker', 'ductus_retention', 'ductus_auth', 'ductus_evidence', 'ductus_test_stranger']) AS r
      CROSS JOIN unnest(ARRAY['collaboration.create_teacher_step_note(text,text,text)', 'collaboration.list_teacher_notes_v3(text)']) AS f
      WHERE has_function_privilege(r, f, 'EXECUTE') $$,
  $$ VALUES ('ductus_app collaboration.create_teacher_step_note(text,text,text)'),
            ('ductus_app collaboration.list_teacher_notes_v3(text)') $$,
  'only the web role writes and reads notes on a step');
SELECT ok(NOT has_schema_privilege('ductus_identity', 'collaboration', 'CREATE'),
  'after the migration the identity role keeps no CREATE on the schema');

-- 2. Writing: the teacher of the work alone.
INSERT INTO ref SELECT 'n_work', pg_temp.ask('vesna', $$ SELECT note_id FROM collaboration.create_teacher_note_v2('doc-a', 'Cijeli rad.', NULL, NULL, NULL) $$);
INSERT INTO ref SELECT 'n_para', pg_temp.ask('vesna', $$ SELECT note_id FROM collaboration.create_teacher_note_v2('doc-a', 'Odlomak.', NULL, {para}::uuid, NULL) $$);
INSERT INTO ref SELECT 'n_step', pg_temp.ask('vesna', $$ SELECT note_id FROM collaboration.create_teacher_step_note('doc-a', 'Uz korak.', {step}) $$);
INSERT INTO ref SELECT 'n_step2', pg_temp.ask('vesna', $$ SELECT note_id FROM collaboration.create_teacher_step_note('doc-a', 'Još uz isti korak.', {step}) $$);
INSERT INTO ref SELECT 'm_step', pg_temp.ask('marko', $$ SELECT note_id FROM collaboration.create_teacher_step_note('doc-a', 'Markova uz prvi korak.', {step_first}) $$);
SELECT matches(val, '^[0-9a-f-]{36}$', 'the note ' || name || ' is written')
FROM ref WHERE name IN ('n_work', 'n_para', 'n_step', 'n_step2', 'm_step');
SELECT row_eq(
  $$ SELECT institution_id, document_id, assignment_id, owner_id, author_id, num_nonnulls(anchor, paragraph_id, thread_id), event_id
      FROM collaboration.teacher_note WHERE id = pg_temp.id('n_step') $$,
  ROW(pg_temp.id('fak_a'), 'doc-a'::text, pg_temp.id('z1'), pg_temp.id('ana'), pg_temp.id('vesna'), 0, (SELECT val FROM ref WHERE name = 'step')),
  'the note takes its scope from the document, its author from the session and keeps the step');
SELECT is(pg_temp.ask(a.name, $$ SELECT note_id FROM collaboration.create_teacher_step_note('doc-a', 'Tekst.', {step}) $$),
  'ZD403: forbidden', a.name || ' cannot write a note on a step of Ana''s document')
FROM (VALUES ('ana'), ('dora'), ('iva'), ('boris'), ('nina'), ('petra'), ('tomo'), ('lea')) AS a (name);
SELECT is(pg_temp.ask('vesna', $$ SELECT note_id FROM collaboration.create_teacher_step_note('doc-nema', 'Tekst.', {step}) $$),
  'ZD403: forbidden', 'a missing document reads as a forbidden one');
SELECT is(pg_temp.ask('ana', $$ SELECT note_id FROM collaboration.create_teacher_step_note('doc-a', 'Tekst.', 'krivo') $$),
  'ZD403: forbidden', 'the relation is decided before the input');
SELECT matches(pg_temp.ask(t.name, $$ SELECT note_id FROM collaboration.create_teacher_step_note('doc-a', 'Tekst.', {step}) $$), '^ZD401',
  'a note with session ' || t.name || ' is not signed in')
FROM (VALUES ('anon'), ('expired'), ('closed'), ('unknown')) AS t (name);

-- 3. Refused input.
SELECT is(pg_temp.ask('vesna', format($$ SELECT note_id FROM collaboration.create_teacher_step_note('doc-a', 'Tekst.', %L) $$, e.id)),
  'ZD422: invalid input', 'a step that is ' || e.why || ' is refused')
FROM (VALUES
  (NULL, 'missing'), ('', 'empty'), ('paste/1', 'another kind of event'),
  ('step-note/' || repeat('a', 63) || '/1/1', 'a short hash'), ('step-note/' || repeat('A', 64) || '/1/1', 'an uppercase hash'),
  ('step-note/' || repeat('a', 64) || '/1', 'without a step'), ('step-note/' || repeat('a', 64) || '/01/1', 'a padded number'),
  ('step-note/' || repeat('a', 64) || '/-1/1', 'a negative number'), ('step-note/' || repeat('a', 64) || '/1/1/1', 'too long'),
  ('step-note/' || repeat('a', 64) || E'/1/1\n', 'followed by a line feed'),
  ('step-note/' || repeat('a', 64) || '/1/1234567890', 'a number of ten digits')
) AS e (id, why);
SELECT is(pg_temp.ask('vesna', format($$ SELECT note_id FROM collaboration.create_teacher_step_note('doc-a', %L, {step}) $$, b.body)),
  'ZD422: invalid input', b.why || ' is refused')
FROM (VALUES (NULL, 'a missing text'), ('   ', 'a blank text'), (repeat('a', 2001), 'a text over 2000 characters')) AS b (body, why);
-- The table holds the rule too, for any writer that is not the RPC.
SELECT throws_ok(
  $$ INSERT INTO collaboration.teacher_note (institution_id, document_id, assignment_id, owner_id, author_id, paragraph_id, event_id, body)
     VALUES (pg_temp.id('fak_a'), 'doc-a', pg_temp.id('z1'), pg_temp.id('ana'), pg_temp.id('vesna'), pg_temp.id('para'),
             (SELECT val FROM ref WHERE name = 'step'), 'Dva mjesta.') $$,
  '23514', NULL, 'the table refuses a note on a paragraph and a step');
SELECT throws_ok(
  $$ INSERT INTO collaboration.teacher_note (institution_id, document_id, assignment_id, owner_id, author_id, event_id, body)
     VALUES (pg_temp.id('fak_a'), 'doc-a', pg_temp.id('z1'), pg_temp.id('ana'), pg_temp.id('vesna'), 'paste/1', 'Nije korak.') $$,
  '23514', NULL, 'the table refuses an id that is not a step');

-- 4. Reading: the author alone, every place, while a teacher of the work.
SELECT is(pg_temp.ask('vesna', $$ SELECT string_agg(body || ':' || coalesce(right(event_id, 5), paragraph_id::text, 'rad'), ' / ' ORDER BY created_at, note_id)
        FROM collaboration.list_teacher_notes_v3('doc-a') WHERE body <> 'Još uz isti korak.' $$),
  'Cijeli rad.:rad / Odlomak.:0f0e0d0c-0b0a-4000-8000-000000000002 / Uz korak.:/12/3',
  'Vesna reads her notes with their places and not Marko''s');
SELECT is(pg_temp.ask('vesna', $$ SELECT count(*) FROM collaboration.list_teacher_notes_v3('doc-a') WHERE event_id = {step} $$),
  '2', 'one step holds more than one note');
SELECT is(pg_temp.ask('marko', $$ SELECT string_agg(body || event_id, ' / ') FROM collaboration.list_teacher_notes_v3('doc-a') $$),
  'Markova uz prvi korak.' || (SELECT val FROM ref WHERE name = 'step_first'), 'another teacher of the same work reads only the own note');
SELECT is(pg_temp.ask(a.name, $$ SELECT count(*) FROM collaboration.list_teacher_notes_v3('doc-a') $$), 'ZD403: forbidden',
  a.name || ' reads no note on Ana''s document')
FROM (VALUES ('ana'), ('dora'), ('iva'), ('boris'), ('nina'), ('petra'), ('tomo'), ('lea')) AS a (name);
SELECT matches(pg_temp.ask(t.name, $$ SELECT count(*) FROM collaboration.list_teacher_notes_v3('doc-a') $$), '^ZD401',
  'reading notes with session ' || t.name || ' is not signed in')
FROM (VALUES ('anon'), ('expired'), ('closed'), ('unknown')) AS t (name);
-- A reader that does not know the step never gets such a note.
SELECT is(pg_temp.ask('vesna', $$ SELECT string_agg(body, ' / ' ORDER BY created_at, note_id) FROM collaboration.list_teacher_notes_v2('doc-a') $$),
  'Cijeli rad. / Odlomak.', 'the second listing leaves the notes on a step out');
SELECT is(pg_temp.ask('vesna', $$ SELECT string_agg(body, ' / ' ORDER BY created_at, note_id) FROM collaboration.list_teacher_notes('doc-a') $$),
  'Cijeli rad.', 'and so does the first');
SELECT is(pg_temp.ask('marko', $$ SELECT count(*) FROM collaboration.list_teacher_notes_v2('doc-a') $$), '0',
  'whose only note stands on a step gets an empty older listing');

-- 5. Removing: the author alone, as any note.
SELECT is(pg_temp.ask('marko', $$ SELECT collaboration.delete_teacher_note({n_step}) $$), 'ZD403: forbidden',
  'another teacher cannot remove Vesna''s note on a step');
SELECT is(pg_temp.ask('vesna', $$ SELECT collaboration.delete_teacher_note({n_step2})::text $$), '', 'Vesna removes one of hers');
SELECT is((SELECT count(*) FROM collaboration.teacher_note WHERE id = pg_temp.id('n_step2')), 0::bigint, 'the removed note is gone');

-- 6. The bound counts every place, in every writer.
SET LOCAL ROLE ductus_identity;
INSERT INTO collaboration.teacher_note (institution_id, document_id, assignment_id, owner_id, author_id, event_id, body)
SELECT pg_temp.id('fak_a'), 'doc-a', pg_temp.id('z1'), pg_temp.id('ana'), pg_temp.id('vesna'), 'step-note/' || repeat('c', 64) || '/1/' || g, 'Bilješka ' || g
FROM generate_series(1, 499 - (SELECT count(*) FROM collaboration.teacher_note WHERE author_id = pg_temp.id('vesna'))) g;
RESET ROLE;
SELECT matches(pg_temp.ask('vesna', $$ SELECT note_id FROM collaboration.create_teacher_step_note('doc-a', 'Petstota.', {step}) $$), '^[0-9a-f-]{36}$',
  'the 500th note of an author on a document is written');
SELECT is(pg_temp.ask('vesna', $$ SELECT note_id FROM collaboration.create_teacher_step_note('doc-a', 'Previše.', {step}) $$), 'ZD422: invalid input', 'the 501st is refused');
SELECT is(pg_temp.ask('vesna', $$ SELECT note_id FROM collaboration.create_teacher_note_v2('doc-a', 'Previše.', NULL, NULL, NULL) $$),
  'ZD422: invalid input', 'the other writer counts the same notes');

-- 7. Nothing written in the evidence schema or the access log (D-266, D-130).
SELECT is(pg_temp.schema_print('evidence'), (SELECT evidence FROM print_before),
  'no note wrote anything in the evidence schema');
SELECT is(pg_temp.schema_print('audit'), (SELECT audit FROM print_before),
  'notes on a step leave no row in the access log (PRODUCT §5 rule 17)');

-- 8. A teacher who leaves the course loses the notes at once.
UPDATE institution.course_member SET member_to = now()
 WHERE course_id = pg_temp.id('k1') AND user_id = pg_temp.id('vesna') AND member_to IS NULL;
SELECT is(pg_temp.ask('vesna', $$ SELECT count(*) FROM collaboration.list_teacher_notes_v3('doc-a') $$), 'ZD403: forbidden',
  'Vesna, no longer a teacher of K1, reads none of her notes');
SELECT is(pg_temp.ask('vesna', $$ SELECT note_id FROM collaboration.create_teacher_step_note('doc-a', 'Tekst.', {step}) $$), 'ZD403: forbidden', 'nor writes one');

-- 9. The notes go with the document, through the retention role.
SET LOCAL ROLE ductus_retention;
SELECT collaboration.delete_teacher_notes('doc-a', pg_temp.id('fak_a'));
RESET ROLE;
SELECT is((SELECT count(*) FROM collaboration.teacher_note WHERE document_id = 'doc-a'), 0::bigint,
  'after the retention delete no note of the document is left');

SELECT * FROM finish();
ROLLBACK;
