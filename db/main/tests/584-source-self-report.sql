-- R-146 (3-R08, 3-R28): safe harbour. A source or a declaration corrected in the
-- draft leaves nothing a teacher can see; a source reported after the
-- submission is a new record with its own time, and the submission, its
-- receipt and its declaration stay as they were. Every person, source, key and
-- text below is invented (fixtures/institution.inc: Vesna teaches K1, Marko
-- another course, Ana and Dora study in K1, Tomo is of another institution).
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
INSERT INTO ref VALUES ('k1key', '00000000-0000-4000-8000-00000000f001'), ('k2key', '00000000-0000-4000-8000-00000000f002'),
  ('k3key', '00000000-0000-4000-8000-00000000f003'), ('src', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa');

-- 'text|revision' of a report, or the SQLSTATE of its refusal.
CREATE FUNCTION pg_temp.report(p_actor text, p_text text, p_key text DEFAULT 'NULL', p_assignment text DEFAULT '{z1}')
RETURNS text LANGUAGE sql AS $$
  SELECT CASE WHEN r ~ '^[0-9A-Z]{5}: ' THEN substr(r, 1, 5) ELSE r END
    FROM (SELECT pg_temp.ask(p_actor, format('SELECT text || ''|'' || revision FROM app.add_source_self_report(%s, %s, %L)',
      p_assignment, p_key, p_text)) AS r) x
$$;
-- The notes the caller reads, a report with its revision, or the SQLSTATE.
CREATE FUNCTION pg_temp.seen(p_actor text, p_student text DEFAULT 'NULL', p_assignment text DEFAULT '{z1}')
RETURNS text LANGUAGE sql AS $$
  SELECT CASE WHEN r ~ '^[0-9A-Z]{5}: ' THEN substr(r, 1, 5) ELSE r END
    FROM (SELECT pg_temp.ask(p_actor, format(
      $q$ SELECT coalesce(string_agg(n.text || coalesce('|' || r.revision, ''), ', ' ORDER BY n.text), '-')
            FROM app.submission_notes(%1$s, %2$s) n
            LEFT JOIN app.source_self_reports(%1$s, %2$s) r ON r.note_id = n.id $q$, p_assignment, p_student)) AS r) x
$$;
CREATE FUNCTION pg_temp.written() RETURNS text LANGUAGE sql AS $$
  SELECT concat_ws(' ', (SELECT count(*) FROM evidence.submission_note), (SELECT count(*) FROM evidence.source_self_report),
    (SELECT count(*) FROM institution.request_key))
$$;

-- 1. Catalogue.
SELECT table_owner_is('evidence', 'source_self_report', 'ductus_evidence', 'the evidence role owns the marks');
SELECT ok((SELECT relrowsecurity AND relforcerowsecurity FROM pg_class WHERE oid = 'evidence.source_self_report'::regclass),
  'ENABLE and FORCE ROW LEVEL SECURITY');
SELECT bag_eq($$ SELECT policyname || ' ' || cmd || ' to ' || array_to_string(roles, ',') FROM pg_policies
    WHERE schemaname = 'evidence' AND tablename = 'source_self_report' $$,
  ARRAY['source_self_report_owner ALL to ductus_evidence'], 'only the owner''s policy');
SELECT is_empty($$ SELECT r || ' ' || p
    FROM unnest(ARRAY['ductus_app', 'ductus_worker', 'ductus_retention', 'ductus_identity', 'ductus_auth',
                      'ductus_test_stranger', 'public']) r
   CROSS JOIN unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER']) p
   WHERE has_table_privilege(r, 'evidence.source_self_report', p) $$, 'no other role holds a privilege on them');
SELECT bag_eq($$ SELECT r || ' ' || f
    FROM unnest(ARRAY['ductus_app', 'ductus_worker', 'ductus_retention', 'ductus_identity', 'ductus_evidence',
                      'ductus_auth', 'ductus_test_stranger', 'public']) r
   CROSS JOIN unnest(ARRAY['app.source_self_report_mark(uuid,uuid)', 'app.source_self_reports_of(uuid,uuid)',
                           'app.add_source_self_report(uuid,uuid,text)', 'app.source_self_reports(uuid,uuid)']) f
   WHERE has_function_privilege(r, f, 'EXECUTE') $$,
  ARRAY['ductus_evidence app.source_self_report_mark(uuid,uuid)', 'ductus_identity app.source_self_report_mark(uuid,uuid)',
        'ductus_evidence app.source_self_reports_of(uuid,uuid)', 'ductus_identity app.source_self_reports_of(uuid,uuid)',
        'ductus_identity app.add_source_self_report(uuid,uuid,text)', 'ductus_app app.add_source_self_report(uuid,uuid,text)',
        'ductus_identity app.source_self_reports(uuid,uuid)', 'ductus_app app.source_self_reports(uuid,uuid)'],
  'the steps are only the owners'', the two RPCs also the web role''s');
SELECT is_empty($$ SELECT oid::regprocedure::text FROM pg_proc
    WHERE proname IN ('source_self_report_mark', 'source_self_reports_of', 'add_source_self_report', 'source_self_reports')
      AND (NOT prosecdef OR NOT 'search_path=""' = ANY (proconfig)) $$, 'SECURITY DEFINER with an empty search_path');
SELECT is_empty('SELECT * FROM evidence.owner_separation_problems()', 'the nightly check knows the two triggers');
SELECT is((SELECT concat_ws(' ', data_class, redact::text) FROM app.institution_exit_sources()
            WHERE source = 'evidence.source_self_report'), '16 {}', 'the exit package carries the marks');

-- 2. In the draft: sources and the declaration are corrected, nobody is told.
SELECT is(pg_temp.call('ana', 'pkg-a', 'request-1', pg_temp.descriptor(), 0, repeat('a', 64), repeat('d', 64),
  repeat('b', 64)), 'reserved', 'fixture: Ana commits revision 1');
CREATE FUNCTION pg_temp.source(p_title text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask('ana', format($q$ SELECT record->>'title' FROM institution.save_work_source({z1}, %L::jsonb) $q$,
    jsonb_build_object('id', pg_temp.id('src'), 'type', 'book', 'year', 2024, 'title', p_title,
      'authors', jsonb_build_array(jsonb_build_object('kind', 'person', 'family', 'Izmišljenić', 'given', 'Mara')),
      'place', 'Zagreb', 'publisher', 'Izmišljena naklada')))
$$;
SELECT is(pg_temp.source(t), t, 'Ana saves her source as ' || t) FROM unnest(ARRAY['Prvi naslov', 'Ispravljen naslov']) t;
CREATE FUNCTION pg_temp.declare_ai(p_base int, p_tools jsonb) RETURNS text LANGUAGE plpgsql AS $$
DECLARE
  form text := '{"formId":"test-izjava","formSchema":"ductura-declaration-form-v1","formVersion":1,"text":"Izmišljeni obrazac."}';
BEGIN
  RETURN pg_temp.ask('ana', format($q$ SELECT declaration.save_statement({z1}, %L::jsonb, %L) #>> '{statement,state}' $q$,
    jsonb_build_object('baseVersion', p_base, 'revision', 1, 'confirm', true,
      'form', jsonb_build_object('formId', 'test-izjava', 'formVersion', 1, 'formSha256', pg_temp.sha(form)),
      'ownWork', '{"confirmed":true}'::jsonb, 'humanHelp', '{"received":false,"entries":[]}'::jsonb,
      'ai', jsonb_build_object('use', CASE WHEN p_tools = '[]' THEN 'not_used' ELSE 'used' END, 'attachments', '[]'::jsonb,
        'declaredTools', p_tools, 'externalAttachmentIds', '[]'::jsonb)), form));
END $$;
SET CONSTRAINTS ALL DEFERRED;
SELECT is(pg_temp.declare_ai(0, '[]'), 'confirmed', 'Ana confirms a declaration');
SELECT is(pg_temp.declare_ai((SELECT max(version)::int FROM declaration.statement),
  '[{"toolLabel":"Izmišljeni alat","purposeText":"pravopis","phaseText":"završno čitanje"}]'), 'confirmed', 'and corrects it, still in the draft');
SELECT is(pg_temp.written(), '0 0 0', 'the corrections write no note, no report and no key');
SELECT is(pg_temp.seen('vesna', '{ana}'), '-', 'Vesna sees no mark of them');
SELECT is(pg_temp.report('ana', 'Izostavljen izvor', '{k1key}'), 'ZD410', 'before a submission there is nothing to report');
SELECT is(pg_temp.report('ana', 'Izostavljen izvor'), 'ZD410', 'nor without a key');
SELECT is(pg_temp.written(), '0 0 0', 'and the refusal writes nothing, the key included');

-- 3. Ana submits; the submission and its declaration are captured whole.
SELECT is(pg_temp.ask('ana', $$ SELECT outcome FROM app.request_submission('doc-a', 1) $$), 'requested', 'fixture: requested');
SELECT is(pg_temp.ask('ana', format('SELECT outcome FROM app.record_submission((SELECT id FROM evidence.submission_request), %L)',
  pg_temp.h('d'))), 'recorded', 'fixture: recorded');
INSERT INTO ref SELECT 's1', id::text FROM evidence.submission;
INSERT INTO ref SELECT 'i1', pg_temp.ask('ana', $$ SELECT issuance_id::text
  FROM app.prepare_submission_receipt({s1}::uuid, 'key-a', '1') $$);
SELECT is(pg_temp.ask('ana', format('SELECT outcome FROM app.attach_submission_receipt({i1}::uuid, %L, %L::jsonb)',
    (SELECT payload_digest_sha256 FROM evidence.submission_receipt_issuance),
    jsonb_build_object('algorithm', 'Ed25519', 'keyId', 'key-a', 'keyVersion', '1', 'signatureEncoding', 'raw',
      'signatureBase64Url', repeat('A', 86)))), 'attached', 'fixture: her receipt is bound');
CREATE TEMP VIEW submitted AS
  SELECT to_jsonb(s) AS submission, to_jsonb(q) AS request, to_jsonb(r) AS receipt, to_jsonb(d) AS declaration,
         (SELECT to_jsonb(v) FROM evidence.document_revision v
           WHERE v.document_id = q.document_id AND v.revision = s.revision) AS document
    FROM evidence.submission s
    JOIN evidence.submission_request q ON q.id = s.submission_request_id
    JOIN evidence.submission_receipt r ON r.submission_id = s.id
    JOIN declaration.statement d ON d.id = q.declaration_version_id
   WHERE s.id = pg_temp.id('s1');
CREATE TEMP TABLE frozen AS SELECT * FROM submitted;
SELECT is((SELECT count(*) FROM frozen WHERE document IS NOT NULL), 1::bigint,
  'the submission, its receipt, document and declaration are captured');

-- 4. Who may report: only the student of the work.
SELECT is(pg_temp.report(a.actor, 'Tuđa prijava', 'NULL', a.assignment), a.result, a.actor || ' on ' || a.assignment || ': ' || a.result)
FROM (VALUES ('anon', '{z1}', 'ZD401'), ('expired', '{z1}', 'ZD401'), ('closed', '{z1}', 'ZD401'), ('vesna', '{z1}', 'ZD403'),
  ('marko', '{z1}', 'ZD403'), ('iva', '{z1}', 'ZD403'), ('tomo', '{z1}', 'ZD403'), ('ana', '{z3}', 'ZD403'),
  ('ana', '{nobody}', 'ZD403'), ('dora', '{z1}', 'ZD410')) AS a (actor, assignment, result);
SELECT is(pg_temp.report('ana', t), 'ZD422', 'an empty or too long text is refused') FROM unnest(ARRAY['', '  ', repeat('a', 601)]) t;
SELECT is(pg_temp.written(), '0 0 0', 'the refusals wrote nothing');

-- 5. Ana reports: a new record with its time, once per key.
SELECT is(pg_temp.report('ana', 'Izostavljen izvor', '{k1key}'), 'Izostavljen izvor|1', 'Ana reports an omitted source');
SELECT is(pg_temp.written(), '1 1 1', 'one note, one mark, one key');
SELECT is(pg_temp.report('ana', 'Izostavljen izvor', '{k1key}'), 'Izostavljen izvor|1', 'the repeated press answers the same');
SELECT is(pg_temp.report('ana', 'Drugi izvor', '{k1key}'), 'ZD409', 'the same key with another text is refused');
SELECT is(pg_temp.written(), '1 1 1', 'and neither writes again');
SELECT ok((SELECT n.created_at = now() AND n.student_id = pg_temp.id('ana') AND r.submission_id = s.id
    FROM evidence.source_self_report r JOIN evidence.submission_note n ON n.id = r.note_id
    JOIN evidence.submission s ON s.id = pg_temp.id('s1')), 'it is Ana''s, with its own time, and names the submission');
SELECT is(pg_temp.ask('ana', $$ SELECT 'ok' FROM app.add_submission_note({z1}, 'Obična napomena') $$), 'ok', 'an ordinary note');
SELECT results_eq('SELECT * FROM submitted', 'SELECT * FROM frozen',
  'the submission, its receipt, document and declaration are unchanged');
SELECT is((SELECT count(*) FROM evidence.submission), 1::bigint, 'and there is no second submission');

-- 6. Who reads the mark: exactly the readers of the notes.
SELECT is(pg_temp.seen(a.actor, a.student, a.assignment), a.result, a.actor || ' reads ' || a.student || ': ' || a.result)
FROM (VALUES ('ana', 'NULL', '{z1}', 'Izostavljen izvor|1, Obična napomena'),
  ('vesna', '{ana}', '{z1}', 'Izostavljen izvor|1, Obična napomena'), ('vesna', '{dora}', '{z1}', '-'),
  ('dora', 'NULL', '{z1}', '-'), ('dora', '{ana}', '{z1}', 'ZD403'), ('marko', '{ana}', '{z1}', 'ZD403'),
  ('iva', '{ana}', '{z1}', 'ZD403'), ('tomo', '{ana}', '{z1}', 'ZD403'), ('petra', '{ana}', '{z1}', 'ZD403'),
  ('closed', '{ana}', '{z1}', 'ZD401'), ('anon', '{ana}', '{z1}', 'ZD401')) AS a (actor, student, assignment, result);
-- The marks alone refuse as the notes do, not with an empty list.
SELECT is(substr(pg_temp.ask(a, 'SELECT count(*)::text FROM app.source_self_reports({z1}, {ana})'), 1, 5), r, a || ' alone: ' || r)
FROM (VALUES ('vesna', '1'), ('marko', 'ZD403'), ('dora', 'ZD403'), ('tomo', 'ZD403'), ('anon', 'ZD401')) AS x (a, r);

-- 7. Only ever added.
SELECT is(substr(pg_temp.ask_as('ductus_evidence', 'anon', s), 1, 5), 'ZD403', 'owner: ' || s)
FROM unnest(ARRAY['UPDATE evidence.source_self_report SET submission_id = submission_id RETURNING 1',
  'DELETE FROM evidence.source_self_report RETURNING 1', 'TRUNCATE evidence.source_self_report']) s;
GRANT SELECT, INSERT, UPDATE, DELETE ON evidence.source_self_report TO ductus_app;
SELECT is(pg_temp.ask('ana', 'SELECT count(*)::text FROM evidence.source_self_report'), '0', 'mistaken grant: no row is seen');
SELECT matches(pg_temp.ask('ana', $$ INSERT INTO evidence.source_self_report SELECT {k3key}, {fak_a}, {s1} RETURNING 1 $$),
  '^42501', 'mistaken grant: no row is written');
REVOKE ALL ON evidence.source_self_report FROM ductus_app;

-- 8. A withdrawn submission is a draft again; the earlier report keeps its own.
SELECT is(pg_temp.ask('ana', $$ SELECT outcome FROM app.withdraw_submission({z1}::uuid, 'key-a', '1') $$), 'withdrawn',
  'Ana withdraws her submission');
SELECT is(pg_temp.report('ana', 'Nakon povlačenja', '{k2key}'), 'ZD410', 'nothing is submitted now');
SELECT is(pg_temp.report('ana', 'Izostavljen izvor', '{k1key}'), 'Izostavljen izvor|1', 'the first key still answers its report');
SELECT is(pg_temp.seen('vesna', '{ana}'), 'Izostavljen izvor|1, Obična napomena', 'and Vesna reads what was reported');

-- 9. A relation that ended learns nothing, not even from the key.
SET LOCAL ROLE ductus_identity;
UPDATE institution.course_member SET member_to = greatest(now(), member_from) WHERE course_id = pg_temp.id('k1') AND user_id = pg_temp.id('ana');
RESET ROLE;
SELECT is(pg_temp.report('ana', 'Izostavljen izvor', '{k1key}'), 'ZD403', 'removed from the course, Ana repeats her key');
SELECT is(pg_temp.report('ana', 'Izostavljen izvor'), 'ZD403', 'or reports again');

SELECT * FROM finish();
ROLLBACK;
