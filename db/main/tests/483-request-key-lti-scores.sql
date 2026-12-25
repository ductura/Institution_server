-- ARH-S9b: the shared request key (436-request-key.sql) on sending a student's score to the linked
-- platforms (migration 20261227392900). A repeated request writes no record and names no platform to send
-- to; it says how the records of the first sending stand, and is confirmed only when every platform took the
-- score. Other content under the key is ZD409, and the right is asked on a repeat too (C-23).
-- The two concurrent cases are in tests/db/request-key-teaching-support-race.integration.test.ts.
-- All data here is invented.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/institution.inc
SELECT no_plan();

-- Catalogue.
SELECT results_eq($$
  SELECT f, pg_get_userbyid(p.proowner)::text COLLATE "default", p.prosecdef,
         p.proconfig = ARRAY['search_path=""'],
         (SELECT string_agg(r.rolname, ',' ORDER BY r.rolname) FROM pg_roles r
           WHERE r.rolname IN ('ductus_app', 'ductus_worker', 'ductus_auth', 'ductus_retention', 'ductus_evidence', 'ductus_queue')
             AND has_function_privilege(r.oid, p.oid, 'EXECUTE')) COLLATE "default",
         has_function_privilege('public', p.oid, 'EXECUTE')
    FROM unnest(ARRAY[
      'app.require_lti_score_sender(uuid, uuid)',
      'app.write_lti_score_attempt(uuid, uuid)',
      'app.lti_score_begin(uuid, uuid)',
      'app.lti_score_begin_with_key(uuid, uuid, uuid, integer, integer, text)'
    ]) WITH ORDINALITY AS l(f, n) JOIN pg_proc p ON p.oid = l.f::regprocedure ORDER BY n $$,
  $$ VALUES ('app.require_lti_score_sender(uuid, uuid)', 'ductus_identity', false, true, NULL, false),
            ('app.write_lti_score_attempt(uuid, uuid)', 'ductus_identity', false, true, NULL, false),
            ('app.lti_score_begin(uuid, uuid)', 'ductus_identity', true, true, 'ductus_app', false),
            ('app.lti_score_begin_with_key(uuid, uuid, uuid, integer, integer, text)', 'ductus_identity', true, true, 'ductus_app', false) $$,
  'the two actions are open to the web role alone and the helpers to nobody');

INSERT INTO ref SELECT 'key' || n, '00000000-0000-4000-8000-0000004383' || lpad(n::text, 2, '0')
  FROM generate_series(1, 20) n;
-- Another assignment of the same course.
INSERT INTO ref VALUES ('z1b', '00000000-0000-4000-8000-0000000004b3');
INSERT INTO institution.assignment (id, course_id, institution_id, current_version, created_by)
  SELECT pg_temp.id('z1b'), course_id, institution_id, current_version, created_by
    FROM institution.assignment WHERE id = pg_temp.id('z1');
-- In order: a version whose predecessor is not there yet is refused.
INSERT INTO institution.assignment_version
  SELECT (jsonb_populate_record(v, jsonb_build_object('assignment_id', pg_temp.id('z1b')))).*
    FROM institution.assignment_version v WHERE v.assignment_id = pg_temp.id('z1') ORDER BY v.version_no;
SET CONSTRAINTS ALL IMMEDIATE;

-- Z1 is linked on two platforms, Z1b on one. Both platforms know Ana, only the first one knows Dora.
INSERT INTO institution.lti_resource_link
  (institution_id, issuer, client_id, deployment_id, resource_link_id, assignment_id, lineitem_url, linked_by, linked_at)
SELECT pg_temp.id('fak_a'), l.issuer, l.client, 'd-1', l.link, pg_temp.id(l.assignment), 'https://lms.invalid/lineitems/' || l.link,
       pg_temp.id('vesna'), now() + l.after
  FROM (VALUES ('https://lms.invalid', 'client-1', 'r1', 'z1', interval '0'),
               ('https://drugi.invalid', 'client-2', 'r2', 'z1', interval '1 second'),
               ('https://lms.invalid', 'client-1', 'r3', 'z1b', interval '0')) AS l(issuer, client, link, assignment, after);
INSERT INTO institution.lti_account_link (institution_id, issuer, platform_user_id, user_id) VALUES
  (pg_temp.id('fak_a'), 'https://lms.invalid', 'sub-ana', pg_temp.id('ana')),
  (pg_temp.id('fak_a'), 'https://drugi.invalid', 'sub-ana-2', pg_temp.id('ana')),
  (pg_temp.id('fak_a'), 'https://lms.invalid', 'sub-dora', pg_temp.id('dora'));

CREATE FUNCTION pg_temp.send(p_actor text, p_key text, p_given text DEFAULT '7', p_maximum text DEFAULT '10',
                             p_comment text DEFAULT '''Izmišljeni komentar.''', p_student text DEFAULT '{ana}',
                             p_assignment text DEFAULT '{z1}') RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format('SELECT app.lti_score_begin_with_key(%s, %s, %s, %s, %s, %s)::text',
    p_assignment, p_student, p_key, p_given, p_maximum, p_comment))
$$;
CREATE FUNCTION pg_temp.outcome(p_event uuid, p_outcome text) RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask('vesna', format($q$ SELECT app.lti_score_outcome(%L, %L)::text $q$, p_event, p_outcome))
$$;
CREATE FUNCTION pg_temp.events() RETURNS bigint LANGUAGE sql AS $$ SELECT count(*) FROM audit.lti_score_event $$;
CREATE FUNCTION pg_temp.repeated(p_sent integer, p_confirmed boolean) RETURNS text
LANGUAGE sql AS $$ SELECT jsonb_build_object('repeated', true, 'sent', p_sent, 'confirmed', p_confirmed)::text $$;

-- 1. One sending per key.
CREATE TEMP TABLE first_answer AS SELECT pg_temp.send('vesna', '{key1}')::jsonb AS r;
SELECT is((SELECT r - 'targets' FROM first_answer), '{"repeated": false}'::jsonb, 'the first request is a new sending');
SELECT is((SELECT jsonb_agg(t - 'eventId') FROM first_answer, jsonb_array_elements(r -> 'targets') t),
  '[{"issuer": "https://lms.invalid", "clientId": "client-1", "lineitemUrl": "https://lms.invalid/lineitems/r1", "platformUserId": "sub-ana"},
    {"issuer": "https://drugi.invalid", "clientId": "client-2", "lineitemUrl": "https://lms.invalid/lineitems/r2", "platformUserId": "sub-ana-2"}]'::jsonb,
  'it names both platforms that know the student, in the order they were linked');
CREATE TEMP TABLE sent_event AS
  SELECT (t ->> 'eventId')::uuid AS id, n FROM first_answer, jsonb_array_elements(r -> 'targets') WITH ORDINALITY AS e(t, n);
SELECT is((SELECT array_agg(DISTINCT e.attempt_id) FROM audit.lti_score_event e),
  (SELECT array_agg(id) FROM sent_event WHERE n = 1), 'both records belong to the sending named after the first of them');
SELECT is((SELECT count(DISTINCT occurred_at) FROM audit.lti_score_event), 1::bigint, 'and have one time');
SELECT is(pg_temp.send('vesna', '{key1}'), pg_temp.repeated(2, false), 'a repeat before any outcome is not confirmed');
SELECT is(pg_temp.outcome((SELECT id FROM sent_event WHERE n = 1), 'sent'), '', 'the first platform took the score');
SELECT is(pg_temp.send('vesna', '{key1}'), pg_temp.repeated(2, false), 'one outcome of two is not confirmed');
SELECT is(pg_temp.outcome((SELECT id FROM sent_event WHERE n = 2), 'sent'), '', 'the second platform took it too');
SELECT is(pg_temp.send('vesna', '{key1}'), pg_temp.repeated(2, true), 'now the repeat is confirmed, with the number of platforms');
SELECT is(pg_temp.events(), 2::bigint, 'no repeat writes a record');

-- 2. Other content under the key, one field at a time.
SELECT is(pg_temp.send('vesna', '{key1}', '8'), 'ZD409: conflict', 'another score is a conflict');
SELECT is(pg_temp.send('vesna', '{key1}', '7', '20'), 'ZD409: conflict', 'another maximum is a conflict');
SELECT is(pg_temp.send('vesna', '{key1}', '7', '10', '''Drugo.'''), 'ZD409: conflict', 'another comment is a conflict');
SELECT is(pg_temp.send('vesna', '{key1}', '7', '10', 'NULL'), 'ZD409: conflict', 'no comment is a conflict');
SELECT is(pg_temp.send('vesna', '{key1}', p_student => '{dora}'), 'ZD409: conflict', 'another student is a conflict');
SELECT is(pg_temp.send('vesna', '{key1}', p_assignment => '{z1b}'), 'ZD409: conflict', 'another assignment is a conflict');
SELECT is(pg_temp.send('vesna', 'NULL'), 'ZD422: invalid input', 'no key is invalid');
SELECT is(pg_temp.send('vesna', '{key2}', 'NULL'), 'ZD422: invalid input', 'no score is invalid');
SELECT is(pg_temp.send('vesna', '{key2}', '7', 'NULL'), 'ZD422: invalid input', 'no maximum is invalid');
SELECT is(pg_temp.events(), 2::bigint, 'a refusal writes nothing');

-- 3. Another key is another sending; an unsure outcome of it is never confirmed, and the first stays as it was.
SELECT is(jsonb_array_length(pg_temp.send('vesna', '{key2}')::jsonb -> 'targets'), 2, 'a new key sends the same score again');
SELECT is((SELECT count(*) || '/' || count(DISTINCT attempt_id) FROM audit.lti_score_event), '4/2', 'as a sending of its own');
CREATE FUNCTION pg_temp.nth(p_key text, p_n integer) RETURNS uuid
LANGUAGE sql AS $$
  SELECT e.id FROM audit.lti_score_event e
   WHERE e.attempt_id = (SELECT k.outcome_id FROM institution.request_key k WHERE k.request_key = pg_temp.id(p_key))
   ORDER BY e.id = e.attempt_id DESC LIMIT 1 OFFSET p_n - 1
$$;
SELECT is(pg_temp.outcome(pg_temp.nth('key2', 1), 'sent'), '', 'one platform took it');
SELECT is(pg_temp.outcome(pg_temp.nth('key2', 2), 'unknown'), '', 'the other gave no answer');
SELECT is(pg_temp.send('vesna', '{key2}'), pg_temp.repeated(2, false), 'an unknown outcome is not confirmed');
SELECT is(pg_temp.send('vesna', '{key1}'), pg_temp.repeated(2, true), 'the first sending is still confirmed');
SELECT is(jsonb_array_length(pg_temp.send('vesna', '{key3}', p_student => '{dora}')::jsonb -> 'targets'), 1, 'one platform knows Dora');
SELECT is(pg_temp.outcome(pg_temp.nth('key3', 1), 'refused'), '', 'and refuses the score');
SELECT is(pg_temp.send('vesna', '{key3}', p_student => '{dora}'), pg_temp.repeated(1, false), 'a refusal is not confirmed');

-- 4. Without a platform nothing is sent and the key stays free.
SELECT is(jsonb_array_length(pg_temp.send('vesna', '{key4}', p_assignment => '{z1b}')::jsonb -> 'targets'), 1, 'Z1b is linked once');
UPDATE institution.lti_resource_link SET lineitem_url = NULL WHERE assignment_id = pg_temp.id('z1b');
SELECT is(pg_temp.send('vesna', '{key5}', p_assignment => '{z1b}'), 'ZD404: not found', 'no line item, nothing to send to');
UPDATE institution.lti_resource_link SET lineitem_url = 'https://lms.invalid/lineitems/r3' WHERE assignment_id = pg_temp.id('z1b');
SELECT is((pg_temp.send('vesna', '{key5}', p_assignment => '{z1b}')::jsonb ->> 'repeated'), 'false', 'the refused key is still free');

-- 5. A request without a key: as before, every one is a sending of its own.
SELECT is(jsonb_array_length(pg_temp.ask('vesna', 'SELECT app.lti_score_begin({z1}, {ana})::text')::jsonb), 2, 'without a key both platforms are named');
SELECT is((SELECT count(DISTINCT attempt_id) || '/' || count(*) FILTER (WHERE attempt_id IS NULL) FROM audit.lti_score_event), '6/0',
  'and its records belong together too');
SELECT throws_ok($$ UPDATE audit.lti_score_event SET outcome = 'sent', decided_at = now(), attempt_id = id WHERE outcome = 'pending' AND attempt_id <> id $$,
  'ZD409', 'lti score event is append-only', 'an outcome does not move a record to another sending');

-- 6. Access (C-23).
SELECT is(pg_temp.send(actor, '{key1}'), 'ZD404: not found', actor || ' does not send a score of Z1')
  FROM unnest(ARRAY['marko', 'iva', 'nina', 'ana', 'dora', 'boris', 'petra', 'tomo', 'lea']) actor;
SELECT is(pg_temp.send(actor, '{key1}'), 'ZD401: not authenticated', actor || ' has no session')
  FROM unnest(ARRAY['anon', 'closed', 'expired']) actor;
UPDATE institution.course_member SET member_to = now()
 WHERE user_id = pg_temp.id('ana') AND course_id = pg_temp.id('k1');
SELECT is(pg_temp.send('vesna', '{key1}'), 'ZD404: not found', 'a repeat about a student who left is refused');
UPDATE institution.course_member SET member_to = now()
 WHERE user_id = pg_temp.id('vesna') AND course_id = pg_temp.id('k1');
SELECT is(pg_temp.send('vesna', '{key3}', p_student => '{dora}'), 'ZD404: not found', 'a teacher who left the course gets no repeat');

SELECT * FROM finish();
ROLLBACK;
