-- SRV-OP-SESIJE-UZIVO (owner 3. 12. 2026., Ductus#2063): the live sessions
-- (20261221390000_operator_sessions_live.sql). The administrator reads the
-- own institution's, the operator RPCs every institution's, only for an
-- account in identity.platform_operator (Petra below); a row is the
-- session's id, issue time, last activity, the account's internal id, the
-- institution and one role, never a token, a hash, a name or an e-mail.
-- All people are invented (fixtures/institution.inc).
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/institution.inc
SELECT no_plan();

-- 1. Catalogue: what a row carries.
SELECT is(pg_get_function_result(f::regprocedure),
  'TABLE(session_id uuid, issued_at timestamp with time zone, last_seen_at timestamp with time zone,'
  ' user_id uuid, institution_id uuid, role text)',
  f || ': a row has the session id, two times, the account id, the institution and a role, no token or hash')
FROM unnest(ARRAY['app.institution_live_sessions(timestamptz,uuid)', 'app.operator_live_sessions(timestamptz,uuid)']) f;
SELECT is(pg_get_function_result(f::regprocedure), 'TABLE(institution_id uuid, role text, sessions integer)',
  f || ': a count per institution and role')
FROM unnest(ARRAY['app.institution_live_session_counts()', 'app.operator_live_session_counts()']) f;
SELECT ok(NOT has_schema_privilege('ductus_identity', 'app', 'CREATE')
          AND NOT has_schema_privilege('ductus_identity', 'identity', 'CREATE'),
  'after the migration the owner keeps no CREATE on app or identity');

-- 1b. identity.platform_operator: forced RLS, only its owner reads it, and no
-- application role writes it, its owner included; only a superuser (the owner
-- of the platform, outside the application) does.
SELECT ok(c.relrowsecurity AND c.relforcerowsecurity AND c.relowner = 'ductus_identity'::regrole,
  'platform_operator has forced RLS and the identity owner')
  FROM pg_class c WHERE c.oid = 'identity.platform_operator'::regclass;
SELECT is((SELECT string_agg(policyname || ' ' || cmd || ' ' || array_to_string(roles, ','), ' | ')
             FROM pg_policies WHERE schemaname = 'identity' AND tablename = 'platform_operator'),
  'platform_operator_owner_read SELECT ductus_identity', 'the only policy lets the owner read');
SELECT is_empty($$ SELECT r.rolname || ' ' || p.priv
                     FROM (SELECT rolname::text FROM pg_roles WHERE rolname LIKE 'ductus\_%' UNION ALL SELECT 'public') r
                    CROSS JOIN unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE']) p (priv)
                    WHERE has_table_privilege(r.rolname, 'identity.platform_operator', p.priv)
                      AND NOT (r.rolname = 'ductus_identity' AND p.priv = 'SELECT') $$,
  'no role but the owner holds a right on platform_operator, and the owner only reads');
SELECT is(pg_temp.ask('iva', $$ INSERT INTO identity.platform_operator (user_id, institution_id) VALUES ({iva}, {fak_a}) RETURNING 'x' $$),
  '42501: permission denied for table platform_operator', 'the web role cannot make itself an operator');
SELECT throws_ok($$ SET LOCAL ROLE ductus_identity;
                    INSERT INTO identity.platform_operator (user_id, institution_id) VALUES (pg_temp.id('iva'), pg_temp.id('fak_a')) $$,
  '42501', NULL, 'the owner cannot write it either');
RESET ROLE;
SELECT throws_ok($$ SET LOCAL ROLE ductus_identity;
                    TRUNCATE identity.platform_operator $$,
  '42501', NULL, 'nor empty it');
RESET ROLE;
SELECT throws_ok($$ INSERT INTO identity.platform_operator (user_id, institution_id)
                    VALUES (pg_temp.id('petra'), pg_temp.id('fak_a')) $$,
  '23503', 'no such account', 'even the superuser names only an existing account of its institution');
-- The superuser of this test, as the owner of the platform would, makes Petra
-- (a teacher of fak-b) an operator.
INSERT INTO identity.platform_operator (user_id, institution_id) VALUES (pg_temp.id('petra'), pg_temp.id('fak_b'));

-- 2. Roles. Boris becomes a network engineer, Vesna a mentor, and Dora's last
-- login released no student affiliation: one of each role in fak-a.
SELECT is(pg_temp.ask('iva', 'SELECT identity.appoint_network_engineer({boris})::text'), 'true',
  'Iva appoints Boris network engineer');
INSERT INTO institution.mentorship (institution_id, mentor_id, student_id, work_type, confirmed_by)
VALUES (pg_temp.id('fak_a'), pg_temp.id('vesna'), pg_temp.id('ana'), 'master_thesis', pg_temp.id('iva'));
DELETE FROM identity.student_affiliation WHERE user_id = pg_temp.id('dora');

CREATE FUNCTION pg_temp.counts(p_actor text, p_fn text) RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format($q$ SELECT string_agg(i.slug || ' ' || c.role || ' ' || c.sessions, ' | '
                                                           ORDER BY i.slug, c.role)
                                          FROM %s c JOIN (VALUES ({fak_a}::uuid, 'fak-a'), ({fak_b}::uuid, 'fak-b')) AS i (id, slug)
                                            ON i.id = c.institution_id $q$, p_fn))
$$;
SELECT is(pg_temp.counts('iva', 'app.institution_live_session_counts()'),
  'fak-a institution_admin 1 | fak-a mentor 1 | fak-a network_engineer 1 | fak-a none 1 | fak-a student 2 | fak-a teacher 1',
  'Iva counts her institution''s live sessions by role; Nina''s unconfirmed teacher role counts as student');
SELECT is(pg_temp.counts('lea', 'app.institution_live_session_counts()'),
  'fak-b institution_admin 1 | fak-b student 1 | fak-b teacher 1',
  'Lea counts only fak-b');
SELECT is(pg_temp.counts('petra', 'app.operator_live_session_counts()'),
  'fak-a institution_admin 1 | fak-a mentor 1 | fak-a network_engineer 1 | fak-a none 1 | fak-a student 2 | fak-a teacher 1'
  ' | fak-b institution_admin 1 | fak-b student 1 | fak-b teacher 1',
  'the operator RPC counts every institution');
SELECT is(pg_temp.ask('iva', $$ SELECT string_agg(p.name || ' ' || s.role, ',' ORDER BY p.name)
                                 FROM app.institution_live_sessions(NULL, NULL) s JOIN person p ON p.id = s.user_id $$),
  'ana student,boris network_engineer,dora none,iva institution_admin,marko teacher,nina student,vesna mentor',
  'each live session of fak-a with its account''s role');

-- 3. Who reads.
SELECT is(pg_temp.ask(a.name, 'SELECT count(*)::text FROM app.institution_live_sessions(NULL, NULL)'), 'ZD403: forbidden',
  a.name || ' does not read the institution''s live sessions')
FROM (VALUES ('vesna'), ('marko'), ('ana'), ('dora'), ('boris'), ('nina'), ('petra'), ('tomo')) AS a (name);
SELECT is(pg_temp.ask(t.name, 'SELECT count(*)::text FROM app.institution_live_session_counts()'), 'ZD401: not authenticated',
  t.name || ' is not signed in')
FROM (VALUES ('anon'), ('expired'), ('closed'), ('unknown')) AS t (name);
SELECT is(pg_temp.ask(t.name, 'SELECT count(*)::text FROM app.operator_live_sessions(NULL, NULL)'), 'ZD401: not authenticated',
  t.name || ' is not signed in for the operator RPC')
FROM (VALUES ('anon'), ('expired'), ('closed'), ('unknown')) AS t (name);
-- Only an operator reads every institution: a student, a mentor, a teacher,
-- a network engineer and both administrators are refused by the database
-- itself, whatever path calls the RPC.
SELECT is(pg_temp.ask(a.name, 'SELECT count(*)::text FROM app.operator_live_sessions(NULL, NULL)'), 'ZD403: forbidden',
  a.name || ' is no operator and does not read every live session')
FROM (VALUES ('iva'), ('lea'), ('vesna'), ('marko'), ('ana'), ('dora'), ('boris'), ('nina'), ('tomo')) AS a (name);
SELECT is(pg_temp.ask(a.name, 'SELECT count(*)::text FROM app.operator_live_session_counts()'), 'ZD403: forbidden',
  a.name || ' is no operator and does not count every live session')
FROM (VALUES ('iva'), ('lea'), ('vesna'), ('ana'), ('tomo')) AS a (name);
SELECT is(pg_temp.ask('petra', 'SELECT count(*)::text FROM app.operator_live_sessions(NULL, NULL)'), '10',
  'the operator reads the live sessions of every institution');
SELECT is(pg_temp.ask('petra', 'SELECT count(*)::text FROM app.operator_live_sessions(NULL, NULL) WHERE institution_id = {fak_a}'), '7',
  'the operator of fak-b reads fak-a as well');
SELECT is(pg_temp.ask('lea', 'SELECT count(*)::text FROM app.institution_live_sessions(NULL, NULL) WHERE institution_id <> {fak_b}'),
  '0', 'nothing of fak-a reaches the administrator of fak-b');

-- 4. Only live sessions: Ana's expired and closed sessions and one idle for
-- three hours are left out; the institution's sessions as a whole are not.
INSERT INTO identity.session (token_hash, user_id, institution_id, created_at, last_seen_at, expires_at)
VALUES (sha256(convert_to(repeat('W', 43), 'UTF8')), pg_temp.id('ana'), pg_temp.id('fak_a'),
        now() - interval '4 hours', now() - interval '3 hours', now() + interval '4 hours');
SELECT is(pg_temp.ask('iva', $$ SELECT count(*)::text FROM app.institution_live_sessions(NULL, NULL) WHERE user_id = {ana} $$),
  '1', 'only Ana''s live session is listed, not the expired, closed or idle one');
SELECT is(pg_temp.ask('iva', 'SELECT count(*)::text FROM identity.session'),
  '42501: permission denied for table session', 'the web role still cannot read the session table itself');
SELECT is((SELECT count(*)::integer FROM identity.session WHERE user_id = pg_temp.id('ana')), 4,
  'Ana has four sessions in the table');

-- 5. Pages: 100 in the order of (issue time, id), then after the pair.
-- 150 more invented accounts of fak-a without any role (sim-0 to sim-149),
-- one live session each (the session limit allows few per account), ten at
-- each of fifteen instants.
INSERT INTO identity.user_account (id, institution_id, oidc_issuer, oidc_subject, hr_edu_person_unique_id)
SELECT ('00000000-0000-4000-8000-0000000a' || lpad(g::text, 4, '0'))::uuid, pg_temp.id('fak_a'),
       'https://issuer.test', 'sub-sim-' || g, 'sim-' || g || '@fak-a.example'
FROM generate_series(0, 149) g;
INSERT INTO identity.session (token_hash, user_id, institution_id, created_at, expires_at)
SELECT sha256(convert_to('sim-' || g, 'UTF8')), ('00000000-0000-4000-8000-0000000a' || lpad(g::text, 4, '0'))::uuid,
       pg_temp.id('fak_a'), now() - interval '1 minute' * (g / 10), now() + interval '1 hour'
FROM generate_series(0, 149) g;
CREATE TEMP TABLE page1 (session_id uuid, issued_at timestamptz, last_seen_at timestamptz,
                          user_id uuid, institution_id uuid, role text);
GRANT SELECT, INSERT ON page1 TO ductus_app;
SELECT is(pg_temp.ask('iva', 'WITH i AS (INSERT INTO page1 SELECT * FROM app.institution_live_sessions(NULL, NULL) RETURNING 1) SELECT count(*)::text FROM i'),
  '100', 'the first page holds 100 sessions');
SELECT ok(NOT EXISTS (
  SELECT 1 FROM (SELECT issued_at, session_id, lag(issued_at) OVER w AS pi, lag(session_id) OVER w AS ps
                   FROM page1 WINDOW w AS (ORDER BY issued_at, session_id)) x
   WHERE (x.pi, x.ps) >= (x.issued_at, x.session_id)), 'the page is ordered by issue time, then id, with no repeat');
SELECT is((SELECT count(*)::integer FROM page1 WHERE issued_at <> date_trunc('milliseconds', issued_at)
                                                 OR last_seen_at <> date_trunc('milliseconds', last_seen_at)), 0,
  'the times are cut to milliseconds, as the cursor is');
INSERT INTO ref SELECT 'after_at', issued_at::text FROM page1 ORDER BY issued_at DESC, session_id DESC LIMIT 1;
INSERT INTO ref SELECT 'after_id', session_id::text FROM page1 ORDER BY issued_at DESC, session_id DESC LIMIT 1;
SELECT is(pg_temp.ask('iva', 'SELECT count(*)::text FROM app.institution_live_sessions({after_at}, {after_id})'),
  '57', 'the second page holds the remaining 57 (157 live sessions in fak-a)');
SELECT is(pg_temp.ask('iva', $$ SELECT count(*)::text FROM app.institution_live_sessions({after_at}, {after_id}) s
                                 JOIN page1 p USING (session_id) $$), '0', 'no session is on both pages');
SELECT is(pg_temp.ask('iva', $$ SELECT count(*)::text FROM app.institution_live_sessions({after_at}, {after_id})
                                 WHERE (issued_at, session_id) <= ({after_at}::timestamptz, {after_id}::uuid) $$), '0',
  'the second page starts after the pair');
SELECT is(pg_temp.ask('iva', 'SELECT count(*)::text FROM app.institution_live_sessions({after_at}, NULL)'),
  'ZD422: invalid input', 'a time without an id is refused');
SELECT is(pg_temp.ask('petra', 'SELECT count(*)::text FROM app.operator_live_sessions(NULL, {after_id})'),
  'ZD422: invalid input', 'an id without a time is refused');
SELECT is(pg_temp.ask('petra', 'SELECT count(*)::text FROM app.operator_live_sessions({after_at}, {after_id})'),
  '60', 'the operator''s second page holds the rest of every institution (160 live sessions)');

-- 6. A demoted administrator no longer reads; a closed session leaves at once.
SELECT ok(institution.revoke_institution_admin(pg_temp.id('lea'), 'Izmišljeni zahtjev 7/2026') IS NOT NULL,
  'the operator revokes Lea''s administrator role');
SELECT is(pg_temp.ask('lea', 'SELECT count(*)::text FROM app.institution_live_sessions(NULL, NULL)'), 'ZD403: forbidden',
  'Lea no longer reads the live sessions');
UPDATE identity.session SET closed_at = now(), close_reason = 'logout' WHERE user_id = pg_temp.id('tomo');
SELECT is(pg_temp.counts('petra', 'app.operator_live_session_counts()'),
  'fak-a institution_admin 1 | fak-a mentor 1 | fak-a network_engineer 1 | fak-a none 151 | fak-a student 2 | fak-a teacher 1'
  ' | fak-b student 1 | fak-b teacher 1',
  'Tomo''s logout leaves the count; Lea is counted as a student now');


-- 7. The live condition is the state active of identity.session_state: over
-- every session of fak-a (live, expired, closed, idle, logged out, the 150
-- more), the administrator's session_state says active for exactly the
-- sessions the live rows list.
CREATE TEMP TABLE fak_a_session AS
  SELECT id FROM identity.session WHERE institution_id = pg_temp.id('fak_a');
GRANT SELECT ON fak_a_session TO ductus_app;
INSERT INTO ref SELECT 'live_fak_a', coalesce(md5(string_agg(r.session_id::text, ',' ORDER BY r.session_id)), '')
  FROM identity.live_session_rows(true) r WHERE r.institution_id = pg_temp.id('fak_a');
SELECT ok((SELECT count(*) FROM fak_a_session)
          > (SELECT count(*) FROM identity.live_session_rows(true) r WHERE r.institution_id = pg_temp.id('fak_a')),
  'fak-a holds sessions that are not live, so the comparison below can fail');
SELECT is(pg_temp.ask('iva', $$ SELECT md5(string_agg(f.id::text, ',' ORDER BY f.id)) FROM fak_a_session f
                                 WHERE (SELECT st.state FROM identity.session_state(f.id) st) = 'active' $$),
  (SELECT val FROM ref WHERE name = 'live_fak_a'),
  'session_state is active for exactly the live sessions');
SELECT is(pg_temp.ask('iva', $$ SELECT count(*)::text FROM fak_a_session f
                                 WHERE (SELECT st.state FROM identity.session_state(f.id) st) = 'active' $$),
  (SELECT count(*)::text FROM identity.live_session_rows(true) r WHERE r.institution_id = pg_temp.id('fak_a')),
  'and as many');

-- 8. A revoked operator reads nothing more. (That the table holds no account
-- back from deletion, 024-teacher-eligibility.sql and 084-person-name.sql
-- show, which delete accounts.)
UPDATE identity.platform_operator SET revoked_at = now() WHERE user_id = pg_temp.id('petra');
SELECT is(pg_temp.ask('petra', 'SELECT count(*)::text FROM app.operator_live_session_counts()'), 'ZD403: forbidden',
  'Petra, no longer an operator, is refused');

SELECT * FROM finish();
ROLLBACK;
