-- Appointing an administrator or a network engineer refuses a person who left the institution
-- (institution.has_left) and nobody else. Personas of institution.inc, all invented: Iva administers
-- fak-a; Marko and Vesna teach; Nina's teacher role is pending; Ana and Dora are students of K1;
-- Boris holds nothing.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/institution.inc
SELECT no_plan();

CREATE FUNCTION pg_temp.offboard(p_name text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask('iva', format('SELECT (offboarding_id IS NOT NULL)::text FROM app.offboard_person({%s}, ''Odlazak s fakulteta'')', p_name))
$$;
CREATE FUNCTION pg_temp.state(p_name text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask('iva', format('SELECT u.state FROM app.institution_users(1, NULL, NULL) u WHERE u.user_id = {%s}', p_name))
$$;
-- Both answers, "admin / engineer"; each call is undone, so one person can be asked again.
CREATE FUNCTION pg_temp.appoint(p_name text) RETURNS text LANGUAGE plpgsql AS $$
DECLARE v text; w text;
BEGIN
  BEGIN
    v := pg_temp.ask('iva', format('SELECT institution.admin_appoint_admin({%s})::text', p_name));
    RAISE EXCEPTION USING ERRCODE = 'ZZ001';
  EXCEPTION WHEN SQLSTATE 'ZZ001' THEN NULL; END;
  BEGIN
    w := pg_temp.ask('iva', format('SELECT identity.appoint_network_engineer({%s})::text', p_name));
    RAISE EXCEPTION USING ERRCODE = 'ZZ001';
  EXCEPTION WHEN SQLSTATE 'ZZ001' THEN NULL; END;
  RETURN v || ' / ' || w;
END
$$;
-- What the list says of the person after the given statements, and both answers. All of it is undone.
CREATE FUNCTION pg_temp.after(p_name text, VARIADIC p_changes text[]) RETURNS text LANGUAGE plpgsql AS $$
DECLARE v text; v_change text;
BEGIN
  FOREACH v_change IN ARRAY p_changes LOOP
    EXECUTE replace(v_change, '{id}', quote_literal(pg_temp.id(p_name)));
  END LOOP;
  v := pg_temp.state(p_name) || ', ' || pg_temp.appoint(p_name);
  RAISE EXCEPTION USING ERRCODE = 'ZZ002';
EXCEPTION WHEN SQLSTATE 'ZZ002' THEN RETURN v;
END
$$;
CREATE FUNCTION pg_temp.trail(p_name text) RETURNS bigint LANGUAGE sql AS $$
  SELECT (SELECT count(*) FROM audit.institution_admin_event e WHERE e.admin_id = pg_temp.id(p_name) AND e.kind = 'appointed')
       + (SELECT count(*) FROM audit.network_engineer_event e WHERE e.engineer_id = pg_temp.id(p_name) AND e.kind = 'appointed')
$$;

-- 1. The helper is nobody's to call but its owner's.
SELECT ok(NOT p.prosecdef AND 'search_path=""' = ANY(p.proconfig) AND pg_get_userbyid(p.proowner) = 'ductus_identity',
          'has_left: invoker, empty path, owned by the identity owner')
  FROM pg_proc p WHERE p.oid = 'institution.has_left(uuid,uuid)'::regprocedure;
SELECT ok(NOT has_function_privilege(r, 'institution.has_left(uuid,uuid)', 'EXECUTE'), r || ' cannot call has_left')
  FROM unnest(ARRAY['ductus_app', 'ductus_worker', 'ductus_evidence', 'public']) r;

-- 2. Nobody has left yet: all are appointed as before.
SELECT is(pg_temp.appoint(n), 'true / true', format('%s, who never left, is appointed', n))
  FROM unnest(ARRAY['marko', 'nina', 'ana', 'boris']) n;

-- 3. A revoked or an expired role is not a departure, though the list says "left" of both.
SELECT is(pg_temp.after('marko', $$UPDATE institution.institution_role SET revoked_at = now() WHERE user_id = {id}$$),
  'left, true / true', 'a person whose role was revoked is appointed');
SELECT is(pg_temp.after('marko', $$UPDATE institution.institution_role
     SET confirmed_at = now() - interval '2 days', expires_at = now() - interval '1 day' WHERE user_id = {id}$$),
  'left, true / true', 'a person whose role expired is appointed');
SELECT is(pg_temp.after('boris',
    $$SELECT pg_temp.ask('iva', 'SELECT identity.appoint_network_engineer({boris})::text')$$,
    $$SELECT pg_temp.ask('iva', 'SELECT identity.revoke_network_engineer({boris})::text')$$),
  'left, true / true', 'a person whose engineer appointment was revoked is appointed again');

-- 4. A recorded departure is refused by both, and nothing is written.
SELECT is(pg_temp.offboard('marko'), 'true', 'Marko leaves');
SELECT is(pg_temp.state('marko'), 'left', 'the list says so');
SELECT is(pg_temp.ask('iva', 'SELECT institution.admin_appoint_admin({marko})::text'), 'ZD403: forbidden',
  'a person who left is not made an administrator');
SELECT is(pg_temp.ask('iva', 'SELECT identity.appoint_network_engineer({marko})::text'), 'ZD403: forbidden',
  'nor a network engineer');
SELECT is(pg_temp.ask('iva', 'SELECT institution.admin_appoint_admin({petra})::text'), 'ZD403: forbidden',
  'the answer is the one for a person of another institution');
SELECT is(pg_temp.trail('marko'), 0::bigint, 'the trail has no appointment of Marko');
SELECT is(pg_temp.appoint('vesna'), 'true / true', 'the departure of one person changes nothing for another');

-- 5. Each way back, and what does not count as one.
CREATE FUNCTION pg_temp.role(p_columns text, p_values text) RETURNS text LANGUAGE sql AS $$
  SELECT format('INSERT INTO institution.institution_role (institution_id, user_id, role%s)
                 SELECT u.institution_id, u.id, ''teacher''%s FROM identity.user_account u WHERE u.id = {id}', p_columns, p_values)
$$;
SELECT is(pg_temp.after('marko', pg_temp.role(', confirmed_at', ', now()')),
  'active, true / true', 'back with a role in force: appointed');
SELECT is(pg_temp.after('marko', pg_temp.role(', confirmed_at, expires_at',
    ', now() - interval ''2 days'', now() - interval ''1 day''')),
  'left, ZD403: forbidden / ZD403: forbidden', 'back, but the new role expired: refused');
SELECT is(pg_temp.after('marko', pg_temp.role('', '')),
  'pending, true / true', 'a new role request waits: appointed');
SELECT is(pg_temp.after('marko', pg_temp.role(', revoked_at', ', now()')),
  'left, ZD403: forbidden / ZD403: forbidden', 'the new request was closed: refused');
CREATE FUNCTION pg_temp.enrolled(p_to text) RETURNS text LANGUAGE sql AS $$
  SELECT format('INSERT INTO institution.course_member (course_id, user_id, institution_id, role, member_from, member_to)
                 SELECT c.course_id, {id}, c.institution_id, ''student'', now() - interval ''1 day'', %s
                   FROM institution.course_member c WHERE c.user_id = pg_temp.id(''ana'') LIMIT 1', p_to)
$$;
SELECT is(pg_temp.after('marko', pg_temp.enrolled('NULL')),
  'active, true / true', 'enrolled as a student: appointed');
SELECT is(pg_temp.after('marko', pg_temp.enrolled('now()')),
  'left, ZD403: forbidden / ZD403: forbidden', 'the enrolment ended: refused');
SELECT is(pg_temp.after('marko', $$INSERT INTO identity.network_engineer_appointment (institution_id, user_id, appointed_by)
     SELECT u.institution_id, u.id, pg_temp.id('iva') FROM identity.user_account u WHERE u.id = {id}$$),
  'active, true / false', 'a network engineer already: made an administrator, and not appointed twice');

SELECT * FROM finish();
ROLLBACK;
