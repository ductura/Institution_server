-- D1 (institution.users-search.get): people of the institution by a part of the name
-- (20261227383000_institution_users_search.sql). The right, the institution, the roles and the state are
-- those of app.institution_users (test 433); section 3 holds the two together.
-- Every person and name is invented (fixtures/institution.inc).
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/institution.inc
SELECT no_plan();

-- 1. Catalogue.
SELECT is(
  (SELECT p.prosecdef::text || ' ' || p.proowner::regrole::text || ' ' || array_to_string(p.proconfig, ',')
          || ' ' || p.provolatile::text
     FROM pg_proc p WHERE p.oid = 'app.search_institution_users(text, text, text, boolean)'::regprocedure),
  'true ductus_identity search_path="" s', 'a STABLE SECURITY DEFINER of the identity role with an empty search_path');
SELECT is_empty(
  format($$ SELECT r.rolname || ' may execute %1$s'
       FROM (SELECT rolname::text FROM pg_roles
              WHERE rolname LIKE 'ductus\_%%' AND NOT rolcanlogin AND rolname <> ALL (%2$L)
             UNION ALL SELECT 'public') AS r
      WHERE has_function_privilege(r.rolname, %1$L, 'EXECUTE') $$, f.name, f.allowed),
  'nobody else executes ' || f.name)
FROM (VALUES ('app.search_institution_users(text, text, text, boolean)', ARRAY['ductus_app', 'ductus_identity']),
             ('institution.folded_name(text)', ARRAY['ductus_identity'])) AS f (name, allowed);
SELECT ok(has_function_privilege('ductus_app', 'app.search_institution_users(text, text, text, boolean)', 'EXECUTE'), 'the web role executes it');
SELECT ok(NOT has_schema_privilege('ductus_identity', s, 'CREATE'), 'after the migration the owner keeps no CREATE on ' || s)
FROM unnest(ARRAY['app', 'institution']) AS s;
SELECT is(pg_get_function_result('app.search_institution_users(text, text, text, boolean)'::regprocedure),
  'TABLE(user_id uuid, given_name text, family_name text, roles text[], state text, same_name boolean, same_name_and_roles boolean)',
  'the columns: who, which roles, which state, whether the name repeats; no address, identifier or login time');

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
             ('lea', 'Lea', 'Drugić'), ('petra', 'Petra', 'Drugić'),
             ('ended', 'Đurđa', 'Zec-Łuk'), ('offboarded', 'Žarko', 'Pero%vić'), ('returning', 'Zarko', 'Perović'),
             ('graduate', 'Ana', 'SARIC'), ('exengineer', 'Marija Ana', 'Šarić'), ('lapsed', 'Ana', 'Šarić'),
             ('stale', 'Øystein', 'Zec_Luk'), ('appadmin', 'Ana', 'Šarić'), ('appteacher', 'Ana', 'Šarić'),
             ('exapp', 'Ana', 'Ša' || U&'\0301' || 'rić')) AS n (name, given_name, family_name)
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


-- Who a search finds, by the names of the fixture and in the order of the answer.
CREATE FUNCTION pg_temp.args(p_name text, p_role text, p_state text, p_appointable boolean) RETURNS text
LANGUAGE sql AS $$ SELECT format('%L, %L, %L, %L', p_name, p_role, p_state, p_appointable) $$;
CREATE FUNCTION pg_temp.found(p_name text, p_role text DEFAULT NULL, p_state text DEFAULT NULL,
                              p_appointable boolean DEFAULT false, p_actor text DEFAULT 'iva') RETURNS text
LANGUAGE plpgsql AS $$
DECLARE
  v_ids text := pg_temp.ask(p_actor, format(
    'SELECT coalesce(string_agg(l.user_id::text, '','' ORDER BY l.ord), '''')
       FROM app.search_institution_users(%s) WITH ORDINALITY AS l (user_id, g, f, r, s, sn, snr, ord)',
    pg_temp.args(p_name, p_role, p_state, p_appointable)));
BEGIN
  IF v_ids LIKE 'ZD%' THEN RETURN v_ids; END IF;
  RETURN coalesce((SELECT string_agg(p.name, ' ' ORDER BY i.ord)
    FROM unnest(string_to_array(v_ids, ',')) WITH ORDINALITY AS i (id, ord) JOIN person p ON p.id = i.id::uuid), '');
END $$;
-- The same as a set, for a search in which the order is not the question.
CREATE FUNCTION pg_temp.who(p_name text, p_role text DEFAULT NULL, p_state text DEFAULT NULL,
                            p_appointable boolean DEFAULT false, p_actor text DEFAULT 'iva') RETURNS text
LANGUAGE sql AS $$
  SELECT coalesce(string_agg(n, ' ' ORDER BY n COLLATE "C"), '')
    FROM unnest(string_to_array(pg_temp.found(p_name, p_role, p_state, p_appointable, p_actor), ' ')) AS n
$$;

-- 3. The same people, roles and states as the list. Every fixture person gets a name with the word
-- "svatko", so one search returns all of them.
SAVEPOINT everyone;
INSERT INTO identity.person_name (user_id, institution_id, given_name, family_name)
SELECT u.id, u.institution_id, 'Bez', 'Imena' FROM identity.user_account u
 WHERE NOT EXISTS (SELECT 1 FROM identity.person_name n WHERE n.user_id = u.id);
UPDATE identity.person_name SET given_name = 'Svatko ' || given_name;
CREATE FUNCTION pg_temp.rows_of(p_from text) RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask('iva', format($q$ SELECT count(*) || ' ' || string_agg(l.user_id || ':' || array_to_string(l.roles, '+') || ':' || l.state
           || ':' || l.given_name || ':' || l.family_name, ',' ORDER BY l.user_id) FROM %s AS l WHERE l.user_id IS NOT NULL $q$, p_from))
$$;
SELECT is(pg_temp.rows_of(format('app.search_institution_users(''svatko'', %L, %L, false)', f.role, f.state)),
          pg_temp.rows_of(format('app.institution_users(1, %L, %L)', f.role, f.state)),
          format('as the list: role %s, state %s', coalesce(f.role, 'any'), coalesce(f.state, 'any')))
FROM (SELECT r AS role, s AS state FROM unnest(ARRAY[NULL, 'admin', 'network_engineer', 'teacher', 'student']) AS r,
             unnest(ARRAY[NULL, 'active', 'pending', 'left']) AS s) AS f;
SELECT cmp_ok((SELECT split_part(pg_temp.rows_of('app.search_institution_users(''svatko'', NULL, NULL, false)'), ' ', 1)::integer),
  '>', 15, 'control: the comparison is over many people');
ROLLBACK TO SAVEPOINT everyone;

-- 4. The name.
SELECT is(pg_temp.who(c.name), c.expected, format('"%s": %s', c.name, c.why))
FROM (VALUES
  ('šarić', 'ana appteacher exapp exengineer graduate lapsed', 'the whole family name, in every spelling, without the application administrator'),
  ('SARIC', 'ana appteacher exapp exengineer graduate lapsed', 'capital letters and no diacritics'),
  (U&'Sa\0301ric\0301', 'ana appteacher exapp exengineer graduate lapsed', 'diacritics written apart'),
  ('ari', 'ana appteacher exapp exengineer graduate lapsed', 'a part inside a word, in any part of the name'),
  ('šarić ana', 'ana appteacher exapp exengineer graduate lapsed', 'the words in any order'),
  ('  Marija   Šar ', 'exengineer', 'every word is needed; spaces do not count'),
  ('marijaana', '', 'a word does not reach over a space'),
  ('đurđa', 'ended', 'đ'), ('DURDA', 'ended', 'đ is found as d'), ('luk', 'ended stale', 'ł is found as l'),
  ('oystein', 'stale', 'ø is found as o'),
  ('o%v', 'offboarded', 'a percent sign is a letter like any other'), ('perović', 'returning', 'and not a wildcard'),
  ('c_l', 'stale', 'an underline is a letter like any other'), ('c.l', '', 'a dot is not a pattern'),
  ('\\', '', 'a backslash is not a pattern'), ('drugić', '', 'nobody of the other institution'),
  ('boris', '', 'a person without a released name is not found by the fixture name')
) AS c (name, expected, why);
SELECT is(pg_temp.who('drugić', NULL, NULL, false, 'lea'), 'lea petra', 'control: Lea finds the people of fak-b');
SELECT is(pg_temp.found('ić', NULL, 'active'), 'marko vesna ana appteacher iva', 'the order of the list: Croatian, by the family name');

-- 5. The filters.
SELECT is(pg_temp.who('ana', 'teacher'), 'appteacher', 'by role');
SELECT is(pg_temp.who('ana', NULL, 'left'), 'exengineer graduate lapsed', 'by state');
SELECT is(pg_temp.who('ana', 'student', 'active'), 'ana', 'by role and state');
SELECT is(pg_temp.who('ana', 'student', 'left'), '', 'a role is held only by the active');

-- 6. Who can be appointed: a departure leaves a person out, a revoked or expired role does not.
SELECT is(pg_temp.who('arko'), 'marko offboarded returning', 'control: without the mark the departed is found');
SELECT is(pg_temp.who('arko', NULL, NULL, true), 'marko returning', 'the departed is left out; one who has a newer role waiting is not');
SELECT is(pg_temp.who('ana', NULL, 'left', true), 'exengineer graduate lapsed', 'a revoked appointment, an ended enrolment and an expired role are no departure');
SELECT is(pg_temp.who('iva'), 'iva', 'control: the asking administrator is found');
SELECT is(pg_temp.who('iva', NULL, NULL, true), '', 'and is left out when they ask whom to appoint');

-- 7. The same name.
CREATE FUNCTION pg_temp.marks(p_name text, p_role text DEFAULT NULL, p_state text DEFAULT NULL) RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask('iva', format($q$ SELECT string_agg(p.name || ':' || l.same_name::int || l.same_name_and_roles::int, ' ' ORDER BY p.name)
    FROM app.search_institution_users(%s) l JOIN (SELECT * FROM (VALUES %s) v (name, id)) p ON p.id::uuid = l.user_id $q$,
    pg_temp.args(p_name, p_role, p_state, false), (SELECT string_agg(format('(%L, %L)', name, id), ', ') FROM person)))
$$;
SELECT is(pg_temp.marks('šarić'), 'ana:10 appteacher:10 exapp:11 exengineer:00 graduate:11 lapsed:11',
  'Ana Šarić five times: a student, a teacher, and three without a role; Marija Ana Šarić is another name');
SELECT is(pg_temp.marks('šarić', 'student'), 'ana:00', 'a person whom the filter leaves out does not count');
SELECT is(pg_temp.marks('šarić', NULL, 'left'), 'exengineer:00 graduate:11 lapsed:11', 'nor by state');

-- 8. Who may not search.
SELECT is(pg_temp.found('ana', NULL, NULL, false, c.actor), c.expected, format('%s: %s', c.why, c.expected))
FROM (VALUES
  ('vesna', 'ZD403: forbidden', 'a teacher'), ('ana', 'ZD403: forbidden', 'a student'),
  ('dora', 'ZD403: forbidden', 'a network engineer'), ('nina', 'ZD403: forbidden', 'a teacher waiting for confirmation'),
  ('boris', 'ZD403: forbidden', 'an account without a role'),
  ('closed', 'ZD401: not authenticated', 'a closed session'), ('expired', 'ZD401: not authenticated', 'an expired session'),
  ('unknown', 'ZD401: not authenticated', 'an unknown session'), ('anon', 'ZD401: not authenticated', 'no session')
) AS c (actor, expected, why);
INSERT INTO institution.institution_role (institution_id, user_id, role) VALUES (pg_temp.id('fak_a'), pg_temp.id('boris'), 'admin');
SELECT is(pg_temp.found('ana', NULL, NULL, false, 'boris'), 'ZD403: forbidden', 'an administrator who is not confirmed');
UPDATE institution.institution_role SET confirmed_by = pg_temp.id('iva'), confirmed_at = now() - interval '2 days'
 WHERE user_id = pg_temp.id('boris') AND role = 'admin';
SELECT is(pg_temp.found('marija', NULL, NULL, false, 'boris'), 'exengineer', 'control: once confirmed, the same account searches');
UPDATE institution.institution_role SET expires_at = now() - interval '1 day' WHERE user_id = pg_temp.id('boris') AND role = 'admin';
SELECT is(pg_temp.found('ana', NULL, NULL, false, 'boris'), 'ZD403: forbidden', 'an administrator past the end date');
UPDATE institution.institution_role SET expires_at = NULL, revoked_at = now() WHERE user_id = pg_temp.id('boris') AND role = 'admin';
SELECT is(pg_temp.found('ana', NULL, NULL, false, 'boris'), 'ZD403: forbidden', 'a revoked administrator');
SELECT is(pg_temp.found('', NULL, NULL, false, 'vesna'), 'ZD403: forbidden', 'the right is checked before the arguments');

-- 9. Arguments outside the contract.
SELECT is(pg_temp.found(c.name, c.role, c.state, c.appointable), 'ZD422: invalid input', 'refused: ' || c.why)
FROM (VALUES
  (NULL, NULL, NULL, false, 'no name'), ('', NULL, NULL, false, 'an empty name'), ('a', NULL, NULL, false, 'one letter'),
  (' a ', NULL, NULL, false, 'one letter and spaces'), (U&'a\0301\0302', NULL, NULL, false, 'one letter and marks'),
  (repeat('a', 101), NULL, NULL, false, '101 characters'), (E'ana\tb', NULL, NULL, false, 'a tab'),
  (E'an\u0085a', NULL, NULL, false, 'a control character'),
  ('ana', 'owner', NULL, false, 'an unknown role'), ('ana', '', NULL, false, 'an empty role'),
  ('ana', NULL, 'closed', false, 'an unknown state'), ('ana', NULL, NULL, NULL, 'no mark')
) AS c (name, role, state, appointable, why);
SELECT is(pg_temp.found(repeat('a', 100)), '', 'control: 100 characters are a search');
SELECT is(pg_temp.who('a a'), pg_temp.who('a  a'), 'two one-letter words are a search');

-- 10. More people than one answer: 101 rows, and the same name counts beyond them.
INSERT INTO identity.user_account (id, institution_id, oidc_issuer, oidc_subject, hr_edu_person_unique_id)
SELECT ('00000000-0000-4000-8000-00000001' || lpad(n::text, 4, '0'))::uuid, pg_temp.id('fak_a'),
       'https://idp.example.invalid', 'many-' || n, 'many-' || n || '@example.invalid'
FROM generate_series(1, 205) AS n;
INSERT INTO identity.person_name (user_id, institution_id, given_name, family_name)
SELECT ('00000000-0000-4000-8000-00000001' || lpad(n::text, 4, '0'))::uuid, pg_temp.id('fak_a'),
       'Mnogo', CASE WHEN n IN (1, 205) THEN CASE n WHEN 1 THEN 'Aaa' ELSE 'AAA' END ELSE 'Red' || lpad(n::text, 3, '0') END
FROM generate_series(1, 205) AS n;
UPDATE identity.person_name SET given_name = 'Zadnji', family_name = 'Zzz Mnogo' WHERE user_id = '00000000-0000-4000-8000-000000010150';
UPDATE identity.person_name SET given_name = 'Mnogo Zadnji', family_name = 'Zzz' WHERE user_id = '00000000-0000-4000-8000-000000010151';
UPDATE identity.person_name SET given_name = 'Mnogo', family_name = 'Zadnji Zzz' WHERE user_id = '00000000-0000-4000-8000-000000010002';
SELECT is(pg_temp.ask('iva', $$ SELECT count(*) || ' ' || count(DISTINCT user_id) FROM app.search_institution_users('mnogo', NULL, NULL, false) $$),
  '101 101', '205 people are found: 101 rows, so that the reader knows of more');
SELECT is(pg_temp.ask('iva', $$ SELECT string_agg(family_name, ',' ORDER BY ord) FROM (SELECT * FROM app.search_institution_users('mnogo', NULL, NULL, false)
    WITH ORDINALITY AS l (user_id, given_name, family_name, roles, state, same_name, same_name_and_roles, ord) WHERE same_name) s $$),
  'Aaa,AAA', 'one name in two spellings carries the mark');
UPDATE identity.person_name SET given_name = 'Mnogo Aab', family_name = 'Zzz' WHERE user_id = '00000000-0000-4000-8000-000000010003';
UPDATE identity.person_name SET given_name = 'Mnogo', family_name = 'Aab Zzz' WHERE user_id = '00000000-0000-4000-8000-000000010004';
SELECT is(pg_temp.ask('iva', $$ SELECT string_agg(family_name || ':' || same_name, ',') FROM app.search_institution_users('mnogo', NULL, NULL, false)
    WHERE family_name LIKE '%Zzz%' $$),
  'Aab Zzz:true', 'the other person of that name is beyond the 100, and the mark is still there');

-- 11. A fixed number of scans, as for the list (test 433, section 9).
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
  PERFORM pg_temp.ask('iva', format('SELECT count(user_id)::text FROM app.search_institution_users(%s)', p_args));
  RETURN pg_temp.scans() - v_before;
END $$;
SELECT cmp_ok(pg_temp.scans_of(c.args), '<', 40::bigint, format('a fixed number of scans for more than 200 people: %s', c.args))
FROM (VALUES ($$'mnogo', NULL, NULL, false$$), ($$'mnogo', 'student', 'active', true$$), ($$'mnogo', NULL, NULL, true$$)) AS c (args);

SELECT * FROM finish();
ROLLBACK;
