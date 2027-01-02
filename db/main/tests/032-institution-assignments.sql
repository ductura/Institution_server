-- Assignments, their versions and the acknowledgment of the notice (B-7
-- part 2; docs/ARCHITECTURE.md 3; plan of attack on issue #153, items 20 to
-- 25 and 28 to 30). Items 26 and 27 need parallel sessions and are in
-- tests/integration/institution.integration.test.ts.
-- Synthetic fixtures only (fixtures/institution.inc): Z1 of K1 is at version
-- 2, which Ana has acknowledged and Dora has not.
BEGIN;
\ir fixtures/institution.inc
SET LOCAL lc_messages TO 'C';

SELECT plan(154);

-- The eleven arguments of a version as SQL text, with up to two replaced;
-- the word range (DAN-229) is unset here and tested in 035.
CREATE FUNCTION pg_temp.content(p_field text DEFAULT NULL, p_value text DEFAULT NULL,
                                p_field2 text DEFAULT NULL, p_value2 text DEFAULT NULL) RETURNS text
LANGUAGE sql AS $f$
  SELECT string_agg(CASE d.field WHEN p_field THEN p_value WHEN p_field2 THEN p_value2 ELSE d.value END, ', ' ORDER BY d.n)
  FROM (VALUES
    (1, 'title', $$'Esej o izmišljenoj temi'$$),
    (2, 'instructions', $$E'Prvi red uputa.\n\tDrugi red.'$$),
    (3, 'work_type', $$'essay'$$),
    (4, 'opens_at', $$'2026-11-02 08:00+01'$$),
    (5, 'due_at', $$'2026-12-01 23:59+01'$$),
    (6, 'ai_policy', $$'partially_allowed'$$),
    (7, 'ai_purposes', $$'{formatting,proofreading}'$$),
    (8, 'evidence_profile', $$'extended'$$),
    (9, 'import_allowed', 'true'),
    (10, 'word_min', 'NULL'),
    (11, 'word_max', 'NULL')
  ) AS d (n, field, value)
$f$;
CREATE FUNCTION pg_temp.create_in(p_actor text, p_course text, p_content text) RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format('SELECT institution.create_assignment(%s, %s)', p_course, p_content))
$$;
CREATE FUNCTION pg_temp.publish(p_actor text, p_assignment text, p_expected text, p_content text) RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format('SELECT institution.publish_assignment_version(%s, %s, %s)', p_assignment, p_expected, p_content))
$$;
CREATE FUNCTION pg_temp.counts() RETURNS text
LANGUAGE sql AS $$
  SELECT concat_ws(' ', (SELECT count(*) FROM institution.assignment), (SELECT count(*) FROM institution.assignment_version),
                        (SELECT count(*) FROM institution.notice_acknowledgment))
$$;

-- 1. Without an open session every function refuses and changes nothing
-- (plan 8). "expired" and "closed" are sessions of Ana, who has acknowledged.
SELECT is(pg_temp.ask(a.actor, c.call), 'ZD401: not authenticated', a.actor || ': ' || c.name || ' is refused')
FROM unnest(ARRAY['anon', 'expired', 'closed', 'unknown']) WITH ORDINALITY AS a (actor, n)
CROSS JOIN (VALUES
  (1, 'create_assignment', format('SELECT institution.create_assignment({k1}, %s)', pg_temp.content())),
  (2, 'publish_assignment_version', format('SELECT institution.publish_assignment_version({z1}, 2, %s)', pg_temp.content())),
  (3, 'acknowledge_notice', 'SELECT institution.acknowledge_notice({z1}, 2, 1)')
) AS c (n, name, call)
ORDER BY a.n, c.n;
SELECT is(
  pg_temp.ask(a.actor, 'SELECT institution.has_acknowledged_current({z1})::text'), 'false',
  a.actor || ': has_acknowledged_current answers false'
)
FROM unnest(ARRAY['anon', 'expired', 'closed', 'unknown']) WITH ORDINALITY AS a (actor, n)
ORDER BY a.n;
SELECT is(pg_temp.counts(), '3 4 4', 'the refused calls left no row behind');

-- 2. create_assignment: a teacher of that course only. A course one may not
-- manage and no course read the same (plan 4, 5 and 11).
SELECT is(
  pg_temp.create_in(v.actor, v.course, pg_temp.content()), 'ZD403: forbidden',
  format('%s: create_assignment in %s is refused (%s)', v.actor, v.course, v.why)
)
FROM (VALUES
  (1, 'ana', '{k1}', 'student of the course'),
  (2, 'boris', '{k1}', 'not a member'),
  (3, 'marko', '{k1}', 'teacher of another course'),
  (4, 'iva', '{k1}', 'administrator'),
  (5, 'nina', '{k1}', 'teacher role not confirmed'),
  (6, 'petra', '{k1}', 'teacher at another institution'),
  (7, 'vesna', '{k2}', 'teacher of another course'),
  (8, 'vesna', '{nobody}', 'no such course'),
  (9, 'vesna', 'NULL', 'no course given')
) AS v (n, actor, course, why)
ORDER BY v.n;
SELECT is(pg_temp.counts(), '3 4 4', 'the refused calls created nothing');

-- Plan 28: the assignment and its first version arrive together.
CREATE TEMP TABLE made AS SELECT pg_temp.create_in('vesna', '{k1}', pg_temp.content()) AS id;
SELECT matches((SELECT id FROM made), '^[0-9a-f-]{36}$', 'Vesna creates an assignment in K1');
SELECT is(
  (SELECT concat_ws(' ', a.course_id = pg_temp.id('k1'), a.current_version, a.created_by = pg_temp.id('vesna'), a.created_at = now(),
                    (SELECT string_agg(v.version_no::text, ',') FROM institution.assignment_version v WHERE v.assignment_id = a.id))
   FROM institution.assignment a, made WHERE a.id::text = made.id),
  't 1 t t 1', 'it belongs to K1, names Vesna and the database time, and points at its only version, number 1'
);
SELECT is(
  (SELECT concat_ws('|', v.title, v.instructions = E'Prvi red uputa.\n\tDrugi red.', v.work_type,
                    v.opens_at = '2026-11-02 08:00+01', v.due_at = '2026-12-01 23:59+01', v.ai_policy, v.ai_purposes,
                    v.evidence_profile, v.import_allowed, v.created_by = pg_temp.id('vesna'), v.created_at = now())
   FROM institution.assignment_version v, made WHERE v.assignment_id::text = made.id),
  'Esej o izmišljenoj temi|t|essay|t|t|partially_allowed|{formatting,proofreading}|extended|t|t|t',
  'the version holds what was sent, lines and tab of the instructions included'
);
SELECT is(
  pg_temp.ask('ana', format('SELECT title FROM institution.assignment_version WHERE assignment_id = %L', (SELECT id FROM made)))
  || ' / ' || pg_temp.ask('boris', format('SELECT count(*) FROM institution.assignment WHERE id = %L', (SELECT id FROM made))),
  'Esej o izmišljenoj temi / 0', 'a student of K1 reads it at once, a student outside K1 does not'
);
-- The pointer is a foreign key checked at commit. Checked now instead, it
-- holds for every assignment so far, and neither an assignment without a
-- version nor a pointer to a missing version can be written.
SET CONSTRAINTS ALL IMMEDIATE;
SELECT throws_ok(
  format('INSERT INTO institution.assignment (course_id, institution_id, created_by) VALUES (%L, %L, %L)',
         pg_temp.id('k1'), pg_temp.id('fak_a'), pg_temp.id('vesna')),
  '23503', NULL, 'an assignment without its first version cannot be stored, by the owner either'
);
SELECT throws_ok(
  format('UPDATE institution.assignment SET current_version = 9 WHERE id = %L', pg_temp.id('z1')),
  '23503', NULL, 'nor can the pointer name a version that does not exist'
);
SET CONSTRAINTS ALL DEFERRED;

-- 3. What a version may hold (plan 23, 29 and 30). Every refusal is the same
-- two words, whatever was sent.
SELECT is(
  pg_temp.create_in('vesna', '{k1}', pg_temp.content(v.field, v.value)), 'ZD422: invalid input',
  'create_assignment refuses ' || v.what
)
FROM (VALUES
  (1, 'title', $$''$$, 'an empty title'),
  (2, 'title', $$'   '$$, 'a title of spaces'),
  (3, 'title', $$repeat('a', 201)$$, 'a title of 201 characters'),
  (4, 'title', $$repeat('a', 100000)$$, 'a title of 100,000 characters'),
  (5, 'title', $$E'two\nlines'$$, 'a line break in the title'),
  (6, 'title', $$U&'zero\200Bwidth'$$, 'a zero-width character in the title'),
  (7, 'title', $$U&'bidi\202Eoverride'$$, 'a bidirectional override in the title'),
  (8, 'title', $$U&'\3164'$$, 'a title that is one invisible filler'),
  (9, 'title', 'NULL', 'a missing title'),
  (10, 'instructions', $$repeat('a', 20001)$$, 'instructions of 20,001 characters'),
  (11, 'instructions', $$repeat('a', 1000000)$$, 'instructions of a million characters'),
  (12, 'instructions', $$E'bell\x07'$$, 'a control character in the instructions'),
  (13, 'instructions', $$U&'c1\0085control'$$, 'a C1 control in the instructions'),
  (14, 'instructions', $$U&'bidi\202Eoverride'$$, 'a bidirectional override in the instructions'),
  (15, 'instructions', $$U&'bidi\2066isolate'$$, 'a directional isolate in the instructions'),
  (16, 'instructions', 'NULL', 'missing instructions'),
  (17, 'work_type', $$'homework'$$, 'a work type outside D-03'),
  (18, 'work_type', $$'ESSAY'$$, 'a work type in another letter case'),
  (19, 'work_type', $$''$$, 'an empty work type'),
  (20, 'work_type', 'NULL', 'a missing work type'),
  (21, 'opens_at', $$'2026-12-01 23:59+01'$$, 'an opening at the very moment of the deadline'),
  (22, 'opens_at', $$'2026-12-02 00:00+01'$$, 'an opening after the deadline'),
  (23, 'opens_at', $$'-infinity'$$, 'an assignment that was always open'),
  (24, 'opens_at', 'NULL', 'a missing opening'),
  (25, 'due_at', $$'infinity'$$, 'a deadline that never comes'),
  (26, 'due_at', 'NULL', 'a missing deadline'),
  (27, 'ai_policy', $$'encouraged'$$, 'an AI rule wider than the rule of K1 (D-52)'),
  (28, 'ai_policy', $$'required'$$, 'an AI rule outside D-52'),
  (29, 'ai_policy', $$''$$, 'an empty AI rule'),
  (30, 'ai_policy', 'NULL', 'a missing AI rule'),
  (31, 'ai_policy', $$'prohibited'$$, 'a prohibition that still lists purposes'),
  (32, 'ai_purposes', $$'{formatting,ghostwriting}'$$, 'a purpose outside D-80'),
  (33, 'ai_purposes', $$'{{formatting},{proofreading}}'$$, 'purposes in two dimensions'),
  (34, 'ai_purposes', $$ARRAY['formatting', NULL]$$, 'a missing purpose in the list'),
  (35, 'ai_purposes', $$'{formatting,formatting,formatting,formatting,formatting,formatting}'$$, 'six purposes'),
  (36, 'ai_purposes', 'NULL', 'missing purposes'),
  (37, 'evidence_profile', $$'standard-v1'$$, 'an evidence profile outside D-05'),
  (38, 'evidence_profile', 'NULL', 'a missing evidence profile'),
  (39, 'import_allowed', 'NULL', 'a missing answer on import')
) AS v (n, field, value, what)
ORDER BY v.n;
SELECT is(
  pg_temp.create_in('marko', '{k2}', pg_temp.content()), 'ZD422: invalid input',
  'Marko cannot allow AI in an assignment of K2, whose course rule prohibits it'
);
SELECT matches(
  pg_temp.ask('vesna', format('SELECT institution.create_assignment({k1}, %s, %s)', pg_temp.content(), v.extra)),
  '^42883: ', 'create_assignment has no parameter for ' || v.what
)
FROM (VALUES (1, '{boris}', 'the creator'), (2, '7', 'the version number')) AS v (n, extra, what)
ORDER BY v.n;
SELECT is(pg_temp.counts(), '4 5 4', 'the refused calls created nothing: only the assignment of section 2 was added');

SELECT matches(
  pg_temp.create_in(v.actor, v.course, pg_temp.content(v.field, v.value, v.field2, v.value2)), '^[0-9a-f-]{36}$',
  'create_assignment accepts ' || v.what
)
FROM (VALUES
  (1, 'vesna', '{k1}', 'title', $$'<script>alert(1)</script>'$$, NULL, NULL, 'markup in the title, as plain text'),
  (2, 'vesna', '{k1}', 'title', $$repeat('a', 200)$$, NULL, NULL, 'a title of 200 characters'),
  (3, 'vesna', '{k1}', 'instructions', $$repeat('a', 20000)$$, NULL, NULL, 'instructions of 20,000 characters'),
  (4, 'vesna', '{k1}', 'instructions', $$E'<img src=x onerror=alert(1)>\r\n\tdrugi red'$$, NULL, NULL, 'markup and line ends in the instructions'),
  (5, 'vesna', '{k1}', 'ai_policy', $$'prohibited'$$, 'ai_purposes', $$'{}'$$, 'a rule narrower than the rule of K1'),
  (6, 'vesna', '{k1}', 'ai_purposes', $$'{}'$$, NULL, NULL, 'a partial permission with no purpose listed'),
  (7, 'marko', '{k2}', 'ai_policy', $$'prohibited'$$, 'ai_purposes', $$'{}'$$, 'a prohibition in K2, where the course prohibits AI'),
  (8, 'petra', '{k3}', 'ai_policy', $$'encouraged'$$, 'ai_purposes', $$'{formatting,proofreading,literature_search,transcription,translation}'$$,
   'the widest rule with all five purposes in K3, where the course encourages AI'),
  (9, 'vesna', '{k1}', 'evidence_profile', $$'basic'$$, 'import_allowed', 'false', 'the basic profile without import'),
  (10, 'vesna', '{k1}', 'work_type', $$'short_paper'$$, NULL, NULL, 'the work type short_paper'),
  (11, 'vesna', '{k1}', 'work_type', $$'seminar_paper'$$, NULL, NULL, 'the work type seminar_paper'),
  (12, 'vesna', '{k1}', 'work_type', $$'bachelor_thesis'$$, NULL, NULL, 'the work type bachelor_thesis'),
  (13, 'vesna', '{k1}', 'work_type', $$'master_thesis'$$, NULL, NULL, 'the work type master_thesis'),
  (14, 'vesna', '{k1}', 'work_type', $$'specialist_thesis'$$, NULL, NULL, 'the work type specialist_thesis'),
  (15, 'vesna', '{k1}', 'work_type', $$'doctoral_thesis'$$, NULL, NULL, 'the work type doctoral_thesis')
) AS v (n, actor, course, field, value, field2, value2, what)
ORDER BY v.n;
SELECT is(
  (SELECT string_agg(v.title, '') FROM institution.assignment_version v WHERE v.title LIKE '<%')
  || ' / ' || (SELECT string_agg(v.instructions, '') FROM institution.assignment_version v WHERE v.instructions LIKE '<%'),
  E'<script>alert(1)</script> / <img src=x onerror=alert(1)>\r\n\tdrugi red',
  'markup is stored and returned as the same plain text'
);

-- Plan 30: on 25 Oct 2026 the clock in Zagreb shows 02:30 twice. Instants are
-- stored and compared, not what the clock shows.
SET LOCAL TimeZone TO 'Europe/Zagreb';
CREATE TEMP TABLE night AS
SELECT pg_temp.create_in('vesna', '{k1}', pg_temp.content('opens_at', $$'2026-10-25 02:30+02'$$, 'due_at', $$'2026-10-25 02:30+01'$$)) AS id;
SELECT is(
  (SELECT concat_ws(' ', v.opens_at, v.due_at, v.due_at - v.opens_at) FROM institution.assignment_version v, night
   WHERE v.assignment_id::text = night.id),
  '2026-10-25 02:30:00+02 2026-10-25 02:30:00+01 01:00:00',
  'an assignment that opens at the first 02:30 and is due at the second lasts one hour'
);
SELECT is(
  pg_temp.create_in('vesna', '{k1}', pg_temp.content('opens_at', $$'2026-10-25 02:30+01'$$, 'due_at', $$'2026-10-25 02:30+02'$$)),
  'ZD422: invalid input', 'the other way round the deadline is an hour before the opening, and it is refused'
);
CREATE TEMP TABLE noon AS
SELECT pg_temp.create_in('vesna', '{k1}', pg_temp.content('opens_at', $$'2026-10-24 12:00'$$, 'due_at', $$'2026-10-25 12:00'$$)) AS id;
SELECT is(
  (SELECT extract(epoch FROM v.due_at - v.opens_at) / 3600 FROM institution.assignment_version v, noon
   WHERE v.assignment_id::text = noon.id),
  25::numeric, 'from noon to noon across that night, written without an offset in Zagreb time, is 25 hours'
);
RESET TimeZone;

-- 4. A version is immutable (plan 20), for the owner role as well. The B-8
-- project FK prevents truncating its assignment parent; the row trigger and
-- the TRUNCATE trigger are each tested apart from that FK guard.
SET CONSTRAINTS ALL IMMEDIATE;
SELECT is(
  pg_temp.ask_as('ductus_identity', 'anon', v.statement), 'ZD403: assignment version is immutable',
  'the owner role cannot ' || v.what
)
FROM (VALUES
  (1, 'rewrite a version', $$ UPDATE institution.assignment_version SET title = 'Drugi naslov' WHERE assignment_id = {z1} $$),
  (2, 'widen a version', $$ UPDATE institution.assignment_version SET ai_policy = 'encouraged', import_allowed = true WHERE assignment_id = {z2} $$),
  (3, 'delete a version', $$ DELETE FROM institution.assignment_version WHERE assignment_id = {z1} AND version_no = 1 $$)
) AS v (n, what, statement)
ORDER BY v.n;
SELECT is(
  pg_temp.ask_as('ductus_identity', 'anon',
    'TRUNCATE institution.assignment_version, institution.assignment, institution.notice_acknowledgment'),
  '0A000: cannot truncate a table referenced in a foreign key constraint',
  'the evidence project FK prevents truncating the assignment parent'
);
-- The FK guard above stops TRUNCATE before any trigger runs. With CASCADE the
-- FK guard is satisfied, so the statement reaches the BEFORE TRUNCATE
-- trigger; run as the operator, which no privilege check stops. A statement
-- that does go through is rolled back here, so a missing trigger fails the
-- assertion without emptying the fixture.
CREATE FUNCTION pg_temp.try_rolled_back(p_sql text) RETURNS text
LANGUAGE plpgsql AS $$
BEGIN
  EXECUTE p_sql;
  RAISE EXCEPTION 'went through' USING ERRCODE = 'ZT001';
EXCEPTION WHEN OTHERS THEN
  RETURN SQLSTATE || ': ' || SQLERRM;
END
$$;
SET LOCAL client_min_messages TO warning;
SELECT is(
  pg_temp.try_rolled_back('TRUNCATE institution.assignment_version, institution.assignment CASCADE'),
  'ZD403: assignment version is immutable',
  'nor can the operator empty the versions, even with CASCADE past the FK guard'
);
-- docs/TESTING.md 5: without the trigger the same TRUNCATE goes through.
-- CASCADE also reaches the append-only evidence tables, whose own TRUNCATE
-- triggers (041) would stop it with another message; they are set aside too,
-- so this control isolates the assignment version trigger alone.
ALTER TABLE institution.assignment_version DISABLE TRIGGER assignment_version_no_truncate;
ALTER TABLE evidence.document_revision DISABLE TRIGGER evidence_revision_no_truncate;
ALTER TABLE evidence.segment DISABLE TRIGGER evidence_segment_no_truncate;
ALTER TABLE evidence.receipt DISABLE TRIGGER evidence_receipt_no_truncate;
ALTER TABLE evidence.docx_v4_import_revision_link DISABLE TRIGGER docx_v4_import_link_no_truncate;
ALTER TABLE evidence.submission_request DISABLE TRIGGER evidence_submission_request_no_truncate;
ALTER TABLE evidence.submission DISABLE TRIGGER evidence_submission_no_truncate;
ALTER TABLE evidence.submission_receipt_issuance DISABLE TRIGGER submission_receipt_issuance_no_truncate;
ALTER TABLE evidence.submission_receipt_unconfirmed DISABLE TRIGGER submission_receipt_unconfirmed_no_truncate;
ALTER TABLE evidence.submission_receipt DISABLE TRIGGER submission_receipt_no_truncate;
ALTER TABLE evidence.document_checkpoint DISABLE TRIGGER evidence_checkpoint_no_truncate;
-- A reconstruction checkpoint (SRV-1503) references the package and is append-only.
ALTER TABLE evidence.reconstruction_checkpoint DISABLE TRIGGER reconstruction_checkpoint_no_truncate;
-- A verified part of the writing record (IP-17) references the package too.
ALTER TABLE evidence.chain_part_check DISABLE TRIGGER chain_part_check_no_truncate;
-- The access log (080) references the assignment too and is append-only.
ALTER TABLE audit.access_log DISABLE TRIGGER access_log_no_truncate;
-- The notice read mark (SRV-06) references the assignment and is append-only.
ALTER TABLE institution.notice_read DISABLE TRIGGER notice_read_no_truncate;
-- A student's note (SRV-21) references the assignment and is append-only.
ALTER TABLE evidence.submission_note DISABLE TRIGGER submission_note_no_truncate;
-- The marks of the notes (R-146) reference them and the submission.
ALTER TABLE evidence.source_self_report DISABLE TRIGGER source_self_report_no_truncate;
ALTER TABLE evidence.submission_reconstruction DISABLE TRIGGER submission_reconstruction_no_truncate;
ALTER TABLE evidence.submission_record_check DISABLE TRIGGER submission_record_check_no_truncate;
-- A student's amendment or dispute of an event (SRV-1314) references the assignment and is append-only.
ALTER TABLE evidence.event_dispute DISABLE TRIGGER event_dispute_no_truncate;
-- A student's explanation of an event (NF-STUDENT-OBJASNJENJE) references the assignment and is append-only.
ALTER TABLE evidence.event_explanation DISABLE TRIGGER event_explanation_no_truncate;
-- The kind of origin of a change (SRV-0910) references the assignment and is append-only.
ALTER TABLE evidence.origin_change DISABLE TRIGGER origin_change_no_truncate;
-- The trash of a draft and the deletion requests of a work and their trail (D-299) reference the document and are append-only.
ALTER TABLE evidence.draft_trash DISABLE TRIGGER draft_trash_no_truncate;
ALTER TABLE evidence.work_deletion_request DISABLE TRIGGER work_deletion_request_no_truncate;
ALTER TABLE evidence.work_deletion_event DISABLE TRIGGER work_deletion_event_no_truncate;
-- The findings of the match with the assistant (SRV-1230) reference the assignment and are append-only.
ALTER TABLE evidence.assistant_match_finding DISABLE TRIGGER assistant_match_finding_no_truncate;
ALTER TABLE evidence.assistant_match_attachment DISABLE TRIGGER assistant_match_attachment_no_truncate;
ALTER TABLE evidence.assistant_match_explanation DISABLE TRIGGER assistant_match_explanation_no_truncate;
-- An exclusion from the report and its restoration (IZVJ-UKLONI-IZVOR-SRV) reference the assignment and are append-only.
ALTER TABLE evidence.report_exclusion DISABLE TRIGGER report_exclusion_no_truncate;
ALTER TABLE evidence.report_exclusion_restore DISABLE TRIGGER report_exclusion_restore_no_truncate;
-- An exclusion of a source of the check and its restoration (PODUDARNOST-IZUZIMANJE-SRV) likewise.
ALTER TABLE evidence.similarity_exclusion DISABLE TRIGGER similarity_exclusion_no_truncate;
ALTER TABLE evidence.similarity_exclusion_restore DISABLE TRIGGER similarity_exclusion_restore_no_truncate;
-- A work's attachment (SRV-10B) references the assignment and is append-only.
ALTER TABLE institution.work_attachment DISABLE TRIGGER work_attachment_no_truncate;
-- A blurred copy of it (ED-POB-142-SRV) references the attachment and is append-only.
ALTER TABLE institution.work_attachment_blur DISABLE TRIGGER work_attachment_blur_no_truncate;
-- So does what its file said about itself (TEH-88).
ALTER TABLE institution.work_attachment_origin DISABLE TRIGGER work_attachment_origin_no_truncate;
-- A research attachment and its descriptions (SRV-PRILOZI-ISTR) reference the assignment and are append-only.
ALTER TABLE institution.research_attachment DISABLE TRIGGER research_attachment_no_truncate;
ALTER TABLE institution.research_attachment_version DISABLE TRIGGER research_attachment_version_no_truncate;
-- A drawing and its versions (PRILOG-CRTEZ-VERZIJE-SRV) reference the assignment and are append-only.
ALTER TABLE institution.work_drawing DISABLE TRIGGER work_drawing_no_truncate;
ALTER TABLE institution.work_citation_style_choice DISABLE TRIGGER work_citation_style_choice_no_truncate;
ALTER TABLE institution.work_drawing_version DISABLE TRIGGER work_drawing_version_no_truncate;
-- A deadline extension (SRV-1108) references the assignment and is append-only.
ALTER TABLE institution.deadline_extension DISABLE TRIGGER deadline_extension_no_truncate;
-- A late-submission exception (SRV-NF4-IZNIMKA-ZAPIS) and its audit event reference the assignment and are append-only.
ALTER TABLE institution.late_submission_exception DISABLE TRIGGER late_submission_exception_no_truncate;
ALTER TABLE audit.late_submission_exception_event DISABLE TRIGGER late_submission_exception_event_no_truncate;
-- A deadline grant of a work team (TIM-ROK-IZNIMKA-SRV) references the assignment and its team and is append-only.
ALTER TABLE institution.team_deadline_grant DISABLE TRIGGER team_deadline_grant_no_truncate;
-- NF-N-PRIGOVOR-SRV: the trail of an objection references the assignment and is append-only.
ALTER TABLE audit.assessment_objection_event DISABLE TRIGGER assessment_objection_event_no_truncate;
-- The Merlin package (SRV-1110) and the record of its downloads reference the assignment and refuse TRUNCATE.
ALTER TABLE institution.merlin_package DISABLE TRIGGER merlin_package_no_truncate;
ALTER TABLE institution.merlin_package_download DISABLE TRIGGER merlin_package_download_no_truncate;
-- The assistant's conversations and requests (SRV-1202) reference the
-- assignment, their messages and ledger rows the requests; none is truncated.
ALTER TABLE assistant.conversation DISABLE TRIGGER conversation_no_truncate;
ALTER TABLE assistant.request DISABLE TRIGGER request_no_truncate;
ALTER TABLE assistant.message DISABLE TRIGGER message_no_truncate;
ALTER TABLE assistant.cost_ledger DISABLE TRIGGER cost_ledger_no_truncate;
-- The tool setting of an assignment, its trail, the tool steps and the loop
-- reservations of the requests (SRV-1207) refuse TRUNCATE too.
ALTER TABLE assistant.assignment_tool_setting DISABLE TRIGGER assignment_tool_setting_no_truncate;
ALTER TABLE audit.assistant_tool_setting_event DISABLE TRIGGER assistant_tool_setting_event_no_truncate;
ALTER TABLE assistant.tool_step DISABLE TRIGGER tool_step_no_truncate;
ALTER TABLE assistant.tool_loop_reservation DISABLE TRIGGER tool_loop_reservation_no_truncate;
-- SRV-1809: a transfer record references the conversation and is append-only.
ALTER TABLE assistant.ai_transfer DISABLE TRIGGER ai_transfer_no_truncate;
-- PROC-RAZGOVOR-SRV: a suggestion's cost row references the assignment and is append-only.
ALTER TABLE assistant.interview_suggestion_request DISABLE TRIGGER interview_suggestion_request_no_truncate;
-- SRV-1809: the links of a segment to transfer records reference the segment; append-only.
ALTER TABLE evidence.segment_ai_transfer DISABLE TRIGGER segment_ai_transfer_no_truncate;
-- Declarations, their uploads and conversation attachments reference evidence projects of the assignment.
ALTER TABLE declaration.statement DISABLE TRIGGER statement_no_truncate;
ALTER TABLE declaration.external_attachment DISABLE TRIGGER attachment_no_truncate;
ALTER TABLE declaration.conversation_attachment DISABLE TRIGGER conversation_attachment_no_truncate;
-- SRV-1903: the withdrawal switch references the assignment; a withdrawal and
-- its bound signature reference the submission. All three are append-only.
ALTER TABLE institution.submission_withdrawal_setting DISABLE TRIGGER submission_withdrawal_setting_no_truncate;
ALTER TABLE evidence.submission_withdrawal DISABLE TRIGGER evidence_submission_withdrawal_no_truncate;
ALTER TABLE evidence.submission_withdrawal_receipt DISABLE TRIGGER evidence_submission_withdrawal_receipt_no_truncate;
-- SRV-1606: a return of a work references the submission; append-only.
ALTER TABLE evidence.submission_return DISABLE TRIGGER evidence_submission_return_no_truncate;
ALTER TABLE evidence.submission_acceptance DISABLE TRIGGER evidence_submission_acceptance_no_truncate;
-- The record of an import (SRV-1803) references the assignment; it is append only.
ALTER TABLE collaboration.import_event DISABLE TRIGGER import_event_no_truncate;
ALTER TABLE collaboration.import_preview_nodes DISABLE TRIGGER import_preview_nodes_immutable;
ALTER TABLE collaboration.import_confirmation DISABLE TRIGGER import_confirmation_no_truncate;
ALTER TABLE collaboration.studio_import DISABLE TRIGGER studio_import_immutable;
ALTER TABLE collaboration.studio_import_block DISABLE TRIGGER studio_import_block_immutable;
-- The versions of a milestone (PROC-KT-SRV) reference the assignment and its milestones; append only.
ALTER TABLE collaboration.milestone_version DISABLE TRIGGER milestone_version_no_truncate;
ALTER TABLE collaboration.milestone_version_confirmation DISABLE TRIGGER milestone_version_confirmation_no_truncate;
ALTER TABLE collaboration.milestone_version_share DISABLE TRIGGER milestone_version_share_no_truncate;
-- The file facts of a version (PROC-META-SRV) reference the version; append only.
ALTER TABLE collaboration.milestone_file_facts DISABLE TRIGGER milestone_file_facts_no_truncate;
-- The cloud source of a version (PROC-DRIVE-SRV) references the version; append only.
ALTER TABLE collaboration.milestone_version_cloud_source DISABLE TRIGGER milestone_version_cloud_source_no_truncate;
-- The events of a milestone (SRV-1520) reference the assignment through work_milestone; append only.
ALTER TABLE institution.work_milestone_event DISABLE TRIGGER work_milestone_event_no_truncate;
-- The trail of an interview preparation (SRV-1530) references the assignment through the interview; it is append only.
ALTER TABLE audit.work_interview_event DISABLE TRIGGER work_interview_event_no_truncate;
-- The removals of a source proof (SRV-ED-IZVOR-POTVRDA-UKLONI) reference the assignment; they are append only.
ALTER TABLE audit.source_proof_removal_event DISABLE TRIGGER source_proof_removal_event_no_truncate;
-- The trail of the teacher's switch of the rhythm (PIL-P1-RITAM-SRV) references the assignment; it is append only.
ALTER TABLE audit.input_rhythm_switch_event DISABLE TRIGGER input_rhythm_switch_event_no_truncate;
-- The trail of the teacher's declaration switch (PIL-K-IZJAVA-SRV) references the assignment; it is append only.
ALTER TABLE audit.declaration_required_event DISABLE TRIGGER declaration_required_event_no_truncate;
-- The trail of the teacher's profile tools (SRV-ED-PROFIL-ALATI) references the assignment; it is append only.
ALTER TABLE audit.profile_tools_event DISABLE TRIGGER profile_tools_event_no_truncate;
-- The trail of the teacher's declaration question (SRV-IZJAVA-PITANJE) references the assignment; it is append only.
ALTER TABLE audit.declaration_question_event DISABLE TRIGGER declaration_question_event_no_truncate;
-- The trail of the teacher's practice feedback switch (FUN-ASISTENT-POVRATNA-BAZA) references the assignment; it is append only.
ALTER TABLE audit.assistant_practice_feedback_event DISABLE TRIGGER assistant_practice_feedback_event_no_truncate;
ALTER TABLE declaration.question_answer DISABLE TRIGGER question_answer_no_truncate;
ALTER TABLE declaration.mismatch_explanation DISABLE TRIGGER mismatch_explanation_no_truncate;
ALTER TABLE declaration.reflection DISABLE TRIGGER reflection_no_truncate;
-- The record of a restore (INT-21) references the revisions of a work; it is append only.
ALTER TABLE evidence.revision_restore DISABLE TRIGGER revision_restore_no_truncate;
ALTER TABLE evidence.paragraph_restore DISABLE TRIGGER paragraph_restore_no_truncate;
ALTER TABLE evidence.refused_transition DISABLE TRIGGER refused_transition_no_truncate;
-- The names of saved points (SRV-ED-VERZIJA-TOCKA) reference the checkpoints of a work; append only.
ALTER TABLE evidence.revision_point DISABLE TRIGGER revision_point_no_truncate;
-- The ranges of origin of a revision (SRV-KARTA-RASPON) reference the revisions of a work; append only.
ALTER TABLE evidence.origin_segment DISABLE TRIGGER origin_segment_no_truncate;
-- The Lekta changes of a revision (PODRIJETLO-LEKTA-SRV) reference the revisions of a work; append only.
ALTER TABLE evidence.lekta_edit DISABLE TRIGGER lekta_edit_no_truncate;
-- The resolution of a revision committed over a conflict (F4-EDI-R05-SRV) references the revisions and receipts; append only.
ALTER TABLE evidence.revision_resolution DISABLE TRIGGER revision_resolution_no_truncate;
-- The mark of steps not received before a revision (OPORAVAK-SLANJA) references the revisions and receipts; append only.
ALTER TABLE evidence.steps_not_received DISABLE TRIGGER steps_not_received_no_truncate;
-- The evidence of a team's shared document (NF-S-TIM-DOK-SRV-2) references the work; it is append only.
ALTER TABLE evidence.team_document DISABLE TRIGGER team_document_no_truncate;
ALTER TABLE evidence.segment_author DISABLE TRIGGER segment_author_no_truncate;
-- The submission of a team's shared document (NF-S-TIM-DOK-SRV-3) references the submission; it is append only.
ALTER TABLE evidence.team_submission DISABLE TRIGGER team_submission_no_truncate;
ALTER TABLE evidence.team_submission_member DISABLE TRIGGER team_submission_member_no_truncate;
ALTER TABLE evidence.team_submission_withdrawal DISABLE TRIGGER team_submission_withdrawal_no_truncate;
ALTER TABLE evidence.team_submission_request DISABLE TRIGGER team_submission_request_no_truncate;
-- The student's message with a request to submit (ED-OGL-6-SRV) references the request; it is append only.
ALTER TABLE evidence.submission_request_message DISABLE TRIGGER submission_request_message_no_truncate;
-- The retention rule bound at the click (RITAM-ROK-SRV) references the request; it is append only.
ALTER TABLE evidence.submission_request_retention DISABLE TRIGGER submission_request_retention_no_truncate;
-- The rules of origin bound at the click (R-155) reference the request; they are append only.
ALTER TABLE evidence.submission_request_origin_rules DISABLE TRIGGER submission_request_origin_rules_no_truncate;
-- The contents of a submission fixed at the click (TEH-54) reference the request; they are append only.
ALTER TABLE evidence.submission_request_contents DISABLE TRIGGER submission_request_contents_no_truncate;
-- A reflection on a submission (EF-14) references the submission; it is append only.
ALTER TABLE evidence.submission_reflection DISABLE TRIGGER submission_reflection_no_truncate;
-- The issued files of a submission (R-94) reference it; they are append only.
ALTER TABLE evidence.issued_work_file DISABLE TRIGGER issued_work_file_no_truncate;
-- The agreed tasks of a consultation record (SRV-MENTOR-1) reference the assignment through the record; they are append only.
ALTER TABLE collaboration.consultation_task DISABLE TRIGGER consultation_task_no_truncate;
ALTER TABLE collaboration.consultation_task_mark DISABLE TRIGGER consultation_task_mark_no_truncate;
-- The versions of the rubric of an assignment (SRV-V17-RUBRIC-DEF) reference the assignment; they are append only.
ALTER TABLE institution.assignment_rubric_version DISABLE TRIGGER assignment_rubric_version_no_truncate;
-- The teams of an assignment (SRV-V19-GRUPA-BAZA) reference the assignment; they are append only.
ALTER TABLE institution.assignment_team_setting DISABLE TRIGGER assignment_team_setting_no_truncate;
ALTER TABLE institution.work_team DISABLE TRIGGER work_team_no_truncate;
ALTER TABLE institution.work_team_member_event DISABLE TRIGGER work_team_member_event_no_truncate;
-- The shared document of a team (NF-S-TIM-DOK-SRV-1) references the team; it is append only.
ALTER TABLE institution.work_team_document DISABLE TRIGGER work_team_document_no_truncate;
ALTER TABLE institution.work_team_document_change DISABLE TRIGGER work_team_document_change_no_truncate;
-- The anonymous peer review of an assignment (SRV-V19-RECENZIJA-BAZA) references the assignment; it is append only.
ALTER TABLE institution.peer_review_round DISABLE TRIGGER peer_review_round_no_truncate;
ALTER TABLE institution.peer_review_allocation DISABLE TRIGGER peer_review_allocation_no_truncate;
ALTER TABLE institution.peer_review DISABLE TRIGGER peer_review_no_truncate;
ALTER TABLE institution.peer_review_attempt DISABLE TRIGGER peer_review_attempt_no_truncate;
ALTER TABLE institution.peer_review_decision DISABLE TRIGGER peer_review_decision_no_truncate;
ALTER TABLE institution.peer_review_response DISABLE TRIGGER peer_review_response_no_truncate;
ALTER TABLE institution.peer_review_withdrawal DISABLE TRIGGER peer_review_withdrawal_no_truncate;
ALTER TABLE institution.peer_review_calibration_sample DISABLE TRIGGER peer_review_calibration_sample_no_truncate;
ALTER TABLE institution.peer_review_calibration_rating DISABLE TRIGGER peer_review_calibration_rating_no_truncate;
ALTER TABLE institution.peer_review_usefulness DISABLE TRIGGER peer_review_usefulness_no_truncate;
-- The code tests of an assignment (SRV-V21-KOD-TESTOVI-DB) reference the assignment; they are append only.
ALTER TABLE institution.assignment_code_tests DISABLE TRIGGER assignment_code_tests_no_truncate;
-- The add-in links of a work and what they received (PROC-DODATAK-SRV) reference the assignment.
ALTER TABLE institution.addin_link DISABLE TRIGGER addin_link_no_truncate;
ALTER TABLE institution.addin_record DISABLE TRIGGER addin_record_no_truncate;
-- A student's deadline request (NF-S-PRODULJ-SRV) references the assignment; only the retention role removes it.
ALTER TABLE institution.deadline_request DISABLE TRIGGER deadline_request_no_truncate;
-- Its trail (STU-PRODUZENJE-ZAHTJEV) references the assignment too and is append only.
ALTER TABLE audit.deadline_request_event DISABLE TRIGGER deadline_request_event_no_truncate;
-- The trail of the teacher's export of submission states (NF-N-IZVOZ-SRV) references the assignment; it is append only.
ALTER TABLE audit.status_export_event DISABLE TRIGGER status_export_event_no_truncate;
-- The teacher's grade export to the trial ISVU source (NF-N-ISVU-OCJ-SRV) may name the assignment; it and its trail are fixed.
ALTER TABLE institution.isvu_grade_export DISABLE TRIGGER isvu_grade_export_no_truncate;
ALTER TABLE audit.isvu_grade_export_event DISABLE TRIGGER isvu_grade_export_event_no_truncate;
-- The LTI 1.3 tool (LTI13-SRV) names the assignment and the accounts; its launches, links and trail are fixed.
ALTER TABLE institution.lti_launch DISABLE TRIGGER lti_launch_no_truncate;
ALTER TABLE institution.lti_account_link DISABLE TRIGGER lti_account_link_no_truncate;
ALTER TABLE audit.lti_score_event DISABLE TRIGGER lti_score_event_no_truncate;
-- The task details and the revision plans of SRV-ED-1 and the teacher confirmations of SRV-PREDANO-8 are reached by the cascade; they are append only.
ALTER TABLE collaboration.consultation_task_detail DISABLE TRIGGER consultation_task_detail_no_truncate;
ALTER TABLE collaboration.consultation_teacher_confirmation DISABLE TRIGGER consultation_teacher_confirmation_no_truncate;
ALTER TABLE collaboration.revision_plan DISABLE TRIGGER revision_plan_no_truncate;
ALTER TABLE collaboration.revision_plan_item DISABLE TRIGGER revision_plan_item_no_truncate;
ALTER TABLE collaboration.revision_plan_step DISABLE TRIGGER revision_plan_step_no_truncate;
-- The marks and reviews of a plan (SRV-PLAN-DORADE) are reached by the same cascade; they are append only.
ALTER TABLE collaboration.revision_plan_mark DISABLE TRIGGER revision_plan_mark_no_truncate;
ALTER TABLE collaboration.revision_plan_review DISABLE TRIGGER revision_plan_review_no_truncate;
-- The trail of anonymous grading (ANON-OCJENJIVANJE-SRV) references the assignment; it is append only.
ALTER TABLE collaboration.anonymous_grading_event DISABLE TRIGGER anonymous_grading_event_no_truncate;
ALTER TABLE collaboration.anonymous_grading_key DISABLE TRIGGER anonymous_grading_key_no_truncate;
ALTER TABLE collaboration.anonymous_work_label DISABLE TRIGGER anonymous_work_label_no_truncate;
-- The recorded resolutions of comment threads (PL-3R02) are reached by the same cascade; they are append only.
ALTER TABLE collaboration.comment_thread_state_change DISABLE TRIGGER comment_thread_state_change_no_truncate;
-- The record of rubric changes (RUBRIKA-STATISTIKA-SRV) is reached by the same cascade; it is append only.
ALTER TABLE institution.assignment_rubric_change DISABLE TRIGGER assignment_rubric_change_no_truncate;
ALTER TABLE institution.source_check DISABLE TRIGGER source_check_no_truncate;
ALTER TABLE institution.assignment_late_rule_change DISABLE TRIGGER assignment_late_rule_change_no_truncate;
ALTER TABLE institution.assignment_source_rule_change DISABLE TRIGGER assignment_source_rule_change_no_truncate;
ALTER TABLE institution.assignment_points_rule_change DISABLE TRIGGER assignment_points_rule_change_no_truncate;
SELECT is(
  pg_temp.try_rolled_back('TRUNCATE institution.assignment_version, institution.assignment CASCADE'),
  'ZT001: went through',
  'with the TRUNCATE trigger disabled the same statement empties the versions'
);
ALTER TABLE evidence.revision_restore ENABLE TRIGGER revision_restore_no_truncate;
ALTER TABLE evidence.paragraph_restore ENABLE TRIGGER paragraph_restore_no_truncate;
ALTER TABLE evidence.refused_transition ENABLE TRIGGER refused_transition_no_truncate;
ALTER TABLE evidence.revision_point ENABLE TRIGGER revision_point_no_truncate;
ALTER TABLE institution.addin_link ENABLE TRIGGER addin_link_no_truncate;
ALTER TABLE institution.addin_record ENABLE TRIGGER addin_record_no_truncate;
ALTER TABLE institution.deadline_request ENABLE TRIGGER deadline_request_no_truncate;
ALTER TABLE audit.deadline_request_event ENABLE TRIGGER deadline_request_event_no_truncate;
ALTER TABLE evidence.origin_segment ENABLE TRIGGER origin_segment_no_truncate;
ALTER TABLE evidence.lekta_edit ENABLE TRIGGER lekta_edit_no_truncate;
ALTER TABLE evidence.revision_resolution ENABLE TRIGGER revision_resolution_no_truncate;
ALTER TABLE evidence.steps_not_received ENABLE TRIGGER steps_not_received_no_truncate;
ALTER TABLE evidence.team_document ENABLE TRIGGER team_document_no_truncate;
ALTER TABLE evidence.segment_author ENABLE TRIGGER segment_author_no_truncate;
ALTER TABLE evidence.team_submission ENABLE TRIGGER team_submission_no_truncate;
ALTER TABLE evidence.team_submission_member ENABLE TRIGGER team_submission_member_no_truncate;
ALTER TABLE evidence.team_submission_withdrawal ENABLE TRIGGER team_submission_withdrawal_no_truncate;
ALTER TABLE evidence.team_submission_request ENABLE TRIGGER team_submission_request_no_truncate;
ALTER TABLE evidence.submission_request_message ENABLE TRIGGER submission_request_message_no_truncate;
ALTER TABLE evidence.submission_request_retention ENABLE TRIGGER submission_request_retention_no_truncate;
ALTER TABLE evidence.submission_request_origin_rules ENABLE TRIGGER submission_request_origin_rules_no_truncate;
ALTER TABLE evidence.submission_request_contents ENABLE TRIGGER submission_request_contents_no_truncate;
ALTER TABLE evidence.submission_reflection ENABLE TRIGGER submission_reflection_no_truncate;
ALTER TABLE evidence.submission_note ENABLE TRIGGER submission_note_no_truncate;
ALTER TABLE evidence.source_self_report ENABLE TRIGGER source_self_report_no_truncate;
ALTER TABLE evidence.submission_reconstruction ENABLE TRIGGER submission_reconstruction_no_truncate;
ALTER TABLE evidence.submission_record_check ENABLE TRIGGER submission_record_check_no_truncate;
ALTER TABLE evidence.event_dispute ENABLE TRIGGER event_dispute_no_truncate;
ALTER TABLE evidence.event_explanation ENABLE TRIGGER event_explanation_no_truncate;
ALTER TABLE evidence.origin_change ENABLE TRIGGER origin_change_no_truncate;
ALTER TABLE evidence.draft_trash ENABLE TRIGGER draft_trash_no_truncate;
ALTER TABLE evidence.work_deletion_request ENABLE TRIGGER work_deletion_request_no_truncate;
ALTER TABLE evidence.work_deletion_event ENABLE TRIGGER work_deletion_event_no_truncate;
ALTER TABLE evidence.assistant_match_finding ENABLE TRIGGER assistant_match_finding_no_truncate;
ALTER TABLE evidence.assistant_match_attachment ENABLE TRIGGER assistant_match_attachment_no_truncate;
ALTER TABLE evidence.assistant_match_explanation ENABLE TRIGGER assistant_match_explanation_no_truncate;
ALTER TABLE evidence.report_exclusion ENABLE TRIGGER report_exclusion_no_truncate;
ALTER TABLE evidence.report_exclusion_restore ENABLE TRIGGER report_exclusion_restore_no_truncate;
ALTER TABLE evidence.similarity_exclusion ENABLE TRIGGER similarity_exclusion_no_truncate;
ALTER TABLE evidence.similarity_exclusion_restore ENABLE TRIGGER similarity_exclusion_restore_no_truncate;
ALTER TABLE institution.work_attachment ENABLE TRIGGER work_attachment_no_truncate;
ALTER TABLE institution.work_attachment_blur ENABLE TRIGGER work_attachment_blur_no_truncate;
ALTER TABLE institution.work_attachment_origin ENABLE TRIGGER work_attachment_origin_no_truncate;
ALTER TABLE institution.research_attachment ENABLE TRIGGER research_attachment_no_truncate;
ALTER TABLE institution.research_attachment_version ENABLE TRIGGER research_attachment_version_no_truncate;
ALTER TABLE institution.work_drawing ENABLE TRIGGER work_drawing_no_truncate;
ALTER TABLE institution.work_citation_style_choice ENABLE TRIGGER work_citation_style_choice_no_truncate;
ALTER TABLE institution.work_drawing_version ENABLE TRIGGER work_drawing_version_no_truncate;
ALTER TABLE institution.deadline_extension ENABLE TRIGGER deadline_extension_no_truncate;
ALTER TABLE institution.late_submission_exception ENABLE TRIGGER late_submission_exception_no_truncate;
ALTER TABLE audit.late_submission_exception_event ENABLE TRIGGER late_submission_exception_event_no_truncate;
ALTER TABLE institution.team_deadline_grant ENABLE TRIGGER team_deadline_grant_no_truncate;
ALTER TABLE audit.assessment_objection_event ENABLE TRIGGER assessment_objection_event_no_truncate;
ALTER TABLE assistant.cost_ledger ENABLE TRIGGER cost_ledger_no_truncate;
ALTER TABLE assistant.assignment_tool_setting ENABLE TRIGGER assignment_tool_setting_no_truncate;
ALTER TABLE audit.assistant_tool_setting_event ENABLE TRIGGER assistant_tool_setting_event_no_truncate;
ALTER TABLE assistant.tool_step ENABLE TRIGGER tool_step_no_truncate;
ALTER TABLE assistant.tool_loop_reservation ENABLE TRIGGER tool_loop_reservation_no_truncate;
ALTER TABLE assistant.ai_transfer ENABLE TRIGGER ai_transfer_no_truncate;
ALTER TABLE evidence.segment_ai_transfer ENABLE TRIGGER segment_ai_transfer_no_truncate;
ALTER TABLE declaration.statement ENABLE TRIGGER statement_no_truncate;
ALTER TABLE declaration.external_attachment ENABLE TRIGGER attachment_no_truncate;
ALTER TABLE declaration.conversation_attachment ENABLE TRIGGER conversation_attachment_no_truncate;
ALTER TABLE collaboration.import_event ENABLE TRIGGER import_event_no_truncate;
ALTER TABLE collaboration.import_preview_nodes ENABLE TRIGGER import_preview_nodes_immutable;
ALTER TABLE collaboration.import_confirmation ENABLE TRIGGER import_confirmation_no_truncate;
ALTER TABLE collaboration.studio_import ENABLE TRIGGER studio_import_immutable;
ALTER TABLE collaboration.studio_import_block ENABLE TRIGGER studio_import_block_immutable;
ALTER TABLE collaboration.milestone_version ENABLE TRIGGER milestone_version_no_truncate;
ALTER TABLE collaboration.milestone_version_confirmation ENABLE TRIGGER milestone_version_confirmation_no_truncate;
ALTER TABLE collaboration.milestone_version_share ENABLE TRIGGER milestone_version_share_no_truncate;
ALTER TABLE collaboration.milestone_file_facts ENABLE TRIGGER milestone_file_facts_no_truncate;
ALTER TABLE collaboration.milestone_version_cloud_source ENABLE TRIGGER milestone_version_cloud_source_no_truncate;
ALTER TABLE audit.work_interview_event ENABLE TRIGGER work_interview_event_no_truncate;
ALTER TABLE audit.source_proof_removal_event ENABLE TRIGGER source_proof_removal_event_no_truncate;
ALTER TABLE audit.input_rhythm_switch_event ENABLE TRIGGER input_rhythm_switch_event_no_truncate;
ALTER TABLE audit.declaration_required_event ENABLE TRIGGER declaration_required_event_no_truncate;
ALTER TABLE audit.profile_tools_event ENABLE TRIGGER profile_tools_event_no_truncate;
ALTER TABLE audit.declaration_question_event ENABLE TRIGGER declaration_question_event_no_truncate;
ALTER TABLE audit.assistant_practice_feedback_event ENABLE TRIGGER assistant_practice_feedback_event_no_truncate;
ALTER TABLE declaration.question_answer ENABLE TRIGGER question_answer_no_truncate;
ALTER TABLE declaration.mismatch_explanation ENABLE TRIGGER mismatch_explanation_no_truncate;
ALTER TABLE declaration.reflection ENABLE TRIGGER reflection_no_truncate;
ALTER TABLE assistant.message ENABLE TRIGGER message_no_truncate;
ALTER TABLE assistant.request ENABLE TRIGGER request_no_truncate;
ALTER TABLE assistant.interview_suggestion_request ENABLE TRIGGER interview_suggestion_request_no_truncate;
ALTER TABLE assistant.conversation ENABLE TRIGGER conversation_no_truncate;
ALTER TABLE audit.access_log ENABLE TRIGGER access_log_no_truncate;
ALTER TABLE evidence.submission_receipt ENABLE TRIGGER submission_receipt_no_truncate;
ALTER TABLE evidence.submission_receipt_issuance ENABLE TRIGGER submission_receipt_issuance_no_truncate;
ALTER TABLE evidence.submission_receipt_unconfirmed ENABLE TRIGGER submission_receipt_unconfirmed_no_truncate;
ALTER TABLE evidence.chain_part_check ENABLE TRIGGER chain_part_check_no_truncate;
ALTER TABLE evidence.reconstruction_checkpoint ENABLE TRIGGER reconstruction_checkpoint_no_truncate;
ALTER TABLE evidence.document_checkpoint ENABLE TRIGGER evidence_checkpoint_no_truncate;
ALTER TABLE evidence.submission ENABLE TRIGGER evidence_submission_no_truncate;
ALTER TABLE evidence.submission_request ENABLE TRIGGER evidence_submission_request_no_truncate;
ALTER TABLE evidence.docx_v4_import_revision_link ENABLE TRIGGER docx_v4_import_link_no_truncate;
ALTER TABLE evidence.receipt ENABLE TRIGGER evidence_receipt_no_truncate;
ALTER TABLE evidence.segment ENABLE TRIGGER evidence_segment_no_truncate;
ALTER TABLE evidence.document_revision ENABLE TRIGGER evidence_revision_no_truncate;
ALTER TABLE institution.assignment_version ENABLE TRIGGER assignment_version_no_truncate;
SET LOCAL client_min_messages TO notice;
SET CONSTRAINTS ALL DEFERRED;
SELECT throws_ok(
  $$ UPDATE institution.assignment_version SET title = title $$, 'ZD403', 'assignment version is immutable',
  'nor can the operator, even with an update that changes no value'
);
-- docs/TESTING.md 5: without the trigger the very same statement goes
-- through, so the trigger is what refuses it.
ALTER TABLE institution.assignment_version DISABLE TRIGGER assignment_version_immutable;
SELECT is(
  pg_temp.ask_as('ductus_identity', 'anon', $$ WITH x AS (UPDATE institution.assignment_version SET title = title
                                                         WHERE assignment_id = {z1} RETURNING 1) SELECT count(*) FROM x $$),
  '2', 'with the trigger disabled the owner role rewrites both versions of Z1'
);
ALTER TABLE institution.assignment_version ENABLE TRIGGER assignment_version_immutable;
SELECT is(
  pg_temp.ask_as('ductus_identity', 'anon', $$ WITH x AS (UPDATE institution.assignment_version SET title = title
                                                         WHERE assignment_id = {z1} RETURNING 1) SELECT count(*) FROM x $$),
  'ZD403: assignment version is immutable', 'and with the trigger back the same statement is refused'
);

-- 5. publish_assignment_version: a teacher of the course of that assignment.
SELECT is(
  pg_temp.publish(v.actor, v.assignment, '2', pg_temp.content('ai_purposes', $$'{proofreading}'$$)), 'ZD403: forbidden',
  format('%s: publish_assignment_version of %s is refused (%s)', v.actor, v.assignment, v.why)
)
FROM (VALUES
  (1, 'ana', '{z1}', 'student of the course'),
  (2, 'boris', '{z1}', 'not a member'),
  (3, 'marko', '{z1}', 'teacher of another course'),
  (4, 'iva', '{z1}', 'administrator'),
  (5, 'petra', '{z1}', 'teacher at another institution'),
  (6, 'vesna', '{z2}', 'assignment of another course'),
  (7, 'vesna', '{nobody}', 'no such assignment'),
  (8, 'vesna', 'NULL', 'no assignment given')
) AS v (n, actor, assignment, why)
ORDER BY v.n;
-- The caller says which version the change started from.
SELECT is(
  pg_temp.publish('vesna', '{z1}', v.expected, pg_temp.content('ai_purposes', $$'{proofreading}'$$)), 'ZD409: conflict',
  'publishing over ' || v.what || ' is a conflict'
)
FROM (VALUES (1, '1', 'the first version, which is no longer current'), (2, '3', 'a version that does not exist yet'),
             (3, '0', 'version zero'), (4, 'NULL', 'no version')) AS v (n, expected, what)
ORDER BY v.n;
-- Plan 22 (docs/PRODUCT.md 5, rule 14): a new version never widens. Z1 is at
-- partially_allowed with {proofreading}, extended, import allowed.
CREATE TEMP TABLE narrow AS
SELECT pg_temp.create_in('vesna', '{k1}', pg_temp.content('evidence_profile', $$'basic'$$, 'import_allowed', 'false')) AS id;
SELECT is(
  pg_temp.publish('vesna', v.assignment, v.expected, pg_temp.content(v.field, v.value, v.field2, v.value2)), 'ZD422: invalid input',
  'a new version cannot ' || v.what
)
FROM (VALUES
  (1, '{z1}', '2', 'ai_purposes', $$'{proofreading,translation}'$$, NULL, NULL, 'add a purpose'),
  (2, '{z1}', '2', 'ai_purposes', $$'{formatting}'$$, NULL, NULL, 'bring back a purpose that the second version dropped'),
  (3, '{z1}', '2', 'ai_purposes', $$'{translation}'$$, NULL, NULL, 'swap the purpose for another'),
  (4, '{z1}', '2', 'ai_policy', $$'encouraged'$$, 'ai_purposes', $$'{proofreading}'$$, 'widen the AI rule'),
  (5, '{z1}', '2', 'title', $$''$$, 'ai_purposes', $$'{proofreading}'$$, 'have an empty title'),
  (6, (SELECT quote_literal(id) FROM narrow), '1', 'evidence_profile', $$'extended'$$, 'import_allowed', 'false',
   'go from the basic to the extended evidence profile'),
  (7, (SELECT quote_literal(id) FROM narrow), '1', 'evidence_profile', $$'basic'$$, 'import_allowed', 'true',
   'allow import where it was not allowed')
) AS v (n, assignment, expected, field, value, field2, value2, what)
ORDER BY v.n;
SELECT is(
  (SELECT string_agg(a.current_version::text, ' ' ORDER BY a.id = pg_temp.id('z1') DESC) FROM institution.assignment a, narrow
   WHERE a.id = pg_temp.id('z1') OR a.id::text = narrow.id)
  || ' ' || (SELECT count(*) FROM institution.assignment_version v, narrow
             WHERE v.assignment_id = pg_temp.id('z1') OR v.assignment_id::text = narrow.id),
  '2 1 3', 'after every refusal Z1 is at version 2 and the other assignment at version 1, with no version added'
);

-- Plan 21: a change is a new version, and the acknowledgment of the earlier
-- one does not carry over.
SELECT is(pg_temp.ask('ana', 'SELECT institution.has_acknowledged_current({z1})::text'), 'true', 'Ana has acknowledged the current version of Z1');
SELECT is(
  pg_temp.publish('vesna', '{z1}', '2', pg_temp.content('ai_policy', $$'prohibited'$$, 'ai_purposes', $$'{}'$$)), '3',
  'Vesna publishes a narrower version of Z1 with another title, instructions and dates, and gets its number'
);
SELECT is(
  (SELECT concat_ws(' ', a.current_version,
                    (SELECT string_agg(concat_ws(':', v.version_no, v.title, v.ai_policy, v.ai_purposes), ' ' ORDER BY v.version_no)
                     FROM institution.assignment_version v WHERE v.assignment_id = a.id))
   FROM institution.assignment a WHERE a.id = pg_temp.id('z1')),
  '3 1:Z1:partially_allowed:{formatting,proofreading} 2:Z1:partially_allowed:{proofreading} 3:Esej o izmišljenoj temi:prohibited:{}',
  'Z1 points at version 3; versions 1 and 2 are as they were'
);
SELECT is(
  (SELECT concat_ws(' ', v.created_by = pg_temp.id('vesna'), v.created_at = now()) FROM institution.assignment_version v
   WHERE v.assignment_id = pg_temp.id('z1') AND v.version_no = 3),
  't t', 'the new version names Vesna and the database time'
);
SELECT is(
  pg_temp.publish('vesna', '{z1}', '2', pg_temp.content('ai_policy', $$'prohibited'$$, 'ai_purposes', $$'{}'$$)), 'ZD409: conflict',
  'the same request again, still naming version 2, is a conflict: no number is given twice (plan 27)'
);
SELECT is(
  pg_temp.ask('ana', 'SELECT institution.has_acknowledged_current({z1})::text') || ' '
  || pg_temp.ask('ana', 'SELECT count(*) FROM institution.notice_acknowledgment WHERE assignment_id = {z1}'),
  'false 2', 'Ana has not acknowledged the new version; her two earlier acknowledgments stay as they were'
);

-- 6. acknowledge_notice: a student of the course, for herself, the current
-- version only (plan 24).
SELECT is(
  pg_temp.ask(v.actor, format('SELECT institution.acknowledge_notice(%s, %s, 1)', v.assignment, v.version_no)), 'ZD403: forbidden',
  format('%s: acknowledge_notice of %s is refused (%s)', v.actor, v.assignment, v.why)
)
FROM (VALUES
  (1, 'vesna', '{z1}', '3', 'the teacher is not a student of the course'),
  (2, 'boris', '{z1}', '3', 'not a member'),
  (3, 'marko', '{z1}', '3', 'teacher of another course'),
  (4, 'iva', '{z1}', '3', 'administrator'),
  (5, 'tomo', '{z1}', '3', 'student at another institution'),
  (6, 'ana', '{z2}', '1', 'assignment of a course she is not in'),
  (7, 'ana', '{nobody}', '1', 'no such assignment'),
  (8, 'ana', 'NULL', '1', 'no assignment given')
) AS v (n, actor, assignment, version_no, why)
ORDER BY v.n;
SELECT is(
  pg_temp.ask('dora', format('SELECT institution.acknowledge_notice({z1}, %s, 1)', v.version_no)), 'ZD409: conflict',
  'Dora acknowledging ' || v.what || ' of Z1 is a conflict'
)
FROM (VALUES (1, '2', 'version 2, which was current a moment ago'), (2, '1', 'version 1'), (3, '4', 'a version that does not exist'),
             (4, 'NULL', 'no version')) AS v (n, version_no, what)
ORDER BY v.n;
SELECT matches(
  pg_temp.ask('ana', 'SELECT institution.acknowledge_notice({z1}, 3, 1, {dora})'), '^42883: ',
  'acknowledge_notice has no parameter for the student: nobody acknowledges for another'
);
SELECT is(pg_temp.counts(), '22 24 4', 'none of these calls stored an acknowledgment');

SELECT is(
  pg_temp.ask('dora', 'SELECT (institution.acknowledge_notice({z1}, 3, 1) = now())::text'), 'true',
  'Dora acknowledges version 3 and gets the database time back'
);
SELECT is(
  (SELECT string_agg(concat_ws(' ', n.version_no, n.acknowledged_at = now()), ';' ORDER BY n.version_no)
   FROM institution.notice_acknowledgment n WHERE n.student_id = pg_temp.id('dora')),
  '1 t;3 t', 'her acknowledgment of version 3 stands beside the one of version 1'
);
UPDATE institution.notice_acknowledgment SET acknowledged_at = now() - interval '1 day'
 WHERE student_id = pg_temp.id('dora') AND version_no = 3;
SELECT is(
  pg_temp.ask('dora', $$ SELECT (institution.acknowledge_notice({z1}, 3, 1) = now() - interval '1 day')::text $$)
  || ' ' || (SELECT count(*) FROM institution.notice_acknowledgment WHERE student_id = pg_temp.id('dora')),
  'true 2', 'acknowledging again returns the first time and adds no row'
);
-- Plan 25: has the caller acknowledged the version that is current now?
SELECT is(
  pg_temp.ask(v.actor, 'SELECT institution.has_acknowledged_current({z1})::text'), v.expected,
  v.actor || ': ' || v.why
)
FROM (VALUES
  (1, 'dora', 'true', 'acknowledged the current version'),
  (2, 'ana', 'false', 'acknowledged only earlier versions'),
  (3, 'boris', 'false', 'not a member'),
  (4, 'vesna', 'false', 'the teacher is not asked to acknowledge'),
  (5, 'iva', 'false', 'administrator')
) AS v (n, actor, expected, why)
ORDER BY v.n;
SELECT is(
  pg_temp.ask('vesna', $$ SELECT string_agg(p.name || '.' || n.version_no, ' ' ORDER BY n.version_no, p.name)
                          FROM institution.notice_acknowledgment n JOIN person p ON p.id = n.student_id
                          WHERE n.assignment_id = {z1} $$),
  'ana.1 dora.1 ana.2 dora.3', 'the teacher reads who acknowledged which version'
);
-- A student the teacher removed acknowledges nothing and counts as not having
-- acknowledged; what she acknowledged stays for the teacher to read.
SELECT is(
  pg_temp.ask('vesna', 'SELECT institution.remove_student({k1}, {dora})::text')
  || ' ' || pg_temp.ask('dora', 'SELECT institution.acknowledge_notice({z1}, 3, 1)')
  || ' ' || pg_temp.ask('dora', 'SELECT institution.has_acknowledged_current({z1})::text')
  || ' ' || pg_temp.ask('vesna', $$ SELECT count(*) FROM institution.notice_acknowledgment WHERE student_id = {dora} $$),
  'true ZD403: forbidden false 2', 'removed from K1, Dora can no longer acknowledge and no longer counts; Vesna still reads her two rows'
);

SELECT * FROM finish();
ROLLBACK;
