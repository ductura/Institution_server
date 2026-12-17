-- STUDIO-15-SRV (Ductus#2074, "Ductura Studio 60" functions 55, 56, 57): the
-- live defence of a work (20261223990000). The access matrix of the table and
-- the turns of the channel: a teacher of the work opens a round on a claim, the
-- student of the work answers with an explanation and another span of the work
-- as evidence, a teacher asks again or for the opposite stance and closes the
-- round. Both sides read the same steps; a stranger, an administrator, another
-- institution and a removed teacher never do. A stale tab is refused and never
-- overwrites a step. Nothing here touches the document, its hash chain or the
-- access log, and the steps go with the document. Every person, document and
-- text below is invented; the documents are those of the shared fixture.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
SELECT no_plan();

-- Marko teaches K1 too, from before Ana's work, so a second teacher of the
-- same work acts in the same channel.
INSERT INTO institution.course_member (course_id, institution_id, user_id, role, member_from)
VALUES (pg_temp.id('k1'), pg_temp.id('fak_a'), pg_temp.id('marko'), 'teacher', now() - interval '1 day');

CREATE TEMP TABLE span (name text PRIMARY KEY, val jsonb NOT NULL);
GRANT SELECT ON span TO PUBLIC;
INSERT INTO span VALUES
  ('claim', '{"nodeId":"0f0e0d0c-0b0a-4000-8000-000000000001","quote":"120 studenata","prefix":"uzorak od ","suffix":" iz","startHint":10,"endHint":23}'),
  ('evidence', '{"nodeId":"0f0e0d0c-0b0a-4000-8000-000000000001","quote":"anketa je provedena u svibnju","prefix":"Ta ","suffix":".","startHint":30,"endHint":59}'),
  ('table', '{"nodeId":"0f0e0d0c-0b0a-4000-8000-000000000002","quote":"Tablica 2 prikazuje odgovore","prefix":"","suffix":" po","startHint":0,"endHint":28}'),
  ('same_span', '{"nodeId":"0f0e0d0c-0b0a-4000-8000-000000000001","quote":"120 studenata","prefix":"","suffix":"","startHint":10,"endHint":23}'),
  ('same_words', '{"nodeId":"0f0e0d0c-0b0a-4000-8000-000000000002","quote":" 120 studenata ","prefix":"","suffix":"","startHint":40,"endHint":55}'),
  ('not_anchor', '{"nodeId":"x"}');

-- One step as an actor: 'round/step/revision', or the refusal.
CREATE FUNCTION pg_temp.act(p_actor text, p_round integer, p_after integer, p_kind text,
  p_body text DEFAULT NULL, p_span text DEFAULT NULL, p_feedback text DEFAULT NULL, p_doc text DEFAULT 'doc-a')
RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    $q$ SELECT round_no || '/' || step || '/' || revision FROM collaboration.act_in_work_defence(%L, %s, %s, %L, %L, %L::jsonb, %L) $q$,
    p_doc, coalesce(p_round::text, 'NULL'), coalesce(p_after::text, 'NULL'), p_kind, p_body,
    (SELECT val::text FROM span WHERE name = p_span), p_feedback))
$$;
-- What an actor reads: one line per step, or the refusal.
CREATE FUNCTION pg_temp.seen(p_actor text, p_doc text DEFAULT 'doc-a') RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    $q$ SELECT coalesce(string_agg(round_no || '.' || step || ' ' || kind || CASE WHEN own THEN ' own' ELSE '' END, ' | '
                 ORDER BY round_no, step), '') FROM collaboration.read_work_defence(%L) $q$, p_doc))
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
SELECT ok((SELECT relowner = 'ductus_identity'::regrole AND relrowsecurity AND relforcerowsecurity
             FROM pg_class WHERE oid = 'collaboration.work_defence_event'::regclass),
  'the identity role owns the table and RLS is forced on it');
SELECT bag_eq(
  $$ SELECT policyname::text, roles::text, cmd FROM pg_policies
      WHERE schemaname = 'collaboration' AND tablename = 'work_defence_event' $$,
  $$ VALUES ('work_defence_event_owner', '{ductus_identity}', 'ALL') $$,
  'the table has one policy, for its owner alone');
SELECT is_empty(
  $$ SELECT r || ' ' || p FROM unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER']) AS p
      CROSS JOIN unnest(ARRAY['ductus_app', 'ductus_worker', 'ductus_retention', 'ductus_auth', 'ductus_evidence', 'ductus_test_stranger']) AS r
      WHERE has_table_privilege(r, 'collaboration.work_defence_event', p) $$,
  'no runtime role reads or writes a step directly');
SELECT is_empty(
  $$ SELECT p.oid::regprocedure::text FROM pg_proc p
      WHERE p.oid IN ('collaboration.read_work_defence(text)'::regprocedure,
        'collaboration.act_in_work_defence(text,integer,integer,text,text,jsonb,text)'::regprocedure,
        'collaboration.delete_work_defence(text,uuid)'::regprocedure)
        AND (NOT p.prosecdef OR p.proowner <> 'ductus_identity'::regrole OR NOT 'search_path=""' = ANY (p.proconfig)) $$,
  'the three functions are SECURITY DEFINER functions of the identity role with an empty search_path');
SELECT bag_eq(
  $$ SELECT r || ' ' || f FROM unnest(ARRAY['ductus_app', 'ductus_worker', 'ductus_retention', 'ductus_auth', 'ductus_evidence', 'ductus_test_stranger', 'public']) AS r
      CROSS JOIN unnest(ARRAY['collaboration.read_work_defence(text)',
        'collaboration.act_in_work_defence(text,integer,integer,text,text,jsonb,text)',
        'collaboration.delete_work_defence(text,uuid)']) AS f
      WHERE has_function_privilege(r, f, 'EXECUTE') $$,
  $$ VALUES ('ductus_app collaboration.read_work_defence(text)'),
            ('ductus_app collaboration.act_in_work_defence(text,integer,integer,text,text,jsonb,text)'),
            ('ductus_retention collaboration.delete_work_defence(text,uuid)') $$,
  'the web role reads and acts, the retention role alone deletes a document''s defence');
SELECT ok(NOT has_schema_privilege('ductus_identity', 'collaboration', 'CREATE'),
  'after the migration the identity role keeps no CREATE on the schema');
SELECT is(pg_get_function_result('collaboration.read_work_defence(text)'::regprocedure),
  'TABLE(round_no integer, step integer, kind text, body text, anchor jsonb, feedback text, own boolean)',
  'the reading names no person and gives no time: own is the only trace of an author');

-- 2. Function 55: a teacher of the work opens a round on a claim.
SELECT is(pg_temp.seen('ana'), '', 'before a round the student of the work reads an empty channel');
SELECT is(pg_temp.act('ana', 1, 0, 'open', 'Moje pitanje?', 'claim'), 'ZD403: forbidden',
  'the student does not open a round');
SELECT is(pg_temp.act(a.name, 1, 0, 'open', 'Pitanje?', 'claim'), 'ZD403: forbidden',
  a.name || ' cannot open a round on Ana''s document')
FROM (VALUES ('dora'), ('iva'), ('boris'), ('nina'), ('petra'), ('tomo'), ('lea')) AS a (name);
SELECT is(pg_temp.act('vesna', 1, 0, 'open', 'Pitanje?', 'claim', NULL, 'doc-nema'), 'ZD403: forbidden',
  'a missing document reads as a forbidden one');
SELECT is(pg_temp.act('vesna', 1, 0, 'open', 'Pitanje?', 'claim', NULL, 'doc-b'), 'ZD403: forbidden',
  'a work of another institution reads as a forbidden one');
SELECT matches(pg_temp.act(t.name, 1, 0, 'open', 'Pitanje?', 'claim'), '^ZD401',
  'opening a round with session ' || t.name || ' is not signed in')
FROM (VALUES ('anon'), ('expired'), ('closed'), ('unknown')) AS t (name);
SELECT is(pg_temp.act('vesna', i.round, i.after, i.kind, i.body, i.span, i.feedback), 'ZD422: invalid input',
  'an opening ' || i.why || ' is refused')
FROM (VALUES (1, 0, 'open', NULL, 'claim', NULL, 'without a question'),
             (1, 0, 'open', '   ', 'claim', NULL, 'with a question of blanks only'),
             (1, 0, 'open', repeat('a', 2001), 'claim', NULL, 'with a question over 2000 characters'),
             (1, 0, 'open', E'a\u202Eb', 'claim', NULL, 'with a bidirectional override'),
             (1, 0, 'open', 'Pitanje?', NULL, NULL, 'without a claim'),
             (1, 0, 'open', 'Pitanje?', 'not_anchor', NULL, 'with a claim that is not a text anchor'),
             (1, 0, 'open', 'Pitanje?', 'claim', 'Povratna informacija.', 'with feedback'),
             (1, 1, 'open', 'Pitanje?', 'claim', NULL, 'after a step'),
             (0, 0, 'open', 'Pitanje?', 'claim', NULL, 'as round 0'),
             (11, 0, 'open', 'Pitanje?', 'claim', NULL, 'as round 11'),
             (NULL, 0, 'open', 'Pitanje?', 'claim', NULL, 'without a round'),
             (1, 0, 'grade', 'Pitanje?', 'claim', NULL, 'of an unknown kind'))
  AS i (round, after, kind, body, span, feedback, why);
SELECT is(pg_temp.act('ana', 1, 0, 'open', ' ', 'not_anchor'), 'ZD403: forbidden',
  'the relation is decided before the input: the student learns nothing from a bad body');
SELECT is(pg_temp.act('vesna', 2, 0, 'open', 'Pitanje?', 'claim'), 'ZD409: conflict',
  'the first round is round 1, never a later one');
SELECT is(pg_temp.act('vesna', 1, 0, 'open', 'Koga ovakvim načinom odabira uzorka ne možemo obuhvatiti?', 'claim'), '1/1/1',
  'the teacher of K1 opens round 1 on a claim of Ana''s document');
SELECT is(pg_temp.act('marko', 1, 0, 'open', 'Drugo pitanje?', 'claim'), 'ZD409: conflict',
  'a second tab or teacher cannot open round 1 again');
SELECT is(pg_temp.act('vesna', 2, 0, 'open', 'Drugo pitanje?', 'claim'), 'ZD409: conflict',
  'no new round while round 1 is open');
SELECT row_eq(
  $$ SELECT institution_id, document_id, assignment_id, owner_id, author_id, anchor = (SELECT val FROM span WHERE name = 'claim')
      FROM collaboration.work_defence_event WHERE document_id = 'doc-a' AND round_no = 1 AND step = 1 $$,
  ROW(pg_temp.id('fak_a'), 'doc-a'::text, pg_temp.id('z1'), pg_temp.id('ana'), pg_temp.id('vesna'), true),
  'the step takes its scope from the document and its author from the session');

-- 3. Function 56: the student answers with another span of the work as evidence.
SELECT is(pg_temp.act('vesna', 1, 1, 'reply', 'Odgovor.', 'evidence'), 'ZD403: forbidden',
  'a teacher does not answer for the student');
SELECT is(pg_temp.act(a.name, 1, 1, 'reply', 'Odgovor.', 'evidence'), 'ZD403: forbidden',
  a.name || ' cannot answer on Ana''s document')
FROM (VALUES ('dora'), ('iva'), ('boris'), ('nina'), ('petra'), ('tomo'), ('lea')) AS a (name);
SELECT is(pg_temp.act('ana', 1, 1, 'reply', i.body, i.span, i.feedback), 'ZD422: invalid input',
  'an answer ' || i.why || ' is refused')
FROM (VALUES (NULL, 'evidence', NULL, 'without an explanation'),
             ('Odgovor.', NULL, NULL, 'without evidence'),
             ('Odgovor.', 'not_anchor', NULL, 'with evidence that is not a text anchor'),
             ('Odgovor.', 'same_span', NULL, 'with the claim itself as evidence'),
             ('Odgovor.', 'same_words', NULL, 'with the words of the claim elsewhere as evidence'),
             ('Odgovor.', 'evidence', 'Povratna informacija.', 'with feedback'))
  AS i (body, span, feedback, why);
SELECT is(pg_temp.act('ana', 1, 0, 'reply', 'Odgovor.', 'evidence'), 'ZD422: invalid input',
  'only an opening comes after step 0');
SELECT is(pg_temp.act('ana', 1, 2, 'reply', 'Odgovor.', 'evidence'), 'ZD409: conflict',
  'an answer to a step that is not the last one is stale');
SELECT is(pg_temp.act('ana', 2, 1, 'reply', 'Odgovor.', 'evidence'), 'ZD409: conflict',
  'an answer to a round that does not exist is refused');
SELECT is(pg_temp.act('ana', 1, 1, 'reply', 'Uzorak je prigodan; to piše u poglavlju o metodi.', 'evidence'), '1/2/2',
  'Ana answers with another sentence of the same paragraph as evidence');
SELECT is(pg_temp.act('ana', 1, 1, 'reply', 'Još jednom.', 'table'), 'ZD409: conflict',
  'a second answer to the same question is refused, as from a second tab');

-- 4. Function 57: follow-up, the opposite stance and the close.
SELECT is(pg_temp.act('vesna', 1, 2, 'conclude', NULL, NULL, 'Dobro.'), 'ZD409: conflict',
  'a round is not concluded before the opposite stance was defended');
SELECT is(pg_temp.act('ana', 1, 2, 'follow_up', 'Pitanje?'), 'ZD403: forbidden',
  'the student does not ask');
SELECT is(pg_temp.act('vesna', 1, 2, i.kind, i.body, i.span, i.feedback), 'ZD422: invalid input',
  'a ' || i.kind || ' ' || i.why || ' is refused')
FROM (VALUES ('follow_up', NULL, NULL, NULL, 'without a question'),
             ('follow_up', 'Pitanje?', 'claim', NULL, 'with an anchor'),
             ('counter', 'Pitanje?', NULL, ' ', 'with feedback of blanks only'),
             ('conclude', 'Pitanje?', NULL, NULL, 'with a question'),
             ('stop', NULL, 'claim', NULL, 'with an anchor'))
  AS i (kind, body, span, feedback, why);
SELECT is(pg_temp.act('vesna', 1, 2, 'follow_up', 'Kako ste to provjerili?', NULL, 'Dobar početak.'), '1/3/3',
  'the teacher asks a follow-up question with feedback');
SELECT is(pg_temp.act('vesna', 1, 3, 'counter', 'Suprotno?'), 'ZD409: conflict',
  'the opposite stance comes only after an answer');
SELECT is(pg_temp.act('ana', 1, 3, 'reply', 'Usporedbom s tablicom.', 'table'), '1/4/4',
  'Ana answers the follow-up with a span of another paragraph');
SELECT is(pg_temp.act('marko', 1, 4, 'counter', 'Zastupajte suprotno stajalište.'), '1/5/5',
  'a second teacher of the work asks for the opposite stance');
SELECT is(pg_temp.act('ana', 1, 5, 'reply', 'Drukčije tumačenje otvara tablica.', 'table'), '1/6/6',
  'Ana defends the opposite stance with evidence');
SELECT is(pg_temp.act('vesna', 1, 6, 'counter', 'Još jednom suprotno?'), 'ZD409: conflict',
  'the opposite stance is asked once per round');
SELECT is(pg_temp.act('vesna', 1, 5, 'conclude'), 'ZD409: conflict',
  'a close from a stale tab is refused');
SELECT is(pg_temp.act('vesna', 1, 6, 'conclude', NULL, NULL, 'Obrana je uvjerljiva.'), '1/7/7',
  'the teacher concludes the round with feedback');
SELECT is(pg_temp.act(i.actor, 1, 7, i.kind, i.body, i.span), 'ZD409: conflict',
  'after the close a ' || i.kind || ' in round 1 is refused')
FROM (VALUES ('ana', 'reply', 'Još.', 'table'), ('vesna', 'follow_up', 'Još?', NULL),
             ('vesna', 'stop', NULL, NULL), ('vesna', 'conclude', NULL, NULL)) AS i (actor, kind, body, span);

-- 5. Reading: both sides read the same channel; own marks the caller's steps.
SELECT is(pg_temp.seen('ana'),
  '1.1 open | 1.2 reply own | 1.3 follow_up | 1.4 reply own | 1.5 counter | 1.6 reply own | 1.7 conclude',
  'Ana reads every step of round 1 and her own answers');
SELECT is(pg_temp.seen('vesna'),
  '1.1 open own | 1.2 reply | 1.3 follow_up own | 1.4 reply | 1.5 counter | 1.6 reply | 1.7 conclude own',
  'Vesna reads the same steps');
SELECT is(pg_temp.seen('marko'),
  '1.1 open | 1.2 reply | 1.3 follow_up | 1.4 reply | 1.5 counter own | 1.6 reply | 1.7 conclude',
  'Marko reads the same steps and his own opposite-stance question');
SELECT is(pg_temp.ask('ana', $$ SELECT body || ' / ' || feedback FROM collaboration.read_work_defence('doc-a') WHERE step = 3 $$),
  'Kako ste to provjerili? / Dobar početak.', 'the student reads the question and the feedback of a step');
SELECT is(pg_temp.ask('ana', $$ SELECT (anchor = (SELECT val FROM span WHERE name = 'evidence'))::text FROM collaboration.read_work_defence('doc-a') WHERE step = 2 $$),
  'true', 'the evidence reads back as the exact span handed in');
SELECT is(pg_temp.seen(a.name), 'ZD403: forbidden', a.name || ' reads nothing of Ana''s defence')
FROM (VALUES ('dora'), ('iva'), ('boris'), ('nina'), ('petra'), ('tomo'), ('lea')) AS a (name);
SELECT matches(pg_temp.seen('anon'), '^ZD401', 'reading the defence needs a session');
SELECT is(pg_temp.seen('vesna', 'doc-b'), 'ZD403: forbidden', 'a teacher reads nothing of a work of another institution');

-- 6. A stop needs no answer.
SELECT is(pg_temp.act('vesna', 2, 0, 'open', 'Što biste danas napravili drukčije?', 'claim'), '2/1/8',
  'a new round opens once the last one is closed');
SELECT is(pg_temp.act('marko', 2, 1, 'stop'), '2/2/9', 'a teacher stops the round before any answer');
SELECT is(pg_temp.act('vesna', 2, 2, 'stop'), 'ZD409: conflict', 'a stopped round is not stopped again');
SELECT is(pg_temp.act('ana', 2, 1, 'reply', 'Kasno.', 'evidence'), 'ZD409: conflict',
  'the student cannot answer a stopped round');

-- 7. Bounds: the last two steps of a round are kept for closing it, and at most 10 rounds.
SET LOCAL ROLE ductus_identity;
INSERT INTO collaboration.work_defence_event (institution_id, document_id, assignment_id, owner_id, author_id, round_no, step, kind, body, anchor)
SELECT pg_temp.id('fak_a'), 'doc-a', pg_temp.id('z1'), pg_temp.id('ana'),
       CASE WHEN s % 2 = 0 THEN pg_temp.id('ana') ELSE pg_temp.id('vesna') END, 3, s,
       CASE WHEN s = 1 THEN 'open' WHEN s % 2 = 0 THEN 'reply' ELSE 'follow_up' END, 'Korak ' || s,
       CASE WHEN s = 1 THEN (SELECT val FROM span WHERE name = 'claim')
            WHEN s % 2 = 0 THEN (SELECT val FROM span WHERE name = 'evidence') END
FROM generate_series(1, 28) s;
RESET ROLE;
SELECT is(pg_temp.act('vesna', 3, 28, 'follow_up', 'Još jedno?'), 'ZD422: invalid input',
  'after 28 steps a round takes no further question');
SELECT is(pg_temp.act('vesna', 3, 28, 'stop', NULL, NULL, 'Hvala.'), '3/29/38', 'but it can still be closed');
SET LOCAL ROLE ductus_identity;
INSERT INTO collaboration.work_defence_event (institution_id, document_id, assignment_id, owner_id, author_id, round_no, step, kind, body, anchor)
SELECT pg_temp.id('fak_a'), 'doc-a', pg_temp.id('z1'), pg_temp.id('ana'), pg_temp.id('vesna'), r, s,
       CASE s WHEN 1 THEN 'open' ELSE 'stop' END, CASE s WHEN 1 THEN 'Krug ' || r END,
       CASE s WHEN 1 THEN (SELECT val FROM span WHERE name = 'claim') END
FROM generate_series(4, 10) r CROSS JOIN generate_series(1, 2) s;
RESET ROLE;
SELECT is(pg_temp.act('vesna', 11, 0, 'open', 'Jedanaesti?', 'claim'), 'ZD422: invalid input',
  'an eleventh round of a work is refused');

-- 8. Nothing written in the evidence schema or the access log.
SELECT is(pg_temp.schema_print('evidence'), (SELECT evidence FROM print_before),
  'no step wrote anything in the evidence schema: the hash chain of the work is untouched');
SELECT is(pg_temp.schema_print('audit'), (SELECT audit FROM print_before),
  'reading and acting in the defence leaves no row in the access log');

-- 9. A teacher who leaves the course loses the channel at once; the steps stay for retention.
UPDATE institution.course_member SET member_to = now()
 WHERE course_id = pg_temp.id('k1') AND user_id = pg_temp.id('vesna') AND member_to IS NULL;
SELECT is(pg_temp.seen('vesna'), 'ZD403: forbidden', 'Vesna, no longer a teacher of K1, reads nothing of the defence');
SELECT is(pg_temp.act('vesna', 11, 0, 'open', 'Pitanje?', 'claim'), 'ZD403: forbidden', 'nor acts in it');
SELECT matches(pg_temp.seen('marko'), '^1\.1 open \| ', 'Marko, still a teacher of K1, reads on');

-- 10. The steps go with the document, only through the retention role.
SELECT matches(pg_temp.ask('marko', $$ SELECT collaboration.delete_work_defence('doc-a', {fak_a}) $$), '^42501',
  'the web role cannot call the retention delete');
SET LOCAL ROLE ductus_identity;
INSERT INTO collaboration.work_defence_event (institution_id, document_id, assignment_id, owner_id, author_id, round_no, step, kind, body, anchor)
VALUES (pg_temp.id('fak_b'), 'doc-b', pg_temp.id('z3'), pg_temp.id('tomo'), pg_temp.id('petra'), 1, 1, 'open', 'Pitanje uz rad iz K3.',
        (SELECT val FROM span WHERE name = 'claim'));
RESET ROLE;
SET LOCAL ROLE ductus_retention;
SELECT collaboration.delete_work_defence('doc-b', pg_temp.id('fak_a'));
SELECT collaboration.delete_work_defence('doc-a', pg_temp.id('fak_a'));
RESET ROLE;
SELECT is((SELECT count(*) FROM collaboration.work_defence_event WHERE document_id = 'doc-a'), 0::bigint,
  'after the retention delete no step of the document is left');
SELECT is((SELECT count(*) FROM collaboration.work_defence_event WHERE document_id = 'doc-b'), 1::bigint,
  'a delete with another institution leaves the other document''s steps alone');

-- 11. The retention sweep finds the defence of a work that is gone, and keeps
-- that of a work that exists.
SET LOCAL ROLE ductus_identity;
INSERT INTO collaboration.work_defence_event (institution_id, document_id, assignment_id, owner_id, author_id, round_no, step, kind, body, anchor)
VALUES (pg_temp.id('fak_a'), 'doc-gone-defence', pg_temp.id('z1'), pg_temp.id('ana'), pg_temp.id('vesna'), 1, 1, 'open', 'Siroče.',
        (SELECT val FROM span WHERE name = 'claim')),
       (pg_temp.id('fak_a'), 'doc-gone-defence', pg_temp.id('z1'), pg_temp.id('ana'), pg_temp.id('vesna'), 1, 2, 'stop', NULL, NULL);
-- The sweep this migration replaces is that of 20261223870000: a defence
-- question of the same gone work still goes with it.
INSERT INTO collaboration.teacher_defence_question (institution_id, document_id, assignment_id, owner_id, author_id, body)
VALUES (pg_temp.id('fak_a'), 'doc-gone-defence', pg_temp.id('z1'), pg_temp.id('ana'), pg_temp.id('vesna'), 'Pitanje rada kojeg više nema.');
RESET ROLE;
SELECT is(pg_temp.ask_as('ductus_retention', 'anon', $$ SELECT collaboration.purge_orphan_work_data()::text $$), '3',
  'the sweep counts the two steps and the question of the work that is gone');
SELECT is((SELECT count(*) FROM collaboration.work_defence_event WHERE document_id = 'doc-gone-defence'), 0::bigint,
  'the defence of the work that is gone is removed');
SELECT is((SELECT count(*) FROM collaboration.teacher_defence_question WHERE document_id = 'doc-gone-defence'), 0::bigint,
  'the question of the work that is gone is removed too: the sweep of 20261223870000 is kept');
SELECT is((SELECT count(*) FROM collaboration.work_defence_event WHERE document_id = 'doc-b'), 1::bigint,
  'the defence of an existing work stays');

SELECT * FROM finish();
ROLLBACK;
