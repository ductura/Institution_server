-- STUDIO-13-SRV ("Ductura Studio 60" functions 20, 25, 39, 40 and 42
-- "Mentorstvo", 20261225200000): the access matrix of the six tables and the
-- rules of the five channels. 20 preparation for a review (a teacher of the
-- work plans, its student reflects, a teacher asks for more practice or
-- confirms); 25 two mentors (teachers of the work only, the second one returns
-- or agrees, the student has no access); 40 reading notes by aspect (private
-- ones are read by their author alone); 42 follow-up of agreements (two
-- anchors, a revision against stale tabs); 39 the guide of a group (the marks
-- are the student's own). A stranger, an administrator, another institution
-- and a removed teacher never reach any of it; nothing touches the document,
-- its hash chain or the access log; the tables of a work go with the work.
-- Every person, document and text below is invented; the documents are those
-- of the shared fixture.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
SELECT no_plan();

-- Marko teaches K1 too, from before Ana's work, so a second teacher of the
-- same work acts in the same channels.
INSERT INTO institution.course_member (course_id, institution_id, user_id, role, member_from)
VALUES (pg_temp.id('k1'), pg_temp.id('fak_a'), pg_temp.id('marko'), 'teacher', now() - interval '1 day');

CREATE TEMP TABLE span (name text PRIMARY KEY, val jsonb NOT NULL);
GRANT SELECT ON span TO PUBLIC;
INSERT INTO span VALUES
  ('claim', '{"nodeId":"0f0e0d0c-0b0a-4000-8000-000000000001","quote":"120 studenata","prefix":"uzorak od ","suffix":" iz","startHint":10,"endHint":23}'),
  ('after', '{"nodeId":"0f0e0d0c-0b0a-4000-8000-000000000001","quote":"120 studenata triju godina","prefix":"uzorak od ","suffix":" iz","startHint":10,"endHint":37}'),
  ('table', '{"nodeId":"0f0e0d0c-0b0a-4000-8000-000000000002","quote":"Tablica 2 prikazuje odgovore","prefix":"","suffix":" po","startHint":0,"endHint":28}'),
  ('not_anchor', '{"nodeId":"x"}');
CREATE TEMP TABLE kept (name text PRIMARY KEY, val text NOT NULL);
GRANT SELECT ON kept TO PUBLIC;

CREATE FUNCTION pg_temp.span(p text) RETURNS text LANGUAGE sql AS $$ SELECT val::text FROM span WHERE name = p $$;
CREATE FUNCTION pg_temp.words(p_n integer, p_text text DEFAULT 'stavka') RETURNS text LANGUAGE sql AS $$
  SELECT coalesce(jsonb_agg(p_text || g)::text, '[]') FROM generate_series(1, p_n) g
$$;

-- 20: one step as an actor: 'round/step/revision', or the refusal.
CREATE FUNCTION pg_temp.prep(p_actor text, p_round integer, p_after integer, p_kind text,
  p_items text DEFAULT NULL, p_body text DEFAULT NULL, p_doc text DEFAULT 'doc-a') RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    $q$ SELECT round_no || '/' || step || '/' || revision FROM collaboration.act_in_work_prep(%L, %s, %s, %L, %L::jsonb, %L) $q$,
    p_doc, coalesce(p_round::text, 'NULL'), coalesce(p_after::text, 'NULL'), p_kind, p_items, p_body))
$$;
CREATE FUNCTION pg_temp.prep_seen(p_actor text, p_doc text DEFAULT 'doc-a') RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    $q$ SELECT coalesce(string_agg(round_no || '.' || step || ' ' || kind || CASE WHEN own THEN ' own' ELSE '' END, ' | '
                 ORDER BY round_no, step), '') FROM collaboration.read_work_prep(%L) $q$, p_doc))
$$;
-- 25
CREATE FUNCTION pg_temp.two(p_actor text, p_proposal integer, p_after integer, p_kind text,
  p_body text DEFAULT NULL, p_span text DEFAULT NULL, p_doc text DEFAULT 'doc-a') RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    $q$ SELECT proposal_no || '/' || step || '/' || revision FROM collaboration.act_in_two_mentors(%L, %s, %s, %L, %L, %L::jsonb) $q$,
    p_doc, coalesce(p_proposal::text, 'NULL'), coalesce(p_after::text, 'NULL'), p_kind, p_body,
    (SELECT val::text FROM span WHERE name = p_span)))
$$;
CREATE FUNCTION pg_temp.two_seen(p_actor text, p_doc text DEFAULT 'doc-a') RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    $q$ SELECT coalesce(string_agg(proposal_no || '.' || step || ' ' || kind || ' m' || mentor_no
                 || CASE WHEN own THEN ' own' ELSE '' END, ' | ' ORDER BY proposal_no, step), '')
          FROM collaboration.read_two_mentors(%L) $q$, p_doc))
$$;
-- 40
CREATE FUNCTION pg_temp.note_add(p_actor text, p_aspect text, p_vis text, p_body text, p_span text DEFAULT 'claim',
  p_doc text DEFAULT 'doc-a') RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format($q$ SELECT collaboration.add_reading_note(%L, %L, %L, %L, %L::jsonb)::text $q$,
    p_doc, p_aspect, p_vis, p_body, (SELECT val::text FROM span WHERE name = p_span)))
$$;
CREATE FUNCTION pg_temp.notes_seen(p_actor text, p_doc text DEFAULT 'doc-a') RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    $q$ SELECT coalesce(string_agg(body || ' ' || aspect || ' ' || visibility || CASE WHEN own THEN ' own' ELSE '' END, ' | ' ORDER BY body), '')
          FROM collaboration.list_reading_notes(%L) $q$, p_doc))
$$;
-- 42
CREATE FUNCTION pg_temp.agree_seen(p_actor text, p_doc text DEFAULT 'doc-a') RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    $q$ SELECT coalesce(string_agg(body || ' ' || state || ' r' || revision || CASE WHEN anchor_after IS NULL THEN ' open-after' ELSE ' after' END,
                 ' | ' ORDER BY body), '') FROM collaboration.list_work_agreements(%L) $q$, p_doc))
$$;
CREATE FUNCTION pg_temp.agree_new(p_actor text, p_body text, p_before text DEFAULT 'claim', p_after text DEFAULT NULL,
  p_doc text DEFAULT 'doc-a') RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format($q$ SELECT collaboration.create_work_agreement(%L, %L, %L::jsonb, %L::jsonb)::text $q$,
    p_doc, p_body, (SELECT val::text FROM span WHERE name = p_before), (SELECT val::text FROM span WHERE name = p_after)))
$$;
CREATE FUNCTION pg_temp.agree_id(p_body text) RETURNS text LANGUAGE sql AS $$
  SELECT id::text FROM collaboration.work_agreement WHERE body = p_body AND document_id = 'doc-a'
$$;
CREATE FUNCTION pg_temp.agree_set(p_actor text, p_body text, p_revision integer, p_state text, p_span text DEFAULT NULL,
  p_doc text DEFAULT 'doc-a') RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format($q$ SELECT collaboration.update_work_agreement(%L, %L::uuid, %s, %L, %L::jsonb)::text $q$,
    p_doc, pg_temp.agree_id(p_body), coalesce(p_revision::text, 'NULL'), p_state, (SELECT val::text FROM span WHERE name = p_span)))
$$;
CREATE FUNCTION pg_temp.agree_done(p_actor text, p_body text, p_revision integer, p_doc text DEFAULT 'doc-a') RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format($q$ SELECT collaboration.complete_work_agreement(%L, %L::uuid, %s)::text $q$,
    p_doc, pg_temp.agree_id(p_body), p_revision))
$$;
-- 39
CREATE FUNCTION pg_temp.guide_new(p_actor text, p_assignment text, p_title text, p_group text, p_intro text, p_steps text)
RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format($q$ SELECT collaboration.publish_group_guide({%s}::uuid, %L, %L, %L, %L::jsonb)::text $q$,
    p_assignment, p_title, p_group, p_intro, p_steps))
$$;
CREATE FUNCTION pg_temp.guides_seen(p_fn text, p_actor text, p_assignment text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, CASE p_fn
    WHEN 'teacher' THEN format(
      $q$ SELECT coalesce(string_agg(title || ' / ' || group_name || ' / ' || jsonb_array_length(steps) || ' ' || withdrawn::text,
                   ' | ' ORDER BY title), '') FROM collaboration.list_group_guides_teacher({%s}) $q$, p_assignment)
    ELSE format(
      $q$ SELECT coalesce(string_agg(title || ' / ' || group_name || ' / ' || jsonb_array_length(steps) || ' ' || done::text,
                   ' | ' ORDER BY title), '') FROM collaboration.list_group_guides_student({%s}) $q$, p_assignment) END)
$$;
CREATE FUNCTION pg_temp.guide_id(p_title text) RETURNS text LANGUAGE sql AS $$
  SELECT id::text FROM collaboration.group_guide WHERE title = p_title
$$;
CREATE FUNCTION pg_temp.guide_withdraw(p_actor text, p_assignment text, p_title text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format($q$ SELECT collaboration.withdraw_group_guide({%s}, %L::uuid)::text $q$,
    p_assignment, coalesce(pg_temp.guide_id(p_title), '00000000-0000-4000-8000-00000000dead')))
$$;
CREATE FUNCTION pg_temp.guide_mark(p_actor text, p_assignment text, p_title text, p_step integer, p_done boolean)
RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format($q$ SELECT collaboration.mark_group_guide_step({%s}, %L::uuid, %s, %L)::text $q$,
    p_assignment, coalesce(pg_temp.guide_id(p_title), '00000000-0000-4000-8000-00000000dead'),
    coalesce(p_step::text, 'NULL'), p_done))
$$;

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

-- 1. Catalogue: owner, forced RLS, one owner policy, no direct privilege.
CREATE TEMP TABLE tbl (name text PRIMARY KEY);
INSERT INTO tbl VALUES ('work_prep_event'), ('two_mentor_event'), ('reading_note'), ('work_agreement'),
  ('group_guide'), ('group_guide_mark');
SELECT ok((SELECT relowner = 'ductus_identity'::regrole AND relrowsecurity AND relforcerowsecurity
             FROM pg_class WHERE oid = ('collaboration.' || t.name)::regclass),
  t.name || ': the identity role owns the table and RLS is forced on it')
FROM tbl t ORDER BY t.name;
SELECT bag_eq(
  format($$ SELECT policyname::text, roles::text, cmd FROM pg_policies
             WHERE schemaname = 'collaboration' AND tablename = %L $$, t.name),
  format($$ VALUES (%L, '{ductus_identity}', 'ALL') $$, t.name || '_owner'),
  t.name || ': the table has one policy, for its owner alone')
FROM tbl t ORDER BY t.name;
SELECT is_empty(
  format($$ SELECT r || ' ' || p FROM unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER']) AS p
            CROSS JOIN unnest(ARRAY['ductus_app', 'ductus_worker', 'ductus_retention', 'ductus_auth', 'ductus_evidence', 'ductus_test_stranger']) AS r
            WHERE has_table_privilege(r, 'collaboration.%s', p) $$, t.name),
  t.name || ': no runtime role reads or writes a row directly')
FROM tbl t ORDER BY t.name;
CREATE TEMP TABLE fn (sig text PRIMARY KEY, app boolean NOT NULL);
INSERT INTO fn VALUES
  ('collaboration.read_work_prep(text)', true),
  ('collaboration.act_in_work_prep(text,integer,integer,text,jsonb,text)', true),
  ('collaboration.read_two_mentors(text)', true),
  ('collaboration.act_in_two_mentors(text,integer,integer,text,text,jsonb)', true),
  ('collaboration.list_reading_notes(text)', true),
  ('collaboration.add_reading_note(text,text,text,text,jsonb)', true),
  ('collaboration.set_reading_note_visibility(text,uuid,text)', true),
  ('collaboration.withdraw_reading_note(text,uuid)', true),
  ('collaboration.list_work_agreements(text)', true),
  ('collaboration.create_work_agreement(text,text,jsonb,jsonb)', true),
  ('collaboration.update_work_agreement(text,uuid,integer,text,jsonb)', true),
  ('collaboration.complete_work_agreement(text,uuid,integer)', true),
  ('collaboration.list_group_guides_teacher(uuid)', true),
  ('collaboration.publish_group_guide(uuid,text,text,text,jsonb)', true),
  ('collaboration.withdraw_group_guide(uuid,uuid)', true),
  ('collaboration.list_group_guides_student(uuid)', true),
  ('collaboration.mark_group_guide_step(uuid,uuid,integer,boolean)', true),
  ('collaboration.delete_work_prep(text,uuid)', false),
  ('collaboration.delete_two_mentors(text,uuid)', false),
  ('collaboration.delete_reading_notes(text,uuid)', false),
  ('collaboration.delete_work_agreements(text,uuid)', false);
SELECT is_empty(
  $$ SELECT p.oid::regprocedure::text FROM fn JOIN pg_proc p ON p.oid = fn.sig::regprocedure
      WHERE NOT p.prosecdef OR p.proowner <> 'ductus_identity'::regrole OR NOT 'search_path=""' = ANY (p.proconfig) $$,
  'the 21 functions are SECURITY DEFINER functions of the identity role with an empty search_path');
SELECT bag_eq(
  $$ SELECT r || ' ' || fn.sig FROM fn
      CROSS JOIN unnest(ARRAY['ductus_app', 'ductus_worker', 'ductus_retention', 'ductus_auth', 'ductus_evidence', 'ductus_test_stranger', 'public']) AS r
      WHERE has_function_privilege(r, fn.sig, 'EXECUTE') $$,
  $$ SELECT 'ductus_app ' || sig FROM fn WHERE app UNION ALL SELECT 'ductus_retention ' || sig FROM fn WHERE NOT app $$,
  'the web role reads and acts, the retention role alone deletes the rows of a document');
SELECT ok(NOT has_schema_privilege('ductus_identity', 'collaboration', 'CREATE'),
  'after the migration the identity role keeps no CREATE on the schema');
SELECT is(pg_get_function_result('collaboration.read_two_mentors(text)'::regprocedure),
  'TABLE(proposal_no integer, step integer, kind text, body text, anchor jsonb, own boolean, mentor_no integer)',
  'two mentors: the reading names no person and gives no time, only own and the ordinal of the mentor');
SELECT is(pg_get_function_result('collaboration.list_group_guides_teacher(uuid)'::regprocedure),
  'TABLE(id uuid, title text, group_name text, intro text, steps jsonb, withdrawn boolean)',
  'group guide: the teacher''s reading carries no mark of any student, not even a count');
SELECT is(pg_get_function_result('collaboration.list_reading_notes(text)'::regprocedure),
  'TABLE(id uuid, aspect text, visibility text, body text, anchor jsonb, own boolean)',
  'reading notes: the reading names no author and gives no time');

-- 2. Function 20: preparation for a review.
SELECT is(pg_temp.prep_seen('ana'), '', 'before a round the student of the work reads an empty channel');
SELECT is(pg_temp.prep('ana', 1, 0, 'plan', pg_temp.words(2)), 'ZD403: forbidden', 'the student does not plan');
SELECT is(pg_temp.prep(a.name, 1, 0, 'plan', pg_temp.words(2)), 'ZD403: forbidden',
  a.name || ' cannot plan a preparation for Ana''s document')
FROM (VALUES ('dora'), ('iva'), ('boris'), ('nina'), ('petra'), ('tomo'), ('lea')) AS a (name);
SELECT is(pg_temp.prep('vesna', 1, 0, 'plan', pg_temp.words(2), NULL, 'doc-nema'), 'ZD403: forbidden',
  'a missing document reads as a forbidden one');
SELECT is(pg_temp.prep('vesna', 1, 0, 'plan', pg_temp.words(2), NULL, 'doc-b'), 'ZD403: forbidden',
  'a work of another institution reads as a forbidden one');
SELECT matches(pg_temp.ask(t.name, $$ SELECT round_no::text FROM collaboration.act_in_work_prep('doc-a', 1, 0, 'plan', '["a"]'::jsonb, NULL) $$), '^ZD401',
  'planning with session ' || t.name || ' is not signed in')
FROM (VALUES ('anon'), ('expired'), ('closed'), ('unknown')) AS t (name);
SELECT is(pg_temp.prep('vesna', i.round, i.after, i.kind, i.items, i.body), 'ZD422: invalid input',
  'a plan ' || i.why || ' is refused')
FROM (VALUES (1, 0, 'plan', NULL, NULL, 'without items'),
             (1, 0, 'plan', '[]', NULL, 'with no item'),
             (1, 0, 'plan', pg_temp.words(11), NULL, 'with eleven items'),
             (1, 0, 'plan', '[" "]', NULL, 'with an item of blanks only'),
             (1, 0, 'plan', jsonb_build_array(repeat('a', 201))::text, NULL, 'with an item over 200 characters'),
             (1, 0, 'plan', '[1]', NULL, 'with an item that is not text'),
             (1, 0, 'plan', '{"a":"b"}', NULL, 'with items that are not a list'),
             (1, 0, 'plan', jsonb_build_array(E'a\u202Eb')::text, NULL, 'with a bidirectional override'),
             (1, 0, 'plan', jsonb_build_array(E'a\nb')::text, NULL, 'with a line break in an item'),
             (1, 0, 'plan', pg_temp.words(2), 'Tekst.', 'with a body'),
             (1, 1, 'plan', pg_temp.words(2), NULL, 'after a step'),
             (0, 0, 'plan', pg_temp.words(2), NULL, 'as round 0'),
             (11, 0, 'plan', pg_temp.words(2), NULL, 'as round 11'),
             (NULL, 0, 'plan', pg_temp.words(2), NULL, 'without a round'),
             (1, 0, 'grade', pg_temp.words(2), NULL, 'of an unknown kind'))
  AS i (round, after, kind, items, body, why);
SELECT is(pg_temp.prep('ana', 1, 0, 'plan', '[]'), 'ZD403: forbidden',
  'the relation is decided before the input: the student learns nothing from a bad plan');
SELECT is(pg_temp.prep('vesna', 2, 0, 'plan', pg_temp.words(2)), 'ZD409: conflict', 'the first round is round 1');
SELECT is(pg_temp.prep('vesna', 1, 0, 'plan', '["Ponoviti metodu","Pripremiti odgovor o uzorku"]'), '1/1/1',
  'the teacher of K1 plans round 1 with two items');
SELECT is(pg_temp.prep('marko', 1, 0, 'plan', pg_temp.words(2)), 'ZD409: conflict', 'a second tab cannot plan round 1 again');
SELECT is(pg_temp.prep('vesna', 2, 0, 'plan', pg_temp.words(2)), 'ZD409: conflict', 'no new round while round 1 is open');
SELECT row_eq(
  $$ SELECT institution_id, document_id, assignment_id, owner_id, author_id, items = '["Ponoviti metodu","Pripremiti odgovor o uzorku"]'::jsonb
      FROM collaboration.work_prep_event WHERE document_id = 'doc-a' AND round_no = 1 AND step = 1 $$,
  ROW(pg_temp.id('fak_a'), 'doc-a'::text, pg_temp.id('z1'), pg_temp.id('ana'), pg_temp.id('vesna'), true),
  'the step takes its scope from the document and its author from the session');
SELECT is(pg_temp.prep('vesna', 1, 1, 'reflect', NULL, 'Osvrt.'), 'ZD403: forbidden', 'a teacher does not reflect for the student');
SELECT is(pg_temp.prep(a.name, 1, 1, 'reflect', NULL, 'Osvrt.'), 'ZD403: forbidden',
  a.name || ' cannot reflect on Ana''s preparation')
FROM (VALUES ('dora'), ('iva'), ('boris'), ('nina'), ('petra'), ('tomo'), ('lea')) AS a (name);
SELECT is(pg_temp.prep('ana', 1, 1, 'reflect', i.items, i.body), 'ZD422: invalid input',
  'a reflection ' || i.why || ' is refused')
FROM (VALUES (NULL, NULL, 'without a text'), (NULL, '   ', 'of blanks only'), (NULL, repeat('a', 2001), 'over 2000 characters'),
             ('["a"]', 'Osvrt.', 'with items')) AS i (items, body, why);
SELECT is(pg_temp.prep('ana', 1, 1, 'plan', pg_temp.words(1)), 'ZD403: forbidden', 'the student does not plan');
SELECT is(pg_temp.prep('ana', 1, 1, 'confirm'), 'ZD403: forbidden', 'the student does not confirm');
SELECT is(pg_temp.prep('ana', 1, 2, 'reflect', NULL, 'Osvrt.'), 'ZD409: conflict', 'a reflection on a step that is not the last one is stale');
SELECT is(pg_temp.prep('ana', 2, 1, 'reflect', NULL, 'Osvrt.'), 'ZD409: conflict', 'a reflection on a round that does not exist is refused');
SELECT is(pg_temp.prep('ana', 1, 1, 'reflect', NULL, 'Ponovila sam metodu; uzorak je prigodan.'), '1/2/2', 'Ana reflects');
SELECT is(pg_temp.prep('ana', 1, 1, 'reflect', NULL, 'Još jednom.'), 'ZD409: conflict', 'a second reflection from a second tab is refused');
SELECT is(pg_temp.prep('ana', 1, 2, 'reflect', NULL, 'Još jednom.'), 'ZD409: conflict', 'a reflection does not follow a reflection');
SELECT is(pg_temp.prep('marko', 1, 2, 'extra', NULL, NULL), 'ZD422: invalid input', 'more practice names what to practise');
SELECT is(pg_temp.prep('marko', 1, 2, 'extra', NULL, 'Napišite odlomak o ograničenjima uzorka.'), '1/3/3',
  'a second teacher of the work asks for more practice');
SELECT is(pg_temp.prep('vesna', 1, 3, 'extra', NULL, 'Još.'), 'ZD409: conflict', 'more practice does not follow more practice');
SELECT is(pg_temp.prep('ana', 1, 3, 'reflect', NULL, 'Napisala sam odlomak.'), '1/4/4', 'Ana reflects on the further practice');
SELECT is(pg_temp.prep('vesna', 1, 4, 'confirm', NULL, ' '), 'ZD422: invalid input', 'a confirmation with words of blanks only is refused');
SELECT is(pg_temp.prep('vesna', 1, 3, 'confirm'), 'ZD409: conflict', 'a confirmation from a stale tab is refused');
SELECT is(pg_temp.prep('vesna', 1, 4, 'confirm', NULL, 'Spremna si.'), '1/5/5', 'the teacher confirms readiness with a word');
SELECT is(pg_temp.prep(i.actor, 1, 5, i.kind, NULL, i.body), 'ZD409: conflict',
  'after the confirmation a ' || i.kind || ' in round 1 is refused')
FROM (VALUES ('ana', 'reflect', 'Još.'), ('vesna', 'extra', 'Još.'), ('vesna', 'confirm', NULL)) AS i (actor, kind, body);
SELECT is(pg_temp.prep('vesna', 2, 0, 'plan', '["Drugi krug"]'), '2/1/6', 'a new round opens once the last one is confirmed');
SELECT is(pg_temp.prep('vesna', 2, 0, 'confirm'), 'ZD422: invalid input', 'a confirmation comes after a step, never as the first');
SELECT is(pg_temp.prep('marko', 2, 1, 'confirm'), '2/2/7', 'a teacher confirms before the student reflected: reflecting is optional');
SELECT is(pg_temp.prep_seen('ana'),
  '1.1 plan | 1.2 reflect own | 1.3 extra | 1.4 reflect own | 1.5 confirm | 2.1 plan | 2.2 confirm',
  'Ana reads every step and her own reflections');
SELECT is(pg_temp.prep_seen('vesna'),
  '1.1 plan own | 1.2 reflect | 1.3 extra | 1.4 reflect | 1.5 confirm own | 2.1 plan own | 2.2 confirm',
  'Vesna reads the same steps');
SELECT is(pg_temp.ask('ana', $$ SELECT items::text FROM collaboration.read_work_prep('doc-a') WHERE step = 1 AND round_no = 1 $$),
  '["Ponoviti metodu", "Pripremiti odgovor o uzorku"]', 'the student reads the items the teacher chose');
SELECT is(pg_temp.prep_seen(a.name), 'ZD403: forbidden', a.name || ' reads nothing of Ana''s preparation')
FROM (VALUES ('dora'), ('iva'), ('boris'), ('nina'), ('petra'), ('tomo'), ('lea')) AS a (name);
SELECT matches(pg_temp.prep_seen('anon'), '^ZD401', 'reading the preparation needs a session');
SELECT is(pg_temp.prep_seen('vesna', 'doc-b'), 'ZD403: forbidden', 'a teacher reads nothing of a work of another institution');
SELECT is(pg_temp.prep_seen('petra', 'doc-b'), '', 'the teacher of the other institution reads her own work''s empty channel');
-- Bounds: the last step of a round is kept for the confirmation, at most 10 rounds.
SET LOCAL ROLE ductus_identity;
INSERT INTO collaboration.work_prep_event (institution_id, document_id, assignment_id, owner_id, author_id, round_no, step, kind, items, body)
SELECT pg_temp.id('fak_a'), 'doc-a', pg_temp.id('z1'), pg_temp.id('ana'),
       CASE WHEN s % 2 = 0 THEN pg_temp.id('ana') ELSE pg_temp.id('vesna') END, 3, s,
       CASE WHEN s = 1 THEN 'plan' WHEN s % 2 = 0 THEN 'reflect' ELSE 'extra' END,
       CASE WHEN s = 1 THEN '["Treći krug"]'::jsonb END, CASE WHEN s > 1 THEN 'Korak ' || s END
FROM generate_series(1, 29) s;
RESET ROLE;
SELECT is(pg_temp.prep('ana', 3, 29, 'reflect', NULL, 'Još.'), 'ZD422: invalid input', 'the last step of a round is kept for the confirmation: no reflection at step 30');
SELECT is(pg_temp.prep('vesna', 3, 29, 'extra', NULL, 'Još.'), 'ZD409: conflict', 'and more practice does not follow more practice');
SELECT is(pg_temp.prep('vesna', 3, 29, 'confirm'), '3/30/' || (SELECT count(*) + 1 FROM collaboration.work_prep_event WHERE document_id = 'doc-a'),
  'but the round can still be confirmed at step 30');
SET LOCAL ROLE ductus_identity;
INSERT INTO collaboration.work_prep_event (institution_id, document_id, assignment_id, owner_id, author_id, round_no, step, kind, items)
SELECT pg_temp.id('fak_a'), 'doc-a', pg_temp.id('z1'), pg_temp.id('ana'), pg_temp.id('vesna'), r, s,
       CASE s WHEN 1 THEN 'plan' ELSE 'confirm' END, CASE s WHEN 1 THEN '["Krug"]'::jsonb END
FROM generate_series(4, 10) r CROSS JOIN generate_series(1, 2) s;
RESET ROLE;
SELECT is(pg_temp.prep('vesna', 11, 0, 'plan', '["Jedanaesti"]'), 'ZD422: invalid input', 'an eleventh round of a work is refused');

-- 3. Function 25: two mentors, the teachers of the work only.
SELECT is(pg_temp.two_seen('vesna'), '', 'before a proposal the teacher reads an empty channel');
SELECT is(pg_temp.two_seen('marko'), '', 'and so does the second teacher');
SELECT is(pg_temp.two_seen(a.name), 'ZD403: forbidden', a.name || ' reads nothing of the two mentors of Ana''s work')
FROM (VALUES ('ana'), ('dora'), ('iva'), ('boris'), ('nina'), ('petra'), ('tomo'), ('lea')) AS a (name);
SELECT is(pg_temp.two(a.name, 1, 0, 'propose', 'Prijedlog.', 'claim'), 'ZD403: forbidden',
  a.name || ' cannot propose on Ana''s work (the student has no access at all)')
FROM (VALUES ('ana'), ('dora'), ('iva'), ('boris'), ('nina'), ('petra'), ('tomo'), ('lea')) AS a (name);
SELECT is(pg_temp.two('vesna', 1, 0, 'propose', 'Prijedlog.', 'claim', 'doc-nema'), 'ZD403: forbidden', 'a missing document is a forbidden one');
SELECT is(pg_temp.two('vesna', 1, 0, 'propose', 'Prijedlog.', 'claim', 'doc-b'), 'ZD403: forbidden', 'a work of another institution is a forbidden one');
SELECT is(pg_temp.two_seen('vesna', 'doc-b'), 'ZD403: forbidden', 'and reads as one');
SELECT matches(pg_temp.ask(t.name, $$ SELECT proposal_no::text FROM collaboration.act_in_two_mentors('doc-a', 1, 0, 'propose', 'Tekst.', NULL) $$), '^ZD401',
  'proposing with session ' || t.name || ' is not signed in')
FROM (VALUES ('anon'), ('expired'), ('closed'), ('unknown')) AS t (name);
SELECT is(pg_temp.two('vesna', i.proposal, i.after, i.kind, i.body, i.span), 'ZD422: invalid input',
  'a step ' || i.why || ' is refused')
FROM (VALUES (1, 0, 'propose', NULL, NULL, 'without a text'), (1, 0, 'propose', '  ', NULL, 'of blanks only'),
             (1, 0, 'propose', repeat('a', 2001), NULL, 'over 2000 characters'),
             (1, 0, 'propose', 'Tekst.', 'not_anchor', 'with an anchor that is not one'),
             (1, 1, 'propose', 'Tekst.', NULL, 'after a step'), (0, 0, 'propose', 'Tekst.', NULL, 'as proposal 0'),
             (21, 0, 'propose', 'Tekst.', NULL, 'as proposal 21'), (NULL, 0, 'propose', 'Tekst.', NULL, 'without a number'),
             (1, 0, 'grade', 'Tekst.', NULL, 'of an unknown kind'), (1, 0, 'return', 'Tekst.', NULL, 'as a return before any proposal'),
             (1, 0, 'agree', NULL, NULL, 'as an agreement before any proposal'))
  AS i (proposal, after, kind, body, span, why);
SELECT is(pg_temp.two('vesna', 2, 0, 'propose', 'Prijedlog.', 'claim'), 'ZD409: conflict', 'the first proposal is proposal 1');
SELECT is(pg_temp.two('vesna', 1, 1, 'return', 'Napomena.'), 'ZD409: conflict', 'a return of a proposal that does not exist is refused');
SELECT is(pg_temp.two('vesna', 1, 0, 'propose', 'Predlažem da se uzorak opiše pobliže.', 'claim'), '1/1/1', 'a teacher proposes with an anchor');
SELECT is(pg_temp.two('marko', 1, 0, 'propose', 'Drugo.', 'claim'), 'ZD409: conflict', 'proposal 1 cannot be proposed again');
SELECT is(pg_temp.two('vesna', 1, 1, 'return', 'Vraćam sam sebi.'), 'ZD409: conflict', 'the proposer does not return her own proposal');
SELECT is(pg_temp.two('vesna', 1, 1, 'agree'), 'ZD409: conflict', 'the proposer does not agree to her own proposal');
SELECT is(pg_temp.two('marko', 1, 1, 'revise', 'Preradba.'), 'ZD409: conflict', 'only the proposer revises, and only a return');
SELECT is(pg_temp.two('marko', 1, 1, 'return', NULL), 'ZD422: invalid input', 'a return needs a note');
SELECT is(pg_temp.two('marko', 1, 1, 'return', 'Napomena.', 'claim'), 'ZD422: invalid input', 'a return carries no anchor');
SELECT is(pg_temp.two('marko', 1, 0, 'return', 'Napomena.'), 'ZD422: invalid input', 'a return comes after a step');
SELECT is(pg_temp.two('marko', 1, 1, 'return', 'Dorada: navedite i način odabira.'), '1/2/2', 'the second teacher returns it with a note');
SELECT is(pg_temp.two('marko', 1, 2, 'return', 'Još.'), 'ZD409: conflict', 'a return does not follow a return');
SELECT is(pg_temp.two('marko', 1, 2, 'agree'), 'ZD409: conflict', 'an agreement does not follow a return');
SELECT is(pg_temp.two('vesna', 1, 1, 'revise', 'Preradba.'), 'ZD409: conflict', 'a revision from a stale tab is refused');
SELECT is(pg_temp.two('vesna', 1, 2, 'revise', 'Uzorak je prigodan, 120 studenata triju godina.', 'after'), '1/3/3', 'the proposer revises with a new anchor');
SELECT is(pg_temp.two('vesna', 1, 3, 'revise', 'Još.'), 'ZD409: conflict', 'a revision does not follow a revision');
SELECT is(pg_temp.two('marko', 1, 2, 'agree'), 'ZD409: conflict', 'an agreement to a stale step is refused');
SELECT is(pg_temp.two('marko', 1, 3, 'agree'), '1/4/4', 'the second teacher agrees');
SELECT is(pg_temp.two(i.actor, 1, 4, i.kind, i.body), 'ZD409: conflict',
  'after the agreement a ' || i.kind || ' of proposal 1 is refused')
FROM (VALUES ('marko', 'return', 'Još.'), ('vesna', 'revise', 'Još.'), ('marko', 'agree', NULL)) AS i (actor, kind, body);
SELECT is(pg_temp.two('marko', 2, 0, 'propose', 'Moj prijedlog o tablici.', 'table'), '2/1/5', 'the second teacher proposes another one');
SELECT is(pg_temp.two('vesna', 2, 1, 'agree', 'Slažem se.'), '2/2/6', 'the first teacher agrees with a word');
SELECT is(pg_temp.two_seen('vesna'),
  '1.1 propose m1 own | 1.2 return m2 | 1.3 revise m1 own | 1.4 agree m2 | 2.1 propose m2 | 2.2 agree m1 own',
  'Vesna reads every proposal, with her own steps and the ordinal of each mentor');
SELECT is(pg_temp.two_seen('marko'),
  '1.1 propose m1 | 1.2 return m2 own | 1.3 revise m1 | 1.4 agree m2 own | 2.1 propose m2 own | 2.2 agree m1',
  'Marko reads the same steps from his side');
SELECT is(pg_temp.ask('marko', $$ SELECT (anchor = (SELECT val FROM span WHERE name = 'after'))::text FROM collaboration.read_two_mentors('doc-a') WHERE proposal_no = 1 AND step = 3 $$),
  'true', 'the anchor of a revision reads back as sent');
-- Bounds: 50 returns of a proposal, 20 proposals of a work.
SET LOCAL ROLE ductus_identity;
INSERT INTO collaboration.two_mentor_event (institution_id, document_id, assignment_id, owner_id, author_id, proposal_no, step, kind, body)
SELECT pg_temp.id('fak_a'), 'doc-a', pg_temp.id('z1'), pg_temp.id('ana'),
       CASE WHEN s % 2 = 0 THEN pg_temp.id('vesna') ELSE pg_temp.id('marko') END, 3, s,
       CASE WHEN s = 1 THEN 'propose' WHEN s % 2 = 0 THEN 'return' ELSE 'revise' END, 'Korak ' || s
FROM generate_series(1, 100) s;
RESET ROLE;
SELECT is(pg_temp.two('marko', 3, 100, 'revise', 'Zadnja preradba.'), '3/101/' || (SELECT count(*) + 1 FROM collaboration.two_mentor_event WHERE document_id = 'doc-a'),
  'the proposer revises after the fiftieth return');
SELECT is(pg_temp.two('vesna', 3, 101, 'return', 'Pedeset prvo.'), 'ZD422: invalid input', 'a fifty-first return of a proposal is refused');
SELECT matches(pg_temp.two('vesna', 3, 101, 'agree'), '^3/102/', 'but the proposal can still be agreed to');
SET LOCAL ROLE ductus_identity;
INSERT INTO collaboration.two_mentor_event (institution_id, document_id, assignment_id, owner_id, author_id, proposal_no, step, kind, body)
SELECT pg_temp.id('fak_a'), 'doc-a', pg_temp.id('z1'), pg_temp.id('ana'), pg_temp.id('vesna'), n, 1, 'propose', 'Prijedlog ' || n
FROM generate_series(4, 20) n;
RESET ROLE;
SELECT is(pg_temp.two('vesna', 21, 0, 'propose', 'Dvadeset prvi.'), 'ZD422: invalid input', 'a twenty-first proposal of a work is refused');

-- 4. Function 40: reading notes by aspect, private ones for their author alone.
SELECT is(pg_temp.notes_seen('ana'), '', 'before any note the student reads none');
INSERT INTO kept VALUES ('v_priv', pg_temp.note_add('vesna', 'methodology', 'private', 'v-privatna', 'claim'));
INSERT INTO kept VALUES ('v_shared', pg_temp.note_add('vesna', 'argument', 'shared', 'v-zajednicka', 'table'));
INSERT INTO kept VALUES ('m_priv', pg_temp.note_add('marko', 'structure', 'private', 'm-privatna', 'claim'));
INSERT INTO kept VALUES ('m_shared', pg_temp.note_add('marko', 'literature', 'shared', 'm-zajednicka', 'table'));
SELECT matches(val, '^[0-9a-f-]{36}$', name || ' is a note id') FROM kept ORDER BY name;
SELECT is(pg_temp.notes_seen('vesna'),
  'm-zajednicka literature shared | v-privatna methodology private own | v-zajednicka argument shared own',
  'Vesna reads her own notes and the shared ones, never Marko''s private note');
SELECT is(pg_temp.notes_seen('marko'),
  'm-privatna structure private own | m-zajednicka literature shared own | v-zajednicka argument shared',
  'Marko reads his own notes and the shared ones, never Vesna''s private note');
SELECT is(pg_temp.notes_seen('ana'), 'm-zajednicka literature shared | v-zajednicka argument shared',
  'the student reads the shared notes only, and owns none');
SELECT is(pg_temp.notes_seen(a.name), 'ZD403: forbidden', a.name || ' reads no note of Ana''s work')
FROM (VALUES ('dora'), ('iva'), ('boris'), ('nina'), ('petra'), ('tomo'), ('lea')) AS a (name);
SELECT matches(pg_temp.notes_seen('anon'), '^ZD401', 'reading notes needs a session');
SELECT is(pg_temp.notes_seen('petra'), 'ZD403: forbidden', 'a teacher of another institution reads nothing of a work of K1');
SELECT is(pg_temp.note_add('ana', 'methodology', 'shared', 'Student.'), 'ZD403: forbidden', 'the student writes no note');
SELECT is(pg_temp.note_add(a.name, 'methodology', 'shared', 'Tuđe.'), 'ZD403: forbidden', a.name || ' writes no note on Ana''s work')
FROM (VALUES ('dora'), ('iva'), ('boris'), ('nina'), ('petra'), ('tomo'), ('lea')) AS a (name);
SELECT is(pg_temp.note_add('vesna', 'methodology', 'shared', 'Tuđe.', 'claim', 'doc-b'), 'ZD403: forbidden', 'nor on a work of another institution');
SELECT is(pg_temp.note_add('vesna', i.aspect, i.vis, i.body, i.span), 'ZD422: invalid input', 'a note ' || i.why || ' is refused')
FROM (VALUES ('style', 'shared', 'Tekst.', 'claim', 'with an aspect outside the list'),
             ('argument', 'public', 'Tekst.', 'claim', 'with a visibility outside the list'),
             ('argument', 'shared', '  ', 'claim', 'of blanks only'), ('argument', 'shared', repeat('a', 2001), 'claim', 'over 2000 characters'),
             ('argument', 'shared', 'Tekst.', 'not_anchor', 'with an anchor that is not one'),
             ('argument', NULL, 'Tekst.', 'claim', 'without a visibility'), (NULL, 'shared', 'Tekst.', 'claim', 'without an aspect'))
  AS i (aspect, vis, body, span, why);
SELECT is(pg_temp.ask('vesna', format($$ SELECT collaboration.add_reading_note('doc-a', 'argument', 'shared', 'Bez sidra.', NULL)::text $$)),
  'ZD422: invalid input', 'a note without an anchor is refused');
SELECT is(pg_temp.ask('marko', format($$ SELECT collaboration.set_reading_note_visibility('doc-a', %L::uuid, 'shared')::text $$, (SELECT val FROM kept WHERE name = 'v_priv'))),
  'ZD403: forbidden', 'a teacher cannot publish another teacher''s private note');
SELECT is(pg_temp.ask('marko', format($$ SELECT collaboration.withdraw_reading_note('doc-a', %L::uuid)::text $$, (SELECT val FROM kept WHERE name = 'v_shared'))),
  'ZD403: forbidden', 'a teacher cannot withdraw another teacher''s shared note');
SELECT is(pg_temp.ask('ana', format($$ SELECT collaboration.withdraw_reading_note('doc-a', %L::uuid)::text $$, (SELECT val FROM kept WHERE name = 'v_shared'))),
  'ZD403: forbidden', 'the student cannot withdraw a shared note');
SELECT is(pg_temp.ask('ana', format($$ SELECT collaboration.set_reading_note_visibility('doc-a', %L::uuid, 'private')::text $$, (SELECT val FROM kept WHERE name = 'v_shared'))),
  'ZD403: forbidden', 'the student cannot hide a shared note');
SELECT is(pg_temp.ask('vesna', $$ SELECT collaboration.withdraw_reading_note('doc-a', '00000000-0000-4000-8000-00000000dead')::text $$),
  'ZD403: forbidden', 'a note that does not exist is the same forbidden one');
SELECT is(pg_temp.ask('petra', format($$ SELECT collaboration.withdraw_reading_note('doc-b', %L::uuid)::text $$, (SELECT val FROM kept WHERE name = 'v_shared'))),
  'ZD403: forbidden', 'a note of another institution''s document is not reachable by id');
SELECT is(pg_temp.ask('vesna', format($$ SELECT collaboration.set_reading_note_visibility('doc-a', %L::uuid, 'secret')::text $$, (SELECT val FROM kept WHERE name = 'v_priv'))),
  'ZD422: invalid input', 'a visibility outside the list is refused');
SELECT is(pg_temp.ask('vesna', format($$ SELECT collaboration.set_reading_note_visibility('doc-a', %L::uuid, 'shared')::text $$, (SELECT val FROM kept WHERE name = 'v_priv'))),
  (SELECT val FROM kept WHERE name = 'v_priv'), 'the author shares her private note');
SELECT is(pg_temp.notes_seen('ana'), 'm-zajednicka literature shared | v-privatna methodology shared | v-zajednicka argument shared',
  'the student reads it at once');
SELECT is(pg_temp.ask('vesna', format($$ SELECT collaboration.set_reading_note_visibility('doc-a', %L::uuid, 'private')::text $$, (SELECT val FROM kept WHERE name = 'v_priv'))),
  (SELECT val FROM kept WHERE name = 'v_priv'), 'and takes it back');
SELECT is(pg_temp.notes_seen('ana'), 'm-zajednicka literature shared | v-zajednicka argument shared', 'the student no longer reads it');
SELECT is(pg_temp.notes_seen('marko'),
  'm-privatna structure private own | m-zajednicka literature shared own | v-zajednicka argument shared',
  'and Marko never read it');
SELECT is(pg_temp.ask('vesna', format($$ SELECT collaboration.withdraw_reading_note('doc-a', %L::uuid)::text $$, (SELECT val FROM kept WHERE name = 'v_shared'))),
  (SELECT val FROM kept WHERE name = 'v_shared'), 'the author withdraws a shared note');
SELECT is(pg_temp.notes_seen('ana'), 'm-zajednicka literature shared', 'it is gone for the student');
SELECT is((SELECT count(*) FROM collaboration.reading_note WHERE id = (SELECT val FROM kept WHERE name = 'v_shared')::uuid), 0::bigint,
  'withdrawing deletes the row');
-- At most 200 notes of a work, whoever wrote them.
SET LOCAL ROLE ductus_identity;
INSERT INTO collaboration.reading_note (institution_id, document_id, assignment_id, owner_id, author_id, aspect, visibility, body, anchor)
SELECT pg_temp.id('fak_a'), 'doc-a', pg_temp.id('z1'), pg_temp.id('ana'), pg_temp.id('marko'), 'argument', 'private', 'Dodatna ' || n,
       (SELECT val FROM span WHERE name = 'claim')
FROM generate_series(1, 197 - (SELECT count(*)::int FROM collaboration.reading_note WHERE document_id = 'doc-a')) n;
RESET ROLE;
SELECT is((SELECT count(*) FROM collaboration.reading_note WHERE document_id = 'doc-a'), 197::bigint, 'the work has 197 notes');
SELECT matches(pg_temp.note_add('vesna', 'argument', 'private', 'Dvjestota-3.'), '^[0-9a-f-]{36}$', 'the 198th note is written');
SELECT matches(pg_temp.note_add('vesna', 'argument', 'private', 'Dvjestota-2.'), '^[0-9a-f-]{36}$', 'the 199th note is written');
SELECT matches(pg_temp.note_add('marko', 'argument', 'private', 'Dvjestota.'), '^[0-9a-f-]{36}$', 'the 200th note is written');
SELECT is(pg_temp.note_add('vesna', 'argument', 'shared', 'Dvjesto prva.'), 'ZD422: invalid input', 'a 201st note of a work is refused');

-- 5. Function 42: follow-up of agreements.
SELECT is(pg_temp.agree_seen('ana'), '', 'before any agreement the student reads none');
SELECT is(pg_temp.agree_new('ana', 'Student.'), 'ZD403: forbidden', 'the student creates no agreement');
SELECT is(pg_temp.agree_new(a.name, 'Tuđe.'), 'ZD403: forbidden', a.name || ' creates no agreement on Ana''s work')
FROM (VALUES ('dora'), ('iva'), ('boris'), ('nina'), ('petra'), ('tomo'), ('lea')) AS a (name);
SELECT is(pg_temp.agree_new('vesna', 'Tuđe.', 'claim', NULL, 'doc-b'), 'ZD403: forbidden', 'nor on a work of another institution');
SELECT is(pg_temp.agree_new('vesna', i.body, i.before, i.after), 'ZD422: invalid input', 'an agreement ' || i.why || ' is refused')
FROM (VALUES (NULL, 'claim', NULL, 'without a task'), ('  ', 'claim', NULL, 'of blanks only'), (repeat('a', 2001), 'claim', NULL, 'over 2000 characters'),
             ('Zadatak.', NULL, NULL, 'without the passage before'), ('Zadatak.', 'not_anchor', NULL, 'with a passage before that is not an anchor'),
             ('Zadatak.', 'claim', 'not_anchor', 'with a passage after that is not an anchor')) AS i (body, before, after, why);
SELECT matches(pg_temp.agree_new('vesna', 'Opisati uzorak'), '^[0-9a-f-]{36}$', 'a teacher agrees a task with the passage before');
SELECT matches(pg_temp.agree_new('marko', 'Dodati tablicu', 'table', 'after'), '^[0-9a-f-]{36}$', 'a second teacher agrees one with both passages');
SELECT is(pg_temp.agree_seen('ana'), 'Dodati tablicu open r1 after | Opisati uzorak open r1 open-after', 'the student reads both, open at revision 1');
SELECT is(pg_temp.agree_seen('marko'), pg_temp.agree_seen('vesna'), 'and both teachers read the same list');
SELECT is(pg_temp.agree_seen(a.name), 'ZD403: forbidden', a.name || ' reads no agreement of Ana''s work')
FROM (VALUES ('dora'), ('iva'), ('boris'), ('nina'), ('petra'), ('tomo'), ('lea')) AS a (name);
SELECT matches(pg_temp.agree_seen('anon'), '^ZD401', 'reading agreements needs a session');
SELECT is(pg_temp.agree_done('vesna', 'Opisati uzorak', 1), 'ZD403: forbidden', 'a teacher does not mark done for the student');
SELECT is(pg_temp.agree_done(a.name, 'Opisati uzorak', 1), 'ZD403: forbidden', a.name || ' marks nothing done on Ana''s work')
FROM (VALUES ('dora'), ('iva'), ('boris'), ('nina'), ('petra'), ('tomo'), ('lea')) AS a (name);
SELECT is(pg_temp.agree_done('ana', 'Opisati uzorak', 2), 'ZD409: conflict', 'marking done from a stale tab is refused');
SELECT is(pg_temp.agree_done('ana', 'Opisati uzorak', 1), '2', 'the student marks an agreement done');
SELECT is(pg_temp.agree_done('ana', 'Opisati uzorak', 2), 'ZD409: conflict', 'a done agreement is not marked done again');
SELECT is(pg_temp.agree_seen('vesna'), 'Dodati tablicu open r1 after | Opisati uzorak done r2 open-after', 'the teacher sees it done');
SELECT is(pg_temp.ask('ana', $$ SELECT collaboration.complete_work_agreement('doc-a', '00000000-0000-4000-8000-00000000dead', 1)::text $$),
  'ZD403: forbidden', 'an agreement that does not exist is the same forbidden one');
SELECT is(pg_temp.agree_set('ana', 'Dodati tablicu', 1, 'dropped'), 'ZD403: forbidden', 'the student changes no state but done');
SELECT is(pg_temp.agree_set('vesna', 'Dodati tablicu', 1, NULL), 'ZD422: invalid input', 'a change of nothing is refused');
SELECT is(pg_temp.agree_set('vesna', 'Dodati tablicu', 1, 'finished'), 'ZD422: invalid input', 'a state outside the list is refused');
SELECT is(pg_temp.agree_set('vesna', 'Dodati tablicu', 1, NULL, 'not_anchor'), 'ZD422: invalid input', 'a passage after that is not an anchor is refused');
SELECT is(pg_temp.agree_set('vesna', 'Dodati tablicu', NULL, 'dropped'), 'ZD422: invalid input', 'a change without the revision seen is refused');
SELECT is(pg_temp.agree_set('vesna', 'Dodati tablicu', 7, 'dropped'), 'ZD409: conflict', 'a change on a stale revision is refused');
SELECT is(pg_temp.agree_set('vesna', 'Dodati tablicu', 1, 'open'), 'ZD409: conflict', 'a change that changes nothing is refused');
SELECT is(pg_temp.agree_set('vesna', 'Dodati tablicu', 1, 'dropped'), '2', 'a teacher drops an agreement');
SELECT is(pg_temp.agree_done('ana', 'Dodati tablicu', 2), 'ZD409: conflict', 'a dropped agreement is not marked done by the student');
SELECT is(pg_temp.agree_set('marko', 'Dodati tablicu', 2, 'open'), '3', 'a second teacher opens it again');
SELECT is(pg_temp.agree_set('marko', 'Opisati uzorak', 2, NULL, 'after'), '3', 'a teacher sets the passage after the rework');
SELECT is(pg_temp.agree_seen('ana'), 'Dodati tablicu open r3 after | Opisati uzorak done r3 after', 'the student reads both passages and the states');
SELECT is(pg_temp.ask('petra', format($$ SELECT collaboration.update_work_agreement('doc-b', %L::uuid, 3, 'done', NULL)::text $$, pg_temp.agree_id('Opisati uzorak'))),
  'ZD403: forbidden', 'an agreement of Ana''s work is not reachable by id through another document');
-- At most 50 agreements of a work.
SET LOCAL ROLE ductus_identity;
INSERT INTO collaboration.work_agreement (institution_id, document_id, assignment_id, owner_id, author_id, body, anchor_before)
SELECT pg_temp.id('fak_a'), 'doc-a', pg_temp.id('z1'), pg_temp.id('ana'), pg_temp.id('vesna'), 'Dodatno ' || n, (SELECT val FROM span WHERE name = 'claim')
FROM generate_series(1, 47) n;
RESET ROLE;
SELECT matches(pg_temp.agree_new('vesna', 'Pedeseti'), '^[0-9a-f-]{36}$', 'the fiftieth agreement is written');
SELECT is(pg_temp.agree_new('vesna', 'Pedeset prvi'), 'ZD422: invalid input', 'a fifty-first agreement of a work is refused');

-- 6. Function 39: the guide for a group of an assignment.
SELECT is(pg_temp.guides_seen('teacher', 'vesna', 'z1'), '', 'before any guide the teacher reads none');
SELECT is(pg_temp.guide_new(a.name, 'z1', 'Uputa', 'Skupina', 'Uvod.', '["Prvi"]'), 'ZD403: forbidden',
  a.name || ' publishes no guide for z1')
FROM (VALUES ('ana'), ('dora'), ('iva'), ('boris'), ('nina'), ('petra'), ('tomo'), ('lea')) AS a (name);
SELECT matches(pg_temp.ask(t.name, $$ SELECT collaboration.publish_group_guide('00000000-0000-4000-8000-0000000000a1', 'U', 'S', 'I', '["a"]')::text $$), '^ZD401',
  'publishing with session ' || t.name || ' is not signed in')
FROM (VALUES ('anon'), ('expired'), ('closed'), ('unknown')) AS t (name);
SELECT is(pg_temp.guide_new('vesna', 'nobody', 'Uputa', 'Skupina', 'Uvod.', '["Prvi"]'), 'ZD403: forbidden', 'an assignment that does not exist is a forbidden one');
SELECT is(pg_temp.guide_new('vesna', 'z3', 'Uputa', 'Skupina', 'Uvod.', '["Prvi"]'), 'ZD403: forbidden', 'an assignment of another institution is a forbidden one');
SELECT is(pg_temp.guide_new('vesna', 'z2', 'Uputa', 'Skupina', 'Uvod.', '["Prvi"]'), 'ZD403: forbidden', 'an assignment of a course she does not teach is a forbidden one');
SELECT is(pg_temp.guide_new('petra', 'z1', 'Uputa', 'Skupina', 'Uvod.', '["Prvi"]'), 'ZD403: forbidden', 'a teacher of another institution publishes nothing for z1');
SELECT is(pg_temp.guide_new('vesna', 'z1', i.title, i.grp, i.intro, i.steps), 'ZD422: invalid input', 'a guide ' || i.why || ' is refused')
FROM (VALUES (' ', 'Skupina', 'Uvod.', '["a"]', 'without a title'), (repeat('a', 201), 'Skupina', 'Uvod.', '["a"]', 'with a title over 200 characters'),
             ('Uputa', ' ', 'Uvod.', '["a"]', 'without a name of the group'), ('Uputa', repeat('a', 81), 'Uvod.', '["a"]', 'with a name of the group over 80 characters'),
             ('Uputa', 'ana@fak-a.example', 'Uvod.', '["a"]', 'with an address as the name of the group'),
             ('Uputa', 'Skupina 0123456789', 'Uvod.', '["a"]', 'with a number of a person in the name of the group'),
             ('Uputa', 'Skupina', ' ', '["a"]', 'without an introduction'), ('Uputa', 'Skupina', repeat('a', 2001), '["a"]', 'with an introduction over 2000 characters'),
             ('Uputa', 'Skupina', 'Uvod.', '[]', 'without steps'), ('Uputa', 'Skupina', 'Uvod.', pg_temp.words(21), 'with 21 steps'),
             ('Uputa', 'Skupina', 'Uvod.', jsonb_build_array(repeat('a', 301))::text, 'with a step over 300 characters'),
             ('Uputa', 'Skupina', 'Uvod.', '[" "]', 'with a step of blanks only'), ('Uputa', 'Skupina', 'Uvod.', '[1]', 'with a step that is not text'),
             ('Uputa', 'Skupina', 'Uvod.', '"a"', 'with steps that are not a list')) AS i (title, grp, intro, steps, why);
SELECT matches(pg_temp.guide_new('vesna', 'z1', 'Uputa A', 'Skupina Sjever', 'Uvod u rad skupine.', pg_temp.words(20, 'korak')), '^[0-9a-f-]{36}$',
  'a teacher publishes a guide with 20 steps');
SELECT matches(pg_temp.guide_new('vesna', 'z1', 'Uputa B', 'Skupina Jug', 'Drugi uvod.', '["Prvi","Drugi","Treći"]'), '^[0-9a-f-]{36}$', 'and a second one');
SELECT is(pg_temp.guides_seen('teacher', 'vesna', 'z1'), 'Uputa A / Skupina Sjever / 20 false | Uputa B / Skupina Jug / 3 false', 'the teacher reads both');
SELECT is(pg_temp.guides_seen('teacher', 'petra', 'z1'), 'ZD403: forbidden', 'a teacher of another institution reads none');
SELECT is(pg_temp.guides_seen('teacher', 'marko', 'z1'), pg_temp.guides_seen('teacher', 'vesna', 'z1'), 'a second teacher of the assignment reads the same list');
SELECT is(pg_temp.guides_seen('teacher', 'ana', 'z1'), 'ZD403: forbidden', 'the student reads none through the teacher''s call');
SELECT is(pg_temp.guides_seen('student', 'vesna', 'z1'), 'ZD403: forbidden', 'the teacher reads none through the student''s call');
SELECT is(pg_temp.guides_seen('student', 'ana', 'z1'), 'Uputa A / Skupina Sjever / 20 {} | Uputa B / Skupina Jug / 3 {}', 'a student of the assignment reads the published guides, nothing marked');
SELECT is(pg_temp.guides_seen('student', 'dora', 'z1'), 'Uputa A / Skupina Sjever / 20 {} | Uputa B / Skupina Jug / 3 {}', 'so does another student of it');
SELECT is(pg_temp.guides_seen('student', a.name, 'z1'), 'ZD403: forbidden', a.name || ' reads no guide of z1')
FROM (VALUES ('boris'), ('iva'), ('nina'), ('marko'), ('petra'), ('tomo'), ('lea')) AS a (name);
SELECT is(pg_temp.guides_seen('student', 'tomo', 'z3'), '', 'a student of another institution reads her own empty list');
SELECT matches(pg_temp.guides_seen('student', 'anon', 'z1'), '^ZD401', 'reading the guides needs a session');
SELECT is(pg_temp.guide_mark('ana', 'z1', 'Uputa B', 1, true), '{1}', 'a student marks a step done');
SELECT is(pg_temp.guide_mark('ana', 'z1', 'Uputa B', 1, true), '{1}', 'marking it again changes nothing');
SELECT is(pg_temp.guide_mark('ana', 'z1', 'Uputa B', 3, true), '{1,3}', 'and another step');
SELECT is(pg_temp.guide_mark('ana', 'z1', 'Uputa B', 1, false), '{3}', 'and takes the first back');
SELECT is(pg_temp.guide_mark('ana', 'z1', 'Uputa B', 4, true), 'ZD422: invalid input', 'a step past the end of the guide is refused');
SELECT is(pg_temp.guide_mark('ana', 'z1', 'Uputa B', 0, true), 'ZD422: invalid input', 'step 0 is refused');
SELECT is(pg_temp.guide_mark('ana', 'z1', 'Uputa B', NULL, true), 'ZD422: invalid input', 'a missing step is refused');
SELECT is(pg_temp.guide_mark(a.name, 'z1', 'Uputa B', 1, true), 'ZD403: forbidden', a.name || ' marks no step of a guide of z1')
FROM (VALUES ('vesna'), ('boris'), ('iva'), ('nina'), ('marko'), ('petra'), ('tomo'), ('lea')) AS a (name);
SELECT is(pg_temp.guide_mark('ana', 'z2', 'Uputa B', 1, true), 'ZD403: forbidden', 'a guide is not reachable through another assignment');
SELECT is(pg_temp.guides_seen('student', 'ana', 'z1'), 'Uputa A / Skupina Sjever / 20 {} | Uputa B / Skupina Jug / 3 {3}', 'Ana reads her own mark');
SELECT is(pg_temp.guides_seen('student', 'dora', 'z1'), 'Uputa A / Skupina Sjever / 20 {} | Uputa B / Skupina Jug / 3 {}', 'Dora reads none of it: the marks are private');
SELECT is((SELECT count(*) FROM collaboration.group_guide_mark), 1::bigint, 'one mark is stored, for Ana alone');
SELECT matches(pg_temp.ask('vesna', $$ SELECT count(*)::text FROM collaboration.group_guide_mark $$), '^42501',
  'a teacher cannot read the marks even directly');
SELECT is(pg_temp.guide_withdraw('ana', 'z1', 'Uputa B'), 'ZD403: forbidden', 'the student does not withdraw a guide');
SELECT is(pg_temp.guide_withdraw('petra', 'z1', 'Uputa B'), 'ZD403: forbidden', 'a teacher of another institution does not withdraw it');
SELECT is(pg_temp.guide_withdraw('iva', 'z1', 'Uputa B'), 'ZD403: forbidden', 'an administrator does not withdraw it');
SELECT is(pg_temp.guide_withdraw('vesna', 'z2', 'Uputa B'), 'ZD403: forbidden', 'a guide is not withdrawn through another assignment');
SELECT is(pg_temp.guide_withdraw('vesna', 'z1', 'Nema je'), 'ZD403: forbidden', 'a guide that does not exist is the same forbidden one');
SELECT is(pg_temp.guide_withdraw('vesna', 'z1', 'Uputa B'), (SELECT id::text FROM collaboration.group_guide WHERE title = 'Uputa B'), 'the teacher withdraws a guide');
SELECT is(pg_temp.guide_withdraw('vesna', 'z1', 'Uputa B'), 'ZD409: conflict', 'a withdrawn guide is not withdrawn again');
SELECT is(pg_temp.guides_seen('student', 'ana', 'z1'), 'Uputa A / Skupina Sjever / 20 {}', 'the student no longer reads it');
SELECT is(pg_temp.guides_seen('teacher', 'vesna', 'z1'), 'Uputa A / Skupina Sjever / 20 false | Uputa B / Skupina Jug / 3 true', 'the teacher still reads it, withdrawn');
SELECT is(pg_temp.guide_mark('ana', 'z1', 'Uputa B', 2, true), 'ZD403: forbidden', 'a step of a withdrawn guide is not marked');
-- At most 100 guides of an assignment, withdrawn ones included.
SET LOCAL ROLE ductus_identity;
INSERT INTO collaboration.group_guide (institution_id, assignment_id, author_id, title, group_name, intro, steps)
SELECT pg_temp.id('fak_a'), pg_temp.id('z1'), pg_temp.id('vesna'), 'Dodatna ' || n, 'Skupina', 'Uvod.', '["a"]'::jsonb FROM generate_series(1, 98) n;
RESET ROLE;
SELECT is(pg_temp.guide_new('vesna', 'z1', 'Stota prva', 'Skupina', 'Uvod.', '["a"]'), 'ZD422: invalid input', 'a 101st guide of an assignment is refused');
SELECT is(pg_temp.guide_withdraw('vesna', 'z1', 'Dodatna 1'), (SELECT id::text FROM collaboration.group_guide WHERE title = 'Dodatna 1'), 'a withdrawal');
SELECT is(pg_temp.guide_new('vesna', 'z1', 'Stota prva', 'Skupina', 'Uvod.', '["a"]'), 'ZD422: invalid input', 'makes no room: withdrawn guides count');

-- 7. Nothing written in the evidence schema or the access log.
SELECT is(pg_temp.schema_print('evidence'), (SELECT evidence FROM print_before),
  'no step wrote anything in the evidence schema: the hash chain of the work is untouched');
SELECT is(pg_temp.schema_print('audit'), (SELECT audit FROM print_before),
  'reading and acting in the channels leaves no row in the access log');

-- 8. Who left loses the channels at once.
UPDATE institution.course_member SET member_to = now()
 WHERE course_id = pg_temp.id('k1') AND user_id = pg_temp.id('vesna') AND member_to IS NULL;
SELECT is(pg_temp.prep_seen('vesna'), 'ZD403: forbidden', 'Vesna, no longer a teacher of K1, reads no preparation');
SELECT is(pg_temp.two_seen('vesna'), 'ZD403: forbidden', 'nor the two mentors');
SELECT is(pg_temp.notes_seen('vesna'), 'ZD403: forbidden', 'nor the notes');
SELECT is(pg_temp.agree_seen('vesna'), 'ZD403: forbidden', 'nor the agreements');
SELECT is(pg_temp.guides_seen('teacher', 'vesna', 'z1'), 'ZD403: forbidden', 'nor the guides');
SELECT is(pg_temp.prep('vesna', 11, 0, 'plan', '["a"]'), 'ZD403: forbidden', 'nor acts in a channel');
SELECT matches(pg_temp.prep_seen('marko'), '^1\.1 plan \| ', 'Marko, still a teacher of K1, reads on');
SELECT is(pg_temp.notes_seen('marko') LIKE '%v-zajednicka%', false, 'her withdrawn note is gone, and her private notes stay hers: Marko never reads them');
UPDATE institution.course_member SET member_to = now()
 WHERE course_id = pg_temp.id('k1') AND user_id = pg_temp.id('ana') AND member_to IS NULL;
SELECT is(pg_temp.guides_seen('student', 'ana', 'z1'), 'ZD403: forbidden', 'Ana, no longer a student of K1, reads no guide');
SELECT is(pg_temp.prep_seen('ana'), 'ZD403: forbidden', 'nor the preparation of her own work');
SELECT is(pg_temp.guides_seen('student', 'dora', 'z1') LIKE '%Uputa A / Skupina Sjever%', true, 'Dora, still a student of K1, reads on');

-- 9. The rows go with the document, only through the retention role.
SELECT matches(pg_temp.ask('marko', $$ SELECT collaboration.delete_work_prep('doc-a', {fak_a})::text $$), '^42501',
  'the web role cannot call the retention delete of the preparation');
SELECT matches(pg_temp.ask('marko', $$ SELECT collaboration.delete_two_mentors('doc-a', {fak_a})::text $$), '^42501', 'nor that of the two mentors');
SELECT matches(pg_temp.ask('marko', $$ SELECT collaboration.delete_reading_notes('doc-a', {fak_a})::text $$), '^42501', 'nor that of the notes');
SELECT matches(pg_temp.ask('marko', $$ SELECT collaboration.delete_work_agreements('doc-a', {fak_a})::text $$), '^42501', 'nor that of the agreements');
SET LOCAL ROLE ductus_identity;
INSERT INTO collaboration.work_prep_event (institution_id, document_id, assignment_id, owner_id, author_id, round_no, step, kind, items)
VALUES (pg_temp.id('fak_b'), 'doc-b', pg_temp.id('z3'), pg_temp.id('tomo'), pg_temp.id('petra'), 1, 1, 'plan', '["Za rad iz K3"]');
INSERT INTO collaboration.reading_note (institution_id, document_id, assignment_id, owner_id, author_id, aspect, visibility, body, anchor)
VALUES (pg_temp.id('fak_b'), 'doc-b', pg_temp.id('z3'), pg_temp.id('tomo'), pg_temp.id('petra'), 'argument', 'shared', 'Bilješka uz rad iz K3.',
        (SELECT val FROM span WHERE name = 'claim'));
RESET ROLE;
SET LOCAL ROLE ductus_retention;
SELECT collaboration.delete_work_prep('doc-b', pg_temp.id('fak_a'));
SELECT collaboration.delete_work_prep('doc-a', pg_temp.id('fak_a'));
SELECT collaboration.delete_two_mentors('doc-a', pg_temp.id('fak_a'));
SELECT collaboration.delete_reading_notes('doc-a', pg_temp.id('fak_a'));
SELECT collaboration.delete_reading_notes('doc-b', pg_temp.id('fak_a'));
SELECT collaboration.delete_work_agreements('doc-a', pg_temp.id('fak_a'));
RESET ROLE;
SELECT is((SELECT count(*) FROM collaboration.work_prep_event WHERE document_id = 'doc-a')
        + (SELECT count(*) FROM collaboration.two_mentor_event WHERE document_id = 'doc-a')
        + (SELECT count(*) FROM collaboration.reading_note WHERE document_id = 'doc-a')
        + (SELECT count(*) FROM collaboration.work_agreement WHERE document_id = 'doc-a'), 0::bigint,
  'after the retention delete no row of the document is left in any of the four tables');
SELECT is((SELECT count(*) FROM collaboration.work_prep_event WHERE document_id = 'doc-b')
        + (SELECT count(*) FROM collaboration.reading_note WHERE document_id = 'doc-b'), 2::bigint,
  'a delete with another institution leaves the other document''s rows alone');
SELECT is((SELECT count(*) FROM collaboration.group_guide) > 0, true, 'the guides of an assignment are no part of a work''s retention');

-- 10. The retention sweep finds the rows of a work that is gone, and keeps
-- those of a work that exists.
SET LOCAL ROLE ductus_identity;
INSERT INTO collaboration.work_prep_event (institution_id, document_id, assignment_id, owner_id, author_id, round_no, step, kind, items, body)
VALUES (pg_temp.id('fak_a'), 'doc-gone-mentoring', pg_temp.id('z1'), pg_temp.id('ana'), pg_temp.id('marko'), 1, 1, 'plan', '["Siroče"]', NULL),
       (pg_temp.id('fak_a'), 'doc-gone-mentoring', pg_temp.id('z1'), pg_temp.id('ana'), pg_temp.id('marko'), 1, 2, 'confirm', NULL, NULL);
INSERT INTO collaboration.two_mentor_event (institution_id, document_id, assignment_id, owner_id, author_id, proposal_no, step, kind, body)
VALUES (pg_temp.id('fak_a'), 'doc-gone-mentoring', pg_temp.id('z1'), pg_temp.id('ana'), pg_temp.id('marko'), 1, 1, 'propose', 'Siroče.');
INSERT INTO collaboration.reading_note (institution_id, document_id, assignment_id, owner_id, author_id, aspect, visibility, body, anchor)
VALUES (pg_temp.id('fak_a'), 'doc-gone-mentoring', pg_temp.id('z1'), pg_temp.id('ana'), pg_temp.id('marko'), 'argument', 'private', 'Siroče.',
        (SELECT val FROM span WHERE name = 'claim'));
INSERT INTO collaboration.work_agreement (institution_id, document_id, assignment_id, owner_id, author_id, body, anchor_before)
VALUES (pg_temp.id('fak_a'), 'doc-gone-mentoring', pg_temp.id('z1'), pg_temp.id('ana'), pg_temp.id('marko'), 'Siroče.',
        (SELECT val FROM span WHERE name = 'claim'));
-- The sweep this migration replaces carries the earlier tables: a defence step
-- of the same gone work still goes with it.
INSERT INTO collaboration.work_defence_event (institution_id, document_id, assignment_id, owner_id, author_id, round_no, step, kind, body, anchor)
VALUES (pg_temp.id('fak_a'), 'doc-gone-mentoring', pg_temp.id('z1'), pg_temp.id('ana'), pg_temp.id('marko'), 1, 1, 'open', 'Siroče.',
        (SELECT val FROM span WHERE name = 'claim'));
RESET ROLE;
SELECT is(pg_temp.ask_as('ductus_retention', 'anon', $$ SELECT collaboration.purge_orphan_work_data()::text $$), '6',
  'the sweep counts the five rows of the work that is gone and its defence step');
SELECT is((SELECT count(*) FROM collaboration.work_prep_event WHERE document_id = 'doc-gone-mentoring')
        + (SELECT count(*) FROM collaboration.two_mentor_event WHERE document_id = 'doc-gone-mentoring')
        + (SELECT count(*) FROM collaboration.reading_note WHERE document_id = 'doc-gone-mentoring')
        + (SELECT count(*) FROM collaboration.work_agreement WHERE document_id = 'doc-gone-mentoring')
        + (SELECT count(*) FROM collaboration.work_defence_event WHERE document_id = 'doc-gone-mentoring'), 0::bigint,
  'the rows of the work that is gone are removed, and the sweep of the earlier migration is kept');
SELECT is((SELECT count(*) FROM collaboration.work_prep_event WHERE document_id = 'doc-b'), 1::bigint, 'the rows of an existing work stay');

SELECT * FROM finish();
ROLLBACK;
