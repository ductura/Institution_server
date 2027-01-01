-- R-9: assistant.ai_transfer keeps the level of AI help that applied when the
-- text was transferred, and app.read_work_ai_transfers reads the transfers the
-- record of a work names: for its student and its teacher, for nobody else.
-- Persons of institution.inc, doc-a of evidence-acceptance.inc (Ana on Z1 of
-- K1, teacher Vesna). Names and texts are invented.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
SELECT no_plan();

CREATE FUNCTION pg_temp.u(p_name text) RETURNS uuid LANGUAGE sql IMMUTABLE AS $$
  SELECT ('00000000-0000-4000-8000-' || substr(md5('r9-' || p_name), 1, 12))::uuid
$$;
CREATE FUNCTION pg_temp.take(p_name text, p_text text) RETURNS void LANGUAGE sql AS $$
  INSERT INTO ref SELECT p_name, pg_temp.ask('ana', format(
    'SELECT transfer_id::text FROM assistant.create_ai_transfer(%L, %L, %L)', 'doc-a', pg_temp.u('m2'), p_text))
$$;
CREATE FUNCTION pg_temp.level_of(p_name text) RETURNS text LANGUAGE sql VOLATILE AS $$
  SELECT coalesce(t.level_key, '-') || '|' || coalesce(t.level_name_hr, '-')
    FROM assistant.ai_transfer t JOIN ref r ON r.val = t.transfer_id::text WHERE r.name = p_name
$$;
CREATE FUNCTION pg_temp.link(p_name text) RETURNS jsonb LANGUAGE sql VOLATILE AS $$
  SELECT jsonb_build_object('aiTransferId', r.val, 'aiTransferSha256', t.record_sha256)
    FROM ref r JOIN assistant.ai_transfer t ON t.transfer_id::text = r.val WHERE r.name = p_name
$$;
CREATE FUNCTION pg_temp.commit4(p_segment text, p_revision bigint, p_initial text, p_final text, p_payload text,
                                p_predecessor text, p_links jsonb) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask('ana', format(
    'SELECT outcome FROM app.commit_evidence_segment(%L, %L, %s, %L, %L, %L::jsonb, %L, %L, %L, %L::jsonb)',
    'pkg-a', 'tx-' || p_segment, p_revision, pg_temp.sha(p_initial), pg_temp.sha(p_final),
    jsonb_set(pg_temp.descriptor('pkg-a', 'doc-a', p_segment, p_revision + 1, p_revision + 1, 1, p_payload, p_predecessor),
              '{evidenceSchema}', '"ductus-evidence-segment-v4"')::text,
    p_payload, 'synthetic://pkg-a/' || p_segment, p_final, p_links::text))
$$;
-- What a caller reads: the names of the transfers with their level, or the refusal.
CREATE FUNCTION pg_temp.reads(p_actor text, p_document text DEFAULT 'doc-a') RETURNS text LANGUAGE sql VOLATILE AS $$
  WITH a AS (SELECT pg_temp.ask(p_actor, format(
    'SELECT coalesce(string_agg(ai_transfer_id || ''='' || coalesce(level_key, ''-''), '','' ORDER BY transferred_at, ai_transfer_id), ''none'')
       FROM app.read_work_ai_transfers(%L)', p_document)) AS r)
  SELECT CASE WHEN r ~ '^[0-9A-Z]{5}: ' THEN substr(r, 1, 5)
              WHEN r = 'none' THEN r
              ELSE (SELECT string_agg(f.name || '=' || split_part(x, '=', 2), ',' ORDER BY f.name)
                      FROM unnest(string_to_array(r, ',')) x JOIN ref f ON f.val = split_part(x, '=', 1)) END FROM a
$$;

SET LOCAL ROLE ductus_identity;
INSERT INTO assistant.conversation (id, institution_id, student_id, assignment_id) VALUES
  (pg_temp.u('conv'), pg_temp.id('fak_a'), pg_temp.id('ana'), pg_temp.id('z1'));
INSERT INTO assistant.request (id, institution_id, student_id, assignment_id, assignment_version, conversation_id,
  idempotency_key, request_sha256, purpose_catalog_version, purpose_key, provider_id, model_id, config_version, state) VALUES
  (pg_temp.u('r1'), pg_temp.id('fak_a'), pg_temp.id('ana'), pg_temp.id('z1'), 2, pg_temp.u('conv'),
   pg_temp.u('key'), pg_temp.sha('r1'), 1, 'proofreading', 'provider-test-a', 'model-test-1', 'test-1', 'reserved');
INSERT INTO assistant.message (id, conversation_id, institution_id, seq, request_id, role, content, content_sha256) VALUES
  (pg_temp.u('m1'), pg_temp.u('conv'), pg_temp.id('fak_a'), 1, pg_temp.u('r1'), 'student_paragraph',
   'Izmišljeni odlomak.', pg_temp.sha('Izmišljeni odlomak.'));
UPDATE assistant.request SET state = 'sent', sent_at = now() WHERE id = pg_temp.u('r1');
UPDATE assistant.request SET state = 'completed', finished_at = now() WHERE id = pg_temp.u('r1');
INSERT INTO assistant.message (id, conversation_id, institution_id, seq, request_id, role, content, content_sha256) VALUES
  (pg_temp.u('m2'), pg_temp.u('conv'), pg_temp.id('fak_a'), 2, pg_temp.u('r1'), 'provider_response',
   'Prvi dio, drugi dio, treći dio, četvrti dio.', pg_temp.sha('Prvi dio, drugi dio, treći dio, četvrti dio.'));
RESET ROLE;

-- 0. Catalogue.
SELECT is((SELECT string_agg(format('%s|%s|%s|%s', proowner::regrole, prosecdef, provolatile, 'search_path=""' = ANY (proconfig)), ' ' ORDER BY proname)
    FROM pg_proc WHERE oid = ANY (ARRAY['app.read_work_ai_transfers(text)', 'app.replay_transfer_ids(text,text[])']::regprocedure[])),
  'ductus_identity|t|s|t ductus_evidence|t|s|t', 'the reader is the identity owner''s and its helper the evidence owner''s, both definers');
SELECT is_empty($$ SELECT r || ' ' || f FROM unnest(ARRAY['ductus_app', 'ductus_worker', 'ductus_retention', 'ductus_auth',
                     'ductus_identity', 'ductus_evidence', 'ductus_test_stranger', 'public']) r
    CROSS JOIN (VALUES ('app.read_work_ai_transfers(text)', 'ductus_app', 'ductus_identity'),
                       ('app.replay_transfer_ids(text,text[])', 'ductus_identity', 'ductus_evidence'),
                       ('assistant.ai_transfer_level()', 'ductus_identity', 'ductus_identity')) x (f, caller, owner)
    WHERE has_function_privilege(r, f, 'EXECUTE') <> (r IN (caller, owner)) $$,
  'only the application calls the reader, only the identity owner its helper, nobody the trigger function');
SELECT is(pg_get_function_result('app.read_work_ai_transfers(text)'::regprocedure),
  'TABLE(ai_transfer_id uuid, transferred_at timestamp with time zone, level_key text, level_name_hr text)',
  'the answer has no text, no conversation, no provider and no number');

-- 1. The level at the time of the transfer.
SELECT pg_temp.take('t1', 'Prvi dio');
SELECT is(pg_temp.level_of('t1'), 'partially_allowed|AI pomoć je djelomično dopuštena',
  'a course without a chosen level has the template''s level of its policy');
SET LOCAL ROLE ductus_identity;
INSERT INTO institution.ai_level (institution_id, key, sort_order, name_hr, name_en, description_hr, description_en,
  ai_policy, lekta_allowed, ai_text_with_declaration, declaration_required, purpose_catalog_version,
  template, created_by)
SELECT pg_temp.id('fak_a'), 'uz_izjavu', 1, 'AI uz izjavu', 'AI with a statement', 'Izmišljeni opis.', 'Invented description.',
  'partially_allowed', true, false, false, 1, false, pg_temp.id('iva');
UPDATE institution.course SET ai_level_key = 'uz_izjavu' WHERE id = pg_temp.id('k1');
RESET ROLE;
SELECT pg_temp.take('t2', 'drugi dio');
SELECT is(pg_temp.level_of('t2'), 'uz_izjavu|AI uz izjavu', 'a chosen level is the course''s level, with its name');
SET LOCAL ROLE ductus_identity;
UPDATE institution.ai_level SET name_hr = 'Preimenovana razina' WHERE institution_id = pg_temp.id('fak_a') AND key = 'uz_izjavu';
RESET ROLE;
SELECT is(pg_temp.level_of('t2'), 'uz_izjavu|AI uz izjavu', 'a later new name of the level does not change the transfer');
SELECT is(pg_temp.level_of('t1'), 'partially_allowed|AI pomoć je djelomično dopuštena', 'nor does the course''s new level');

-- The record itself says nothing new, and its hash still covers its text.
SELECT is((SELECT bool_and(record_text !~ 'level|razina' AND record_sha256 = pg_temp.sha(record_text))::text FROM assistant.ai_transfer),
  'true', 'the signed record does not carry the level');

-- Rows written directly by the owner: a given level is replaced, and the level
-- follows the narrower of the course and the assignment version.
CREATE FUNCTION pg_temp.level_when(p_course text, p_level text, p_version text) RETURNS text LANGUAGE plpgsql AS $$
DECLARE r text;
BEGIN
  BEGIN
    -- The guards of these settings are not under test.
    SET LOCAL session_replication_role = replica;
    UPDATE institution.course SET ai_policy = p_course, ai_level_key = p_level WHERE id = pg_temp.id('k1');
    UPDATE institution.assignment_version SET ai_policy = p_version WHERE assignment_id = pg_temp.id('z1') AND version_no = 2;
    SET LOCAL session_replication_role = origin;
    r := (SELECT concat_ws('|', coalesce(n.level_key, '-'), coalesce(n.level_name_hr, '-')) FROM pg_temp.fresh() n);
    RAISE EXCEPTION USING ERRCODE = 'ZZ999';
  EXCEPTION WHEN SQLSTATE 'ZZ999' THEN RETURN r;
  END;
END $$;
CREATE FUNCTION pg_temp.fresh() RETURNS assistant.ai_transfer LANGUAGE plpgsql AS $$
DECLARE v assistant.ai_transfer; n assistant.ai_transfer; BEGIN
  SELECT t.* INTO v FROM assistant.ai_transfer t JOIN ref r ON r.val = t.transfer_id::text WHERE r.name = 't1';
  v.transfer_id := pg_temp.u('direct');
  v.record_text := replace(v.record_text, pg_temp.id('t1')::text, v.transfer_id::text);
  v.record_sha256 := pg_temp.sha(v.record_text);
  v.level_key := 'krivo'; v.level_name_hr := 'Krivo';
  INSERT INTO assistant.ai_transfer SELECT v.* RETURNING * INTO n;
  RETURN n;
END $$;
SELECT is(pg_temp.level_when(x.course, x.level, x.version), x.expected, 'level: ' || x.why)
FROM (VALUES
  ('partially_allowed', 'uz_izjavu', 'partially_allowed', 'uz_izjavu|Preimenovana razina', 'the course''s, and not the given one'),
  ('partially_allowed', 'uz_izjavu', 'encouraged', 'uz_izjavu|Preimenovana razina', 'a looser assignment does not widen the course'),
  ('encouraged', 'encouraged', 'partially_allowed', 'partially_allowed|AI pomoć je djelomično dopuštena', 'a stricter assignment is what applied'),
  ('encouraged', NULL, 'encouraged', 'encouraged|AI pomoć se potiče', 'the template''s level of the policy'),
  ('partially_allowed', 'obrisana', 'partially_allowed', '-|-', 'one that is not stored stays unknown'),
  ('encouraged', 'uz_izjavu', 'encouraged', '-|-', 'one whose policy is not the one that applied stays unknown')
) AS x (course, level, version, expected, why);

SELECT throws_ok($$ INSERT INTO assistant.ai_transfer SELECT (pg_temp.fresh()).* $$, '23505', NULL, 'fixture: a second equal row is refused');
SELECT is(pg_temp.ask('ana', 'UPDATE assistant.ai_transfer SET level_key = NULL') ~ '^42501', true, 'the application cannot change the level');

-- 2. Reading. Before a segment names a transfer, the record names none.
SELECT is(pg_temp.reads('ana'), 'none', 'a transfer no segment names is not in the list');
SELECT is(pg_temp.commit4('seg-1', 0, repeat('a', 64), 'tekst 1', repeat('5', 64), NULL, jsonb_build_array(pg_temp.link('t1'))),
  'reserved', 'fixture: revision 1 names t1');
SELECT is(pg_temp.commit4('seg-2', 1, 'tekst 1', 'tekst 2', repeat('6', 64), repeat('5', 64), jsonb_build_array(pg_temp.link('t2'))),
  'reserved', 'fixture: revision 2 names t2');
SELECT is(pg_temp.reads('ana'), 't1=partially_allowed,t2=uz_izjavu', 'the student reads the transfers of her own work');
SELECT is(pg_temp.ask('ana', $$ SELECT string_agg(level_name_hr, ',' ORDER BY level_name_hr) FROM app.read_work_ai_transfers('doc-a') $$),
  'AI pomoć je djelomično dopuštena,AI uz izjavu', 'with the names the levels had then');

-- A transfer from before this migration has no level: it stays in the list, unknown.
SET LOCAL session_replication_role = replica;
UPDATE assistant.ai_transfer SET level_key = NULL, level_name_hr = NULL WHERE transfer_id = pg_temp.id('t1');
SET LOCAL session_replication_role = origin;
SELECT is(pg_temp.reads('ana'), 't1=-,t2=uz_izjavu', 'an older transfer is listed with an unknown level');
SELECT throws_ok($$ UPDATE assistant.ai_transfer SET level_key = 'encouraged' WHERE transfer_id = pg_temp.id('t1') $$,
  NULL, NULL, 'a level is never filled in later');

-- 3. Relations: every refusal is ZD403, never an empty answer.
SELECT is(pg_temp.reads(x.who, x.doc), x.expected, format('%s on %s: %s', x.who, x.doc, x.expected))
FROM (VALUES ('dora', 'doc-a', 'ZD403'), ('boris', 'doc-a', 'ZD403'), ('marko', 'doc-a', 'ZD403'), ('nina', 'doc-a', 'ZD403'),
             ('iva', 'doc-a', 'ZD403'), ('lea', 'doc-a', 'ZD403'), ('petra', 'doc-a', 'ZD403'), ('tomo', 'doc-a', 'ZD403'),
             ('ana', 'doc-b', 'ZD403'), ('ana', 'nema', 'ZD403'), ('ana', '', 'ZD403'), ('tomo', 'doc-b', 'none'),
             ('anon', 'doc-a', 'ZD401'), ('expired', 'doc-a', 'ZD401')) AS x (who, doc, expected);
SELECT is(pg_temp.ask('ana', 'SELECT count(*)::text FROM app.read_work_ai_transfers(NULL)') ~ '^ZD403', true, 'no document: refused');

-- 4. The teacher reads what the replay shows the teacher.
SELECT is(pg_temp.reads('vesna'), 't1=-,t2=uz_izjavu', 'the course teacher reads the same list of a draft the replay shows');

-- 5. The record ends at the submitted revision, for both. The later segment is
-- written directly, because the submission closes the package.
SELECT pg_temp.take('t3', 'treći dio');
SELECT is(pg_temp.ask('ana', $$ SELECT outcome FROM app.request_submission('doc-a', 2) $$), 'requested', 'fixture: Ana requests the submission');
SELECT is(pg_temp.ask('ana', format('SELECT outcome FROM app.record_submission(%L, %L)', q.id, q.content_hash)), 'recorded', 'fixture: it is recorded')
  FROM evidence.submission_request q WHERE q.document_id = 'doc-a';
INSERT INTO evidence.segment (id, evidence_package_id, institution_id, document_id, principal_id, session_id, sequence_from,
  sequence_to, event_count, descriptor, segment_hash, payload_bytes, storage_ref, accepted_at)
VALUES ('seg-late', 'pkg-a', pg_temp.id('fak_a'), 'doc-a', pg_temp.id('ana'), 'synthetic-session', 60, 60, 1,
  jsonb_build_object('segmentHash', repeat('f', 64), 'payloadBytes', 123), repeat('f', 64), 123, 'synthetic://seg-late', now());
INSERT INTO evidence.segment_ai_transfer (segment_id, evidence_package_id, institution_id, principal_id, ai_transfer_id, ai_transfer_sha256)
VALUES ('seg-late', 'pkg-a', pg_temp.id('fak_a'), pg_temp.id('ana'), pg_temp.id('t3'), pg_temp.link('t3') ->> 'aiTransferSha256');
SELECT is(pg_temp.reads(w), 't1=-,t2=uz_izjavu', w || ' does not read a transfer named after the submitted revision')
  FROM unnest(ARRAY['ana', 'vesna']) w;
SELECT * FROM finish();
ROLLBACK;
