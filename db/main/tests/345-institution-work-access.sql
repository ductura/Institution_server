-- NF-A-TRAG-PRISTUPA-SRV (orchestrator 6. 12. 2026., Ductus#2071): the
-- administrator's audit trail of the openings of works
-- (20261223040000_institution_work_access.sql). Only a confirmed
-- administrator reads it, only rows of the own institution; another
-- institution's work or person is the same 404 as an unknown one; the peer
-- reviewer stays anonymous; nothing counts visits; nothing is written.
-- Every person, course, work and name is invented (fixtures/institution.inc).
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/institution.inc
SELECT no_plan();

-- 1. Catalogue: a definer owned by the identity role, executed only by the web role.
SELECT is(
  (SELECT p.prosecdef::text || ' ' || p.proowner::regrole::text || ' ' || array_to_string(p.proconfig, ',')
     FROM pg_proc p
    WHERE p.oid = 'app.institution_work_access(text,uuid,timestamptz,timestamptz,integer,integer)'::regprocedure),
  'true ductus_identity search_path=""', 'a SECURITY DEFINER of the identity role with an empty search_path');
SELECT is_empty(
  $$ SELECT r.rolname || ' may execute'
       FROM (SELECT rolname::text FROM pg_roles
              WHERE rolname LIKE 'ductus\_%' AND NOT rolcanlogin AND rolname NOT IN ('ductus_app', 'ductus_identity')
             UNION ALL SELECT 'public') AS r
      WHERE has_function_privilege(r.rolname,
              'app.institution_work_access(text,uuid,timestamptz,timestamptz,integer,integer)', 'EXECUTE') $$,
  'only ductus_app and the owner execute the trail');
SELECT ok(has_function_privilege('ductus_app',
    'app.institution_work_access(text,uuid,timestamptz,timestamptz,integer,integer)', 'EXECUTE'),
  'the web role executes it');
SELECT ok(NOT has_schema_privilege('ductus_identity', 'app', 'CREATE'), 'after the migration the owner keeps no CREATE on app');
SELECT is(pg_get_function_result('app.institution_work_access(text,uuid,timestamptz,timestamptz,integer,integer)'::regprocedure),
  'TABLE(entry_id uuid, opened_at timestamp with time zone, surface text, reader_role text, reader_id uuid,'
  ' reader_given_name text, reader_family_name text, document_id text, assignment_title text,'
  ' owner_given_name text, owner_family_name text, course_id uuid, course_name text, academic_year text)',
  'the columns: who, which work, when; no content, no count, no duration');

-- 2. Two works of fak-a and one of fak-b (only the documents a filter names need a row).
SET CONSTRAINTS evidence.evidence_document_current_revision_fkey,
                evidence.document_revision_document_id_institution_id_principal_id_fkey DEFERRED;
SET LOCAL ROLE ductus_evidence;
INSERT INTO evidence.project (id, institution_id, assignment_id, principal_id)
VALUES ('project-doc-ana-z1', pg_temp.id('fak_a'), pg_temp.id('z1'), pg_temp.id('ana')),
       ('project-doc-dora-z1', pg_temp.id('fak_a'), pg_temp.id('z1'), pg_temp.id('dora')),
       ('project-doc-tomo-z3', pg_temp.id('fak_b'), pg_temp.id('z3'), pg_temp.id('tomo'));
INSERT INTO evidence.document (id, institution_id, project_id, principal_id, current_content_hash)
SELECT d.id, d.inst, 'project-' || d.id, d.owner, encode(sha256(convert_to('Izmišljeni odlomak.', 'UTF8')), 'hex')
FROM (VALUES ('doc-ana-z1', pg_temp.id('fak_a'), pg_temp.id('ana')),
             ('doc-dora-z1', pg_temp.id('fak_a'), pg_temp.id('dora')),
             ('doc-tomo-z3', pg_temp.id('fak_b'), pg_temp.id('tomo'))) AS d (id, inst, owner);
INSERT INTO evidence.document_revision (document_id, institution_id, revision, principal_id, content_hash)
SELECT d.id, d.institution_id, 0, d.principal_id, d.current_content_hash FROM evidence.document d
 WHERE d.id IN ('doc-ana-z1', 'doc-dora-z1', 'doc-tomo-z3');
RESET ROLE;
SET CONSTRAINTS evidence.evidence_document_current_revision_fkey,
                evidence.document_revision_document_id_institution_id_principal_id_fkey IMMEDIATE;

-- Invented names, as the provider would release them at login. Boris has none.
INSERT INTO identity.person_name (user_id, institution_id, given_name, family_name)
SELECT p.id, p.institution_id, n.given_name, n.family_name
FROM (VALUES ('vesna', 'Vesna', 'Nastavnić'), ('ana', 'Ana', 'Studentić'), ('dora', 'Dora', 'Recenzić'),
             ('petra', 'Petra', 'Drugić'), ('tomo', 'Tomo', 'Drugić')) AS n (name, given_name, family_name)
JOIN person p USING (name);

-- The openings, as the read functions would have written them (written here directly by the test's superuser).
INSERT INTO audit.access_log (institution_id, document_id, assignment_id, owner_id, reader_id, reader_role, surface, opened_at)
SELECT pg_temp.id(r.inst), r.doc, pg_temp.id(r.z), pg_temp.id(r.owner), pg_temp.id(r.reader), r.role, r.surface, r.at::timestamptz
FROM (VALUES
  ('fak_a', 'doc-ana-z1', 'z1', 'ana', 'vesna', 'teacher', 'live_view', '2026-12-01 10:05:00+00'),
  ('fak_a', 'doc-ana-z1', 'z1', 'ana', 'vesna', 'teacher', 'replay', '2026-12-02 09:00:00+00'),
  ('fak_a', 'doc-dora-z1', 'z1', 'dora', 'vesna', 'teacher', 'submitted_text', '2026-12-03 08:10:00+00'),
  ('fak_a', 'doc-ana-z1', 'z1', 'ana', 'dora', 'peer_reviewer', 'live_view', '2026-12-04 07:15:00+00'),
  ('fak_b', 'doc-tomo-z3', 'z3', 'tomo', 'petra', 'teacher', 'live_view', '2026-12-01 11:00:00+00')
) AS r (inst, doc, z, owner, reader, role, surface, at);
INSERT INTO ref VALUES ('rows_before', (SELECT count(*)::text FROM audit.access_log));

-- One row as a line: when, the role, who (or -), the work, its owner, the course.
CREATE FUNCTION pg_temp.trail(p_actor text, p_args text) RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format($q$
    SELECT coalesce(string_agg(to_char(opened_at AT TIME ZONE 'UTC', 'MM-DD HH24:MI') || ' ' || reader_role || ' '
                               || surface || ' ' || coalesce(reader_given_name || ' ' || reader_family_name, '-')
                               || ' ' || document_id || ' ' || coalesce(owner_given_name, '-'),
                               ' | ' ORDER BY opened_at DESC, entry_id DESC), '')
      FROM app.institution_work_access(%s) $q$, p_args))
$$;

-- 3. The administrator of fak-a reads the own institution, newest first.
SELECT is(pg_temp.trail('iva', 'NULL, NULL, NULL, NULL, 50, 0'),
  '12-04 07:15 peer_reviewer live_view - doc-ana-z1 Ana'
  ' | 12-03 08:10 teacher submitted_text Vesna Nastavnić doc-dora-z1 Dora'
  ' | 12-02 09:00 teacher replay Vesna Nastavnić doc-ana-z1 Ana'
  ' | 12-01 10:05 teacher live_view Vesna Nastavnić doc-ana-z1 Ana',
  'Iva reads every opening of fak-a, and none of fak-b');
SELECT is(pg_temp.ask('iva', $$ SELECT string_agg(DISTINCT course_name || ' ' || academic_year || ' ' || assignment_title
                                                  || ' ' || (course_id = {k1})::text, ',')
                                 FROM app.institution_work_access(NULL, NULL, NULL, NULL, 50, 0) $$),
  (SELECT c.name || ' ' || c.academic_year || ' ' || v.title || ' true'
     FROM institution.course c JOIN institution.assignment a ON a.course_id = c.id
     JOIN institution.assignment_version v ON v.assignment_id = a.id AND v.version_no = a.current_version
    WHERE a.id = pg_temp.id('z1')),
  'each row names the course and the current title of the assignment');
SELECT is(pg_temp.ask('iva', $$ SELECT count(*)::text FROM app.institution_work_access(NULL, NULL, NULL, NULL, 50, 0)
                                 WHERE reader_role = 'peer_reviewer'
                                   AND (reader_id IS NOT NULL OR reader_given_name IS NOT NULL OR reader_family_name IS NOT NULL) $$),
  '0', 'the peer reviewer is never named nor identified');
SELECT is(pg_temp.ask('iva', $$ SELECT string_agg(DISTINCT reader_id::text, ',')
                                 FROM app.institution_work_access(NULL, NULL, NULL, NULL, 50, 0) $$),
  pg_temp.id('vesna')::text, 'a staff reader is identified by id, so the trail can be filtered by that person');
SELECT is(pg_temp.trail('lea', 'NULL, NULL, NULL, NULL, 50, 0'),
  '12-01 11:00 teacher live_view Petra Drugić doc-tomo-z3 Tomo', 'Lea reads only fak-b');

-- 4. Filters: a work, a person, a period.
SELECT is(pg_temp.trail('iva', $$ 'doc-ana-z1', NULL, NULL, NULL, 50, 0 $$),
  '12-04 07:15 peer_reviewer live_view - doc-ana-z1 Ana'
  ' | 12-02 09:00 teacher replay Vesna Nastavnić doc-ana-z1 Ana'
  ' | 12-01 10:05 teacher live_view Vesna Nastavnić doc-ana-z1 Ana', 'by work: only Ana''s work');
SELECT is(pg_temp.trail('iva', $$ NULL, {vesna}, NULL, NULL, 50, 0 $$),
  '12-03 08:10 teacher submitted_text Vesna Nastavnić doc-dora-z1 Dora'
  ' | 12-02 09:00 teacher replay Vesna Nastavnić doc-ana-z1 Ana'
  ' | 12-01 10:05 teacher live_view Vesna Nastavnić doc-ana-z1 Ana', 'by person: only Vesna''s openings');
SELECT is(pg_temp.trail('iva', $$ NULL, {dora}, NULL, NULL, 50, 0 $$), '',
  'by person: a peer review opening never matches its reviewer');
SELECT is(pg_temp.trail('iva', $$ NULL, {boris}, NULL, NULL, 50, 0 $$), '',
  'by person: an account of the institution who opened nothing reads an empty page');
SELECT is(pg_temp.trail('iva', $$ 'doc-dora-z1', {vesna}, '2026-12-03 08:10:00+00', '2026-12-03 08:15:00+00', 50, 0 $$),
  '12-03 08:10 teacher submitted_text Vesna Nastavnić doc-dora-z1 Dora', 'work, person and period together; from inclusive');
SELECT is(pg_temp.trail('iva', $$ NULL, NULL, '2026-12-02 00:00:00+00', '2026-12-03 08:10:00+00', 50, 0 $$),
  '12-02 09:00 teacher replay Vesna Nastavnić doc-ana-z1 Ana', 'by period: to is exclusive');

-- 5. Pages: rows only, and the next page is asked for by its offset.
SELECT is(pg_temp.ask('iva', $$ SELECT string_agg(to_char(opened_at AT TIME ZONE 'UTC', 'DD'), ',' ORDER BY opened_at DESC)
                                 FROM app.institution_work_access(NULL, NULL, NULL, NULL, 3, 0) $$), '04,03,02', 'page 1 of 3');
SELECT is(pg_temp.ask('iva', $$ SELECT string_agg(to_char(opened_at AT TIME ZONE 'UTC', 'DD'), ',' ORDER BY opened_at DESC)
                                 FROM app.institution_work_access(NULL, NULL, NULL, NULL, 3, 3) $$), '01', 'page 2 of 3');
SELECT is(pg_temp.ask('iva', $$ SELECT count(*)::text FROM app.institution_work_access(NULL, NULL, NULL, NULL, 3, 6) $$),
  '0', 'past the last page: no row, no error');

-- 6. Another institution's and an unknown work or person are the same 404; bad input is 422 first.
SELECT is(pg_temp.ask('iva', c.q), c.result, c.what)
FROM (VALUES
  ($$ SELECT count(*)::text FROM app.institution_work_access('doc-tomo-z3', NULL, NULL, NULL, 50, 0) $$, 'ZD404: not found', 'a work of fak-b'),
  ($$ SELECT count(*)::text FROM app.institution_work_access('doc-nepostojeci', NULL, NULL, NULL, 50, 0) $$, 'ZD404: not found', 'an unknown work'),
  ($$ SELECT count(*)::text FROM app.institution_work_access(' doc-ana-z1', NULL, NULL, NULL, 50, 0) $$, 'ZD404: not found', 'a malformed work id'),
  ($$ SELECT count(*)::text FROM app.institution_work_access(NULL, {petra}, NULL, NULL, 50, 0) $$, 'ZD404: not found', 'a person of fak-b'),
  ($$ SELECT count(*)::text FROM app.institution_work_access(NULL, {nobody}, NULL, NULL, 50, 0) $$, 'ZD404: not found', 'an unknown person'),
  ($$ SELECT count(*)::text FROM app.institution_work_access('doc-tomo-z3', NULL, NULL, NULL, 0, 0) $$, 'ZD422: invalid input', 'a limit of 0, before the work is looked at'),
  ($$ SELECT count(*)::text FROM app.institution_work_access(NULL, NULL, NULL, NULL, 102, 0) $$, 'ZD422: invalid input', 'a limit above 101'),
  ($$ SELECT count(*)::text FROM app.institution_work_access(NULL, NULL, NULL, NULL, 50, -1) $$, 'ZD422: invalid input', 'a negative offset'),
  ($$ SELECT count(*)::text FROM app.institution_work_access(NULL, NULL, NULL, NULL, NULL, 0) $$, 'ZD422: invalid input', 'no limit'),
  ($$ SELECT count(*)::text FROM app.institution_work_access(NULL, NULL, '2026-12-03', '2026-12-03', 50, 0) $$, 'ZD422: invalid input', 'from not before to')
) AS c (q, result, what);
SELECT is(pg_temp.ask('lea', $$ SELECT count(*)::text FROM app.institution_work_access('doc-ana-z1', NULL, NULL, NULL, 50, 0) $$),
  'ZD404: not found', 'Lea cannot reach a work of fak-a either');

-- 7. Nobody but a confirmed administrator; no session is 401.
SELECT is(pg_temp.ask(c.actor, $$ SELECT count(*)::text FROM app.institution_work_access(NULL, NULL, NULL, NULL, 50, 0) $$),
  c.result, format('%s reads the trail: %s', c.actor, c.result))
FROM (VALUES
  ('vesna', 'ZD403: forbidden'), ('marko', 'ZD403: forbidden'), ('ana', 'ZD403: forbidden'), ('dora', 'ZD403: forbidden'),
  ('boris', 'ZD403: forbidden'), ('nina', 'ZD403: forbidden'), ('petra', 'ZD403: forbidden'), ('tomo', 'ZD403: forbidden'),
  ('closed', 'ZD401: not authenticated'), ('anon', 'ZD401: not authenticated'), ('unknown', 'ZD401: not authenticated')
) AS c (actor, result);
SELECT is(pg_temp.ask('vesna', $$ SELECT count(*)::text FROM app.institution_work_access('doc-tomo-z3', NULL, NULL, NULL, 0, 0) $$),
  'ZD403: forbidden', 'a teacher is refused before the input or the filters say anything');
UPDATE institution.institution_role SET revoked_at = now() WHERE user_id = pg_temp.id('iva') AND role = 'admin';
SELECT is(pg_temp.ask('iva', $$ SELECT count(*)::text FROM app.institution_work_access(NULL, NULL, NULL, NULL, 50, 0) $$),
  'ZD403: forbidden', 'a revoked administrator no longer reads it');
UPDATE institution.institution_role SET revoked_at = NULL WHERE user_id = pg_temp.id('iva') AND role = 'admin';

-- 8. Reading the trail opens no work: nothing is written.
SELECT is((SELECT count(*)::text FROM audit.access_log), (SELECT val FROM ref WHERE name = 'rows_before'),
  'no read of the trail wrote a row of the access log');

SELECT * FROM finish();
ROLLBACK;
