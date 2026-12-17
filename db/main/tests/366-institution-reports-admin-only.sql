-- SRV-IZVJESCA-CSV-SAMO-ADMIN (owner 13. 12. 2026.: the CSV reports of an
-- institution are for the administrator alone). The access matrix of every
-- report and export of the institution: app.institution_report_activity,
-- app.institution_report_totals, app.institution_report_mentor_workload
-- (institution.reports-export.get) and app.read_thesis_report
-- (institution.thesis-report.get and institution.thesis-report-csv.get), and
-- app.read_thesis_report_filtered (institution.thesis-report-filtered.get,
-- institution.thesis-report-filtered-csv.get and
-- institution.thesis-report-totals-csv.get, SRV-IZVJESCA-USTANOVE-DODATAK).
-- Only a confirmed, not revoked administrator reads, and only the own
-- institution, which comes from the session; a teacher, a mentor, a student,
-- an account with a role nobody confirmed, an unconfirmed administrator and a
-- revoked one are ZD403 whatever they ask; no session is ZD401. The counts
-- are in 250-thesis-report.sql and 362-institution-reports-csv.sql.
-- Personas of fixtures/institution.inc and fixtures/mentorship.inc: Iva
-- administrator of fak-a; Vesna teacher of K1 who mentored Dora; Marko
-- teacher of K2 who mentors Ana; Ana, Dora and Boris students; Nina mentors
-- Boris with a teacher role nobody confirmed; Lea administrator of fak-b;
-- Petra teacher and Tomo student of fak-b. Everything is invented.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
SET CONSTRAINTS institution.assignment_current_version_institution_fkey DEFERRED;
\ir fixtures/mentorship.inc
SET CONSTRAINTS institution.assignment_current_version_institution_fkey IMMEDIATE;
SELECT no_plan();

CREATE TEMP TABLE report_call (name text PRIMARY KEY, call text NOT NULL);
INSERT INTO report_call VALUES
  ('activity', 'app.institution_report_activity(NULL, NULL)'),
  ('totals', 'app.institution_report_totals(NULL, NULL)'),
  ('mentor-workload', 'app.institution_report_mentor_workload(NULL)'),
  ('thesis-report', 'app.read_thesis_report(NULL)'),
  ('thesis-report-filtered', 'app.read_thesis_report_filtered(NULL, NULL, NULL)');

-- One call as the web process: ok when it answered, else "SQLSTATE: message".
CREATE FUNCTION pg_temp.reads(p_actor text, p_call text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format('SELECT ''ok'' FROM (SELECT count(*) FROM %s) x', p_call))
$$;

-- 1. Only the web role executes the four reads; nobody holds a privilege on
-- the record of the exports but its owner.
SELECT is_empty(
  $$ SELECT r.rolname || ' may execute ' || f
       FROM (SELECT rolname::text FROM pg_roles
              WHERE rolname LIKE 'ductus\_%' AND NOT rolcanlogin AND rolname NOT IN ('ductus_app', 'ductus_identity')
             UNION ALL SELECT 'public') AS r
      CROSS JOIN unnest(ARRAY['app.institution_report_activity(text,text)', 'app.institution_report_totals(text,text)',
                              'app.institution_report_mentor_workload(text)', 'app.read_thesis_report(text)',
                              'app.read_thesis_report_filtered(text,text,text)']) f
      WHERE has_function_privilege(r.rolname, f, 'EXECUTE') $$,
  'only ductus_app and the owner execute the reports of the institution'
);
SELECT is_empty(
  $$ SELECT r.rolname || ' holds ' || p || ' on the record of the exports'
       FROM (SELECT rolname::text FROM pg_roles WHERE rolname LIKE 'ductus\_%' AND rolname <> 'ductus_identity'
             UNION ALL SELECT 'public') AS r
      CROSS JOIN unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE']) p
      WHERE has_table_privilege(r.rolname, 'audit.institution_report_export', p) $$,
  'nobody but the owner holds a privilege on audit.institution_report_export'
);

-- 2. Every persona against every report.
SELECT is(pg_temp.reads(a.actor, c.call), a.result, format('%s reads the %s: %s', a.actor, c.name, a.result))
FROM (VALUES
  ('iva', 'ok'), ('lea', 'ok'),
  ('vesna', 'ZD403: forbidden'), ('marko', 'ZD403: forbidden'), ('nina', 'ZD403: forbidden'),
  ('ana', 'ZD403: forbidden'), ('dora', 'ZD403: forbidden'), ('boris', 'ZD403: forbidden'),
  ('petra', 'ZD403: forbidden'), ('tomo', 'ZD403: forbidden'),
  ('anon', 'ZD401: not authenticated'), ('closed', 'ZD401: not authenticated'),
  ('expired', 'ZD401: not authenticated'), ('unknown', 'ZD401: not authenticated')
) AS a (actor, result)
CROSS JOIN report_call c;

-- 3. A bad filter is ZD403 for anyone who is no administrator, before it is
-- judged (no answer tells such an account what exists); ZD422 or ZD404 for the
-- administrator. The week "refused" is the one the export route sends for a
-- bad query (REFUSED_REPORT_QUERY).
SELECT is(pg_temp.reads(a.actor, f.call), CASE WHEN a.actor = 'iva' THEN f.admin ELSE 'ZD403: forbidden' END,
          format('%s with %s', a.actor, f.call))
FROM (VALUES ('iva'), ('vesna'), ('marko'), ('ana'), ('nina'), ('petra')) AS a (actor)
CROSS JOIN (VALUES
  ('app.institution_report_totals(''refused'', NULL)', 'ZD422: invalid input'),
  ('app.institution_report_activity(''2999-W01'', NULL)', 'ZD422: invalid input'),
  ('app.institution_report_totals(NULL, ''master'')', 'ZD422: invalid input'),
  ('app.institution_report_mentor_workload(''all'')', 'ZD422: invalid input'),
  ('app.read_thesis_report(''2026/2028'')', 'ZD422: invalid input'),
  ('app.read_thesis_report(''1990/1991'')', 'ZD404: no such academic year'),
  -- SRV-IZVJESCA-USTANOVE-DODATAK: the week and the programme of the filtered report.
  ('app.read_thesis_report_filtered(''-'', NULL, NULL)', 'ZD422: invalid input'),
  ('app.read_thesis_report_filtered(NULL, ''2999-W01'', NULL)', 'ZD422: invalid input'),
  ('app.read_thesis_report_filtered(NULL, ''2026-W60'', NULL)', 'ZD422: invalid input'),
  ('app.read_thesis_report_filtered(NULL, ''2026-48'', NULL)', 'ZD422: invalid input'),
  ('app.read_thesis_report_filtered(NULL, NULL, ''master'')', 'ZD422: invalid input'),
  ('app.read_thesis_report_filtered(''1990/1991'', ''2026-W01'', ''graduate'')', 'ZD404: no such academic year')
) AS f (call, admin);

-- 4. A teacher with an administrator role nobody confirmed reads nothing.
INSERT INTO institution.institution_role (institution_id, user_id, role, confirmed_by, confirmed_at)
SELECT p.institution_id, p.id, 'admin', NULL, NULL FROM person p WHERE p.name = 'vesna';
SELECT is(pg_temp.reads('vesna', c.call), 'ZD403: forbidden',
          format('an unconfirmed administrator cannot read the %s', c.name))
FROM report_call c;

-- 5. A revoked administrator reads nothing from the moment of the revocation,
-- with the same live session: Lea through the operator's procedure, Iva by a
-- revocation of the row (rolled back with the test, so the check of the last
-- administrator, deferred to the commit, never runs).
SELECT ok(institution.revoke_institution_admin(pg_temp.id('lea'), 'Opoziv lea/2026'), 'the operator revokes Lea');
SET CONSTRAINTS institution.institution_role_keeps_admin DEFERRED;
UPDATE institution.institution_role SET revoked_at = now() WHERE user_id = pg_temp.id('iva') AND role = 'admin';
SELECT is(pg_temp.reads(a.actor, c.call), 'ZD403: forbidden', format('revoked %s cannot read the %s', a.actor, c.name))
FROM (VALUES ('lea'), ('iva')) AS a (actor)
CROSS JOIN report_call c;

-- 6. The record holds the six exports of the two administrators in part 2 and
-- nothing of anyone else.
SELECT is((SELECT string_agg(p.name || ' ' || e.report, ', ' ORDER BY p.name, e.report)
             FROM audit.institution_report_export e JOIN person p ON p.id = e.exported_by),
  'iva activity, iva mentor-workload, iva totals, lea activity, lea mentor-workload, lea totals',
  'only the administrators'' own exports are recorded, each for the own institution');
SELECT is((SELECT count(*)::int FROM audit.institution_report_export e JOIN person p ON p.id = e.exported_by
            WHERE e.institution_id <> p.institution_id), 0, 'no export is recorded for another institution');

SELECT * FROM finish();
ROLLBACK;
