-- OC-4 (20261231070000): the weights and points a teacher puts beside the criteria of a rubric.
-- Personas of institution.inc and mentorship.inc, all invented: Vesna teaches K1 (assignment z1)
-- whose students are Ana and Dora; Marko teaches K2 and mentors Ana's master thesis (zm1); Petra
-- teaches in fak-b, Tomo studies there; Iva administers fak-a. Access is the one of the rubric
-- (C-23): a teacher of the assignment writes and reads, a student of it reads, everyone else reads
-- the same ZD404. The scale is part of an immutable version, and nothing is computed from it.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
SET CONSTRAINTS institution.assignment_current_version_institution_fkey DEFERRED;
\ir fixtures/mentorship.inc
SET CONSTRAINTS institution.assignment_current_version_institution_fkey IMMEDIATE;
SELECT no_plan();

SELECT ok(NOT has_function_privilege(r, f, 'EXECUTE'), r || ' cannot call ' || f)
  FROM (VALUES ('ductus_worker'), ('public')) AS x(r)
  CROSS JOIN unnest(ARRAY['app.read_assignment_rubric_scale(uuid,text)',
    'app.publish_scaled_assignment_rubric(uuid,integer,jsonb,jsonb)']) AS f;
SELECT ok(NOT has_function_privilege(r, 'institution.is_rubric_scale(jsonb,jsonb)', 'EXECUTE'), r || ' cannot call the check of a scale')
  FROM (VALUES ('ductus_app'), ('ductus_worker'), ('public')) AS x(r);

CREATE FUNCTION pg_temp.crit(p_id text, p_title text DEFAULT 'Izmišljena tema') RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
  SELECT jsonb_build_object('id', p_id, 'title', p_title, 'levels', jsonb_build_array(
    jsonb_build_object('label', 'Treba doraditi', 'descriptor', 'Izmišljeni opis niže razine.'),
    jsonb_build_object('label', 'Dobro', 'descriptor', ''),
    jsonb_build_object('label', 'Vrlo dobro', 'descriptor', '')))
$$;
CREATE FUNCTION pg_temp.list(VARIADIC p_ids text[]) RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
  SELECT jsonb_agg(pg_temp.crit(i) ORDER BY o) FROM unnest(p_ids) WITH ORDINALITY AS t (i, o)
$$;
CREATE FUNCTION pg_temp.entry(p_id text, p_weight int, p_points text) RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
  SELECT jsonb_build_object('id', p_id, 'weight', p_weight, 'points', p_points::jsonb)
$$;
-- %L of a null is the SQL NULL: no scale was sent.
CREATE FUNCTION pg_temp.pub(p_actor text, p_assignment text, p_expected int, p_list jsonb, p_scale jsonb) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format('SELECT version::text FROM app.publish_scaled_assignment_rubric(%L::uuid, %s, %L::jsonb, %L::jsonb)',
    pg_temp.id(p_assignment), p_expected, p_list, p_scale))
$$;
CREATE FUNCTION pg_temp.old(p_actor text, p_assignment text, p_expected int, p_list jsonb) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format('SELECT version::text FROM app.publish_assignment_rubric(%L::uuid, %s, %L::jsonb)',
    pg_temp.id(p_assignment), p_expected, p_list))
$$;
-- version:id/weight/points,... as the side reads it.
CREATE FUNCTION pg_temp.sc(p_actor text, p_assignment text, p_side text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format($q$
    SELECT coalesce(string_agg(version || ':' || (
      SELECT coalesce(string_agg(concat_ws('/', e ->> 'id', coalesce(e ->> 'weight', '-'), coalesce(e ->> 'points', '-')), ',' ORDER BY o), '')
        FROM jsonb_array_elements(scale) WITH ORDINALITY AS t (e, o)), ';'), 'none')
      FROM app.read_assignment_rubric_scale(%L::uuid, %L)$q$,
    coalesce(pg_temp.id(p_assignment)::text, p_assignment), p_side))
$$;

-- Who reads and who writes.
SELECT is(pg_temp.sc('vesna', 'z1', 'teacher'), 'none', 'no rubric: no scale for the teacher');
SELECT is(pg_temp.sc('ana', 'z1', 'student'), 'none', 'nor for the student');
SELECT is(pg_temp.sc('anon', 'z1', s), 'ZD401: not authenticated', 'reading as a ' || s || ' needs a session')
  FROM (VALUES ('teacher'), ('student')) AS t(s);
SELECT is(pg_temp.pub('anon', 'z1', 0, pg_temp.list('a'), '[]'), 'ZD401: not authenticated', 'publishing needs a session');
SELECT is(pg_temp.sc(a, 'z1', 'teacher'), 'ZD404: not found', a || ' is no teacher of z1')
  FROM (VALUES ('ana'), ('dora'), ('marko'), ('iva'), ('petra'), ('tomo'), ('nina')) AS t(a);
SELECT is(pg_temp.sc(a, 'z1', 'student'), 'ZD404: not found', a || ' is no student of z1')
  FROM (VALUES ('vesna'), ('marko'), ('iva'), ('petra'), ('tomo'), ('boris')) AS t(a);
SELECT is(pg_temp.sc('vesna', 'z1', s), 'ZD404: not found', 'an unknown side is the same 404')
  FROM (VALUES ('mentor'), (''), (NULL)) AS t(s);
SELECT is(pg_temp.sc('vesna', '00000000-0000-4000-8000-00000000dead', 'teacher'), 'ZD404: not found', 'an unknown assignment is the same 404');
SELECT is(pg_temp.pub(a, 'z1', 0, pg_temp.list('a'), '[1]'), 'ZD404: not found', a || ' cannot publish, and learns nothing of the rules')
  FROM (VALUES ('ana'), ('dora'), ('marko'), ('iva'), ('petra'), ('tomo'), ('nina')) AS t(a);

-- Input outside the rules.
SELECT is(pg_temp.pub('vesna', 'z1', 0, pg_temp.list('a', 'b'), s::jsonb), 'ZD422: invalid input', what)
  FROM (VALUES
    ('{}', 'an object is not a list'),
    ('null', 'a JSON null is not a list'),
    ('[1]', 'an entry that is not an object'),
    ('[{"id":"c","weight":1,"points":null}]', 'a criterion that is not in the rubric'),
    ('[{"id":"a","weight":1,"points":null},{"id":"a","weight":2,"points":null}]', 'two entries for one criterion'),
    ('[{"id":"a","weight":null,"points":null}]', 'an entry with neither'),
    ('[{"id":"a","weight":1}]', 'a missing key'),
    ('[{"id":"a","weight":1,"points":null,"sum":1}]', 'an unknown key'),
    ('[{"id":1,"weight":1,"points":null}]', 'an id that is not text'),
    ('[{"id":"a","weight":0,"points":null}]', 'a weight under 1'),
    ('[{"id":"a","weight":101,"points":null}]', 'a weight over 100'),
    ('[{"id":"a","weight":1.5,"points":null}]', 'a weight that is not whole'),
    ('[{"id":"a","weight":"1","points":null}]', 'a weight that is text'),
    ('[{"id":"a","weight":null,"points":[1,2]}]', 'two points'),
    ('[{"id":"a","weight":null,"points":[1,2,3,4]}]', 'four points'),
    ('[{"id":"a","weight":null,"points":[1,2,"3"]}]', 'points that are text'),
    ('[{"id":"a","weight":null,"points":[1,null,3]}]', 'a level without points'),
    ('[{"id":"a","weight":null,"points":[-1,2,3]}]', 'points under 0'),
    ('[{"id":"a","weight":null,"points":[1,2,1000.1]}]', 'points over 1000'),
    ('[{"id":"a","weight":null,"points":[1,2.25,3]}]', 'more than one decimal')
  ) AS t(s, what);
SELECT is((SELECT count(*)::int FROM institution.assignment_rubric_version), 0, 'nothing invalid was stored');

-- The three kinds: words, points, points and weights.
SELECT is(pg_temp.pub('vesna', 'z1', 0, pg_temp.list('a', 'b', 'c'), NULL), '1', 'a rubric of words');
SELECT is(pg_temp.sc('vesna', 'z1', 'teacher'), '1:', 'has no entries');
SELECT is(pg_temp.pub('vesna', 'z1', 1, pg_temp.list('a', 'b', 'c'),
  jsonb_build_array(pg_temp.entry('a', NULL, '[0, 2.5, 1000]'))), '2', 'points for one criterion');
SELECT is(pg_temp.sc('vesna', 'z1', 'teacher'), '2:a/-/[0, 2.5, 1000]', 'the teacher reads the points as written');
SELECT is(pg_temp.pub('vesna', 'z1', 2, pg_temp.list('a', 'b', 'c'),
  jsonb_build_array(pg_temp.entry('a', 30, '[0, 2.5, 5]'), pg_temp.entry('b', 100, '[5, 3, 1]'))), '3',
  'points and weights; the weights need not make a total and the points need not rise');
SELECT is(pg_temp.sc('vesna', 'z1', 'teacher'), '3:a/30/[0, 2.5, 5],b/100/[5, 3, 1]', 'the teacher reads both');
SELECT is(pg_temp.sc(a, 'z1', 'student'), '3:a/30/[0, 2.5, 5],b/100/[5, 3, 1]', a || ' reads the same before submitting')
  FROM (VALUES ('ana'), ('dora')) AS t(a);
SELECT is(pg_temp.sc('tomo', 'z1', 'student'), 'ZD404: not found', 'a student of another institution still reads 404');
SELECT is(pg_temp.pub('vesna', 'z1', 2, pg_temp.list('a'), '[]'), 'ZD409: conflict', 'a stale expected version is a conflict');

-- The scale is a change like any other: the criteria it touched are the reworded ones.
SELECT is((SELECT reworded FROM institution.assignment_rubric_change WHERE to_version = 2), ARRAY['a'], 'version 2 changed only a');
SELECT is((SELECT reworded FROM institution.assignment_rubric_change WHERE to_version = 3), ARRAY['a', 'b'], 'version 3 changed a and b, not c');

-- A client that knows no scale keeps it for the criteria that stay.
SELECT is(pg_temp.old('vesna', 'z1', 3, pg_temp.list('d', 'b')), '4', 'an older client publishes criteria only');
SELECT is(pg_temp.sc('vesna', 'z1', 'teacher'), '4:b/100/[5, 3, 1]', 'b keeps its entry, the one of the removed a is gone');
SELECT is((SELECT reworded FROM institution.assignment_rubric_change WHERE to_version = 4), ARRAY[]::text[], 'and b is not called reworded');

-- A copy of the assignment carries the scale of the latest version. It writes the assignment before
-- its first version, as the deferred constraint lets it outside this file.
SET CONSTRAINTS institution.assignment_current_version_institution_fkey DEFERRED;
INSERT INTO ref VALUES ('key1', '00000000-0000-4000-8000-00000000c4f1');
SELECT ok(pg_temp.ask('vesna', format('SELECT institution.copy_assignment(%L, %L, %L::uuid, NULL, NULL)::text',
  pg_temp.id('z1'), pg_temp.id('k1'), pg_temp.id('key1'))) !~ '^[0-9A-Z]{5}: ', 'Vesna copies z1');
INSERT INTO ref SELECT 'copy1', id::text FROM institution.assignment WHERE request_id = pg_temp.id('key1');
SELECT is(pg_temp.sc('vesna', 'copy1', 'teacher'), '1:b/100/[5, 3, 1]', 'the copy has the scale at version 1');

-- An empty list makes a rubric of words again; what was stored stays.
SELECT is(pg_temp.pub('vesna', 'z1', 4, pg_temp.list('d', 'b'), '[]'), '5', 'the teacher removes the scale');
SELECT is(pg_temp.sc('ana', 'z1', 'student'), '5:', 'the student reads no entries');
SELECT is((SELECT reworded FROM institution.assignment_rubric_change WHERE to_version = 5), ARRAY['b'], 'b lost its entry');
SELECT is((SELECT string_agg(version || '=' || coalesce(jsonb_array_length(scale), 0), ',' ORDER BY version)
  FROM institution.assignment_rubric_version WHERE assignment_id = pg_temp.id('z1')), '1=0,2=1,3=2,4=1,5=0', 'every version keeps its own');
SELECT throws_ok($$ UPDATE institution.assignment_rubric_version SET scale = NULL WHERE version = 3 $$, 'ZD409', NULL,
  'a stored scale is never changed');

-- The work of a mentor: the mentor writes, their student reads.
SELECT is(pg_temp.pub('marko', 'zm1', 0, pg_temp.list('a'), jsonb_build_array(pg_temp.entry('a', 1, NULL))), '1', 'a mentor sets a scale for the thesis');
SELECT is(pg_temp.sc('ana', 'zm1', 'student'), '1:a/1/-', 'and Ana reads it');
SELECT is(pg_temp.sc('vesna', 'zm1', 'teacher'), 'ZD404: not found', 'a teacher of another course does not');

SELECT * FROM finish();
ROLLBACK;
