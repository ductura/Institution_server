-- PROC-DODATAK-SRV (Ductus#2064, Ustav v1.13 C-14, C-45, N-1): the reception of
-- the add-in for Word and the extension for LibreOffice. The tables
-- institution.addin_link and institution.addin_record belong to the identity
-- role and have no privilege for any other role; the eight app.addin_* RPCs are
-- the only way in. The student of a work (of the assignment's course or of its
-- mentorship) creates a short-lived code, the add-in pairs with its SHA-256 and
-- then sends snapshots and the length of pastes with the SHA-256 of its token.
-- Personas of institution.inc and mentorship.inc; every person, text and code
-- is invented.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/institution.inc
\ir fixtures/mentorship.inc
SELECT no_plan();

-- SHA-256 (hex) of invented codes and tokens, as the server would make them.
INSERT INTO ref
SELECT 'h_' || n, encode(sha256(convert_to('demo-' || n, 'UTF8')), 'hex')
FROM unnest(ARRAY['c1', 'c2', 'c3', 'c4', 'c5', 'cd1', 'cd2', 'cexp', 'clate', 'cm', 'cm2',
                  't1', 't2', 'td', 'tm', 'tx', 'tu']) AS n;
INSERT INTO ref VALUES ('bad_hash', 'not-a-hash'), ('upper_hash', repeat('A', 64));
CREATE TEMP TABLE v (name text PRIMARY KEY, val text);
-- The result of a student RPC as one line, or "SQLSTATE: message".
CREATE FUNCTION pg_temp.state(p_actor text, p_fn text) RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, 'SELECT string_agg(state || ''/'' || coalesce(source, ''-''), '','') FROM ' || p_fn)
$$;
CREATE FUNCTION pg_temp.code(p_result text) RETURNS text
LANGUAGE sql IMMUTABLE AS $$ SELECT left(p_result, 5) $$;
-- The owner role's own statement (the test role is a superuser; the owner is what the RPCs run as).
CREATE FUNCTION pg_temp.own(p_sql text) RETURNS text
LANGUAGE sql AS $$ SELECT pg_temp.ask_as('ductus_identity', 'anon', p_sql) $$;

-- 1. The catalogue: tables, owner, forced row security, the one policy, no privilege.
SELECT ok(
  (SELECT bool_and(c.relrowsecurity AND c.relforcerowsecurity AND c.relowner = 'ductus_identity'::regrole)
   FROM pg_class c WHERE c.oid IN ('institution.addin_link'::regclass, 'institution.addin_record'::regclass)),
  'addin_link and addin_record have ENABLE and FORCE ROW LEVEL SECURITY and belong to ductus_identity');
SELECT is(
  (SELECT string_agg(c.relname || ': ' || pol.polname || ' ' || pol.polcmd::text || ' ' || array_to_string(pol.polroles::regrole[], ','),
                     ' | ' ORDER BY c.relname)
   FROM pg_policy pol JOIN pg_class c ON c.oid = pol.polrelid
   WHERE c.oid IN ('institution.addin_link'::regclass, 'institution.addin_record'::regclass)),
  'addin_link: addin_link_owner * ductus_identity | addin_record: addin_record_owner * ductus_identity',
  'the only policy of each is the owner role''s, for every command');
SELECT is_empty(
  $$ SELECT c.relname || ' ' || coalesce(a.grantee::regrole::text, 'public')
     FROM pg_class c CROSS JOIN LATERAL aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) a
     WHERE c.oid IN ('institution.addin_link'::regclass, 'institution.addin_record'::regclass)
       AND a.grantee <> 'ductus_identity'::regrole $$,
  'no role but the owner holds a privilege on either table (not ductus_app, not PUBLIC)');
SELECT ok(
  NOT has_table_privilege('ductus_app', 'institution.addin_link', 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
  AND NOT has_table_privilege('ductus_app', 'institution.addin_record', 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
  AND NOT has_table_privilege('ductus_app', 'institution.addin_link', 'SELECT') AND NOT has_table_privilege('ductus_app', 'institution.addin_record', 'SELECT')
  AND NOT has_table_privilege('ductus_app', 'institution.addin_link', 'INSERT') AND NOT has_table_privilege('ductus_app', 'institution.addin_record', 'INSERT')
  AND NOT has_table_privilege('ductus_app', 'institution.addin_link', 'UPDATE') AND NOT has_table_privilege('ductus_app', 'institution.addin_record', 'DELETE'),
  'ductus_app has no table privilege on addin_link or addin_record');
SELECT is(pg_temp.ask('ana', 'SELECT count(*)::text FROM institution.addin_link'),
  '42501: permission denied for table addin_link', 'ductus_app cannot read addin_link');
SELECT is(pg_temp.ask('ana', 'SELECT count(*)::text FROM institution.addin_record'),
  '42501: permission denied for table addin_record', 'ductus_app cannot read addin_record');
SELECT is(
  (SELECT string_agg(p.oid::regprocedure::text, ' | ' ORDER BY p.proname)
   FROM pg_proc p WHERE p.pronamespace = 'app'::regnamespace AND p.proname LIKE 'addin\_%'
     AND p.prosecdef AND has_function_privilege('ductus_app', p.oid, 'EXECUTE') AND NOT has_function_privilege('public', p.oid, 'EXECUTE')
     AND p.proconfig = ARRAY['search_path=""'] ),
  'app.addin_link_create(uuid,text) | app.addin_link_current(uuid) | app.addin_link_revoke(uuid) | app.addin_pair(text,text,text) | app.addin_record_add(text,text,text,text,integer) | app.addin_record_add_with_key(text,uuid,text,text,text,integer) | app.addin_record_read(uuid,uuid) | app.addin_records(uuid,integer)',
  'eight SECURITY DEFINER RPCs with an empty search_path for ductus_app, none for PUBLIC');
SELECT is_empty(
  $$ SELECT p.oid::regprocedure::text FROM pg_proc p
     WHERE p.pronamespace IN ('institution'::regnamespace, 'app'::regnamespace) AND p.proname ~ '^addin_'
       AND p.proname NOT IN ('addin_link_create', 'addin_link_current', 'addin_link_revoke', 'addin_records',
                             'addin_record_read', 'addin_pair', 'addin_record_add',
                             'addin_record_add_with_key')
       AND (has_function_privilege('ductus_app', p.oid, 'EXECUTE') OR has_function_privilege('public', p.oid, 'EXECUTE')) $$,
  'the helpers (guards, relation check, actor, state) are for neither ductus_app nor PUBLIC');

-- 2. No session: every student RPC is ZD401.
SELECT is(pg_temp.ask('anon', 'SELECT * FROM app.addin_link_create({z1}, {h_c1})'), 'ZD401: not authenticated', 'create needs a session');
SELECT is(pg_temp.ask('anon', 'SELECT * FROM app.addin_link_current({z1})'), 'ZD401: not authenticated', 'current needs a session');
SELECT is(pg_temp.ask('anon', 'SELECT * FROM app.addin_link_revoke({z1})'), 'ZD401: not authenticated', 'revoke needs a session');
SELECT is(pg_temp.ask('anon', 'SELECT * FROM app.addin_records({z1}, 10)'), 'ZD401: not authenticated', 'records need a session');
SELECT is(pg_temp.ask('anon', 'SELECT * FROM app.addin_record_read({z1}, {z1})'), 'ZD401: not authenticated', 'record_read needs a session');
SELECT is(pg_temp.ask('expired', 'SELECT * FROM app.addin_link_create({z1}, {h_c1})'), 'ZD401: not authenticated', 'an expired session is no session');

-- 3. Not the student of the work: ZD403, one answer for every kind of stranger.
SELECT is(pg_temp.ask(a.actor, 'SELECT * FROM app.addin_link_create({z1}, {h_c1})'), 'ZD403: forbidden',
  format('%s is not a student of z1: create is ZD403', a.actor))
FROM (VALUES (1, 'vesna'), (2, 'marko'), (3, 'iva'), (4, 'boris'), (5, 'nina'), (6, 'lea'), (7, 'petra'), (8, 'tomo')) AS a (k, actor)
ORDER BY a.k;
SELECT is(pg_temp.ask('ana', 'SELECT * FROM app.addin_link_create({z2}, {h_c1})'), 'ZD403: forbidden', 'a student of K1 is not a student of z2 (another course)');
SELECT is(pg_temp.ask('ana', 'SELECT * FROM app.addin_link_create({z3}, {h_c1})'), 'ZD403: forbidden', 'nor of z3 (another institution)');
SELECT is(pg_temp.ask('ana', 'SELECT * FROM app.addin_link_create({nobody}, {h_c1})'), 'ZD403: forbidden', 'an unknown assignment is the same ZD403');
SELECT is(pg_temp.ask('ana', 'SELECT * FROM app.addin_link_create(NULL, {h_c1})'), 'ZD403: forbidden', 'no assignment is the same ZD403');
SELECT is(pg_temp.ask('vesna', 'SELECT * FROM app.addin_link_current({z1})'), 'ZD403: forbidden', 'the teacher of the work does not read the link');
SELECT is(pg_temp.ask('vesna', 'SELECT * FROM app.addin_records({z1}, 10)'), 'ZD403: forbidden', 'the teacher of the work does not read the records');
SELECT is(pg_temp.ask('vesna', 'SELECT * FROM app.addin_link_revoke({z1})'), 'ZD403: forbidden', 'the teacher of the work does not revoke');
SELECT is(pg_temp.ask('vesna', 'SELECT * FROM app.addin_record_read({z1}, {z1})'), 'ZD403: forbidden', 'the teacher of the work does not read a record');

-- 4. Another student of the course, before Ana has any link: nothing of hers to see.
SELECT is(pg_temp.ask('dora', 'SELECT count(*)::text FROM app.addin_link_current({z1})'), '0', 'Dora has no live link: current answers no row');
SELECT is(pg_temp.ask('dora', 'SELECT count(*)::text FROM app.addin_records({z1}, 10)'), '0', 'Dora has no record');
SELECT is(pg_temp.ask('dora', 'SELECT * FROM app.addin_link_revoke({z1})'), 'ZD404: not found', 'nothing to revoke');

-- 5. Ana creates a link: pending, then a second create replaces the pending one.
SELECT is(pg_temp.ask('ana', 'SELECT * FROM app.addin_link_create({z1}, {bad_hash})'), 'ZD422: invalid input', 'a code hash must be 64 lower-case hex characters');
SELECT is(pg_temp.ask('ana', 'SELECT * FROM app.addin_link_create({z1}, {upper_hash})'), 'ZD422: invalid input', 'upper case is not the hash the server makes');
SELECT is(pg_temp.ask('ana', 'SELECT * FROM app.addin_link_create({z1}, NULL)'), 'ZD422: invalid input', 'no hash is invalid');
SELECT is(pg_temp.state('ana', 'app.addin_link_create({z1}, {h_c1})'), 'pending/-', 'create answers a pending link without a source');
INSERT INTO v SELECT 'link1', id::text FROM institution.addin_link WHERE code_hash = (SELECT val FROM ref WHERE name = 'h_c1');
SELECT is(pg_temp.state('ana', 'app.addin_link_current({z1})'), 'pending/-', 'current answers the pending link');
SELECT is(pg_temp.ask('ana', 'SELECT (code_expires_at - created_at)::text FROM app.addin_link_current({z1})'), '00:10:00',
  'the code is valid for ten minutes');
SELECT is(pg_temp.state('ana', 'app.addin_link_create({z1}, {h_c2})'), 'pending/-', 'a second create while pending answers a new pending link');
SELECT isnt((SELECT val FROM v WHERE name = 'link1'),
  (SELECT id::text FROM institution.addin_link WHERE code_hash = (SELECT val FROM ref WHERE name = 'h_c2')), 'it is another link');
SELECT isnt((SELECT revoked_at FROM institution.addin_link WHERE id = (SELECT val::uuid FROM v WHERE name = 'link1')), NULL,
  'the old pending link is revoked');
SELECT is(pg_temp.ask('ana', 'SELECT count(*)::text FROM app.addin_link_current({z1})'), '1', 'current is one row: the new link');
SELECT is((SELECT count(*)::int FROM institution.addin_link WHERE assignment_id = pg_temp.id('z1') AND revoked_at IS NULL), 1, 'one live link per work');

-- 6. Pairing: refusals first (a refusal changes nothing), then the code works once.
SELECT is(pg_temp.ask('anon', 'SELECT * FROM app.addin_pair({h_c1}, {h_t1}, ''addin_word'')'), 'ZD404: not found', 'the revoked code is ZD404');
SELECT is(pg_temp.ask('anon', 'SELECT * FROM app.addin_pair({h_c5}, {h_t1}, ''addin_word'')'), 'ZD404: not found', 'an unknown code is the same ZD404');
SELECT is(pg_temp.ask('anon', 'SELECT * FROM app.addin_pair({h_c2}, {h_t1}, ''addin_excel'')'), 'ZD422: invalid input', 'an unknown source is ZD422');
SELECT is(pg_temp.ask('anon', 'SELECT * FROM app.addin_pair({h_c2}, {h_t1}, NULL)'), 'ZD422: invalid input', 'no source is ZD422');
SELECT is(pg_temp.ask('anon', 'SELECT * FROM app.addin_pair({bad_hash}, {h_t1}, ''addin_word'')'), 'ZD422: invalid input', 'a malformed code hash is ZD422');
SELECT is(pg_temp.ask('anon', 'SELECT * FROM app.addin_pair({h_c2}, {bad_hash}, ''addin_word'')'), 'ZD422: invalid input', 'a malformed token hash is ZD422');
SELECT is(pg_temp.state('ana', 'app.addin_link_current({z1})'), 'pending/-', 'the refused pairings left the link pending');
SELECT is(pg_temp.ask('anon', 'SELECT source || '','' || (assignment_id = {z1}::uuid) FROM app.addin_pair({h_c2}, {h_t1}, ''addin_word'')'),
  'addin_word,true', 'the right code pairs the link with its source and answers the work (no session needed)');
SELECT is(pg_temp.state('ana', 'app.addin_link_current({z1})'), 'paired/addin_word', 'the link is paired with the source');
SELECT is(pg_temp.ask('anon', 'SELECT * FROM app.addin_pair({h_c2}, {h_t2}, ''addin_word'')'), 'ZD404: not found', 'the same code a second time is ZD404 (used)');
SELECT is(pg_temp.ask('anon', 'SELECT * FROM app.addin_pair({h_c2}, {h_t2}, ''addin_libreoffice'')'), 'ZD404: not found', 'it does not pair another source either');
SELECT is((SELECT token_hash FROM institution.addin_link WHERE code_hash = (SELECT val FROM ref WHERE name = 'h_c2')),
  (SELECT val FROM ref WHERE name = 'h_t1'), 'the token of the first pairing stays');

-- 7. While paired: create is ZD409.
SELECT is(pg_temp.ask('ana', 'SELECT * FROM app.addin_link_create({z1}, {h_c3})'), 'ZD409: conflict', 'create while paired is ZD409');
SELECT is(pg_temp.ask('ana', 'SELECT * FROM app.addin_link_create({z1}, {bad_hash})'), 'ZD422: invalid input', 'an invalid hash is refused before the conflict');
SELECT is(pg_temp.state('ana', 'app.addin_link_current({z1})'), 'paired/addin_word', 'the paired link is untouched');

-- 8. The add-in sends records over its token.
SELECT is(pg_temp.ask('anon', 'SELECT * FROM app.addin_record_add({h_tu}, ''paste'', NULL, NULL, 12)'), 'ZD401: not authenticated', 'an unknown token is ZD401');
SELECT is(pg_temp.ask('anon', 'SELECT * FROM app.addin_record_add(NULL, ''paste'', NULL, NULL, 12)'), 'ZD401: not authenticated', 'no token is ZD401');
SELECT is(pg_temp.ask('anon', 'SELECT * FROM app.addin_record_add({bad_hash}, ''paste'', NULL, NULL, 12)'), 'ZD401: not authenticated', 'a malformed token is ZD401');
SELECT is(pg_temp.ask('anon', 'SELECT * FROM app.addin_record_add({h_c2}, ''paste'', NULL, NULL, 12)'), 'ZD401: not authenticated', 'the code is not a token');
SELECT is(pg_temp.ask('anon', 'SELECT source FROM app.addin_record_add({h_t1}, ''snapshot'', ''save'', ''Izmišljeni tekst'', NULL)'),
  'addin_word', 'a snapshot is accepted and answers its source');
INSERT INTO v SELECT 'snap1', r.id::text FROM institution.addin_record r WHERE r.kind = 'snapshot';
SELECT is((SELECT characters FROM institution.addin_record WHERE id = (SELECT val::uuid FROM v WHERE name = 'snap1')), 16,
  'characters is the length in characters of the text counted by the server (not its bytes)');
SELECT is((SELECT trigger || '/' || body FROM institution.addin_record WHERE id = (SELECT val::uuid FROM v WHERE name = 'snap1')),
  'save/Izmišljeni tekst', 'the whole text is kept with its trigger');
SELECT is(pg_temp.ask('anon', 'SELECT * FROM app.addin_record_add({h_t1}, ''snapshot'', ''interval'', ''Drugi tekst'', NULL)'),
  'ZD429: too many requests', 'a second snapshot within ten seconds is ZD429');
SELECT is(pg_temp.ask('anon', 'SELECT source FROM app.addin_record_add({h_t1}, ''paste'', NULL, NULL, 12)'), 'addin_word',
  'a paste with its length is accepted (the rate limit is for snapshots)');
INSERT INTO v SELECT 'paste1', r.id::text FROM institution.addin_record r WHERE r.kind = 'paste';
SELECT is((SELECT coalesce(trigger, '-') || '/' || coalesce(body, '-') || '/' || characters FROM institution.addin_record WHERE id = (SELECT val::uuid FROM v WHERE name = 'paste1')),
  '-/-/12', 'a paste keeps its length and no text');
SELECT is(pg_temp.ask('anon', 'SELECT * FROM app.addin_record_add({h_t1}, ''paste'', NULL, ''Zalijepljeni tekst'', 12)'), 'ZD422: invalid input', 'a paste with a body is ZD422');
SELECT is(pg_temp.ask('anon', 'SELECT * FROM app.addin_record_add({h_t1}, ''paste'', ''save'', NULL, 12)'), 'ZD422: invalid input', 'a paste with a trigger is ZD422');
SELECT is(pg_temp.ask('anon', 'SELECT * FROM app.addin_record_add({h_t1}, ''paste'', NULL, NULL, 0)'), 'ZD422: invalid input', 'a paste of 0 characters is ZD422');
SELECT is(pg_temp.ask('anon', 'SELECT * FROM app.addin_record_add({h_t1}, ''paste'', NULL, NULL, -3)'), 'ZD422: invalid input', 'a paste of negative length is ZD422');
SELECT is(pg_temp.ask('anon', 'SELECT * FROM app.addin_record_add({h_t1}, ''paste'', NULL, NULL, 10000001)'), 'ZD422: invalid input', 'a paste above 10 000 000 is ZD422');
SELECT is(pg_temp.ask('anon', 'SELECT * FROM app.addin_record_add({h_t1}, ''paste'', NULL, NULL, NULL)'), 'ZD422: invalid input', 'a paste without length is ZD422');
SELECT is(pg_temp.ask('anon', 'SELECT * FROM app.addin_record_add({h_t1}, ''keys'', NULL, NULL, 5)'), 'ZD422: invalid input', 'an unknown kind is ZD422');
SELECT is(pg_temp.ask('anon', 'SELECT * FROM app.addin_record_add({h_t1}, NULL, NULL, NULL, 5)'), 'ZD422: invalid input', 'no kind is ZD422');
SELECT is(pg_temp.ask('anon', 'SELECT * FROM app.addin_record_add({h_t1}, ''snapshot'', ''save'', ''Tekst'', 5)'), 'ZD422: invalid input',
  'a snapshot with characters given is ZD422 (the server counts them)');
SELECT is(pg_temp.ask('anon', 'SELECT * FROM app.addin_record_add({h_t1}, ''snapshot'', ''shutdown'', ''Tekst'', NULL)'), 'ZD422: invalid input', 'an unknown trigger is ZD422');
SELECT is(pg_temp.ask('anon', 'SELECT * FROM app.addin_record_add({h_t1}, ''snapshot'', NULL, ''Tekst'', NULL)'), 'ZD422: invalid input', 'a snapshot without a trigger is ZD422');
SELECT is(pg_temp.ask('anon', 'SELECT * FROM app.addin_record_add({h_t1}, ''snapshot'', ''save'', NULL, NULL)'), 'ZD422: invalid input', 'a snapshot without text is ZD422');
SELECT is((SELECT count(*)::int FROM institution.addin_record), 2, 'the refusals wrote nothing: one snapshot and one paste');

-- 9. The student reads what was sent.
SELECT is(pg_temp.ask('ana', 'SELECT string_agg(kind || ''/'' || characters || ''/'' || source || ''/'' || total, '','') FROM app.addin_records({z1}, 10)'),
  'paste/12/addin_word/2,snapshot/16/addin_word/2', 'records come newest first with the total, and carry no text');
SELECT is(pg_temp.ask('ana', 'SELECT kind || ''/'' || total FROM app.addin_records({z1}, 1)'), 'paste/2', 'the limit cuts the list, the total stays');
SELECT is(pg_temp.ask('ana', 'SELECT * FROM app.addin_records({z1}, 0)'), 'ZD422: invalid input', 'limit 0 is ZD422');
SELECT is(pg_temp.ask('ana', 'SELECT * FROM app.addin_records({z1}, 501)'), 'ZD422: invalid input', 'limit 501 is ZD422');
SELECT is(pg_temp.ask('ana', 'SELECT * FROM app.addin_records({z1}, NULL)'), 'ZD422: invalid input', 'no limit is ZD422');
SELECT is(pg_temp.ask('ana', format('SELECT kind || ''/'' || trigger || ''/'' || characters || ''/'' || source || ''/'' || body FROM app.addin_record_read({z1}, %L)', (SELECT val FROM v WHERE name = 'snap1'))),
  'snapshot/save/16/addin_word/Izmišljeni tekst', 'a snapshot is read with its text');
SELECT is(pg_temp.ask('ana', format('SELECT kind || ''/'' || coalesce(trigger, ''-'') || ''/'' || characters || ''/'' || coalesce(body, ''<null>'') FROM app.addin_record_read({z1}, %L)', (SELECT val FROM v WHERE name = 'paste1'))),
  'paste/-/12/<null>', 'a paste is read with a null text');
SELECT is(pg_temp.ask('ana', 'SELECT * FROM app.addin_record_read({z1}, {nobody})'), 'ZD404: not found', 'an unknown record is ZD404');
SELECT is(pg_temp.ask('ana', 'SELECT * FROM app.addin_record_read({z1}, NULL)'), 'ZD404: not found', 'no record is ZD404');

-- 10. Another student of the course sees nothing of Ana's, and her link stays.
SELECT is(pg_temp.ask('dora', 'SELECT count(*)::text FROM app.addin_link_current({z1})'), '0', 'Dora''s current does not show Ana''s link');
SELECT is(pg_temp.ask('dora', 'SELECT count(*)::text FROM app.addin_records({z1}, 500)'), '0', 'Dora''s records do not show Ana''s');
SELECT is(pg_temp.ask('dora', format('SELECT * FROM app.addin_record_read({z1}, %L)', (SELECT val FROM v WHERE name = 'snap1'))), 'ZD404: not found',
  'Dora cannot read Ana''s record');
SELECT is(pg_temp.ask('dora', 'SELECT * FROM app.addin_link_revoke({z1})'), 'ZD404: not found', 'Dora cannot revoke Ana''s link');
SELECT is(pg_temp.ask('dora', 'SELECT * FROM app.addin_link_create({z2}, {h_cd1})'), 'ZD403: forbidden', 'Dora cannot link another course''s work');
SELECT is(pg_temp.state('ana', 'app.addin_link_current({z1})'), 'paired/addin_word', 'Ana''s link is still paired');

-- 11. An expired code (a link made past the guard, by the owner role) does not pair.
-- Dora has been on the course for an hour, so the code of twenty minutes ago is of this membership.
SELECT is(pg_temp.own(format($q$ WITH x AS (UPDATE institution.course_member SET member_from = now() - interval '1 hour' WHERE course_id = %L::uuid AND user_id = %L::uuid RETURNING 1) SELECT count(*)::text FROM x $q$,
    pg_temp.id('k1'), pg_temp.id('dora'))), '1', 'Dora has been on the course for an hour');
SELECT is(pg_temp.own(format($q$ WITH x AS (INSERT INTO institution.addin_link (institution_id, assignment_id, student_id, code_hash, created_at, code_expires_at)
    VALUES (%L::uuid, %L::uuid, %L::uuid, %L, now() - interval '20 minutes', now() - interval '10 minutes') RETURNING 1) SELECT count(*)::text FROM x $q$,
    pg_temp.id('fak_a'), pg_temp.id('z1'), pg_temp.id('dora'), (SELECT val FROM ref WHERE name = 'h_cexp'))), '1', 'an expired code is in place');
SELECT is(pg_temp.state('dora', 'app.addin_link_current({z1})'), 'expired/-', 'current names it expired');
SELECT is(pg_temp.ask('anon', 'SELECT * FROM app.addin_pair({h_cexp}, {h_td}, ''addin_word'')'), 'ZD404: not found', 'an expired code is ZD404');
SELECT is(pg_temp.state('dora', 'app.addin_link_create({z1}, {h_cd1})'), 'pending/-', 'create replaces the expired code with a pending one');
SELECT isnt((SELECT revoked_at FROM institution.addin_link WHERE code_hash = (SELECT val FROM ref WHERE name = 'h_cexp')), NULL, 'the expired one is revoked');

-- 12. Revoke: the link and its token stop at once.
SELECT is(pg_temp.state('dora', 'app.addin_link_revoke({z1})'), 'revoked/-', 'a pending link is revoked');
SELECT is(pg_temp.ask('anon', 'SELECT * FROM app.addin_pair({h_cd1}, {h_td}, ''addin_word'')'), 'ZD404: not found', 'a revoked code is ZD404');
SELECT is(pg_temp.ask('dora', 'SELECT * FROM app.addin_link_revoke({z1})'), 'ZD404: not found', 'revoke again is ZD404');
SELECT is(pg_temp.ask('ana', 'SELECT revoked_at IS NULL FROM app.addin_link_current({z1})'), 'true', 'Ana''s live link is not touched by Dora');
SELECT is(pg_temp.state('ana', 'app.addin_link_revoke({z1})'), 'revoked/addin_word', 'Ana revokes her paired link and sees its source');
SELECT is(pg_temp.ask('ana', 'SELECT * FROM app.addin_link_revoke({z1})'), 'ZD404: not found', 'revoke again is ZD404');
SELECT is(pg_temp.ask('anon', 'SELECT * FROM app.addin_record_add({h_t1}, ''paste'', NULL, NULL, 3)'), 'ZD401: not authenticated', 'the token of a revoked link is ZD401');
SELECT is(pg_temp.ask('anon', 'SELECT * FROM app.addin_record_add({h_t1}, ''snapshot'', ''save'', ''Tekst'', NULL)'), 'ZD401: not authenticated', 'also for a snapshot');
SELECT is(pg_temp.ask('ana', 'SELECT count(*)::text FROM app.addin_link_current({z1})'), '0', 'current answers no row after the revocation');
SELECT is(pg_temp.ask('ana', 'SELECT total::text FROM app.addin_records({z1}, 1)'), '2', 'the records of a revoked link stay readable');
SELECT is(pg_temp.ask('ana', format('SELECT body FROM app.addin_record_read({z1}, %L)', (SELECT val FROM v WHERE name = 'snap1'))), 'Izmišljeni tekst', 'and so does their text');
-- A new link of the same work, another source and token.
SELECT is(pg_temp.state('ana', 'app.addin_link_create({z1}, {h_c3})'), 'pending/-', 'Ana links the work again');
SELECT is(pg_temp.ask('anon', 'SELECT source FROM app.addin_pair({h_c3}, {h_t2}, ''addin_libreoffice'')'), 'addin_libreoffice', 'the extension for LibreOffice pairs');
SELECT is(pg_temp.ask('anon', 'SELECT source FROM app.addin_record_add({h_t2}, ''snapshot'', ''interval'', ''Novi izmišljeni tekst'', NULL)'), 'addin_libreoffice',
  'a snapshot over the second link (its own ten seconds)');
SELECT is(pg_temp.ask('ana', 'SELECT string_agg(kind || ''/'' || source, '','') || ''/'' || max(total) FROM app.addin_records({z1}, 10)'),
  'snapshot/addin_libreoffice,paste/addin_word,snapshot/addin_word/3', 'the records of both links are listed, newest first, each with its source');

-- 13. A student removed from the course: no record and no pairing.
SELECT is(pg_temp.state('dora', 'app.addin_link_create({z1}, {h_cd2})'), 'pending/-', 'Dora links the work');
SELECT is(pg_temp.ask('anon', 'SELECT source FROM app.addin_pair({h_cd2}, {h_td}, ''addin_word'')'), 'addin_word', 'and pairs');
SELECT is(pg_temp.ask('anon', 'SELECT source FROM app.addin_record_add({h_td}, ''paste'', NULL, NULL, 7)'), 'addin_word', 'and sends');
SELECT is(pg_temp.own(format($q$ WITH x AS (DELETE FROM institution.course_member WHERE course_id = %L::uuid AND user_id = %L::uuid RETURNING 1) SELECT count(*)::text FROM x $q$,
    pg_temp.id('k1'), pg_temp.id('dora'))), '1', 'Dora leaves the course');
SELECT is(pg_temp.ask('anon', 'SELECT * FROM app.addin_record_add({h_td}, ''paste'', NULL, NULL, 7)'), 'ZD401: not authenticated', 'a student no longer in the relation cannot send');
SELECT is(pg_temp.ask('anon', 'SELECT * FROM app.addin_record_add({h_td}, ''snapshot'', ''save'', ''Tekst'', NULL)'), 'ZD401: not authenticated', 'not a snapshot either');
SELECT is(pg_temp.ask('dora', 'SELECT * FROM app.addin_link_current({z1})'), 'ZD403: forbidden', 'nor does she read the link');
SELECT is(pg_temp.ask('dora', 'SELECT * FROM app.addin_records({z1}, 10)'), 'ZD403: forbidden', 'nor the records');
SELECT is(pg_temp.ask('dora', 'SELECT * FROM app.addin_link_create({z1}, {h_c4})'), 'ZD403: forbidden', 'nor create');
SELECT is(pg_temp.ask('dora', 'SELECT * FROM app.addin_link_revoke({z1})'), 'ZD403: forbidden', 'nor revoke');
-- A pending code of a student who left, made by the owner after the revocation, does not pair.
SELECT is(pg_temp.own(format($q$ WITH x AS (UPDATE institution.addin_link SET revoked_at = now() WHERE code_hash = %L RETURNING 1) SELECT count(*)::text FROM x $q$,
    (SELECT val FROM ref WHERE name = 'h_cd2'))), '1', 'the owner closes Dora''s paired link');
SELECT is(pg_temp.own(format($q$ WITH x AS (INSERT INTO institution.addin_link (institution_id, assignment_id, student_id, code_hash, code_expires_at)
    VALUES (%L::uuid, %L::uuid, %L::uuid, %L, now() + interval '10 minutes') RETURNING 1) SELECT count(*)::text FROM x $q$,
    pg_temp.id('fak_a'), pg_temp.id('z1'), pg_temp.id('dora'), (SELECT val FROM ref WHERE name = 'h_clate'))), '1', 'a pending code of Dora is in place');
SELECT is(pg_temp.ask('anon', 'SELECT * FROM app.addin_pair({h_clate}, {h_tx}, ''addin_word'')'), 'ZD404: not found', 'a student who left the course cannot pair');
SELECT is((SELECT paired_at IS NULL FROM institution.addin_link WHERE code_hash = (SELECT val FROM ref WHERE name = 'h_clate')), true, 'nothing was paired');

-- 14. The student of a mentorship (zm1 is Ana's master thesis, mentored by Marko).
SELECT is(pg_temp.ask('marko', 'SELECT * FROM app.addin_link_create({zm1}, {h_cm})'), 'ZD403: forbidden', 'the mentor is not the student of the work');
SELECT is(pg_temp.ask('dora', 'SELECT * FROM app.addin_link_create({zm1}, {h_cm})'), 'ZD403: forbidden', 'another student is not');
SELECT is(pg_temp.state('ana', 'app.addin_link_create({zm1}, {h_cm})'), 'pending/-', 'the student of a mentorship creates a link');
SELECT is(pg_temp.ask('anon', 'SELECT source FROM app.addin_pair({h_cm}, {h_tm}, ''addin_word'')'), 'addin_word', 'it pairs');
SELECT is(pg_temp.ask('anon', 'SELECT source FROM app.addin_record_add({h_tm}, ''paste'', NULL, NULL, 9)'), 'addin_word', 'it sends');
SELECT is(pg_temp.ask('ana', 'SELECT total::text FROM app.addin_records({zm1}, 10)'), '1', 'the records of the mentorship work are its own');
SELECT is(pg_temp.ask('ana', 'SELECT max(total)::text FROM app.addin_records({z1}, 10)'), '3', 'and the course work keeps its three');
SELECT is(pg_temp.ask('marko', 'SELECT * FROM app.addin_records({zm1}, 10)'), 'ZD403: forbidden', 'the mentor does not read them');

-- 15. The tables hold only what the guard lets through, for the owner too.
SELECT is(pg_temp.own('WITH x AS (UPDATE institution.addin_record SET characters = characters + 1 RETURNING 1) SELECT count(*)::text FROM x'),
  'ZD409: conflict', 'a record is never updated');
SELECT is(pg_temp.own('WITH x AS (DELETE FROM institution.addin_record RETURNING 1) SELECT count(*)::text FROM x'),
  'ZD409: conflict', 'a record is never deleted');
SELECT is(pg_temp.own('WITH x AS (UPDATE institution.addin_link SET code_hash = repeat(''a'', 64) RETURNING 1) SELECT count(*)::text FROM x'),
  'ZD409: conflict', 'the code hash of a link never changes');
SELECT is(pg_temp.own('WITH x AS (UPDATE institution.addin_link SET code_expires_at = code_expires_at + interval ''1 day'' RETURNING 1) SELECT count(*)::text FROM x'),
  'ZD409: conflict', 'the expiry of a code never changes');
SELECT is(pg_temp.own('WITH x AS (UPDATE institution.addin_link SET token_hash = repeat(''b'', 64) WHERE paired_at IS NOT NULL RETURNING 1) SELECT count(*)::text FROM x'),
  'ZD409: conflict', 'the token of a paired link never changes');
SELECT is(pg_temp.own('WITH x AS (UPDATE institution.addin_link SET revoked_at = NULL WHERE revoked_at IS NOT NULL RETURNING 1) SELECT count(*)::text FROM x'),
  'ZD409: conflict', 'a revoked link is not revived');
SELECT is(pg_temp.own('WITH x AS (UPDATE institution.addin_link SET revoked_at = now() + interval ''1 day'' WHERE revoked_at IS NOT NULL RETURNING 1) SELECT count(*)::text FROM x'),
  'ZD409: conflict', 'nor is its time of revocation moved');
SELECT is(pg_temp.own('WITH x AS (UPDATE institution.addin_link SET source = ''addin_libreoffice'' WHERE source = ''addin_word'' AND revoked_at IS NULL RETURNING 1) SELECT count(*)::text FROM x'),
  'ZD409: conflict', 'the source of a paired link never changes');
SELECT is(pg_temp.own('WITH x AS (DELETE FROM institution.addin_link RETURNING 1) SELECT count(*)::text FROM x'),
  'ZD409: conflict', 'a link is never deleted');
SELECT throws_ok($$ TRUNCATE institution.addin_record $$, 'ZD409', 'conflict', 'addin_record cannot be truncated');
-- addin_record references addin_link, so PostgreSQL refuses the truncation before the trigger (030 holds the trigger).
SELECT throws_ok($$ TRUNCATE institution.addin_link $$, '0A000', NULL, 'addin_link cannot be truncated');
SELECT is((SELECT count(*)::int FROM institution.addin_record), 5, 'the records are all still there');
-- The CHECKs hold the shape even for the owner.
SELECT is(left(pg_temp.own(format($q$ WITH x AS (INSERT INTO institution.addin_record (institution_id, link_id, kind, trigger, body, characters)
    VALUES (%L::uuid, (SELECT id FROM institution.addin_link LIMIT 1), 'snapshot', 'save', 'Tekst', 99) RETURNING 1) SELECT count(*)::text FROM x $q$, pg_temp.id('fak_a'))), 5),
  '23514', 'a snapshot whose length is not its text''s is refused by the table');
SELECT is(left(pg_temp.own(format($q$ WITH x AS (INSERT INTO institution.addin_record (institution_id, link_id, kind, characters)
    VALUES (%L::uuid, (SELECT id FROM institution.addin_link LIMIT 1), 'paste', 0) RETURNING 1) SELECT count(*)::text FROM x $q$, pg_temp.id('fak_a'))), 5),
  '23514', 'a paste of no characters is refused by the table');
SELECT is(left(pg_temp.own(format($q$ WITH x AS (INSERT INTO institution.addin_record (institution_id, link_id, kind, characters)
    VALUES (%L::uuid, (SELECT id FROM institution.addin_link LIMIT 1), 'keystrokes', 4) RETURNING 1) SELECT count(*)::text FROM x $q$, pg_temp.id('fak_a'))), 5),
  '23514', 'the table has no kind for anything but a snapshot or a paste');

SELECT * FROM finish();
ROLLBACK;
