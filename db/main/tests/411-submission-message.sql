-- ED-OGL-6-SRV (migration 20261225470000): the student's message to the
-- mentor with a submission. The overload app.request_submission(text, bigint,
-- text) records the message with the request its click wrote, answers the
-- message stored with the request it names (the first click binds), refuses a
-- text outside the revision text rule with nothing written, and leaves the
-- two-argument click unchanged. The table is append only and no runtime role
-- touches its rows. Personas of institution.inc and evidence-acceptance.inc;
-- every person, document, hash and message is invented.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
SELECT no_plan();

-- The click with a message: one column of its single answer row, as text.
CREATE FUNCTION pg_temp.click(p_actor text, p_revision bigint, p_message text, p_column text DEFAULT 'outcome')
RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format('SELECT coalesce(%I::text, ''-'') FROM app.request_submission(%L, %s, %L)',
    p_column, 'doc-a', coalesce(p_revision::text, 'NULL'), p_message))
$$;
CREATE FUNCTION pg_temp.rows() RETURNS text LANGUAGE sql AS $$
  SELECT (SELECT count(*) FROM evidence.submission_request) || '|'
      || (SELECT count(*) FROM evidence.submission_request_message)
$$;

-- 1. Catalogue: the table, its owner, RLS and triggers; the functions and who calls them.
SELECT is(
  (SELECT format('%s|%s|%s', c.relrowsecurity, c.relforcerowsecurity, c.relowner::regrole)
     FROM pg_class c WHERE c.oid = 'evidence.submission_request_message'::regclass),
  't|t|ductus_evidence', 'the message table belongs to the evidence role, with RLS enabled and forced');
SELECT set_eq(
  $$ SELECT policyname || ':' || cmd || ':' || array_to_string(roles, ',') FROM pg_policies
      WHERE schemaname = 'evidence' AND tablename = 'submission_request_message' $$,
  ARRAY['evidence_submission_request_message_owner:ALL:ductus_evidence'],
  'the only policy is the owner''s');
SELECT is_empty(
  $$ SELECT r || ':' || p
       FROM unnest(ARRAY['ductus_app','ductus_migrator','ductus_identity','ductus_auth','ductus_worker',
                         'ductus_retention','ductus_test_stranger']) AS r
       CROSS JOIN unnest(ARRAY['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER']) AS p
      WHERE has_table_privilege(r, 'evidence.submission_request_message', p)
         OR has_any_column_privilege(r, 'evidence.submission_request_message', 'SELECT') $$,
  'no runtime role reads or writes the messages directly');
SELECT set_eq(
  $$ SELECT g.tgname::text FROM pg_trigger g
      WHERE g.tgrelid = 'evidence.submission_request_message'::regclass AND NOT g.tgisinternal
        AND g.tgfoid = 'evidence.reject_append_only_change()'::regprocedure $$,
  ARRAY['submission_request_message_append_only', 'submission_request_message_no_truncate'],
  'the table is append only: update, delete and truncate are refused');
SELECT is(
  (SELECT format('%s|%s|%s', p.prosecdef, p.proowner::regrole, array_to_string(p.proconfig, ','))
     FROM pg_proc p WHERE p.oid = 'app.request_submission(text,bigint,text)'::regprocedure),
  't|ductus_evidence|search_path=""', 'the overload is a definer of the evidence role with an empty search_path');
SELECT is(
  (SELECT array_to_string(proargnames, ',') FROM pg_proc
    WHERE oid = 'app.request_submission(text,bigint,text)'::regprocedure),
  'p_document_id,p_revision,p_message,outcome,submission_request_id,requested_at,revision,assignment_version,message',
  'it takes the document, the revision and the message: no identity, institution or time');
SELECT set_eq(
  $$ SELECT r || ':' || f
       FROM unnest(ARRAY['ductus_app','ductus_identity','ductus_auth','ductus_worker','ductus_retention',
                         'ductus_test_stranger','public']) AS r
       CROSS JOIN unnest(ARRAY['app.request_submission(text,bigint,text)', 'evidence.is_submission_message(text)']) AS f
      WHERE has_function_privilege(r, f, 'EXECUTE') $$,
  ARRAY['ductus_app:app.request_submission(text,bigint,text)'],
  'only the web role calls the overload; the text rule stays with the owner');
SELECT is(
  (SELECT pg_get_constraintdef(c.oid) FROM pg_constraint c
    WHERE c.conrelid = 'evidence.submission_request_message'::regclass AND c.contype = 'f'),
  'FOREIGN KEY (request_id, institution_id, principal_id) REFERENCES evidence.submission_request(id, institution_id, principal_id)',
  'a message belongs to one request, in its institution and of its principal; nothing cascades');

-- 2. The text rule is the rule of every revision text, value for value.
SELECT is_empty(
  $$ SELECT t FROM unnest(ARRAY[
       'Poruka mentoru.', 'a', '', ' ', E'\n\t', repeat('x', 2000), repeat('x', 2001),
       repeat(U&'\+01D11E', 2000), repeat(U&'\+01D11E', 2001), E'prvi red\ndrugi red', E'a\u0001b',
       E'a\u007Fb', U&'a\202Eb', U&'a\2066b', 'e' || U&'\0301', U&'\00E9', U&'\200B', U&'\3000', U&'\FEFF x'
     ]) AS t
      WHERE coalesce(evidence.is_submission_message(t), false)
            IS DISTINCT FROM coalesce(collaboration.is_revision_text(t), false) $$,
  'evidence.is_submission_message answers as collaboration.is_revision_text');
SELECT ok(NOT coalesce(evidence.is_submission_message(NULL), false), 'no text is not a message');

-- 3. Refusals write nothing.
SELECT is(pg_temp.click('anon', 0, 'Poruka mentoru.'), 'unauthorized', 'an anonymous session is refused');
SELECT is(pg_temp.click('ana', 0, repeat('x', 2001)), 'invalid', 'a message over 2000 code points is invalid');
SELECT is(pg_temp.click('ana', 0, 'e' || U&'\0301'), 'invalid', 'a message that is not NFC is invalid');
SELECT is(pg_temp.click('ana', 0, E' \n '), 'invalid', 'a message without a visible character is invalid');
SELECT is(pg_temp.click('ana', 0, E'a\u0007b'), 'invalid', 'a message with a control character is invalid');
SELECT is(pg_temp.click('ana', 0, ''), 'invalid', 'an empty message is invalid (none is null)');
SELECT is(pg_temp.click('ana', 0, 'Poruka mentoru.'), 'no_evidence',
  'the click itself still decides: a work with nothing committed is not requested');
SELECT is(pg_temp.click('tomo', 0, 'Poruka mentoru.'), 'unauthorized', 'another institution''s student gets the foreign answer');
SELECT is(pg_temp.rows(), '0|0', 'no refusal wrote a request or a message');

-- Ana commits revision 1 (content hash d...d).
SELECT is(pg_temp.call('ana','pkg-a','request-1',pg_temp.descriptor(),0,repeat('a',64),repeat('d',64),repeat('b',64)),
  'reserved', 'fixture: Ana commits revision 1');
SELECT is(pg_temp.click('ana', 1, repeat('x', 2001)), 'invalid', 'an invalid message is refused before the click');
SELECT is(pg_temp.rows(), '0|0', 'and nothing is written for it');

-- 4. Without a message: the request, no message row, the answer null.
SAVEPOINT without_message;
SELECT is(pg_temp.click('ana', 1, NULL), 'requested', 'a click without a message is requested');
SELECT is(pg_temp.click('ana', 1, NULL, 'message'), '-', 'its answer carries no message');
SELECT is(pg_temp.rows(), '1|0', 'no message is no row, never an empty one');
ROLLBACK TO SAVEPOINT without_message;

-- 5. With a message: recorded with the request it wrote; the first click binds.
SELECT is(pg_temp.click('ana', 1, E'Poruka mentoru:\nmolim pregled uvoda.'), 'requested', 'the click with a message is requested');
SELECT is(pg_temp.rows(), '1|1', 'the request and its message are written together');
SELECT is(
  (SELECT m.message || '|' || (m.principal_id = pg_temp.id('ana'))::text || '|' || (m.institution_id = pg_temp.id('fak_a'))::text
     FROM evidence.submission_request_message m
     JOIN evidence.submission_request q ON q.id = m.request_id),
  E'Poruka mentoru:\nmolim pregled uvoda.|true|true', 'the message is stored as given, with the request''s principal and institution');
SELECT is(pg_temp.click('ana', 1, 'Druga poruka.'), 'existing', 'a repeated click names the same request');
SELECT is(pg_temp.click('ana', 1, 'Druga poruka.', 'message'), E'Poruka mentoru:\nmolim pregled uvoda.',
  'and answers the first message, never the new one');
SELECT is(pg_temp.click('ana', 1, NULL, 'message'), E'Poruka mentoru:\nmolim pregled uvoda.',
  'a repeated click without a message answers the first message too');
SELECT is(pg_temp.rows(), '1|1', 'repeated clicks write nothing');
SELECT is(pg_temp.ask('ana', $$ SELECT outcome FROM app.request_submission('doc-a', 1) $$), 'existing',
  'the two-argument click is unchanged and names the same request');
SELECT is(pg_temp.click('boris', 1, 'Tuđa poruka.'), 'unauthorized', 'another student of the institution gets the foreign answer');
SELECT is(pg_temp.click('boris', 1, 'Tuđa poruka.', 'message'), '-', 'and never reads Ana''s message');
SELECT is(pg_temp.click('vesna', 1, NULL, 'message'), '-', 'nor does the teacher, through the click');

-- 6. Nobody changes a message, not even the owner, and the web role never writes one.
SELECT matches(pg_temp.ask('ana', $$ INSERT INTO evidence.submission_request_message (request_id, institution_id, principal_id, message)
     SELECT id, institution_id, principal_id, 'Podmetnuta poruka.' FROM evidence.submission_request RETURNING 1 $$),
  '^42501:', 'the web role cannot write a message directly');
SELECT matches(pg_temp.ask_as('ductus_evidence', 'ana', $$ UPDATE evidence.submission_request_message SET message = 'Izmijenjeno.' RETURNING 1 $$),
  '^ZD403:', 'the owner cannot change a message');
SELECT matches(pg_temp.ask_as('ductus_evidence', 'ana', $$ DELETE FROM evidence.submission_request_message RETURNING 1 $$),
  '^ZD403:', 'the owner cannot delete a message');
SELECT matches(pg_temp.ask_as('ductus_evidence', 'ana', $$ TRUNCATE evidence.submission_request_message $$),
  '^ZD403:', 'the owner cannot truncate the messages');
SELECT matches(pg_temp.ask_as('ductus_evidence', 'ana', $$ INSERT INTO evidence.submission_request_message (request_id, institution_id, principal_id, message)
     SELECT id, institution_id, principal_id, '' FROM evidence.submission_request RETURNING 1 $$),
  '^(23505|23514):', 'the table refuses a second or an empty message');

-- 7. A mistaken grant to the web role still reads and writes nothing: the refusal is RLS, not the grant.
GRANT USAGE ON SCHEMA evidence TO ductus_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON evidence.submission_request_message TO ductus_app;
SELECT is(pg_temp.ask('ana', 'SELECT count(*)::text FROM evidence.submission_request_message'), '0',
  'mistaken grant: SELECT sees 0 rows');
SELECT is(pg_temp.ask('ana', $$ WITH x AS (UPDATE evidence.submission_request_message SET message = message RETURNING 1)
     SELECT count(*)::text FROM x $$), '0', 'mistaken grant: UPDATE touches 0 rows');
SELECT is(pg_temp.ask('ana', $$ WITH x AS (DELETE FROM evidence.submission_request_message RETURNING 1)
     SELECT count(*)::text FROM x $$), '0', 'mistaken grant: DELETE touches 0 rows');
SELECT matches(pg_temp.ask('ana', $$ INSERT INTO evidence.submission_request_message (request_id, institution_id, principal_id, message)
     VALUES (gen_random_uuid(), pg_temp.id('fak_a'), pg_temp.id('ana'), 'Podmetnuta poruka.') RETURNING 1 $$),
  '^42501:.*row-level security', 'mistaken grant: INSERT refused by RLS');
REVOKE ALL ON evidence.submission_request_message FROM ductus_app;
REVOKE USAGE ON SCHEMA evidence FROM ductus_app;
SELECT is(pg_temp.rows(), '1|1', 'the mistaken grant changed nothing');

SELECT * FROM finish();
ROLLBACK;
