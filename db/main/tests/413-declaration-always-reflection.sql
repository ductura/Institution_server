-- AI-IZJAVA-UVIJEK-SRV (20261227200000): (1) for an institution that
-- publishes a declaration form the declaration is required with every
-- submission: app.require_declaration_for_form, called by the web process
-- before it reads or saves a declaration and through
-- declaration.submission_gate_for_form before a submission, sets the switch of
-- the assignment to true for its student or teacher and never to false, and
-- the triggers then refuse a request without a fresh declaration; without a
-- form nothing changes. (2) The student's optional reflection is saved with
-- the declaration (save_statement_reflected), bound to one statement row
-- outside the hashed payload, read back by the owner and, once bound to the
-- live submission, by the teacher of the course (app.teacher_declaration_reflection,
-- logged as the declaration read). Synthetic people, documents and texts only;
-- each case is rolled back.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
SELECT no_plan();

SET LOCAL ROLE ductus_evidence;
INSERT INTO evidence.signing_key
  (key_id, key_version, evidence_domain_id, institution_id, purpose, algorithm, key_base64url, valid_from)
VALUES ('key-a', '1', '00000000-0000-4000-8000-0000000000d1', pg_temp.id('fak_a'), 'receipt', 'Ed25519',
  'MCowBQYDK2VwAyEA' || translate(rtrim(encode(decode(repeat('11', 32), 'hex'), 'base64'), '='), '+/', '-_'),
  date_trunc('minute', now()) - interval '1 day');
RESET ROLE;

CREATE FUNCTION pg_temp.form() RETURNS text LANGUAGE sql AS $$
  SELECT '{"formId":"test-izjava","formSchema":"ductura-declaration-form-v1","formVersion":1,"text":"Izmišljeni obrazac."}'
$$;
CREATE FUNCTION pg_temp.body(p_base int, p_confirm boolean) RETURNS jsonb LANGUAGE sql AS $$
  SELECT jsonb_build_object('baseVersion',p_base,'revision',1,'confirm',p_confirm,
    'form',jsonb_build_object('formId','test-izjava','formVersion',1,'formSha256',pg_temp.sha(pg_temp.form())),
    'ownWork','{"confirmed":true}'::jsonb,'humanHelp','{"received":false,"entries":[]}'::jsonb,
    'ai',jsonb_build_object('use','not_used','attachments','[]'::jsonb,'declaredTools','[]'::jsonb,
      'externalAttachmentIds','[]'::jsonb))
$$;
-- p_reflection is an SQL literal (or NULL).
CREATE FUNCTION pg_temp.save(p_actor text, p_base int, p_confirm boolean, p_reflection text)
RETURNS jsonb LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    'SELECT declaration.save_statement_reflected({z1}, %L::jsonb, %L, NULL, NULL, %s)',
    pg_temp.body(p_base, p_confirm), pg_temp.form(), p_reflection))::jsonb
$$;
CREATE FUNCTION pg_temp.read(p_actor text, p_path text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format('SELECT declaration.read_statement({z1}) #>> %L', p_path))
$$;
CREATE FUNCTION pg_temp.rows() RETURNS bigint LANGUAGE sql AS $$
  SELECT count(*) FROM declaration.reflection
$$;
CREATE FUNCTION pg_temp.required() RETURNS boolean LANGUAGE sql AS $$
  SELECT declaration_required FROM institution.assignment WHERE id = pg_temp.id('z1')
$$;
CREATE FUNCTION pg_temp.gate(p_actor text, p_form boolean) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format('SELECT declaration.submission_gate_for_form(%L, 1, %L::boolean)', 'doc-a', p_form))
$$;
CREATE FUNCTION pg_temp.submit() RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask('ana', $q$ SELECT outcome FROM app.request_submission('doc-a', 1) $q$)
$$;

SELECT is(pg_temp.call('ana','pkg-a','req-always-reflection',pg_temp.descriptor(),0,
  repeat('a',64),repeat('d',64),repeat('b',64)), 'reserved', 'fixture commits revision 1');
SELECT is(pg_temp.required(), false, 'the switch is off by default (an institution without a form)');

-- 1. Without a form nothing changes.
SAVEPOINT no_form;
SELECT is(pg_temp.gate('ana', false), 'proceed', 'without a form the gate lets the submission through');
SELECT is(pg_temp.required(), false, 'and the switch stays off');
SELECT is(pg_temp.submit(), 'requested', 'a request without a declaration is written');
ROLLBACK TO SAVEPOINT no_form;

-- 2. With a form the declaration is required, also when no AI was used.
SAVEPOINT with_form;
SELECT is(pg_temp.gate('ana', true), 'declaration_required', 'with a form the gate asks for the declaration');
SELECT is(pg_temp.required(), true, 'the switch of the assignment is on');
SELECT matches(pg_temp.submit(), '^ZD428', 'the trigger refuses a request without the declaration');
SELECT is(pg_temp.save('ana', 0, true, 'NULL') #>> '{statement,state}', 'confirmed',
  'the student confirms "not used" without a reflection');
SELECT is(pg_temp.gate('ana', true), 'proceed', 'the confirmed declaration lets the submission through');
SELECT is(pg_temp.submit(), 'requested', 'and the request is written with it');
ROLLBACK TO SAVEPOINT with_form;

-- 3. Only the student or the teacher of the assignment takes the step; it never turns the switch off.
SAVEPOINT step;
SELECT is(pg_temp.ask('tomo', 'SELECT app.require_declaration_for_form({z1})'), 'false',
  'a student of another institution has no relation and gets false');
SELECT is(pg_temp.required(), false, 'and wrote nothing');
SELECT is(pg_temp.gate('dora', true), 'proceed', 'a document that is not the caller''s takes no step');
SELECT is(pg_temp.required(), false, 'and writes nothing');
SELECT is(pg_temp.ask('dora', 'SELECT app.require_declaration_for_form({z1})'), 'true',
  'a classmate is a student of the assignment and takes the step');
SELECT is(pg_temp.required(), true, 'the switch is on for the whole assignment');
UPDATE institution.assignment SET declaration_required = false WHERE id = pg_temp.id('z1');
SELECT is(pg_temp.ask('vesna', 'SELECT app.require_declaration_for_form({z1})'), 'true',
  'the teacher of the course takes the step');
SELECT is(pg_temp.required(), true, 'the switch is on');
SELECT is(pg_temp.ask('ana', 'SELECT app.require_declaration_for_form({z1})'), 'true',
  'the student takes it again; true writes nothing new');
SELECT is(pg_temp.required(), true, 'the switch stays on');
SELECT is(pg_temp.ask('ana', 'SELECT app.require_declaration_for_form(NULL)'), 'false', 'no assignment is false');
ROLLBACK TO SAVEPOINT step;

-- 4. The reflection: saved, read back, replaced with the draft, refused when invalid.
SAVEPOINT reflection;
SELECT is(pg_temp.read('ana', '{statement,reflection}'), NULL, 'no declaration has a reflection by default');
SELECT is(pg_temp.save('ana', 0, false, quote_literal('Pisala sam bez alata, pa sam sporije uređivala.'))
  #>> '{statement,reflection}', 'Pisala sam bez alata, pa sam sporije uređivala.',
  'the student saves a draft with a reflection');
SELECT is(pg_temp.read('ana', '{statement,reflection}'), 'Pisala sam bez alata, pa sam sporije uređivala.',
  'and reads it back');
SELECT is(pg_temp.rows(), 1::bigint, 'one reflection row is written');
SELECT is(pg_temp.save('ana', 1, false, 'NULL') #>> '{statement,reflection}', NULL,
  'a new draft without a reflection has none');
SELECT is(pg_temp.rows(), 0::bigint, 'the replaced draft''s reflection went with it');
SELECT is(pg_temp.save('ana', 2, false, quote_literal(repeat('ž', 2000))) #>> '{statement,reflection}',
  repeat('ž', 2000), '2000 code points are accepted');
SELECT is((pg_temp.save('ana', 3, false, quote_literal(repeat('ž', 2001))))::text, '{"status": "invalid_input"}',
  'over 2000 code points is invalid');
SELECT is((pg_temp.save('ana', 3, false, quote_literal(' Refleksija')))::text, '{"status": "invalid_input"}',
  'a leading space is invalid');
SELECT is(pg_temp.read('ana', '{statement,version}'), '3', 'a refused reflection wrote no statement row');
ROLLBACK TO SAVEPOINT reflection;

-- 5. A confirmed version's reflection never changes; the payload stays without it.
SAVEPOINT confirmed;
SELECT is(pg_temp.save('ana', 0, true, quote_literal('Kratka refleksija.')) #>> '{statement,state}', 'confirmed',
  'the student confirms with a reflection');
SELECT is((SELECT payload_jcs FROM declaration.statement) LIKE '%Kratka refleksija%', false,
  'the reflection is not part of the hashed payload');
SELECT throws_ok($$ UPDATE declaration.reflection SET reflection_text = 'x' $$,
  'ZD403', 'append-only row', 'the reflection of a confirmed version cannot be changed');
SELECT throws_ok($$ DELETE FROM declaration.reflection $$,
  'ZD403', 'append-only row', 'the reflection of a confirmed version cannot be deleted');
SELECT matches(pg_temp.ask_as('ductus_evidence', 'anon', $$ TRUNCATE declaration.reflection $$),
  '^ZD403', 'the reflections cannot be truncated');

-- 6. The teacher reads the reflection bound to the live submission.
SELECT is(pg_temp.ask('vesna', 'SELECT coalesce(app.teacher_declaration_reflection({z1}, {ana}), ''-'')'), '-',
  'an unsubmitted reflection is not the teacher''s');
SELECT is(pg_temp.submit(), 'requested', 'the student requests the submission');
SELECT is(pg_temp.ask('ana', format(
    'SELECT outcome FROM app.record_submission((SELECT id FROM evidence.submission_request), %L)', pg_temp.h('d'))),
  'recorded', 'and it is recorded');
SELECT is(pg_temp.ask('vesna', 'SELECT app.teacher_declaration_reflection({z1}, {ana})'), 'Kratka refleksija.',
  'the teacher of the course reads the bound reflection');
SELECT ok((SELECT count(*) FROM audit.access_log WHERE surface = 'declaration') >= 1,
  'the read is logged on the declaration surface');
SELECT matches(pg_temp.ask('dora', 'SELECT app.teacher_declaration_reflection({z1}, {ana})'), '^ZD403',
  'a classmate is refused');
SELECT matches(pg_temp.ask('tomo', 'SELECT app.teacher_declaration_reflection({z1}, {ana})'), '^ZD403',
  'a student of another institution is refused');
ROLLBACK TO SAVEPOINT confirmed;

-- 7. The web role never reaches the table directly.
SELECT is(substr(pg_temp.ask('ana', s), 1, 5), '42501', 'web role: ' || split_part(s, ' ', 1))
FROM unnest(ARRAY[
  'SELECT reflection_text FROM declaration.reflection',
  'UPDATE declaration.reflection SET reflection_text = ''x'' RETURNING 1',
  'UPDATE institution.assignment SET declaration_required = true RETURNING 1']) s;

SELECT is(pg_temp.rows(), 0::bigint, 'every case was rolled back');

SELECT * FROM finish();
ROLLBACK;
