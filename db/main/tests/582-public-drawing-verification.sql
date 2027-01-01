-- TEH-135: institution.public_work_drawing_match. The version id and the
-- SHA-256 of a printed drawing's QR give true only together, for everybody
-- and without a session; everything else is the same false. Every person,
-- title, file and hash below is invented (fixtures/evidence-acceptance.inc).
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc

SELECT plan(33);

CREATE FUNCTION pg_temp.matches(p_actor text, p_version text, p_sha text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format('SELECT institution.public_work_drawing_match(%s::uuid, %s)::text', p_version, p_sha))
$$;

-- 1. Catalogue: what it takes, what it gives and who may call it.
SELECT is(pg_get_function_arguments('institution.public_work_drawing_match(uuid,text)'::regprocedure),
  'p_version_id uuid, p_sha256 text', 'only the two values of the QR: no person, session or institution');
SELECT is(pg_get_function_result('institution.public_work_drawing_match(uuid,text)'::regprocedure),
  'boolean', 'the answer is one boolean and nothing of the drawing');
SELECT ok((SELECT p.prosecdef AND p.provolatile = 's' AND p.proowner = 'ductus_identity'::regrole
                  AND 'search_path=""' = ANY (p.proconfig)
             FROM pg_proc p WHERE p.oid = 'institution.public_work_drawing_match(uuid,text)'::regprocedure),
  'a STABLE SECURITY DEFINER function of the owner of the drawings with an empty search_path');
SELECT is(ARRAY(SELECT r FROM unnest(ARRAY['ductus_app', 'ductus_worker', 'ductus_retention', 'ductus_evidence',
    'ductus_auth', 'ductus_migrator', 'ductus_test_stranger']) r
  WHERE has_function_privilege(r, 'institution.public_work_drawing_match(uuid,text)', 'EXECUTE')),
  ARRAY['ductus_app'], 'only the web role executes it');
SELECT is_empty($$ SELECT 1 FROM pg_proc p, aclexplode(p.proacl) a
  WHERE p.oid = 'institution.public_work_drawing_match(uuid,text)'::regprocedure AND a.grantee = 0 $$,
  'PUBLIC has no EXECUTE');

-- Ana's drawing on Z1 in two versions: a DWG (file a, image 0), then file b.
SELECT is(pg_temp.ask('ana', format($q$ SELECT bool_or(created)::text FROM institution.add_work_drawing({z1}, 'Tlocrt prizemlja',
    NULL, 'tlocrt.dwg', 'image/vnd.dwg', 4096, %L, 'crtezi/a', 'application/pdf', 1024, %L, 'crtezi/a-slika') $q$,
  repeat('a', 64), repeat('0', 64))), 'true', 'fixture: the first version');
INSERT INTO ref VALUES
  ('drawing', pg_temp.ask('ana', $$ SELECT min(drawing_id::text) FROM institution.work_drawings({z1}) $$)),
  ('v1', pg_temp.ask('ana', $$ SELECT version_id::text FROM institution.work_drawings({z1}) WHERE version = 1 $$));
SELECT is(pg_temp.ask('ana', format($q$ SELECT bool_or(created)::text FROM institution.add_work_drawing_version({drawing}, 1,
    'Dodani prozori.', 'tlocrt.dwg', 'image/vnd.dwg', 4096, %L, 'crtezi/b', 'application/pdf', 1024, %L, 'crtezi/b-slika') $q$,
  repeat('b', 64), repeat('1', 64))), 'true', 'fixture: the second version');
INSERT INTO ref VALUES
  ('v2', pg_temp.ask('ana', $$ SELECT version_id::text FROM institution.work_drawings({z1}) WHERE version = 2 $$)),
  ('unknown', '00000000-0000-4000-8000-0000000000ff'),
  ('a', repeat('a', 64)), ('b', repeat('b', 64)), ('image', repeat('0', 64)), ('other', repeat('e', 64)),
  ('upper', repeat('A', 64)), ('short', repeat('a', 63)), ('long', repeat('a', 65)), ('empty', '');

-- 2. The same answer for everybody: no session, the student, the teacher, a
-- student of the same course, the administrator and another institution.
SELECT is(pg_temp.matches(w.who, '{v1}', '{a}'), 'true', w.who || ': the QR of the first version matches')
  FROM unnest(ARRAY['anon', 'ana', 'vesna', 'dora', 'iva', 'petra']) AS w (who);
SELECT is(pg_temp.matches(w.who, '{v1}', '{other}'), 'false', w.who || ': another hash does not')
  FROM unnest(ARRAY['anon', 'ana', 'vesna', 'dora', 'iva', 'petra']) AS w (who);

-- 3. An older version keeps its own answer; the two versions are not mixed.
SELECT is(pg_temp.matches('anon', c.version, c.sha), c.answer, c.what)
  FROM (VALUES
    ('{v2}', '{b}', 'true', 'the second version matches its own file'),
    ('{v1}', '{b}', 'false', 'the first version does not match the file of the second'),
    ('{v2}', '{a}', 'false', 'nor the second the file of the first'),
    ('{v1}', '{image}', 'false', 'the hash of the image shown for a DWG is not the fingerprint of the version'),
    ('{unknown}', '{a}', 'false', 'an unknown version with a known hash is the same false'),
    ('{unknown}', '{other}', 'false', 'as an unknown version with an unknown hash'),
    ('{drawing}', '{a}', 'false', 'the id of the drawing is not the id of a version'),
    ('{v1}', '{upper}', 'false', 'the hash in upper case is not the stored one'),
    ('{v1}', '{short}', 'false', 'a shorter hash does not match'),
    ('{v1}', '{long}', 'false', 'nor a longer one'),
    ('{v1}', '{empty}', 'false', 'nor an empty one'),
    ('{v1}', 'NULL', 'false', 'no hash is false, never NULL'),
    ('NULL', '{a}', 'false', 'no version is false, never NULL'),
    ('NULL', 'NULL', 'false', 'and so is nothing at all')
  ) AS c (version, sha, answer, what);

SELECT * FROM finish();
ROLLBACK;
