-- NF-O-USTANOVE-SRV (20261223050000_institution_onboarding.sql): the platform
-- operator (a row in identity.platform_operator in force; Lea below) brings an
-- institution in: creates it, appoints its first administrator on a written
-- request and puts its display mark. Every accepted change is one append-only
-- row of audit.institution_onboarding_event; a confirmed administrator reads
-- the log of the own institution. The trail of the administrator's role
-- (audit.teacher_role_event) admits the operator's appointment only beside
-- that log row. All institutions, people and references are invented
-- (fixtures/institution.inc, demo-* slugs, .invalid domains).
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/institution.inc
-- The deferred checks of the administrator role (20261104130000) run at each
-- statement here, as they would at commit.
SET CONSTRAINTS ALL IMMEDIATE;
SELECT no_plan();

-- 1. Catalogue: owner, forced RLS, the owner's policy alone, no right for any
-- other role, append-only, the helpers private, the RPCs for the web role.
SELECT ok(c.relrowsecurity AND c.relforcerowsecurity AND c.relowner = 'ductus_identity'::regrole,
  'the log has forced RLS and the identity owner')
  FROM pg_class c WHERE c.oid = 'audit.institution_onboarding_event'::regclass;
SELECT is((SELECT string_agg(policyname || ' ' || cmd || ' ' || array_to_string(roles, ','), ' | ' ORDER BY policyname)
             FROM pg_policies WHERE schemaname = 'audit' AND tablename = 'institution_onboarding_event'),
  'institution_onboarding_event_owner ALL ductus_identity', 'the owner''s policy is the only one on the log');
SELECT is_empty($$ SELECT r.rolname || ' ' || p.priv
                     FROM (SELECT rolname::text FROM pg_roles WHERE rolname LIKE 'ductus\_%' AND rolname <> 'ductus_identity'
                           UNION ALL SELECT 'public') r
                    CROSS JOIN unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER']) p (priv)
                    WHERE has_table_privilege(r.rolname, 'audit.institution_onboarding_event', p.priv) $$,
  'no role but the owner (ductus_app, worker, auth, PUBLIC included) holds a right on the log');
SELECT is(pg_temp.ask('iva', $$ SELECT count(*)::text FROM audit.institution_onboarding_event $$),
  '42501: permission denied for schema audit', 'the web role cannot read the log');
SELECT is(pg_temp.ask('iva', $$ INSERT INTO audit.institution_onboarding_event (institution_id, kind, operator_id, request_ref)
                                VALUES ({fak_a}, 'created', {iva}, 'DEMO-ZAHTJEV-0') RETURNING 'x' $$),
  '42501: permission denied for schema audit', 'nor write to it');
SELECT ok(NOT has_schema_privilege('ductus_identity', 'app', 'CREATE')
          AND NOT has_schema_privilege('ductus_identity', 'identity', 'CREATE')
          AND NOT has_schema_privilege('ductus_identity', 'audit', 'CREATE'),
  'after the migration the owner keeps no CREATE on app, identity or audit');
SELECT bag_eq(
  $$ SELECT r.rolname || ' ' || f.fn
       FROM (SELECT rolname::text FROM pg_roles WHERE rolname LIKE 'ductus%' AND NOT rolsuper
               AND NOT pg_has_role(rolname, 'ductus_app', 'MEMBER') UNION ALL SELECT 'ductus_app' UNION ALL SELECT 'public') r
      CROSS JOIN unnest(ARRAY['app.operator_create_institution(text,text,text,text,integer,integer,integer,integer,text)',
        'app.operator_appoint_first_admin(text,text,text)',
        'app.operator_put_institution_branding(text,text,text,text,text,bytea,text,integer,integer,text,text)',
        'app.operator_institutions(integer)', 'app.operator_institution_onboarding(integer)',
        'app.my_institution_onboarding(integer)',
        'identity.onboarding_institution(text)', 'identity.onboarding_request(text)']) f (fn)
      WHERE has_function_privilege(r.rolname, f.fn::regprocedure, 'EXECUTE') $$,
  ARRAY['ductus_app app.operator_create_institution(text,text,text,text,integer,integer,integer,integer,text)',
        'ductus_app app.operator_appoint_first_admin(text,text,text)',
        'ductus_app app.operator_put_institution_branding(text,text,text,text,text,bytea,text,integer,integer,text,text)',
        'ductus_app app.operator_institutions(integer)', 'ductus_app app.operator_institution_onboarding(integer)',
        'ductus_app app.my_institution_onboarding(integer)',
        'ductus_identity app.operator_create_institution(text,text,text,text,integer,integer,integer,integer,text)',
        'ductus_identity app.operator_appoint_first_admin(text,text,text)',
        'ductus_identity app.operator_put_institution_branding(text,text,text,text,text,bytea,text,integer,integer,text,text)',
        'ductus_identity app.operator_institutions(integer)', 'ductus_identity app.operator_institution_onboarding(integer)',
        'ductus_identity app.my_institution_onboarding(integer)',
        'ductus_identity identity.onboarding_institution(text)', 'ductus_identity identity.onboarding_request(text)'],
  'the web role executes the six RPCs only; the two helpers are the owner''s alone');
SELECT is_empty(
  $$ SELECT p.oid::regprocedure::text FROM pg_proc p
      WHERE p.pronamespace = 'app'::regnamespace
        AND p.proname IN ('operator_create_institution', 'operator_appoint_first_admin', 'operator_put_institution_branding',
                          'operator_institutions', 'operator_institution_onboarding', 'my_institution_onboarding')
        AND NOT (p.prosecdef AND p.proowner = 'ductus_identity'::regrole AND p.proconfig = ARRAY['search_path=""']) $$,
  'the six RPCs are SECURITY DEFINER of the identity role with an empty search_path');
SELECT is((SELECT string_agg(policyname || ' ' || cmd || ' ' || array_to_string(roles, ','), ' | ' ORDER BY policyname)
             FROM pg_policies WHERE schemaname = 'audit' AND tablename = 'teacher_role_event'),
  'teacher_role_event_operator_appointment INSERT ductus_identity | teacher_role_event_owner ALL ductus_identity',
  'the trail has the owner''s policy and the INSERT-only one for the operator''s appointment');

-- 2. Roles: Lea (administrator of fak-b) is the platform operator; Iva
-- (administrator of fak-a), Vesna (teacher) and Tomo (student of fak-b) are not.
INSERT INTO identity.platform_operator (user_id, institution_id) VALUES (pg_temp.id('lea'), pg_temp.id('fak_b'));
CREATE FUNCTION pg_temp.events(p_kind text DEFAULT NULL) RETURNS bigint
LANGUAGE sql STABLE AS $$
  SELECT count(*) FROM audit.institution_onboarding_event e
   WHERE (p_kind IS NULL OR e.kind = p_kind)
     AND e.institution_id IN (SELECT i.id FROM identity.institution i WHERE i.slug LIKE 'demo-%')
$$;
CREATE FUNCTION pg_temp.inst(p_slug text) RETURNS uuid
LANGUAGE sql STABLE AS $$ SELECT id FROM identity.institution WHERE slug = p_slug $$;

-- 3. Who may call the operator RPCs: the operator only.
SELECT is(pg_temp.ask(a.actor, q.sql), CASE WHEN a.actor IN ('anon', 'closed', 'expired', 'unknown') THEN 'ZD401: not authenticated' ELSE 'ZD403: forbidden' END,
  format('%s: %s', q.fn, a.actor))
FROM (VALUES
  ('create', $$ SELECT count(*)::text FROM app.operator_create_institution('demo-nova', 'Demo nova ustanova', 'demo-nova.invalid', 'https://idp.demo-nova.invalid', 5, 5, 1, 2, 'DEMO-ZAHTJEV-1') $$),
  ('appoint', $$ SELECT count(*)::text FROM app.operator_appoint_first_admin('fak-a', 'boris@a.example', 'DEMO-ZAHTJEV-1') $$),
  ('branding', $$ SELECT count(*)::text FROM app.operator_put_institution_branding('fak-a', 'DEMO-ZAHTJEV-1', 'DEMO', NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL) $$),
  ('institutions', $$ SELECT count(*)::text FROM app.operator_institutions(10) $$),
  ('log', $$ SELECT count(*)::text FROM app.operator_institution_onboarding(10) $$)
) AS q (fn, sql)
CROSS JOIN (VALUES ('iva'), ('vesna'), ('tomo'), ('ana'), ('anon'), ('closed'), ('expired'), ('unknown')) AS a (actor);
SELECT is(pg_temp.events(), 0::bigint, 'the refused calls left no log row');
SELECT is((SELECT count(*) FROM identity.institution WHERE slug LIKE 'demo-%'), 0::bigint, 'nor an institution');
-- A revoked operator is no operator.
UPDATE identity.platform_operator SET revoked_at = now() WHERE user_id = pg_temp.id('lea');
SELECT is(pg_temp.ask('lea', $$ SELECT count(*)::text FROM app.operator_institutions(10) $$), 'ZD403: forbidden',
  'a revoked operator reads nothing');
UPDATE identity.platform_operator SET revoked_at = NULL WHERE user_id = pg_temp.id('lea');

-- 4. Create.
SELECT is(pg_temp.ask('lea', $$ SELECT c.outcome || ' ' || c.slug || ' ' || (c.operator_id = {lea}::uuid)::text
                                  FROM app.operator_create_institution('demo-nova', 'Demo nova ustanova', 'demo-nova.invalid',
                                       'https://idp.demo-nova.invalid', 5, 5, 1, 2, 'DEMO-ZAHTJEV-1') c $$),
  'created demo-nova true', 'the operator creates an institution');
SELECT is(pg_temp.events('created'), 1::bigint, 'one created row in the log');
SELECT is((SELECT e.operator_id::text || ' ' || e.request_ref || ' ' || coalesce(e.user_id::text, '-')
             FROM audit.institution_onboarding_event e WHERE e.institution_id = pg_temp.inst('demo-nova') AND e.kind = 'created'),
  pg_temp.id('lea')::text || ' DEMO-ZAHTJEV-1 -', 'the row names the operator and the request, no person');
SELECT is((SELECT i.aai_home_org || ' ' || s.display_name FROM identity.institution i
             JOIN institution.institution_settings s ON s.institution_id = i.id WHERE i.slug = 'demo-nova'),
  'demo-nova.invalid Demo nova ustanova', 'the institution has its home organisation and display name');
SELECT is(pg_temp.ask('lea', $$ SELECT c.outcome FROM app.operator_create_institution('demo-nova', 'Demo nova ustanova',
                                 'demo-nova.invalid', 'https://idp.demo-nova.invalid', 5, 5, 1, 2, 'DEMO-ZAHTJEV-2') c $$),
  'existing', 'the same call again: existing');
SELECT is(pg_temp.events(), 1::bigint, 'no new log row');
SELECT is(pg_temp.ask('lea', $$ SELECT c.outcome FROM app.operator_create_institution('demo-nova', 'Druga ustanova',
                                 'demo-nova.invalid', 'https://idp.demo-nova.invalid', 5, 5, 1, 2, 'DEMO-ZAHTJEV-3') c $$),
  'ZD409: conflict', 'other data under the same slug: conflict');
SELECT is(pg_temp.ask('lea', $$ SELECT c.outcome FROM app.operator_create_institution('demo-nova', 'Demo nova ustanova',
                                 'demo-nova.invalid', 'https://idp.demo-nova.invalid', 6, 5, 1, 2, 'DEMO-ZAHTJEV-3') c $$),
  'ZD409: conflict', 'other seats under the same slug: conflict');
SELECT is(pg_temp.ask('lea', $$ SELECT c.outcome FROM app.operator_create_institution('demo-druga', 'Druga ustanova',
                                 'demo-nova.invalid', 'https://idp.demo-druga.invalid', 1, 1, 1, 1, 'DEMO-ZAHTJEV-3') c $$),
  'ZD409: conflict', 'the same home organisation under a new slug: conflict');
SELECT is((SELECT count(*) FROM identity.institution WHERE slug = 'demo-druga'), 0::bigint, 'and no such institution');
SELECT is(pg_temp.events(), 1::bigint, 'the conflicts wrote no log row');
SELECT is(pg_temp.ask('lea', format($$ SELECT c.outcome FROM app.operator_create_institution(%L, 'Demo', 'demo-x.invalid',
                                 'https://idp.demo-x.invalid', 1, 1, 1, 1, 'DEMO-ZAHTJEV-4') c $$, v.slug)), 'ZD422: invalid input',
  format('slug %L: invalid input', v.slug))
FROM (VALUES ('A'), ('x'), ('demo nova'), ('demo_nova'), (repeat('a', 33)), ('')) AS v (slug);
SELECT is(pg_temp.ask('lea', $$ SELECT c.outcome FROM app.operator_create_institution('demo-x', 'Demo', 'demo-x.invalid',
                                 'https://idp.demo-x.invalid', 1, 1, 1, 1, NULL) c $$), 'ZD422: invalid input', 'no request reference: invalid input');
SELECT is(pg_temp.ask('lea', format($$ SELECT c.outcome FROM app.operator_create_institution('demo-x', 'Demo', 'demo-x.invalid',
                                 'https://idp.demo-x.invalid', 1, 1, 1, 1, %L) c $$, v.ref)), 'ZD422: invalid input',
  format('request reference %L: invalid input', v.ref))
FROM (VALUES (''), (' '), (' DEMO-1'), ('DEMO-1 '), (E'DEMO\n1')) AS v (ref);
SELECT is(pg_temp.ask('lea', $$ SELECT c.outcome FROM app.operator_create_institution('demo-x', 'Demo', 'not a domain',
                                 'https://idp.demo-x.invalid', 1, 1, 1, 1, 'DEMO-ZAHTJEV-4') c $$), 'ZD422: invalid input',
  'a home organisation that is no domain: invalid input');
SELECT is((SELECT count(*) FROM identity.institution WHERE slug IN ('demo-x', 'demo-druga')), 0::bigint, 'invalid input created nothing');
SELECT is(pg_temp.events(), 1::bigint, 'and logged nothing');

-- Two people of the new institution (invented) and one of fak-a only.
INSERT INTO identity.user_account (id, institution_id, oidc_issuer, oidc_subject, hr_edu_person_unique_id)
VALUES ('00000000-0000-4000-8000-000000000e01', pg_temp.inst('demo-nova'), 'https://idp.demo-nova.invalid', 'sub-demo-prva', 'demo-prva@demo-nova.invalid'),
       ('00000000-0000-4000-8000-000000000e02', pg_temp.inst('demo-nova'), 'https://idp.demo-nova.invalid', 'sub-demo-druga', 'demo-druga@demo-nova.invalid');
INSERT INTO ref VALUES ('prva', '00000000-0000-4000-8000-000000000e01'), ('druga', '00000000-0000-4000-8000-000000000e02');

-- 5. The first administrator.
SELECT is(pg_temp.ask('lea', $$ SELECT a.appointed::text || ' ' || (a.user_id = {prva}::uuid)::text || ' ' || (a.operator_id = {lea}::uuid)::text
                                  FROM app.operator_appoint_first_admin('demo-nova', 'demo-prva@demo-nova.invalid', 'DEMO-ZAHTJEV-5') a $$),
  'true true true', 'the operator appoints the first administrator by the identifier');
SELECT is((SELECT count(*) FROM institution.institution_role
            WHERE institution_id = pg_temp.inst('demo-nova') AND user_id = pg_temp.id('prva') AND role = 'admin'
              AND confirmed_at IS NOT NULL AND confirmed_by IS NULL AND revoked_at IS NULL), 1::bigint,
  'one confirmed administrator role, confirmed by nobody');
SELECT is((SELECT e.kind || ' ' || e.request_ref || ' ' || coalesce(e.actor_id::text, 'NULL') || ' ' || (e.occurred_at = now())::text
             FROM audit.teacher_role_event e WHERE e.institution_id = pg_temp.inst('demo-nova') AND e.role = 'admin'),
  'confirmed DEMO-ZAHTJEV-5 NULL true', 'the trail has the confirmed row with the request and no actor');
SELECT is((SELECT e.user_id::text || ' ' || e.operator_id::text || ' ' || e.request_ref
             FROM audit.institution_onboarding_event e WHERE e.institution_id = pg_temp.inst('demo-nova') AND e.kind = 'admin_appointed'),
  pg_temp.id('prva')::text || ' ' || pg_temp.id('lea')::text || ' DEMO-ZAHTJEV-5', 'the log has the appointment with the person and the operator');
-- Again for the same person: nothing written.
SELECT is(pg_temp.ask('lea', $$ SELECT a.appointed::text || ' ' || coalesce(a.occurred_at::text, '-')
                                  FROM app.operator_appoint_first_admin('demo-nova', 'demo-prva@demo-nova.invalid', 'DEMO-ZAHTJEV-6') a $$),
  'false -', 'the same person again: appointed false');
SELECT is(pg_temp.events('admin_appointed'), 1::bigint, 'no second log row');
SELECT is((SELECT count(*) FROM audit.teacher_role_event WHERE institution_id = pg_temp.inst('demo-nova') AND role = 'admin'), 1::bigint,
  'no second trail row');
SELECT is((SELECT count(*) FROM institution.institution_role WHERE institution_id = pg_temp.inst('demo-nova') AND role = 'admin'), 1::bigint,
  'no second role row');
-- Another person while one is in office.
SELECT is(pg_temp.ask('lea', $$ SELECT a.appointed::text FROM app.operator_appoint_first_admin('demo-nova', 'demo-druga@demo-nova.invalid', 'DEMO-ZAHTJEV-7') a $$),
  'ZD409: conflict', 'another person while an administrator is in office: conflict');
SELECT is(pg_temp.events('admin_appointed'), 1::bigint, 'the conflict left no log row');
SELECT is((SELECT count(*) FROM institution.institution_role WHERE user_id = pg_temp.id('druga')), 0::bigint, 'nor a role row');
-- Unknown, foreign and malformed.
SELECT is(pg_temp.ask('lea', $$ SELECT a.appointed::text FROM app.operator_appoint_first_admin('demo-nema', 'demo-prva@demo-nova.invalid', 'DEMO-ZAHTJEV-7') a $$),
  'ZD404: not found', 'an unknown slug: not found');
SELECT is(pg_temp.ask('lea', $$ SELECT a.appointed::text FROM app.operator_appoint_first_admin('demo-nova', 'nema@demo-nova.invalid', 'DEMO-ZAHTJEV-7') a $$),
  'ZD404: not found', 'an unknown identifier: not found');
SELECT is(pg_temp.ask('lea', $$ SELECT a.appointed::text FROM app.operator_appoint_first_admin('demo-nova', 'boris@a.example', 'DEMO-ZAHTJEV-7') a $$),
  'ZD404: not found', 'an identifier that exists only in another institution: not found');
SELECT is(pg_temp.ask('lea', $$ SELECT a.appointed::text FROM app.operator_appoint_first_admin('fak-a', 'demo-druga@demo-nova.invalid', 'DEMO-ZAHTJEV-7') a $$),
  'ZD404: not found', 'and the other way round: not found');
SELECT is(pg_temp.ask('lea', $$ SELECT a.appointed::text FROM app.operator_appoint_first_admin('Demo Nova', 'demo-druga@demo-nova.invalid', 'DEMO-ZAHTJEV-7') a $$),
  'ZD422: invalid input', 'a malformed slug: invalid input');
SELECT is(pg_temp.ask('lea', $$ SELECT a.appointed::text FROM app.operator_appoint_first_admin('demo-nova', 'demo druga', 'DEMO-ZAHTJEV-7') a $$),
  'ZD422: invalid input', 'an identifier with a space: invalid input');
SELECT is(pg_temp.ask('lea', $$ SELECT a.appointed::text FROM app.operator_appoint_first_admin('demo-nova', NULL, 'DEMO-ZAHTJEV-7') a $$),
  'ZD422: invalid input', 'no identifier: invalid input');
SELECT is(pg_temp.ask('lea', $$ SELECT a.appointed::text FROM app.operator_appoint_first_admin('demo-nova', 'demo-druga@demo-nova.invalid', ' ') a $$),
  'ZD422: invalid input', 'a blank request reference: invalid input');
SELECT is(pg_temp.events('admin_appointed'), 1::bigint, 'none of them wrote a log row');

-- 6. The trail's policy: the owner cannot write an administrator's row alone.
-- The policy alone is under test here: the deferred checks wait for the end
-- again, so the role row the test writes directly does not stop the probe.
SET CONSTRAINTS ALL DEFERRED;
CREATE FUNCTION pg_temp.admin_row_as_owner(p_user uuid, p_ref text) RETURNS text
LANGUAGE plpgsql AS $$
DECLARE
  v_role uuid;
BEGIN
  INSERT INTO institution.institution_role (institution_id, user_id, role, confirmed_at)
  VALUES (pg_temp.inst('demo-nova'), p_user, 'admin', now()) RETURNING id INTO v_role;
  SET LOCAL ROLE ductus_identity;
  BEGIN
    INSERT INTO audit.teacher_role_event (institution_id, role_id, teacher_id, role, kind, actor_id, request_ref, occurred_at)
    VALUES (pg_temp.inst('demo-nova'), v_role, p_user, 'admin', 'confirmed', NULL, p_ref, now());
    RESET ROLE;
    RETURN 'written';
  EXCEPTION WHEN OTHERS THEN
    RESET ROLE;
    RETURN SQLSTATE;
  END;
END
$$;
-- The role row is made by the test's own role (superuser); only the trail row is the owner's.
SAVEPOINT owner_alone;
SELECT is(pg_temp.admin_row_as_owner(pg_temp.id('druga'), 'DEMO-ZAHTJEV-8'), '42501',
  'the owner cannot write an administrator''s trail row without the log row');
ROLLBACK TO SAVEPOINT owner_alone;
-- A log row of the same transaction for another person or another request is no cover.
SAVEPOINT owner_other;
INSERT INTO audit.institution_onboarding_event (institution_id, kind, operator_id, request_ref, user_id)
VALUES (pg_temp.inst('demo-nova'), 'admin_appointed', pg_temp.id('lea'), 'DEMO-ZAHTJEV-9', pg_temp.id('prva'));
SELECT is(pg_temp.admin_row_as_owner(pg_temp.id('druga'), 'DEMO-ZAHTJEV-9'), '42501',
  'a log row of another person does not admit it');
ROLLBACK TO SAVEPOINT owner_other;
SAVEPOINT owner_ref;
INSERT INTO audit.institution_onboarding_event (institution_id, kind, operator_id, request_ref, user_id)
VALUES (pg_temp.inst('demo-nova'), 'admin_appointed', pg_temp.id('lea'), 'DEMO-ZAHTJEV-9', pg_temp.id('druga'));
SELECT is(pg_temp.admin_row_as_owner(pg_temp.id('druga'), 'DEMO-ZAHTJEV-10'), '42501',
  'nor a log row under another request');
ROLLBACK TO SAVEPOINT owner_ref;
SAVEPOINT owner_match;
INSERT INTO audit.institution_onboarding_event (institution_id, kind, operator_id, request_ref, user_id)
VALUES (pg_temp.inst('demo-nova'), 'admin_appointed', pg_temp.id('lea'), 'DEMO-ZAHTJEV-9', pg_temp.id('druga'));
SELECT is(pg_temp.admin_row_as_owner(pg_temp.id('druga'), 'DEMO-ZAHTJEV-9'), 'written',
  'with the matching log row of the same transaction the owner''s row is admitted (the only way in)');
ROLLBACK TO SAVEPOINT owner_match;
-- A teacher row is still the owner's, as before.
SELECT lives_ok($$
  INSERT INTO institution.institution_role (institution_id, user_id, role, confirmed_by, confirmed_at)
  VALUES (pg_temp.inst('demo-nova'), '00000000-0000-4000-8000-000000000e02', 'teacher', '00000000-0000-4000-8000-000000000e01', now());
  SET LOCAL ROLE ductus_identity;
  INSERT INTO audit.teacher_role_event (institution_id, role_id, teacher_id, role, kind, actor_id, occurred_at)
  SELECT r.institution_id, r.id, r.user_id, 'teacher', 'confirmed', r.confirmed_by, now() FROM institution.institution_role r
   WHERE r.user_id = '00000000-0000-4000-8000-000000000e02' AND r.role = 'teacher';
  RESET ROLE $$, 'the owner still writes a teacher row of the trail');
RESET ROLE;
-- Only INSERT is widened: the policy does not admit an update or a delete of any row.
SELECT throws_ok($$ SET LOCAL ROLE ductus_identity; UPDATE audit.teacher_role_event SET kind = 'revoked' WHERE role = 'admin' $$,
  'ZD403', 'append-only row', 'the trail is still append-only');
RESET ROLE;

SET CONSTRAINTS ALL IMMEDIATE;
-- 7. Branding by slug.
SELECT is(pg_temp.ask('lea', $$ SELECT (b.operator_id = {lea}::uuid)::text
                                  FROM app.operator_put_institution_branding('demo-nova', 'DEMO-ZAHTJEV-11', 'DEMO',
                                       'Demo sveučilište', 'Demo university', NULL, NULL, NULL, NULL, NULL, NULL) b $$),
  'true', 'the operator puts the display mark of demo-nova');
SELECT is((SELECT b.short_label || ' ' || b.operator_request_ref || ' ' || coalesce(b.updated_by::text, '-')
             FROM institution.branding b WHERE b.institution_id = pg_temp.inst('demo-nova')),
  'DEMO DEMO-ZAHTJEV-11 -', 'the row keeps the request, not an administrator');
SELECT is(pg_temp.events('branding_set'), 1::bigint, 'one branding_set row in the log');
SELECT is(pg_temp.ask('lea', $$ SELECT count(*)::text FROM app.operator_put_institution_branding('demo-nova', 'DEMO-ZAHTJEV-12', 'DEMO',
                                       'Demo sveučilište', 'Demo university', NULL, NULL, NULL, NULL, NULL, NULL) $$),
  '1', 'the same mark again is accepted');
SELECT is(pg_temp.events('branding_set'), 2::bigint, 'and logged: every accepted write is');
SELECT is(pg_temp.ask('lea', $$ SELECT count(*)::text FROM app.operator_put_institution_branding('demo-nema', 'DEMO-ZAHTJEV-13', 'DEMO',
                                       NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL) $$),
  'ZD404: not found', 'an unknown slug: not found');
SELECT is(pg_temp.ask('lea', $$ SELECT count(*)::text FROM app.operator_put_institution_branding('demo-nova', ' ', 'DEMO',
                                       NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL) $$),
  'ZD422: invalid input', 'a blank request reference: invalid input');
SELECT is(pg_temp.events('branding_set'), 2::bigint, 'the refusals left no log row');

-- 8. The lists, for the operator only.
SELECT is(pg_temp.ask('lea', $$ SELECT string_agg(i.slug || ':' || i.administrators || ':' || i.branded || ':' || i.student_seats || ':' || i.admin_seats, ',' ORDER BY i.slug)
                                  FROM app.operator_institutions(1001) i WHERE i.slug LIKE 'demo-%' $$),
  'demo-nova:1:true:5:2', 'the institutions: slug, administrators, branding and seats');
SELECT is(pg_temp.ask('lea', $$ SELECT string_agg(i.slug, ',' ORDER BY i.slug) FROM app.operator_institutions(1001) i $$),
  'demo-nova,fak-a,fak-b', 'ordered by slug, all institutions');
SELECT is(pg_temp.ask('lea', 'SELECT count(*)::text FROM app.operator_institutions(1)'), '1', 'a limit of 1 shows one');
SELECT is(pg_temp.ask('lea', $$ SELECT count(*)::text FROM app.operator_institution_onboarding(1001) e WHERE e.slug = 'demo-nova' $$),
  '4', 'the operator''s log holds the four rows of demo-nova');
SELECT is(pg_temp.ask('lea', 'SELECT count(*)::text FROM app.operator_institution_onboarding(2)'), '2', 'a limit of 2 shows two');
SELECT is(pg_temp.ask('lea', format('SELECT count(*)::text FROM %s', c.call)), 'ZD422: invalid input', c.call || ': invalid input')
FROM (VALUES ('app.operator_institutions(0)'), ('app.operator_institutions(1002)'), ('app.operator_institutions(NULL)'),
             ('app.operator_institutions(-1)'),
             ('app.operator_institution_onboarding(0)'), ('app.operator_institution_onboarding(1002)'),
             ('app.operator_institution_onboarding(NULL)')) AS c (call);
SELECT is(pg_temp.ask('lea', format('SELECT count(*)::text FROM %s', c.call)), c.result, c.call || ' -> ' || c.result)
FROM (VALUES ('app.operator_institutions(1001)', '3'), ('app.operator_institution_onboarding(1001)', '4')) AS c (call, result);

-- 9. A confirmed administrator reads the log of the own institution, and only that.
-- Rows of fak-a and fak-b are made by the superuser of this test, as the RPCs would.
INSERT INTO audit.institution_onboarding_event (institution_id, kind, operator_id, request_ref, user_id, occurred_at)
VALUES (pg_temp.id('fak_a'), 'created', pg_temp.id('lea'), 'DEMO-A-1', NULL, now() - interval '3 days'),
       (pg_temp.id('fak_a'), 'admin_appointed', pg_temp.id('lea'), 'DEMO-A-2', pg_temp.id('iva'), now() - interval '2 days'),
       (pg_temp.id('fak_b'), 'created', pg_temp.id('lea'), 'DEMO-B-1', NULL, now() - interval '3 days'),
       (pg_temp.id('fak_b'), 'branding_set', pg_temp.id('lea'), 'DEMO-B-2', NULL, now() - interval '1 day');
SELECT is(pg_temp.ask('iva', $$ SELECT string_agg(e.request_ref || ':' || e.kind, ',' ORDER BY e.occurred_at DESC) FROM app.my_institution_onboarding(10) e $$),
  'DEMO-A-2:admin_appointed,DEMO-A-1:created', 'the administrator of fak-a reads the rows of fak-a, newest first');
SELECT is(pg_temp.ask('iva', $$ SELECT count(*)::text FROM app.my_institution_onboarding(10) e WHERE e.request_ref LIKE 'DEMO-B-%' $$),
  '0', 'and none of fak-b');
SELECT is(pg_temp.ask('iva', $$ SELECT (e.user_id = {iva}::uuid)::text FROM app.my_institution_onboarding(10) e WHERE e.kind = 'admin_appointed' $$),
  'true', 'the appointment names the person');
SELECT is(pg_temp.ask('lea', $$ SELECT string_agg(e.request_ref, ',' ORDER BY e.occurred_at DESC) FROM app.my_institution_onboarding(10) e $$),
  'DEMO-B-2,DEMO-B-1', 'the administrator of fak-b reads the rows of fak-b only');
SELECT is(pg_temp.ask('iva', 'SELECT count(*)::text FROM app.my_institution_onboarding(1)'), '1', 'a limit of 1 shows one');
SELECT is(pg_temp.ask('iva', format('SELECT count(*)::text FROM app.my_institution_onboarding(%s)', l.lim)), 'ZD422: invalid input',
  format('a limit of %s: invalid input', l.lim))
FROM (VALUES ('0'), ('1002'), ('NULL')) AS l (lim);
SELECT is(pg_temp.ask(a.actor, 'SELECT count(*)::text FROM app.my_institution_onboarding(10)'), 'ZD403: not allowed',
  a.actor || ' is no administrator: forbidden')
FROM (VALUES ('vesna'), ('marko'), ('petra'), ('ana'), ('tomo'), ('boris'), ('nina')) AS a (actor);
SELECT is(pg_temp.ask(a.actor, 'SELECT count(*)::text FROM app.my_institution_onboarding(10)'), 'ZD401: not authenticated',
  a.actor || ' has no live session: unauthenticated')
FROM (VALUES ('anon'), ('closed'), ('expired'), ('unknown')) AS a (actor);
-- A revoked administrator reads nothing (the last-administrator check waits
-- for the end, which this test never reaches).
SET CONSTRAINTS ALL DEFERRED;
UPDATE institution.institution_role SET revoked_at = now() WHERE user_id = pg_temp.id('iva') AND role = 'admin';
SELECT is(pg_temp.ask('iva', 'SELECT count(*)::text FROM app.my_institution_onboarding(10)'), 'ZD403: not allowed', 'a revoked administrator reads nothing');

-- 10. The log is append-only, for the owner too.
SELECT throws_ok($$ SET LOCAL ROLE ductus_identity; UPDATE audit.institution_onboarding_event SET kind = 'created' $$,
  'ZD403', 'append-only row', 'the log does not change');
RESET ROLE;
SELECT throws_ok($$ SET LOCAL ROLE ductus_identity; DELETE FROM audit.institution_onboarding_event $$,
  'ZD403', 'append-only row', 'nothing is deleted from the log');
RESET ROLE;
SELECT throws_ok($$ SET LOCAL ROLE ductus_identity; TRUNCATE audit.institution_onboarding_event $$,
  'ZD403', 'append-only row', 'nor is it emptied');
RESET ROLE;
SELECT throws_ok($$ INSERT INTO audit.institution_onboarding_event (institution_id, kind, operator_id, request_ref)
                    VALUES (pg_temp.id('fak_a'), 'revoked', pg_temp.id('lea'), 'DEMO-A-3') $$,
  '23514', NULL, 'a kind outside the three never reaches the log');
SELECT throws_ok($$ INSERT INTO audit.institution_onboarding_event (institution_id, kind, operator_id, request_ref)
                    VALUES (pg_temp.id('fak_a'), 'admin_appointed', pg_temp.id('lea'), 'DEMO-A-3') $$,
  '23514', NULL, 'an appointment without a person never reaches the log');
SELECT throws_ok($$ INSERT INTO audit.institution_onboarding_event (institution_id, kind, operator_id, request_ref, user_id)
                    VALUES (pg_temp.id('fak_a'), 'created', pg_temp.id('lea'), 'DEMO-A-3', pg_temp.id('iva')) $$,
  '23514', NULL, 'nor another kind with one');

-- 11. ARH-B5: one domain function, two entries. The session route writes
-- source 'ops', the internal route (ductus_auth, on behalf of a named
-- operator) 'aps'; only a creation may come from 'aps'.
SELECT is((SELECT string_agg(DISTINCT e.source, ',') FROM audit.institution_onboarding_event e),
  'ops', 'every row written through /api/v1/ops has source ops');
SELECT throws_ok($$ INSERT INTO audit.institution_onboarding_event (institution_id, kind, operator_id, request_ref, source)
                    VALUES (pg_temp.id('fak_a'), 'created', pg_temp.id('lea'), 'DEMO-A-4', 'srv') $$,
  '23514', NULL, 'a source outside ops and aps never reaches the log');
SELECT throws_ok($$ INSERT INTO audit.institution_onboarding_event (institution_id, kind, operator_id, request_ref, user_id, source)
                    VALUES (pg_temp.id('fak_a'), 'admin_appointed', pg_temp.id('lea'), 'DEMO-A-4', pg_temp.id('iva'), 'aps') $$,
  '23514', NULL, 'the internal route only creates');
SELECT is(pg_temp.ask_as('ductus_auth', 'anon', $$SELECT a.outcome FROM identity.aps_create_institution({lea}::uuid, 'demo-aps', 'Demo APS ustanova', 'demo-aps.invalid', 'https://idp.demo-aps.invalid', 3, 3, 1, 1, 'DEMO-APS-1') a$$),
  'created', 'the internal route creates for the operator in force');
SELECT is(pg_temp.ask_as('ductus_auth', 'anon', $$SELECT a.outcome FROM identity.aps_create_institution({lea}::uuid, 'demo-aps', 'Demo APS ustanova', 'demo-aps.invalid', 'https://idp.demo-aps.invalid', 3, 3, 1, 1, 'DEMO-APS-2') a$$),
  'existing', 'the same call again: existing');
SELECT is(pg_temp.ask_as('ductus_auth', 'anon', $$SELECT a.outcome FROM identity.aps_create_institution({lea}::uuid, 'demo-aps-2', 'Demo APS ustanova', 'demo-aps-2.invalid', 'https://idp.demo-aps-2.invalid', 3, 3, 1, 1, E'DEMO\u202eAPS') a$$),
  'invalid_request', 'a request reference the log refuses is the outcome invalid_request');
-- The cause of a refusal travels in DETAIL, for the server's record only.
CREATE FUNCTION pg_temp.refusal_cause(p_subject uuid) RETURNS text
LANGUAGE plpgsql AS $$
DECLARE
  v_detail text;
BEGIN
  SET LOCAL ROLE ductus_auth;
  BEGIN
    PERFORM identity.aps_create_institution(p_subject, 'demo-aps-3', 'Demo APS ustanova',
      'demo-aps-3.invalid', 'https://idp.demo-aps-3.invalid', 3, 3, 1, 1, 'DEMO-APS-3');
    v_detail := 'accepted';
  EXCEPTION WHEN SQLSTATE 'ZD403' THEN
    GET STACKED DIAGNOSTICS v_detail = PG_EXCEPTION_DETAIL;
  END;
  RESET ROLE;
  RETURN v_detail;
END
$$;
SELECT is(pg_temp.ask_as('ductus_auth', 'anon', $$SELECT a.outcome FROM identity.aps_create_institution({iva}::uuid, 'demo-aps-3', 'Demo APS ustanova', 'demo-aps-3.invalid', 'https://idp.demo-aps-3.invalid', 3, 3, 1, 1, 'DEMO-APS-3') a$$),
  'ZD403: forbidden', 'a person who is no operator creates nothing');
SELECT is(pg_temp.refusal_cause(pg_temp.id('iva')), 'not_operator', 'the cause: no operator');
SELECT is(pg_temp.ask_as('ductus_auth', 'anon', $$SELECT a.outcome FROM identity.aps_create_institution(NULL::uuid, 'demo-aps-3', 'Demo APS ustanova', 'demo-aps-3.invalid', 'https://idp.demo-aps-3.invalid', 3, 3, 1, 1, 'DEMO-APS-3') a$$),
  'ZD403: forbidden', 'nor does a missing operator');
SELECT is(pg_temp.refusal_cause(NULL), 'no_account', 'the cause: no account');
UPDATE identity.platform_operator SET revoked_at = now() WHERE user_id = pg_temp.id('lea');
SELECT is(pg_temp.ask_as('ductus_auth', 'anon', $$SELECT a.outcome FROM identity.aps_create_institution({lea}::uuid, 'demo-aps-3', 'Demo APS ustanova', 'demo-aps-3.invalid', 'https://idp.demo-aps-3.invalid', 3, 3, 1, 1, 'DEMO-APS-3') a$$),
  'ZD403: forbidden', 'nor does a revoked operator');
SELECT is(pg_temp.refusal_cause(pg_temp.id('lea')), 'not_operator', 'the cause: no operator in force');
UPDATE identity.platform_operator SET revoked_at = NULL WHERE user_id = pg_temp.id('lea');
-- platform_operator has no foreign key: the row in force outlives the account.
INSERT INTO identity.user_account (id, institution_id, oidc_issuer, oidc_subject, hr_edu_person_unique_id)
SELECT '00000000-0000-4000-8000-00000000d345', u.institution_id, u.oidc_issuer, 'demo-deleted-operator', 'demo-deleted-operator'
  FROM identity.user_account u WHERE u.id = pg_temp.id('lea');
INSERT INTO identity.platform_operator (user_id, institution_id)
SELECT u.id, u.institution_id FROM identity.user_account u WHERE u.id = '00000000-0000-4000-8000-00000000d345';
SELECT is(pg_temp.ask_as('ductus_auth', 'anon', $$SELECT a.outcome FROM identity.aps_create_institution('00000000-0000-4000-8000-00000000d345'::uuid, 'demo-aps', 'Demo APS ustanova', 'demo-aps.invalid', 'https://idp.demo-aps.invalid', 3, 3, 1, 1, 'DEMO-APS-3') a$$),
  'existing', 'an operator whose account exists is accepted');
DELETE FROM identity.user_account WHERE id = '00000000-0000-4000-8000-00000000d345';
SELECT is((SELECT count(*) FROM identity.platform_operator o
            WHERE o.user_id = '00000000-0000-4000-8000-00000000d345' AND o.revoked_at IS NULL), 1::bigint,
  'the operator row of the deleted account is still in force');
SELECT is(pg_temp.ask_as('ductus_auth', 'anon', $$SELECT a.outcome FROM identity.aps_create_institution('00000000-0000-4000-8000-00000000d345'::uuid, 'demo-aps-3', 'Demo APS ustanova', 'demo-aps-3.invalid', 'https://idp.demo-aps-3.invalid', 3, 3, 1, 1, 'DEMO-APS-3') a$$),
  'ZD403: forbidden', 'nor does an operator whose account was deleted');
SELECT is(pg_temp.refusal_cause('00000000-0000-4000-8000-00000000d345'), 'no_account', 'the cause: the account is gone');
-- The predicate of the sign-in code (427): never an application administrator.
INSERT INTO identity.app_admin (user_id, institution_id)
SELECT u.id, u.institution_id FROM identity.user_account u WHERE u.id = pg_temp.id('lea');
SELECT is(pg_temp.ask_as('ductus_auth', 'anon', $$SELECT a.outcome FROM identity.aps_create_institution({lea}::uuid, 'demo-aps-3', 'Demo APS ustanova', 'demo-aps-3.invalid', 'https://idp.demo-aps-3.invalid', 3, 3, 1, 1, 'DEMO-APS-3') a$$),
  'ZD403: forbidden', 'nor does an operator who is also an application administrator');
SELECT is(pg_temp.refusal_cause(pg_temp.id('lea')), 'application_admin', 'the cause: also an application administrator');
UPDATE identity.app_admin SET revoked_at = now() WHERE user_id = pg_temp.id('lea');
SELECT is(pg_temp.ask_as('ductus_auth', 'anon', $$SELECT a.outcome FROM identity.aps_create_institution({lea}::uuid, 'demo-aps', 'Demo APS ustanova', 'demo-aps.invalid', 'https://idp.demo-aps.invalid', 3, 3, 1, 1, 'DEMO-APS-3') a$$),
  'existing', 'once that role is revoked the operator is accepted again');
SELECT is((SELECT e.source || ' ' || e.request_ref || ' ' || (e.operator_id = pg_temp.id('lea'))::text
             FROM audit.institution_onboarding_event e WHERE e.institution_id = pg_temp.inst('demo-aps')),
  'aps DEMO-APS-1 true', 'one log row of the internal creation, with its source, request and operator');
SELECT is((SELECT count(*) FROM identity.institution WHERE slug IN ('demo-aps-2', 'demo-aps-3')), 0::bigint,
  'the refused internal calls created nothing');
SELECT is(pg_temp.ask('lea', $$ SELECT count(*)::text FROM app.operator_institution_onboarding(100) o
                                 WHERE o.request_ref = 'DEMO-APS-1' $$),
  '1', 'the operator reads the internal creation in the same log');
SELECT is(pg_get_function_result('app.operator_institution_onboarding(integer)'::regprocedure),
  'TABLE(event_id uuid, kind text, slug text, operator_id uuid, request_ref text, user_id uuid, occurred_at timestamp with time zone)',
  'and the log returns the fields it had: the source stays in the audit table');
SELECT ok(NOT has_function_privilege('ductus_auth',
            'identity.provision_institution(text,text,text,text,integer,integer,integer,integer)', 'EXECUTE')
          AND NOT has_function_privilege('ductus_auth',
            'identity.create_institution(uuid,text,text,text,text,integer,integer,integer,integer,text,text)', 'EXECUTE')
          AND has_function_privilege('ductus_auth',
            'identity.aps_create_institution(uuid,text,text,text,text,integer,integer,integer,integer,text)', 'EXECUTE'),
  'ductus_auth reaches the register only through the internal entry');

SELECT * FROM finish();
ROLLBACK;
