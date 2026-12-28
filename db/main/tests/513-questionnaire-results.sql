-- STE-UPI-1-SRV (docs/contracts/questionnaire-results-v1.md): the results of a questionnaire
-- for its students. A teacher of the course publishes the results of a closed questionnaire
-- with at least 5 sheets and may take that back, and both leave a row in
-- audit.questionnaire_results_event; a student reads them only when the questionnaire was
-- meant for them (answered it, or was in the course while it was open), only as totals and
-- without small counts. Every other caller gets the refusal of an unknown questionnaire. Personas of institution.inc:
-- Vesna teacher of K1, Marko teacher of K2, Ana and Dora students of K1, Boris in no course,
-- Tomo a student and Petra a teacher of another institution, Nina an unconfirmed teacher.
-- Every text is invented.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/institution.inc
SELECT plan(166);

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
CREATE FUNCTION pg_temp.withdraw(p_actor text, p_name text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.code(p_actor, format('SELECT app.withdraw_questionnaire_results(%L)', pg_temp.q(p_name)))
$$;
CREATE FUNCTION pg_temp.results(p_actor text, p_name text) RETURNS text LANGUAGE sql AS $$
  SELECT substr(pg_temp.ask(p_actor, format('SELECT count(*)::text FROM app.student_questionnaire_results(%L)', pg_temp.q(p_name))), 1, 5)
$$;
CREATE FUNCTION pg_temp.listed(p_actor text) RETURNS text LANGUAGE sql AS $$
  SELECT substr(pg_temp.ask(p_actor, 'SELECT count(*)::text FROM app.student_questionnaire_results_list()'), 1, 5)
$$;

-- The trail of one questionnaire, oldest first; "?" for a row that names something else than it should.
CREATE FUNCTION pg_temp.trail(p_name text) RETURNS text LANGUAGE sql AS $$
  SELECT coalesce(string_agg(e.kind || ' ' || CASE WHEN e.course_id = pg_temp.id('k1') AND e.institution_id = p.institution_id
                                                    AND e.occurred_at >= now() THEN p.name ELSE '?' END, ', ' ORDER BY e.occurred_at), 'nothing')
    FROM audit.questionnaire_results_event e LEFT JOIN person p ON p.id = e.actor_id WHERE e.questionnaire_id = pg_temp.q(p_name)
$$;

-- The trail: owner, forced RLS and no right for anyone else.
SELECT row_eq(
  $$ SELECT relowner::regrole::text, relrowsecurity, relforcerowsecurity FROM pg_class WHERE oid = 'audit.questionnaire_results_event'::regclass $$,
  ROW('ductus_identity'::text, true, true), 'the identity role owns the trail and RLS is enabled and forced');
SELECT bag_eq(
  $$ SELECT polname::text, polroles::regrole[]::text FROM pg_policy WHERE polrelid = 'audit.questionnaire_results_event'::regclass $$,
  $$ VALUES ('questionnaire_results_event_owner', '{ductus_identity}') $$, 'the only policy is the owner''s');
SELECT is_empty(
  $$ SELECT r.rolname || ' ' || p.priv
       FROM (SELECT rolname::text FROM pg_roles WHERE rolname LIKE 'ductus\_%' AND rolname <> 'ductus_identity'
             UNION ALL SELECT 'public') r
      CROSS JOIN unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER']) p (priv)
      WHERE has_table_privilege(r.rolname, 'audit.questionnaire_results_event', p.priv) $$,
  'no role but the owner holds a right on the trail');
SELECT is((SELECT data_class::text FROM app.institution_exit_sources() WHERE source = 'audit.questionnaire_results_event'), '26',
  'the trail leaves with the institution');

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
SELECT is(pg_temp.publish('vesna', 'Glavni'), 'ZD409', 'nor with enough sheets while it is open');
SELECT throws_ok(format('UPDATE institution.questionnaire SET results_published_at = now() WHERE id = %L', pg_temp.q('Glavni')),
  'ZD409', 'conflict', 'nor by the owner of the table');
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
SELECT is(pg_temp.trail('Glavni') || ', ' || pg_temp.trail('Mali'), 'nothing, nothing', 'and leaves no row in the trail');
SELECT is(pg_temp.ask('vesna', format('SELECT app.publish_questionnaire_results(%L)::text', pg_temp.q('Glavni'))),
  current_date::text, 'Vesna publishes and gets the day');
SELECT is(pg_temp.ask('vesna', format('SELECT app.publish_questionnaire_results(%L)::text', pg_temp.q('Glavni'))),
  current_date::text, 'a repeat gives the same day');
SELECT is(pg_temp.trail('Glavni'), 'published vesna', 'the trail holds one publication and who made it');
SELECT is(pg_temp.ask('vesna', format('SELECT DISTINCT results_published_on::text FROM app.teacher_questionnaire(%L)',
  pg_temp.q('Glavni'))), current_date::text, 'the teacher sees the day');

-- The times do not change, also for the owner of the table.
SELECT throws_ok(format('UPDATE institution.questionnaire SET %s WHERE id = %L', c.change, pg_temp.q(c.name)), 'ZD409', 'conflict', c.label)
FROM (VALUES ('Glavni', 'results_published_at = now() - interval ''1 day''', 'the day of publishing does not change'),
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

-- The rule for small counts itself: sheets, answers, how many chose each option, step or value.
SELECT is(institution.questionnaire_counts_safe(c.responses, c.answers, c.counts::integer[]), c.shown, c.label)
FROM (VALUES
  (5, 5, '{}', true, 'five answers of five sheets: their number is shown'),
  (4, 4, '{}', false, 'four answers: not even their number'),
  (6, 5, '{}', false, 'one sheet skipped the question'),
  (9, 5, '{}', false, 'four sheets skipped the question'),
  (10, 5, '{}', true, 'five sheets skipped the question'),
  (5, 5, '{4,1}', false, 'four and one'),
  (10, 10, '{6,4}', false, 'six and four'),
  (10, 10, '{5,5}', true, 'five and five'),
  (11, 11, '{5,6,0}', true, 'nobody chose one of the options'),
  (12, 12, '{0,5,5,2}', false, 'one small step of a scale'),
  (15, 15, '{1,2,3,4,5}', false, 'one to four on a scale'),
  (12, 12, '{8,5}', false, 'more choices: four did not choose the first'),
  (12, 12, '{7,5}', true, 'more choices: five and seven did not choose'),
  (12, 12, '{12,6}', false, 'more choices: everyone chose the first'),
  (12, 12, '{12,0}', false, 'everyone answered the same'),
  (12, 11, '{6,5}', false, 'safe counts, but one sheet skipped the question'),
  (12, 12, NULL, NULL, 'no counts: not known, so not shown')
) AS c (responses, answers, counts, shown, label);

-- The totals.
CREATE FUNCTION pg_temp.cell(p_name text, p_ord integer, p_expr text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask('dora', format('SELECT coalesce((%s)::text, ''null'') FROM app.student_questionnaire_results(%L) WHERE ord = %s',
    p_expr, pg_temp.q(p_name), p_ord))
$$;
CREATE FUNCTION pg_temp.shown(p_name text, p_ord integer) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.cell(p_name, p_ord, 'coalesce(answer_count::text, ''-'') || '' '' || coalesce(options, steps, ''"-"'')::text || '' '' || coalesce(mean::text, ''-'')')
$$;
SELECT is(pg_temp.cell('Glavni', 1, 'response_count'), '5', 'five sheets came in');
SELECT is(pg_temp.shown('Glavni', c.ord), c.result, 'five sheets: ' || c.label)
FROM (VALUES (1, '5 "-" -', 'four and one choose: only the number of answers'),
             (2, '5 "-" -', 'more choices, two of them of one sheet: only the number of answers'),
             (3, '5 "-" -', 'small steps of a scale: no step and no mean'),
             (4, '5 "-" -', 'five different numbers: no mean'),
             (5, '5 "-" -', 'a text: only the number of answers'),
             (6, '- "-" -', 'four answers: no number at all')) AS c (ord, result, label);

-- Twelve sheets each. "Veliki" may be shown; in "Rubni" and "Isti" every question holds back something.
SELECT pg_temp.make(n) FROM unnest(ARRAY['Veliki', 'Rubni', 'Isti']) n;
SELECT is(pg_temp.state(n, 'open'), 'ok', n || ' is opened') FROM unnest(ARRAY['Veliki', 'Rubni', 'Isti']) n;
SELECT is((SELECT string_agg(DISTINCT pg_temp.code('vesna', format('SELECT app.manual_questionnaire_response(%L, %L)', pg_temp.q(x.name), x.sheet)), ',')
             FROM (SELECT 'Veliki' AS name, pg_temp.sheet('Veliki', CASE WHEN n <= 7 THEN 'da' ELSE 'ne' END,
                          CASE WHEN n <= 5 THEN '["voce"]' WHEN n <= 7 THEN '["voce","povrce"]' ELSE '["povrce"]' END::jsonb,
                          CASE WHEN n <= 5 THEN 1 ELSE 4 END, CASE WHEN n <= 6 THEN 2 ELSE 3 END,
                          -- Seven answer, all the same; five skip the question.
                          CASE WHEN n <= 7 THEN 'da' END) AS sheet FROM generate_series(1, 12) n
                   UNION ALL
                   SELECT 'Rubni', pg_temp.sheet('Rubni', CASE WHEN n <= 8 THEN 'da' ELSE 'ne' END,
                          -- Eight and six choose, so four did not choose the first.
                          CASE WHEN n <= 6 THEN '["voce"]' WHEN n <= 8 THEN '["voce","povrce"]' ELSE '["povrce"]' END::jsonb,
                          CASE WHEN n <= 5 THEN 1 WHEN n <= 10 THEN 2 ELSE 4 END, CASE WHEN n <= 11 THEN 0 ELSE 1 END,
                          -- Five and five, but two skip the question.
                          CASE WHEN n <= 5 THEN 'da' WHEN n <= 10 THEN 'ne' END) FROM generate_series(1, 12) n
                   UNION ALL
                   SELECT 'Isti', pg_temp.sheet('Isti', 'da', '["voce","lisce"]', 4, 0, 'ne') FROM generate_series(1, 12)) x),
  'ok', 'twelve sheets each');
SELECT is(pg_temp.state(n, 'closed') || ' ' || pg_temp.publish('vesna', n), 'ok ok', n || ' is closed and published')
FROM unnest(ARRAY['Veliki', 'Rubni', 'Isti']) n;
SELECT is(pg_temp.shown('Veliki', c.ord), c.result, 'twelve sheets: ' || c.label)
FROM (VALUES
  (1, '12 [{"code": "da", "count": 7, "label": "Da"}, {"code": "ne", "count": 5, "label": "Ne"}] -', 'one choice: the count of every option'),
  (2, '12 [{"code": "voce", "count": 7, "label": "Voće"}, {"code": "povrce", "count": 7, "label": "Povrće"}, {"code": "lisce", "count": 0, "label": "Lišće"}] -',
      'more choices: every option, also one nobody chose'),
  (3, '12 [{"count": 5, "value": 1}, {"count": 0, "value": 2}, {"count": 0, "value": 3}, {"count": 7, "value": 4}] 2.75',
      'a scale: every step and the mean'),
  (4, '12 "-" 2.5', 'a number: the mean and no list of the values'),
  (5, '12 "-" -', 'a text: only the number of answers'),
  (6, '7 "-" -', 'five skipped the question and the rest answered the same: only the number of answers')) AS c (ord, result, label);
SELECT is(pg_temp.shown('Rubni', c.ord), c.result, 'small counts: ' || c.label)
FROM (VALUES (1, '12 "-" -', 'eight and four'), (2, '12 "-" -', 'four did not choose an option'),
             (3, '12 "-" -', 'one small step hides the steps and the mean'), (4, '12 "-" -', 'one different number hides the mean'),
             (6, '- "-" -', 'two skipped the question')) AS c (ord, result, label);
SELECT is(pg_temp.shown('Isti', ord), '12 "-" -', 'everyone answered the same: only the number of answers, question ' || ord)
FROM unnest(ARRAY[1, 2, 3, 4, 6]) ord;
SELECT is(pg_temp.withdraw('vesna', n), 'ok', n || ' is taken back') FROM unnest(ARRAY['Veliki', 'Rubni', 'Isti']) n;
SELECT is(pg_temp.ask('ana', format('SELECT bool_or(r::text LIKE ''%%Tajna%%'')::text FROM app.student_questionnaire_results(%L) r', pg_temp.q('Glavni'))),
  'false', 'no free text is in the results');

-- Taking the publication back: the relation first, and a refusal changes nothing.
SELECT is(pg_temp.withdraw(c.actor, 'Glavni'), c.result, format('%s withdraws: %s', c.actor, c.result))
FROM (VALUES ('marko', 'ZD404'), ('ana', 'ZD404'), ('dora', 'ZD404'), ('boris', 'ZD404'), ('nina', 'ZD404'),
             ('tomo', 'ZD404'), ('petra', 'ZD404'), ('anon', 'ZD401')) AS c (actor, result);
SELECT is(pg_temp.code('vesna', 'SELECT app.withdraw_questionnaire_results(gen_random_uuid())'), 'ZD404', 'withdraws an unknown questionnaire');
SELECT is(pg_temp.code('vesna', 'SELECT app.withdraw_questionnaire_results(NULL)'), 'ZD404', 'withdraws no questionnaire');
SELECT is(pg_temp.results('ana', 'Glavni'), '6', 'after the refusals Ana still reads');
SELECT is(pg_temp.trail('Glavni'), 'published vesna', 'and the trail has nothing new');
SELECT is(pg_temp.withdraw('vesna', 'Glavni'), 'ok', 'Vesna takes the publication back');
SELECT is(pg_temp.results(c.actor, 'Glavni'), 'ZD404', format('withdrawn: %s reads: ZD404', c.actor)) FROM (VALUES ('ana'), ('dora')) AS c (actor);
SELECT is(pg_temp.listed(c.actor), '0', format('withdrawn: %s lists nothing', c.actor)) FROM (VALUES ('ana'), ('dora')) AS c (actor);
SELECT is(pg_temp.ask('vesna', format('SELECT DISTINCT coalesce(results_published_on::text, ''nije'') FROM app.teacher_questionnaire(%L)',
  pg_temp.q('Glavni'))), 'nije', 'withdrawn: the teacher sees that the results are not published');
SELECT is(pg_temp.withdraw('vesna', c.name), 'ok', c.label)
FROM (VALUES ('Glavni', 'a repeat changes nothing'), ('Mali', 'nor does a withdrawal without a publication')) AS c (name, label);
SELECT is(pg_temp.trail('Glavni'), 'published vesna, withdrawn vesna', 'the trail holds the withdrawal once and who made it');
SELECT is(pg_temp.trail('Mali'), 'nothing', 'a withdrawal without a publication is not in the trail');
SELECT is((SELECT array_agg(state || ' ' || (closed_at IS NOT NULL)::text)::text FROM institution.questionnaire WHERE id IN (pg_temp.q('Glavni'), pg_temp.q('Mali'))),
  '{"closed true","closed true"}', 'the questionnaires stay closed');
SELECT is(pg_temp.publish('vesna', 'Mali'), 'ZD409', 'and the small one is still too small');
SELECT is(pg_temp.publish('vesna', 'Glavni'), 'ok', 'Vesna publishes again');
SELECT is(pg_temp.results('ana', 'Glavni'), '6', 'and Ana reads again');
SELECT is(pg_temp.trail('Glavni'), 'published vesna, withdrawn vesna, published vesna', 'the trail keeps every step');

-- The trail stays as written, also for its owner, and no caller reaches it.
SELECT is(pg_temp.ask_as('ductus_identity', 'anon', q), 'ZD403: append-only row', q)
FROM unnest(ARRAY['UPDATE audit.questionnaire_results_event SET kind = ''withdrawn''', 'DELETE FROM audit.questionnaire_results_event',
                  'TRUNCATE audit.questionnaire_results_event']) q;
SELECT is(pg_temp.ask(a, 'SELECT count(*) FROM audit.questionnaire_results_event'), '42501: permission denied for schema audit', a || ' does not read the trail')
FROM unnest(ARRAY['vesna', 'ana', 'marko', 'petra', 'anon']) a;
SELECT is(pg_temp.ask('vesna', $$ INSERT INTO audit.questionnaire_results_event (institution_id, course_id, questionnaire_id, kind, actor_id, occurred_at)
  SELECT {fak_a}, {k1}, id, 'published', {vesna}, now() FROM institution.questionnaire $$),
  '42501: permission denied for schema audit', 'the web role cannot write the trail');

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

-- A student of then who teaches the course now has the results as a teacher, not in the student's list.
UPDATE institution.course_member SET member_to = now()
 WHERE course_id = pg_temp.id('k1') AND user_id = (SELECT id FROM person WHERE name = 'ana') AND member_to IS NULL;
INSERT INTO institution.course_member (course_id, institution_id, user_id, role)
SELECT pg_temp.id('k1'), p.institution_id, p.id, 'teacher' FROM person p WHERE p.name = 'ana';
SELECT is(pg_temp.listed('ana'), '0', 'Ana teaches the course now and lists nothing');

-- The table itself refuses a publication of a questionnaire that is not closed.
SELECT pg_temp.make('Nacrt');
ALTER TABLE institution.questionnaire DISABLE TRIGGER questionnaire_guard;
SELECT throws_ok(format('UPDATE institution.questionnaire SET results_published_at = now() WHERE id = %L', pg_temp.q('Nacrt')),
  '23514', NULL, 'without the trigger the constraint holds');
ALTER TABLE institution.questionnaire ENABLE TRIGGER questionnaire_guard;

SELECT * FROM finish();
ROLLBACK;
