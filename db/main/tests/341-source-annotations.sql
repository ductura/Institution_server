-- SRV-PDF-CITAC (20261222190000_source_annotation.sql): the annotations of a
-- student on the PDF of a source of the own work. Only the student of the
-- work reads and writes them (C-23); a mentor, another student and an
-- anonymous caller get the one refusal. Removing the source, by the student or
-- by the teacher who recommended it, removes its annotations. Fictional data.
BEGIN;
\ir fixtures/evidence-acceptance.inc
SET CONSTRAINTS institution.assignment_current_version_institution_fkey DEFERRED;
\ir fixtures/mentorship.inc
SET CONSTRAINTS institution.assignment_current_version_institution_fkey IMMEDIATE;
SELECT plan(40);

INSERT INTO ref VALUES ('source', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'),
                       ('other_source', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'),
                       ('recommended', 'cccccccc-cccc-4ccc-8ccc-cccccccccccc');
INSERT INTO ref SELECT 'work', pg_temp.ask('ana', $$ SELECT document_id FROM app.open_student_work({zm1}) $$);
SELECT matches((SELECT val FROM ref WHERE name = 'work'), '^[0-9a-f-]{36}$', 'student opens the mentored work');

CREATE FUNCTION pg_temp.source_record(p_id uuid) RETURNS jsonb
LANGUAGE sql AS $$
  SELECT jsonb_build_object('id', p_id, 'type', 'book', 'year', 2026,
    'title', 'Izmišljeni priručnik o kišnim vrtovima', 'place', 'Zagreb',
    'publisher', 'Naklada Zeleni oblak',
    'authors', '[{"kind":"organization","name":"Izmišljeno društvo za kišne vrtove"}]'::jsonb)
$$;

SELECT is(pg_temp.ask('ana', format($$ SELECT 'ok' FROM institution.save_work_source({zm1}, %L::jsonb) $$,
    pg_temp.source_record('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'))),
  'ok', 'student creates a fictional source');
SELECT is(pg_temp.ask('ana', format($$ SELECT 'ok' FROM institution.save_work_source({zm1}, %L::jsonb) $$,
    pg_temp.source_record('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'))),
  'ok', 'student creates a second source');
SELECT is(pg_temp.ask('ana', $$ SELECT institution.source_annotations({work}, {source}, 'GET', NULL, NULL)::text $$),
  '[]', 'a source starts without annotations');

INSERT INTO ref SELECT 'mark', pg_temp.ask('ana', $$
  SELECT institution.source_annotations({work}, {source}, 'POST', NULL,
    '{"page":12,"paragraph":3,"textStart":40,"textEnd":58,"quote":"Vrt upija kišu.","note":"Usporediti tlo."}')->>'id'
$$);
SELECT matches((SELECT val FROM ref WHERE name = 'mark'), '^[0-9a-f-]{36}$', 'student marks a passage');
SELECT is(pg_temp.ask('ana', $$ SELECT (institution.source_annotations({work}, {source}, 'GET', NULL, NULL)->0) - 'id' $$),
  '{"note": "Usporediti tlo.", "page": 12, "quote": "Vrt upija kišu.", "textEnd": 58, "paragraph": 3, "textStart": 40}',
  'student reads the annotation with its page, paragraph and range');

SELECT is(substr(pg_temp.ask(actor, $$
  SELECT institution.source_annotations({work}, {source}, 'GET', NULL, NULL)::text
$$), 1, 5), expected, description)
FROM (VALUES ('marko', 'ZD403', 'the mentor cannot read the annotations'),
             ('dora', 'ZD403', 'another student cannot read the annotations'),
             ('anon', 'ZD401', 'anonymous cannot read the annotations')) AS cases(actor, expected, description);
SELECT is(substr(pg_temp.ask('ana', $$ SELECT count(*)::text FROM institution.source_annotation $$), 1, 5),
  '42501', 'the application actor has no direct table read');
SELECT is(substr(pg_temp.ask('marko', $$
  SELECT institution.source_annotations({work}, {source}, 'PATCH', {mark}, '{"note":"Promjena"}')::text
$$), 1, 5), 'ZD403', 'the mentor cannot change the annotation');
SELECT is(substr(pg_temp.ask('marko', $$
  SELECT institution.source_annotations({work}, {source}, 'DELETE', {mark}, NULL)::text
$$), 1, 5), 'ZD403', 'the mentor cannot remove the annotation');
SELECT is(substr(pg_temp.ask('dora', $$
  SELECT institution.source_annotations({work}, {source}, 'POST', NULL, '{"page":1,"quote":"Tuđe."}')::text
$$), 1, 5), 'ZD403', 'another student cannot annotate the source');

SELECT is(pg_temp.ask('ana', $$
  SELECT institution.source_annotations({work}, {source}, 'PATCH', {mark}, '{"note":"Drugo tlo."}')->>'quote'
$$), 'Vrt upija kišu.', 'a change keeps the omitted fields');
SELECT is(pg_temp.ask('ana', $$
  SELECT (institution.source_annotations({work}, {source}, 'PATCH', {mark}, '{"paragraph":null}')->'paragraph')::text
$$), 'null', 'null clears the paragraph');
SELECT is(substr(pg_temp.ask('ana', $$
  SELECT institution.source_annotations({work}, {other_source}, 'PATCH', {mark}, '{"note":"x"}')::text
$$), 1, 5), 'ZD403', 'an annotation id does not reach under another source of the same student');

SELECT is(substr(pg_temp.ask('ana', format($$
  SELECT institution.source_annotations({work}, {source}, %L, {mark}, %L::jsonb)::text
$$, method, body)), 1, 5), 'ZD422', description)
FROM (VALUES
  ('PATCH', '{"quote":null}', 'the quote cannot be cleared'),
  ('PATCH', '{"page":null}', 'the page cannot be cleared'),
  ('PATCH', '{"textEnd":null}', 'the range keeps both ends'),
  ('POST', '{"page":1}', 'a new annotation needs the marked text'),
  ('POST', '{"quote":"Bez stranice."}', 'a new annotation needs the page'),
  ('POST', '{"page":0,"quote":"Nula."}', 'page zero is refused'),
  ('POST', '{"page":1.5,"quote":"Pola."}', 'a fractional page is refused'),
  ('POST', '{"page":"3","quote":"Niz."}', 'a page as a string is refused'),
  ('POST', '{"page":100001,"quote":"Previše."}', 'a page above the bound is refused'),
  ('POST', '{"page":1,"quote":" \t "}', 'a quote of only spaces is refused'),
  ('POST', '{"page":1,"quote":"Obrnuto.","textStart":9,"textEnd":9}', 'an empty range is refused'),
  ('POST', '{"page":1,"quote":"Studentica.","studentId":"x"}', 'an unknown field is refused'),
  ('POST', '[]', 'a body that is not an object is refused')
) AS cases(method, body, description);

SELECT is(pg_temp.ask('ana', $$
  SELECT institution.source_annotations({work}, {source}, 'POST', NULL, '{"page":2,"quote":"Ranija stranica."}')->>'page'
$$), '2', 'student marks a passage on an earlier page');
SELECT is(pg_temp.ask('ana', $$
  SELECT jsonb_path_query_array(institution.source_annotations({work}, {source}, 'GET', NULL, NULL), '$[*].page')::text
$$), '[2, 12]', 'annotations are listed in page order');
SELECT is(pg_temp.ask('ana', $$ SELECT institution.source_annotations({work}, {source}, 'DELETE', {mark}, NULL)::text $$),
  'null', 'student removes an annotation');
SELECT is(substr(pg_temp.ask('ana', $$
  SELECT institution.source_annotations({work}, {source}, 'DELETE', {mark}, NULL)::text
$$), 1, 5), 'ZD403', 'a removed annotation is not found again');

SELECT is(pg_temp.ask('ana', $$ SELECT institution.delete_work_source({zm1}, {source})::text $$),
  'true', 'student removes the annotated source');
SELECT is_empty($$ SELECT id FROM institution.source_annotation WHERE source_id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' $$,
  'removing a source removes its annotations');
SELECT is(substr(pg_temp.ask('ana', $$
  SELECT institution.source_annotations({work}, {source}, 'POST', NULL, '{"page":1,"quote":"Kasno."}')::text
$$), 1, 5), 'ZD403', 'a late write cannot annotate the removed source');

-- A source the mentor recommended belongs to the student's list: the student
-- annotates it, and the mentor's removal of it removes the annotations.
SELECT is(pg_temp.ask('marko', format($$
  SELECT 'ok' FROM institution.save_teacher_work_source({zm1}, {ana}, %L::jsonb, 'recommended')
$$, pg_temp.source_record('cccccccc-cccc-4ccc-8ccc-cccccccccccc'))), 'ok', 'the mentor recommends a source');
SELECT is(pg_temp.ask('ana', $$
  SELECT institution.source_annotations({work}, {recommended}, 'POST', NULL, '{"page":4,"quote":"Preporučeno."}')->>'page'
$$), '4', 'student annotates the recommended source');
SELECT is(pg_temp.ask('marko', $$ SELECT institution.delete_teacher_work_source({zm1}, {ana}, {recommended})::text $$),
  'true', 'the mentor removes the recommended source');
SELECT is_empty($$ SELECT id FROM institution.source_annotation WHERE source_id = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc' $$,
  'the mentor''s removal removes the student''s annotations');

SELECT * FROM finish();
ROLLBACK;
