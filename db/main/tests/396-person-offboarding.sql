-- PRISTUP-ODLAZAK-SRV: an administrator offboards a person who leaves the institution
-- (app.offboard_person, institution.person_offboarding). Personas of institution.inc, all invented:
-- Iva administers fak-a, Lea fak-b; Marko and Vesna teach; Nina's teacher role is pending; Ana,
-- Dora and Boris are students.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/institution.inc
SELECT no_plan();

CREATE FUNCTION pg_temp.as_owner(p_sql text) RETURNS text
LANGUAGE sql AS $$ SELECT pg_temp.ask_as('ductus_identity', 'anon', p_sql) $$;
-- "row? revoked roles closed sessions" of one offboarding by p_actor.
CREATE FUNCTION pg_temp.offboard(p_actor text, p_target text, p_reason text DEFAULT 'Odlazak s fakulteta')
RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    'SELECT format(''%%s %%s %%s'', (offboarding_id IS NOT NULL)::text, revoked_roles, closed_sessions) '
    'FROM app.offboard_person({%s}, %L)', p_target, p_reason))
$$;
CREATE FUNCTION pg_temp.open_roles(p_name text) RETURNS text
LANGUAGE sql STABLE AS $$
  SELECT coalesce(string_agg(r.role, ',' ORDER BY r.role), '') FROM institution.institution_role r
   WHERE r.user_id = pg_temp.id(p_name) AND r.revoked_at IS NULL
$$;
CREATE FUNCTION pg_temp.live_sessions(p_name text) RETURNS bigint
LANGUAGE sql STABLE AS $$
  SELECT count(*) FROM identity.session s
   WHERE s.user_id = pg_temp.id(p_name) AND s.closed_at IS NULL AND s.expires_at > now()
$$;
CREATE FUNCTION pg_temp.offboardings(p_name text) RETURNS bigint
LANGUAGE sql STABLE AS $$
  SELECT count(*) FROM institution.person_offboarding x WHERE x.user_id = pg_temp.id(p_name)
$$;

-- 1. Privileges and shape.
SELECT ok(p.prosecdef AND 'search_path=""' = ANY(p.proconfig), 'app.offboard_person: definer with an empty path')
  FROM pg_proc p WHERE p.oid = 'app.offboard_person(uuid,text)'::regprocedure;
SELECT ok(has_function_privilege('ductus_app', 'app.offboard_person(uuid,text)', 'EXECUTE'),
  'the web role calls app.offboard_person');
SELECT ok(NOT has_function_privilege(r, 'app.offboard_person(uuid,text)', 'EXECUTE'), r || ' cannot call it')
  FROM unnest(ARRAY['ductus_worker', 'ductus_evidence', 'public']) r;
SELECT ok(c.relrowsecurity AND c.relforcerowsecurity AND pg_get_userbyid(c.relowner) = 'ductus_identity'
          AND NOT has_table_privilege('ductus_app', c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE'),
  'person_offboarding: forced RLS, owned by the identity owner, no privilege for the web role')
  FROM pg_class c WHERE c.oid = 'institution.person_offboarding'::regclass;
SELECT ok(NOT EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid = 'app.offboard_person(uuid,text)'::regprocedure
                        AND EXISTS (SELECT 1 FROM unnest(p.proargnames) a WHERE a LIKE '%institution%')),
  'no argument names the institution (U1)');

-- 2. Who.
SELECT is(pg_temp.offboard(c.actor, 'marko'), c.result, format('%s offboards Marko: %s', c.actor, c.result))
FROM (VALUES
  ('anon', 'ZD401: not authenticated'), ('closed', 'ZD401: not authenticated'), ('expired', 'ZD401: not authenticated'),
  ('ana', 'ZD403: forbidden'), ('vesna', 'ZD403: forbidden'), ('nina', 'ZD403: forbidden'), ('marko', 'ZD403: forbidden')
) AS c (actor, result);
SELECT is(pg_temp.offboard('iva', 'iva'), 'ZD403: forbidden', 'an administrator cannot offboard themself');
SELECT is(pg_temp.offboard('iva', 'nobody'), 'ZD404: not found', 'a person who does not exist');
SELECT is(pg_temp.offboard('iva', 'petra'), 'ZD404: not found', 'a person of another institution reads as not there');
SELECT is(pg_temp.offboard('lea', 'marko'), 'ZD404: not found', 'nor can another institution''s administrator reach Marko');

-- 3. The reason.
SELECT is(pg_temp.offboard('iva', 'marko', c.reason), 'ZD422: invalid input', c.label)
FROM (VALUES
  ('', 'an empty reason'), (' Odlazak', 'a reason with a leading space'), ('Odlazak ', 'a trailing space'),
  (E'Odlazak\nkraj', 'a line break'), (repeat('x', 501), 'more than 500 characters')
) AS c (reason, label);
SELECT is(pg_temp.ask('iva', 'SELECT offboarding_id::text FROM app.offboard_person({marko}, NULL)'),
  'ZD422: invalid input', 'no reason');
SELECT is(pg_temp.ask('iva', 'SELECT offboarding_id::text FROM app.offboard_person(NULL, ''Odlazak'')'),
  'ZD422: invalid input', 'no person');
SELECT is(pg_temp.offboardings('marko'), 0::bigint, 'nothing refused was written');
SELECT is(pg_temp.open_roles('marko'), 'teacher', 'and Marko still teaches');

-- 4. Marko leaves: a confirmed teacher role, a pending administrator request, a network engineer
-- appointment and two live sessions (plus an expired one, which stays as it is).
SELECT is(pg_temp.as_owner($$ INSERT INTO institution.institution_role (institution_id, user_id, role)
  VALUES ({fak_a}, {marko}, 'admin') RETURNING 'written' $$), 'written', 'Marko has a pending administrator request');
SELECT is(pg_temp.ask('iva', 'SELECT identity.appoint_network_engineer({marko})::text'), 'true',
  'Iva appoints Marko network engineer');
INSERT INTO tok VALUES ('marko2', repeat('m', 43)), ('marko_old', repeat('n', 43));
INSERT INTO identity.session (token_hash, user_id, institution_id, created_at, expires_at)
SELECT sha256(convert_to(t.token, 'UTF8')), pg_temp.id('marko'), pg_temp.id('fak_a'), s.created_at, s.expires_at
FROM (VALUES ('marko2', now(), now() + interval '1 hour'),
             ('marko_old', now() - interval '2 hours', now() - interval '1 hour')) AS s (name, created_at, expires_at)
JOIN tok t USING (name);
SELECT is(pg_temp.ask('marko2', 'SELECT app.current_user_id()::text'), pg_temp.id('marko')::text,
  'Marko''s second session acts as Marko');

SELECT is(pg_temp.offboard('iva', 'marko'), 'true 3 2', 'Iva offboards Marko: three roles, two sessions');
SELECT is(pg_temp.open_roles('marko'), '', 'Marko holds no role');
SELECT is((SELECT count(*) FROM audit.teacher_role_event e
            WHERE e.teacher_id = pg_temp.id('marko') AND e.kind = 'revoked' AND e.role = 'teacher'
              AND e.actor_id = pg_temp.id('iva')), 1::bigint, 'the teacher role has its trail row with Iva');
SELECT is((SELECT count(*) FROM audit.teacher_role_event e
            WHERE e.teacher_id = pg_temp.id('marko') AND e.role = 'admin'), 0::bigint,
  'the administrator request never reaches the teacher trail');
SELECT is((SELECT string_agg(e.kind || ' ' || (e.actor_id = pg_temp.id('iva'))::text, ',')
             FROM audit.institution_admin_event e WHERE e.admin_id = pg_temp.id('marko')),
  'revoked true', 'the administrator request is revoked in its own trail, by Iva');
SELECT is((SELECT count(*) FROM identity.network_engineer_appointment a
            WHERE a.user_id = pg_temp.id('marko') AND a.revoked_at IS NULL), 0::bigint,
  'the network engineer appointment is revoked');
SELECT is((SELECT string_agg(e.kind, ',' ORDER BY e.occurred_at, e.kind) FROM audit.network_engineer_event e
            WHERE e.engineer_id = pg_temp.id('marko')), 'appointed,revoked', 'with its trail row');
SELECT is(pg_temp.live_sessions('marko'), 0::bigint, 'no session of Marko is live');
SELECT is((SELECT string_agg(coalesce(s.close_reason, 'open'), ',' ORDER BY s.created_at)
             FROM identity.session s WHERE s.user_id = pg_temp.id('marko')),
  'open,role_changed,role_changed', 'both live sessions closed as role_changed, the expired one untouched');
SELECT is(pg_temp.ask(t, 'SELECT coalesce(app.current_user_id()::text, ''anonymous'')'), 'anonymous',
  'the old cookie ' || t || ' stops working')
  FROM unnest(ARRAY['marko', 'marko2']) t;
SELECT is((SELECT count(*) FROM institution.course_member m WHERE m.user_id = pg_temp.id('marko')),
  1::bigint, 'Marko stays a member of K2');
SELECT is((SELECT format('%s %s %s %s', x.reason, (x.actor_id = pg_temp.id('iva'))::text, x.revoked_roles, x.closed_sessions)
             FROM institution.person_offboarding x WHERE x.user_id = pg_temp.id('marko')),
  'Odlazak s fakulteta true 3 2', 'the offboarding is kept with its reason');
SELECT is(pg_temp.open_roles('iva'), 'admin', 'Iva is still the administrator');

-- 5. A retry finds nothing and writes nothing.
SELECT is(pg_temp.offboard('iva', 'marko'), 'false 0 0', 'offboarding Marko again changes nothing');
SELECT is(pg_temp.offboardings('marko'), 1::bigint, 'and writes no second row');

-- 6. A pending teacher request is closed without a trail row; a person without a role is left alone.
SELECT is(pg_temp.offboard('iva', 'nina'), 'true 1 1', 'Iva offboards Nina: her pending request and her session');
SELECT is(pg_temp.open_roles('nina'), '', 'Nina holds no request');
SELECT is((SELECT count(*) FROM audit.teacher_role_event e WHERE e.teacher_id = pg_temp.id('nina')), 0::bigint,
  'a request nobody confirmed leaves no trail row');
SELECT is(pg_temp.live_sessions('boris'), 1::bigint, 'Boris, a student, has a live session');
SELECT is(pg_temp.offboard('iva', 'boris'), 'false 0 0', 'offboarding a student changes nothing');
SELECT is(pg_temp.live_sessions('boris'), 1::bigint, 'Boris stays signed in');
SELECT is(pg_temp.offboardings('boris'), 0::bigint, 'and no offboarding is written for him');

-- 7. An administrator leaves: the row is revoked in the administrators' trail, never the teachers'.
SELECT is(pg_temp.ask('iva', 'SELECT institution.admin_appoint_admin({vesna})::text'), 'true',
  'Iva appoints Vesna administrator');
SELECT is(pg_temp.offboard('iva', 'vesna'), 'true 2 1', 'Iva offboards Vesna: teacher and administrator');
SELECT is((SELECT string_agg(e.kind || ' ' || (e.actor_id = pg_temp.id('iva'))::text, ',' ORDER BY e.kind)
             FROM audit.institution_admin_event e WHERE e.admin_id = pg_temp.id('vesna')),
  'appointed true,revoked true', 'Vesna''s administrator row is appointed and revoked by Iva');
SELECT is((SELECT count(*) FROM audit.teacher_role_event e
            WHERE e.teacher_id = pg_temp.id('vesna') AND e.role = 'admin'), 0::bigint,
  'and never written to the teacher trail');
SELECT is((SELECT count(*) FROM institution.course_member m WHERE m.user_id = pg_temp.id('vesna')),
  1::bigint, 'Vesna stays a member of K1');

-- 8. The log: an administrator role revoked by an administrator is that administrator's; every
-- offboarding is an entry without the person or the reason.
SELECT is(pg_temp.ask('iva', $$ SELECT string_agg(DISTINCT actor_role, ',')
  FROM app.admin_action_log() WHERE action = 'role_revoked' AND subject_role = 'institution_admin' $$),
  'institution_admin', 'the revoked administrator rows of Marko and Vesna are an administrator''s');
SELECT is(pg_temp.ask('iva', $$ SELECT count(*)::text
  FROM app.admin_action_log() WHERE action = 'role_revoked' AND subject_role = 'institution_admin' $$),
  '2', 'one entry each');
SELECT is(pg_temp.ask('iva', $$ SELECT string_agg(actor_role, ',' ORDER BY actor_role)
  FROM app.admin_action_log() WHERE action = 'role_confirmed' AND subject_role = 'institution_admin' $$),
  'institution_admin,operator', 'Vesna''s appointment is Iva''s, Iva''s own is the operator''s');
SELECT is(pg_temp.ask('iva', $$ SELECT format('%s %s %s', count(*), bool_and(actor_role = 'institution_admin')::text,
  bool_and(subject_role IS NULL)::text) FROM app.admin_action_log() WHERE action = 'person_offboarded' $$),
  '3 true true', 'three offboardings (the student wrote none), each an administrator''s, naming no one');
SELECT is(pg_temp.ask('lea', $$ SELECT count(*)::text FROM app.admin_action_log() WHERE action = 'person_offboarded' $$),
  '0', 'fak-b sees none of them');

-- 9. Two administrators: the one offboarded is refused from then on, so one always remains.
SELECT is(pg_temp.ask('iva', 'SELECT institution.admin_appoint_admin({dora})::text'), 'true',
  'Iva appoints Dora administrator');
SELECT is(pg_temp.offboard('dora', 'iva'), 'true 1 1', 'Dora offboards Iva');
INSERT INTO tok VALUES ('iva2', repeat('i', 43));
INSERT INTO identity.session (token_hash, user_id, institution_id, expires_at)
SELECT sha256(convert_to(t.token, 'UTF8')), pg_temp.id('iva'), pg_temp.id('fak_a'), now() + interval '1 hour'
  FROM tok t WHERE t.name = 'iva2';
SELECT is(pg_temp.offboard('iva2', 'dora'), 'ZD403: forbidden',
  'Iva, signed in again, is no administrator and cannot offboard Dora');
SELECT is(pg_temp.open_roles('dora'), 'admin', 'Dora remains the administrator');

-- 10. The deferred check still guards the last administrator at commit: the owner revoking Dora
-- directly passes the statement and fails when the constraints are checked.
SELECT is(pg_temp.as_owner($$ UPDATE institution.institution_role SET revoked_at = now()
  WHERE user_id = {dora} AND role = 'admin' AND revoked_at IS NULL RETURNING 'written' $$),
  'written', 'the statement itself passes: the check is deferred');
SELECT throws_ok('SET CONSTRAINTS institution.institution_role_keeps_admin IMMEDIATE', 'ZD409',
  'last administrator', 'and fails at commit: fak-a keeps an administrator');

SELECT * FROM finish();
ROLLBACK;
