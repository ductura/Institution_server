-- STU-KALENDAR-VEZA (migration 20261223000000_student_calendar_feed.sql): the
-- permanent ICS subscription of a student. The table holds only the SHA-256 of
-- the token and is reached only through four functions: state, rotate and
-- revoke act for the caller of the session; calendar_feed_events is public (no
-- session, the token is in the URL of the route) and answers the deadlines of
-- the student's own assignments with nothing else in them. Personas of
-- institution.inc: Ana and Dora study in K1 (Z1), Tomo in K3 at fak-b (Z3),
-- Boris in no course; Marko mentors Ana's ZM1 (fixtures/mentorship.inc), Nina,
-- whom nobody confirmed, mentors Boris. Every name and value is invented.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
SET CONSTRAINTS institution.assignment_current_version_institution_fkey DEFERRED;
\ir fixtures/mentorship.inc
SET CONSTRAINTS institution.assignment_current_version_institution_fkey IMMEDIATE;
SELECT plan(63);

-- The hash the server would pass: the SHA-256 of a made-up token.
CREATE FUNCTION pg_temp.hx(p_token text) RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT format('sha256(convert_to(%L, ''UTF8''))', p_token)
$$;
CREATE FUNCTION pg_temp.rotate(p_actor text, p_token text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format('SELECT institution.calendar_feed_rotate(%s)::text', pg_temp.hx(p_token)))
$$;
-- The public read, as the application without any session (withActor(null, ...)).
CREATE FUNCTION pg_temp.feed(p_token text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask('anon', format('SELECT institution.calendar_feed_events(%s)::text', pg_temp.hx(p_token)))
$$;
-- "title:course" of each event in the order of the answer, "-" for no course.
CREATE FUNCTION pg_temp.titles(p_token text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask('anon', format($q$
    SELECT coalesce(string_agg(e.value->>'title' || ':' || coalesce(e.value->>'courseName', '-'), ' ' ORDER BY e.n), '')
      FROM jsonb_array_elements(institution.calendar_feed_events(%s)->'events') WITH ORDINALITY AS e (value, n) $q$,
    pg_temp.hx(p_token)))
$$;

-- 1. The table and the functions.
SELECT ok(c.relrowsecurity AND c.relforcerowsecurity AND c.relowner = 'ductus_identity'::regrole,
  'student_calendar_feed has forced RLS and the identity owner')
  FROM pg_class c WHERE c.oid = 'institution.student_calendar_feed'::regclass;
SELECT is((SELECT string_agg(p.policyname || ' ' || p.cmd || ' ' || p.roles::text, ';')
             FROM pg_policies p WHERE p.schemaname = 'institution' AND p.tablename = 'student_calendar_feed'),
  'student_calendar_feed_owner ALL {ductus_identity}', 'one policy, for the owner role only');
SELECT ok(NOT has_any_column_privilege('ductus_app', 'institution.student_calendar_feed', 'SELECT,INSERT,UPDATE,REFERENCES')
    AND NOT has_table_privilege('ductus_app', 'institution.student_calendar_feed', 'DELETE,TRUNCATE')
    AND NOT has_any_column_privilege('public', 'institution.student_calendar_feed', 'SELECT,INSERT,UPDATE,REFERENCES'),
  'ductus_app and PUBLIC hold no privilege on the table');
SELECT is(pg_temp.ask('ana', 'SELECT count(*) FROM institution.student_calendar_feed'),
  '42501: permission denied for table student_calendar_feed', 'the application cannot read the table');
SELECT is((SELECT count(*)::integer FROM pg_proc p
            WHERE p.oid = ANY (ARRAY['institution.calendar_feed_state()', 'institution.calendar_feed_rotate(bytea)',
                                     'institution.calendar_feed_revoke()', 'institution.calendar_feed_events(bytea)']::regprocedure[])
              AND p.prosecdef AND p.proowner = 'ductus_identity'::regrole
              AND p.proconfig = ARRAY['search_path=""']
              AND has_function_privilege('ductus_app', p.oid, 'EXECUTE')
              AND NOT has_function_privilege('public', p.oid, 'EXECUTE')),
  4, 'the four functions are SECURITY DEFINER with an empty search_path, owned by ductus_identity, executable by ductus_app only');
SELECT is((SELECT count(*)::integer FROM pg_proc p, aclexplode(p.proacl) a
            WHERE p.oid = ANY (ARRAY['institution.calendar_feed_state()', 'institution.calendar_feed_rotate(bytea)',
                                     'institution.calendar_feed_revoke()', 'institution.calendar_feed_events(bytea)']::regprocedure[])
              AND a.privilege_type = 'EXECUTE' AND a.grantee <> p.proowner
              AND a.grantee <> (SELECT oid FROM pg_roles WHERE rolname = 'ductus_app')),
  0, 'no other role may execute them');
SELECT is((SELECT string_agg(p.proname || '=' || p.provolatile::text, ' ' ORDER BY p.proname) FROM pg_proc p
            WHERE p.oid = ANY (ARRAY['institution.calendar_feed_state()', 'institution.calendar_feed_rotate(bytea)',
                                     'institution.calendar_feed_revoke()', 'institution.calendar_feed_events(bytea)']::regprocedure[])),
  'calendar_feed_events=s calendar_feed_revoke=v calendar_feed_rotate=v calendar_feed_state=s',
  'state and events are STABLE, rotate and revoke VOLATILE');
SELECT ok((SELECT p.prosrc NOT LIKE '%require_actor%' AND p.prosrc NOT LIKE '%current_actor%'
                  AND p.prosrc NOT LIKE '%session%'
             FROM pg_proc p WHERE p.oid = 'institution.calendar_feed_events(bytea)'::regprocedure),
  'the public read never asks for an actor and never reads the session');
SELECT is((SELECT format_type(a.atttypid, a.atttypmod) FROM pg_attribute a
            WHERE a.attrelid = 'institution.student_calendar_feed'::regclass AND a.attname = 'token_sha256'),
  'bytea', 'only the hash is stored');

-- 2. Without a session, the three functions of the caller are refused.
SELECT is(pg_temp.ask('anon', 'SELECT count(*) FROM institution.calendar_feed_state()'),
  'ZD401: not authenticated', 'state without a session');
SELECT is(pg_temp.rotate('anon', 'demo-anon'), 'ZD401: not authenticated', 'rotate without a session');
SELECT is(pg_temp.ask('anon', 'SELECT institution.calendar_feed_revoke()::text'),
  'ZD401: not authenticated', 'revoke without a session');
SELECT is(pg_temp.ask('unknown', 'SELECT count(*) FROM institution.calendar_feed_state()'),
  'ZD401: not authenticated', 'state with an unknown session');
SELECT is(pg_temp.ask('expired', 'SELECT institution.calendar_feed_revoke()::text'),
  'ZD401: not authenticated', 'revoke with an expired session');

-- 3. A hash that is not 32 bytes is refused.
SELECT is(pg_temp.ask('ana', $$ SELECT institution.calendar_feed_rotate(substring(sha256('x'::bytea) from 1 for 31))::text $$),
  'ZD422: invalid input', 'rotate with 31 bytes');
SELECT is(pg_temp.ask('ana', $$ SELECT institution.calendar_feed_rotate(sha256('x'::bytea) || '\x00'::bytea)::text $$),
  'ZD422: invalid input', 'rotate with 33 bytes');
SELECT is(pg_temp.ask('ana', $$ SELECT institution.calendar_feed_rotate('\x'::bytea)::text $$),
  'ZD422: invalid input', 'rotate with an empty hash');
SELECT is(pg_temp.ask('ana', 'SELECT institution.calendar_feed_rotate(NULL)::text'),
  'ZD422: invalid input', 'rotate with NULL');
SELECT is((SELECT count(*)::integer FROM institution.student_calendar_feed), 0, 'a refused rotation stores nothing');

-- 4. Rotation and state.
SELECT is(pg_temp.ask('ana', 'SELECT count(*) FROM institution.calendar_feed_state()'), '0', 'Ana has no feed yet');
SELECT is(pg_temp.rotate('ana', 'demo-ana-1') IS NOT NULL, true, 'Ana rotates: the time of the new token is returned');
SELECT is(pg_temp.ask('ana', 'SELECT count(*) FROM institution.calendar_feed_state()'), '1', 'Ana has one feed');
SELECT is(pg_temp.ask('ana', 'SELECT (created_at = (SELECT created_at FROM institution.calendar_feed_state()))::text
                                FROM institution.calendar_feed_state()'), 'true', 'state tells the time of the token');
SELECT is((SELECT count(*)::integer FROM institution.student_calendar_feed f
            WHERE f.user_id = pg_temp.id('ana') AND f.institution_id = pg_temp.id('fak_a')
              AND f.token_sha256 = sha256(convert_to('demo-ana-1', 'UTF8')) AND octet_length(f.token_sha256) = 32), 1,
  'the row holds the caller from the session, the institution of the session and the hash');
SELECT is(pg_temp.ask('dora', 'SELECT count(*) FROM institution.calendar_feed_state()'), '0', 'Dora does not see Ana''s feed');
SELECT is(pg_temp.ask('boris', 'SELECT count(*) FROM institution.calendar_feed_state()'), '0', 'nor does Boris');

-- 5. The events of a feed.
SELECT is(pg_temp.feed('demo-ana-1')::jsonb ?& ARRAY['events'], true, 'a known hash answers an object with events');
SELECT is(pg_temp.ask('anon', format($q$ SELECT string_agg(k, ',' ORDER BY k)
    FROM jsonb_object_keys(institution.calendar_feed_events(%s)) k $q$, pg_temp.hx('demo-ana-1'))),
  'events', 'the answer has the one key events');
SELECT is(pg_temp.ask('anon', format($q$ SELECT string_agg(DISTINCT ks, '|') FROM (
      SELECT (SELECT string_agg(k, ',' ORDER BY k) FROM jsonb_object_keys(e) k) AS ks
        FROM jsonb_array_elements(institution.calendar_feed_events(%s)->'events') e) x $q$, pg_temp.hx('demo-ana-1'))),
  'assignmentId,courseName,dueAt,title', 'each event has exactly four keys');
SELECT is(pg_temp.titles('demo-ana-1'), 'Z1:K1 ZM1:-',
  'Ana: Z1 of her course K1 and the mentored ZM1 without a course; not Z2 of K2 nor Z3 of fak-b');
SELECT is(pg_temp.ask('anon', format($q$ SELECT (e->>'assignmentId' = %L AND (e->>'dueAt')::timestamptz = %L::timestamptz)::text
      FROM jsonb_array_elements(institution.calendar_feed_events(%s)->'events') e WHERE e->>'title' = 'Z1' $q$,
    pg_temp.id('z1'), (SELECT due_at FROM institution.assignment_version WHERE assignment_id = pg_temp.id('z1') AND version_no = 2),
    pg_temp.hx('demo-ana-1'))),
  'true', 'with the assignment id and the published deadline (the current version''s)');
SELECT is(pg_temp.ask('anon', format($q$ SELECT (jsonb_typeof(e->'courseName') = 'null')::text
      FROM jsonb_array_elements(institution.calendar_feed_events(%s)->'events') e WHERE e->>'title' = 'ZM1' $q$,
    pg_temp.hx('demo-ana-1'))), 'true', 'a mentored work has a JSON null course name');
SELECT is(pg_temp.feed('demo-ana-1') !~* '(ana|vesna|marko|dora|boris|nina|tomo|iva|lea|petra|fak-|submitted|institution|student|user)',
  true, 'nothing of a person, an institution or a submission is in the text');

-- Another student's feeds read only their own works.
SELECT is(pg_temp.rotate('dora', 'demo-dora-1') IS NOT NULL, true, 'Dora rotates');
SELECT is(pg_temp.titles('demo-dora-1'), 'Z1:K1', 'Dora: Z1 only; her mentorship ended');
SELECT is(pg_temp.rotate('tomo', 'demo-tomo-1') IS NOT NULL, true, 'Tomo rotates');
SELECT is(pg_temp.titles('demo-tomo-1'), 'Z3:K3', 'Tomo of fak-b: Z3 of K3 and nothing of fak-a');
SELECT is(pg_temp.rotate('boris', 'demo-boris-1') IS NOT NULL, true, 'Boris rotates');
SELECT is(pg_temp.feed('demo-boris-1')::jsonb, '{"events": []}'::jsonb,
  'Boris, in no course and mentored by an unconfirmed teacher: an empty list');

-- 6. An extension moves only the deadline of the student it is for.
CREATE TEMP TABLE day AS
SELECT (SELECT due_at FROM institution.assignment_version WHERE assignment_id = pg_temp.id('z1') AND version_no = 2) AS z1_due;
GRANT SELECT ON day TO PUBLIC;
SELECT is(pg_temp.ask('vesna', format($$ SELECT count(*) FROM institution.extend_assignment_deadline(
    {z1}, {ana}, %L::timestamptz, 'justified') $$, (SELECT z1_due + interval '10 days' FROM day))), '1',
  'Vesna extends Z1 for Ana only');
SELECT is(pg_temp.ask('anon', format($q$ SELECT ((e->>'dueAt')::timestamptz = %L::timestamptz)::text
      FROM jsonb_array_elements(institution.calendar_feed_events(%s)->'events') e WHERE e->>'title' = 'Z1' $q$,
    (SELECT z1_due + interval '10 days' FROM day), pg_temp.hx('demo-ana-1'))),
  'true', 'Ana''s feed carries the extended deadline');
SELECT is(pg_temp.ask('anon', format($q$ SELECT ((e->>'dueAt')::timestamptz = %L::timestamptz)::text
      FROM jsonb_array_elements(institution.calendar_feed_events(%s)->'events') e WHERE e->>'title' = 'Z1' $q$,
    (SELECT z1_due FROM day), pg_temp.hx('demo-dora-1'))),
  'true', 'Dora''s feed keeps the published deadline');

-- 7. Only the deadlines of the last 90 days and the coming ones.
SET CONSTRAINTS ALL DEFERRED;
INSERT INTO ref VALUES ('zold', '00000000-0000-4000-8000-0000000009b1'), ('zedge', '00000000-0000-4000-8000-0000000009b2');
INSERT INTO institution.assignment (id, course_id, institution_id, current_version, created_by)
SELECT pg_temp.id(n), pg_temp.id('k1'), pg_temp.id('fak_a'), 1, pg_temp.id('vesna') FROM unnest(ARRAY['zold', 'zedge']) n;
INSERT INTO institution.assignment_version (
  assignment_id, version_no, title, instructions, work_type, opens_at, due_at, ai_policy, ai_purposes,
  evidence_profile, import_allowed, created_by
)
SELECT pg_temp.id(v.name), 1, upper(v.name), 'Upute za izmišljeni zadatak.', 'essay',
       now() - interval '200 days', v.due, 'prohibited', '{}', 'basic', false, pg_temp.id('vesna')
  FROM (VALUES ('zold', now() - interval '91 days'), ('zedge', now() - interval '89 days')) AS v (name, due);
SET CONSTRAINTS ALL IMMEDIATE;
SET CONSTRAINTS evidence.evidence_document_current_revision_fkey DEFERRED;
SELECT is(pg_temp.titles('demo-dora-1'), 'ZEDGE:K1 Z1:K1',
  'a deadline 89 days ago is listed first, one 91 days ago is left out');

-- 8. The mentor must be a confirmed, unrevoked teacher; the membership must be open.
UPDATE institution.institution_role SET revoked_at = now()
 WHERE user_id = pg_temp.id('marko') AND role = 'teacher';
SELECT is(pg_temp.titles('demo-ana-1'), 'ZEDGE:K1 Z1:K1', 'Marko''s teacher role is revoked: ZM1 leaves the feed');
UPDATE institution.course_member SET member_to = now()
 WHERE user_id = pg_temp.id('ana') AND course_id = pg_temp.id('k1');
SELECT is(pg_temp.feed('demo-ana-1')::jsonb, '{"events": []}'::jsonb, 'Ana left K1: a known feed with no assignments is an empty list');

-- 9. The limit: at most 500 events, the earliest ones.
SET CONSTRAINTS ALL DEFERRED;
INSERT INTO institution.assignment (id, course_id, institution_id, current_version, created_by)
SELECT ('00000000-0000-4000-8000-1000' || lpad(g::text, 8, '0'))::uuid, pg_temp.id('k3'), pg_temp.id('fak_b'), 1, pg_temp.id('petra')
  FROM generate_series(1, 501) g;
INSERT INTO institution.assignment_version (
  assignment_id, version_no, title, instructions, work_type, opens_at, due_at, ai_policy, ai_purposes,
  evidence_profile, import_allowed, created_by
)
SELECT ('00000000-0000-4000-8000-1000' || lpad(g::text, 8, '0'))::uuid, 1, 'Q' || g, 'Upute za izmišljeni zadatak.', 'essay',
       now() - interval '1 day', now() + interval '31 days' + g * interval '1 hour', 'prohibited', '{}', 'basic', false, pg_temp.id('petra')
  FROM generate_series(1, 501) g;
SET CONSTRAINTS ALL IMMEDIATE;
SET CONSTRAINTS evidence.evidence_document_current_revision_fkey DEFERRED;
SELECT is(pg_temp.ask('anon', format($q$ SELECT jsonb_array_length(institution.calendar_feed_events(%s)->'events')::text $q$,
    pg_temp.hx('demo-tomo-1'))), '500', 'Tomo has 502 assignments: 500 events');
SELECT is(pg_temp.ask('anon', format($q$ SELECT (e->'events'->0->>'title') || ' ' || (e->'events'->499->>'title')
      FROM (SELECT institution.calendar_feed_events(%s) AS e) x $q$, pg_temp.hx('demo-tomo-1'))),
  'Z3 Q499', 'the earliest ones, by deadline');

-- 10. A new token replaces the old one at once; a revoke removes the feed.
SELECT is(pg_temp.rotate('ana', 'demo-ana-2') IS NOT NULL, true, 'Ana rotates again');
SELECT is(pg_temp.feed('demo-ana-1'), NULL, 'the old token no longer works');
SELECT is(pg_temp.feed('demo-ana-2')::jsonb, '{"events": []}'::jsonb, 'the new token does');
SELECT is((SELECT count(*)::integer FROM institution.student_calendar_feed WHERE user_id = pg_temp.id('ana')), 1,
  'Ana still has one row');
SELECT is(pg_temp.rotate('dora', 'demo-tomo-1'), '23505: duplicate key value violates unique constraint "student_calendar_feed_token_sha256_key"',
  'a hash that is already in use by another student is refused by the unique constraint');
SELECT is(pg_temp.titles('demo-dora-1'), 'ZEDGE:K1 Z1:K1', 'and Dora''s feed is as it was');
SELECT is(pg_temp.ask('dora', 'SELECT institution.calendar_feed_revoke()::text'), 'true', 'Dora revokes her feed');
SELECT is(pg_temp.ask('dora', 'SELECT institution.calendar_feed_revoke()::text'), 'false', 'a second revoke finds nothing');
SELECT is(pg_temp.feed('demo-dora-1'), NULL, 'a revoked token answers NULL');
SELECT is(pg_temp.ask('dora', 'SELECT count(*) FROM institution.calendar_feed_state()'), '0', 'and Dora has no feed');
SELECT is(pg_temp.ask('boris', 'SELECT institution.calendar_feed_revoke()::text'), 'true', 'Boris revokes his own');
SELECT isnt(pg_temp.feed('demo-tomo-1'), NULL, 'a revoke by others leaves Tomo''s feed working');

-- 11. A hash that does not name a feed answers NULL, the one answer.
SELECT is(pg_temp.feed('demo-nobody'), NULL, 'an unknown hash answers NULL');
SELECT is(pg_temp.ask('anon', 'SELECT institution.calendar_feed_events(NULL)::text'), NULL, 'a NULL hash answers NULL');
SELECT is(pg_temp.ask('anon', $$ SELECT institution.calendar_feed_events('\x00'::bytea)::text $$), NULL,
  'a hash of the wrong length answers NULL');
SELECT is(pg_temp.ask('ana', format('SELECT institution.calendar_feed_events(%s)::text', pg_temp.hx('demo-tomo-1'))) IS NOT NULL, true,
  'the read is the same with a session: the token decides, not the caller');

SELECT * FROM finish();
ROLLBACK;
