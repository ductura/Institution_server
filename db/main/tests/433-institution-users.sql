-- ADM-KOR-1-SRV: one page of the users of the institution
-- (20261227500000_institution_users.sql). Only an administrator whose role is
-- in force reads it, and only the own institution; the application
-- administrator, an address, an identifier and a login time are never in it.
-- Every person and name is invented (fixtures/institution.inc).
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/institution.inc
SELECT no_plan();

-- 1. Catalogue: a definer owned by the identity role, executed only by the web role.
SELECT is(
  (SELECT p.prosecdef::text || ' ' || p.proowner::regrole::text || ' ' || array_to_string(p.proconfig, ',')
          || ' ' || p.provolatile::text
     FROM pg_proc p WHERE p.oid = 'app.institution_users(integer, text, text)'::regprocedure),
  'true ductus_identity search_path="" s', 'a STABLE SECURITY DEFINER of the identity role with an empty search_path');
SELECT is_empty(
  $$ SELECT r.rolname || ' may execute'
       FROM (SELECT rolname::text FROM pg_roles
              WHERE rolname LIKE 'ductus\_%' AND NOT rolcanlogin AND rolname NOT IN ('ductus_app', 'ductus_identity')
             UNION ALL SELECT 'public') AS r
      WHERE has_function_privilege(r.rolname, 'app.institution_users(integer, text, text)', 'EXECUTE') $$,
  'only ductus_app and the owner execute the list of users');
SELECT ok(has_function_privilege('ductus_app', 'app.institution_users(integer, text, text)', 'EXECUTE'), 'the web role executes it');
SELECT ok(NOT has_schema_privilege('ductus_identity', 'app', 'CREATE'), 'after the migration the owner keeps no CREATE on app');
SELECT is(pg_get_function_result('app.institution_users(integer, text, text)'::regprocedure),
  'TABLE(total integer, user_id uuid, given_name text, family_name text, roles text[], state text)',
  'the columns: who, which roles, which state; no address, identifier or login time');

-- 2. More invented people of fak-a, one for each way a state comes about.
INSERT INTO person (name, id, institution_id, faculty)
SELECT n.name, ('00000000-0000-4000-8000-0000000002' || lpad(n.n::text, 2, '0'))::uuid, pg_temp.id('fak_a'), 'fak-a'
FROM (VALUES ('ended', 1), ('offboarded', 2), ('returning', 3), ('graduate', 4), ('exengineer', 5),
             ('lapsed', 6), ('stale', 7), ('appadmin', 8), ('appteacher', 9), ('exapp', 10), ('oldadmin', 11)) AS n (name, n);
INSERT INTO ref SELECT name, id::text FROM person WHERE id::text LIKE '%0000000002__';
INSERT INTO identity.user_account (id, institution_id, oidc_issuer, oidc_subject, hr_edu_person_unique_id)
SELECT id, institution_id, 'https://idp.example.invalid', 'subject-' || name, name || '@example.invalid'
FROM person WHERE id::text LIKE '%0000000002__';
INSERT INTO identity.person_name (user_id, institution_id, given_name, family_name)
SELECT p.id, p.institution_id, n.given_name, n.family_name
FROM (VALUES ('iva', 'Iva', 'Upravić'), ('vesna', 'Vesna', 'Čačić'), ('marko', 'Marko', 'Cvitić'),
             ('nina', 'Nina', 'Ćosić'), ('ana', 'Ana', 'Šarić'), ('dora', 'Dora', 'Sever'),
             ('lea', 'Lea', 'Drugić'), ('petra', 'Petra', 'Drugić')) AS n (name, given_name, family_name)
JOIN person p USING (name);

INSERT INTO institution.institution_role (institution_id, user_id, role, confirmed_by, confirmed_at, revoked_at, expires_at)
SELECT pg_temp.id('fak_a'), pg_temp.id(r.name), r.role, CASE WHEN r.confirmed IS NOT NULL THEN pg_temp.id('iva') END,
       r.confirmed, r.revoked, r.expires
FROM (VALUES
  ('ended', 'teacher', now() - interval '60 days', now() - interval '30 days', NULL::timestamptz),
  ('offboarded', 'teacher', NULL, now() - interval '30 days', NULL),
  ('returning', 'teacher', now() - interval '60 days', now() - interval '30 days', NULL),
  ('returning', 'admin', NULL, NULL, NULL),
  ('lapsed', 'teacher', now() - interval '60 days', NULL, now() - interval '1 day'),
  ('appteacher', 'teacher', now() - interval '60 days', NULL, NULL),
  ('oldadmin', 'admin', now() - interval '60 days', now() - interval '30 days', NULL)
) AS r (name, role, confirmed, revoked, expires);
INSERT INTO institution.person_offboarding (institution_id, user_id, actor_id, reason, revoked_roles, closed_sessions)
SELECT pg_temp.id('fak_a'), pg_temp.id(o.name), pg_temp.id('iva'), 'Odlazak', 1, 0
FROM (VALUES ('offboarded'), ('returning')) AS o (name);
INSERT INTO institution.course_member (course_id, institution_id, user_id, role, member_from, member_to)
VALUES (pg_temp.id('k1'), pg_temp.id('fak_a'), pg_temp.id('graduate'), 'student', now() - interval '90 days', now() - interval '1 day'),
       (pg_temp.id('k1'), pg_temp.id('fak_a'), pg_temp.id('ended'), 'teacher', now() - interval '90 days', NULL);
INSERT INTO identity.network_engineer_appointment (institution_id, user_id, appointed_by, appointed_at, revoked_at)
VALUES (pg_temp.id('fak_a'), pg_temp.id('marko'), pg_temp.id('iva'), now() - interval '9 days', NULL),
       (pg_temp.id('fak_a'), pg_temp.id('dora'), pg_temp.id('iva'), now() - interval '9 days', NULL),
       (pg_temp.id('fak_a'), pg_temp.id('exengineer'), pg_temp.id('iva'), now() - interval '9 days', now() - interval '1 day');
INSERT INTO identity.app_admin (user_id, institution_id, created_at, revoked_at)
VALUES (pg_temp.id('appadmin'), pg_temp.id('fak_a'), now(), NULL), (pg_temp.id('appteacher'), pg_temp.id('fak_a'), now(), NULL),
       (pg_temp.id('exapp'), pg_temp.id('fak_a'), now(), now());

-- The page as lines "name:roles:state" in the order of the answer.
CREATE FUNCTION pg_temp.list(p_actor text, p_args text DEFAULT '1, NULL, NULL') RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format($q$
    SELECT coalesce(string_agg(coalesce(l.family_name, '-') || ':' || array_to_string(l.roles, '+') || ':' || l.state,
                               ' | ' ORDER BY l.ord), '')
      FROM app.institution_users(%s) WITH ORDINALITY AS l (total, user_id, given_name, family_name, roles, state, ord)
     WHERE l.user_id IS NOT NULL $q$, p_args))
$$;
-- The state and roles of one person, or null when the person is not listed.
CREATE FUNCTION pg_temp.one(p_actor text, p_person text) RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format($q$ SELECT state || ':' || array_to_string(roles, '+')
    FROM app.institution_users(1, NULL, NULL) WHERE user_id = {%s} $q$, p_person))
$$;

-- 3. Roles and states.
SELECT is(pg_temp.one('iva', c.name), c.expected, format('%s: %s', c.why, coalesce(c.expected, 'not listed')))
FROM (VALUES
  ('iva', 'active:admin', 'an administrator'),
  ('vesna', 'active:teacher', 'a teacher'),
  ('marko', 'active:network_engineer+teacher', 'a teacher and network engineer, in the closed order'),
  ('dora', 'active:network_engineer+student', 'a student and network engineer'),
  ('ana', 'active:student', 'a student enrolled in a course'),
  ('nina', 'pending:', 'a teacher role waiting for confirmation'),
  ('boris', 'pending:', 'an account that holds nothing yet'),
  ('ended', 'left:', 'a revoked teacher whose course row stayed open'),
  ('offboarded', 'left:', 'offboarded with a role that was never confirmed'),
  ('returning', 'pending:', 'offboarded, with a newer role waiting'),
  ('graduate', 'left:', 'the last enrolment ended'),
  ('exengineer', 'left:', 'the appointment was revoked'),
  ('lapsed', 'left:', 'the role passed its end date'),
  ('appadmin', NULL, 'the application administrator'),
  ('appteacher', 'active:teacher', 'an application administrator who also teaches here, only as a teacher'),
  ('exapp', 'pending:', 'a revoked application administrator is an ordinary account')
) AS c (name, expected, why);

-- 4. The order (Croatian, nameless last) and the other institution.
SELECT matches(pg_temp.list('iva'), '^Cvitić:[^|]* \| Čačić:[^|]* \| Ćosić:[^|]* \| Sever:[^|]* \| Šarić:[^|]* \| Upravić:[^|]*( \| -:[^|]*)+$',
  'c, č, ć, s, š, u, and people without a name last');
SELECT is(pg_temp.list('lea'), 'Drugić:admin:active | Drugić:teacher:active | -:student:active', 'Lea sees only fak-b');
SELECT is(pg_temp.ask('iva', format('SELECT count(*)::text FROM app.institution_users(1, NULL, NULL) WHERE user_id IN ({lea}, {petra}, {tomo})')),
  '0', 'no person of fak-b is in the list of fak-a');
SELECT is(pg_temp.ask('iva', 'SELECT DISTINCT total::text FROM app.institution_users(1, NULL, NULL)'),
  (SELECT (count(*) - 1)::text FROM identity.user_account WHERE institution_id = pg_temp.id('fak_a')),
  'the total is every account of fak-a but the application administrator');

-- 5. Filters, alone and together.
SELECT is(pg_temp.list('iva', $$1, 'admin', NULL$$), 'Upravić:admin:active', 'by role: administrators');
SELECT is(pg_temp.list('iva', $$1, 'network_engineer', NULL$$),
  'Cvitić:network_engineer+teacher:active | Sever:network_engineer+student:active', 'by role: anyone who holds it, with all their roles');
SELECT is(pg_temp.list('iva', $$1, 'student', 'active'$$),
  'Sever:network_engineer+student:active | Šarić:student:active', 'by role and state');
SELECT is(pg_temp.list('iva', $$1, 'student', 'left'$$), '', 'a role is held only by the active');
SELECT is(pg_temp.ask('iva', $$ SELECT string_agg(user_id::text, ' ' ORDER BY user_id) FROM app.institution_users(1, NULL, 'pending') $$),
  (SELECT string_agg(id::text, ' ' ORDER BY id) FROM person WHERE name IN ('nina', 'boris', 'returning', 'stale', 'exapp')),
  'by state: pending');
SELECT is(pg_temp.ask('iva', $$ SELECT total::text || ' ' || count(user_id) FROM app.institution_users(1, NULL, 'left') GROUP BY total $$),
  '6 6', 'by state: left, with the total of the filter');
SELECT is(pg_temp.ask('iva', $$ SELECT count(*) || ' ' || max(total) || ' ' || count(user_id) FROM app.institution_users(1, 'student', 'left') $$),
  '1 0 0', 'no match is one row with the total 0 and no person');

-- 6. Who may not read. The operator has no role of the institution; Dora is a network engineer.
INSERT INTO identity.platform_operator (user_id, institution_id) VALUES (pg_temp.id('petra'), pg_temp.id('fak_b'));
SELECT is(pg_temp.list(c.actor), c.expected, format('%s: %s', c.why, c.expected))
FROM (VALUES
  ('vesna', 'ZD403: forbidden', 'a teacher'), ('ana', 'ZD403: forbidden', 'a student'),
  ('dora', 'ZD403: forbidden', 'a network engineer'), ('marko', 'ZD403: forbidden', 'a teacher and network engineer'),
  ('nina', 'ZD403: forbidden', 'a teacher waiting for confirmation'), ('boris', 'ZD403: forbidden', 'an account without a role'),
  ('petra', 'ZD403: forbidden', 'an operator'),
  ('closed', 'ZD401: not authenticated', 'a closed session'), ('expired', 'ZD401: not authenticated', 'an expired session'),
  ('unknown', 'ZD401: not authenticated', 'an unknown session'), ('anon', 'ZD401: not authenticated', 'no session')
) AS c (actor, expected, why);
-- An administrator role that is not in force: waiting, past its end, revoked. The role is Boris's.
INSERT INTO institution.institution_role (institution_id, user_id, role) VALUES (pg_temp.id('fak_a'), pg_temp.id('boris'), 'admin');
SELECT is(pg_temp.list('boris'), 'ZD403: forbidden', 'an administrator who is not confirmed');
UPDATE institution.institution_role SET confirmed_by = pg_temp.id('iva'), confirmed_at = now() - interval '2 days'
 WHERE user_id = pg_temp.id('boris') AND role = 'admin';
SELECT isnt(pg_temp.list('boris'), 'ZD403: forbidden', 'control: once confirmed, the same account reads the list');
UPDATE institution.institution_role SET expires_at = now() - interval '1 day' WHERE user_id = pg_temp.id('boris') AND role = 'admin';
SELECT is(pg_temp.list('boris'), 'ZD403: forbidden', 'an administrator past the end date');
UPDATE institution.institution_role SET expires_at = NULL, revoked_at = now() WHERE user_id = pg_temp.id('boris') AND role = 'admin';
SELECT is(pg_temp.list('boris'), 'ZD403: forbidden', 'a revoked administrator');
SELECT is(pg_temp.ask('vesna', 'SELECT count(*)::text FROM app.institution_users(0, NULL, NULL)'), 'ZD403: forbidden',
  'the right is checked before the arguments');

-- 7. Arguments outside the contract.
SELECT is(pg_temp.list('iva', c.args), 'ZD422: invalid input', format('refused: %s', c.args))
FROM (VALUES ('NULL, NULL, NULL'), ('0, NULL, NULL'), ('-1, NULL, NULL'), ('100000, NULL, NULL'),
             ($$1, 'owner', NULL$$), ($$1, '', NULL$$), ($$1, NULL, 'closed'$$), ($$1, 'admin', ''$$)) AS c (args);

-- 8. Pages: 205 more people of fak-a, 200 of them with one and the same name, so only the id orders them.
CREATE TEMP TABLE before AS SELECT count(*)::integer AS n FROM identity.user_account WHERE institution_id = pg_temp.id('fak_a');
INSERT INTO identity.user_account (id, institution_id, oidc_issuer, oidc_subject, hr_edu_person_unique_id)
SELECT ('00000000-0000-4000-8000-00000001' || lpad(n::text, 4, '0'))::uuid, pg_temp.id('fak_a'),
       'https://idp.example.invalid', 'many-' || n, 'many-' || n || '@example.invalid'
FROM generate_series(1, 205) AS n;
INSERT INTO identity.person_name (user_id, institution_id, given_name, family_name)
SELECT ('00000000-0000-4000-8000-00000001' || lpad(n::text, 4, '0'))::uuid, pg_temp.id('fak_a'), 'Isto', 'Ime'
FROM generate_series(1, 200) AS n;
-- The ids of one page in the order of the answer.
CREATE FUNCTION pg_temp.ids(p_page integer) RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask('iva', format($q$ SELECT string_agg(l.user_id::text, ',' ORDER BY l.ord)
    FROM app.institution_users(%s, NULL, NULL) WITH ORDINALITY AS l (total, user_id, given_name, family_name, roles, state, ord) $q$, p_page))
$$;
SELECT is(pg_temp.ask('iva', format('SELECT count(user_id) || '' '' || max(total) FROM app.institution_users(%s, NULL, NULL)', p.page)),
  CASE p.page WHEN 1 THEN 100 WHEN 2 THEN 100 WHEN 3 THEN b.n + 4 ELSE 0 END || ' ' || (b.n + 204),
  format('page %s: its people and the exact total', p.page))
FROM before b, (VALUES (1), (2), (3), (4), (99999)) AS p (page);
SELECT is((SELECT count(DISTINCT u.id)::integer FROM generate_series(1, 3) AS g, unnest(string_to_array(pg_temp.ids(g), ',')) AS u (id)),
  (SELECT n + 204 FROM before), 'the pages together hold each person once');
SELECT is(pg_temp.ids(2), pg_temp.ids(2), 'the same page is the same twice');
SELECT ok((SELECT array_agg(u.id ORDER BY u.ord) = array_agg(u.id ORDER BY u.id)
             FROM unnest(string_to_array(pg_temp.ids(2), ',')) WITH ORDINALITY AS u (id, ord)
            WHERE u.id LIKE '%-00000001____'), 'people of one name stand by id');

-- 9. Every table is read a fixed number of times, not once for each person: right after a large import
-- the planner has no statistics, and a query that joins these tables then takes minutes. The scans of
-- one call are counted, so the test does not depend on the speed of the machine.
CREATE FUNCTION pg_temp.scans() RETURNS bigint
LANGUAGE sql AS $$
  SELECT sum(coalesce(seq_scan, 0) + coalesce(idx_scan, 0))::bigint FROM pg_stat_xact_all_tables
   WHERE (schemaname, relname) IN (('identity', 'user_account'), ('identity', 'person_name'), ('identity', 'app_admin'),
     ('identity', 'network_engineer_appointment'), ('institution', 'institution_role'), ('institution', 'course_member'),
     ('institution', 'person_offboarding'))
$$;
CREATE FUNCTION pg_temp.scans_of(p_args text) RETURNS bigint
LANGUAGE plpgsql AS $$
DECLARE
  v_before bigint := pg_temp.scans();
BEGIN
  PERFORM pg_temp.ask('iva', format('SELECT count(user_id)::text FROM app.institution_users(%s)', p_args));
  RETURN pg_temp.scans() - v_before;
END $$;
SELECT cmp_ok(pg_temp.scans_of(c.args), '<', 40::bigint, format('a fixed number of scans for more than 200 people: %s', c.args))
FROM (VALUES ('1, NULL, NULL'), ($$1, 'student', NULL$$), ($$1, NULL, 'active'$$), ($$1, NULL, 'left'$$)) AS c (args);

SELECT * FROM finish();
ROLLBACK;
