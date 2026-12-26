-- NOVO-7 (DAN-1679, 20261228200000): the citation style and the version of our
-- printing of every work and submission in a person's package of all their
-- works. A submission keeps those of its moment, a work has those of the
-- submission that holds, and of now when none does. Only the worker reads it,
-- only for an approved own export. Shared works are in 505. K1/Z1 (fak-a) and
-- K3/Z3 (fak-b) of institution.inc. Names are invented.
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

CREATE TEMP TABLE export AS SELECT who, gen_random_uuid() AS id FROM unnest(ARRAY['ana', 'dora', 'tomo']) AS who;
INSERT INTO app.student_data_export (id, institution_id, student_id, status, requested_by, identity_check_ref, approved_at,
                                     job_ref, source, self_token_hash)
SELECT e.id, pg_temp.id(CASE e.who WHEN 'tomo' THEN 'fak_b' ELSE 'fak_a' END), pg_temp.id(e.who), 'approved', pg_temp.id(e.who),
       'aai', now(), 'self', 'self', sha256(convert_to('izmišljeni-token-' || e.who, 'UTF8'))
  FROM export e;
-- Each row as 'work' or the name of the submission, its style and its version.
CREATE FUNCTION pg_temp.printed(p_who text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask_as('ductus_worker', 'anon', format($q$
    SELECT coalesce(string_agg(CASE WHEN s.submission_id IS NULL THEN 'work' WHEN s.submission_id = %L THEN 'first' ELSE 'later' END
                               || ' ' || s.citation_style || ' ' || coalesce(s.print_version::text, 'now'), ', '
                               ORDER BY s.submission_id IS NOT NULL, s.submission_id IS DISTINCT FROM %1$L::uuid), '-')
      FROM app.worker_own_student_data_export_citation_styles(%L) s $q$,
    (SELECT val FROM ref WHERE name = 'first_' || p_who), (SELECT id FROM export WHERE who = p_who)))
$$;

-- 1. Nothing submitted: the style of now, no recorded version.
SELECT is(pg_temp.printed('ana'), 'work fpzg now', 'a work never submitted has the style of now');
SELECT pg_temp.style('fak_a', 'iva', NULL, '"apa"', '6 hours');
SELECT is(pg_temp.printed('ana'), 'work apa now', 'and follows the change of the institution');
SELECT is(pg_temp.printed('tomo'), 'work fpzg now', 'the style of another institution does not reach it');

-- 2. A submission keeps the style and the version of its moment.
SELECT set_config('app.print_version', '1', true);
SELECT pg_temp.submit('ana', 1, '5 hours');
INSERT INTO ref SELECT 'first_ana', val FROM ref WHERE name = 'live_ana';
SELECT pg_temp.style('fak_a', 'iva', '"apa"', '"ieee"', '4 hours');
SELECT is(pg_temp.printed('ana'), 'work apa 1, first apa 1', 'a later change does not reach the submitted work');
SELECT is(pg_temp.printed('dora'), 'work ieee now', 'the work of another student has its own row, and nothing of Ana''s');

-- 3. A returned submission stays in no package; the next one has its own style and version.
SELECT pg_temp.return_work('ana', 'vesna');
SELECT is(pg_temp.printed('ana'), 'work ieee now', 'returned: the style of now again');
SELECT set_config('app.print_version', '7', true);
SELECT pg_temp.submit('ana', 2, '3 hours');
SELECT pg_temp.style('fak_a', 'iva', '"ieee"', '"vancouver"', '2 hours');
SELECT is(pg_temp.printed('ana'), 'work ieee 7, later ieee 7', 'the second submission has the style and the version of its own moment');
SELECT set_config('app.print_version', 'x', true);
SELECT pg_temp.submit('dora', 1, '1 hour');
SELECT is(pg_temp.printed('dora'), 'work vancouver 0, later vancouver 0', 'a submission without a readable version says 0, not the version of now');

-- 4. The rows are those of the other reads of the package, once each.
SELECT is(pg_temp.ask_as('ductus_worker', 'anon', format($q$
    SELECT (SELECT string_agg(document_id, ',' ORDER BY document_id) FROM app.worker_own_student_data_export_works(%1$L))
         = (SELECT string_agg(document_id, ',' ORDER BY document_id) FROM app.worker_own_student_data_export_citation_styles(%1$L)
             WHERE submission_id IS NULL)
       AND (SELECT string_agg(submission_id || document_id, ',' ORDER BY submission_id)
              FROM app.worker_own_student_data_export_submission_documents(%1$L))
         = (SELECT string_agg(submission_id || document_id, ',' ORDER BY submission_id)
              FROM app.worker_own_student_data_export_citation_styles(%1$L) WHERE submission_id IS NOT NULL) $q$, e.id)),
  'true', e.who || ': the works and submissions of the package, once each')
  FROM export e WHERE e.who <> 'tomo' ORDER BY e.who;

-- 5. Only an approved own export, and only the worker.
SELECT is(pg_temp.ask_as('ductus_worker', 'anon',
    format('SELECT count(*)::text FROM app.worker_own_student_data_export_citation_styles(%L)', x.id)), '0', x.what || ' gives nothing')
  FROM (VALUES (gen_random_uuid(), 'an unknown export'), (NULL::uuid, 'no export')) AS x (id, what);
SELECT is(pg_temp.ask_as(r.role, 'ana',
    format('SELECT count(*)::text FROM app.%s(%L)', f.fn, (SELECT id FROM export WHERE who = 'ana'))), r.result || CASE
      WHEN r.result LIKE '%function ' THEN f.fn ELSE '' END, r.role || ' does not call ' || f.fn)
  FROM (VALUES ('ductus_app', '42501: permission denied for function '), ('ductus_retention', '42501: permission denied for function '),
               ('ductus_auth', '42501: permission denied for schema app')) AS r (role, result)
 CROSS JOIN (VALUES ('worker_own_student_data_export_citation_styles'), ('own_student_data_export_printed')) AS f (fn);
SELECT is(pg_temp.ask_as('ductus_worker', 'anon',
    format('SELECT count(*)::text FROM app.own_student_data_export_printed(%L)', (SELECT id FROM export WHERE who = 'ana'))),
  '42501: permission denied for function own_student_data_export_printed', 'nor does the worker call the inner read');
SELECT isnt(pg_temp.ask_as('ductus_worker', 'anon',
    format('SELECT app.worker_mark_own_student_data_export_ready(%L)::text', (SELECT id FROM export WHERE who = 'ana'))), NULL, 'Ana''s export is ready');
SELECT is(pg_temp.printed('ana'), '-', 'once ready it gives nothing');
-- The registry office's export of the same person, approved.
UPDATE app.student_data_export SET status = 'downloaded', downloaded_at = now(), token_hash = NULL, self_token_hash = NULL
 WHERE id = (SELECT id FROM export WHERE who = 'ana');
UPDATE export SET id = gen_random_uuid() WHERE who = 'ana';
INSERT INTO app.student_data_export (id, institution_id, student_id, status, requested_by, identity_check_ref,
                                     approved_by, approved_at, job_ref)
SELECT e.id, pg_temp.id('fak_a'), pg_temp.id('ana'), 'approved', pg_temp.id('vesna'), 'osobna iskaznica · Provjera 1/2026',
       pg_temp.id('iva'), now(), 'Posao 1/2026' FROM export e WHERE e.who = 'ana';
SELECT is(pg_temp.printed('ana'), '-', 'an export the registry office asked for gives nothing');

SELECT * FROM finish();
ROLLBACK;
