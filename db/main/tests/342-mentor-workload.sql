-- SRV-MENTOR-OPTEREC (owner decision 11. 12. 2026.): the workload of the
-- mentors of an institution for its administrator. Per mentor only the number
-- of mentored students and of their works waiting for the mentor's review,
-- never a student, a work or a text; only a confirmed administrator reads it,
-- and only for the own institution. Every account, work and text is invented;
-- the evidence rows are written with foreign keys off
-- (session_replication_role), so only the counted columns matter. Personas of
-- institution.inc.
BEGIN;
\ir fixtures/institution.inc
SET LOCAL lc_messages TO 'C';
SELECT no_plan();

-- 1. Privileges: the application calls only the read; the evidence part is
-- for the identity owner, the counting helper for nobody but its owner.
SELECT ok(p.prosecdef AND 'search_path=""' = ANY(p.proconfig), f || ': definer with an empty path')
  FROM unnest(ARRAY['app.institution_mentor_workload()', 'app.mentor_workload_submissions()']) f
  JOIN pg_proc p ON p.oid = to_regprocedure(f);
SELECT ok(NOT p.prosecdef AND 'search_path=""' = ANY(p.proconfig), f || ': invoker with an empty path')
  FROM unnest(ARRAY['identity.mentor_workload_rows()']) f
  JOIN pg_proc p ON p.oid = to_regprocedure(f);
SELECT bag_eq(
  $$ SELECT r.rolname || ' ' || f
     FROM (SELECT rolname::text FROM pg_roles WHERE rolname LIKE 'ductus\_%' AND NOT rolcanlogin
           UNION ALL SELECT 'public') r
     CROSS JOIN unnest(ARRAY['app.institution_mentor_workload()', 'app.mentor_workload_submissions()',
                             'identity.mentor_workload_rows()']) f
     WHERE has_function_privilege(r.rolname, f, 'EXECUTE')
       AND (SELECT proowner FROM pg_proc WHERE oid = to_regprocedure(f)) <> to_regrole(r.rolname) $$,
  ARRAY['ductus_app app.institution_mentor_workload()', 'ductus_identity app.mentor_workload_submissions()'],
  'only ductus_app calls the read, only the identity owner the evidence part'
);
SELECT is(
  (SELECT string_agg(p.oid::regprocedure::text || ' ' || pg_get_userbyid(p.proowner), ', ' ORDER BY p.oid::regprocedure::text)
     FROM pg_proc p WHERE p.oid IN ('app.institution_mentor_workload()'::regprocedure,
                                    'app.mentor_workload_submissions()'::regprocedure,
                                    'identity.mentor_workload_rows()'::regprocedure)),
  'app.institution_mentor_workload() ductus_identity, app.mentor_workload_submissions() ductus_evidence, '
  'identity.mentor_workload_rows() ductus_identity',
  'the read and the helper belong to the identity owner, the evidence part to the evidence owner');
SELECT is(
  ARRAY(SELECT unnest(p.proargnames) FROM pg_proc p WHERE p.oid = 'app.institution_mentor_workload()'::regprocedure),
  ARRAY['as_of', 'mentor_id', 'given_name', 'family_name', 'mentees', 'awaiting_review'],
  'the read names the mentor only: no student, assignment, work or text');
SELECT is(pg_temp.ask('iva', $$ SELECT count(*)::text FROM app.mentor_workload_submissions() $$),
  '42501: permission denied for function mentor_workload_submissions', 'the web role has no submissions');
SELECT is(pg_temp.ask('iva', $$ SELECT count(*)::text FROM identity.mentor_workload_rows() $$),
  '42501: permission denied for function mentor_workload_rows', 'nor the helper that counts');

-- 2. Who reads: a confirmed administrator, for the own institution only.
SELECT is(pg_temp.ask(c.actor, 'SELECT count(*)::text FROM app.institution_mentor_workload()'), c.result,
  format('%s reads the mentor workload: %s', c.actor, c.result))
FROM (VALUES
  ('iva', '2'), ('lea', '1'), ('vesna', 'ZD403: forbidden'), ('marko', 'ZD403: forbidden'),
  ('ana', 'ZD403: forbidden'), ('boris', 'ZD403: forbidden'), ('nina', 'ZD403: forbidden'),
  ('petra', 'ZD403: forbidden'), ('tomo', 'ZD403: forbidden'),
  ('anon', 'ZD401: not authenticated'), ('closed', 'ZD401: not authenticated'),
  ('expired', 'ZD401: not authenticated'), ('unknown', 'ZD401: not authenticated')
) AS c (actor, result);
SELECT is(pg_temp.ask('iva', $$ SELECT concat_ws(' ', count(DISTINCT as_of), bool_and(as_of = statement_timestamp()))
                                 FROM app.institution_mentor_workload() $$),
  '1 t', 'one instant for the whole answer: the statement time');

-- 3. The numbers. Names for the order: Marko Anić, Nina Horvat, Vesna Zorić.
INSERT INTO identity.person_name (user_id, institution_id, given_name, family_name)
VALUES (pg_temp.id('vesna'), pg_temp.id('fak_a'), 'Vesna', 'Zorić'),
       (pg_temp.id('marko'), pg_temp.id('fak_a'), 'Marko', 'Anić'),
       (pg_temp.id('nina'), pg_temp.id('fak_a'), 'Nina', 'Horvat');
-- fak-a: Vesna mentors Ana twice (ms1, ms3) and Dora (ms2); Marko's only
-- mentorship of Boris (ms4) ended; Nina, whose teacher role is not confirmed,
-- still mentors Boris (ms5). fak-b: Petra mentors Tomo (ms6).
INSERT INTO ref VALUES
  ('ms1', '00000000-0000-4000-8000-0000000003a1'), ('ms2', '00000000-0000-4000-8000-0000000003a2'),
  ('ms3', '00000000-0000-4000-8000-0000000003a3'), ('ms4', '00000000-0000-4000-8000-0000000003a4'),
  ('ms5', '00000000-0000-4000-8000-0000000003a5'), ('ms6', '00000000-0000-4000-8000-0000000003a6'),
  ('zm1', '00000000-0000-4000-8000-0000000003b1'), ('zm2', '00000000-0000-4000-8000-0000000003b2'),
  ('zm3', '00000000-0000-4000-8000-0000000003b3'), ('zm4', '00000000-0000-4000-8000-0000000003b4'),
  ('zm5', '00000000-0000-4000-8000-0000000003b5'), ('zm6', '00000000-0000-4000-8000-0000000003b6');
INSERT INTO institution.mentorship (id, institution_id, mentor_id, student_id, work_type, started_at, ended_at)
SELECT pg_temp.id(m.name), pg_temp.id(m.fak), pg_temp.id(m.mentor), pg_temp.id(m.student), m.kind,
       now() - interval '30 days', CASE WHEN m.ended THEN now() - interval '1 day' END
FROM (VALUES ('ms1', 'fak_a', 'vesna', 'ana', 'master_thesis', false),
             ('ms2', 'fak_a', 'vesna', 'dora', 'bachelor_thesis', false),
             ('ms3', 'fak_a', 'vesna', 'ana', 'bachelor_thesis', false),
             ('ms4', 'fak_a', 'marko', 'boris', 'master_thesis', true),
             ('ms5', 'fak_a', 'nina', 'boris', 'bachelor_thesis', false),
             ('ms6', 'fak_b', 'petra', 'tomo', 'master_thesis', false)
) AS m (name, fak, mentor, student, kind, ended);
INSERT INTO institution.assignment (id, mentorship_id, institution_id, current_version, created_by)
SELECT pg_temp.id('zm' || right(m.name, 1)), m.id, m.institution_id, 1, m.mentor_id
  FROM (SELECT r.name, x.* FROM ref r JOIN institution.mentorship x ON x.id = r.val::uuid
         WHERE r.name LIKE 'ms_') m;

SELECT is(pg_temp.ask('iva', $$ SELECT string_agg(concat_ws(' ', coalesce(family_name, '-'), mentees, awaiting_review), ', ')
                                 FROM app.institution_mentor_workload() $$),
  'Anić 0 0, Horvat 1 0, Zorić 2 0',
  'every confirmed teacher and every mentor with an open mentorship; mentees are distinct students of open '
  'mentorships only; ordered by name, not by the numbers');

-- Submissions. zm1 (Ana, rev 3) waits; zm2 (Dora, rev 2) is marked reviewed
-- at rev 2 and a later one of Dora's was withdrawn; zm3 (Ana, rev 5) is marked
-- only at rev 4 and Marko's mark at rev 9 is not the mentor's; zm4 (ended
-- mentorship) and zm5 (Ana submitting on Boris's mentorship) never count, nor
-- does Ana's course work z1; zm6 (fak-b) waits for Petra.
SET LOCAL session_replication_role = replica;
CREATE FUNCTION pg_temp.submit(p_assignment text, p_student text, p_fak text, p_revision bigint) RETURNS void
LANGUAGE sql AS $$
  INSERT INTO evidence.submission (id, submission_request_id, institution_id, principal_id, assignment_id,
    assignment_version, revision, artifact_hash, requested_at, due_at, recorded_at)
  VALUES (gen_random_uuid(), gen_random_uuid(), pg_temp.id(p_fak), pg_temp.id(p_student), pg_temp.id(p_assignment),
    1, p_revision, repeat('b', 64), now() - interval '2 days', now() + interval '5 days', now() - interval '2 days')
$$;
CREATE FUNCTION pg_temp.review(p_teacher text, p_assignment text, p_student text, p_revision bigint) RETURNS void
LANGUAGE sql AS $$
  INSERT INTO collaboration.work_review (institution_id, document_id, teacher_id, assignment_id, owner_id, reviewed_revision)
  VALUES (pg_temp.id('fak_a'), 'd-' || p_assignment || '-' || p_teacher, pg_temp.id(p_teacher), pg_temp.id(p_assignment),
          pg_temp.id(p_student), p_revision)
$$;
SELECT pg_temp.submit('zm1', 'ana', 'fak_a', 3);
SELECT pg_temp.submit('zm2', 'dora', 'fak_a', 2);
SELECT pg_temp.submit('zm3', 'ana', 'fak_a', 5);
SELECT pg_temp.submit('zm4', 'boris', 'fak_a', 1);
SELECT pg_temp.submit('zm5', 'ana', 'fak_a', 1);
SELECT pg_temp.submit('z1', 'ana', 'fak_a', 1);
SELECT pg_temp.submit('zm6', 'tomo', 'fak_b', 1);
SELECT pg_temp.review('vesna', 'zm2', 'dora', 2);
SELECT pg_temp.review('vesna', 'zm3', 'ana', 4);
SELECT pg_temp.review('marko', 'zm3', 'ana', 9);
SELECT pg_temp.submit('zm2', 'dora', 'fak_a', 7);
INSERT INTO evidence.submission_withdrawal (id, submission_id, institution_id, principal_id, assignment_id, withdrawn_at, due_at,
                                            key_id, key_version, signed_at, receipt_payload, payload_digest_sha256)
SELECT gen_random_uuid(), s.id, s.institution_id, s.principal_id, s.assignment_id, now() - interval '1 hour',
       s.due_at, 'key-mw', '1', now() - interval '1 hour' + interval '1 second', 'withdrawn ' || s.id,
       encode(sha256(convert_to('withdrawn ' || s.id, 'UTF8')), 'hex')
  FROM evidence.submission s
 WHERE s.assignment_id = pg_temp.id('zm2') AND s.principal_id = pg_temp.id('dora') AND s.revision = 7;

SELECT is(pg_temp.ask('iva', $$ SELECT string_agg(concat_ws(' ', coalesce(family_name, '-'), mentees, awaiting_review), ', ')
                                 FROM app.institution_mentor_workload() $$),
  'Anić 0 0, Horvat 1 0, Zorić 2 2',
  'Vesna: zm1 never marked and zm3 marked below the submitted revision wait; zm2 marked at its revision does '
  'not, nor its withdrawn submission; another teacher''s mark, an ended mentorship, a work of another student '
  'and a course work never count');
SELECT is(pg_temp.ask('lea', $$ SELECT string_agg(concat_ws(' ', coalesce(family_name, '-'), mentees, awaiting_review), ', ')
                                 FROM app.institution_mentor_workload() $$),
  '- 1 1', 'fak-b sees only Petra, without a released name; nothing of fak-a');
SELECT is(pg_temp.ask('iva', $$ SELECT count(*)::text FROM app.institution_mentor_workload()
                                 WHERE mentor_id = {petra} $$),
  '0', 'fak-a never sees a mentor of fak-b');

-- A mark at a later revision than the submitted one also counts as reviewed.
SELECT pg_temp.review('vesna', 'zm1', 'ana', 8);
SELECT is(pg_temp.ask('iva', $$ SELECT awaiting_review::text FROM app.institution_mentor_workload()
                                 WHERE mentor_id = {vesna} $$),
  '1', 'a mark at a later revision is a review of the submitted one');
-- Ending a mentorship takes its student and its waiting works off the mentor.
UPDATE institution.mentorship SET ended_at = now() WHERE id = pg_temp.id('ms3');
SELECT is(pg_temp.ask('iva', $$ SELECT concat_ws(' ', mentees, awaiting_review) FROM app.institution_mentor_workload()
                                 WHERE mentor_id = {vesna} $$),
  '2 0', 'Ana stays through ms1, but zm3 of the ended ms3 no longer waits');

-- The helpers read the institution from the session alone.
SELECT is(pg_temp.ask_as('ductus_identity', 'anon', $$ SELECT count(*)::text FROM identity.mentor_workload_rows() $$),
  '0', 'without a session the helper has no institution and counts nobody');
SELECT is(pg_temp.ask_as('ductus_identity', 'anon', $$ SELECT count(*)::text FROM app.mentor_workload_submissions() $$),
  '0', 'nor the evidence part');

SELECT * FROM finish();
ROLLBACK;
