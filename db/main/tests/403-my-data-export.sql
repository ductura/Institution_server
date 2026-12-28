-- POST-SRV-MOJI-PODACI: the download of "my data" for every role. Ana and Dora
-- of fak-a each have a name, a personal setting, its history (one of Ana's
-- values removed by Iva's bound), a notification and a direct conversation in
-- which both wrote; Vesna changed a course setting. Ana asks for her data: the
-- link she holds downloads exactly her package once, and nobody reaches her
-- package or her link through any other way. Every person, text and token is
-- invented (fixtures/institution.inc).
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/institution.inc
SELECT no_plan();

INSERT INTO identity.person_name (user_id, institution_id, given_name, family_name)
SELECT pg_temp.id(p.who), pg_temp.id('fak_a'), p.given, p.family
  FROM (VALUES ('ana', 'Ana', 'Izmišljena'), ('dora', 'Dora', 'Tajnović')) AS p (who, given, family);
INSERT INTO identity.user_preference (user_id, institution_id, interface_locale)
VALUES (pg_temp.id('ana'), pg_temp.id('fak_a'), 'en');
INSERT INTO settings.value (level, institution_id, user_id, key, value)
VALUES ('personal', pg_temp.id('fak_a'), pg_temp.id('ana'), 'sound.enabled', 'true'),
       ('personal', pg_temp.id('fak_a'), pg_temp.id('dora'), 'sound.enabled', '"dorina-tajna-vrijednost"');
INSERT INTO settings.change (level, institution_id, user_id, course_id, key, old_value, new_value, cause, changed_by,
                             changed_by_institution, changed_at)
VALUES ('personal', pg_temp.id('fak_a'), pg_temp.id('ana'), NULL, 'sound.enabled', NULL, 'true', 'set',
        pg_temp.id('ana'), pg_temp.id('fak_a'), now() - interval '2 days'),
       ('personal', pg_temp.id('fak_a'), pg_temp.id('ana'), NULL, 'editor.width', '90', NULL, 'bound',
        pg_temp.id('iva'), pg_temp.id('fak_a'), now() - interval '1 day'),
       ('personal', pg_temp.id('fak_a'), pg_temp.id('dora'), NULL, 'sound.enabled', NULL,
        '"dorina-tajna-vrijednost"', 'set', pg_temp.id('dora'), pg_temp.id('fak_a'), now() - interval '1 day'),
       ('course', pg_temp.id('fak_a'), NULL, pg_temp.id('k1'), 'editor.width', NULL, '80', 'set',
        pg_temp.id('vesna'), pg_temp.id('fak_a'), now() - interval '1 day');
INSERT INTO institution.notification (institution_id, recipient_id, kind, event_key, target_id, created_at, read_at)
VALUES (pg_temp.id('fak_a'), pg_temp.id('ana'), 'comment_posted',
        'comment_posted:00000000-0000-4000-8000-0000000004c1', '00000000-0000-4000-8000-0000000004c1',
        now() - interval '3 hours', now() - interval '2 hours'),
       (pg_temp.id('fak_a'), pg_temp.id('dora'), 'submission_recorded',
        'submission_recorded:00000000-0000-4000-8000-0000000004c2', '00000000-0000-4000-8000-0000000004c2',
        now() - interval '3 hours', NULL);
INSERT INTO institution.conversation (id, institution_id, kind, created_by, direct_low, direct_high)
VALUES ('00000000-0000-4000-8000-0000000004d1', pg_temp.id('fak_a'), 'direct', pg_temp.id('dora'),
        pg_temp.id('ana'), pg_temp.id('dora'));
INSERT INTO institution.conversation_member (conversation_id, institution_id, user_id)
SELECT '00000000-0000-4000-8000-0000000004d1', pg_temp.id('fak_a'), pg_temp.id(w) FROM unnest(ARRAY['ana', 'dora']) w;
INSERT INTO institution.conversation_message (institution_id, conversation_id, sender_id, body, created_at)
VALUES (pg_temp.id('fak_a'), '00000000-0000-4000-8000-0000000004d1', pg_temp.id('dora'),
        'Izmišljena Dorina poruka.', now() - interval '2 hours'),
       (pg_temp.id('fak_a'), '00000000-0000-4000-8000-0000000004d1', pg_temp.id('ana'),
        'Izmišljena Anina poruka.', now() - interval '1 hour');

-- 1. Catalogue: owners, SECURITY DEFINER, an empty search_path; the table
-- has forced RLS and no privilege outside its owner.
SELECT is(
  (SELECT string_agg(p.oid::regprocedure::text || ' ' || pg_get_userbyid(p.proowner) || ' '
                     || p.prosecdef || ' ' || ('search_path=""' = ANY (p.proconfig)), ', '
                     ORDER BY p.oid::regprocedure::text COLLATE "C")
     FROM pg_proc p
    WHERE p.proname IN ('request_my_data_export', 'consume_my_data_export', 'my_data_export_contents')
      AND p.pronamespace = 'app'::regnamespace),
  'app.consume_my_data_export(bytea) ductus_identity true true, '
  || 'app.my_data_export_contents(uuid) ductus_identity true true, '
  || 'app.request_my_data_export(bytea) ductus_identity true true',
  'owned by the owner of their tables, SECURITY DEFINER and an empty search_path');
SELECT ok(c.relrowsecurity AND c.relforcerowsecurity AND c.relowner = 'ductus_identity'::regrole
    AND NOT EXISTS (SELECT 1 FROM aclexplode(c.relacl) a WHERE a.grantee <> c.relowner),
  'app.my_data_export has forced RLS and no privilege outside its owner')
  FROM pg_class c WHERE c.oid = 'app.my_data_export'::regclass;

-- 2. Who executes what: the web role asks and uses a link; the package of a
-- person is the owner's private step.
SELECT bag_eq(
  $$ SELECT r || ' ' || p.oid::regprocedure::text
       FROM unnest(ARRAY['ductus_app', 'ductus_worker', 'ductus_retention', 'ductus_evidence', 'ductus_auth',
                         'ductus_test_stranger', 'public']) r
      CROSS JOIN pg_proc p
      WHERE p.pronamespace = 'app'::regnamespace
        AND p.proname IN ('request_my_data_export', 'consume_my_data_export', 'my_data_export_contents')
        AND has_function_privilege(r, p.oid, 'EXECUTE') $$,
  ARRAY['ductus_app app.request_my_data_export(bytea)', 'ductus_app app.consume_my_data_export(bytea)'],
  'the web role asks and uses the link, nobody else anything');
SELECT is(pg_temp.ask('ana', format('SELECT app.my_data_export_contents(%L)::text', gen_random_uuid())),
  '42501: permission denied for function my_data_export_contents',
  'the web role cannot read the package of an export by id');
SELECT is(pg_temp.ask_as(r, 'ana', 'SELECT count(*)::text FROM app.my_data_export'),
  '42501: permission denied for table my_data_export', r || ' cannot read the requests')
  FROM unnest(ARRAY['ductus_app', 'ductus_worker', 'ductus_retention']) r;
SELECT is(pg_temp.ask('ana', $$ INSERT INTO app.my_data_export (institution_id, user_id, expires_at, token_hash)
                                VALUES ({fak_a}, {ana}, now() + interval '24 hours', sha256('x'::bytea))
                                RETURNING id::text $$),
  '42501: permission denied for table my_data_export', 'the web role cannot write a request directly');

-- 3. Ana asks: one open export, her own, holding only her link's hash.
INSERT INTO ref VALUES ('own', pg_temp.ask('ana',
  $$ SELECT export_id::text FROM app.request_my_data_export(sha256('izmisljeni-token-403'::bytea)) $$));
SELECT matches((SELECT val FROM ref WHERE name = 'own'), '^[0-9a-f-]{36}$', 'Ana asks for her data');
SELECT is(
  (SELECT e.status || '|' || (e.user_id = pg_temp.id('ana'))::text || '|' || (e.institution_id = pg_temp.id('fak_a'))::text
          || '|' || (e.token_hash = sha256('izmisljeni-token-403'::bytea))::text || '|'
          || (e.expires_at = e.requested_at + interval '24 hours')::text
     FROM app.my_data_export e WHERE e.id = (SELECT val::uuid FROM ref WHERE name = 'own')),
  'ready|true|true|true|true', 'the export is Ana''s, open for 24 hours, with only the hash of her link');

-- 4. Nobody reaches Ana's package but through her link: Dora's own link
-- gives only Dora's package, an unknown link and a malformed one nothing.
INSERT INTO ref VALUES ('dora_own', pg_temp.ask('dora',
  $$ SELECT export_id::text FROM app.request_my_data_export(sha256('dorin-token-403'::bytea)) $$));
SELECT is(pg_temp.ask_as('ductus_app', 'anon',
    $$ SELECT (contents #>> '{profile,givenName}') || '|' || (SELECT string_agg(m ->> 'body', ',')
                                                              FROM jsonb_array_elements(contents -> 'messages') m)
         FROM app.consume_my_data_export(sha256('dorin-token-403'::bytea)) $$),
  'Dora|Izmišljena Dorina poruka.', 'Dora''s link gives Dora''s package with her own message only');
SELECT is(pg_temp.ask_as('ductus_app', 'anon',
    $$ SELECT export_id::text FROM app.consume_my_data_export(sha256('nepoznati-token-403'::bytea)) $$),
  'ZD410: gone', 'an unknown link is gone');
SELECT is(pg_temp.ask_as('ductus_app', 'anon',
    $$ SELECT export_id::text FROM app.consume_my_data_export(sha256('dorin-token-403'::bytea)) $$),
  'ZD410: gone', 'a used link is gone');
SELECT is(pg_temp.ask_as('ductus_app', 'anon', $$ SELECT export_id::text FROM app.consume_my_data_export('\x0102') $$),
  'ZD422: invalid input', 'a hash that is not 32 bytes is invalid');
SELECT is(pg_temp.ask_as(r, 'anon',
    $$ SELECT export_id::text FROM app.consume_my_data_export(sha256('izmisljeni-token-403'::bytea)) $$),
  '42501: permission denied for function consume_my_data_export', r || ' cannot use a link')
  FROM unnest(ARRAY['ductus_worker', 'ductus_retention', 'ductus_evidence']) r;
SELECT is((SELECT status FROM app.my_data_export WHERE id = (SELECT val::uuid FROM ref WHERE name = 'own')), 'ready',
  'none of that touched Ana''s export');

-- 5. Ana's link, without a session, gives her package once: her profile,
-- settings, their history, notifications and only the messages she wrote.
CREATE TEMP TABLE pkg AS SELECT NULL::jsonb AS contents;
UPDATE pkg SET contents = pg_temp.ask_as('ductus_app', 'anon',
  $$ SELECT contents::text FROM app.consume_my_data_export(sha256('izmisljeni-token-403'::bytea)) $$)::jsonb;
SELECT is((SELECT (contents -> 'profile') - 'accountCreatedAt' FROM pkg),
  '{"roles": ["student"], "givenName": "Ana", "familyName": "Izmišljena", "institution": {"slug": "fak-a", "displayName": "Fakultet A (test)"}, "interfaceLocale": "en"}'::jsonb,
  'the profile is Ana''s: name, institution, roles in force and interface language');
SELECT is((SELECT contents -> 'settings' -> 0 ->> 'key' || '=' || (contents -> 'settings' -> 0 ->> 'value')
                  || '|' || jsonb_array_length(contents -> 'settings') FROM pkg),
  'sound.enabled=true|1', 'only Ana''s own personal setting');
SELECT is((SELECT string_agg(h ->> 'key' || ':' || (h ->> 'byBound') || ':' || (h ->> 'changedByMe'), ',')
             FROM pkg, jsonb_array_elements(contents -> 'settingsHistory') h),
  'sound.enabled:false:true,editor.width:true:false',
  'the history of Ana''s settings, the removal by a bound marked as not hers');
SELECT is((SELECT string_agg(o ->> 'kind' || ':' || (o ->> 'readAt' IS NOT NULL)::text, ',')
             FROM pkg, jsonb_array_elements(contents -> 'notifications') o),
  'comment_posted:true,assignment_version:false',
  'only Ana''s notifications (the fixture''s new version of Z1 is hers too), their kind and times');
SELECT is((SELECT string_agg(m ->> 'body', ',') FROM pkg, jsonb_array_elements(contents -> 'messages') m),
  'Izmišljena Anina poruka.', 'only the message Ana wrote');
SELECT is((SELECT string_agg(k, ',' ORDER BY k) FROM pkg, jsonb_object_keys(contents) k),
  'messages,notifications,profile,settings,settingsHistory,studioNotebooks,versionNotes,workMessages', 'the package holds these parts and no other');
SELECT is((SELECT contents -> 'studioNotebooks' FROM pkg), '[]'::jsonb,
  'Ana keeps no Studio notebook here, so that part is empty (423-student-studio.sql)');
SELECT is((SELECT contents -> 'workMessages' FROM pkg), '[]'::jsonb,
  'Ana wrote nothing about a work here, so that part is empty (441-team-work-messages.sql)');
SELECT is((SELECT contents -> 'versionNotes' FROM pkg), '[]'::jsonb,
  'Ana keeps no note with a version here, so that part is empty (532-version-note.sql)');
SELECT ok(NOT (SELECT contents::text FROM pkg) ~* (
            pg_temp.id('dora')::text || '|' || pg_temp.id('iva')::text || '|' || pg_temp.id('vesna')::text
            || '|Dorin|Tajnović|dorina-tajna|submission_recorded|' || pg_temp.id('ana')::text
            || '|sub-ana|ana@fak-a|4c1'),
  'no other person, nobody''s id, no AAI value and no notification target is in Ana''s package');
SELECT is(
  (SELECT e.status || '|' || (e.token_hash IS NULL)::text || '|' || (e.downloaded_at IS NOT NULL)::text
     FROM app.my_data_export e WHERE e.id = (SELECT val::uuid FROM ref WHERE name = 'own')),
  'downloaded|true|true', 'the link is used and its hash is gone');
SELECT is(pg_temp.ask_as('ductus_app', 'ana',
    $$ SELECT export_id::text FROM app.consume_my_data_export(sha256('izmisljeni-token-403'::bytea)) $$),
  'ZD410: gone', 'the same link a second time is gone, with a session too');

-- 6. Limits: one open export at a time and three requests within 24 hours; a
-- link past its 24 hours is gone and no longer holds the slot.
SELECT matches(pg_temp.ask('ana', $$ SELECT export_id::text FROM app.request_my_data_export(sha256('drugi-403'::bytea)) $$),
  '^[0-9a-f-]{36}$', 'after the download Ana may ask again');
SELECT is(pg_temp.ask('ana', $$ SELECT export_id::text FROM app.request_my_data_export(sha256('treci-403'::bytea)) $$),
  'ZD409: conflict', 'a second open export is a conflict');
UPDATE app.my_data_export SET status = 'downloaded', downloaded_at = now(), token_hash = NULL
 WHERE token_hash = sha256('drugi-403'::bytea);
SELECT matches(pg_temp.ask('ana', $$ SELECT export_id::text FROM app.request_my_data_export(sha256('treci-403'::bytea)) $$),
  '^[0-9a-f-]{36}$', 'the third request within 24 hours is accepted');
UPDATE app.my_data_export SET status = 'downloaded', downloaded_at = now(), token_hash = NULL
 WHERE token_hash = sha256('treci-403'::bytea);
SELECT is(pg_temp.ask('ana', $$ SELECT export_id::text FROM app.request_my_data_export(sha256('cetvrti-403'::bytea)) $$),
  'ZD429: too many', 'a fourth request within 24 hours is refused');
INSERT INTO app.my_data_export (id, institution_id, user_id, requested_at, expires_at, token_hash)
VALUES ('00000000-0000-4000-8000-0000000004e1', pg_temp.id('fak_a'), pg_temp.id('boris'), now() - interval '25 hours',
        now() - interval '1 hour', sha256('stari-token-403'::bytea));
SELECT is(pg_temp.ask_as('ductus_app', 'anon',
    $$ SELECT export_id::text FROM app.consume_my_data_export(sha256('stari-token-403'::bytea)) $$),
  'ZD410: gone', 'a link past its 24 hours is gone');
SELECT matches(pg_temp.ask('boris', $$ SELECT export_id::text FROM app.request_my_data_export(sha256('novi-403'::bytea)) $$),
  '^[0-9a-f-]{36}$', 'an expired link does not hold the slot');
SELECT is((SELECT status || '|' || (token_hash IS NULL)::text FROM app.my_data_export
            WHERE id = '00000000-0000-4000-8000-0000000004e1'),
  'expired|true', 'the old export expired without its hash');

-- 7. Session and input.
SELECT is(pg_temp.ask(a, $$ SELECT export_id::text FROM app.request_my_data_export(sha256('x'::bytea)) $$),
  'ZD401: not authenticated', a || ' cannot ask')
  FROM unnest(ARRAY['anon', 'closed', 'expired', 'unknown']) a;
SELECT is(pg_temp.ask('nina', $$ SELECT export_id::text FROM app.request_my_data_export('\x0102') $$),
  'ZD422: invalid input', 'a hash that is not 32 bytes is invalid');

-- 8. Tomo of fak-b gets his own institution and nothing of fak-a; an
-- administrator and a teacher get only their own data too.
INSERT INTO ref VALUES ('tomo_out', pg_temp.ask('tomo',
  $$ SELECT export_id::text FROM app.request_my_data_export(sha256('tomin-token-403'::bytea)) $$));
SELECT is(pg_temp.ask_as('ductus_app', 'anon',
    $$ SELECT (contents #>> '{profile,institution,slug}') || '|' || jsonb_array_length(contents -> 'messages')
              || '|' || jsonb_array_length(contents -> 'settingsHistory')
         FROM app.consume_my_data_export(sha256('tomin-token-403'::bytea)) $$),
  'fak-b|0|0', 'Tomo''s package is of fak-b and holds nothing of fak-a');
SELECT matches(pg_temp.ask('iva', $$ SELECT export_id::text FROM app.request_my_data_export(sha256('ivin-token-403'::bytea)) $$),
  '^[0-9a-f-]{36}$', 'an administrator asks for her own data');
SELECT is(pg_temp.ask_as('ductus_app', 'anon',
    $$ SELECT (contents #> '{profile,roles}')::text || '|' || jsonb_array_length(contents -> 'settingsHistory')
         FROM app.consume_my_data_export(sha256('ivin-token-403'::bytea)) $$),
  '["institution_admin"]|0', 'the administrator''s package does not hold the change her bound made to Ana''s setting');
SELECT matches(pg_temp.ask('vesna', $$ SELECT export_id::text FROM app.request_my_data_export(sha256('vesnin-token-403'::bytea)) $$),
  '^[0-9a-f-]{36}$', 'a teacher asks for her own data');
SELECT is(pg_temp.ask_as('ductus_app', 'anon',
    $$ SELECT (contents #> '{profile,roles}')::text || '|' || jsonb_array_length(contents -> 'settingsHistory')
         FROM app.consume_my_data_export(sha256('vesnin-token-403'::bytea)) $$),
  '["teacher"]|0', 'the teacher''s package holds no course setting');

-- 9. The rows only go forward, are never removed, and a token is never put back.
SELECT throws_ok($$ UPDATE app.my_data_export SET status = 'ready', downloaded_at = NULL,
                    token_hash = sha256('vracen-403'::bytea) WHERE id = '00000000-0000-4000-8000-0000000004e1' $$,
  'ZD403', 'append-only row', 'an expired export does not open again');
SELECT throws_ok(format($$ UPDATE app.my_data_export SET user_id = %L WHERE status = 'ready' AND user_id = %L $$,
                        pg_temp.id('dora'), pg_temp.id('boris')),
  'ZD403', 'append-only row', 'an export never moves to another person');
SELECT throws_ok($$ DELETE FROM app.my_data_export WHERE id = '00000000-0000-4000-8000-0000000004e1' $$,
  'ZD403', 'append-only row', 'a request is never removed');
SELECT throws_ok('TRUNCATE app.my_data_export', 'ZD403', 'append-only row', 'the table is never emptied');

SELECT * FROM finish();
ROLLBACK;
