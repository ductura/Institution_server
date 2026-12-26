-- STE-UPI-1-SRV (docs/contracts/questionnaire-results-v1.md): the results of a questionnaire
-- for its students. A teacher of the course publishes the results of a closed questionnaire
-- with at least 5 sheets, once; a student reads them only when the questionnaire was meant
-- for them (answered it, or was in the course while it was open) and only as totals. Every
-- other caller gets the refusal of an unknown questionnaire. Personas of institution.inc:
-- Vesna teacher of K1, Marko teacher of K2, Ana and Dora students of K1, Boris in no course,
-- Tomo a student and Petra a teacher of another institution, Nina an unconfirmed teacher.
-- Every text is invented.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/institution.inc
SELECT plan(80);

CREATE FUNCTION pg_temp.code(p_actor text, p_sql text) RETURNS text
LANGUAGE sql AS $$
  SELECT CASE WHEN r ~ '^[0-9A-Z]{5}: ' THEN substr(r, 1, 5) ELSE 'ok' END FROM (SELECT pg_temp.ask(p_actor, p_sql) AS r) x
$$;
CREATE TEMP TABLE qn (name text, id text);
GRANT SELECT ON qn TO PUBLIC;
CREATE FUNCTION pg_temp.q(p_name text) RETURNS uuid LANGUAGE sql AS $$ SELECT id::uuid FROM qn WHERE name = p_name $$;
CREATE FUNCTION pg_temp.make(p_name text) RETURNS void LANGUAGE sql AS $$
  INSERT INTO qn SELECT p_name, pg_temp.ask('vesna', format('SELECT app.create_questionnaire({k1}, %L, %L)', p_name, $q$[
    {"kind": "single", "text": "Kompostirate li kod kuće?", "options": [{"code": "da", "label": "Da"}, {"code": "ne", "label": "Ne"}]},
    {"kind": "multiple", "text": "Što stavljate u kompost?", "options": [{"code": "voce", "label": "Voće"}, {"code": "povrce", "label": "Povrće"}, {"code": "lisce", "label": "Lišće"}]},
    {"kind": "scale", "text": "Koliko je kompostiranje naporno?", "scale": {"min": 1, "max": 4}},
    {"kind": "number", "text": "Koliko kilograma mjesečno?"},
    {"kind": "text", "text": "Što biste promijenili?"},
    {"kind": "single", "text": "Imate li vrt?", "options": [{"code": "da", "label": "Da"}, {"code": "ne", "label": "Ne"}]}
  ]$q$))
$$;
-- A sheet: the answers of questions 1 to 5, and of question 6 when given.
CREATE FUNCTION pg_temp.sheet(p_name text, p_single text, p_multiple jsonb, p_scale integer, p_number numeric, p_last text DEFAULT NULL)
RETURNS text LANGUAGE sql AS $$
  SELECT jsonb_agg(jsonb_build_object('questionId', x.id, 'value', v.value))::text
    FROM institution.questionnaire_question x
    JOIN (VALUES (1, to_jsonb(p_single)), (2, p_multiple), (3, to_jsonb(p_scale)), (4, to_jsonb(p_number)),
                 (5, to_jsonb('Tajna rečenica'::text)), (6, to_jsonb(p_last))) v (ord, value) ON v.ord = x.ord
   WHERE x.questionnaire_id = pg_temp.q(p_name) AND v.value IS NOT NULL
$$;
CREATE FUNCTION pg_temp.state(p_name text, p_state text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.code('vesna', format('SELECT app.set_questionnaire_state(%L, %L)', pg_temp.q(p_name), p_state))
$$;
CREATE FUNCTION pg_temp.publish(p_actor text, p_name text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.code(p_actor, format('SELECT app.publish_questionnaire_results(%L)', pg_temp.q(p_name)))
$$;
CREATE FUNCTION pg_temp.results(p_actor text, p_name text) RETURNS text LANGUAGE sql AS $$
  SELECT substr(pg_temp.ask(p_actor, format('SELECT count(*)::text FROM app.student_questionnaire_results(%L)', pg_temp.q(p_name))), 1, 5)
$$;
CREATE FUNCTION pg_temp.listed(p_actor text) RETURNS text LANGUAGE sql AS $$
  SELECT substr(pg_temp.ask(p_actor, 'SELECT count(*)::text FROM app.student_questionnaire_results_list()'), 1, 5)
$$;

SELECT pg_temp.make('Glavni');
SELECT pg_temp.make('Mali');

-- A draft and an open questionnaire are not published.
SELECT is(pg_temp.publish('vesna', 'Glavni'), 'ZD409', 'the results of a draft are not published');
SELECT is((SELECT opened_at IS NULL AND closed_at IS NULL FROM institution.questionnaire WHERE id = pg_temp.q('Glavni')), true,
  'a draft was neither opened nor closed');
SELECT is(pg_temp.state('Glavni', 'open'), 'ok', 'Vesna opens the questionnaire');
SELECT is(pg_temp.state('Mali', 'open'), 'ok', 'and the small one');
SELECT is((SELECT opened_at IS NOT NULL AND closed_at IS NULL FROM institution.questionnaire WHERE id = pg_temp.q('Glavni')), true,
  'opening is remembered');

-- Five sheets: Ana, and four by hand; Dora does not answer. Question 6 has four answers only.
SELECT is(pg_temp.code('ana', format('SELECT app.submit_questionnaire_response(%L, %L)', pg_temp.q('Glavni'),
  pg_temp.sheet('Glavni', 'da', '["voce","lisce"]', 4, 2.5))), 'ok', 'Ana answers');
SELECT is(pg_temp.code('vesna', format('SELECT app.manual_questionnaire_response(%L, %L)', pg_temp.q('Glavni'),
  pg_temp.sheet('Glavni', s.single, s.multiple::jsonb, s.scale, s.number, 'da'))), 'ok', 'a sheet by hand: ' || s.number)
FROM (VALUES ('da', '["voce"]', 1, 1), ('da', '["voce","povrce"]', 1, 2), ('ne', '["voce"]', 2, 3)) AS s (single, multiple, scale, number);
SELECT is(pg_temp.publish('vesna', 'Glavni'), 'ZD409', 'the results of an open questionnaire are not published');
SELECT is(pg_temp.code('vesna', format('SELECT app.manual_questionnaire_response(%L, %L)', pg_temp.q('Glavni'),
  pg_temp.sheet('Glavni', 'da', '["voce"]', 4, 4, 'ne'))), 'ok', 'the fifth sheet');
-- The small one: four sheets.
SELECT is(pg_temp.code('vesna', format('SELECT app.manual_questionnaire_response(%L, %L)', pg_temp.q('Mali'),
  pg_temp.sheet('Mali', 'da', '["voce"]', 1, n))), 'ok', 'a sheet of the small one: ' || n)
FROM generate_series(1, 4) n;
SELECT is(pg_temp.state('Glavni', 'closed'), 'ok', 'Vesna closes the questionnaire');
SELECT is(pg_temp.state('Mali', 'closed'), 'ok', 'and the small one');
SELECT is((SELECT closed_at IS NOT NULL FROM institution.questionnaire WHERE id = pg_temp.q('Glavni')), true, 'closing is remembered');

-- Closed but not published: nobody reads.
SELECT is(pg_temp.results(c.actor, 'Glavni'), c.result, format('not published: %s reads: %s', c.actor, c.result))
FROM (VALUES ('ana', 'ZD404'), ('dora', 'ZD404'), ('vesna', 'ZD404'), ('anon', 'ZD401')) AS c (actor, result);
SELECT is(pg_temp.listed('ana'), '0', 'not published: Ana lists nothing');
SELECT is(pg_temp.ask('vesna', format('SELECT DISTINCT coalesce(results_published_on::text, ''nije'') FROM app.teacher_questionnaire(%L)',
  pg_temp.q('Glavni'))), 'nije', 'the teacher sees that the results are not published');

-- Publishing: the relation first, then the least number of sheets.
SELECT is(pg_temp.publish(c.actor, 'Glavni'), c.result, format('%s publishes: %s', c.actor, c.result))
FROM (VALUES ('marko', 'ZD404'), ('ana', 'ZD404'), ('dora', 'ZD404'), ('boris', 'ZD404'), ('nina', 'ZD404'),
             ('tomo', 'ZD404'), ('petra', 'ZD404'), ('anon', 'ZD401')) AS c (actor, result);
SELECT is(pg_temp.code('vesna', 'SELECT app.publish_questionnaire_results(gen_random_uuid())'), 'ZD404', 'an unknown questionnaire');
SELECT is(pg_temp.code('vesna', 'SELECT app.publish_questionnaire_results(NULL)'), 'ZD404', 'no questionnaire');
SELECT is(pg_temp.publish('vesna', 'Mali'), 'ZD409', 'four sheets are too few');
SELECT is((SELECT count(*)::integer FROM institution.questionnaire WHERE results_published_at IS NOT NULL), 0,
  'a refusal publishes nothing');
SELECT is(pg_temp.ask('vesna', format('SELECT app.publish_questionnaire_results(%L)::text', pg_temp.q('Glavni'))),
  current_date::text, 'Vesna publishes and gets the day');
SELECT is(pg_temp.ask('vesna', format('SELECT app.publish_questionnaire_results(%L)::text', pg_temp.q('Glavni'))),
  current_date::text, 'a repeat gives the same day');
SELECT is(pg_temp.ask('vesna', format('SELECT DISTINCT results_published_on::text FROM app.teacher_questionnaire(%L)',
  pg_temp.q('Glavni'))), current_date::text, 'the teacher sees the day');

-- One way, also for the owner of the table.
SELECT throws_ok(format('UPDATE institution.questionnaire SET %s WHERE id = %L', c.change, pg_temp.q(c.name)), 'ZD409', 'conflict', c.label)
FROM (VALUES ('Glavni', 'results_published_at = NULL', 'published results are not taken back'),
             ('Glavni', 'results_published_at = now() - interval ''1 day''', 'the day of publishing does not change'),
             ('Glavni', 'closed_at = now() + interval ''1 day''', 'the time of closing does not change'),
             ('Mali', 'opened_at = NULL', 'the time of opening does not change')) AS c (name, change, label);

-- Who came when: Boris joins K1 after the questionnaire closed, Nina was there while it was open
-- and is not a member any more, Iva left before it was opened and came back after it closed.
INSERT INTO institution.course_member (course_id, institution_id, user_id, role, member_from, member_to)
SELECT pg_temp.id('k1'), p.institution_id, p.id, 'student', now() + m.f::interval, now() + m.t::interval
FROM (VALUES ('boris', '1 hour', NULL), ('nina', '-1 hour', '1 hour'),
             ('iva', '-2 hours', '-1 hour'), ('iva', '1 hour', NULL)) AS m (name, f, t)
JOIN person p USING (name);

-- Published: only those it was meant for, and only while they are in the course.
SELECT is(pg_temp.results(c.actor, 'Glavni'), c.result, format('published: %s reads: %s', c.actor, c.result))
FROM (VALUES ('ana', '6'), ('dora', '6'), ('boris', 'ZD404'), ('iva', 'ZD404'), ('vesna', 'ZD404'),
             ('marko', 'ZD404'), ('nina', 'ZD404'), ('tomo', 'ZD404'), ('petra', 'ZD404'), ('anon', 'ZD401')) AS c (actor, result);
SELECT is(pg_temp.listed(c.actor), c.result, format('published: %s lists: %s', c.actor, c.result))
FROM (VALUES ('ana', '1'), ('dora', '1'), ('boris', '0'), ('iva', '0'), ('vesna', '0'), ('marko', '0'),
             ('nina', '0'), ('tomo', '0'), ('petra', '0'), ('anon', 'ZD401')) AS c (actor, result);
SELECT is(pg_temp.results('ana', 'Mali'), 'ZD404', 'the small one is not published, so it is the same refusal');
SELECT is(pg_temp.code('ana', 'SELECT count(*) FROM app.student_questionnaire_results(gen_random_uuid())'), 'ZD404', 'an unknown questionnaire');
SELECT is(pg_temp.ask('dora', 'SELECT title || '' '' || published_on || '' '' || (course_id = {k1})::text FROM app.student_questionnaire_results_list()'),
  'Glavni ' || current_date || ' true', 'the list names the questionnaire, the day and the course');

-- The totals.
CREATE FUNCTION pg_temp.cell(p_ord integer, p_expr text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask('ana', format('SELECT coalesce((%s)::text, ''null'') FROM app.student_questionnaire_results(%L) WHERE ord = %s',
    p_expr, pg_temp.q('Glavni'), p_ord))
$$;
SELECT is(pg_temp.cell(1, 'response_count'), '5', 'five sheets came in');
SELECT is(pg_temp.cell(1, 'options'),
  '[{"code": "da", "count": 4, "label": "Da"}, {"code": "ne", "count": 1, "label": "Ne"}]', 'one choice: the count of every option');
SELECT is(pg_temp.cell(2, 'options'),
  '[{"code": "voce", "count": 5, "label": "Voće"}, {"code": "povrce", "count": 1, "label": "Povrće"}, {"code": "lisce", "count": 1, "label": "Lišće"}]',
  'more choices: the count of every option');
SELECT is(pg_temp.cell(3, 'steps'),
  '[{"count": 2, "value": 1}, {"count": 1, "value": 2}, {"count": 0, "value": 3}, {"count": 2, "value": 4}]',
  'a scale: every step, also one without an answer');
SELECT is(pg_temp.cell(3, 'mean'), '2.4', 'a scale: the mean');
SELECT is(pg_temp.cell(4, 'mean'), '2.5', 'a number: the mean');
SELECT is(pg_temp.cell(4, 'coalesce(options, steps)'), 'null', 'a number: no list of the values');
SELECT is(pg_temp.cell(5, 'answer_count || '' '' || (options IS NULL AND steps IS NULL AND mean IS NULL)::text'), '5 true',
  'a text: only the number of answers');
SELECT is(pg_temp.cell(6, 'answer_count IS NULL AND options IS NULL AND steps IS NULL AND mean IS NULL'), 'true',
  'a question with four answers has no number at all');
SELECT is(pg_temp.ask('ana', format('SELECT bool_or(r::text LIKE ''%%Tajna%%'')::text FROM app.student_questionnaire_results(%L) r', pg_temp.q('Glavni'))),
  'false', 'no free text is in the results');

-- A questionnaire of before this change has no times: only its participants read it.
ALTER TABLE institution.questionnaire DISABLE TRIGGER questionnaire_guard;
UPDATE institution.questionnaire SET opened_at = NULL, closed_at = NULL WHERE id = pg_temp.q('Glavni');
ALTER TABLE institution.questionnaire ENABLE TRIGGER questionnaire_guard;
SELECT is(pg_temp.results(c.actor, 'Glavni'), c.result, format('without the times: %s reads: %s', c.actor, c.result))
FROM (VALUES ('ana', '6'), ('dora', 'ZD404')) AS c (actor, result);

-- Leaving the course ends the access of a participant too.
UPDATE institution.course_member SET member_to = now()
 WHERE course_id = pg_temp.id('k1') AND user_id = (SELECT id FROM person WHERE name = 'ana');
SELECT is(pg_temp.results('ana', 'Glavni'), 'ZD404', 'Ana left the course and reads nothing');
SELECT is(pg_temp.listed('ana'), '0', 'and lists nothing');

SELECT * FROM finish();
ROLLBACK;
