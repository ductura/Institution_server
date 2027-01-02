-- OC-225, OC-226, OC-309 (20270102260000): the rubric of an assignment in other languages and in plain language.
-- Personas of institution.inc and mentorship.inc, all invented: Vesna teaches K1 (assignment z1) whose students are
-- Ana and Dora; Marko teaches K2; Petra teaches in fak-b, Tomo studies there; Iva administers fak-a. The rubric is
-- the authoritative text; a variant has the same criteria and no points, belongs to one version of it, and a student
-- reads it only after a teacher confirmed that very text. Everyone else reads the same ZD404 (C-23).
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
SET CONSTRAINTS institution.assignment_current_version_institution_fkey DEFERRED;
\ir fixtures/mentorship.inc
SET CONSTRAINTS institution.assignment_current_version_institution_fkey IMMEDIATE;
SELECT no_plan();

-- Forced RLS, no role but the owner; the application calls four functions.
SELECT ok(c.relrowsecurity AND c.relforcerowsecurity, 'the variants have forced row security')
  FROM pg_class c WHERE c.oid = 'institution.assignment_rubric_variant'::regclass;
SELECT ok(NOT has_table_privilege(r, 'institution.assignment_rubric_variant', p), format('%s has no %s on the variants', r, p))
  FROM unnest(ARRAY['ductus_app', 'ductus_worker', 'ductus_evidence', 'public']) r
  CROSS JOIN unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE']) p;
SELECT is(has_function_privilege(r, f, 'EXECUTE'), r = 'ductus_app', format('%s: %s', r, f))
  FROM unnest(ARRAY['ductus_app', 'ductus_worker', 'ductus_evidence', 'public']) r
  CROSS JOIN unnest(ARRAY['app.set_assignment_rubric_language(uuid,text)',
    'app.save_assignment_rubric_variant(uuid,text,boolean,integer,integer,jsonb)',
    'app.confirm_assignment_rubric_variant(uuid,text,boolean,integer)', 'app.read_assignment_rubric_variants(uuid,text)']) f;
SELECT ok(NOT has_function_privilege(r, f, 'EXECUTE'), format('%s cannot execute %s', r, f))
  FROM unnest(ARRAY['ductus_app', 'ductus_worker', 'public']) r
  CROSS JOIN unnest(ARRAY['institution.guard_assignment_rubric_variant()', 'institution.same_rubric_shape(jsonb,jsonb)',
    'institution.lock_rubric_variants(uuid)']) f;

-- A criterion with a description at the lowest level only, in the words of p_word.
CREATE FUNCTION pg_temp.crit(p_id text, p_word text) RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
  SELECT jsonb_build_object('id', p_id, 'title', p_word || ' ' || p_id, 'levels', jsonb_build_array(
    jsonb_build_object('label', p_word || ' 1', 'descriptor', p_word || ' opis'),
    jsonb_build_object('label', p_word || ' 2', 'descriptor', ''), jsonb_build_object('label', p_word || ' 3', 'descriptor', '')))
$$;
CREATE FUNCTION pg_temp.list(p_word text, VARIADIC p_ids text[]) RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
  SELECT jsonb_agg(pg_temp.crit(i, p_word) ORDER BY o) FROM unnest(p_ids) WITH ORDINALITY AS t (i, o)
$$;
CREATE FUNCTION pg_temp.pub(p_expected int, p_list jsonb) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask('vesna', format('SELECT version::text FROM app.publish_scaled_assignment_rubric({z1}, %s, %L::jsonb, %L::jsonb)',
    p_expected, p_list, '[{"id":"a","weight":40,"points":[0,1,2]}]'))
$$;
CREATE FUNCTION pg_temp.lang(p_actor text, p_language text, p_assignment text DEFAULT 'z1') RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format('SELECT %L || app.set_assignment_rubric_language({%s}, %L)::text', 'ok', p_assignment, p_language))
$$;
CREATE FUNCTION pg_temp.save(p_actor text, p_language text, p_plain boolean, p_version int, p_revision int, p_list jsonb,
  p_assignment text DEFAULT 'z1') RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format('SELECT %L || app.save_assignment_rubric_variant({%s}, %L, %L, %L, %L, %L::jsonb)::text',
    'ok', p_assignment, p_language, p_plain, p_version, p_revision, p_list))
$$;
CREATE FUNCTION pg_temp.confirm(p_actor text, p_language text, p_plain boolean, p_revision int, p_assignment text DEFAULT 'z1')
RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format('SELECT %L || app.confirm_assignment_rubric_variant({%s}, %L, %L, %L)::text',
    'ok', p_assignment, p_language, p_plain, p_revision))
$$;
-- version language: language[+plain]=first title[#revision@version, ! when confirmed]
CREATE FUNCTION pg_temp.seen(p_actor text, p_side text, p_assignment text DEFAULT 'z1') RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format($q$
    SELECT concat_ws(' ', version, coalesce(language, '-'), (
      SELECT string_agg((e ->> 'language') || CASE WHEN (e ->> 'plain')::boolean THEN '+plain' ELSE '' END || '='
               || (e -> 'criteria' -> 0 ->> 'title') || coalesce('#' || (e ->> 'revision') || '@' || (e ->> 'rubricVersion'), '')
               || CASE WHEN e ->> 'confirmedAt' IS NULL THEN '' ELSE '!' END, ', ' ORDER BY o)
        FROM jsonb_array_elements(variants) WITH ORDINALITY AS t (e, o)))
      FROM app.read_assignment_rubric_variants({%s}, %L)$q$, p_assignment, p_side))
$$;
CREATE FUNCTION pg_temp.rows() RETURNS bigint LANGUAGE sql AS $$ SELECT count(*) FROM institution.assignment_rubric_variant $$;

-- Who may: the teacher of the assignment writes, whatever the input; its students read their side.
SELECT is(pg_temp.seen('vesna', 'teacher'), '0 -', 'nothing at first for the teacher');
SELECT is(pg_temp.seen('ana', 'student'), '0 -', 'nor for a student');
SELECT is(pg_temp.seen('anon', s), 'ZD401: not authenticated', 'reading as a ' || s || ' needs a session')
  FROM unnest(ARRAY['teacher', 'student']) s;
SELECT is(pg_temp.seen(a, 'teacher'), 'ZD404: not found', a || ' is no teacher of z1')
  FROM unnest(ARRAY['ana', 'dora', 'marko', 'iva', 'petra', 'tomo', 'nina']) a;
SELECT is(pg_temp.seen(a, 'student'), 'ZD404: not found', a || ' is no student of z1')
  FROM unnest(ARRAY['vesna', 'marko', 'iva', 'petra', 'tomo', 'boris']) a;
SELECT is(pg_temp.seen('vesna', s), 'ZD404: not found', 'an unknown side is the same 404') FROM unnest(ARRAY['mentor', '', NULL]) s;
SELECT is(pg_temp.seen('vesna', 'teacher', 'nobody'), 'ZD404: not found', 'an unknown assignment is the same 404');
SELECT is(t.got, CASE WHEN a = 'anon' THEN 'ZD401: not authenticated' ELSE 'ZD404: not found' END, a || ' cannot ' || t.what)
  FROM unnest(ARRAY['ana', 'dora', 'marko', 'iva', 'petra', 'tomo', 'nina', 'anon']) a
  CROSS JOIN LATERAL (VALUES (pg_temp.lang(a, 'hr'), 'set the language'), (pg_temp.lang(a, '?'), 'learn the rules of a language'),
    (pg_temp.save(a, 'en', false, 1, 0, pg_temp.list('EN', 'a')), 'save'), (pg_temp.save(a, 'en', NULL, 1, 0, '[]'), 'learn the rules of a text'),
    (pg_temp.confirm(a, 'en', false, 1), 'confirm')) AS t (got, what);

-- A variant needs a rubric and its language first.
SELECT is(pg_temp.save('vesna', 'en', false, 0, 0, pg_temp.list('EN', 'a')), 'ZD409: conflict', 'no rubric, nothing to translate');
SELECT is(pg_temp.pub(0, pg_temp.list('HR', 'a', 'b')), '1', 'the rubric, with points');
SELECT is(pg_temp.save('vesna', 'en', false, 1, 0, pg_temp.list('EN', 'a', 'b')), 'ZD409: conflict', 'the language of the rubric is not said yet');
SELECT is(pg_temp.lang('vesna', l), 'ZD422: invalid input', coalesce(l, 'null') || ' is no language')
  FROM unnest(ARRAY[NULL, '', 'HR', 'hrvatski', 'sr-Arab', 'hr-', E'hr\n']) l;
SELECT is(pg_temp.lang('vesna', 'hr'), 'ok', 'the rubric is Croatian');

-- The same criteria in other words, and nothing else.
SELECT is(pg_temp.save('vesna', 'en', false, 1, 0, c.list), 'ZD422: invalid input', c.what)
FROM (VALUES
  (pg_temp.list('EN', 'a'), 'a criterion less'), (pg_temp.list('EN', 'a', 'b', 'c'), 'a criterion more'),
  (pg_temp.list('EN', 'a', 'c'), 'another criterion'), (pg_temp.list('EN', 'b', 'a'), 'another order'),
  (jsonb_set(pg_temp.list('EN', 'a', 'b'), '{0,levels,1,descriptor}', '"more"'), 'a description the rubric does not have'),
  (jsonb_set(pg_temp.list('EN', 'a', 'b'), '{1,levels,0,descriptor}', '""'), 'a description left out'),
  (jsonb_set(pg_temp.list('EN', 'a', 'b'), '{1,levels,0,descriptor}', '" "'), 'a blank description'),
  (pg_temp.list('EN', 'a', 'b') #- '{0,levels,2}', 'two levels'),
  (jsonb_set(pg_temp.list('EN', 'a', 'b'), '{0,points}', '[0,1,2]'), 'points'),
  (jsonb_set(pg_temp.list('EN', 'a', 'b'), '{0,weight}', '40'), 'a weight'),
  ('[]', 'no criteria'), (NULL, 'nothing')
) AS c (list, what);
SELECT is(pg_temp.save('vesna', c.language, c.plain, c.version, c.revision, pg_temp.list('X', 'a', 'b')), c.result, c.what)
FROM (VALUES
  ('hr', false, 1, 0, 'ZD422: invalid input', 'the rubric itself is the Croatian text'),
  ('EN', false, 1, 0, 'ZD422: invalid input', 'no such language'), (NULL, false, 1, 0, 'ZD422: invalid input', 'a language is needed'),
  ('en', NULL, 1, 0, 'ZD422: invalid input', 'plain or not'), ('en', false, NULL, 0, 'ZD422: invalid input', 'a version is needed'),
  ('en', false, 1, NULL, 'ZD422: invalid input', 'the last text is needed'),
  ('en', false, 2, 0, 'ZD409: conflict', 'another version of the rubric'), ('en', false, 1, 1, 'ZD409: conflict', 'another last text')
) AS c (language, plain, version, revision, result, what);
SELECT is(pg_temp.rows(), 0::bigint, 'no refused text was stored');

-- OC-226: nothing unconfirmed reaches a student.
SELECT is(pg_temp.save('vesna', 'en', false, 1, 0, pg_temp.list('EN', 'a', 'b')), 'ok', 'an English text');
SELECT is(pg_temp.save('vesna', 'hr', true, 1, 0, pg_temp.list('JED', 'a', 'b')), 'ok', 'OC-309: a Croatian one in plain language');
SELECT is(pg_temp.seen('vesna', 'teacher'), '1 hr en=EN a#1@1, hr+plain=JED a#1@1', 'the teacher reads both');
SELECT is(pg_temp.seen('ana', 'student'), '1 hr', 'a student reads neither before it is confirmed');
SELECT is(pg_temp.confirm('vesna', c.language, c.plain, c.revision), 'ZD409: conflict', c.what)
FROM (VALUES ('en', false, 2, 'a text that is not there'), ('en', true, 1, 'a variant that is not there'), ('en', false, NULL, 'no text said'),
  ('hr', false, 1, 'the rubric itself')) AS c (language, plain, revision, what);
SELECT is(pg_temp.confirm('vesna', 'en', false, 1), 'ok', 'the teacher confirms the English text');
SELECT is(pg_temp.seen('ana', 'student'), '1 hr en=EN a', 'and only that one is read, without the record of its making');
SELECT is((SELECT confirmed_by FROM institution.assignment_rubric_variant WHERE language = 'en'), pg_temp.id('vesna'), 'who confirmed is kept');
CREATE TEMP TABLE first_time AS SELECT confirmed_at FROM institution.assignment_rubric_variant WHERE language = 'en';
SELECT is(pg_temp.confirm('vesna', 'en', false, 1), 'ok', 'confirming again is answered');
SELECT is((SELECT confirmed_at FROM institution.assignment_rubric_variant WHERE language = 'en'), (SELECT confirmed_at FROM first_time),
  'and keeps the first time');

-- A later text is unconfirmed again, and the one before it is not read any more.
SELECT is(pg_temp.save('vesna', 'en', false, 1, 1, pg_temp.list('NEW', 'a', 'b')), 'ok', 'a second English text');
SELECT is(pg_temp.seen('vesna', 'teacher'), '1 hr en=NEW a#2@1, hr+plain=JED a#1@1', 'is the latest for the teacher');
SELECT is(pg_temp.seen('ana', 'student'), '1 hr', 'and hides the confirmed one from the student');
SELECT is(pg_temp.confirm('vesna', 'en', false, 1), 'ZD409: conflict', 'the earlier text cannot be confirmed in its place');
SELECT is(pg_temp.confirm('vesna', 'en', false, 2) || pg_temp.confirm('vesna', 'hr', true, 1), 'okok', 'both latest are confirmed');
SELECT is(pg_temp.seen(a, 'student'), '1 hr en=NEW a, hr+plain=JED a', a || ' reads both') FROM unnest(ARRAY['ana', 'dora']) a;

-- The rubric and its points are as they were.
SELECT is((SELECT concat_ws(' ', version, criteria = pg_temp.list('HR', 'a', 'b'), scale) FROM institution.assignment_rubric_version),
  '1 t [{"id": "a", "points": [0, 1, 2], "weight": 40}]', 'no variant changed the criteria or the points');
SELECT is((SELECT count(*) FROM institution.assignment_rubric_change), 0::bigint, 'nor is one a change of the rubric');

-- A new version of the rubric has no variant until it is translated again.
SELECT is(pg_temp.pub(1, pg_temp.list('HR2', 'a')), '2', 'the rubric changes');
SELECT is(pg_temp.seen('ana', 'student'), '2 hr', 'the student reads no variant of the old version');
SELECT is(pg_temp.seen('vesna', 'teacher'), '2 hr en=NEW a#2@1!, hr+plain=JED a#1@1!', 'the teacher reads them, with their version');
SELECT is(pg_temp.confirm('vesna', 'en', false, 2), 'ZD409: conflict', 'one of the old version cannot be confirmed');
SELECT is(pg_temp.save('vesna', 'en', false, 1, 2, pg_temp.list('EN2', 'a', 'b')), 'ZD409: conflict', 'nor written');
SELECT is(pg_temp.save('vesna', 'en', false, 2, 2, pg_temp.list('EN2', 'a')) || pg_temp.confirm('vesna', 'en', false, 3), 'okok', 'the new one is');
SELECT is(pg_temp.seen('ana', 'student'), '2 hr en=EN2 a', 'and the student reads it');

-- The language of the rubric corrected: its own text is never beside it as a translation.
SELECT is(pg_temp.lang('vesna', 'en'), 'ok', 'the rubric is English after all');
SELECT is(pg_temp.seen('ana', 'student'), '2 en', 'the English variant is not given beside the English rubric');
SELECT is(pg_temp.confirm('vesna', 'en', false, 3), 'ZD409: conflict', 'nor confirmed');
SELECT is(pg_temp.lang('vesna', 'sr-Latn'), 'ok', 'a language with its script');
SELECT is(pg_temp.seen('ana', 'student'), '2 sr-Latn en=EN2 a', 'the variant is there again');

-- At most 20 variants; another text of one that is there is still taken.
SELECT is(string_agg(DISTINCT pg_temp.save('vesna', 'x' || chr(97 + n), false, 2, 0, pg_temp.list('X', 'a')), ','), 'ok', 'up to 20 variants')
  FROM generate_series(1, 18) n;
SELECT is(pg_temp.save('vesna', 'zz', false, 2, 0, pg_temp.list('X', 'a')), 'ZD422: invalid input', 'the twenty-first is refused');
SELECT is(pg_temp.save('vesna', 'xb', false, 2, 1, pg_temp.list('X', 'a')), 'ok', 'a second text of one of them is not');

-- The record: nothing but the one confirmation changes.
SELECT throws_ok(s, 'ZD409', NULL, s) FROM unnest(ARRAY[
  $$ UPDATE institution.assignment_rubric_variant SET criteria = '[]' $$, $$ DELETE FROM institution.assignment_rubric_variant $$,
  $$ UPDATE institution.assignment_rubric_variant SET confirmed_at = NULL, confirmed_by = NULL WHERE confirmed_at IS NOT NULL $$,
  $$ UPDATE institution.assignment_rubric_variant SET confirmed_at = now(), confirmed_by = created_by, plain = true WHERE confirmed_at IS NULL $$,
  $$ TRUNCATE institution.assignment_rubric_variant $$]) s;
SELECT throws_ok($$ UPDATE institution.assignment_rubric_variant SET confirmed_at = now() WHERE confirmed_at IS NULL $$, '23514', NULL,
  'a confirmation names who confirmed');

SELECT * FROM finish();
ROLLBACK;
