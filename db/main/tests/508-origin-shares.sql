-- ORIG-UPIS, OU-1a (attack plan Ductus#2106; 20261227850000): the shares of origin of a work from the
-- ranges recorded with a revision, and how far they cover its text. The student owner and the readers
-- of the work read the same answer; the rest get ZD403 or ZD401. The numbers in the names are those of
-- the attack plan. All people and texts are the invented ones of the shared fixture.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
SELECT no_plan();

-- Saved revisions 1 to 12 of Ana's work and two more works of hers on the same assignment.
SET CONSTRAINTS ALL DEFERRED;
SET LOCAL ROLE ductus_evidence;
INSERT INTO evidence.document_revision (document_id, institution_id, revision, base_revision, principal_id, content_hash)
SELECT 'doc-a', pg_temp.id('fak_a'), r, r - 1, pg_temp.id('ana'), pg_temp.h(chr(100 + r)) FROM generate_series(1, 12) r;
INSERT INTO evidence.document (id, institution_id, project_id, principal_id, current_revision, current_content_hash)
SELECT d, pg_temp.id('fak_a'), 'project-a', pg_temp.id('ana'), 2, pg_temp.h('z') FROM unnest(ARRAY['doc-a2', 'doc-a3']) d;
INSERT INTO evidence.document_revision (document_id, institution_id, revision, base_revision, principal_id, content_hash)
SELECT d, pg_temp.id('fak_a'), r, nullif(r - 1, -1), pg_temp.id('ana'), pg_temp.h('z') FROM unnest(ARRAY['doc-a2', 'doc-a3']) d, generate_series(0, 2) r;
RESET ROLE;
SET CONSTRAINTS ALL IMMEDIATE;
CREATE FUNCTION pg_temp.head(p_revision bigint) RETURNS void LANGUAGE sql AS $$
  UPDATE evidence.document SET current_revision = p_revision,
         current_content_hash = pg_temp.h(chr(100 + p_revision::integer)) WHERE id = 'doc-a'
$$;

CREATE FUNCTION pg_temp.seg(p_block text, p_start integer, p_end integer, p_kind text, p_extra jsonb DEFAULT '{}')
RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
  SELECT jsonb_build_object('blockId', p_block, 'start', p_start, 'end', p_end, 'kind', p_kind) || p_extra
$$;
CREATE FUNCTION pg_temp.record(p_actor text, p_revision bigint, p_segments jsonb, p_blocks jsonb, p_doc text DEFAULT 'doc-a')
RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format('SELECT app.work_origin_segments_record_text(%L, %s, %L::jsonb, NULL, NULL, %L::jsonb, %L::jsonb)',
                                     p_doc, p_revision, p_segments, '[]', p_blocks))
$$;
-- state shown/revision basis: the kinds that have characters.
CREATE FUNCTION pg_temp.read(p_actor text, p_revision text DEFAULT 'NULL', p_doc text DEFAULT 'doc-a')
RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format($q$ SELECT concat(min(state), ' ', min(shown_revision), '/', coalesce(min(revision)::text, '-'),
      ' ', min(basis_characters), '/', coalesce(min(text_characters)::text, '-'), ': ', string_agg(kind || '=' || characters || '/' || percent, ',') FILTER (WHERE characters > 0 OR percent > 0))
    FROM app.work_origin_shares(%L, %s) $q$, p_doc, p_revision))
$$;
CREATE TEMP TABLE b (a text, c text);
INSERT INTO b VALUES ('1b0c2d3e-4f50-4a61-8b72-0c1d2e3f4a51', '2c1d0e9f-8a7b-4c6d-9e5f-1a2b3c4d5e62');
GRANT SELECT ON b TO PUBLIC;

-- 1. Catalogue: definers with an empty search_path, only the web role calls them, no CREATE is left.
SELECT ok(p.prosecdef AND p.proconfig = ARRAY['search_path=""'] AND p.proowner = o.owner::regrole,
  p.oid::regprocedure::text || ' is SECURITY DEFINER with an empty search_path, owned by ' || o.owner)
  FROM (VALUES ('app.work_origin_shares(text,bigint)', 'ductus_identity'),
               ('app.work_origin_segments_record_text(text,bigint,jsonb,integer,integer,jsonb,jsonb)', 'ductus_identity'),
               ('app.origin_segments_add(text,bigint,uuid,uuid,jsonb,integer,integer)', 'ductus_evidence'),
               ('app.origin_segments_add(text,bigint,uuid,uuid,jsonb,integer,integer,jsonb)', 'ductus_evidence'),
               ('app.origin_shares_of(text,bigint,uuid,uuid)', 'ductus_evidence')) AS o (f, owner)
  JOIN pg_proc p ON p.oid = o.f::regprocedure;
SELECT is_empty(
  $$ SELECT r.rolname || ' may execute ' || x.f
     FROM (SELECT rolname::text FROM pg_roles WHERE rolname LIKE 'ductus\_%' AND NOT rolcanlogin
           UNION ALL SELECT 'public') AS r
     CROSS JOIN (VALUES ('app.work_origin_shares(text,bigint)', '{ductus_app,ductus_identity}'::text[]),
       ('app.work_origin_segments_record_text(text,bigint,jsonb,integer,integer,jsonb,jsonb)', '{ductus_app,ductus_identity}'),
       ('app.origin_segments_add(text,bigint,uuid,uuid,jsonb,integer,integer,jsonb)', '{ductus_evidence,ductus_identity}'),
       ('app.origin_shares_of(text,bigint,uuid,uuid)', '{ductus_evidence,ductus_identity}')) AS x (f, may)
     WHERE r.rolname <> ALL (x.may) AND has_function_privilege(r.rolname, x.f, 'EXECUTE') $$,
  'only the web role executes the RPCs, only the identity their workers');
SELECT ok(NOT has_schema_privilege('ductus_identity', 'app', 'CREATE')
    AND NOT has_schema_privilege('ductus_evidence', 'app', 'CREATE'), 'after the migration no role keeps CREATE on app');

-- 2. I2: nothing recorded is a state of its own, never 0 % of something.
SELECT is(pg_temp.read('ana'), 'none 0/- 0/-: ', 'I2: no ranges: the state none and no basis');
SELECT is(pg_temp.ask('ana', $$ SELECT string_agg(kind, ',') FROM app.work_origin_shares('doc-a', NULL) $$),
  'typed,assistant_inserted,assistant_match,imported_file,pasted_known,pasted_unknown,unknown_input', 'always the seven kinds, in this order');

-- 3. I1, I6: the shares are those of the text of the revision; what has no range stays visible.
SELECT pg_temp.head(1);
SELECT is(pg_temp.record('ana', 1, (SELECT jsonb_build_array(pg_temp.seg(a, 0, 60, 'typed'), pg_temp.seg(a, 60, 80, 'pasted_unknown'),
    pg_temp.seg(c, 0, 20, 'imported_file')) FROM b), (SELECT jsonb_build_object(a, 80, c, 20) FROM b)), '3', 'Ana records revision 1 whole');
SELECT is(pg_temp.read('ana'), 'complete 1/1 100/100: typed=60/60.0,imported_file=20/20.0,pasted_unknown=20/20.0', 'I1: every character has a range');
SELECT is(pg_temp.read(x.name), pg_temp.read('ana'), 'I1: ' || x.name || ' reads the same as the student') FROM (VALUES ('vesna')) AS x (name);
SELECT pg_temp.head(2);
SELECT is(pg_temp.record('ana', 2, (SELECT jsonb_build_array(pg_temp.seg(a, 0, 60, 'typed')) FROM b),
    (SELECT jsonb_build_object(a, 60, c, 20) FROM b)), '1', 'Ana records revision 2, a heading without a range');
SELECT is(pg_temp.read('ana'), 'partial 2/2 80/80: typed=60/75.0', 'I6, P2: the share is of the whole text, not of the covered part');

-- 4. I3, I3a, I4: a newer revision without ranges is never read as covered.
SELECT is(pg_temp.record('ana', 3, (SELECT jsonb_build_array(pg_temp.seg(a, 0, 50, 'typed')) FROM b),
    (SELECT jsonb_build_object(a, 50) FROM b)), '1', 'Ana records revision 3 whole');
SELECT pg_temp.head(4);
SELECT is(pg_temp.read('ana'), 'older_revision 4/3 50/-: typed=50/100.0', 'I3a: complete at 3, half of 4 added and not recorded: not complete');
SELECT is(pg_temp.read('ana', '3'), 'complete 3/3 50/50: typed=50/100.0', 'the revision asked for is the one shown');
SELECT is(pg_temp.read('ana', '1'), 'complete 1/1 100/100: typed=60/60.0,imported_file=20/20.0,pasted_unknown=20/20.0',
  'I4: the pasted text deleted later stays in the revision that had it, and only there');
SELECT is(pg_temp.read('ana', '0'), 'none 0/- 0/-: ', 'before the first ranges there are none');
SELECT matches(pg_temp.read('ana', r), '^ZD422', 'a revision the work does not have is refused: ' || r) FROM (VALUES ('99'), ('-1')) AS v (r);

-- 5. I6a, I6b: a range outside the text gives no share at all, never more than 100 %.
SELECT is(pg_temp.record('ana', 5, (SELECT jsonb_build_array(pg_temp.seg(a, 0, 50, 'typed'), pg_temp.seg(c, 0, 10, 'typed')) FROM b),
    (SELECT jsonb_build_object(a, 50) FROM b)), '2', 'a range of a block the revision does not have is recorded');
SELECT is(pg_temp.read('ana', '5'), 'mismatch 5/5 0/50: ', 'I6a: a block outside the revision: no share');
SELECT is(pg_temp.record('ana', 6, (SELECT jsonb_build_array(pg_temp.seg(a, 0, 51, 'typed')) FROM b),
    (SELECT jsonb_build_object(a, 50, c, 40) FROM b)), '1', 'a range past the end of its block is recorded');
SELECT is(pg_temp.read('ana', '6'), 'mismatch 6/6 0/90: ', 'I6a: an end past the block, though the text is longer: no share');
SELECT is(pg_temp.read('ana', '7'), 'mismatch 7/6 0/-: ', 'a mismatch stays one when the revision shown is newer');
SELECT is(pg_temp.record('ana', 7, (SELECT jsonb_build_array(pg_temp.seg(upper(a), 0, 50, 'typed')) FROM b),
    (SELECT jsonb_build_object(a, 50) FROM b)), '1', 'a block named in capitals');
SELECT is(pg_temp.read('ana', '7'), 'complete 7/7 50/50: typed=50/100.0', 'is the same block');

-- 6. I6c: without the text, also for every row from before, the coverage is unknown.
SELECT is(pg_temp.record('ana', 8, (SELECT jsonb_build_array(pg_temp.seg(a, 0, 30, 'typed'), pg_temp.seg(a, 30, 40, 'unknown_input')) FROM b), NULL),
  '2', 'ranges recorded without the text of the revision');
SELECT is(pg_temp.read('ana', '8'), 'unknown_length 8/8 40/-: typed=30/75.0,unknown_input=10/25.0', 'I6c: the shares are of what was recorded, and say so');
SELECT is(pg_temp.ask('ana', format($$ SELECT app.work_origin_segments_record('doc-a', 9, %L::jsonb, NULL, NULL) $$,
    (SELECT jsonb_build_array(pg_temp.seg(a, 0, 30, 'typed')) FROM b))), '1', 'the first signature still records');
SELECT is(pg_temp.read('ana', '9'), 'unknown_length 9/9 30/-: typed=30/100.0', 'and gives no length');
SELECT matches(pg_temp.record('ana', 9, (SELECT jsonb_build_array(pg_temp.seg(a, 0, 30, 'typed')) FROM b),
    (SELECT jsonb_build_object(a, 30) FROM b)), '^ZD409', 'a length cannot be added to a recorded revision');
SELECT matches(pg_temp.record('ana', 10, '[{"blockId":"1b0c2d3e-4f50-4a61-8b72-0c1d2e3f4a51","start":0,"end":"5","kind":"typed"}]', '{}'), '^ZD422',
  'an end that is no number is still an invalid input');
SELECT is((SELECT count(*)::integer FROM (SELECT revision FROM evidence.origin_segment GROUP BY revision
            HAVING count(DISTINCT (text_characters, fits_text)) > 1) x), 0, 'one snapshot has one length');

-- 7a. P1b: the compositions and the thresholds of before do not read the ranges.
SELECT is(pg_temp.ask('ana', format($$ SELECT concat(count(*), '/', sum(characters), '/', sum(changes), '/', sum(percent)) FROM app.%I('doc-a') $$, f.name)),
  f.answer, f.name || ' answers what it did, though nine revisions have ranges')
FROM (VALUES ('work_origin_composition', '6/0/0/0'), ('work_origin_composition_v2', '7/0/0/0')) AS f (name, answer);
SELECT is(pg_temp.ask('iva', $$ SELECT app.origin_threshold_put('imported_file', 1, 'hard') $$), 'true', 'a threshold below the share of revision 1');
SELECT is(pg_temp.ask('ana', format($$ SELECT string_agg(concat_ws('/', kind, status, measured_percent), ',') FROM app.%I('doc-a') $$, f.name)),
  'imported_file/in_line/0', f.name || ' compares as before')
FROM (VALUES ('work_origin_threshold_status'), ('work_origin_threshold_status_v2')) AS f (name);

-- 7. I8: the changes recorded one by one are not added; an explained paste reads as known.
CREATE TEMP TABLE paste AS SELECT pg_temp.ask('ana', $$ SELECT app.work_origin_record('doc-a', 'pasted_unknown', 5000) $$) AS id;
GRANT SELECT ON paste TO PUBLIC;
SELECT is(pg_temp.read('ana', '1'), 'complete 1/1 100/100: typed=60/60.0,imported_file=20/20.0,pasted_unknown=20/20.0', 'I8: a recorded change adds nothing');
SELECT is(pg_temp.record('ana', 10, (SELECT jsonb_build_array(pg_temp.seg(a, 0, 10, 'pasted_unknown', jsonb_build_object('changeId', id))) FROM b, paste),
    (SELECT jsonb_build_object(a, 10) FROM b)), '1', 'a range of that paste');
SELECT is(pg_temp.ask('ana', format($$ SELECT app.work_origin_explain('doc-a', %L) $$, (SELECT id FROM paste))), 'true', 'Ana explains it');
SELECT is(pg_temp.read('ana', '10'), 'complete 10/10 10/10: pasted_known=10/100.0', 'as the map of origin: an explained paste is known');

-- 8. I10: two works of one student on one assignment never share their shares.
SELECT is(pg_temp.read('ana', 'NULL', 'doc-a2'), 'none 2/- 0/-: ', 'I10: the second work has none of the first');
SELECT is(pg_temp.record('ana', 2, (SELECT jsonb_build_array(pg_temp.seg(a, 0, 7, 'imported_file')) FROM b), (SELECT jsonb_build_object(a, 7) FROM b), 'doc-a2'),
  '1', 'its own ranges');
SELECT is(pg_temp.read('ana', 'NULL', 'doc-a2'), 'complete 2/2 7/7: imported_file=7/100.0', 'I10: and its own shares');

-- 9. R1, R2, R4: with a submission in force the submitted revision is the one shown.
SELECT pg_temp.head(12);
SET LOCAL session_replication_role = replica;
INSERT INTO evidence.submission_request (id, institution_id, assignment_id, assignment_version, project_id, document_id, principal_id,
  revision, content_hash, requested_at)
VALUES ('00000000-0000-4000-8000-000000050601', pg_temp.id('fak_a'), pg_temp.id('z1'), 1, 'project-a', 'doc-a', pg_temp.id('ana'), 1, pg_temp.h('e'), now());
INSERT INTO evidence.submission (id, submission_request_id, institution_id, principal_id, assignment_id, assignment_version, revision,
  artifact_hash, requested_at, due_at, recorded_at)
VALUES ('00000000-0000-4000-8000-000000050602', '00000000-0000-4000-8000-000000050601', pg_temp.id('fak_a'), pg_temp.id('ana'), pg_temp.id('z1'), 1, 1,
  pg_temp.h('e'), now(), now() + interval '1 day', now());
SET LOCAL session_replication_role = origin;
SELECT is(pg_temp.read(x.name), 'complete 1/1 100/100: typed=60/60.0,imported_file=20/20.0,pasted_unknown=20/20.0',
  'R1: ' || x.name || ' reads the submitted revision, whatever was written or deleted after it') FROM (VALUES ('ana'), ('vesna')) AS x (name);
SELECT is(pg_temp.read('ana', '12'), 'older_revision 12/10 10/-: pasted_known=10/100.0', 'a later revision only when it is asked for');
SELECT is(pg_temp.read('ana', 'NULL', 'doc-a2'), 'complete 2/2 7/7: imported_file=7/100.0', 'I10: the submission of one work does not move the other');
-- Of two submissions in force the later one counts, not the one of the higher revision.
SET LOCAL session_replication_role = replica;
INSERT INTO evidence.submission_request (id, institution_id, assignment_id, assignment_version, project_id, document_id, principal_id,
  revision, content_hash, requested_at, attempt)
VALUES ('00000000-0000-4000-8000-000000050605', pg_temp.id('fak_a'), pg_temp.id('z1'), 1, 'project-a', 'doc-a', pg_temp.id('ana'), 3, pg_temp.h('f'), now() - interval '1 hour', 2);
INSERT INTO evidence.submission (id, submission_request_id, institution_id, principal_id, assignment_id, assignment_version, revision,
  artifact_hash, requested_at, due_at, recorded_at)
VALUES ('00000000-0000-4000-8000-000000050606', '00000000-0000-4000-8000-000000050605', pg_temp.id('fak_a'), pg_temp.id('ana'), pg_temp.id('z1'), 1, 3,
  pg_temp.h('f'), now() - interval '1 hour', now() + interval '1 day', now() + interval '1 minute');
SELECT is(pg_temp.read('ana'), 'complete 3/3 50/50: typed=50/100.0', 'R3: of two submissions the later one is shown');
UPDATE evidence.submission SET recorded_at = now() - interval '1 minute' WHERE id = '00000000-0000-4000-8000-000000050606';
SELECT is(pg_temp.read('ana'), 'complete 1/1 100/100: typed=60/60.0,imported_file=20/20.0,pasted_unknown=20/20.0',
  'R3: also when it has the lower revision');
DELETE FROM evidence.submission WHERE id = '00000000-0000-4000-8000-000000050606';
DELETE FROM evidence.submission_request WHERE id = '00000000-0000-4000-8000-000000050605';
SET LOCAL session_replication_role = origin;
SET LOCAL session_replication_role = replica;
INSERT INTO evidence.submission_withdrawal (id, submission_id, institution_id, principal_id, assignment_id, withdrawn_at, due_at, key_id,
  key_version, signed_at, receipt_payload, payload_digest_sha256)
VALUES ('00000000-0000-4000-8000-000000050603', '00000000-0000-4000-8000-000000050602', pg_temp.id('fak_a'), pg_temp.id('ana'), pg_temp.id('z1'),
  now(), now() + interval '1 day', 'k', '1', now(), '{}', pg_temp.sha('{}'));
SET LOCAL session_replication_role = origin;
SELECT is(pg_temp.read('ana'), 'older_revision 12/10 10/-: pasted_known=10/100.0', 'R4: a withdrawn submission is not in force');

-- 10. T1, T2: whose text a revision holds is read at the revision shown, not from the team of today.
INSERT INTO institution.assignment_team_setting (institution_id, assignment_id, enabled, min_size, max_size, formation, set_by, document_mode)
VALUES (pg_temp.id('fak_a'), pg_temp.id('z1'), true, 2, 4, 'student_choice', pg_temp.id('vesna'), 'shared_document');
INSERT INTO institution.work_team (id, institution_id, assignment_id, created_by)
VALUES ('00000000-0000-4000-8000-000000050604', pg_temp.id('fak_a'), pg_temp.id('z1'), pg_temp.id('vesna'));
INSERT INTO institution.work_team_member_event (institution_id, assignment_id, team_id, student_id, action, actor_id, actor_role)
SELECT pg_temp.id('fak_a'), pg_temp.id('z1'), '00000000-0000-4000-8000-000000050604', pg_temp.id(n), 'join', pg_temp.id('vesna'), 'teacher'
  FROM unnest(ARRAY['ana', 'dora']) n;
SET LOCAL session_replication_role = replica;
INSERT INTO evidence.team_document (document_id, institution_id, assignment_id, team_id, holder_id, created_at)
VALUES ('doc-a', pg_temp.id('fak_a'), pg_temp.id('z1'), '00000000-0000-4000-8000-000000050604', pg_temp.id('ana'), now() - interval '1 hour');
UPDATE evidence.document_revision SET created_at = now() - interval '2 hours' WHERE document_id = 'doc-a' AND revision <= 3;
INSERT INTO evidence.segment_author (segment_id, evidence_package_id, institution_id, document_id, revision, author_id)
SELECT 's' || r, 'pkg-a', pg_temp.id('fak_a'), 'doc-a', r, pg_temp.id(CASE WHEN r = 10 THEN 'dora' ELSE 'ana' END) FROM generate_series(4, 11) r;
SET LOCAL session_replication_role = origin;
SELECT is(pg_temp.read('ana', '3'), 'complete 3/3 50/50: typed=50/100.0', 'a revision from before the shared document keeps its shares');
SELECT is(pg_temp.read('ana', '7'), 'complete 7/7 50/50: typed=50/100.0', 'so does one of the shared document while only its student wrote');
SELECT is(pg_temp.read(x.name, '10'), 'shared_work 10/- 0/10: ', 'T1, T2: ' || x.name || ' reads no share once another member wrote, and the length of the text')
FROM (VALUES ('ana'), ('vesna')) AS x (name);
SELECT is(pg_temp.read('ana', '11'), 'shared_work 11/- 0/-: ', 'T2: the student''s own next revision still holds the text of the other');
SELECT is(pg_temp.read('ana', 'NULL', 'doc-a2'), 'complete 2/2 7/7: imported_file=7/100.0', 'the student''s other work is not shared');
SET LOCAL session_replication_role = replica;
DELETE FROM evidence.submission_withdrawal WHERE id = '00000000-0000-4000-8000-000000050603';
SET LOCAL session_replication_role = origin;
SELECT is(pg_temp.read('vesna'), 'complete 1/1 100/100: typed=60/60.0,imported_file=20/20.0,pasted_unknown=20/20.0',
  'a submission from before the shared document keeps its shares');
SET LOCAL session_replication_role = replica;
UPDATE evidence.segment_author SET author_id = pg_temp.id('ana') WHERE document_id = 'doc-a';
SET LOCAL session_replication_role = origin;
SELECT is(pg_temp.read('ana', '10'), 'complete 10/10 10/10: pasted_known=10/100.0', 'and the author alone decides it: the same revision by the student');
SELECT is(pg_temp.read('ana', '12'), 'shared_work 12/- 0/-: ', 'a revision of the shared document without an author is not taken for the student''s');

-- 11. O1: who may not read the work, and who may not write, learn nothing.
SELECT matches(pg_temp.read(a.name), '^ZD403', a.name || ' does not read the shares of Ana''s work')
FROM (VALUES ('dora'), ('boris'), ('lea'), ('petra'), ('tomo')) AS a (name);
SELECT matches(pg_temp.read('ana', 'NULL', 'nema-rada'), '^ZD403', 'an unknown work is the same refusal');
SELECT matches(pg_temp.read('anon'), '^ZD401', 'no session reads nothing');
SELECT matches(pg_temp.record(a.name, 11, (SELECT jsonb_build_array(pg_temp.seg(b.a, 0, 5, 'typed')) FROM b), '{}'), a.code,
  a.name || ' records nothing') FROM (VALUES ('vesna', '^ZD403'), ('dora', '^ZD403'), ('tomo', '^ZD403'), ('anon', '^ZD401')) AS a (name, code);

-- 12. O6: the readers write nothing.
SELECT is((SELECT string_agg(DISTINCT p.provolatile::text, '') FROM pg_proc p
           WHERE p.oid IN ('app.work_origin_shares(text,bigint)'::regprocedure, 'app.origin_shares_of(text,bigint,uuid,uuid)'::regprocedure)),
  's', 'the readers are STABLE: no row of the access log');

-- 13. I7: the most ranges a revision may have, right after they were written. The latest revision is
-- searched for once: searched for at every range, as the planner may choose, this took over 20 s.
SELECT ok((SELECT prosrc LIKE '%r AS MATERIALIZED (%' FROM pg_proc WHERE oid = 'app.origin_segments_of(text,bigint,uuid,uuid)'::regprocedure),
  'I7: the latest recorded revision is found once');
SELECT is(pg_temp.record('ana', 2, (SELECT jsonb_agg(pg_temp.seg(('1b0c2d3e-4f50-4a61-8b72-' || lpad(n::text, 12, '0')), 0, 9, 'typed')) FROM generate_series(1, 10000) n),
  (SELECT jsonb_object_agg('1b0c2d3e-4f50-4a61-8b72-' || lpad(n::text, 12, '0'), 9) FROM generate_series(1, 10000) n), 'doc-a3'), '10000', 'the most ranges are recorded');
SET LOCAL statement_timeout = '3s';
SELECT is(pg_temp.read('ana', 'NULL', 'doc-a3'), 'complete 2/2 90000/90000: typed=90000/100.0', 'I7: 10000 ranges are answered in time');
RESET statement_timeout;

SELECT * FROM finish();
ROLLBACK;
