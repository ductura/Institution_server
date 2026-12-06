-- KOL-SRV-MODEL (Ductus#2064; Daniel 6 Dec 2026, "Stranica kolegija"): the course page. The
-- metadata of a course and how it is passed, read through institution.course_page by an open
-- student member, the holder or a team member of the course, within the reader's own institution
-- (C-23). Every field the source does not state stays null; nothing has a default. Personas of
-- institution.inc: Vesna teacher of K1, Marko teacher of K2 (fak-a), Ana and Dora students in K1,
-- Boris in no course, Iva administrator of fak-a, Nina with an unconfirmed teacher role; Petra
-- teacher of K3 and Tomo student in K3, both of fak-b. Synthetic data only.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/institution.inc
SELECT no_plan();

CREATE FUNCTION pg_temp.page(p_actor text, p_course text DEFAULT 'k1') RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format('SELECT relation FROM institution.course_page({%s})', p_course))
$$;
CREATE FUNCTION pg_temp.page_of(p_actor text, p_what text, p_course text DEFAULT 'k1') RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format('SELECT (%s)::text FROM institution.course_page({%s})', p_what, p_course))
$$;

-- 1. The catalogue: one definer for the web process; the helpers and the tables for nobody else.
SELECT is(
  (SELECT string_agg(p.proname || CASE WHEN p.prosecdef THEN ' definer' ELSE '' END
          || CASE WHEN has_function_privilege('ductus_app', p.oid, 'EXECUTE') THEN ' app' ELSE '' END
          || CASE WHEN has_function_privilege('ductus_test_stranger', p.oid, 'EXECUTE') THEN ' stranger' ELSE '' END,
          ' | ' ORDER BY p.proname)
   FROM pg_proc p
   WHERE p.pronamespace = 'institution'::regnamespace
     AND p.proname IN ('course_page', 'course_page_relation', 'is_course_link', 'is_course_rule_text')),
  'course_page definer app | course_page_relation | is_course_link | is_course_rule_text',
  'the reader is a definer for ductus_app; the helpers are executable by nobody');
SELECT ok(c.relrowsecurity AND c.relforcerowsecurity AND c.relowner = 'ductus_identity'::regrole
    AND NOT EXISTS (
      SELECT 1 FROM pg_roles r WHERE r.rolname LIKE 'ductus\_%' AND r.rolname <> 'ductus_identity'
        AND has_table_privilege(r.oid, c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE'))
    AND NOT has_table_privilege('public', c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE'),
  format('%s has forced RLS, the identity owner and no privilege for another role', c.oid::regclass))
  FROM pg_class c
 WHERE c.oid IN ('institution.course_profile'::regclass, 'institution.course_teaching_hours'::regclass,
                 'institution.course_assessment'::regclass, 'institution.course_assessment_element'::regclass,
                 'institution.course_grade_band'::regclass);
-- No column has a default: nothing the source does not state is ever invented.
SELECT is(
  (SELECT count(*)::integer FROM pg_attribute a
    WHERE a.attrelid IN ('institution.course_profile'::regclass, 'institution.course_teaching_hours'::regclass,
                         'institution.course_assessment'::regclass, 'institution.course_assessment_element'::regclass,
                         'institution.course_grade_band'::regclass)
      AND a.attnum > 0 AND NOT a.attisdropped AND a.atthasdef),
  0, 'no column of the course page tables has a default');
SELECT is(
  (SELECT string_agg(a.attrelid::regclass::text || '.' || a.attname, ', ' ORDER BY a.attrelid::regclass::text, a.attname)
     FROM pg_attribute a
    WHERE a.attrelid IN ('institution.course_profile'::regclass, 'institution.course_teaching_hours'::regclass,
                         'institution.course_assessment'::regclass, 'institution.course_assessment_element'::regclass,
                         'institution.course_grade_band'::regclass)
      AND a.attnum > 0 AND NOT a.attisdropped AND a.attnotnull
      AND a.attname NOT IN ('institution_id', 'course_id', 'position')),
  'institution.course_grade_band.grade, institution.course_teaching_hours.form',
  'every field is nullable but the keys, the grade of a band and the form of teaching hours');

-- 2. The rules of the columns.
SELECT is(institution.is_course_rule_text(t.v), t.ok, format('is_course_rule_text(%L) is %s', t.v, t.ok))
FROM (VALUES ('Prisutnost na 70 % nastave.', true), (E'Dva retka\nteksta.', true), ('', false), ('   ', false),
             (E'tab\tnije', false), (E'bidi‮tekst', false), (repeat('a', 2001), false), (NULL, NULL)) AS t (v, ok);
SELECT is(institution.is_course_link(t.v), t.ok, format('is_course_link(%L) is %s', t.v, t.ok))
FROM (VALUES ('https://primjer.invalid/plan', true), ('http://primjer.invalid/plan', false),
             ('https://primjer.invalid/a b', false), ('javascript:alert(1)', false), ('https://', false),
             ('https://@primjer.invalid', false)) AS t (v, ok);
SELECT throws_ok($$ INSERT INTO institution.course_profile (institution_id, course_id, semester)
                    VALUES (pg_temp.id('fak_a'), pg_temp.id('k1'), 'spring') $$,
  '23514', NULL, 'an unknown semester is refused');
SELECT throws_ok($$ INSERT INTO institution.course_profile (institution_id, course_id, ects)
                    VALUES (pg_temp.id('fak_a'), pg_temp.id('k1'), 0) $$,
  '23514', NULL, 'zero ECTS is refused; unknown is null');
SELECT throws_ok($$ INSERT INTO institution.course_profile (institution_id, course_id)
                    VALUES (pg_temp.id('fak_b'), pg_temp.id('k1')) $$,
  '23503', NULL, 'metadata of a course under another institution is refused');
SELECT throws_ok($$ INSERT INTO institution.course_assessment (institution_id, course_id, pass_threshold)
                    VALUES (pg_temp.id('fak_a'), pg_temp.id('k1'), 50) $$,
  '23514', NULL, 'a threshold without its unit is refused');
SELECT throws_ok($$ INSERT INTO institution.course_assessment (institution_id, course_id, pass_threshold, pass_threshold_unit)
                    VALUES (pg_temp.id('fak_a'), pg_temp.id('k1'), 101, 'percent') $$,
  '23514', NULL, 'a threshold above 100 percent is refused');
SELECT throws_ok($$ INSERT INTO institution.course_grade_band (institution_id, course_id, grade)
                    VALUES (pg_temp.id('fak_a'), pg_temp.id('k1'), '3') $$,
  '23503', NULL, 'a grade band needs the rules of its course');

-- 3. A course the source says nothing about: the course itself, every other field null, no rules.
SELECT is(pg_temp.page('ana'), 'student', 'Ana, a student of K1, reads its page');
SELECT is(pg_temp.page_of('ana', $$ROW(name, academic_year, ects, semester, course_status, holder_name, hours,
    syllabus_url, merlin_url, studomat_url, exam_terms_url, source, retrieved_at)$$),
  '(K1,2026/2027,,,,,[],,,,,,)', 'with nothing from the source every metadata field is null and hours are []');
SELECT is(pg_temp.page_of('ana', $$ROW(has_assessment, pass_threshold, signature_condition, exam_condition,
    partial_validity, entered_by_role, entered_at, elements, grade_scale)$$),
  '(f,,,,,,,,)', 'with no rules the rules are null, elements and the grade scale too');

-- 4. Who may read; one answer for every refusal.
SELECT is(split_part(pg_temp.page(c.actor), ':', 1), c.result, format('%s reads the page of K1: %s', c.actor, c.result))
FROM (VALUES ('ana', 'student'), ('dora', 'student'), ('vesna', 'teacher'), ('marko', 'ZD403'), ('iva', 'ZD403'),
             ('boris', 'ZD403'), ('nina', 'ZD403'), ('petra', 'ZD403'), ('tomo', 'ZD403'), ('lea', 'ZD403'),
             ('anon', 'ZD401'), ('expired', 'ZD401'), ('closed', 'ZD401'), ('unknown', 'ZD401')) AS c (actor, result);
SELECT is(substr(pg_temp.page('ana', 'k2'), 1, 5), 'ZD403', 'Ana gets ZD403 for K2, a course she is not in');
SELECT is(substr(pg_temp.page('ana', 'k3'), 1, 5), 'ZD403', 'Ana gets ZD403 for K3 of fak-b');
SELECT is(substr(pg_temp.page('vesna', 'k3'), 1, 5), 'ZD403', 'Vesna gets ZD403 for K3 of fak-b');
SELECT is(substr(pg_temp.page('ana', 'nobody'), 1, 5), 'ZD403', 'an unknown course reads like a foreign one');
SELECT is(substr(pg_temp.ask('ana', 'SELECT relation FROM institution.course_page(NULL)'), 1, 5), 'ZD403',
  'a null course reads like a foreign one');
SELECT is(pg_temp.page('tomo', 'k3'), 'student', 'Tomo reads the page of his own K3');
SELECT is(pg_temp.page('petra', 'k3'), 'teacher', 'Petra reads the page of her own K3');
-- The holder reads as a teacher, but only with a confirmed teacher role.
INSERT INTO institution.course_holder (course_id, institution_id, user_id, assigned_by)
VALUES (pg_temp.id('k2'), pg_temp.id('fak_a'), pg_temp.id('vesna'), pg_temp.id('iva'));
SELECT is(pg_temp.page('vesna', 'k2'), 'teacher', 'Vesna, holder of K2 though not its member, reads its page');
UPDATE institution.institution_role SET revoked_at = now()
 WHERE user_id = pg_temp.id('vesna') AND role = 'teacher';
SELECT is(substr(pg_temp.page('vesna', 'k2'), 1, 5), 'ZD403', 'with the teacher role revoked the holder reads nothing');
SELECT is(substr(pg_temp.page('vesna'), 1, 5), 'ZD403', 'nor the team member of K1');
UPDATE institution.institution_role SET revoked_at = NULL
 WHERE user_id = pg_temp.id('vesna') AND role = 'teacher';
-- The web process reads no table directly.
SELECT is(substr(pg_temp.ask('ana', 'SELECT count(*)::text FROM institution.course_profile'), 1, 5), '42501',
  'Ana cannot read institution.course_profile directly');
SELECT is(substr(pg_temp.ask('ana', 'SELECT count(*)::text FROM institution.course_assessment'), 1, 5), '42501',
  'Ana cannot read institution.course_assessment directly');

-- 5. A filled page: metadata from ISVU, hours in the source's order, rules with elements and a scale.
INSERT INTO institution.course_profile (institution_id, course_id, ects, semester, course_status, holder_name,
  syllabus_url, merlin_url, studomat_url, exam_terms_url, source, retrieved_at)
VALUES (pg_temp.id('fak_a'), pg_temp.id('k1'), 16.5, 'full_year', 'mandatory', 'Izmišljena Nositeljica',
  'https://primjer.invalid/plan', 'https://merlin.primjer.invalid/k1', NULL, NULL, 'isvu_public',
  '2026-10-01 08:00:00+00');
INSERT INTO institution.course_teaching_hours (institution_id, course_id, position, form, hours)
VALUES (pg_temp.id('fak_a'), pg_temp.id('k1'), 2, 'S', 15), (pg_temp.id('fak_a'), pg_temp.id('k1'), 1, 'P', 30),
       (pg_temp.id('fak_a'), pg_temp.id('k1'), 3, 'terenska nastava', NULL);
INSERT INTO institution.course_assessment (institution_id, course_id, pass_threshold, pass_threshold_unit,
  signature_condition, entered_by_role, entered_at)
VALUES (pg_temp.id('fak_a'), pg_temp.id('k1'), 50, 'percent', 'Prisutnost na 70 % nastave.', 'holder',
  '2026-12-01 09:30:00+00');
INSERT INTO institution.course_assessment_element (institution_id, course_id, position, name, points,
  share_percent, threshold, threshold_unit, week, due_on)
VALUES (pg_temp.id('fak_a'), pg_temp.id('k1'), 2, 'Seminar', NULL, 40, NULL, NULL, NULL, NULL),
       (pg_temp.id('fak_a'), pg_temp.id('k1'), 1, 'Kolokvij 1', 30, NULL, 15, 'points', 8, '2026-11-20');
INSERT INTO institution.course_grade_band (institution_id, course_id, grade, min_points)
VALUES (pg_temp.id('fak_a'), pg_temp.id('k1'), '2', 50), (pg_temp.id('fak_a'), pg_temp.id('k1'), '5', 90),
       (pg_temp.id('fak_a'), pg_temp.id('k1'), '1', NULL);

SELECT is(pg_temp.page_of('ana', $$ROW(ects, semester, course_status, holder_name, syllabus_url, merlin_url,
    studomat_url, exam_terms_url, source, retrieved_at = '2026-10-01 08:00:00+00')$$),
  '(16.5,full_year,mandatory,"Izmišljena Nositeljica",https://primjer.invalid/plan,https://merlin.primjer.invalid/k1,,,isvu_public,t)',
  'Ana reads the metadata as stored; what the source does not state stays null');
SELECT is(pg_temp.page_of('ana', 'hours'),
  '[{"form": "P", "hours": 30.0}, {"form": "S", "hours": 15.0}, {"form": "terenska nastava", "hours": null}]',
  'the hours come in the source''s order, an unknown number of hours as null');
SELECT is(pg_temp.page_of('ana', $$ROW(has_assessment, pass_threshold, pass_threshold_unit, signature_condition,
    exam_condition, partial_validity, entered_by_role)$$),
  '(t,50.00,percent,"Prisutnost na 70 % nastave.",,,holder)', 'Ana reads the rules; unstated conditions are null');
SELECT is(pg_temp.page_of('ana', 'elements'),
  '[{"name": "Kolokvij 1", "week": 8, "dueOn": "2026-11-20", "points": 30.00, "threshold": 15.00, "sharePercent": null, "thresholdUnit": "points"}, '
    || '{"name": "Seminar", "week": null, "dueOn": null, "points": null, "threshold": null, "sharePercent": 40.00, "thresholdUnit": null}]',
  'the elements come by position, each unstated field null');
SELECT is(pg_temp.page_of('ana', 'grade_scale'),
  '[{"grade": "5", "minPoints": 90.00}, {"grade": "2", "minPoints": 50.00}, {"grade": "1", "minPoints": null}]',
  'the grade scale comes from grade 5 down');
SELECT is(pg_temp.page_of('vesna', 'grade_scale'),
  '[{"grade": "5", "minPoints": 90.00}, {"grade": "2", "minPoints": 50.00}, {"grade": "1", "minPoints": null}]',
  'Vesna, the teacher of K1, reads the same rules');
SELECT is(substr(pg_temp.page_of('tomo', 'grade_scale'), 1, 5), 'ZD403', 'Tomo of fak-b still reads nothing of K1');
SELECT is(substr(pg_temp.page_of('ana', 'ects', 'k2'), 1, 5), 'ZD403', 'the rules of K1 do not open K2 to Ana');

-- 6. Pass and fail alone.
DELETE FROM institution.course_grade_band WHERE course_id = pg_temp.id('k1');
INSERT INTO institution.course_grade_band (institution_id, course_id, grade, min_points)
VALUES (pg_temp.id('fak_a'), pg_temp.id('k1'), 'fail', NULL), (pg_temp.id('fak_a'), pg_temp.id('k1'), 'pass', NULL);
SELECT is(pg_temp.page_of('dora', 'grade_scale'),
  '[{"grade": "pass", "minPoints": null}, {"grade": "fail", "minPoints": null}]', 'a pass/fail scale reads pass, then fail');

-- 7. A student who left the course reads nothing.
UPDATE institution.course_member SET member_to = statement_timestamp()
 WHERE user_id = pg_temp.id('dora') AND course_id = pg_temp.id('k1');
SELECT is(substr(pg_temp.page('dora'), 1, 5), 'ZD403', 'Dora, no longer in K1, gets ZD403');

SELECT * FROM finish();
ROLLBACK;
