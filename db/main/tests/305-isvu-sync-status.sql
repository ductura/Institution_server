-- SRV-DS-ISVU-SINK (Ductus#2063): app.my_isvu_sync() answers the caller's
-- last ISVU sync (the latest confirmed ISVU roster import of a course the
-- caller is an open member of) and whether ISVU did not recognise the caller
-- (the institution has a confirmed ISVU import, the caller is in no course and
-- holds no role but student). Imports are written directly as an
-- administrator's confirmed or unconfirmed preview would leave them; every
-- person, course and time is invented (fixtures/institution.inc).
BEGIN;
\ir fixtures/institution.inc
SET LOCAL lc_messages TO 'C';
SET LOCAL TimeZone TO 'UTC';
SELECT plan(32);

-- The caller's answer as "<synced_at or ->/<unrecognized>", or the refusal.
CREATE FUNCTION pg_temp.sync(p_actor text) RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor,
    $q$ SELECT coalesce(synced_at::text, '-') || '/' || unrecognized FROM app.my_isvu_sync() $q$)
$$;
-- An import of p_course by the administrator of its institution; confirmed at
-- p_at, or an unconfirmed preview when p_at is null.
CREATE TEMP TABLE import_row (course text, source text, at timestamptz);
CREATE FUNCTION pg_temp.write_imports() RETURNS void
LANGUAGE sql AS $$
  INSERT INTO institution.roster_import (institution_id, course_id, source, created_by, created_at, expires_at,
                                         row_count, new_count, confirmed_by, confirmed_at,
                                         enrolled_count, already_count, skipped_count)
  SELECT c.institution_id, c.id, v.source, a.id,
         coalesce(v.at, now()) - interval '1 minute', coalesce(v.at, now()) + interval '29 minutes', 0, 0,
         CASE WHEN v.at IS NOT NULL THEN a.id END, v.at,
         CASE WHEN v.at IS NOT NULL THEN 0 END, CASE WHEN v.at IS NOT NULL THEN 0 END,
         CASE WHEN v.at IS NOT NULL THEN 0 END
    FROM import_row v
    JOIN institution.course c ON c.id = pg_temp.id(v.course)
    JOIN person a ON a.institution_id = c.institution_id AND a.name IN ('iva', 'lea');
  DELETE FROM import_row;
$$;

-- 1. One SECURITY DEFINER function of the owner, empty path, STABLE, and
--    only the web process may call it.
SELECT ok((SELECT prosecdef FROM pg_proc WHERE oid = 'app.my_isvu_sync()'::regprocedure),
          'my_isvu_sync is SECURITY DEFINER');
SELECT is((SELECT pg_get_userbyid(proowner)::text FROM pg_proc WHERE oid = 'app.my_isvu_sync()'::regprocedure),
          'ductus_identity', 'my_isvu_sync belongs to ductus_identity');
SELECT is((SELECT proconfig FROM pg_proc WHERE oid = 'app.my_isvu_sync()'::regprocedure),
          ARRAY['search_path=""'], 'my_isvu_sync runs with an empty search_path');
SELECT is((SELECT provolatile::text FROM pg_proc WHERE oid = 'app.my_isvu_sync()'::regprocedure),
          's', 'my_isvu_sync is STABLE: it writes nothing');
SELECT is(
  (SELECT array_agg(r.rolname::text ORDER BY r.rolname) FROM pg_roles r
    WHERE r.rolname LIKE 'ductus\_%' AND r.rolname NOT LIKE '%\_local' AND r.rolname <> 'ductus_identity'
      AND has_function_privilege(r.oid, 'app.my_isvu_sync()', 'EXECUTE')),
  ARRAY['ductus_app'], 'my_isvu_sync is executable by ductus_app alone');
SELECT ok(NOT has_function_privilege('public', 'app.my_isvu_sync()', 'EXECUTE'),
          'PUBLIC does not execute my_isvu_sync');

-- 2. Without a live session: ZD401.
SELECT is(pg_temp.sync(v.actor), 'ZD401: not authenticated', v.actor || ': ' || v.what)
FROM (VALUES
  (1, 'anon', 'no session is refused'),
  (2, 'expired', 'an expired session is refused'),
  (3, 'unknown', 'a token without a session is refused')
) AS v (n, actor, what)
ORDER BY v.n;

-- 3. No import at all: no sync, and nobody is unrecognised.
SELECT is(pg_temp.sync(v.actor), '-/false', v.actor || ': no import, no sync, not unrecognised')
FROM (VALUES (1, 'ana'), (2, 'boris')) AS v (n, actor)
ORDER BY v.n;

-- 4. A confirmed Merlin import and an unconfirmed ISVU preview of K1 count
--    for nothing.
INSERT INTO import_row VALUES ('k1', 'merlin', '2026-11-18 08:00:00+00'), ('k1', 'isvu', NULL);
SELECT pg_temp.write_imports() IS NULL AS written \gset
SELECT is(pg_temp.sync(v.actor), '-/false', v.actor || ': ' || v.what)
FROM (VALUES
  (1, 'ana', 'a Merlin import and an unconfirmed ISVU preview of her course are no sync'),
  (2, 'boris', 'without a confirmed ISVU import nobody is unrecognised')
) AS v (n, actor, what)
ORDER BY v.n;

-- 5. A confirmed ISVU import of fak-b's K3 counts only there.
INSERT INTO import_row VALUES ('k3', 'isvu', '2026-11-19 07:00:00+00');
SELECT pg_temp.write_imports() IS NULL AS written \gset
SELECT is(pg_temp.sync(v.actor), v.answer, v.actor || ': ' || v.what)
FROM (VALUES
  (1, 'tomo', '2026-11-19 07:00:00+00/false', 'a student of K3 reads its ISVU import'),
  (2, 'lea', '-/false', 'the administrator of fak-b, in no course, is not unrecognised'),
  (3, 'ana', '-/false', 'another institution''s import is no sync of fak-a'),
  (4, 'boris', '-/false', 'another institution''s import makes nobody of fak-a unrecognised')
) AS v (n, actor, answer, what)
ORDER BY v.n;

-- 6. Two confirmed ISVU imports of K1: its members read the latest; fak-a
--    accounts in no course with no role but student are unrecognised.
INSERT INTO import_row VALUES ('k1', 'isvu', '2026-11-20 08:00:00+00'), ('k1', 'isvu', '2026-11-21 09:30:00+00');
SELECT pg_temp.write_imports() IS NULL AS written \gset
SELECT is(pg_temp.sync(v.actor), v.answer, v.actor || ': ' || v.what)
FROM (VALUES
  (1, 'ana', '2026-11-21 09:30:00+00/false', 'a student of K1 reads the latest of its imports'),
  (2, 'dora', '2026-11-21 09:30:00+00/false', 'so does the other student of K1'),
  (3, 'vesna', '2026-11-21 09:30:00+00/false', 'the teacher of K1 is a member of any role'),
  (4, 'marko', '-/false', 'a member of K2, which has no ISVU import, has no sync but is not unrecognised'),
  (5, 'boris', '-/true', 'a student in no course of an institution with an ISVU import is unrecognised'),
  (6, 'nina', '-/true', 'a teacher role nobody confirmed is still only a student'),
  (7, 'iva', '-/false', 'the administrator in no course is not unrecognised'),
  (8, 'petra', '2026-11-19 07:00:00+00/false', 'the teacher of K3 reads only her institution''s import'),
  (9, 'tomo', '2026-11-19 07:00:00+00/false', 'fak-a''s imports change nothing in fak-b')
) AS v (n, actor, answer, what)
ORDER BY v.n;

-- 7. Only the caller's own courses: a later import of K2 is Marko's alone.
INSERT INTO import_row VALUES ('k2', 'isvu', '2026-11-22 10:00:00+00');
SELECT pg_temp.write_imports() IS NULL AS written \gset
SELECT is(pg_temp.sync(v.actor), v.answer, v.actor || ': ' || v.what)
FROM (VALUES
  (1, 'ana', '2026-11-21 09:30:00+00/false', 'an import of a course she is not in is not her sync'),
  (2, 'marko', '2026-11-22 10:00:00+00/false', 'the teacher of K2 reads its import')
) AS v (n, actor, answer, what)
ORDER BY v.n;

-- 8. A membership that ended counts for nothing.
UPDATE institution.course_member SET member_to = now() WHERE user_id = pg_temp.id('dora');
SELECT is(pg_temp.sync('dora'), '-/true', 'dora: after leaving K1 she has no sync and is unrecognised');
SELECT is(pg_temp.sync('ana'), '2026-11-21 09:30:00+00/false', 'ana: another student leaving changes nothing');

-- 9. A confirmed teacher in no course is never unrecognised.
UPDATE institution.course_member SET member_to = now() WHERE user_id IN (pg_temp.id('marko'), pg_temp.id('vesna'));
SELECT is(pg_temp.sync(v.actor), '-/false', v.actor || ': a confirmed teacher in no course is not unrecognised')
FROM (VALUES (1, 'marko'), (2, 'vesna')) AS v (n, actor)
ORDER BY v.n;

SELECT * FROM finish();
ROLLBACK;
