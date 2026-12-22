-- ARH-C1: a grade or a rubric mark bound to the submission the teacher saw
-- (collaboration.put_work_grade_for_submission, save_work_rubric_mark_for_submission), and the guard
-- the server calls before the other actions of a teacher (hold_shown_submission). Only the id
-- of the live submission of the work writes; no submission, another id, an earlier attempt, a
-- withdrawn or a returned one is ZD409 and writes nothing. Whoever is not the teacher of the work
-- gets ZD403 whatever id they send, so the refusal never says whether a submission exists. That the
-- comparison holds against a submission committed meanwhile is in
-- tests/db/assessment-expected-submission-race.integration.test.ts. All data here is invented.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
SELECT no_plan();

CREATE TEMP TABLE due AS
SELECT due_at AS z1_due FROM institution.assignment_version
 WHERE assignment_id = pg_temp.id('z1') AND version_no = 2;
GRANT SELECT ON due TO PUBLIC;

INSERT INTO ref VALUES
  ('q1', '00000000-0000-4000-8000-000000428e01'), ('q2', '00000000-0000-4000-8000-000000428e02'),
  ('q3', '00000000-0000-4000-8000-000000428e03'),
  ('other', '00000000-0000-4000-8000-000000428eff');

SET LOCAL ROLE ductus_evidence;
INSERT INTO evidence.signing_key
  (key_id, key_version, evidence_domain_id, institution_id, purpose, algorithm, key_base64url, valid_from)
SELECT 'key-a', '1', '00000000-0000-4000-8000-0000000000d1'::uuid, pg_temp.id('fak_a'), 'receipt', 'Ed25519',
  'MCowBQYDK2VwAyEA' || translate(rtrim(encode(decode(repeat('11', 32), 'hex'), 'base64'), '='), '+/', '-_'),
  date_trunc('minute', now()) - interval '1 day';
INSERT INTO evidence.document_revision (document_id, institution_id, revision, base_revision, principal_id, content_hash)
VALUES ('doc-a', pg_temp.id('fak_a'), 1, 0, pg_temp.id('ana'), pg_temp.h('g'));
RESET ROLE;

-- Ana's attempt on doc-a, asked and recorded as their owner writes them.
CREATE FUNCTION pg_temp.requested(p_attempt integer) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  SET LOCAL ROLE ductus_evidence;
  INSERT INTO evidence.submission_request (
    id, institution_id, assignment_id, assignment_version, project_id, document_id, principal_id,
    revision, content_hash, requested_at, attempt)
  VALUES (pg_temp.id('q' || p_attempt), pg_temp.id('fak_a'), pg_temp.id('z1'), 2, 'project-a', 'doc-a',
    pg_temp.id('ana'), 1, pg_temp.h('g'), now() - interval '1 hour' + p_attempt * interval '1 minute', p_attempt);
  RESET ROLE;
END $$;
CREATE FUNCTION pg_temp.recorded(p_attempt integer) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  SET LOCAL ROLE ductus_evidence;
  INSERT INTO evidence.submission (
    submission_request_id, institution_id, principal_id, assignment_id, assignment_version, revision,
    artifact_hash, requested_at, due_at, recorded_at)
  SELECT q.id, q.institution_id, q.principal_id, q.assignment_id, q.assignment_version, q.revision,
         q.content_hash, q.requested_at, (SELECT z1_due FROM due), q.requested_at + interval '2 seconds'
    FROM evidence.submission_request q WHERE q.id = pg_temp.id('q' || p_attempt);
  RESET ROLE;
  INSERT INTO ref SELECT 's' || p_attempt, s.id::text FROM evidence.submission s
   WHERE s.submission_request_id = pg_temp.id('q' || p_attempt);
END $$;
-- As 294: the withdrawal with its bound receipt.
CREATE FUNCTION pg_temp.withdrawn(p_submission uuid) RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  v_id uuid := gen_random_uuid();
  v_payload text := 'izmisljeno-povlacenje-' || p_submission::text;
  v_digest text := encode(sha256(convert_to(v_payload, 'UTF8')), 'hex');
BEGIN
  SET LOCAL ROLE ductus_evidence;
  INSERT INTO evidence.submission_withdrawal (id, submission_id, institution_id, principal_id, assignment_id,
    withdrawn_at, due_at, key_id, key_version, signed_at, receipt_payload, payload_digest_sha256)
  VALUES (v_id, p_submission, pg_temp.id('fak_a'), pg_temp.id('ana'), pg_temp.id('z1'),
    now(), now() + interval '1 day', 'key-a', '1', now(), v_payload, v_digest);
  INSERT INTO evidence.submission_withdrawal_receipt (withdrawal_id, institution_id, principal_id, key_id,
    key_version, payload_digest_sha256, signature, bound_at)
  VALUES (v_id, pg_temp.id('fak_a'), pg_temp.id('ana'), 'key-a', '1', v_digest,
    jsonb_build_object('keyId', 'key-a', 'keyVersion', '1', 'value', 'izmisljeni-potpis'), now());
  RESET ROLE;
END $$;

-- p_sub is a name in ref ('s1'), or NULL for no id.
CREATE FUNCTION pg_temp.grade(p_actor text, p_sub text, p_grade text, p_reason text DEFAULT NULL) RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    'SELECT collaboration.put_work_grade_for_submission(''doc-a'', %L::uuid, %L, %L, false, true, NULL, NULL)::text',
    (SELECT val FROM ref WHERE name = p_sub), p_grade, p_reason))
$$;
CREATE FUNCTION pg_temp.mark(p_actor text, p_sub text, p_level integer) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    'SELECT concat_ws('' '', criterion_id, level, note)
       FROM collaboration.save_work_rubric_mark_for_submission(''doc-a'', %L::uuid, ''topic'', %L::smallint, ''Izmišljeno.'')',
    (SELECT val FROM ref WHERE name = p_sub), p_level))
$$;
-- The guard before every other action of a teacher on a work.
CREATE FUNCTION pg_temp.held(p_actor text, p_sub text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    'SELECT ''held'' FROM (SELECT collaboration.hold_shown_submission(''doc-a'', %L::uuid)) h',
    (SELECT val FROM ref WHERE name = p_sub)))
$$;
-- What the teacher publishes, each for the id p_sub: the assessment, the drafts of one work, the
-- closing review and its package. One answer when all four agree: 'ok' or the code of the refusal.
CREATE FUNCTION pg_temp.published(p_actor text, p_sub text) RETURNS text LANGUAGE sql AS $$
  SELECT string_agg(DISTINCT CASE WHEN r ~ '^ZD' THEN left(r, 5) ELSE 'ok' END, ' | ') FROM (
    SELECT pg_temp.ask(p_actor, format(c.call, (SELECT val FROM ref WHERE name = p_sub))) AS r
      FROM (VALUES
        ('SELECT ''ok'' FROM collaboration.publish_assessment_for_submission(''doc-a'', %L::uuid, 0, ''[]'', ''Izmišljeno.'')'),
        ('SELECT ''ok'' FROM collaboration.publish_assessment_drafts_for_submissions({z1}, 0, ''[{"documentId":"doc-a","feedback":"Izmišljeno."}]'', ARRAY[%L]::uuid[])'),
        ('SELECT ''ok'' FROM collaboration.publish_work_conclusion_for_submission(''doc-a'', %L::uuid)'),
        ('SELECT ''ok'' FROM collaboration.publish_work_conclusion_package_for_submission(''doc-a'', %L::uuid, (SELECT draft_rev FROM collaboration.teacher_work_conclusion_package(''doc-a'')))')
      ) AS c (call)) x
$$;
CREATE FUNCTION pg_temp.publications() RETURNS text LANGUAGE sql AS $$
  SELECT (SELECT count(*) FROM collaboration.assessment_publication p WHERE p.document_id = 'doc-a') || ' '
      || (SELECT count(*) FROM collaboration.work_conclusion_publication p WHERE p.document_id = 'doc-a')
$$;
CREATE FUNCTION pg_temp.written() RETURNS text LANGUAGE sql AS $$
  SELECT concat_ws(' ', (SELECT string_agg(g.grade, ',' ORDER BY g.recorded_at, g.id) FROM collaboration.work_grade g
                          WHERE g.document_id = 'doc-a'),
                        '/', (SELECT string_agg(m.level::text, ',') FROM collaboration.work_rubric_level m
                               WHERE m.document_id = 'doc-a'))
$$;

-- Boris is a student of another course and a co-mentor of Ana's work by work grant.
INSERT INTO institution.course_member (course_id, institution_id, user_id, role)
VALUES (pg_temp.id('k2'), pg_temp.id('fak_a'), pg_temp.id('boris'), 'student');
SET LOCAL ROLE ductus_identity;
INSERT INTO institution.work_grant (institution_id, assignment_id, student_id, grantee_id, kind, actions,
                                    valid_from, valid_to, granted_by)
VALUES (pg_temp.id('fak_a'), pg_temp.id('z1'), pg_temp.id('ana'), pg_temp.id('boris'), 'co_mentor',
        '{read_text,comment}', now() - interval '1 day', now() + interval '1 day', pg_temp.id('vesna'));
RESET ROLE;

-- 1. Catalogue: the app calls the two entry points and neither of the parts.
SELECT results_eq($$
  SELECT f, pg_get_userbyid(p.proowner)::text COLLATE "default", p.prosecdef, has_function_privilege('ductus_app', p.oid, 'EXECUTE')
    FROM unnest(ARRAY[
      'collaboration.document_live_submission(text)',
      'collaboration.require_live_submission(text, uuid)',
      'collaboration.put_work_grade_for_submission(text, uuid, text, text, boolean, boolean, numeric, numeric)',
      'collaboration.save_work_rubric_mark_for_submission(text, uuid, text, smallint, text)'
    ]) WITH ORDINALITY AS l(f, n) JOIN pg_proc p ON p.oid = l.f::regprocedure ORDER BY n $$,
  $$ VALUES ('collaboration.document_live_submission(text)', 'ductus_evidence', true, false),
            ('collaboration.require_live_submission(text, uuid)', 'ductus_identity', true, false),
            ('collaboration.put_work_grade_for_submission(text, uuid, text, text, boolean, boolean, numeric, numeric)',
             'ductus_identity', true, true),
            ('collaboration.save_work_rubric_mark_for_submission(text, uuid, text, smallint, text)',
             'ductus_identity', true, true) $$,
  'the parts are closed to the app, the two entry points are open');
SELECT is_empty($$
  SELECT p.proname, r.rolname FROM pg_proc p CROSS JOIN pg_roles r
   WHERE p.pronamespace = 'collaboration'::regnamespace
     AND p.proname IN ('document_live_submission', 'require_live_submission',
                       'put_work_grade_for_submission', 'save_work_rubric_mark_for_submission')
     AND r.rolname IN ('ductus_worker', 'ductus_auth', 'ductus_operator')
     AND has_function_privilege(r.oid, p.oid, 'EXECUTE') $$,
  'no other runtime role calls any of them');
SELECT is_empty($$
  SELECT p.proname FROM pg_proc p, aclexplode(p.proacl) a
   WHERE p.pronamespace = 'collaboration'::regnamespace AND a.grantee = 0
     AND p.proname IN ('document_live_submission', 'require_live_submission',
                       'put_work_grade_for_submission', 'save_work_rubric_mark_for_submission') $$,
  'and none is open to PUBLIC');

SELECT results_eq($$
  SELECT p.oid::regprocedure::text COLLATE "default", pg_get_userbyid(p.proowner)::text COLLATE "default", has_function_privilege('ductus_app', p.oid, 'EXECUTE')
    FROM pg_proc p
   WHERE p.proname ~ '^(publish_.*_for_submissions?|(approve|request)_work_milestone.*_for_revision|hold_shown_submission|document_submission_asked)$'
   ORDER BY p.proname $$,
  $$ VALUES ('app.approve_work_milestone_for_revision(text,uuid,bigint,text)', 'ductus_identity', true),
            ('collaboration.document_submission_asked(text)', 'ductus_evidence', false),
            ('collaboration.hold_shown_submission(text,uuid)', 'ductus_identity', true),
            ('collaboration.publish_assessment_drafts_for_submissions(uuid,integer,jsonb,uuid[])', 'ductus_identity', true),
            ('collaboration.publish_assessment_for_submission(text,uuid,integer,jsonb,text)', 'ductus_identity', true),
            ('collaboration.publish_work_conclusion_for_submission(text,uuid)', 'ductus_identity', true),
            ('collaboration.publish_work_conclusion_package_for_submission(text,uuid,bigint)', 'ductus_identity', true),
            ('app.request_work_milestone_revision_for_revision(text,uuid,bigint,text,timestamp with time zone)', 'ductus_identity', true) $$,
  'so are those of the publications and the milestones, and the guard of the other actions');
SELECT is_empty($$
  SELECT p.proname FROM pg_proc p, aclexplode(p.proacl) a
   WHERE a.grantee = 0
     AND p.proname ~ '^(publish_.*_for_submissions?|(approve|request)_work_milestone.*_for_revision|hold_shown_submission|document_submission_asked)$' $$,
  'and none of them is open to PUBLIC');

-- 2. Not submitted yet.
SELECT is(pg_temp.ask('vesna', $$ SELECT 'saved' FROM collaboration.save_work_conclusion_draft('doc-a', 'Izmišljeni osvrt.') $$), 'saved', 'fixture: Vesna has a draft of the closing review');
SELECT is(pg_temp.published('vesna', s), 'ZD409', 'nothing is published before a submission, id ' || coalesce(s, 'none')) FROM unnest(ARRAY['other', NULL]) s;
SELECT is(pg_temp.mark('vesna', NULL, 1), 'topic 1 Izmišljeno.', 'a mark for no submission is saved while there is none');
SELECT is(pg_temp.grade('vesna', 'other', '4'), 'ZD409: conflict', 'a work with no submission takes no bound grade');
SELECT is(pg_temp.grade('vesna', NULL, '4'), 'ZD409: not submitted', 'not even one bound to no submission: a grade needs a submission');
SELECT is(pg_temp.held('vesna', NULL), 'held', 'the guard passes for no submission while there is none');
SELECT is(pg_temp.held('vesna', 'other'), 'ZD409: conflict', 'and not for an id');
SELECT is(pg_temp.mark('vesna', 'other', 2), 'ZD409: conflict', 'nor a bound mark');
SELECT pg_temp.requested(1);
SELECT is(pg_temp.grade('vesna', 'other', '4'), 'ZD409: conflict', 'an attempt that is not recorded is no submission');
SELECT is(pg_temp.mark('vesna', NULL, 2), 'ZD409: conflict', 'but it is not none either: the mark for no submission is refused');
SELECT is(pg_temp.published('vesna', NULL), 'ZD409', 'and so are the publications');
SELECT is(pg_temp.held('vesna', NULL), 'ZD409: conflict', 'and so is every action behind the guard');

-- 3. The live submission.
SELECT pg_temp.recorded(1);
SELECT is(pg_temp.grade('vesna', 'other', '4'), 'ZD409: conflict', 'another id is refused for the grade');
SELECT is(pg_temp.mark('vesna', 'other', 2), 'ZD409: conflict', 'and for the mark');
SELECT is(pg_temp.grade('vesna', 'q1', '4'), 'ZD409: conflict', 'the id of the request is not the id of the submission');
SELECT is(pg_temp.grade('vesna', NULL, '4'), 'ZD409: conflict', 'a grade for no submission is refused once there is one');
SELECT is(pg_temp.held('vesna', 's1'), 'held', 'the guard passes for the live submission');
SELECT is(pg_temp.held('vesna', s), 'ZD409: conflict', 'and refuses id ' || coalesce(s, 'none')) FROM unnest(ARRAY['other', 'q1', NULL]) s;
SELECT is(pg_temp.mark('vesna', NULL, 2), 'ZD409: conflict', 'and a mark for no submission is refused once there is one');
SELECT is(pg_temp.published('vesna', s), 'ZD409', 'nor is anything published for id ' || coalesce(s, 'none')) FROM unnest(ARRAY['other', 'q1', NULL]) s;
SELECT is(pg_temp.written(), '/ 1', 'no refusal wrote anything');
SELECT is(pg_temp.publications(), '0 0', 'or published anything');
SELECT is(pg_temp.grade('vesna', 's1', '4'), 'true', 'the submission the teacher saw takes the grade');
SELECT is(pg_temp.mark('vesna', 's1', 2), 'topic 2 Izmišljeno.', 'and the mark');
SELECT is(pg_temp.grade('vesna', 's1', '4'), 'false', 'the same grade again adds no row');
SELECT is(pg_temp.written(), '4 / 2', 'one grade and one mark');

SELECT is(pg_temp.published('vesna', 's1'), 'ok', 'and the publications');
SELECT is(pg_temp.publications(), '2 1', 'an assessment, its correction with the marks and one closing review');
SELECT is(pg_temp.ask('vesna', $$ SELECT 'ok' FROM collaboration.publish_assessment_drafts_for_submissions({z1}, 0,
  '[{"documentId":"doc-a","feedback":"Izmišljeno."}]', ARRAY[{s1}, NULL]::uuid[]) $$), 'ZD422: invalid input', 'another number of ids than works');

-- 4. C-23: without the relation the answer is the same for a right, a wrong and a missing id.
SELECT is(pg_temp.grade(a, s, '5', 'Izmišljeni razlog.'), 'ZD403: forbidden', format('grade: %s with id %s', a, coalesce(s, 'none')))
  FROM unnest(ARRAY['marko', 'iva', 'ana', 'dora', 'boris', 'petra']) a, unnest(ARRAY['s1', 'other', NULL]) s;
SELECT is(pg_temp.mark(a, s, 1), 'ZD403: forbidden', format('mark: %s with id %s', a, coalesce(s, 'none')))
  FROM unnest(ARRAY['marko', 'iva', 'ana', 'dora', 'boris', 'petra']) a, unnest(ARRAY['s1', 'other', NULL]) s;
SELECT is(pg_temp.published(a, s), 'ZD403', format('publications: %s with id %s', a, coalesce(s, 'none')))
  FROM unnest(ARRAY['marko', 'iva', 'ana', 'dora', 'boris', 'petra']) a, unnest(ARRAY['s1', 'other', NULL]) s;
SELECT is(pg_temp.held(a, s), 'ZD403: forbidden', format('guard: %s with id %s', a, coalesce(s, 'none')))
  FROM unnest(ARRAY['marko', 'iva', 'ana', 'dora', 'boris', 'petra']) a, unnest(ARRAY['s1', 'other', NULL]) s;
SELECT is(pg_temp.written(), '4 / 2', 'and none of them wrote');

-- 5. Withdrawn, then a second attempt.
SELECT pg_temp.withdrawn(pg_temp.id('s1'));
SELECT is(pg_temp.grade('vesna', 's1', '5', 'Izmišljeni razlog.'), 'ZD409: conflict', 'a withdrawn submission takes no bound grade');
SELECT is(pg_temp.mark('vesna', 's1', 1), 'ZD409: conflict', 'nor a bound mark');
SELECT is(pg_temp.published('vesna', 's1'), 'ZD409', 'nor a publication, the same content as before either');
SELECT is(pg_temp.mark('vesna', NULL, 2), 'topic 2 Izmišljeno.', 'a withdrawn submission is none');
SELECT is(pg_temp.held('vesna', 's1'), 'ZD409: conflict', 'for the guard too: its id is refused');
SELECT is(pg_temp.held('vesna', NULL), 'held', 'and no submission passes');
SELECT pg_temp.requested(2);
SELECT is(pg_temp.grade('vesna', 's1', '5', 'Izmišljeni razlog.'), 'ZD409: conflict', 'nor while the next attempt waits');
SELECT pg_temp.recorded(2);
SELECT is(pg_temp.grade('vesna', 's1', '5', 'Izmišljeni razlog.'), 'ZD409: conflict', 'the first submission is not the second');
SELECT is(pg_temp.mark('vesna', 's1', 1), 'ZD409: conflict', 'for the mark either');
SELECT is(pg_temp.published('vesna', 's1'), 'ZD409', 'for the publications either');
SELECT is(pg_temp.held('vesna', 's1'), 'ZD409: conflict', 'nor for the guard');
SELECT is(pg_temp.held('vesna', 's2'), 'held', 'which passes for the second');
SELECT is(pg_temp.written(), '4 / 2', 'nothing was written for the old submission');
SELECT is(pg_temp.published('vesna', 's2'), 'ok', 'the second submission takes the publications');
SELECT is(pg_temp.grade('vesna', 's2', '5', 'Izmišljeni razlog.'), 'true', 'the second submission takes the grade');
SELECT is(pg_temp.mark('vesna', 's2', 1), 'topic 1 Izmišljeno.', 'and the mark');
SELECT is(pg_temp.written(), '4,5 / 1', 'the history keeps both grades');

-- 6. The entry points without an id are as they were.
SELECT is(pg_temp.ask('vesna', $$ SELECT collaboration.put_work_grade('doc-a', '3', 'Izmišljeni razlog.', false)::text $$),
  'true', 'the call without an id still writes');

-- 7. Returned for revision.
SELECT is(pg_temp.ask('vesna', $$ SELECT outcome FROM app.return_work_for_revision(
  'doc-a', 'Izmišljeni komentar za doradu.', now() + interval '10 days', {s2}::uuid) $$), 'returned',
  'fixture: Vesna returns the second submission');
SELECT is(pg_temp.grade('vesna', 's2', '3', 'Izmišljeni razlog.'), 'ZD409: conflict', 'a returned submission takes no bound grade');
SELECT is(pg_temp.mark('vesna', 's2', 2), 'ZD409: conflict', 'nor a bound mark');
SELECT is(pg_temp.published('vesna', 's2'), 'ZD409', 'nor a publication');
SELECT is(pg_temp.held('vesna', 's2'), 'ZD409: conflict', 'nor anything behind the guard');
SELECT is(pg_temp.written(), '4,5,3 / 1', 'nothing was written after the return');

SELECT * FROM finish();
ROLLBACK;
