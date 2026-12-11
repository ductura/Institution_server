-- NF-S-REPOZITORIJ-SRV: the owner test of the repository package
-- (server/database/repository-package). The route reads in the transaction of
-- the student: the work and its assignment under the web role's RLS joined with
-- app.work_document_in_assignment. Only the student who writes the work gets a
-- row; her mentor, the teacher of a course, the administrator, another student
-- and a closed or missing session get none, so the route reads 404 or 401 (C-23).
-- No new table or RPC: nothing for the access matrix. Personas of mentorship.inc,
-- all invented: Ana writes zm1 under her mentor Marko; Dora is another student.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
SET CONSTRAINTS institution.assignment_current_version_institution_fkey DEFERRED;
\ir fixtures/mentorship.inc
SET CONSTRAINTS institution.assignment_current_version_institution_fkey IMMEDIATE;
SELECT no_plan();

CREATE FUNCTION pg_temp.mdoc() RETURNS text LANGUAGE sql STABLE AS $$
  SELECT d.id FROM evidence.document d JOIN evidence.project p ON p.id = d.project_id
   WHERE p.principal_id = pg_temp.id('ana') AND p.assignment_id = pg_temp.id('zm1')
$$;
SELECT is(substr(pg_temp.ask('ana', format('SELECT outcome FROM app.open_student_work(%L::uuid)', pg_temp.id('zm1'))), 1, 8),
  'opened', 'Ana opens her mentored work');

-- The statement of the adapter (OWNER), with the document as its only parameter.
CREATE FUNCTION pg_temp.owner_rows(p_actor text, p_document text) RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format($q$SELECT count(*)::text || ':' || coalesce(max(v.title), '-')
    FROM app.my_account() me
    CROSS JOIN evidence.document d
    JOIN evidence.project p
      ON p.id = d.project_id AND p.institution_id = d.institution_id AND p.principal_id = d.principal_id
    JOIN institution.assignment a ON a.id = p.assignment_id
    JOIN institution.assignment_version v ON v.assignment_id = a.id AND v.version_no = a.current_version
   WHERE d.id = %L
     AND d.principal_id = (SELECT app.current_user_id())
     AND d.institution_id = (SELECT app.current_institution_id())
     AND app.work_document_in_assignment(d.id, a.id)$q$, p_document))
$$;

SELECT matches(pg_temp.owner_rows('ana', pg_temp.mdoc()), '^1:.+', 'Ana, who writes the work, gets one row with its title');
SELECT is(pg_temp.owner_rows(a, pg_temp.mdoc()), '0:-', a || ' gets no row for Ana''s work')
  FROM unnest(ARRAY['marko', 'vesna', 'iva', 'dora']) AS a;
SELECT is(pg_temp.owner_rows('ana', 'doc-nema'), '0:-', 'a missing document gives no row');
-- A session that is not open gives no row either (app.my_account() has no actor), not an
-- error: that is why the adapter reads the stage first, which raises ZD401 (below).
SELECT is(pg_temp.owner_rows(a, pg_temp.mdoc()), '0:-', a || ' is not signed in and gets no row')
  FROM unnest(ARRAY['anon', 'expired', 'closed']) AS a;

-- The kind of thesis and the mentor come from the student's own mentored list (no new RPC).
CREATE FUNCTION pg_temp.mentored(p_actor text) RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format($q$SELECT coalesce(max(x.work_type || ':' || (x.mentor_id = %L::uuid)), 'none')
    FROM institution.student_mentored_assignments() x WHERE x.assignment_id = %L::uuid$q$,
    pg_temp.id('marko'), pg_temp.id('zm1')))
$$;
SELECT is(pg_temp.mentored('ana'), 'master_thesis:true', 'Ana reads the kind of her thesis and that Marko is her mentor');
SELECT is(pg_temp.mentored('dora'), 'none', 'Dora reads nothing of Ana''s mentorship');

-- The stage read comes first in the adapter: it refuses a session that is not the
-- work's (ZD404) before the owner test, and a closed session (ZD401).
SELECT is(pg_temp.ask('dora', format('SELECT stage FROM app.read_work_thesis_stage(%L)', pg_temp.mdoc())),
  'ZD404: not found', 'Dora reads no stage of Ana''s work');
SELECT is(pg_temp.ask('anon', format('SELECT stage FROM app.read_work_thesis_stage(%L)', pg_temp.mdoc())),
  'ZD401: not authenticated', 'a missing session reads no stage');
SELECT is(pg_temp.ask('ana', format('SELECT stage FROM app.read_work_thesis_stage(%L)', pg_temp.mdoc())),
  'none', 'Ana reads the stage none before the mentor sets one');

SELECT * FROM finish();
ROLLBACK;
