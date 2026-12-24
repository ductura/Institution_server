-- LEKTA-INACICA-ISPISA (20261227860000; attack plan Ductus#2102): the click that
-- submits records the version of our printing the server names. A later version
-- changes nothing for a submitted work, a returned or withdrawn one keeps its
-- own, a submission from before the record reads as 1, and one with a malformed
-- name reads as 0 and is never refused. K1/Z1 (fak-a) and K3/Z3 (fak-b) of
-- institution.inc. Names are invented.
BEGIN;
SET LOCAL lc_messages TO 'C';
SET LOCAL client_min_messages TO 'error';
\ir fixtures/institution.inc
\ir fixtures/mentorship.inc
\ir fixtures/work-reach.inc
\ir fixtures/citation-style.inc
SELECT no_plan();

SELECT pg_temp.add_work('ana', 'fak_a', 'z1');
SELECT pg_temp.add_work('dora', 'fak_a', 'z1');
SELECT pg_temp.add_work('tomo', 'fak_b', 'z3');
SELECT pg_temp.tick();

CREATE FUNCTION pg_temp.named(p_version text) RETURNS void LANGUAGE sql AS $$
  SELECT set_config('app.print_version', p_version, true)
$$;
-- The versions in the order of the submissions, the one that holds with '*'; '' for none.
CREATE FUNCTION pg_temp.versions(p_actor text, p_from text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format($q$
    SELECT coalesce(string_agg(v.print_version || CASE WHEN v.holds THEN '*' ELSE '' END, ' ' ORDER BY t.requested_at), '')
      FROM %s v JOIN pg_temp.moment t ON t.id = v.submission_id $q$, p_from))
$$;
CREATE TEMP TABLE moment (id uuid, requested_at timestamptz);
GRANT SELECT ON moment TO ductus_app;
CREATE FUNCTION pg_temp.submitted(p_owner text, p_attempt integer, p_ago interval, p_version text) RETURNS void
LANGUAGE sql AS $$
  SELECT pg_temp.named(p_version);
  SELECT pg_temp.submit(p_owner, p_attempt, p_ago);
  INSERT INTO moment SELECT id, requested_at FROM evidence.submission WHERE id = pg_temp.id('live_' || p_owner);
$$;
CREATE FUNCTION pg_temp.mine_v(p_actor text, p_assignment text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.versions(p_actor, format('app.my_submission_print_versions(%L)', pg_temp.id(p_assignment)))
$$;
CREATE FUNCTION pg_temp.theirs_v(p_actor text, p_doc text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.versions(p_actor, format('app.work_submission_print_versions(%L)', p_doc))
$$;
CREATE FUNCTION pg_temp.export_v(p_actor text, p_doc text, p_submission text) RETURNS text LANGUAGE sql AS $$
  SELECT coalesce(pg_temp.ask(p_actor, format('SELECT app.work_export_print_version(%L, %L)::text', p_doc, p_submission)), 'null')
$$;

-- 1. Nothing submitted: nothing to read, for the student and the teacher.
SELECT is(pg_temp.mine_v('ana', 'z1'), '', 'a work in progress has no recorded version');
SELECT is(pg_temp.theirs_v('vesna', pg_temp.val('doc_ana')), '', 'nor for its teacher');

-- 2. The first submission under version 1, then the server starts to record 2.
SELECT pg_temp.submitted('ana', 1, '5 hours', '1');
INSERT INTO ref SELECT 'first_ana', val FROM ref WHERE name = 'live_ana';
SELECT pg_temp.submitted('dora', 1, '5 hours', '2');
SELECT is(pg_temp.mine_v('ana', 'z1') || ' / ' || pg_temp.theirs_v('vesna', pg_temp.val('doc_ana')), '1* / 1*',
  'a later version changes nothing for the submitted work, for the student and the teacher');
SELECT is(pg_temp.mine_v('dora', 'z1'), '2*', 'the next student records the new one');

-- 3. Withdrawn and submitted again: each submission has its own, the last one holds.
SELECT pg_temp.withdraw('ana');
SELECT is(pg_temp.mine_v('ana', 'z1'), '1', 'a withdrawn submission keeps its version and no longer holds');
SELECT pg_temp.submitted('ana', 2, '4 hours', '2');
SELECT is(pg_temp.mine_v('ana', 'z1') || ' / ' || pg_temp.theirs_v('vesna', pg_temp.val('doc_ana')), '1 2* / 1 2*',
  'the second submission of the same revision records its own');
SELECT is(pg_temp.export_v(a.name, pg_temp.val('doc_ana'), pg_temp.val('first_ana')) || ' '
          || pg_temp.export_v(a.name, pg_temp.val('doc_ana'), pg_temp.val('live_ana')), '1 2',
  a.name || ' reads for an export the version of the asked submission')
FROM (VALUES ('ana'), ('vesna')) AS a (name);
SELECT pg_temp.return_work('ana', 'vesna');
SELECT is(pg_temp.mine_v('ana', 'z1'), '1 2', 'a returned submission keeps its version and no longer holds');

-- 4. Not named (a server from before the record): read as 1, also once 2 is recorded.
SELECT pg_temp.submitted('tomo', 1, '5 hours', '');
SELECT is((SELECT print_version FROM evidence.submission_request WHERE principal_id = pg_temp.id('tomo')), NULL, 'a click that names none leaves it empty');
SELECT pg_temp.named('2');
SELECT is(pg_temp.mine_v('tomo', 'z3'), '1*', 'which reads as version 1');

-- 5. Named, and no version: 0, never 1, and the submission stands.
SELECT pg_temp.return_work('tomo', 'petra');
SELECT lives_ok(format('SELECT pg_temp.submitted(''tomo'', %s, %L, %L)', 1 + c.n, make_interval(hours => 5) - make_interval(mins => c.n), c.said),
  format('malformed name %s refuses no submission', c.n))
FROM (VALUES (1, '0'), (2, '-1'), (3, 'dva'), (4, '1000000'), (5, '2.0'), (6, ' 2'), (7, '02'), (8, E'2\n'), (9, '99999999999999999999')) AS c (n, said);
SELECT is(pg_temp.mine_v('tomo', 'z3'), '1 0 0 0 0 0 0 0 0 0*', 'each reads as no known version');

SELECT is(app.worker_unknown_print_versions(now() - interval '1 day', now() + interval '1 day'), 9::bigint,
  'the nightly check counts exactly those');
SELECT is(app.worker_unknown_print_versions(now() - interval '3 days', now() - interval '1 day'), 0::bigint, 'and only of its window');

-- 6. Everybody else: the answers of the citation styles, the same for a missing work.
SELECT is(pg_temp.theirs_v(a.name, pg_temp.val('doc_ana')), '', a.name || ' reads nothing of Ana''s work')
FROM (VALUES ('ana'), ('dora'), ('tomo'), ('petra'), ('iva')) AS a (name);
SELECT is(pg_temp.export_v(a.name, pg_temp.val('doc_ana'), pg_temp.val('first_ana')), 'null', a.name || ' reads no version for an export of it')
FROM (VALUES ('dora'), ('tomo'), ('petra'), ('iva')) AS a (name);
SELECT matches(pg_temp.mine_v(a.name, 'z1'), '^ZD403', a.name || ' is no student of z1')
FROM (VALUES ('vesna'), ('tomo'), ('iva')) AS a (name);
SELECT is(pg_temp.theirs_v('vesna', a.id), '', format('the id %L reads nothing', a.id))
FROM (VALUES ('doc-nema'), (' '), (NULL)) AS a (id);
SELECT is(pg_temp.export_v('ana', 'doc-nema', pg_temp.val('first_ana')), 'null', 'a missing work has none');
SELECT is(pg_temp.export_v('ana', pg_temp.val('doc_ana'), s.id), 'null', 'nor has a submission of another work, a missing one or null')
FROM (VALUES (pg_temp.val('live_dora')), ('00000000-0000-4000-8000-00000000dead'), (NULL)) AS s (id);
SELECT matches(pg_temp.mine_v('anon', 'z1'), '^ZD401', 'my versions need a session');
SELECT matches(pg_temp.theirs_v('anon', pg_temp.val('doc_ana')), '^ZD401', 'the versions of a work need a session');
SELECT matches(pg_temp.export_v('anon', pg_temp.val('doc_ana'), pg_temp.val('first_ana')), '^ZD401', 'and so does the version for an export');

-- 7. Hidden names change nothing in the numbers, and no answer names a time or a student.
SELECT is(pg_get_function_result('app.work_submission_print_versions(text)'::regprocedure),
  'TABLE(submission_id uuid, print_version integer, holds boolean)', 'no time and no student');

-- 8. The record never changes, and neither runtime role writes it.
SELECT matches(pg_temp.ask_as('ductus_evidence', 'ana', $$ UPDATE evidence.submission_request SET print_version = 2 RETURNING 1 $$),
  'append-only', 'the owner changes no recorded version');
SELECT ok(NOT has_column_privilege(r.name, 'evidence.submission_request', 'print_version', w.what), format('%s has no %s on it', r.name, w.what))
FROM (VALUES ('ductus_app'), ('ductus_worker')) AS r (name), (VALUES ('INSERT'), ('UPDATE')) AS w (what);
SELECT throws_ok($$ INSERT INTO evidence.submission_request (id, institution_id, assignment_id, assignment_version, project_id, document_id,
    principal_id, revision, content_hash, requested_at, attempt, print_version)
  SELECT gen_random_uuid(), institution_id, assignment_id, assignment_version, project_id, document_id, principal_id, revision,
         content_hash, now(), 900, -1 FROM evidence.submission_request LIMIT 1 $$, '23514', NULL, 'the table takes no negative version');

-- 9. A team shares one submitted work: the holder, the other member and the
-- teacher read the same versions, and the member exports it under them.
INSERT INTO institution.assignment_team_setting (institution_id, assignment_id, enabled, min_size, max_size, formation, set_by, document_mode) VALUES
  (pg_temp.id('fak_a'), pg_temp.id('z1'), true, 2, 4, 'student_choice', pg_temp.id('vesna'), 'shared_document');
INSERT INTO ref VALUES ('team', '00000000-0000-4000-8000-0000000d0f01');
INSERT INTO institution.work_team (id, institution_id, assignment_id, created_by)
VALUES (pg_temp.id('team'), pg_temp.id('fak_a'), pg_temp.id('z1'), pg_temp.id('ana'));
INSERT INTO institution.work_team_member_event (institution_id, assignment_id, team_id, student_id, action, actor_id, actor_role)
SELECT pg_temp.id('fak_a'), pg_temp.id('z1'), pg_temp.id('team'), pg_temp.id(m.who), 'join', pg_temp.id('vesna'), 'teacher'
  FROM (VALUES ('ana'), ('dora')) AS m (who);
INSERT INTO evidence.team_document (document_id, institution_id, assignment_id, team_id, holder_id)
VALUES (pg_temp.val('doc_ana'), pg_temp.id('fak_a'), pg_temp.id('z1'), pg_temp.id('team'), pg_temp.id('ana'));
SELECT pg_temp.submitted('ana', 3, '1 hour', '3');
SELECT is(pg_temp.mine_v('ana', 'z1'), '1 2 3*', 'the holder reads every submission of the team');
SELECT is(pg_temp.mine_v('dora', 'z1'), '1 2 3*', 'the other member reads the same');
SELECT is(pg_temp.theirs_v('vesna', pg_temp.val('doc_ana')), '1 2 3*', 'and so does the teacher');
SELECT is(pg_temp.export_v('dora', pg_temp.val('doc_ana'), pg_temp.val('live_ana')), '3', 'the member exports the work under its version');

-- 10. The functions: definer, fixed search_path, no grant beyond the callers.
SELECT is(
  (SELECT concat_ws(' ', p.prosecdef, 'search_path=""' = ANY (p.proconfig), pg_get_userbyid(p.proowner),
                    has_function_privilege('ductus_app', p.oid, 'EXECUTE'), has_function_privilege('ductus_identity', p.oid, 'EXECUTE'),
                    has_function_privilege('ductus_evidence', p.oid, 'EXECUTE'), has_function_privilege('ductus_worker', p.oid, 'EXECUTE'))
     FROM pg_proc p WHERE p.oid = f.name::regprocedure), f.said, f.name)
  FROM (VALUES ('app.my_submission_print_versions(uuid)', 't t ductus_identity t t f f'),
               ('app.work_submission_print_versions(text)', 't t ductus_identity t t f f'),
               ('app.work_export_print_version(text,uuid)', 't t ductus_identity t t f f'),
               ('app.submission_print_versions_of(uuid,uuid,uuid)', 't t ductus_evidence f t t f'),
               ('app.worker_unknown_print_versions(timestamptz,timestamptz)', 't t ductus_evidence f f t t'),
               ('evidence.pin_print_version()', 'f t ductus_evidence f f t f')) AS f (name, said);

SELECT * FROM finish();
ROLLBACK;
