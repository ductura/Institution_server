-- KOL-SRV-PRAVILA (Ductus#2064 c.7464877770; Daniel 6 Dec 2026, "Stranica kolegija"): the teacher
-- enters the rules of the course page ("Kako se polaže"), institution.set_course_passing_rules, and
-- the gate of the teacher's read, institution.course_rules_editor. Only the open holder or a member
-- of the teaching team, with a confirmed teacher role, within their institution (C-23). Personas of
-- institution.inc: Vesna teacher of K1, Marko teacher of K2 (fak-a), Ana and Dora students in K1,
-- Boris in no course, Iva administrator of fak-a, Nina with an unconfirmed teacher role; Petra
-- teacher of K3 and Tomo student in K3, both of fak-b. Synthetic data only.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/institution.inc
SELECT no_plan();

-- Sets the rules of p_course as p_actor: 'true', 'false' or the error ('ZD422: invalid rules').
CREATE FUNCTION pg_temp.put(p_actor text, p_rules jsonb, p_course text DEFAULT 'k1') RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format('SELECT institution.set_course_passing_rules({%s}, %L::jsonb)::text',
                                     p_course, p_rules::text))
$$;
-- Empty rules with the members of p_patch in place.
CREATE FUNCTION pg_temp.rules(p_patch jsonb) RETURNS jsonb LANGUAGE sql AS $$
  SELECT '{"elements": [], "gradeScale": [], "passThreshold": null, "passThresholdUnit": null,
           "signatureCondition": null, "examCondition": null, "partialValidity": null}'::jsonb || p_patch
$$;
CREATE FUNCTION pg_temp.with(p_member text, p_value jsonb) RETURNS jsonb LANGUAGE sql AS $$
  SELECT pg_temp.rules(jsonb_build_object(p_member, p_value))
$$;
-- Rules with one element (Kolokvij, 30 points) with the members of p_patch in place.
CREATE FUNCTION pg_temp.element(p_patch jsonb) RETURNS jsonb LANGUAGE sql AS $$
  SELECT pg_temp.with('elements', jsonb_build_array(
    '{"name": "Kolokvij", "points": 30, "sharePercent": null, "threshold": null, "thresholdUnit": null,
      "week": null, "date": null}'::jsonb || p_patch))
$$;
CREATE FUNCTION pg_temp.element(p_member text, p_value jsonb) RETURNS jsonb LANGUAGE sql AS $$
  SELECT pg_temp.element(jsonb_build_object(p_member, p_value))
$$;
CREATE FUNCTION pg_temp.code(p_answer text) RETURNS text LANGUAGE sql AS $$ SELECT split_part(p_answer, ':', 1) $$;

CREATE TEMP TABLE sample (rules jsonb);
INSERT INTO sample VALUES ('{
  "elements": [
    {"name": "Kolokvij 1", "points": 30, "sharePercent": 30, "threshold": 15, "thresholdUnit": "points", "week": 8, "date": "2026-11-20"},
    {"name": "Seminar", "points": 20, "sharePercent": 20, "threshold": 50, "thresholdUnit": "percent", "week": null, "date": null},
    {"name": "Završni ispit", "points": 50, "sharePercent": 50, "threshold": null, "thresholdUnit": null, "week": 15, "date": null}
  ],
  "gradeScale": [{"grade": "1", "minPoints": null}, {"grade": "2", "minPoints": 50}, {"grade": "3", "minPoints": 62.5},
                 {"grade": "4", "minPoints": 75}, {"grade": "5", "minPoints": 88}],
  "passThreshold": 50,
  "passThresholdUnit": "points",
  "signatureCondition": "Prisutnost na 70 % nastave.",
  "examCondition": null,
  "partialValidity": "Položeni kolokvij vrijedi do kraja akademske godine."
}');
GRANT SELECT ON sample TO PUBLIC;
CREATE FUNCTION pg_temp.sample() RETURNS jsonb LANGUAGE sql AS $$ SELECT rules FROM sample $$;

-- 1. The catalogue: two definers for the web process; the helpers for nobody else.
SELECT is(
  (SELECT string_agg(p.proname || CASE WHEN p.prosecdef THEN ' definer' ELSE '' END
          || CASE WHEN has_function_privilege('ductus_app', p.oid, 'EXECUTE') THEN ' app' ELSE '' END
          || CASE WHEN has_function_privilege('ductus_test_stranger', p.oid, 'EXECUTE') THEN ' stranger' ELSE '' END,
          ' | ' ORDER BY p.proname)
   FROM pg_proc p
   WHERE p.pronamespace = 'institution'::regnamespace
     AND p.proname IN ('course_passing_rules_of', 'course_rules_editor', 'course_rules_role',
                       'is_course_passing_rules', 'is_course_rule_amount', 'is_course_rule_string',
                       'is_course_rule_threshold', 'set_course_passing_rules', 'utf16_length')),
  'course_passing_rules_of | course_rules_editor definer app | course_rules_role | is_course_passing_rules'
    || ' | is_course_rule_amount | is_course_rule_string | is_course_rule_threshold'
    || ' | set_course_passing_rules definer app | utf16_length',
  'the writer and the gate are definers for ductus_app; the helpers are executable by nobody');

-- 2. Who may write: the team member and the holder; anyone else of fak-a ZD403, fak-b ZD404.
SELECT is(pg_temp.code(pg_temp.put(c.actor, pg_temp.sample())), c.result,
  format('%s sets the rules of K1: %s', c.actor, c.result))
FROM (VALUES ('ana', 'ZD403'), ('dora', 'ZD403'), ('marko', 'ZD403'), ('iva', 'ZD403'), ('boris', 'ZD403'),
             ('nina', 'ZD403'), ('petra', 'ZD404'), ('tomo', 'ZD404'), ('lea', 'ZD404'), ('anon', 'ZD401'),
             ('expired', 'ZD401'), ('unknown', 'ZD401')) AS c (actor, result);
SELECT is(pg_temp.ask('ana', 'SELECT has_assessment::text FROM institution.course_page({k1})'), 'false',
  'after every refusal K1 still has no rules');
SELECT is(pg_temp.code(pg_temp.put('vesna', pg_temp.sample(), 'k3')), 'ZD404', 'Vesna gets ZD404 for K3 of fak-b');
SELECT is(pg_temp.code(pg_temp.put('vesna', pg_temp.sample(), 'nobody')), 'ZD404', 'an unknown course is ZD404');
SELECT is(pg_temp.code(pg_temp.ask('vesna', 'SELECT institution.set_course_passing_rules(NULL, ''{}'')::text')),
  'ZD404', 'a null course is ZD404');
SELECT is(pg_temp.code(pg_temp.put('vesna', pg_temp.sample(), 'k2')), 'ZD403', 'Vesna gets ZD403 for K2, not her course');
SELECT is(pg_temp.code(pg_temp.put('tomo', pg_temp.sample(), 'k3')), 'ZD403', 'Tomo, a student of K3, gets ZD403');
SELECT is(pg_temp.put('petra', pg_temp.sample(), 'k3'), 'true', 'Petra, the teacher of K3, sets its rules');

SELECT is(pg_temp.put('vesna', pg_temp.sample()), 'true', 'Vesna, a member of the team of K1, sets its rules');
SELECT is(pg_temp.ask('ana', $$ SELECT ROW(has_assessment, pass_threshold, pass_threshold_unit, signature_condition,
    exam_condition, entered_by_role)::text FROM institution.course_page({k1}) $$),
  '(t,50.00,points,"Prisutnost na 70 % nastave.",,teacher)', 'Ana reads them; the team member is recorded as teacher');
SELECT is(pg_temp.ask('ana', 'SELECT elements::text FROM institution.course_page({k1})'),
  '[{"name": "Kolokvij 1", "week": 8, "dueOn": "2026-11-20", "points": 30.00, "threshold": 15.00, "sharePercent": 30.00, "thresholdUnit": "points"}, '
    || '{"name": "Seminar", "week": null, "dueOn": null, "points": 20.00, "threshold": 50.00, "sharePercent": 20.00, "thresholdUnit": "percent"}, '
    || '{"name": "Završni ispit", "week": 15, "dueOn": null, "points": 50.00, "threshold": null, "sharePercent": 50.00, "thresholdUnit": null}]',
  'the elements are kept in the order given');
SELECT is(pg_temp.ask('ana', 'SELECT grade_scale::text FROM institution.course_page({k1})'),
  '[{"grade": "5", "minPoints": 88.00}, {"grade": "4", "minPoints": 75.00}, {"grade": "3", "minPoints": 62.50}, '
    || '{"grade": "2", "minPoints": 50.00}, {"grade": "1", "minPoints": null}]',
  'the grade scale is kept');
SELECT is(pg_temp.ask('ana', 'SELECT has_assessment::text FROM institution.course_page({k2})'), 'ZD403: forbidden',
  'the rules of K1 do not open K2 to Ana');

-- A teacher of only a seminar group of K1 (Marko, teacher of K2) reads its course page as a teacher but
-- never writes its rules, as a collaborator never manages its groups (20261119170000).
INSERT INTO ref VALUES ('rules-g1', '00000000-0000-4000-8000-000000324b01');
INSERT INTO institution.seminar_group (id, course_id, institution_id, name, created_by)
VALUES (pg_temp.id('rules-g1'), pg_temp.id('k1'), pg_temp.id('fak_a'), 'Grupa pravila', pg_temp.id('vesna'));
INSERT INTO institution.seminar_group_teacher (group_id, course_id, institution_id, user_id, assigned_by)
VALUES (pg_temp.id('rules-g1'), pg_temp.id('k1'), pg_temp.id('fak_a'), pg_temp.id('marko'), pg_temp.id('vesna'));
SELECT is(pg_temp.ask('marko', 'SELECT relation FROM institution.course_page({k1})'), 'teacher',
  'Marko, a teacher of only a seminar group of K1, reads its course page as a teacher');
SELECT is(pg_temp.code(pg_temp.put('marko', jsonb_set(pg_temp.sample(), '{examCondition}', '"Grupa."'))), 'ZD403',
  'Marko, a teacher of only a seminar group of K1, gets ZD403 for its rules');
SELECT is(pg_temp.code(pg_temp.ask('marko', 'SELECT institution.course_rules_editor({k1})')), 'ZD403',
  'nor does he pass the gate of the teacher''s read');
SELECT is(pg_temp.ask('ana', 'SELECT exam_condition IS NULL FROM institution.course_page({k1})'), 'true',
  'the rules of K1 stay as Vesna entered them');

-- 3. Idempotent: the same rules again change nothing, not even who entered them and when.
UPDATE institution.course_assessment SET entered_at = '2026-12-01 09:30:00+00' WHERE course_id = pg_temp.id('k1');
INSERT INTO institution.course_holder (course_id, institution_id, user_id, assigned_by)
VALUES (pg_temp.id('k1'), pg_temp.id('fak_a'), pg_temp.id('marko'), pg_temp.id('iva'));
SELECT is(pg_temp.put('marko', pg_temp.sample()), 'false', 'Marko, the holder of K1, sets the same rules: no change');
SELECT is(pg_temp.ask('ana', $$ SELECT ROW(entered_by_role, entered_at = '2026-12-01 09:30:00+00')::text
    FROM institution.course_page({k1}) $$), '(teacher,t)', 'who entered them and when stay as they were');
SELECT is(pg_temp.put('marko', jsonb_set(pg_temp.sample(), '{examCondition}', '"Položen kolokvij."')), 'true',
  'Marko changes one condition');
SELECT is(pg_temp.ask('ana', $$ SELECT ROW(entered_by_role, entered_at > '2026-12-01 09:30:00+00', exam_condition)::text
    FROM institution.course_page({k1}) $$), '(holder,t,"Položen kolokvij.")', 'now the holder entered them, just now');
SELECT is(pg_temp.ask('marko', 'SELECT institution.course_rules_editor({k1})'), 'holder', 'Marko writes K1 as its holder');
SELECT is(pg_temp.ask('vesna', 'SELECT institution.course_rules_editor({k1})'), 'teacher', 'Vesna writes K1 as a teacher');
-- An ended holding or a revoked teacher role no longer writes.
UPDATE institution.course_holder SET valid_to = statement_timestamp()
 WHERE course_id = pg_temp.id('k1') AND user_id = pg_temp.id('marko');
SELECT is(pg_temp.code(pg_temp.put('marko', pg_temp.sample())), 'ZD403', 'Marko, holder no more, gets ZD403');
UPDATE institution.institution_role SET revoked_at = now() WHERE user_id = pg_temp.id('vesna') AND role = 'teacher';
SELECT is(pg_temp.code(pg_temp.put('vesna', pg_temp.sample())), 'ZD403', 'Vesna with her teacher role revoked gets ZD403');
UPDATE institution.institution_role SET revoked_at = NULL WHERE user_id = pg_temp.id('vesna') AND role = 'teacher';

-- 4. The rules; every broken one is ZD422 and changes nothing.
SELECT is(pg_temp.code(pg_temp.put('vesna', c.rules)), c.result, c.what)
FROM (VALUES
  (pg_temp.with('elements', '[{"name": "A", "points": null, "sharePercent": 60, "threshold": null, "thresholdUnit": null, "week": null, "date": null},
                              {"name": "B", "points": null, "sharePercent": 41, "threshold": null, "thresholdUnit": null, "week": null, "date": null}]'),
   'ZD422', 'shares that add up to more than 100'),
  (pg_temp.with('elements', '[{"name": "A", "points": null, "sharePercent": 60, "threshold": null, "thresholdUnit": null, "week": null, "date": null},
                              {"name": "B", "points": null, "sharePercent": 40, "threshold": null, "thresholdUnit": null, "week": null, "date": null}]'),
   'true', 'shares that add up to exactly 100'),
  (pg_temp.with('elements', '[{"name": "A", "points": null, "sharePercent": 90, "threshold": null, "thresholdUnit": null, "week": null, "date": null},
                              {"name": "B", "points": null, "sharePercent": null, "threshold": null, "thresholdUnit": null, "week": null, "date": null}]'),
   'true', 'one share unstated: the sum is not checked'),
  (pg_temp.element('sharePercent', '100.01'), 'ZD422', 'a share above 100'),
  (pg_temp.element('sharePercent', '-1'), 'ZD422', 'a negative share'),
  (pg_temp.element('sharePercent', '"50"'), 'ZD422', 'a share as a string'),
  (pg_temp.element('{"threshold": 31, "thresholdUnit": "points"}'), 'ZD422', 'a threshold above the element''s points'),
  (pg_temp.element('{"threshold": 30, "thresholdUnit": "points"}'), 'true', 'a threshold equal to the points'),
  (pg_temp.element('{"threshold": 101, "thresholdUnit": "percent"}'), 'ZD422', 'a threshold above 100 percent'),
  (pg_temp.element('{"threshold": 10, "thresholdUnit": "grade"}'), 'ZD422', 'a threshold in an unknown unit'),
  (pg_temp.element('{"threshold": 10}'), 'ZD422', 'a threshold without its unit'),
  (pg_temp.element('{"thresholdUnit": "points"}'), 'ZD422', 'a unit without its threshold'),
  (pg_temp.element('{"threshold": "10", "thresholdUnit": "points"}'), 'ZD422', 'a threshold as a string'),
  (pg_temp.element('{"x": 1}'), 'ZD422', 'an element with an unknown member'),
  (pg_temp.element('points', '12.345'), 'ZD422', 'points with three decimals'),
  (pg_temp.element('points', '10000'), 'ZD422', 'points above 9999.99'),
  (pg_temp.element('week', '61'), 'ZD422', 'week 61'),
  (pg_temp.element('week', '2.5'), 'ZD422', 'a week that is not whole'),
  (pg_temp.element('date', '"2026-02-30"'), 'ZD422', 'a date that does not exist'),
  (pg_temp.element('date', '"2026-2-3"'), 'ZD422', 'a date not in YYYY-MM-DD'),
  (pg_temp.element('date', '"1999-12-31"'), 'ZD422', 'a date before 2000'),
  (pg_temp.element('date', '"2027-01-15"'), 'true', 'a date'),
  (pg_temp.element('name', '""'), 'ZD422', 'an empty name'),
  (pg_temp.element('name', '"bidi‮"'), 'ZD422', 'a name with a bidirectional character'),
  (pg_temp.element('name', 'null'), 'true', 'an element without a name'),
  (pg_temp.with('elements', (SELECT jsonb_agg(pg_temp.element('week', 'null') -> 'elements' -> 0) FROM generate_series(1, 51))),
   'ZD422', '51 elements'),
  (pg_temp.with('elements', '[{"name": "A", "points": 30, "sharePercent": null, "threshold": null, "thresholdUnit": null, "week": null, "date": null, "extra": 1}]'),
   'ZD422', 'an element with an unknown member'),
  (pg_temp.element('week', 'null') || '{"passThreshold": 31, "passThresholdUnit": "points"}',
   'ZD422', 'a threshold for passing above the sum of the points'),
  (pg_temp.element('week', 'null') || '{"passThreshold": 30, "passThresholdUnit": "points"}',
   'true', 'a threshold for passing equal to the sum of the points'),
  (pg_temp.rules('{"passThreshold": 100, "passThresholdUnit": "points"}'), 'true', 'a threshold for passing with no elements'),
  (pg_temp.rules('{"passThreshold": 100.5, "passThresholdUnit": "percent"}'), 'ZD422', 'a threshold for passing above 100 percent'),
  (pg_temp.rules('{"passThreshold": 50}'), 'ZD422', 'a threshold for passing without its unit'),
  (pg_temp.with('gradeScale', '[{"grade": "2", "minPoints": 50}, {"grade": "3", "minPoints": 50}]'), 'ZD422', 'a scale that does not rise'),
  (pg_temp.with('gradeScale', '[{"grade": "5", "minPoints": 40}, {"grade": "2", "minPoints": 50}]'), 'ZD422', 'a scale that falls'),
  (pg_temp.with('gradeScale', '[{"grade": "2", "minPoints": 50}, {"grade": "3", "minPoints": null}, {"grade": "4", "minPoints": 60}]'),
   'true', 'a scale with a gap that still rises'),
  (pg_temp.with('gradeScale', '[{"grade": "2", "minPoints": 50}, {"grade": "2", "minPoints": 60}]'), 'ZD422', 'a grade twice'),
  (pg_temp.with('gradeScale', '[{"grade": "2", "minPoints": 50}, {"grade": "pass", "minPoints": 50}]'), 'ZD422', 'grades and pass mixed'),
  (pg_temp.with('gradeScale', '[{"grade": "6", "minPoints": 50}]'), 'ZD422', 'an unknown grade'),
  (pg_temp.with('gradeScale', '[{"grade": "pass", "minPoints": 40}, {"grade": "fail", "minPoints": 40}]'), 'ZD422', 'pass no higher than fail'),
  (pg_temp.with('gradeScale', '[{"grade": "pass", "minPoints": 50}, {"grade": "fail", "minPoints": null}]'), 'true', 'pass and fail'),
  (pg_temp.with('signatureCondition', '"   "'), 'ZD422', 'a condition of spaces only'),
  (pg_temp.with('signatureCondition', '"tab\tnije"'), 'ZD422', 'a condition with a tab'),
  (pg_temp.with('signatureCondition', '42'), 'ZD422', 'a condition that is a number'),
  ('{"elements": [], "gradeScale": []}'::jsonb, 'ZD422', 'rules without every member'),
  (pg_temp.with('passThresholdUnit', 'null') - 'partialValidity', 'ZD422', 'rules without one member'),
  (pg_temp.with('extra', 'null'), 'ZD422', 'rules with an unknown member'),
  ('[]'::jsonb, 'ZD422', 'rules that are an array'),
  ('null'::jsonb, 'ZD422', 'rules that are JSON null')
) AS c (rules, result, what);
SELECT is(pg_temp.code(pg_temp.ask('vesna', 'SELECT institution.set_course_passing_rules({k1}, NULL)::text')), 'ZD422',
  'SQL null rules are ZD422');

-- 5. A text is counted in characters and in UTF-16 code units; both must hold. The contract's
-- maxLength counts code units, so a character outside the BMP (two units) near the limit decides.
SELECT is(institution.utf16_length(repeat('😀', 3) || 'ab'), 8, 'utf16_length counts a character outside the BMP twice');
SELECT is(pg_temp.code(pg_temp.put('vesna', pg_temp.with('signatureCondition', to_jsonb(c.text)))), c.result, c.what)
FROM (VALUES
  (repeat('a', 2000), 'true', '2000 characters of the BMP'),
  (repeat('a', 2001), 'ZD422', '2001 characters of the BMP'),
  (repeat('😀', 1000), 'true', '1000 characters outside the BMP: 2000 code units'),
  (repeat('😀', 1001), 'ZD422', '1001 characters outside the BMP: 1001 characters, but 2002 code units'),
  (repeat('a', 1999) || '😀', 'ZD422', '2000 characters with one outside the BMP: 2001 code units')
) AS c (text, result, what);
SELECT is(pg_temp.code(pg_temp.put('vesna', pg_temp.element('name', to_jsonb(c.text)))), c.result, c.what)
FROM (VALUES
  (repeat('😀', 100), 'true', 'a name of 100 characters outside the BMP: 200 code units'),
  (repeat('😀', 101), 'ZD422', 'a name of 101 characters outside the BMP: 202 code units'),
  (repeat('a', 199) || '😀', 'ZD422', 'a name of 200 characters with one outside the BMP')
) AS c (text, result, what);

-- 6. Empty rules remove the rules; again, nothing changes.
SELECT is(pg_temp.put('vesna', pg_temp.sample()), 'true', 'Vesna sets the sample again');
SELECT is(pg_temp.put('vesna', pg_temp.with('elements', '[]')), 'true', 'empty rules remove the rules');
SELECT is(pg_temp.ask('ana', $$ SELECT ROW(has_assessment, elements, grade_scale)::text FROM institution.course_page({k1}) $$),
  '(f,,)', 'K1 has no rules again');
SELECT is((SELECT count(*)::integer FROM institution.course_assessment_element WHERE course_id = pg_temp.id('k1'))
        + (SELECT count(*)::integer FROM institution.course_grade_band WHERE course_id = pg_temp.id('k1')), 0,
  'no element and no grade of K1 is left');
SELECT is(pg_temp.put('vesna', pg_temp.with('elements', '[]')), 'false', 'empty rules again change nothing');

-- 7. The web process writes no table directly.
SELECT is(pg_temp.code(pg_temp.ask('vesna', $$ INSERT INTO institution.course_assessment (institution_id, course_id)
    VALUES ({fak_a}, {k1}) $$)), '42501', 'Vesna cannot write institution.course_assessment directly');
SELECT is(pg_temp.code(pg_temp.ask('vesna', $$ DELETE FROM institution.course_grade_band $$)), '42501',
  'Vesna cannot delete from institution.course_grade_band directly');
SELECT is(pg_temp.code(pg_temp.ask('vesna', $$ SELECT institution.course_rules_role({vesna}, {k1}) $$)), '42501',
  'the web process cannot call the helper that decides the role');

SELECT * FROM finish();
ROLLBACK;
