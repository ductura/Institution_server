-- PRISTUP-POPIS-SRV: the monthly review of who holds which access role in the
-- institution (20261224300000_institution_access_list.sql). Only a confirmed
-- administrator reads it, and only the own institution; another institution's
-- people are never in the answer; pending, revoked and ended roles are not in
-- it; no login time, address or identifier is returned; nothing is written.
-- Every person and name is invented (fixtures/institution.inc).
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/institution.inc
SELECT no_plan();

-- 1. Catalogue: a definer owned by the identity role, executed only by the web role, no argument.
SELECT is(
  (SELECT p.prosecdef::text || ' ' || p.proowner::regrole::text || ' ' || array_to_string(p.proconfig, ',')
          || ' ' || p.pronargs::text
     FROM pg_proc p WHERE p.oid = 'app.institution_access_list()'::regprocedure),
  'true ductus_identity search_path="" 0', 'a SECURITY DEFINER of the identity role with an empty search_path and no argument');
SELECT is_empty(
  $$ SELECT r.rolname || ' may execute'
       FROM (SELECT rolname::text FROM pg_roles
              WHERE rolname LIKE 'ductus\_%' AND NOT rolcanlogin AND rolname NOT IN ('ductus_app', 'ductus_identity')
             UNION ALL SELECT 'public') AS r
      WHERE has_function_privilege(r.rolname, 'app.institution_access_list()', 'EXECUTE') $$,
  'only ductus_app and the owner execute the access list');
SELECT ok(has_function_privilege('ductus_app', 'app.institution_access_list()', 'EXECUTE'), 'the web role executes it');
SELECT ok(NOT has_schema_privilege('ductus_identity', 'app', 'CREATE'), 'after the migration the owner keeps no CREATE on app');
SELECT is(pg_get_function_result('app.institution_access_list()'::regprocedure),
  'TABLE(person_id uuid, given_name text, family_name text, role text, granted_at timestamp with time zone,'
  ' granted_by uuid, granted_by_given_name text, granted_by_family_name text)',
  'the columns: who, which role, since when, by whom; no address, identifier or login time');

-- 2. Invented names, and the network engineer appointments of both institutions.
INSERT INTO identity.person_name (user_id, institution_id, given_name, family_name)
SELECT p.id, p.institution_id, n.given_name, n.family_name
FROM (VALUES ('iva', 'Iva', 'Upravić'), ('vesna', 'Vesna', 'Nastavnić'), ('marko', 'Marko', 'Mrežić'),
             ('lea', 'Lea', 'Drugić'), ('petra', 'Petra', 'Drugić')) AS n (name, given_name, family_name)
JOIN person p USING (name);
-- Marko is a teacher and the network engineer of fak-a (appointed by Iva); Vesna's earlier appointment
-- was revoked; Petra is the network engineer of fak-b (appointed by Lea). Nina's teacher role is pending.
INSERT INTO identity.network_engineer_appointment (institution_id, user_id, appointed_by, appointed_at, revoked_at)
SELECT p.institution_id, p.id, pg_temp.id(a.by), a.at::timestamptz, a.revoked::timestamptz
FROM (VALUES
  ('marko', 'iva', '2026-11-02 08:00:00+00', NULL), ('vesna', 'iva', '2026-10-01 08:00:00+00', '2026-10-15 08:00:00+00'),
  ('petra', 'lea', '2026-11-03 08:00:00+00', NULL)
) AS a (name, by, at, revoked)
JOIN person p USING (name);
-- A teacher role of fak-a that was ended (Boris), which must not be listed.
INSERT INTO institution.institution_role (institution_id, user_id, role, confirmed_by, confirmed_at, revoked_at)
VALUES (pg_temp.id('fak_a'), pg_temp.id('boris'), 'teacher', pg_temp.id('iva'),
        '2026-09-01 08:00:00+00', '2026-09-20 08:00:00+00');
INSERT INTO ref VALUES ('rows_before', (SELECT (SELECT count(*) FROM institution.institution_role)
                                              + (SELECT count(*) FROM identity.network_engineer_appointment))::text);

-- One row as a line: the role, who, who granted it (- for none).
CREATE FUNCTION pg_temp.list(p_actor text) RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, $q$
    SELECT coalesce(string_agg(role || ':' || coalesce(given_name, '-') || '<' || coalesce(granted_by_given_name, '-'),
                               ' | ' ORDER BY ord), '')
      FROM (SELECT l.*, row_number() OVER () AS ord FROM app.institution_access_list() l) AS l $q$)
$$;

-- 3. The administrator of fak-a reads exactly fak-a: the administrator first (the operator
-- appointed Iva, so nobody granted it), then the network engineer, then the teachers.
SELECT is(pg_temp.list('iva'),
  'admin:Iva<- | network_engineer:Marko<Iva | teacher:Vesna<Iva | teacher:Marko<Iva',
  'Iva sees the administrator, the network engineer and the teachers of fak-a, with who granted each');
SELECT is(pg_temp.list('lea'),
  'admin:Lea<- | network_engineer:Petra<Lea | teacher:Petra<Lea',
  'Lea sees only fak-b: nothing of fak-a, and Petra, engineer and teacher, once per role');
SELECT is(pg_temp.ask('iva', $$ SELECT count(*)::text FROM app.institution_access_list() WHERE person_id IN ({lea}, {petra}, {tomo}) $$),
  '0', 'no person of fak-b is in the list of fak-a');
SELECT is(pg_temp.ask('lea', $$ SELECT count(*)::text FROM app.institution_access_list()
                                 WHERE person_id IN ({iva}, {vesna}, {marko}, {nina}, {boris}) $$),
  '0', 'no person of fak-a is in the list of fak-b');
SELECT is(pg_temp.ask('iva', $$ SELECT count(*)::text FROM app.institution_access_list() WHERE person_id IN ({nina}, {boris}) $$),
  '0', 'a pending role (Nina) and an ended role (Boris) are not listed');
SELECT is(pg_temp.ask('iva', $$ SELECT count(*)::text FROM app.institution_access_list() WHERE role = 'network_engineer' AND person_id = {vesna} $$),
  '0', 'a revoked network engineer appointment is not listed');
SELECT is(pg_temp.ask('iva', $$ SELECT to_char(granted_at AT TIME ZONE 'UTC', 'YYYY-MM-DD')
                                 FROM app.institution_access_list() WHERE role = 'network_engineer' $$),
  '2026-11-02', 'the time of the appointment is the time since when the role is held');

-- 4. Everybody who is not a confirmed administrator of the institution is refused.
SELECT is(pg_temp.ask(c.actor, 'SELECT count(*)::text FROM app.institution_access_list()'), c.result,
  format('%s reads the access list: %s', c.actor, c.result))
FROM (VALUES
  ('vesna', 'ZD403: forbidden'), ('marko', 'ZD403: forbidden'), ('petra', 'ZD403: forbidden'),
  ('nina', 'ZD403: forbidden'), ('ana', 'ZD403: forbidden'), ('boris', 'ZD403: forbidden'),
  ('tomo', 'ZD403: forbidden'),
  ('anon', 'ZD401: not authenticated'), ('closed', 'ZD401: not authenticated'),
  ('expired', 'ZD401: not authenticated'), ('unknown', 'ZD401: not authenticated')
) AS c (actor, result);
-- 5. Two reads give the same list (the export is made from this one answer), and nothing was written.
SELECT is(pg_temp.ask('iva', $$ SELECT md5(string_agg(person_id::text || role || granted_at::text, ',' ORDER BY role, person_id))
                                 FROM app.institution_access_list() $$),
  pg_temp.ask('iva', $$ SELECT md5(string_agg(person_id::text || role || granted_at::text, ',' ORDER BY role, person_id))
                          FROM app.institution_access_list() $$),
  'the same read twice gives the same list');
SELECT is((SELECT ((SELECT count(*) FROM institution.institution_role)
                   + (SELECT count(*) FROM identity.network_engineer_appointment))::text),
  (SELECT val FROM ref WHERE name = 'rows_before'), 'no read of the list wrote a row');

SELECT * FROM finish();
ROLLBACK;
