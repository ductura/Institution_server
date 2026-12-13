-- SRV-BILJESKE-RAD (Ductus#2074; LAB-EDITOR c.7660784257): the mentor's
-- private notes of SRV-8B (158) beside a work, a passage, a paragraph or a
-- comment (20261223680000). The access matrix of create_teacher_note_v2 and
-- list_teacher_notes_v2: only a teacher of the work writes, only the author
-- reads, while still a teacher of it; the student of the work, another teacher
-- of the same work, a stranger, an administrator and another institution never
-- do. A comment thread is a place only when it is one of the same work that the
-- author can see: another work's, another teacher's draft and one that is not
-- there are one answer. Nothing here touches the document, its hash chain or the
-- access log. Every person, document and text below is invented; the documents
-- are those of the shared fixture.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
SELECT no_plan();

INSERT INTO ref VALUES
  ('anchor', '{"nodeId":"0f0e0d0c-0b0a-4000-8000-000000000001","quote":"prvi odlomak","prefix":"","suffix":" teksta","startHint":0,"endHint":12}'),
  ('para', '0f0e0d0c-0b0a-4000-8000-000000000002'),
  ('para_v0', '0f0e0d0c-0b0a-0000-8000-000000000002'),
  ('thread_none', '00000000-0000-4000-8000-0000000000ee');

-- Marko teaches K1 too, from before Ana's work, so a second teacher of the
-- same work is there to be refused.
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

-- The comment threads a note may or may not stand on.
INSERT INTO ref SELECT 'thread_pub', pg_temp.ask('vesna', $$ SELECT collaboration.create_comment('doc-a', 'Objavljeni komentar.', {anchor}::jsonb) $$);
INSERT INTO ref SELECT 'thread_vesna_draft', pg_temp.ask('vesna', $$ SELECT collaboration.create_comment_draft('doc-a', 'Vesnin nacrt.', {anchor}::jsonb) $$);
INSERT INTO ref SELECT 'thread_marko_draft', pg_temp.ask('marko', $$ SELECT collaboration.create_comment_draft('doc-a', 'Markov nacrt.', {anchor}::jsonb) $$);
INSERT INTO ref SELECT 'thread_b', pg_temp.ask('petra', $$ SELECT collaboration.create_comment('doc-b', 'Komentar u K3.', {anchor}::jsonb) $$);
SELECT matches(val, '^[0-9a-f-]{36}$', 'the thread ' || name || ' is there')
FROM ref WHERE name IN ('thread_pub', 'thread_vesna_draft', 'thread_marko_draft', 'thread_b');
-- A thread with a published comment on another work of the same institution
-- and assignment (Dora's), written as the owner of the tables.
INSERT INTO ref VALUES ('thread_dora', '00000000-0000-4000-8000-0000000000d0');
SET LOCAL ROLE ductus_identity;
INSERT INTO collaboration.comment_thread (id, institution_id, document_id, assignment_id, owner_id, anchor, created_by)
VALUES (pg_temp.id('thread_dora'), pg_temp.id('fak_a'), 'doc-dora', pg_temp.id('z1'), pg_temp.id('dora'),
        (SELECT val FROM ref WHERE name = 'anchor')::jsonb, pg_temp.id('vesna'));
INSERT INTO collaboration.comment (thread_id, institution_id, position, author_id, author_role, body)
VALUES (pg_temp.id('thread_dora'), pg_temp.id('fak_a'), 1, pg_temp.id('vesna'), 'teacher', 'Komentar na Dorin rad.');
RESET ROLE;
CREATE TEMP TABLE print_before AS SELECT pg_temp.schema_print('evidence') AS evidence, pg_temp.schema_print('audit') AS audit;

-- 1. Catalogue: definer functions of the identity role, the web role alone executes.
SELECT is_empty(
  $$ SELECT p.oid::regprocedure::text FROM pg_proc p
      WHERE p.oid IN ('collaboration.create_teacher_note_v2(text,text,jsonb,uuid,uuid)'::regprocedure,
        'collaboration.list_teacher_notes_v2(text)'::regprocedure, 'collaboration.list_teacher_notes(text)'::regprocedure)
        AND (NOT p.prosecdef OR p.proowner <> 'ductus_identity'::regrole OR NOT 'search_path=""' = ANY (p.proconfig)) $$,
  'the functions are SECURITY DEFINER functions of the identity role with an empty search_path');
SELECT bag_eq(
  $$ SELECT r || ' ' || f FROM unnest(ARRAY['ductus_app', 'ductus_worker', 'ductus_retention', 'ductus_auth', 'ductus_evidence', 'ductus_test_stranger']) AS r
      CROSS JOIN unnest(ARRAY['collaboration.create_teacher_note_v2(text,text,jsonb,uuid,uuid)', 'collaboration.list_teacher_notes_v2(text)']) AS f
      WHERE has_function_privilege(r, f, 'EXECUTE') $$,
  $$ VALUES ('ductus_app collaboration.create_teacher_note_v2(text,text,jsonb,uuid,uuid)'),
            ('ductus_app collaboration.list_teacher_notes_v2(text)') $$,
  'only the web role writes and reads notes with a place');
SELECT is_empty(
  $$ SELECT r || ' ' || p FROM unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER']) AS p
      CROSS JOIN unnest(ARRAY['ductus_app', 'ductus_worker', 'ductus_retention', 'ductus_auth', 'ductus_evidence', 'ductus_test_stranger']) AS r
      WHERE has_table_privilege(r, 'collaboration.teacher_note', p) $$,
  'still no runtime role reads or writes the table directly');
SELECT ok(NOT has_schema_privilege('ductus_identity', 'collaboration', 'CREATE'),
  'after the migration the identity role keeps no CREATE on the schema');
SELECT is(pg_get_function_arguments('collaboration.create_teacher_note_v2(text,text,jsonb,uuid,uuid)'::regprocedure),
  'p_document_id text, p_body text, p_anchor jsonb, p_paragraph_id uuid, p_thread_id uuid',
  'a note takes no author, owner, institution or time: they come from the session and the document');
SELECT is(pg_get_function_result('collaboration.list_teacher_notes_v2(text)'::regprocedure),
  'TABLE(note_id uuid, body text, anchor jsonb, paragraph_id uuid, thread_id uuid, created_at timestamp with time zone)',
  'the listing names no person: every row is the caller''s own');

-- 2. Writing in every place: the teacher of the work alone.
INSERT INTO ref SELECT 'n_work', pg_temp.ask('vesna', $$ SELECT note_id FROM collaboration.create_teacher_note_v2('doc-a', 'Cijeli rad.', NULL, NULL, NULL) $$);
INSERT INTO ref SELECT 'n_anchor', pg_temp.ask('vesna', $$ SELECT note_id FROM collaboration.create_teacher_note_v2('doc-a', 'Odabrani dio.', {anchor}::jsonb, NULL, NULL) $$);
INSERT INTO ref SELECT 'n_para', pg_temp.ask('vesna', $$ SELECT note_id FROM collaboration.create_teacher_note_v2('doc-a', 'Cijeli odlomak.', NULL, {para}::uuid, NULL) $$);
INSERT INTO ref SELECT 'n_pub', pg_temp.ask('vesna', $$ SELECT note_id FROM collaboration.create_teacher_note_v2('doc-a', 'Uz objavljeni komentar.', NULL, NULL, {thread_pub}::uuid) $$);
INSERT INTO ref SELECT 'n_draft', pg_temp.ask('vesna', $$ SELECT note_id FROM collaboration.create_teacher_note_v2('doc-a', 'Uz moj nacrt.', NULL, NULL, {thread_vesna_draft}::uuid) $$);
INSERT INTO ref SELECT 'm_pub', pg_temp.ask('marko', $$ SELECT note_id FROM collaboration.create_teacher_note_v2('doc-a', 'Markova uz komentar.', NULL, NULL, {thread_pub}::uuid) $$);
SELECT matches(val, '^[0-9a-f-]{36}$', 'the note ' || name || ' is written')
FROM ref WHERE name IN ('n_work', 'n_anchor', 'n_para', 'n_pub', 'n_draft', 'm_pub');
SELECT row_eq(
  $$ SELECT institution_id, document_id, assignment_id, owner_id, author_id, anchor IS NULL, paragraph_id, thread_id
      FROM collaboration.teacher_note WHERE id = pg_temp.id('n_para') $$,
  ROW(pg_temp.id('fak_a'), 'doc-a'::text, pg_temp.id('z1'), pg_temp.id('ana'), pg_temp.id('vesna'), true,
      pg_temp.id('para'), NULL::uuid),
  'the paragraph note takes its scope from the document, its author from the session and keeps the node id');
SELECT is((SELECT thread_id FROM collaboration.teacher_note WHERE id = pg_temp.id('n_pub')), pg_temp.id('thread_pub'),
  'the comment note keeps the thread');

SELECT is(pg_temp.ask(a.name, $$ SELECT note_id FROM collaboration.create_teacher_note_v2('doc-a', 'Tekst.', NULL, {para}::uuid, NULL) $$),
  'ZD403: forbidden', a.name || ' cannot write a paragraph note on Ana''s document')
FROM (VALUES ('ana'), ('dora'), ('iva'), ('boris'), ('nina'), ('petra'), ('tomo'), ('lea')) AS a (name);
SELECT is(pg_temp.ask(a.name, $$ SELECT note_id FROM collaboration.create_teacher_note_v2('doc-a', 'Tekst.', NULL, NULL, {thread_pub}::uuid) $$),
  'ZD403: forbidden', a.name || ' cannot write a comment note on Ana''s document, not even on a thread the student sees')
FROM (VALUES ('ana'), ('dora'), ('petra'), ('tomo')) AS a (name);
SELECT is(pg_temp.ask('vesna', $$ SELECT note_id FROM collaboration.create_teacher_note_v2('doc-nema', 'Tekst.', NULL, {para}::uuid, NULL) $$),
  'ZD403: forbidden', 'a missing document reads as a forbidden one');
SELECT matches(pg_temp.ask(t.name, $$ SELECT note_id FROM collaboration.create_teacher_note_v2('doc-a', 'Tekst.', NULL, NULL, NULL) $$), '^ZD401',
  'a note with session ' || t.name || ' is not signed in')
FROM (VALUES ('anon'), ('expired'), ('closed'), ('unknown')) AS t (name);

-- 3. Refused places: one answer for every thread the author cannot use.
SELECT is(pg_temp.ask('vesna', format($$ SELECT note_id FROM collaboration.create_teacher_note_v2('doc-a', 'Tekst.', NULL, NULL, %s::uuid) $$, quote_literal(r.val))),
  'ZD422: invalid input', 'a note on ' || w.why || ' is refused')
FROM (VALUES ('thread_marko_draft', 'another teacher''s draft'), ('thread_b', 'a thread of another institution''s work'),
             ('thread_dora', 'a thread of another work of the same course'), ('thread_none', 'a thread that is not there'))
     AS w (name, why)
JOIN ref r ON r.name = w.name;
SELECT is(pg_temp.ask('vesna', p.sql), 'ZD422: invalid input', p.why || ' is refused')
FROM (VALUES
  ($$ SELECT note_id FROM collaboration.create_teacher_note_v2('doc-a', 'T.', {anchor}::jsonb, {para}::uuid, NULL) $$, 'a passage and a paragraph'),
  ($$ SELECT note_id FROM collaboration.create_teacher_note_v2('doc-a', 'T.', {anchor}::jsonb, NULL, {thread_pub}::uuid) $$, 'a passage and a comment'),
  ($$ SELECT note_id FROM collaboration.create_teacher_note_v2('doc-a', 'T.', NULL, {para}::uuid, {thread_pub}::uuid) $$, 'a paragraph and a comment'),
  ($$ SELECT note_id FROM collaboration.create_teacher_note_v2('doc-a', 'T.', NULL, {para_v0}::uuid, NULL) $$, 'a paragraph id that is not a node id'),
  ($$ SELECT note_id FROM collaboration.create_teacher_note_v2('doc-a', 'T.', '{"nodeId":"x"}'::jsonb, NULL, NULL) $$, 'an anchor that is not a text anchor'),
  ($$ SELECT note_id FROM collaboration.create_teacher_note_v2('doc-a', '   ', NULL, {para}::uuid, NULL) $$, 'a blank text'),
  ($$ SELECT note_id FROM collaboration.create_teacher_note_v2('doc-a', NULL, NULL, {para}::uuid, NULL) $$, 'a missing text')
) AS p (sql, why);
-- The table holds the rule too, for any writer that is not the RPC.
SELECT throws_ok(
  $$ INSERT INTO collaboration.teacher_note (institution_id, document_id, assignment_id, owner_id, author_id, paragraph_id, thread_id, body)
     VALUES (pg_temp.id('fak_a'), 'doc-a', pg_temp.id('z1'), pg_temp.id('ana'), pg_temp.id('vesna'), pg_temp.id('para'), pg_temp.id('thread_pub'), 'Dva mjesta.') $$,
  '23514', NULL, 'the table refuses a note with two places');
SELECT throws_ok(
  $$ INSERT INTO collaboration.teacher_note (institution_id, document_id, assignment_id, owner_id, author_id, paragraph_id, body)
     VALUES (pg_temp.id('fak_a'), 'doc-a', pg_temp.id('z1'), pg_temp.id('ana'), pg_temp.id('vesna'), pg_temp.id('para_v0'), 'Nije čvor.') $$,
  '23514', NULL, 'the table refuses a paragraph id that is not a node id');

-- 4. Reading: the author alone, every place, while a teacher of the work.
SELECT is(pg_temp.ask('vesna', $$ SELECT string_agg(body || ':' || CASE WHEN anchor IS NOT NULL THEN 'anchor'
          WHEN paragraph_id IS NOT NULL THEN 'para' WHEN thread_id IS NOT NULL THEN 'thread' ELSE 'work' END, ' / ' ORDER BY created_at, note_id)
        FROM collaboration.list_teacher_notes_v2('doc-a') $$),
  'Cijeli rad.:work / Odabrani dio.:anchor / Cijeli odlomak.:para / Uz objavljeni komentar.:thread / Uz moj nacrt.:thread',
  'Vesna reads her five notes with their places, in the order written, and not Marko''s');
SELECT is(pg_temp.ask('vesna', $$ SELECT paragraph_id::text FROM collaboration.list_teacher_notes_v2('doc-a') WHERE note_id = {n_para}::uuid $$),
  (SELECT val FROM ref WHERE name = 'para'), 'the paragraph note lists with its node id');
SELECT is(pg_temp.ask('vesna', $$ SELECT thread_id::text FROM collaboration.list_teacher_notes_v2('doc-a') WHERE note_id = {n_pub}::uuid $$),
  (SELECT val FROM ref WHERE name = 'thread_pub'), 'the comment note lists with its thread');
SELECT is(pg_temp.ask('marko', $$ SELECT string_agg(body, ' / ') FROM collaboration.list_teacher_notes_v2('doc-a') $$),
  'Markova uz komentar.', 'another teacher of the same work reads only his own note, also on a shared thread');
SELECT is(pg_temp.ask(a.name, $$ SELECT count(*) FROM collaboration.list_teacher_notes_v2('doc-a') $$), 'ZD403: forbidden',
  a.name || ' reads no note on Ana''s document')
FROM (VALUES ('ana'), ('dora'), ('iva'), ('boris'), ('nina'), ('petra'), ('tomo'), ('lea')) AS a (name);
SELECT matches(pg_temp.ask('anon', $$ SELECT count(*) FROM collaboration.list_teacher_notes_v2('doc-a') $$), '^ZD401',
  'reading notes needs a session');
-- The old listing knows only the anchor: a note on a paragraph or a comment is
-- not in it, so it is never shown as a note on the whole work.
SELECT is(pg_temp.ask('vesna', $$ SELECT string_agg(body, ' / ' ORDER BY created_at, note_id) FROM collaboration.list_teacher_notes('doc-a') $$),
  'Cijeli rad. / Odabrani dio.', 'the old listing keeps the notes on the work and on a passage only');
-- The student's own listings carry nothing of a note.
SELECT is(pg_temp.ask('ana', $$ SELECT string_agg(body, ' / ' ORDER BY body) FROM collaboration.list_comments('doc-a') $$),
  'Objavljeni komentar.', 'Ana''s comment listing shows the published comment and nothing of the notes beside it');

-- 5. Removing a note with a place: the author alone, as any note.
SELECT is(pg_temp.ask('marko', $$ SELECT collaboration.delete_teacher_note({n_para}) $$), 'ZD403: forbidden',
  'another teacher cannot remove Vesna''s paragraph note');
SELECT is(pg_temp.ask('vesna', $$ SELECT collaboration.delete_teacher_note({n_draft})::text $$), '',
  'Vesna removes her note on her draft');
SELECT is((SELECT count(*) FROM collaboration.teacher_note WHERE id = pg_temp.id('n_draft')), 0::bigint, 'the removed note is gone');
-- A thread removed later leaves the note and its id, nothing of the comment.
SELECT is(pg_temp.ask('vesna', $$ SELECT collaboration.discard_comment_draft(c.comment_id)::text
            FROM collaboration.list_comment_drafts('doc-a') c WHERE c.thread_id = {thread_vesna_draft}::uuid $$), '',
  'Vesna discards her draft');
INSERT INTO ref SELECT 'n_draft2', pg_temp.ask('vesna', $$ SELECT note_id FROM collaboration.create_teacher_note_v2('doc-a', 'Nacrt više nema.', NULL, NULL, {thread_vesna_draft}::uuid) $$);
SELECT is((SELECT val FROM ref WHERE name = 'n_draft2'), 'ZD422: invalid input', 'a discarded draft is no longer a place for a note');

-- 6. The bound counts every place: 500 notes of one author on one document.
SET LOCAL ROLE ductus_identity;
INSERT INTO collaboration.teacher_note (institution_id, document_id, assignment_id, owner_id, author_id, paragraph_id, body)
SELECT pg_temp.id('fak_a'), 'doc-a', pg_temp.id('z1'), pg_temp.id('ana'), pg_temp.id('vesna'), pg_temp.id('para'), 'Bilješka ' || g
FROM generate_series(1, 499 - (SELECT count(*) FROM collaboration.teacher_note WHERE author_id = pg_temp.id('vesna'))) g;
RESET ROLE;
SELECT matches(pg_temp.ask('vesna', $$ SELECT note_id FROM collaboration.create_teacher_note_v2('doc-a', 'Petstota.', NULL, NULL, {thread_pub}::uuid) $$),
  '^[0-9a-f-]{36}$', 'the 500th note of an author on a document is written');
SELECT is(pg_temp.ask('vesna', $$ SELECT note_id FROM collaboration.create_teacher_note_v2('doc-a', 'Previše.', NULL, {para}::uuid, NULL) $$),
  'ZD422: invalid input', 'the 501st is refused, whatever its place');
SELECT is(pg_temp.ask('vesna', $$ SELECT note_id FROM collaboration.create_teacher_note('doc-a', 'Previše i ovako.') $$),
  'ZD422: invalid input', 'the old write counts the same notes');

-- 7. Nothing written in the evidence schema or the access log (D-266, D-130).
SELECT is(pg_temp.schema_print('evidence'), (SELECT evidence FROM print_before),
  'no note wrote anything in the evidence schema: the hash chain of the work is untouched');
SELECT is(pg_temp.schema_print('audit'), (SELECT audit FROM print_before),
  'reading and writing notes with a place leaves no row in the access log (PRODUCT §5 rule 17)');

-- 8. A teacher who leaves the course loses the notes at once.
UPDATE institution.course_member SET member_to = now()
 WHERE course_id = pg_temp.id('k1') AND user_id = pg_temp.id('vesna') AND member_to IS NULL;
SELECT is(pg_temp.ask('vesna', $$ SELECT count(*) FROM collaboration.list_teacher_notes_v2('doc-a') $$), 'ZD403: forbidden',
  'Vesna, no longer a teacher of K1, reads none of her notes');
SELECT is(pg_temp.ask('vesna', $$ SELECT note_id FROM collaboration.create_teacher_note_v2('doc-a', 'Tekst.', NULL, {para}::uuid, NULL) $$),
  'ZD403: forbidden', 'nor writes one');

-- 9. The notes with a place go with the document, through the retention role.
SET LOCAL ROLE ductus_retention;
SELECT collaboration.delete_teacher_notes('doc-a', pg_temp.id('fak_a'));
RESET ROLE;
SELECT is((SELECT count(*) FROM collaboration.teacher_note WHERE document_id = 'doc-a'), 0::bigint,
  'after the retention delete no note of the document is left, in any place');

SELECT * FROM finish();
ROLLBACK;
