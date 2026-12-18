-- PRISTUP-ROK-SRV (part B): an administrator gives a role of the own institution an end date and a
-- reason, or takes the end date away (app.set_role_expiry, audit.institution_role_expiry_event).
-- Personas of institution.inc, all invented: Iva administers fak-a, Lea fak-b; Marko and Vesna
-- teach; Nina's teacher role is pending; Ana, Dora and Boris are students.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/institution.inc
SELECT no_plan();
-- Each deferred check of institution_role runs at the end of its statement, inside the call.
SET CONSTRAINTS ALL IMMEDIATE;
-- The log names each administrator who acted from identity.person_name.
INSERT INTO identity.person_name (user_id, institution_id, given_name, family_name)
VALUES (pg_temp.id('iva'), pg_temp.id('fak_a'), 'Iva', 'Testić'), (pg_temp.id('dora'), pg_temp.id('fak_a'), 'Dora', 'Testić');

-- Every call in this file runs in one transaction, so now() is the same for each row written; the
-- trail and the log are compared as bags, not in time order.
-- "changed" of one call by p_actor, or "SQLSTATE: message".
CREATE FUNCTION pg_temp.expire(p_actor text, p_target text, p_role text, p_at text, p_reason text)
RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format('SELECT app.set_role_expiry({%s}, %L, %s, %s)::text',
    p_target, p_role, coalesce(p_at, 'NULL'), coalesce(quote_literal(p_reason), 'NULL')))
$$;
CREATE FUNCTION pg_temp.role_of(p_name text, p_role text) RETURNS text
LANGUAGE sql STABLE AS $$
  SELECT format('%s|%s', (r.expires_at IS NOT NULL)::text, coalesce(r.grant_reason, '-'))
    FROM institution.institution_role r
   WHERE r.user_id = pg_temp.id(p_name) AND r.role = p_role AND r.revoked_at IS NULL
$$;
CREATE FUNCTION pg_temp.events(p_name text) RETURNS text
LANGUAGE sql STABLE AS $$
  SELECT coalesce(string_agg(e.kind || ':' || coalesce(e.reason, '-'), ',' ORDER BY e.kind, e.reason NULLS FIRST), '')
    FROM audit.institution_role_expiry_event e WHERE e.user_id = pg_temp.id(p_name)
$$;

-- 1. Privileges and shape.
SELECT ok(p.prosecdef AND 'search_path=""' = ANY(p.proconfig), 'app.set_role_expiry: definer with an empty path')
  FROM pg_proc p WHERE p.oid = 'app.set_role_expiry(uuid,text,timestamptz,text)'::regprocedure;
SELECT ok(has_function_privilege('ductus_app', 'app.set_role_expiry(uuid,text,timestamptz,text)', 'EXECUTE'),
  'the web role calls app.set_role_expiry');
SELECT ok(NOT has_function_privilege(r, 'app.set_role_expiry(uuid,text,timestamptz,text)', 'EXECUTE'), r || ' cannot call it')
  FROM unnest(ARRAY['ductus_worker', 'ductus_evidence', 'ductus_retention', 'ductus_auth', 'public']) r;
SELECT ok(NOT EXISTS (SELECT 1 FROM pg_proc p
                       WHERE p.oid = 'app.set_role_expiry(uuid,text,timestamptz,text)'::regprocedure
                         AND EXISTS (SELECT 1 FROM unnest(p.proargnames) a WHERE a LIKE '%institution%')),
  'no argument names the institution (U1)');
SELECT ok(c.relrowsecurity AND c.relforcerowsecurity AND pg_get_userbyid(c.relowner) = 'ductus_identity',
  'the trail: forced RLS, owned by the identity owner')
  FROM pg_class c WHERE c.oid = 'audit.institution_role_expiry_event'::regclass;
SELECT is_empty(
  $$ SELECT r || ' ' || p FROM unnest(ARRAY['ductus_app', 'ductus_worker', 'ductus_retention', 'ductus_auth',
                                            'ductus_evidence', 'ductus_test_stranger', 'public']) r
     CROSS JOIN unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE']) p
     WHERE has_table_privilege(r, 'audit.institution_role_expiry_event', p) $$,
  'no runtime role reads or writes the trail');
SELECT bag_eq(
  $$ SELECT polname::text, polroles::regrole[]::text FROM pg_policy
      WHERE polrelid = 'audit.institution_role_expiry_event'::regclass $$,
  $$ VALUES ('institution_role_expiry_event_owner', '{ductus_identity}') $$, 'the only policy is the owner''s');

-- 2. Who.
SELECT is(pg_temp.expire(c.actor, 'vesna', 'teacher', 'now() + interval ''30 days''', 'Zamjena'), c.result,
  format('%s gives Vesna an end date: %s', c.actor, c.result))
FROM (VALUES
  ('anon', 'ZD401: not authenticated'), ('closed', 'ZD401: not authenticated'), ('expired', 'ZD401: not authenticated'),
  ('ana', 'ZD403: forbidden'), ('marko', 'ZD403: forbidden'), ('nina', 'ZD403: forbidden'), ('vesna', 'ZD403: forbidden')
) AS c (actor, result);
SELECT is(pg_temp.expire('iva', 'iva', 'admin', 'now() + interval ''30 days''', NULL), 'ZD403: forbidden',
  'an administrator cannot give their own role an end date');
SELECT is(pg_temp.expire('iva', 'iva', 'admin', NULL, NULL), 'ZD403: forbidden',
  'nor take their own end date away');
SELECT is(pg_temp.expire('iva', 'nobody', 'teacher', NULL, NULL), 'ZD404: not found', 'a person who does not exist');
SELECT is(pg_temp.expire('iva', 'petra', 'teacher', 'now() + interval ''1 day''', NULL), 'ZD404: not found',
  'a teacher of another institution reads as not there');
SELECT is(pg_temp.expire('lea', 'vesna', 'teacher', 'now() + interval ''1 day''', NULL), 'ZD404: not found',
  'nor can another institution''s administrator reach Vesna');
SELECT is(pg_temp.expire('iva', 'nina', 'teacher', 'now() + interval ''1 day''', NULL), 'ZD404: not found',
  'a pending role is no role in force');
SELECT is(pg_temp.expire('iva', 'ana', 'teacher', 'now() + interval ''1 day''', NULL), 'ZD404: not found',
  'a student has no teacher role');
SELECT is(pg_temp.expire('iva', 'vesna', 'admin', 'now() + interval ''1 day''', NULL), 'ZD404: not found',
  'Vesna holds no administrator role');

-- 3. Input.
SELECT is(pg_temp.expire('iva', 'vesna', c.role, c.at, c.reason), 'ZD422: invalid input', c.what)
FROM (VALUES
  ('student', 'now() + interval ''1 day''', NULL, 'a role other than teacher or admin'),
  (NULL, 'now() + interval ''1 day''', NULL, 'no role'),
  ('teacher', 'now() - interval ''1 second''', NULL, 'an end date in the past'),
  ('teacher', 'now()', NULL, 'an end date now'),
  ('teacher', '''infinity''::timestamptz', NULL, 'an end date of infinity'),
  ('teacher', 'now() + interval ''1 day''', '', 'an empty reason'),
  ('teacher', 'now() + interval ''1 day''', ' Zamjena', 'a reason with a leading space'),
  ('teacher', 'now() + interval ''1 day''', 'Zamjena' || chr(10) || 'x', 'a reason with a control character'),
  ('teacher', 'now() + interval ''1 day''', repeat('x', 501), 'a reason of 501 characters')
) AS c (role, at, reason, what);
SELECT is(pg_temp.ask('iva', 'SELECT app.set_role_expiry(NULL, ''teacher'', NULL, NULL)::text'),
  'ZD422: invalid input', 'no person');
SELECT is(pg_temp.events('vesna'), '', 'nothing refused left a trail row');

-- 4. Set, change, clear.
SELECT is(pg_temp.expire('iva', 'vesna', 'teacher', 'now() + interval ''30 days''', 'Zamjena do kraja semestra'),
  'true', 'Iva gives Vesna''s teacher role an end date');
SELECT is(pg_temp.role_of('vesna', 'teacher'), 'true|Zamjena do kraja semestra', 'the row has the date and the reason');
SELECT is(pg_temp.ask('vesna', 'SELECT institution.actor_has_role(''teacher'')::text'), 'true',
  'the role is still in force until the date');
SELECT is(pg_temp.expire('iva', 'vesna', 'teacher', NULL, 'Zamjena do kraja semestra'), 'true',
  'Iva takes the end date away, keeping the reason');
SELECT is(pg_temp.expire('iva', 'vesna', 'teacher', NULL, 'Zamjena do kraja semestra'), 'false',
  'the same again changes nothing');
SELECT is(pg_temp.expire('iva', 'vesna', 'teacher', NULL, NULL), 'true', 'and the reason away');
SELECT is(pg_temp.role_of('vesna', 'teacher'), 'false|-', 'the row has neither');
SELECT is(pg_temp.events('vesna'), 'cleared:-,cleared:Zamjena do kraja semestra,set:Zamjena do kraja semestra',
  'three changes, three trail rows; the unchanged call wrote none');
SELECT is((SELECT string_agg(DISTINCT e.actor_id::text, ',') FROM audit.institution_role_expiry_event e
            WHERE e.user_id = pg_temp.id('vesna')), pg_temp.id('iva')::text, 'each by Iva');
SELECT is(pg_temp.expire('iva', 'vesna', 'teacher', 'now() + interval ''500 days''', repeat('x', 500)), 'true',
  'a reason of 500 characters is taken');

-- 5. The trail is append-only, also for its owner.
SELECT throws_ok($$ UPDATE audit.institution_role_expiry_event SET reason = 'x' $$, NULL, NULL,
  'a trail row is never changed');
SELECT throws_ok($$ DELETE FROM audit.institution_role_expiry_event $$, NULL, NULL, 'nor deleted');
SELECT throws_ok($$ TRUNCATE audit.institution_role_expiry_event $$, NULL, NULL, 'nor truncated');

-- 6. A lapsed role is not revived: taking an end date away needs the role in force.
UPDATE institution.institution_role SET confirmed_at = now() - interval '2 days', expires_at = now() - interval '1 day'
 WHERE user_id = pg_temp.id('marko') AND role = 'teacher' AND revoked_at IS NULL;
SELECT is(pg_temp.ask('marko', 'SELECT institution.actor_has_role(''teacher'')::text'), 'false', 'Marko''s role has lapsed');
SELECT is(pg_temp.expire('iva', 'marko', 'teacher', NULL, NULL), 'ZD404: not found',
  'taking the end date away does not bring the role back');
SELECT is(pg_temp.expire('iva', 'marko', 'teacher', 'now() + interval ''30 days''', NULL), 'ZD404: not found',
  'nor does a new end date');
SELECT is(pg_temp.ask('marko', 'SELECT institution.actor_has_role(''teacher'')::text'), 'false', 'Marko stays without the role');

-- 7. The last administrator with no end date keeps none.
SELECT is(pg_temp.ask('iva', 'SELECT institution.admin_appoint_admin({dora})::text'), 'true',
  'Iva appoints Dora administrator');
SELECT is(pg_temp.expire('iva', 'dora', 'admin', 'now() + interval ''90 days''', 'Privremeno, do izbora'), 'true',
  'Dora''s administrator role is given an end date: Iva has none');
SELECT is(pg_temp.expire('dora', 'iva', 'admin', 'now() + interval ''90 days''', NULL), 'ZD409: last administrator',
  'Iva is then the last administrator with no end date and gets none');
SELECT is(pg_temp.role_of('iva', 'admin'), 'false|-', 'Iva''s row is unchanged');
SELECT is(pg_temp.expire('iva', 'dora', 'admin', NULL, NULL), 'true', 'Iva takes Dora''s end date away');
SELECT is(pg_temp.expire('dora', 'iva', 'admin', 'now() + interval ''90 days''', NULL), 'true',
  'now Dora may give Iva one');
SELECT is(pg_temp.expire('iva', 'dora', 'admin', 'now() + interval ''90 days''', NULL), 'ZD409: last administrator',
  'and Iva may not give Dora one back');
SELECT is(pg_temp.role_of('iva', 'admin'), 'true|-', 'Iva has an end date, Dora none');

-- 8. The log: an entry per change, never the date nor the reason; fak-b sees none.
SELECT is(pg_temp.ask('dora', $$ SELECT string_agg(format('%s %s %s', action, subject_role, n), ','
    ORDER BY action, subject_role) FROM (SELECT action, subject_role, count(*) AS n FROM app.admin_action_log()
     WHERE action LIKE 'role_expiry_%' AND actor_role = 'institution_admin' GROUP BY 1, 2) g $$),
  'role_expiry_cleared institution_admin 1,role_expiry_cleared teacher 2,'
  'role_expiry_set institution_admin 2,role_expiry_set teacher 2',
  'seven changes, each an administrator''s');
SELECT is(pg_temp.ask('dora', $$ SELECT count(*)::text FROM app.admin_action_log()
  WHERE action LIKE 'role_expiry_%' AND actor_name IS NULL $$), '0', 'each names the administrator who acted');
SELECT is(pg_temp.ask('lea', $$ SELECT count(*)::text FROM app.admin_action_log() WHERE action LIKE 'role_expiry_%' $$),
  '0', 'fak-b sees none of them');

SELECT * FROM finish();
ROLLBACK;
