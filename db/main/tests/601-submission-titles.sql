-- The student's click fixes the titles of the assignment and of the work, for
-- the receipt PDF (20270102240000). Renaming either later changes nothing; a
-- submission from before the record has none. The student and a reader of the
-- work read the same; a withdrawn submission is not shown to the reader. Every
-- person and title is invented.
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

CREATE FUNCTION pg_temp.titled(p_title text) RETURNS void LANGUAGE sql AS $$
  INSERT INTO institution.work_profile (institution_id, assignment_id, student_id, title)
  VALUES (pg_temp.id('fak_a'), pg_temp.id('z1'), pg_temp.id('ana'), p_title)
  ON CONFLICT (assignment_id, student_id) DO UPDATE SET title = EXCLUDED.title
$$;
-- The titles a caller reads, in order; '' for none.
CREATE FUNCTION pg_temp.titles(p_actor text, p_from text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format($q$
    SELECT coalesce(string_agg(coalesce(assignment_title, '-') || '/' || coalesce(work_title, '-'), ' + ' ORDER BY work_title NULLS FIRST), '')
      FROM %s $q$, p_from))
$$;
CREATE FUNCTION pg_temp.mine_t(p_actor text, p_assignment text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.titles(p_actor, format('app.my_submission_titles(%L)', pg_temp.id(p_assignment)))
$$;
CREATE FUNCTION pg_temp.theirs_t(p_actor text, p_student text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.titles(p_actor, format('app.teacher_submission_titles(%L, %L)', pg_temp.id('z1'), pg_temp.id(p_student)))
$$;
CREATE TEMP TABLE was AS SELECT title FROM institution.assignment_version
 WHERE assignment_id = pg_temp.id('z1') ORDER BY version_no DESC LIMIT 1;

-- 1. The click fixes both; a work without a title has none.
SELECT is(pg_temp.mine_t('ana', 'z1') || '|' || pg_temp.theirs_t('vesna', 'ana'), '|', 'nothing is submitted');
SELECT pg_temp.submit('ana', 1, '5 hours');
SELECT is(pg_temp.mine_t('ana', 'z1'), (SELECT title || '/-' FROM was), 'a work without a title');
SELECT is(pg_temp.theirs_t('vesna', 'ana'), (SELECT title || '/-' FROM was), 'the teacher reads the same');
SELECT pg_temp.titled('Ustavni sud u tranziciji');
SELECT is(pg_temp.mine_t('ana', 'z1'), (SELECT title || '/-' FROM was), 'a title given later is not of that submission');
SELECT pg_temp.withdraw('ana');
SELECT is(pg_temp.theirs_t('vesna', 'ana'), '', 'the teacher does not see the withdrawn one');
SELECT pg_temp.submit('ana', 2, '4 hours');
SELECT pg_temp.titled('Preimenovan rad');
SELECT is(pg_temp.theirs_t('vesna', 'ana'), (SELECT title || '/Ustavni sud u tranziciji' FROM was),
  'the next one has its own, which a later change leaves as it was');
SELECT is(pg_temp.mine_t('ana', 'z1'), (SELECT title || '/- + ' || title || '/Ustavni sud u tranziciji' FROM was),
  'the student reads both');

-- 2. Everybody else, the same as for a missing assignment.
SELECT matches(pg_temp.theirs_t(a.name, 'ana'), '^ZD403', a.name || ' reads nothing of Ana')
FROM (VALUES ('ana'), ('dora'), ('tomo'), ('petra'), ('iva')) AS a (name);
SELECT matches(pg_temp.mine_t(a.name, 'z1'), '^ZD403', a.name || ' is no student of z1')
FROM (VALUES ('vesna'), ('tomo'), ('iva')) AS a (name);
SELECT is(pg_temp.mine_t('dora', 'z1'), '', 'another student of the course reads only their own');
SELECT matches(pg_temp.mine_t('anon', 'z1'), '^ZD401', 'the own titles need a session');
SELECT matches(pg_temp.theirs_t('anon', 'ana'), '^ZD401', 'those of a student too');

-- 3. The package of Ana's data export: only while it is approved.
INSERT INTO app.student_data_export (id, institution_id, student_id, status, requested_by, identity_check_ref, approved_by, approved_at, job_ref)
VALUES ('00000000-0000-4000-8000-0000000002f1', pg_temp.id('fak_a'), pg_temp.id('ana'), 'approved', pg_temp.id('boris'),
        'osobna iskaznica: Provjera 1/2026', pg_temp.id('iva'), now(), 'Posao 1/2026'),
       ('00000000-0000-4000-8000-0000000002f2', pg_temp.id('fak_a'), pg_temp.id('dora'), 'requested', pg_temp.id('boris'),
        'osobna iskaznica: Provjera 2/2026', NULL, NULL, NULL);
CREATE FUNCTION pg_temp.packed(p_export text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask_as('ductus_worker', 'anon', format('SELECT coalesce(string_agg(work_title, '';''), ''none'')
    FROM app.worker_student_data_export_submission_titles(%L)', p_export)) $$;
SELECT is(pg_temp.packed('00000000-0000-4000-8000-0000000002f1'), 'Ustavni sud u tranziciji', 'the worker reads the titles of her submissions');
SELECT is(pg_temp.packed(e), 'none', 'and none for ' || coalesce(e, 'no export'))
  FROM unnest(ARRAY['00000000-0000-4000-8000-0000000002f2', '00000000-0000-4000-8000-0000000002ff', NULL]) e;

-- 4. The record never changes, and no runtime role writes it.
SELECT matches(pg_temp.ask_as('ductus_evidence', 'ana', $$ UPDATE evidence.submission_request SET work_title = 'x' RETURNING 1 $$),
  'append-only', 'the owner changes no recorded title');
SELECT ok(NOT has_column_privilege(r.name, 'evidence.submission_request', c.name, w.what), format('%s has no %s on %s', r.name, w.what, c.name))
FROM (VALUES ('ductus_app', 'INSERT'), ('ductus_app', 'UPDATE'), ('ductus_worker', 'SELECT'), ('ductus_worker', 'INSERT'), ('ductus_worker', 'UPDATE')) AS r (name, what)
CROSS JOIN LATERAL (VALUES (r.what)) AS w (what), (VALUES ('assignment_title'), ('work_title')) AS c (name);
SELECT is(pg_temp.ask_as('ductus_app', a.name, 'SELECT count(*)::text FROM evidence.submission_request WHERE assignment_title IS NOT NULL'), a.n,
  a.name || ' reads the rows of their own submissions only')
FROM (VALUES ('ana', '2'), ('dora', '0'), ('vesna', '0')) AS a (name, n);

-- 5. The functions: definer, fixed search_path, no grant beyond the callers (app, identity, evidence, worker).
SELECT is(
  (SELECT concat_ws(' ', p.prosecdef, 'search_path=""' = ANY (p.proconfig), pg_get_userbyid(p.proowner),
                    has_function_privilege('ductus_app', p.oid, 'EXECUTE'), has_function_privilege('ductus_identity', p.oid, 'EXECUTE'),
                    has_function_privilege('ductus_evidence', p.oid, 'EXECUTE'), has_function_privilege('ductus_worker', p.oid, 'EXECUTE'))
     FROM pg_proc p WHERE p.oid = f.name::regprocedure), f.said, f.name)
  FROM (VALUES ('app.my_submission_titles(uuid)', 't t ductus_identity t t f f'),
               ('app.teacher_submission_titles(uuid,uuid)', 't t ductus_identity t t f f'),
               ('app.submission_titles_at(uuid,integer,uuid)', 't t ductus_identity f t t f'),
               ('app.submission_titles_of(uuid,uuid)', 't t ductus_evidence f t t f'),
               ('app.worker_student_data_export_submission_titles(uuid)', 't t ductus_evidence f f t t'),
               ('evidence.pin_titles()', 'f t ductus_evidence f f t f')) AS f (name, said);
SELECT ok(NOT has_schema_privilege('ductus_identity', 'app', 'CREATE') AND NOT has_schema_privilege('ductus_evidence', 'app', 'CREATE')
      AND NOT has_schema_privilege('ductus_evidence', 'evidence', 'CREATE'), 'no CREATE is left');

SELECT * FROM finish();
ROLLBACK;
