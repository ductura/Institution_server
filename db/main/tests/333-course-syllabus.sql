-- KOL-SILABUS-SRV (Ductus#2064): the syllabus of a course, institution.set_course_syllabus and
-- institution.read_course_syllabus. Personas of institution.inc: Vesna teacher of K1, Marko teacher of K2
-- (fak-a), Ana and Dora students in K1, Boris in no course; Petra teacher of K3 and Tomo student in K3
-- (fak-b). Synthetic data only.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/institution.inc
SELECT no_plan();

CREATE FUNCTION pg_temp.put(p_actor text, p_syllabus jsonb, p_course text DEFAULT 'k1') RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format('SELECT institution.set_course_syllabus({%s}, %L::jsonb)::text', p_course, p_syllabus::text))
$$;
CREATE FUNCTION pg_temp.code(p_answer text) RETURNS text LANGUAGE sql AS $$ SELECT split_part(p_answer, ':', 1) $$;
CREATE FUNCTION pg_temp.syl(p_patch jsonb) RETURNS jsonb LANGUAGE sql AS $$
  SELECT '{"summary": null, "outcomes": [], "units": [], "gradingNote": null}'::jsonb || p_patch
$$;
CREATE TEMP TABLE sample (s jsonb);
INSERT INTO sample VALUES ('{
  "summary": "Izmišljeni sažetak.",
  "outcomes": ["Razlikovati vrste tekstova.", "Pravilno navoditi izvore."],
  "units": [{"title": "Uvod", "week": 1, "hours": 4, "description": "Opis."}, {"title": "Izvori", "week": null, "hours": null, "description": null}],
  "gradingNote": "Vidi Kako se polaže."
}');
GRANT SELECT ON sample TO PUBLIC;
CREATE FUNCTION pg_temp.sample() RETURNS jsonb LANGUAGE sql AS $$ SELECT s FROM sample $$;

-- 1. The catalogue: the reader and the writer are definers for the web process; the helpers for nobody.
SELECT is(
  (SELECT string_agg(p.proname || CASE WHEN p.prosecdef THEN ' definer' ELSE '' END
          || CASE WHEN has_function_privilege('ductus_app', p.oid, 'EXECUTE') THEN ' app' ELSE '' END
          || CASE WHEN has_function_privilege('ductus_test_stranger', p.oid, 'EXECUTE') THEN ' stranger' ELSE '' END,
          ' | ' ORDER BY p.proname)
   FROM pg_proc p WHERE p.pronamespace = 'institution'::regnamespace
     AND p.proname IN ('course_syllabus_of', 'is_course_syllabus', 'read_course_syllabus', 'set_course_syllabus')),
  'course_syllabus_of | is_course_syllabus | read_course_syllabus definer app | set_course_syllabus definer app',
  'the reader and the writer are definers for ductus_app; the helpers are executable by nobody');

-- 2. Nobody but the team writes; a refusal changes nothing.
SELECT is(pg_temp.code(pg_temp.put(c.actor, pg_temp.sample())), c.result, format('%s sets the syllabus of K1: %s', c.actor, c.result))
FROM (VALUES ('ana', 'ZD403'), ('dora', 'ZD403'), ('marko', 'ZD403'), ('iva', 'ZD403'), ('boris', 'ZD403'),
             ('nina', 'ZD403'), ('petra', 'ZD404'), ('tomo', 'ZD404'), ('anon', 'ZD401')) AS c (actor, result);
SELECT is(pg_temp.ask('ana', 'SELECT has_syllabus::text FROM institution.read_course_syllabus({k1})'), 'false',
  'after every refusal K1 still has no syllabus');
SELECT is(pg_temp.ask('ana', 'SELECT (summary IS NULL AND outcomes IS NULL AND source IS NULL)::text FROM institution.read_course_syllabus({k1})'),
  'true', 'a course without a syllabus reads every member null');

-- 3. Vesna writes; Ana reads exactly that; Dora in K1 too; Tomo of K3 never sees K1's.
SELECT is(pg_temp.put('vesna', pg_temp.sample()), 'true', 'Vesna sets the syllabus of K1');
SELECT is(pg_temp.ask('ana', $$ SELECT ROW(has_syllabus, summary, jsonb_array_length(outcomes), jsonb_array_length(units),
    source, entered_by_role)::text FROM institution.read_course_syllabus({k1}) $$),
  '(t,"Izmišljeni sažetak.",2,2,teacher,teacher)', 'Ana reads it; the team member is recorded as a role');
SELECT is(pg_temp.ask('ana', 'SELECT outcomes::text FROM institution.read_course_syllabus({k1})'),
  '["Razlikovati vrste tekstova.", "Pravilno navoditi izvore."]', 'the outcomes keep their order');
SELECT is(pg_temp.ask('ana', 'SELECT units -> 0 ->> ''title'' FROM institution.read_course_syllabus({k1})'), 'Uvod', 'the units keep their order');
SELECT is(pg_temp.ask('tomo', 'SELECT has_syllabus::text FROM institution.read_course_syllabus({k1})'), 'ZD404: not found', 'Tomo, of another institution, gets ZD404');
SELECT is(pg_temp.ask('marko', 'SELECT has_syllabus::text FROM institution.read_course_syllabus({k1})'), 'ZD404: not found', 'Marko, of no relation to K1, gets ZD404');
SELECT is(pg_temp.ask('anon', 'SELECT has_syllabus::text FROM institution.read_course_syllabus({k1})'), 'ZD401: not authenticated', 'no session is ZD401');

-- 4. Idempotent: the same syllabus again changes nothing, not who entered it and when.
UPDATE institution.course_syllabus SET entered_at = '2026-12-01 09:30:00+00' WHERE course_id = pg_temp.id('k1');
SELECT is(pg_temp.put('vesna', pg_temp.sample()), 'false', 'the same syllabus again: no change');
SELECT is(pg_temp.ask('ana', $$ SELECT (entered_at = '2026-12-01 09:30:00+00')::text FROM institution.read_course_syllabus({k1}) $$),
  'true', 'when it was entered stays');
SELECT is(pg_temp.put('vesna', jsonb_set(pg_temp.sample(), '{summary}', '"Drugi sažetak."')), 'true', 'a changed summary changes it');
SELECT is(pg_temp.ask('ana', $$ SELECT (summary = 'Drugi sažetak.' AND entered_at > '2026-12-01 09:30:00+00')::text
    FROM institution.read_course_syllabus({k1}) $$), 'true', 'the change is kept and dated now');

-- 5. Limits, every broken one ZD422 and changes nothing.
SELECT is(pg_temp.code(pg_temp.put('vesna', pg_temp.syl(b.patch))), 'ZD422', 'refused: ' || b.name)
FROM (VALUES
  ('week 0', '{"units": [{"title": "U", "week": 0, "hours": null, "description": null}]}'::jsonb),
  ('week 61', '{"units": [{"title": "U", "week": 61, "hours": null, "description": null}]}'),
  ('hours 2001', '{"units": [{"title": "U", "week": null, "hours": 2001, "description": null}]}'),
  ('hours three decimals', '{"units": [{"title": "U", "week": null, "hours": 1.234, "description": null}]}'),
  ('unit without a title', '{"units": [{"title": null, "week": null, "hours": null, "description": null}]}'),
  ('unit with an extra member', '{"units": [{"title": "U", "week": null, "hours": null, "description": null, "x": 1}]}'),
  ('31 outcomes', jsonb_build_object('outcomes', (SELECT jsonb_agg('Ishod'::text) FROM generate_series(1, 31)))),
  ('61 units', jsonb_build_object('units', (SELECT jsonb_agg(jsonb_build_object('title', 'U', 'week', NULL, 'hours', NULL, 'description', NULL)) FROM generate_series(1, 61)))),
  ('empty outcome', '{"outcomes": [""]}'),
  ('outcome of 501 characters', jsonb_build_object('outcomes', jsonb_build_array(repeat('a', 501)))),
  ('summary of 2001 characters', jsonb_build_object('summary', repeat('a', 2001))),
  ('control character', '{"summary": "a\u0007b"}'),
  ('outcome not a string', '{"outcomes": [1]}'),
  ('unknown member', '{"extra": 1}')) AS b (name, patch);
SELECT is(pg_temp.code(pg_temp.ask('vesna', 'SELECT institution.set_course_syllabus({k1}, ''{"summary": null}'')::text')), 'ZD422', 'a missing member is refused');
SELECT is(pg_temp.code(pg_temp.ask('vesna', 'SELECT institution.set_course_syllabus({k1}, NULL)::text')), 'ZD422', 'a null syllabus is refused');
SELECT is(pg_temp.ask('ana', 'SELECT summary FROM institution.read_course_syllabus({k1})'), 'Drugi sažetak.', 'the refusals changed nothing');

-- 6. Empty removes; again is no change.
SELECT is(pg_temp.put('vesna', pg_temp.syl('{}')), 'true', 'an empty syllabus removes it');
SELECT is(pg_temp.ask('ana', 'SELECT has_syllabus::text FROM institution.read_course_syllabus({k1})'), 'false', 'K1 has none again');
SELECT is(pg_temp.put('vesna', pg_temp.syl('{}')), 'false', 'removing what is not there changes nothing');

-- 7. Courses are apart: Petra writes K3 without touching K1.
SELECT is(pg_temp.put('petra', pg_temp.sample(), 'k3'), 'true', 'Petra sets the syllabus of K3');
SELECT is(pg_temp.ask('tomo', 'SELECT has_syllabus::text FROM institution.read_course_syllabus({k3})'), 'true', 'Tomo reads it');
SELECT is(pg_temp.ask('ana', 'SELECT has_syllabus::text FROM institution.read_course_syllabus({k1})'), 'false', 'K1 is untouched');
SELECT is(pg_temp.code(pg_temp.put('vesna', pg_temp.sample(), 'k3')), 'ZD404', 'Vesna cannot write K3 of another institution');

-- 8. The web process has no privilege on the table.
SELECT is((SELECT count(*)::int FROM information_schema.role_table_grants
            WHERE table_schema = 'institution' AND table_name = 'course_syllabus' AND grantee = 'ductus_app'), 0,
  'ductus_app has no privilege on institution.course_syllabus');

SELECT * FROM finish();
ROLLBACK;
