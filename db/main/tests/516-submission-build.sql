-- R-189 (20261228220000): the click that submits records the build of the
-- application the server names. A later build changes nothing for a submitted
-- work, a withdrawn one keeps its own, a value that is not named or malformed
-- is null and never refuses the submission, and the commit is given to nobody.
-- K1/Z1 (fak-a) and K3/Z3 (fak-b) of institution.inc. Names are invented.
BEGIN;
SET LOCAL lc_messages TO 'C';
SET LOCAL client_min_messages TO 'error';
\ir fixtures/institution.inc
\ir fixtures/mentorship.inc
\ir fixtures/work-reach.inc
\ir fixtures/citation-style.inc
SELECT no_plan();

SELECT pg_temp.add_work('ana', 'fak_a', 'z1');
SELECT pg_temp.add_work('tomo', 'fak_b', 'z3');
SELECT pg_temp.tick();

CREATE FUNCTION pg_temp.named(p_version text, p_commit text, p_components text) RETURNS void LANGUAGE sql AS $$
  SELECT set_config('app.build_api_version', p_version, true), set_config('app.build_commit', p_commit, true),
         set_config('app.build_components', p_components, true)
$$;
CREATE TEMP TABLE moment (id uuid, requested_at timestamptz);
GRANT SELECT ON moment TO ductus_app;
CREATE FUNCTION pg_temp.submitted(p_owner text, p_attempt integer, p_ago interval) RETURNS void LANGUAGE sql AS $$
  SELECT pg_temp.submit(p_owner, p_attempt, p_ago);
  INSERT INTO moment SELECT id, requested_at FROM evidence.submission WHERE id = pg_temp.id('live_' || p_owner);
$$;
-- The builds in the order of the submissions: the version and the first letter of the digest; '' for none.
CREATE FUNCTION pg_temp.builds(p_actor text, p_from text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format($q$
    SELECT coalesce(string_agg(coalesce(b.api_version, '-') || '/' || coalesce(left(b.components_sha256, 1), '-'), ' '
                               ORDER BY t.requested_at), '')
      FROM %s b JOIN pg_temp.moment t ON t.id = b.submission_id $q$, p_from))
$$;
CREATE FUNCTION pg_temp.mine_b(p_actor text, p_assignment text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.builds(p_actor, format('app.my_submission_builds(%L)', pg_temp.id(p_assignment)))
$$;
CREATE FUNCTION pg_temp.theirs_b(p_actor text, p_doc text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.builds(p_actor, format('app.work_submission_builds(%L)', p_doc))
$$;

-- 1. Nothing submitted, then a submission under one build and the next under another.
SELECT is(pg_temp.mine_b('ana', 'z1') || '|' || pg_temp.theirs_b('vesna', pg_temp.val('doc_ana')), '|',
  'a work in progress has no build, for the student and the teacher');
SELECT pg_temp.named('1.479.0', '0123456', repeat('a', 64));
SELECT pg_temp.submitted('ana', 1, '5 hours');
SELECT pg_temp.named('1.480.0', repeat('f', 40), repeat('b', 64));
SELECT is(pg_temp.mine_b('ana', 'z1') || ' | ' || pg_temp.theirs_b('vesna', pg_temp.val('doc_ana')), '1.479.0/a | 1.479.0/a',
  'a later build changes nothing for the submitted work, and both read the same');
SELECT pg_temp.withdraw('ana');
SELECT pg_temp.submitted('ana', 2, '4 hours');
SELECT is(pg_temp.mine_b('ana', 'z1') || ' | ' || pg_temp.theirs_b('vesna', pg_temp.val('doc_ana')),
  '1.479.0/a 1.480.0/b | 1.479.0/a 1.480.0/b', 'each submission keeps its own, the withdrawn one too');
SELECT is((SELECT string_agg(build_commit, ' ' ORDER BY requested_at) FROM evidence.submission_request
            WHERE principal_id = pg_temp.id('ana')), '0123456 ' || repeat('f', 40), 'the commit of the release is kept');

-- 2. Not named, or named in another shape: null, and the submission stands.
SELECT pg_temp.named('', '', '');
SELECT pg_temp.submitted('tomo', 1, '5 hours');
SELECT pg_temp.return_work('tomo', 'petra');
SELECT lives_ok(format('SELECT pg_temp.named(%L, %L, %L); SELECT pg_temp.submitted(''tomo'', %s, %L)',
    c.v, c.k, c.d, 1 + c.n, make_interval(hours => 5) - make_interval(mins => c.n)), format('malformed build %s refuses no submission', c.n))
FROM (VALUES (1, 'v1.2.3', 'HEAD', 'abc'), (2, E'1.2.3\n', E'0123456\n', repeat('a', 64) || E'\n'),
             (3, '1.2', repeat('a', 41), repeat('A', 64)), (4, ' 1.2.3', '012345', repeat('a', 65))) AS c (n, v, k, d);
SELECT is(pg_temp.mine_b('tomo', 'z3'), '-/- -/- -/- -/- -/-', 'each reads as not known');
SELECT is((SELECT count(build_commit) FROM evidence.submission_request WHERE principal_id = pg_temp.id('tomo')), 0::bigint, 'the commit too');

-- 3. Everybody else, the same for a missing work and without a session.
SELECT is(pg_temp.theirs_b(a.name, pg_temp.val('doc_ana')), '', a.name || ' reads nothing of Ana''s work')
FROM (VALUES ('ana'), ('dora'), ('tomo'), ('petra'), ('iva')) AS a (name);
SELECT matches(pg_temp.mine_b(a.name, 'z1'), '^ZD403', a.name || ' is no student of z1')
FROM (VALUES ('vesna'), ('tomo'), ('iva')) AS a (name);
SELECT is(pg_temp.mine_b('dora', 'z1'), '', 'another student of the course reads only their own');
SELECT is(pg_temp.theirs_b('vesna', a.id), '', format('the id %L reads nothing', a.id))
FROM (VALUES ('doc-nema'), (' '), (NULL)) AS a (id);
SELECT matches(pg_temp.mine_b('anon', 'z1'), '^ZD401', 'my builds need a session');
SELECT matches(pg_temp.theirs_b('anon', pg_temp.val('doc_ana')), '^ZD401', 'the builds of a work need a session');

-- 4. Graded anonymously: the version would tell the days of the submission, so the teacher reads it only once the names are shown.
INSERT INTO collaboration.anonymous_grading_event (institution_id, assignment_id, kind, actor_id)
VALUES (pg_temp.id('fak_a'), pg_temp.id('z1'), 'enabled', pg_temp.id('vesna'));
SELECT is(pg_temp.mine_b('ana', 'z1') || ' | ' || pg_temp.theirs_b('vesna', pg_temp.val('doc_ana')), '1.479.0/a 1.480.0/b | ',
  'while the names are hidden the student reads their own and the teacher none');
INSERT INTO collaboration.anonymous_grading_event (institution_id, assignment_id, kind, actor_id)
VALUES (pg_temp.id('fak_a'), pg_temp.id('z1'), 'revealed', pg_temp.id('vesna'));
SELECT is(pg_temp.theirs_b('vesna', pg_temp.val('doc_ana')), '1.479.0/a 1.480.0/b', 'once they are shown the teacher reads both');

-- 5. No answer names a time, a student or the commit; the record never changes and no runtime role writes it.
SELECT is(pg_get_function_result(f.name::regprocedure), 'TABLE(submission_id uuid, api_version text, components_sha256 text)', f.name)
FROM (VALUES ('app.my_submission_builds(uuid)'), ('app.work_submission_builds(text)')) AS f (name);
SELECT matches(pg_temp.ask_as('ductus_evidence', 'ana', $$ UPDATE evidence.submission_request SET api_version = '9.9.9' RETURNING 1 $$),
  'append-only', 'the owner changes no recorded build');
SELECT ok(NOT has_column_privilege(r.name, 'evidence.submission_request', c.name, w.what), format('%s has no %s on %s', r.name, w.what, c.name))
FROM (VALUES ('ductus_app'), ('ductus_worker')) AS r (name), (VALUES ('INSERT'), ('UPDATE')) AS w (what),
     (VALUES ('api_version'), ('build_commit'), ('components_sha256')) AS c (name);

-- 6. The functions: definer, fixed search_path, no grant beyond the callers.
SELECT is(
  (SELECT concat_ws(' ', p.prosecdef, 'search_path=""' = ANY (p.proconfig), pg_get_userbyid(p.proowner),
                    has_function_privilege('ductus_app', p.oid, 'EXECUTE'), has_function_privilege('ductus_identity', p.oid, 'EXECUTE'),
                    has_function_privilege('ductus_evidence', p.oid, 'EXECUTE'), has_function_privilege('ductus_worker', p.oid, 'EXECUTE'))
     FROM pg_proc p WHERE p.oid = f.name::regprocedure), f.said, f.name)
  FROM (VALUES ('app.my_submission_builds(uuid)', 't t ductus_identity t t f f'),
               ('app.work_submission_builds(text)', 't t ductus_identity t t f f'),
               ('app.submission_builds_of(uuid,uuid,uuid)', 't t ductus_evidence f t t f'),
               ('evidence.pin_build()', 'f t ductus_evidence f f t f')) AS f (name, said);

SELECT * FROM finish();
ROLLBACK;
