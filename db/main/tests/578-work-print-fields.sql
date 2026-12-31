-- ED-POB-132-SRV (20270101020000): the title and the mentor the fields of a
-- work print. The title is the approved topic, otherwise the title of the
-- assignment; the mentor is the one of the thesis or the holder of the course.
-- A submission keeps those of its moment, the student and the teacher read the
-- same, and nobody else reads anything. Z1 (fak-a), Z3 (fak-b) of
-- institution.inc and Ana's thesis ZM1 of mentorship.inc. Names are invented.
BEGIN;
SET LOCAL lc_messages TO 'C';
SET LOCAL client_min_messages TO 'error';
\ir fixtures/institution.inc
\ir fixtures/mentorship.inc
\ir fixtures/work-reach.inc
\ir fixtures/citation-style.inc
SELECT no_plan();

SELECT pg_temp.add_work('ana', 'fak_a', 'zm1');
SELECT pg_temp.add_work('dora', 'fak_a', 'z1');
SELECT pg_temp.add_work('tomo', 'fak_b', 'z3');
SELECT pg_temp.tick();

-- "title|mentor" for an export of the work, of now without a submission; '-' for no row.
CREATE FUNCTION pg_temp.fields(p_actor text, p_doc text, p_submission text DEFAULT NULL) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format($q$
    SELECT coalesce(string_agg(f.title || '|' || coalesce(f.mentor, 'none'), ' + '), '-')
      FROM app.work_export_print_fields(%L, %L) f $q$, p_doc, p_submission))
$$;
CREATE FUNCTION pg_temp.both(p_first text, p_second text, p_doc text, p_submission text DEFAULT NULL) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.fields(p_first, p_doc, p_submission) || ' / ' || pg_temp.fields(p_second, p_doc, p_submission)
$$;
CREATE FUNCTION pg_temp.keep(p_name text, p_owner text) RETURNS void LANGUAGE sql AS $$
  INSERT INTO ref SELECT p_name, val FROM ref WHERE name = 'live_' || p_owner
$$;
CREATE FUNCTION pg_temp.holder(p_name text, p_from interval, p_to interval) RETURNS void LANGUAGE sql AS $$
  INSERT INTO institution.course_holder (course_id, institution_id, user_id, assigned_by, valid_from, valid_to)
  VALUES (pg_temp.id('k1'), pg_temp.id('fak_a'), pg_temp.id(p_name), pg_temp.id('iva'), now() - p_from, now() - p_to)
$$;

-- 1. A course: the title of the assignment and the holder, each read by the student and the teacher.
SELECT is(pg_temp.both('dora', 'vesna', pg_temp.val('doc_dora')), 'Z1|none / Z1|none', 'a course without a holder has no mentor');
SELECT pg_temp.holder('vesna', '10 hours', '4 hours');
SELECT pg_temp.holder('marko', '4 hours', NULL);
SELECT is(pg_temp.both('dora', 'vesna', pg_temp.val('doc_dora')), 'Z1|none / Z1|none', 'a holder who has no name yet is no mentor');
INSERT INTO identity.person_name (user_id, institution_id, given_name, family_name)
SELECT p.id, p.institution_id, n.given, n.family
  FROM (VALUES ('vesna', 'Vesna', 'Vesnić'), ('marko', 'Marko', 'Markić')) AS n (name, given, family) JOIN person p USING (name);
SELECT is(pg_temp.both('dora', 'vesna', pg_temp.val('doc_dora')), 'Z1|Marko Markić / Z1|Marko Markić', 'the holder of now, not the one before');

-- 2. A submission keeps the holder and the version of the assignment of its moment.
SELECT pg_temp.submit('dora', 1, '5 hours');
SELECT pg_temp.keep('first_dora', 'dora');
INSERT INTO institution.assignment_version (assignment_id, version_no, title, instructions, work_type, opens_at, due_at, ai_policy,
                                            ai_purposes, evidence_profile, import_allowed, created_by)
SELECT assignment_id, 3, 'Z1 novi naslov', instructions, work_type, opens_at, due_at, ai_policy, ai_purposes, evidence_profile,
       import_allowed, created_by FROM institution.assignment_version WHERE assignment_id = pg_temp.id('z1') AND version_no = 2;
UPDATE institution.assignment SET current_version = 3 WHERE id = pg_temp.id('z1');
SELECT is(pg_temp.both('dora', 'vesna', pg_temp.val('doc_dora'), pg_temp.val('first_dora')), 'Z1|Vesna Vesnić / Z1|Vesna Vesnić',
  'the submission keeps the title and the holder of its moment');
SELECT is(pg_temp.both('dora', 'vesna', pg_temp.val('doc_dora')), 'Z1 novi naslov|Marko Markić / Z1 novi naslov|Marko Markić',
  'a work in progress has those of now');

-- 3. A thesis: its mentor, and the topic only while its newest version is approved.
SELECT is(pg_temp.both('ana', 'marko', pg_temp.val('doc_ana')), 'ZM1|Marko Markić / ZM1|Marko Markić', 'a thesis has its mentor, without a topic the title of the assignment');
CREATE FUNCTION pg_temp.topic(p_version integer, p_title text, p_ago interval) RETURNS void LANGUAGE sql AS $$
  INSERT INTO institution.work_thesis_topic_version (institution_id, document_id, version, title, summary, proposed_by, proposed_at)
  VALUES (pg_temp.id('fak_a'), pg_temp.val('doc_ana'), p_version, p_title, '', pg_temp.id('ana'), now() - p_ago)
$$;
CREATE FUNCTION pg_temp.decide(p_version integer, p_decision text, p_ago interval) RETURNS void LANGUAGE sql AS $$
  INSERT INTO institution.work_thesis_topic_decision (institution_id, document_id, version, decision, comment, decided_by, decided_at)
  VALUES (pg_temp.id('fak_a'), pg_temp.val('doc_ana'), p_version, p_decision, 'Izmišljena napomena.', pg_temp.id('marko'), now() - p_ago)
$$;
SELECT pg_temp.topic(1, 'Prva tema', '9 hours');
SELECT is(pg_temp.fields('ana', pg_temp.val('doc_ana')), 'ZM1|Marko Markić', 'a proposed topic is not the title yet');
SELECT pg_temp.decide(1, 'approved', '8 hours');
SELECT is(pg_temp.fields('ana', pg_temp.val('doc_ana')), 'Prva tema|Marko Markić', 'an approved one is');
SELECT pg_temp.submit('ana', 1, '7 hours');
SELECT pg_temp.keep('first_ana', 'ana');
SELECT pg_temp.topic(2, 'Druga tema', '6 hours');
SELECT is(pg_temp.fields('ana', pg_temp.val('doc_ana')), 'ZM1|Marko Markić', 'a newer proposal without a decision takes the approval away');
SELECT pg_temp.decide(2, 'approved', '5 hours');
SELECT is(pg_temp.both('ana', 'marko', pg_temp.val('doc_ana')), 'Druga tema|Marko Markić / Druga tema|Marko Markić', 'the newer one, once approved');
SELECT is(pg_temp.both('ana', 'marko', pg_temp.val('doc_ana'), pg_temp.val('first_ana')), 'Prva tema|Marko Markić / Prva tema|Marko Markić',
  'the submission keeps the topic of its moment');
SELECT pg_temp.decide(2, 'returned', '4 hours');
SELECT is(pg_temp.fields('ana', pg_temp.val('doc_ana')), 'ZM1|Marko Markić', 'a decision that returns the topic is the newest');

-- 4. Withdrawn: the version keeps its values.
SELECT pg_temp.withdraw('ana');
SELECT is(pg_temp.fields('ana', pg_temp.val('doc_ana'), pg_temp.val('first_ana')), 'Prva tema|Marko Markić', 'a withdrawn submission keeps them too');

-- 5. Everybody else reads nothing, the same as for a missing work or a submission of another one.
SELECT is(pg_temp.fields(a.name, pg_temp.val('doc_ana')) || pg_temp.fields(a.name, pg_temp.val('doc_ana'), pg_temp.val('first_ana')), '--',
  a.name || ' reads nothing of Ana''s thesis')
FROM (VALUES ('dora'), ('boris'), ('vesna'), ('nina'), ('iva'), ('petra'), ('tomo')) AS a (name);
SELECT is(pg_temp.fields(a.name, pg_temp.val('doc_dora')), '-', a.name || ' reads nothing of Dora''s work')
FROM (VALUES ('ana'), ('marko'), ('iva'), ('petra'), ('tomo')) AS a (name);
SELECT is(pg_temp.fields('ana', a.id), '-', format('the id %L reads nothing', a.id)) FROM (VALUES ('doc-nema'), (' '), (NULL)) AS a (id);
SELECT is(pg_temp.fields('ana', pg_temp.val('doc_ana'), s.id), '-', 'nor does a submission of another work or a missing one')
FROM (VALUES (pg_temp.val('live_dora')), ('00000000-0000-4000-8000-00000000dead')) AS s (id);
SELECT matches(pg_temp.fields(a.name, pg_temp.val('doc_ana')), '^ZD401', a.name || ' has no session')
FROM (VALUES ('anon'), ('expired'), ('closed'), ('unknown')) AS a (name);
SELECT is(pg_temp.fields('petra', pg_temp.val('doc_tomo')), 'Z3|none', 'the holder of a course of another institution does not reach it');

-- 6. The package of all works of a person: every work and submission once, with the same values.
CREATE TEMP TABLE export AS SELECT who, gen_random_uuid() AS id FROM unnest(ARRAY['ana', 'dora']) AS who;
INSERT INTO app.student_data_export (id, institution_id, student_id, status, requested_by, identity_check_ref, approved_at,
                                     job_ref, source, self_token_hash)
SELECT e.id, pg_temp.id('fak_a'), pg_temp.id(e.who), 'approved', pg_temp.id(e.who), 'aai', now(), 'self', 'self',
       sha256(convert_to('izmišljeni-token-' || e.who, 'UTF8'))
  FROM export e;
CREATE FUNCTION pg_temp.printed(p_who text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask_as('ductus_worker', 'anon', format($q$
    SELECT coalesce(string_agg(CASE WHEN f.submission_id IS NULL THEN 'work' ELSE 'submission' END || ' ' || f.title || '|' || coalesce(f.mentor, 'none'),
                               ', ' ORDER BY f.submission_id NULLS FIRST), '-')
      FROM app.worker_own_student_data_export_print_fields(%L) f $q$, (SELECT id FROM export WHERE who = p_who)))
$$;
SELECT is(pg_temp.printed('dora'), 'work Z1|Vesna Vesnić, submission Z1|Vesna Vesnić', 'a submitted work has the values of the submission that holds');
SELECT is(pg_temp.printed('ana'), 'work ZM1|Marko Markić', 'after a withdrawal the work has those of now');
SELECT is(pg_temp.ask_as('ductus_worker', 'anon', format($q$
    SELECT (SELECT string_agg(document_id || coalesce(submission_id::text, ''), ',' ORDER BY document_id, submission_id) FROM app.worker_own_student_data_export_print_fields(%1$L))
         = (SELECT string_agg(document_id || coalesce(submission_id::text, ''), ',' ORDER BY document_id, submission_id) FROM app.worker_own_student_data_export_citation_styles(%1$L)) $q$, e.id)),
  'true', e.who || ': the rows are those of the styles of the package') FROM export e;
SELECT is(pg_temp.ask_as('ductus_worker', 'anon', format('SELECT count(*)::text FROM app.worker_own_student_data_export_print_fields(%L)', x.id)), '0', x.what || ' gives nothing')
  FROM (VALUES (gen_random_uuid(), 'an unknown export'), (NULL::uuid, 'no export')) AS x (id, what);

-- 7. The functions: definer, fixed search_path, no grant beyond the callers.
SELECT is(
  (SELECT concat_ws(' ', p.prosecdef, p.provolatile, 'search_path=""' = ANY (p.proconfig), pg_get_userbyid(p.proowner),
                    has_function_privilege('ductus_app', p.oid, 'EXECUTE'), has_function_privilege('ductus_identity', p.oid, 'EXECUTE'),
                    has_function_privilege('ductus_evidence', p.oid, 'EXECUTE'), has_function_privilege('ductus_worker', p.oid, 'EXECUTE'))
     FROM pg_proc p WHERE p.oid = f.name::regprocedure), f.said, f.name)
  FROM (VALUES ('app.submission_print_moment(uuid,uuid,uuid,uuid)', 't s t ductus_evidence f t t f'),
               ('app.print_fields_of(uuid,uuid,uuid,text,uuid)', 't s t ductus_identity f t f f'),
               ('app.work_export_print_fields(text,uuid)', 't s t ductus_identity t t f f'),
               ('app.worker_own_student_data_export_print_fields(uuid)', 't s t ductus_identity f t f t')) AS f (name, said);

SELECT * FROM finish();
ROLLBACK;
