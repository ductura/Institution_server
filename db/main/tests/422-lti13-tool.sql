-- LTI13-SRV: the LTI 1.3 tool (20261226260000). A launch is kept in three steps without
-- a session (the attempt, its single take, what the verified token said) and claimed once
-- by the account that signed in through AAI@EduHr (D-09), and only when the token names that
-- account's own AAI@EduHr identity: the launch itself opens nothing.
-- A teacher of the assignment links a resource link, answers a Deep Linking request once,
-- sends a score of an open student of the course (the audit event keeps no score, PG-10)
-- and reads the membership list; anyone else is refused, and the relation decides, never
-- the role the platform claims (C-23). All people are the invented ones of the fixture.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/institution.inc
SELECT no_plan();

-- A 32-byte hash as a bytea literal, from a small number.
CREATE FUNCTION pg_temp.h(p_n integer) RETURNS text
LANGUAGE sql IMMUTABLE AS $$ SELECT format('%L::bytea', '\x' || lpad(to_hex(p_n), 64, '0')) $$;

CREATE FUNCTION pg_temp.put(p_actor text, p_state integer, p_issuer text, p_target text) RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    $q$ SELECT app.lti_attempt_put(%s, %L, %L, 'client-1', %L)::text $q$,
    pg_temp.h(p_state), repeat('n', 43), p_issuer, p_target));
$$;

CREATE FUNCTION pg_temp.take(p_state integer) RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask('anon', format(
    $q$ SELECT coalesce((SELECT issuer || '|' || client_id || '|' || nonce FROM app.lti_attempt_take(%s)), 'none') $q$,
    pg_temp.h(p_state)));
$$;

-- The AAI@EduHr identity the token names: by default the fixture's own of the person whose
-- sub-<name> it is (none for another sub); NULL names none.
CREATE FUNCTION pg_temp.claims(p_type text, p_sub text, p_role text, p_aai text DEFAULT '-') RETURNS jsonb
LANGUAGE sql STABLE AS $$
  SELECT jsonb_build_object(
    'messageType', p_type, 'deploymentId', 'dep-1', 'platformUserId', p_sub,
    'platformAaiId', CASE WHEN p_aai IS DISTINCT FROM '-' THEN p_aai
                          ELSE (SELECT u.hr_edu_person_unique_id FROM identity.user_account u WHERE u.oidc_subject = p_sub) END,
    'ltiRole', p_role,
    'contextId', 'ctx-1', 'contextTitle', 'Kolegij 1',
    'resourceLinkId', CASE WHEN p_type = 'resource_link' THEN 'rl-1' END,
    'deepLinkReturnUrl', CASE WHEN p_type = 'deep_linking' THEN 'https://lms.invalid/deep/return' END,
    'deepLinkData', NULL,
    'lineitemUrl', 'https://lms.invalid/lineitems/1', 'membershipsUrl', 'https://lms.invalid/memberships/1');
$$;

CREATE FUNCTION pg_temp.rec(p_state integer, p_handle integer, p_claims jsonb) RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask('anon', format(
    $q$ SELECT app.lti_launch_record(%s, %s, %L::jsonb)::text $q$,
    pg_temp.h(p_state), pg_temp.h(p_handle), p_claims));
$$;

-- A launch from the attempt to the record, in one go.
CREATE FUNCTION pg_temp.launch(p_n integer, p_type text, p_sub text, p_role text,
  p_target text DEFAULT 'https://tool.invalid/aplikacija/lti', p_aai text DEFAULT '-')
RETURNS text
LANGUAGE sql AS $$
  SELECT CASE WHEN pg_temp.put('anon', p_n, 'https://lms.invalid', p_target) !~ '^\d{4}-' THEN 'not kept'
              WHEN pg_temp.take(p_n) = 'none' THEN 'not taken'
              ELSE nullif(pg_temp.rec(p_n, 1000 + p_n, pg_temp.claims(p_type, p_sub, p_role, p_aai)), '') END;
$$;

CREATE FUNCTION pg_temp.claim(p_actor text, p_handle integer) RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format($q$ SELECT app.lti_launch_claim(%s)::text $q$, pg_temp.h(p_handle)));
$$;

CREATE FUNCTION pg_temp.launch_id(p_handle integer) RETURNS text
LANGUAGE sql AS $$
  SELECT id::text FROM institution.lti_launch WHERE handle_sha256 = decode(lpad(to_hex(p_handle), 64, '0'), 'hex')
$$;

CREATE FUNCTION pg_temp.link(p_actor text, p_handle integer, p_assignment text) RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format($q$ SELECT app.lti_link_resource(%L, %s)::text $q$,
    pg_temp.launch_id(p_handle), p_assignment));
$$;

CREATE FUNCTION pg_temp.deep(p_actor text, p_handle integer, p_assignment text) RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format($q$ SELECT app.lti_deep_link_target(%L, %s)::text $q$,
    pg_temp.launch_id(p_handle), p_assignment));
$$;

CREATE FUNCTION pg_temp.score(p_actor text, p_assignment text, p_student text) RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format($q$ SELECT app.lti_score_begin(%s, %s)::text $q$, p_assignment, p_student));
$$;

CREATE FUNCTION pg_temp.outcome(p_actor text, p_event uuid, p_outcome text) RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format($q$ SELECT app.lti_score_outcome(%L, %L)::text $q$, p_event, p_outcome));
$$;

CREATE FUNCTION pg_temp.members(p_actor text, p_assignment text) RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format($q$ SELECT coalesce(app.lti_members_target(%s)::text, 'none') $q$, p_assignment));
$$;

CREATE FUNCTION pg_temp.events() RETURNS bigint LANGUAGE sql AS $$ SELECT count(*) FROM audit.lti_score_event $$;

-- Storage: forced RLS under the identity role, no runtime grant, only the entry points callable.
SELECT ok(relrowsecurity AND relforcerowsecurity AND relowner = 'ductus_identity'::regrole,
          t || ' has forced RLS under the identity role')
  FROM unnest(ARRAY['institution.lti_launch', 'institution.lti_account_link', 'institution.lti_resource_link',
                    'audit.lti_score_event']) t
  JOIN pg_class c ON c.oid = t::regclass;
SELECT is_empty(
  $$ SELECT r || ':' || t || ':' || p
       FROM unnest(ARRAY['ductus_app', 'ductus_worker', 'ductus_retention', 'ductus_auth', 'ductus_evidence',
                         'ductus_test_stranger']) r
       CROSS JOIN unnest(ARRAY['institution.lti_launch', 'institution.lti_account_link',
                               'institution.lti_resource_link', 'audit.lti_score_event']) t
       CROSS JOIN unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER']) p
      WHERE has_table_privilege(r, t, p) $$,
  'runtime roles cannot read or modify the tables directly');
SELECT bag_eq(
  $$ SELECT r || ':' || f
       FROM unnest(ARRAY['ductus_app', 'ductus_worker', 'ductus_retention', 'ductus_auth', 'ductus_evidence',
                         'ductus_test_stranger']) r
       CROSS JOIN unnest(ARRAY['app.lti_attempt_put(bytea,text,text,text,text)', 'app.lti_attempt_take(bytea)',
         'app.lti_launch_record(bytea,bytea,jsonb)', 'app.lti_launch_claim(bytea)', 'app.lti_link_resource(uuid,uuid)',
         'app.lti_deep_link_target(uuid,uuid)', 'app.lti_score_begin(uuid,uuid)', 'app.lti_score_outcome(uuid,text)',
         'app.lti_members_target(uuid)', 'app.lti_score_begin_with_key(uuid,uuid,uuid,integer,integer,text)',
         'app.require_lti_score_sender(uuid,uuid)', 'app.write_lti_score_attempt(uuid,uuid)',
         'audit.refuse_lti_score_event_change()',
         'institution.lti_teacher_launch(uuid,text)', 'institution.lti_attempt_lifetime()',
         'institution.lti_claim_window()', 'institution.lti_teacher_window()',
         'institution.refuse_lti_launch_change()', 'institution.refuse_lti_account_link_change()']) f
      WHERE has_function_privilege(r, f, 'EXECUTE') $$,
  $$ VALUES ('ductus_app:app.lti_attempt_put(bytea,text,text,text,text)'), ('ductus_app:app.lti_attempt_take(bytea)'),
            ('ductus_app:app.lti_launch_record(bytea,bytea,jsonb)'), ('ductus_app:app.lti_launch_claim(bytea)'),
            ('ductus_app:app.lti_link_resource(uuid,uuid)'), ('ductus_app:app.lti_deep_link_target(uuid,uuid)'),
            ('ductus_app:app.lti_score_begin(uuid,uuid)'), ('ductus_app:app.lti_score_outcome(uuid,text)'),
            ('ductus_app:app.lti_score_begin_with_key(uuid,uuid,uuid,integer,integer,text)'),
            ('ductus_app:app.lti_members_target(uuid)') $$,
  'only the application role calls the entry points; the helpers are closed');
SELECT is(
  (SELECT array_agg(attname::text ORDER BY attnum) FROM pg_attribute
    WHERE attrelid = 'audit.lti_score_event'::regclass AND attnum > 0 AND NOT attisdropped),
  ARRAY['id', 'institution_id', 'assignment_id', 'student_id', 'actor_id', 'issuer', 'client_id', 'occurred_at',
        'outcome', 'decided_at', 'attempt_id'],
  'the audit event has exactly the expected columns: no score');
SELECT is_empty(
  $$ SELECT table_name || '.' || column_name FROM information_schema.columns
      WHERE table_schema = 'institution' AND table_name LIKE 'lti\_%'
        AND (column_name ILIKE '%score%' OR column_name ILIKE '%grade%' OR column_name ILIKE '%token%'
             OR column_name = 'state' OR column_name = 'handle') $$,
  'no column holds a score, a token or a raw state or handle');

-- The attempt: kept without a session, taken once.
SELECT matches(pg_temp.put('anon', 1, 'https://lms.invalid', 'https://tool.invalid/aplikacija/lti'),
  '^\d{4}-', 'the attempt is kept without a session and answers its expiry');
SELECT is((SELECT expires_at - created_at FROM institution.lti_launch
            WHERE state_sha256 = decode(lpad(to_hex(1), 64, '0'), 'hex')), interval '5 minutes',
  'an attempt lives five minutes');
SELECT is(pg_temp.take(1), 'https://lms.invalid|client-1|' || repeat('n', 43), 'the attempt is taken once');
SELECT is(pg_temp.take(1), 'none', 'a second take finds nothing');
SELECT is(pg_temp.take(999), 'none', 'an unknown state finds nothing');
INSERT INTO institution.lti_launch (state_sha256, nonce, issuer, client_id, target_link_uri,
                                    created_at, expires_at)
VALUES (decode(lpad(to_hex(2), 64, '0'), 'hex'), repeat('n', 43), 'https://lms.invalid',
        'client-1', 'https://tool.invalid/x', now() - interval '10 minutes', now() - interval '5 minutes');
SELECT is(pg_temp.take(2), 'none', 'an expired attempt is not taken');
SELECT is(pg_temp.put('anon', 3, '', 'https://tool.invalid/x'), 'ZD422: invalid input', 'an empty issuer is refused');
SELECT is(pg_temp.ask('anon', format($q$ SELECT app.lti_attempt_put(%s, 'short', 'i', 'c', 't')::text $q$,
    pg_temp.h(5))), 'ZD422: invalid input', 'a malformed nonce is refused');
SELECT is(pg_temp.put('anon', 1, 'https://lms.invalid', 'https://tool.invalid/x'), '23505: duplicate key value violates unique constraint "lti_launch_state_sha256_key"',
  'a state is kept once');

-- The record: only for a taken attempt, once, exactly the expected claims.
SELECT is(pg_temp.rec(1, 1001, pg_temp.claims('resource_link', 'sub-ana', 'student')), '',
  'what the verified token said is recorded without a session');
SELECT is(pg_temp.rec(1, 1099, pg_temp.claims('resource_link', 'sub-ana', 'student')), 'ZD404: not found',
  'a launch is recorded once');
SELECT pg_temp.put('anon', 6, 'https://lms.invalid', 'https://tool.invalid/x');
SELECT is(pg_temp.rec(6, 1006, pg_temp.claims('resource_link', 'sub-x', 'student')), 'ZD404: not found',
  'an attempt not yet taken is not recorded');
SELECT pg_temp.take(6);
SELECT is(pg_temp.rec(6, 1006, pg_temp.claims('resource_link', 'sub-x', 'student') - 'contextTitle'), 'ZD422: invalid input',
  'a missing claim is refused');
SELECT is(pg_temp.rec(6, 1006, pg_temp.claims('resource_link', 'sub-x', 'student') || '{"extra": "x"}'), 'ZD422: invalid input',
  'an extra claim is refused');
SELECT is(pg_temp.rec(6, 1006, pg_temp.claims('resource_link', 'sub-x', 'admin')), 'ZD422: invalid input',
  'a role outside the closed list is refused');
SELECT is(pg_temp.rec(6, 1006, pg_temp.claims('resource_link', 'sub-x', 'student') || '{"lineitemUrl": "http://lms.invalid/l"}'),
  'ZD422: invalid input', 'a service endpoint that is not https is refused');
SELECT is(pg_temp.rec(6, 1006, pg_temp.claims('resource_link', 'sub-x', 'student') || '{"resourceLinkId": null}'),
  'ZD422: invalid input', 'a resource link launch without its link is refused');

-- The claim: only with a session, at the own institution, by one account.
SELECT matches(pg_temp.claim(actor, 1001), '^ZD401', actor || ' has no session')
  FROM (VALUES ('anon'), ('unknown'), ('expired'), ('closed')) AS a(actor);
SELECT pg_temp.launch(9, 'resource_link', 'sub-tomo', 'student');
SELECT is((SELECT r ->> 'institutionSlug' || '|' || (r ->> 'issuer') || '|' || (r ->> 'clientId')
             FROM (SELECT pg_temp.ask('tomo', format($q$ SELECT app.lti_launch_claim(%s)::text $q$, pg_temp.h(1009)))::jsonb AS r) x),
  'fak-b|https://lms.invalid|client-1',
  'a claim names the registration and the claimer''s institution, for the server to hold them together');
-- The server rolls such a claim back; here the claim of Tomo is undone by hand.
ALTER TABLE institution.lti_launch DISABLE TRIGGER lti_launch_fixed;
ALTER TABLE institution.lti_account_link DISABLE TRIGGER lti_account_link_fixed;
UPDATE institution.lti_launch SET claimed_by = NULL, claimed_at = NULL, institution_id = NULL
 WHERE handle_sha256 = decode(lpad(to_hex(1009), 64, '0'), 'hex');
DELETE FROM institution.lti_account_link WHERE user_id = pg_temp.id('tomo');
ALTER TABLE institution.lti_account_link ENABLE TRIGGER lti_account_link_fixed;
ALTER TABLE institution.lti_launch ENABLE TRIGGER lti_launch_fixed;
SELECT is(pg_temp.claim('ana', 1999), 'ZD404: not found', 'an unknown handle finds nothing');
-- The same person on both sides: a launch naming Boris is not Nina's to claim, and a token
-- that names nobody is never claimed.
SELECT pg_temp.launch(13, 'resource_link', 'sub-boris', 'student');
SELECT is(pg_temp.claim('nina', 1013), 'ZD409: conflict', 'a launch that names another AAI@EduHr person is refused');
SELECT is((SELECT count(*) FROM institution.lti_account_link WHERE platform_user_id = 'sub-boris' OR user_id = pg_temp.id('nina')),
  0::bigint, 'and nothing is linked');
SELECT is((SELECT claimed_by FROM institution.lti_launch WHERE handle_sha256 = decode(lpad(to_hex(1013), 64, '0'), 'hex')),
  NULL, 'and nothing is claimed');
SELECT pg_temp.launch(14, 'resource_link', 'sub-nina', 'student', 'https://tool.invalid/aplikacija/lti', NULL);
SELECT is(pg_temp.claim('nina', 1014), 'ZD409: conflict', 'a launch that names no AAI@EduHr person is refused');
SELECT pg_temp.launch(15, 'resource_link', 'sub-nina', 'student', 'https://tool.invalid/aplikacija/lti', 'NINA@Fak-A.Example');
SELECT is((pg_temp.claim('nina', 1015)::jsonb) ->> 'launchId', pg_temp.launch_id(1015),
  'the identity is compared without regard to letter case');
SELECT is(pg_temp.claim('ana', 1015), 'ZD404: not found', 'and the claimed launch is the claimer''s alone');
SELECT is((pg_temp.claim('ana', 1001)::jsonb) - 'launchId' - 'issuer' - 'clientId',
  '{"ltiRole": "student", "messageType": "resource_link", "contextTitle": "Kolegij 1", "assignmentId": null, "suggestedAssignmentId": null, "institutionSlug": "fak-a"}'::jsonb,
  'Ana claims the launch; the resource link is not linked yet');
SELECT is((pg_temp.claim('ana', 1001)::jsonb) ->> 'launchId', pg_temp.launch_id(1001),
  'claiming again as the same account answers the same launch');
SELECT is(pg_temp.claim('dora', 1001), 'ZD404: not found', 'a launch claimed by another account finds nothing');
SELECT is((SELECT count(*) FROM institution.lti_account_link WHERE platform_user_id = 'sub-ana'
            AND user_id = pg_temp.id('ana') AND issuer = 'https://lms.invalid'), 1::bigint,
  'the platform user id is linked to the account that claimed');
SELECT is(pg_temp.launch(10, 'resource_link', 'sub-ana', 'student', 'https://tool.invalid/aplikacija/lti', 'dora@fak-a.example'),
  NULL, 'a second launch with the same platform user id, naming Dora');
SELECT is(pg_temp.claim('dora', 1010), 'ZD409: conflict', 'a platform user id linked to another account is a conflict');
SELECT pg_temp.launch(11, 'resource_link', 'sub-ana-2', 'student', 'https://tool.invalid/aplikacija/lti', 'ana@fak-a.example');
SELECT is(pg_temp.claim('ana', 1011), 'ZD409: conflict', 'an account linked to another user id of the issuer is a conflict');
INSERT INTO institution.lti_launch (state_sha256, nonce, issuer, client_id, target_link_uri, created_at,
  expires_at, taken_at, handle_sha256, verified_at, message_type, deployment_id, platform_user_id, lti_role, resource_link_id)
VALUES (decode(lpad(to_hex(12), 64, '0'), 'hex'), repeat('n', 43), 'https://lms.invalid', 'client-1',
  'https://tool.invalid/x', now() - interval '20 minutes', now() - interval '15 minutes', now() - interval '19 minutes',
  decode(lpad(to_hex(1012), 64, '0'), 'hex'), now() - interval '19 minutes', 'resource_link', 'dep-1', 'sub-dora', 'student', 'rl-1');
SELECT is(pg_temp.claim('dora', 1012), 'ZD404: not found', 'a launch verified more than ten minutes ago is not claimed');

-- The teacher: suggestion, link, relink.
SELECT pg_temp.launch(20, 'resource_link', 'sub-vesna', 'teacher', 'https://tool.invalid/aplikacija/lti?assignment=' || pg_temp.id('z1'));
SELECT is((pg_temp.claim('vesna', 1020)::jsonb) ->> 'suggestedAssignmentId', pg_temp.id('z1')::text,
  'a teacher of the named assignment gets it suggested');
SELECT pg_temp.launch(21, 'resource_link', 'sub-marko', 'teacher', 'https://tool.invalid/aplikacija/lti?assignment=' || pg_temp.id('z1'));
SELECT is((pg_temp.claim('marko', 1021)::jsonb) -> 'suggestedAssignmentId', 'null'::jsonb,
  'a teacher of another course gets no suggestion');
SELECT is(pg_temp.link('ana', 1001, '{z1}'), 'ZD404: not found', 'a student launch links nothing');
SELECT is(pg_temp.link('marko', 1020, '{z1}'), 'ZD404: not found', 'another teacher''s launch links nothing');
SELECT is(pg_temp.link('marko', 1021, '{z1}'), 'ZD404: not found', 'an assignment the caller does not teach is not linked');
SELECT is(pg_temp.link('vesna', 1020, '{z3}'), 'ZD404: not found', 'an assignment of another institution is not linked');
SELECT is(pg_temp.link('vesna', 1020, '{z1}')::jsonb,
  jsonb_build_object('assignmentId', pg_temp.id('z1'), 'scores', true, 'members', true),
  'the teacher of the assignment links the resource link');
SELECT is(pg_temp.link('marko', 1021, '{z2}'), 'ZD409: conflict',
  'a link to another teacher''s assignment is not rewritten');
SELECT is((SELECT assignment_id FROM institution.lti_resource_link WHERE resource_link_id = 'rl-1'), pg_temp.id('z1'),
  'the link still names the first assignment');
SELECT pg_temp.launch(22, 'resource_link', 'sub-dora', 'student');
SELECT is((pg_temp.claim('dora', 1022)::jsonb) ->> 'assignmentId', pg_temp.id('z1')::text,
  'a student of the course is led to the linked assignment');
SELECT pg_temp.launch(23, 'resource_link', 'sub-boris', 'student');
SELECT is((pg_temp.claim('boris', 1023)::jsonb) -> 'assignmentId', 'null'::jsonb,
  'an account without a relation to the assignment is not told about it');

-- Deep Linking: once, by a teacher of the assignment.
SELECT pg_temp.launch(30, 'deep_linking', 'sub-vesna', 'teacher');
SELECT pg_temp.claim('vesna', 1030);
SELECT is(pg_temp.deep('vesna', 1020, '{z1}'), 'ZD404: not found', 'a resource link launch answers no Deep Linking request');
SELECT is(pg_temp.deep('vesna', 1030, '{z2}'), 'ZD404: not found', 'another teacher''s assignment is not offered');
SELECT is((pg_temp.deep('vesna', 1030, '{z1}')::jsonb) - 'title',
  '{"data": null, "issuer": "https://lms.invalid", "clientId": "client-1", "returnUrl": "https://lms.invalid/deep/return", "deploymentId": "dep-1"}'::jsonb,
  'the teacher answers the Deep Linking request');
SELECT is(pg_temp.deep('vesna', 1030, '{z1}'), 'ZD404: not found', 'a Deep Linking request is answered once');

-- Scores: a teacher of the assignment, an open student of the course, no score stored.
-- Each target's event is written pending before anything is sent, then its outcome once.
CREATE TEMP TABLE ana_score AS SELECT pg_temp.score('vesna', '{z1}', '{ana}')::jsonb AS r;
SELECT is(jsonb_array_length((SELECT r FROM ana_score)), 1,
  'one platform knows Ana');
SELECT is((SELECT (r -> 0) - 'eventId' FROM ana_score),
  '{"issuer": "https://lms.invalid", "clientId": "client-1", "lineitemUrl": "https://lms.invalid/lineitems/1", "platformUserId": "sub-ana"}'::jsonb,
  'the teacher starts sending Ana''s score to the platform that knows her');
CREATE TEMP TABLE ana_event AS SELECT (r -> 0 ->> 'eventId')::uuid AS id FROM ana_score;
GRANT SELECT ON ana_event TO PUBLIC;
SELECT is((SELECT count(*) FROM audit.lti_score_event e, ana_event a WHERE e.id = a.id
            AND e.assignment_id = pg_temp.id('z1') AND e.student_id = pg_temp.id('ana')
            AND e.actor_id = pg_temp.id('vesna') AND e.issuer = 'https://lms.invalid' AND e.client_id = 'client-1'
            AND e.outcome = 'pending' AND e.decided_at IS NULL), 1::bigint,
  'the event names who sends whose score to which platform, pending until the outcome');
SELECT is(pg_temp.outcome('marko', (SELECT id FROM ana_event), 'sent'), 'ZD404: not found',
  'another teacher records no outcome');
SELECT is(pg_temp.outcome('vesna', (SELECT id FROM ana_event), 'pending'), 'ZD422: invalid input',
  'pending is not an outcome');
SELECT is(pg_temp.outcome('vesna', (SELECT id FROM ana_event), 'sent'), '', 'the teacher records that it was sent');
SELECT is((SELECT outcome || '|' || (decided_at IS NOT NULL) FROM audit.lti_score_event e, ana_event a WHERE e.id = a.id),
  'sent|true', 'the outcome is kept with when');
SELECT is(pg_temp.outcome('vesna', (SELECT id FROM ana_event), 'refused'), 'ZD404: not found',
  'an outcome is recorded once');
SELECT is(pg_temp.outcome('vesna', gen_random_uuid(), 'sent'), 'ZD404: not found', 'an unknown event has no outcome');
CREATE TEMP TABLE before AS SELECT pg_temp.events() AS n;
SELECT is(pg_temp.score(actor, '{z1}', '{ana}'), code, actor || ' may not send a score of Z1')
  FROM (VALUES ('marko', 'ZD404: not found'), ('iva', 'ZD404: not found'), ('ana', 'ZD404: not found'),
               ('tomo', 'ZD404: not found'), ('petra', 'ZD404: not found')) AS a(actor, code);
SELECT matches(pg_temp.score(actor, '{z1}', '{ana}'), '^ZD401', actor || ' has no session')
  FROM (VALUES ('anon'), ('unknown')) AS a(actor);
SELECT is(pg_temp.score('vesna', '{z1}', '{boris}'), 'ZD404: not found', 'an account outside the course is not a target');
SELECT is(pg_temp.score('vesna', '{z1}', '{tomo}'), 'ZD404: not found', 'a student of another institution is not a target');
SELECT is(pg_temp.events(), (SELECT n FROM before), 'the refusals write no event');
SELECT is((pg_temp.score('vesna', '{z1}', '{dora}')::jsonb -> 0) - 'eventId',
  '{"issuer": "https://lms.invalid", "clientId": "client-1", "lineitemUrl": "https://lms.invalid/lineitems/1", "platformUserId": "sub-dora"}'::jsonb,
  'Dora claimed a launch, so her platform knows her');

-- Members: a teacher of the assignment.
SELECT is((pg_temp.members('vesna', '{z1}')::jsonb) - 'linked',
  '{"issuer": "https://lms.invalid", "clientId": "client-1", "membershipsUrl": "https://lms.invalid/memberships/1"}'::jsonb,
  'the teacher reads where the membership list is');
SELECT bag_eq(
  format($$ SELECT e ->> 'platformUserId' || '/' || (e ->> 'studentId')
              FROM jsonb_array_elements(%L::jsonb -> 'linked') e $$, pg_temp.members('vesna', '{z1}')),
  format($$ VALUES ('sub-ana/%s'), ('sub-dora/%s') $$, pg_temp.id('ana'), pg_temp.id('dora')),
  'only open students of the course with a link are named; Boris is not');
SELECT is(pg_temp.members('vesna', '{z2}'), 'ZD404: not found', 'another teacher''s assignment is not read');
SELECT is(pg_temp.members('marko', '{z2}'), 'none', 'an assignment without a linked list has none');
SELECT is(pg_temp.members(actor, '{z1}'), 'ZD404: not found', actor || ' may not read the list of Z1')
  FROM (VALUES ('marko'), ('ana'), ('iva'), ('tomo')) AS a(actor);

-- Fixed rows.
SELECT throws_ok($$ UPDATE institution.lti_launch SET nonce = repeat('m', 43) $$, 'ZD409', 'lti launch is fixed',
  'what a launch holds never changes');
SELECT throws_ok(format($$ UPDATE institution.lti_launch SET claimed_by = %L WHERE handle_sha256 = decode(lpad(to_hex(1001), 64, '0'), 'hex') $$,
  pg_temp.id('dora')), 'ZD409', 'lti launch is fixed', 'a claim is never moved to another account');
SELECT throws_ok($$ DELETE FROM institution.lti_launch $$, 'ZD409', 'lti launch is fixed', 'a launch younger than a day stays');
SELECT throws_ok($$ UPDATE institution.lti_account_link SET user_id = user_id $$, 'ZD409', 'lti account link is fixed',
  'an account link is never rewritten');
SELECT throws_ok($$ DELETE FROM institution.lti_account_link $$, 'ZD409', 'lti account link is fixed',
  'an account link is never removed');
SELECT throws_ok($$ UPDATE audit.lti_score_event SET actor_id = student_id $$, 'ZD409', 'lti score event is append-only',
  'who sent a score never changes');
SELECT throws_ok($$ UPDATE audit.lti_score_event SET outcome = 'refused', decided_at = now() WHERE outcome = 'sent' $$,
  'ZD409', 'lti score event is append-only', 'a decided outcome never changes');
SELECT throws_ok($$ DELETE FROM audit.lti_score_event $$, 'ZD409', 'lti score event is append-only',
  'a score event is never removed');
ALTER TABLE institution.lti_launch DISABLE TRIGGER lti_launch_fixed;
UPDATE institution.lti_launch SET created_at = now() - interval '2 days' WHERE handle_sha256 = decode(lpad(to_hex(1012), 64, '0'), 'hex');
ALTER TABLE institution.lti_launch ENABLE TRIGGER lti_launch_fixed;
SELECT pg_temp.put('anon', 40, 'https://lms.invalid', 'https://tool.invalid/x');
SELECT is((SELECT count(*) FROM institution.lti_launch WHERE handle_sha256 = decode(lpad(to_hex(1012), 64, '0'), 'hex')),
  0::bigint, 'a launch older than a day goes with the next attempt');

SELECT * FROM finish();
ROLLBACK;
