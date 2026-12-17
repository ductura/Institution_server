-- identity.student_study_status, identity.record_login_study_status and
-- app.actor_mentorship_eligible (SRV-MENTOR-PRAVO, owner decision of 12 Dec
-- 2026): the request for a mentor is open only to a student in the last year
-- of an undergraduate or integrated programme, or in a graduate programme.
-- The level and year come from the AAI attribute at login (source aai) or
-- from ISVU (source isvu); only the boolean leaves the database.
-- Synthetic fixtures only: every person, name and organisation is invented.
BEGIN;
\ir fixtures/institution.inc
SET LOCAL lc_messages TO 'C';

SELECT no_plan();

-- The login callback (ductus_auth) records what the attribute gave for the
-- session of p_token; 'true', 'false' or the SQLSTATE of the refusal.
CREATE FUNCTION pg_temp.record(p_token text, p_level text, p_year integer, p_years integer)
RETURNS text LANGUAGE plpgsql AS $$
DECLARE
  v_hash bytea := sha256(convert_to((SELECT token FROM tok WHERE name = p_token), 'UTF8'));
  v_result text;
BEGIN
  SET LOCAL ROLE ductus_auth;
  BEGIN
    v_result := identity.record_login_study_status(v_hash, p_level, p_year, p_years)::text;
  EXCEPTION WHEN OTHERS THEN
    v_result := SQLSTATE;
  END;
  RESET ROLE;
  RETURN v_result;
END
$$;
CREATE FUNCTION pg_temp.status(p_name text) RETURNS text
LANGUAGE sql AS $$
  SELECT coalesce((SELECT source || ' ' || study_level || ' ' || year_of_study || '/' || program_years
                     FROM identity.student_study_status WHERE user_id = pg_temp.id(p_name)), 'none')
$$;
CREATE FUNCTION pg_temp.eligible(p_actor text) RETURNS text
LANGUAGE sql AS $$ SELECT pg_temp.ask(p_actor, 'SELECT app.actor_mentorship_eligible()::text') $$;

-- 1. The catalogue: a forced-RLS table of ductus_identity with the owner
-- policy alone; nobody else holds a privilege on it.
SELECT ok(
  (SELECT relrowsecurity AND relforcerowsecurity AND pg_get_userbyid(relowner) = 'ductus_identity'
   FROM pg_class c WHERE c.oid = 'identity.student_study_status'::regclass),
  'student_study_status has ENABLE and FORCE ROW LEVEL SECURITY and belongs to ductus_identity'
);
SELECT bag_eq(
  $$ SELECT policyname || ' ' || cmd || ' to ' || array_to_string(roles, ',') FROM pg_policies
     WHERE schemaname = 'identity' AND tablename = 'student_study_status' $$,
  ARRAY['student_study_status_owner ALL to ductus_identity'],
  'the only policy on student_study_status is the owner policy'
);
SELECT columns_are('identity', 'student_study_status',
  ARRAY['user_id', 'institution_id', 'source', 'study_level', 'year_of_study', 'program_years', 'recorded_at'],
  'student_study_status keeps the level, the year, the length of the programme and the source, nothing else');
SELECT col_is_pk('identity', 'student_study_status', 'user_id', 'one row per account');
SELECT is(
  (SELECT pg_get_constraintdef(c.oid) FROM pg_constraint c
   WHERE c.conrelid = 'identity.student_study_status'::regclass AND c.contype = 'f'),
  'FOREIGN KEY (user_id, institution_id) REFERENCES identity.user_account(id, institution_id)',
  'the row belongs to an account of its institution and does not cascade'
);
SELECT is_empty(
  $$ SELECT r.rolname || ' ' || c FROM (SELECT rolname::text FROM pg_roles
                                        WHERE rolname LIKE 'ductus\_%' AND rolname <> 'ductus_identity'
                                        UNION ALL SELECT 'public') AS r (rolname)
     CROSS JOIN unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER']) AS c
     WHERE has_table_privilege(r.rolname, 'identity.student_study_status', c) $$,
  'no role but the owner, nor PUBLIC, holds any privilege on student_study_status'
);
SELECT is(pg_temp.ask('ana', 'SELECT count(*)::text FROM identity.student_study_status'),
  '42501: permission denied for table student_study_status', 'the web process cannot read it');
SELECT t FROM (VALUES
  ('identity.record_login_study_status(bytea, text, integer, integer)', 'ductus_auth'),
  ('app.actor_mentorship_eligible()', 'ductus_app')
) AS x (f, runner)
JOIN pg_proc p ON p.oid = x.f::regprocedure
CROSS JOIN LATERAL (VALUES
  (ok(p.prosecdef, x.f || ' is SECURITY DEFINER')),
  (is(pg_get_userbyid(p.proowner)::text, 'ductus_identity', x.f || ' belongs to ductus_identity')),
  (is(p.proconfig, ARRAY['search_path=""'], x.f || ' runs with an empty search_path')),
  (is_empty(format($q$ SELECT r.rolname FROM (SELECT rolname::text FROM pg_roles
                         WHERE rolname LIKE 'ductus\_%%' AND NOT rolcanlogin AND rolname <> 'ductus_identity'
                         UNION ALL SELECT 'public') AS r (rolname)
                       WHERE has_function_privilege(r.rolname, %L, 'EXECUTE') <> (r.rolname = %L) $q$,
                    x.f, x.runner),
            x.f || ' runs only for ' || x.runner || ', PUBLIC never'))
) AS v (t);

-- 2. Without a row nobody is eligible; without a session the answer is ZD401.
SELECT is(pg_temp.eligible('ana'), 'false', 'a student without study data may not ask for a mentor');
SELECT is(pg_temp.eligible('anon'), 'ZD401: unauthenticated', 'no session: ZD401');
SELECT is(pg_temp.eligible('expired'), 'ZD401: unauthenticated', 'an expired session: ZD401');

-- 3. The login records the attribute for the session it has just opened.
SELECT is(pg_temp.record('ana', 'undergraduate', 3, 3), 'true', 'Ana''s login gives the last undergraduate year');
SELECT is(pg_temp.status('ana'), 'aai undergraduate 3/3', 'and the row is written with source aai');
SELECT is(pg_temp.eligible('ana'), 'true', 'Ana may ask for a mentor');
SELECT is(pg_temp.eligible('dora'), 'false', 'Dora, of the same course, still may not');

SELECT is(pg_temp.record('ana', 'undergraduate', 2, 3), 'true', 'a later login gives the second year');
SELECT is(pg_temp.eligible('ana'), 'false', 'which is not the last: Ana may no longer ask');
SELECT is(pg_temp.record('ana', 'undergraduate', 4, 4), 'true', 'a four-year programme');
SELECT is(pg_temp.eligible('ana'), 'true', 'its fourth year is the last');
SELECT is(pg_temp.record('ana', 'graduate', 1, 2), 'true', 'the first year of a graduate programme');
SELECT is(pg_temp.eligible('ana'), 'true', 'every graduate year is eligible');
SELECT is(pg_temp.record('ana', 'integrated', 4, 5), 'true', 'the fourth year of a five-year integrated programme');
SELECT is(pg_temp.eligible('ana'), 'false', 'is not its last');
SELECT is(pg_temp.record('ana', 'integrated', 5, 5), 'true', 'its fifth year');
SELECT is(pg_temp.eligible('ana'), 'true', 'is');

-- 4. Invalid values are refused and change nothing.
SELECT is(pg_temp.record('ana', 'doctoral', 1, 3), 'ZD422', 'an unknown level: ZD422');
SELECT is(pg_temp.record('ana', 'undergraduate', 4, 3), 'ZD422', 'a year past the programme: ZD422');
SELECT is(pg_temp.record('ana', 'undergraduate', 0, 3), 'ZD422', 'year zero: ZD422');
SELECT is(pg_temp.record('ana', 'undergraduate', 1, 9), 'ZD422', 'a programme of nine years: ZD422');
SELECT is(pg_temp.record('ana', 'undergraduate', -1, 3), 'ZD422', 'a negative year: ZD422');
SELECT is(pg_temp.status('ana'), 'aai integrated 5/5', 'the row is as before');

-- 5. A session that is not live, or no session, records nothing.
SELECT is(pg_temp.record('closed', 'graduate', 1, 2), 'ZD403', 'a closed session: ZD403');
SELECT is(pg_temp.record('expired', 'graduate', 1, 2), 'ZD403', 'an expired session: ZD403');
SELECT is(pg_temp.record('unknown', 'graduate', 1, 2), 'ZD403', 'a hash of no session: ZD403');
SELECT is(pg_temp.status('ana'), 'aai integrated 5/5', 'Ana''s row is untouched');

-- 6. A login without the attribute removes the aai row, never an isvu row.
SELECT is(pg_temp.record('ana', NULL, NULL, NULL), 'false', 'a login without the attribute');
SELECT is(pg_temp.status('ana'), 'none', 'removes the aai row');
SELECT is(pg_temp.record('ana', 'graduate', NULL, 2), 'false', 'one value missing counts as none');
SELECT is(pg_temp.status('ana'), 'none', 'and writes nothing');
INSERT INTO identity.student_study_status (user_id, institution_id, source, study_level, year_of_study, program_years)
VALUES (pg_temp.id('dora'), pg_temp.id('fak_a'), 'isvu', 'undergraduate', 3, 3);
SELECT is(pg_temp.eligible('dora'), 'true', 'Dora''s row from ISVU makes her eligible');
SELECT is(pg_temp.record('dora', NULL, NULL, NULL), 'false', 'a login of Dora without the attribute');
SELECT is(pg_temp.status('dora'), 'isvu undergraduate 3/3', 'keeps the isvu row');
SELECT is(pg_temp.record('dora', 'undergraduate', 2, 3), 'true', 'a login that gives the attribute');
SELECT is(pg_temp.status('dora'), 'aai undergraduate 2/3', 'replaces it: the attribute is the newer word');

-- 7. Only a student: without the student affiliation the login removes the
-- row, and a row alone does not make anyone eligible.
SELECT is(pg_temp.record('tomo', 'graduate', 1, 2), 'true', 'Tomo of fak-b is a graduate student');
SELECT is(pg_temp.eligible('tomo'), 'true', 'and eligible in his own institution');
DELETE FROM identity.student_affiliation WHERE user_id = pg_temp.id('tomo');
SELECT is(pg_temp.eligible('tomo'), 'false', 'without the student affiliation the row gives nothing');
SELECT is(pg_temp.record('tomo', 'graduate', 1, 2), 'false', 'a login without it');
SELECT is(pg_temp.status('tomo'), 'none', 'removes the row');
DELETE FROM identity.student_affiliation WHERE user_id = pg_temp.id('vesna');
SELECT is(pg_temp.record('vesna', 'graduate', 1, 2) || ' ' || pg_temp.status('vesna'), 'false none',
  'a teacher''s login writes no study row');

-- 8. The row of one institution never counts in another: Petra's account is
-- of fak-b; a row that names fak-a cannot exist (the foreign key) ...
SELECT throws_ok(
  $$ INSERT INTO identity.student_study_status (user_id, institution_id, source, study_level, year_of_study, program_years)
     VALUES ('00000000-0000-4000-8000-000000000109', '00000000-0000-4000-8000-00000000000a', 'isvu', 'graduate', 1, 2) $$,
  '23503', NULL, 'a row of an account in another institution is refused'
);
-- ... and the web process cannot write one either.
SELECT is(pg_temp.ask('ana', $$ SELECT identity.record_login_study_status(sha256('x'), 'graduate', 1, 2)::text $$),
  '42501: permission denied for function record_login_study_status', 'the web process cannot record a study status');

SELECT * FROM finish();
ROLLBACK;
