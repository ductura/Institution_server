-- NF-N-IZVOZ-SRV (20261221830000): the teacher's export of the submission
-- state of one assignment or of a course. Only a teacher of the course reads
-- it; an existing assignment or course of the institution without that
-- relation is 'forbidden' (another teacher, the administrator, a student),
-- an unknown one or another institution's is 'not_found'. A practice
-- assignment is never exported. Every export leaves one append-only row in
-- audit.status_export_event, a refusal none. All people are the invented
-- ones of the shared fixture.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/institution.inc
SELECT no_plan();

-- Names of the invented students, a practice assignment of K1, a work of
-- Dora on Z1, an extension for Ana and three revision requests.
INSERT INTO identity.person_name (user_id, institution_id, given_name, family_name)
SELECT pg_temp.id(v.who), pg_temp.id('fak_a'), v.given, v.family
  FROM (VALUES ('ana', 'Ana', 'Šimić'), ('dora', 'Dora', 'Tomić')) AS v (who, given, family);
INSERT INTO ref VALUES ('vjezba', '00000000-0000-4000-8000-000000328a01'),
                       ('nepoznat', '00000000-0000-4000-8000-000000328a99');
INSERT INTO institution.assignment (id, course_id, institution_id, current_version, created_by, is_practice)
SELECT pg_temp.id('vjezba'), c.id, c.institution_id, 1, pg_temp.id('vesna'), true
  FROM institution.course c WHERE c.id = pg_temp.id('k1');
INSERT INTO institution.assignment_version (
  assignment_id, version_no, title, instructions, work_type, opens_at, due_at, ai_policy, ai_purposes,
  evidence_profile, import_allowed, created_by
) VALUES (pg_temp.id('vjezba'), 1, 'Izmišljena vježba', 'Upute za izmišljenu vježbu.', 'essay', now(),
          now() + interval '30 days', 'partially_allowed', '{}', 'basic', true, pg_temp.id('vesna'));

SET CONSTRAINTS evidence.evidence_document_current_revision_fkey,
                evidence.document_revision_document_id_institution_id_principal_id_fkey DEFERRED;
SET LOCAL ROLE ductus_evidence;
INSERT INTO evidence.project (id, institution_id, assignment_id, principal_id)
VALUES ('project-doc-dora-z1', pg_temp.id('fak_a'), pg_temp.id('z1'), pg_temp.id('dora'));
INSERT INTO evidence.document (id, institution_id, project_id, principal_id, current_content_hash)
VALUES ('doc-dora-z1', pg_temp.id('fak_a'), 'project-doc-dora-z1', pg_temp.id('dora'),
        encode(sha256(convert_to('Prvi odlomak.', 'UTF8')), 'hex'));
INSERT INTO evidence.document_revision (document_id, institution_id, revision, principal_id, content_hash)
VALUES ('doc-dora-z1', pg_temp.id('fak_a'), 0, pg_temp.id('dora'), encode(sha256(convert_to('Prvi odlomak.', 'UTF8')), 'hex'));
RESET ROLE;

INSERT INTO institution.deadline_extension (institution_id, assignment_id, student_id, previous_due_at, due_at,
                                            reason_id, created_by)
VALUES (pg_temp.id('fak_a'), pg_temp.id('z1'), pg_temp.id('ana'),
        (SELECT v.due_at FROM institution.assignment a
           JOIN institution.assignment_version v ON v.assignment_id = a.id AND v.version_no = a.current_version
          WHERE a.id = pg_temp.id('z1')),
        timestamptz '2030-01-15 12:00:00+00', 'justified', pg_temp.id('vesna'));

CREATE SEQUENCE pg_temp.seq START 9007199254740300;
INSERT INTO collaboration.revision_request
  (institution_id, assignment_id, owner_id, document_id, anchor, state, version, row_seq, created_by)
SELECT a.institution_id, a.id, pg_temp.id(v.owner), v.doc,
       '{"nodeId":"0f0e0d0c-0b0a-4000-8000-000000000001","quote":"prvi odlomak","prefix":"","suffix":" teksta","startHint":0,"endHint":12}',
       v.state, 1, nextval('pg_temp.seq'), pg_temp.id('vesna')
  FROM (VALUES ('ana', 'doc-a', 'open'), ('ana', 'doc-a', 'accepted'), ('dora', 'doc-dora-z1', 'withdrawn'))
       AS v (owner, doc, state)
  JOIN institution.assignment a ON a.id = pg_temp.id('z1');

-- "outcome" of the first row of an export, or the error.
CREATE FUNCTION pg_temp.assignment_outcome(p_actor text, p_assignment text, p_format text DEFAULT 'csv')
RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    $q$ SELECT string_agg(DISTINCT outcome, ',') FROM app.assignment_status_export(%s, %s) $q$,
    p_assignment, CASE WHEN p_format = 'NULL' THEN 'NULL' ELSE quote_literal(p_format) END))
$$;
CREATE FUNCTION pg_temp.course_outcome(p_actor text, p_course text, p_format text DEFAULT 'csv')
RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    $q$ SELECT string_agg(DISTINCT outcome, ',') FROM app.course_status_export(%s, %s) $q$,
    p_course, CASE WHEN p_format = 'NULL' THEN 'NULL' ELSE quote_literal(p_format) END))
$$;
CREATE FUNCTION pg_temp.events() RETURNS text LANGUAGE sql AS $$
  SELECT coalesce(string_agg(
           coalesce((SELECT r.name FROM ref r WHERE r.val = e.actor_id::text), '?') || '|' ||
           coalesce((SELECT r.name FROM ref r WHERE r.val = e.assignment_id::text), 'course') || '|' ||
           e.format || '|' || e.row_count, ',' ORDER BY e.occurred_at, e.row_count, e.format), 'none')
    FROM audit.status_export_event e
$$;

-- 1. Catalogue.
SELECT ok(c.relrowsecurity AND c.relforcerowsecurity AND c.relowner = 'ductus_identity'::regrole
    AND NOT EXISTS (
      SELECT 1 FROM pg_roles r WHERE r.rolname LIKE 'ductus\_%' AND NOT r.rolcanlogin AND r.rolname <> 'ductus_identity'
        AND has_table_privilege(r.oid, c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE'))
    AND NOT has_table_privilege('public', c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE'),
  'audit.status_export_event has forced RLS, the identity owner and no privilege for another role')
  FROM pg_class c WHERE c.oid = 'audit.status_export_event'::regclass;
SELECT is_empty(
  $$ SELECT r.rolname || ' may execute ' || f
     FROM (SELECT rolname::text FROM pg_roles
           WHERE rolname LIKE 'ductus\_%' AND NOT rolcanlogin AND rolname NOT IN ('ductus_app', 'ductus_identity')
           UNION ALL SELECT 'public') AS r
     CROSS JOIN unnest(ARRAY['app.assignment_status_export(uuid,text)', 'app.course_status_export(uuid,text)',
                             'app.status_export_rows(uuid)']) f
     WHERE has_function_privilege(r.rolname, f, 'EXECUTE') $$,
  'only the application may call the exports');
SELECT ok(NOT has_function_privilege('ductus_app', 'app.status_export_rows(uuid)', 'EXECUTE'),
  'the application does not call the rows without the check');
SELECT is(
  (SELECT string_agg(p.proname || ':' || p.prosecdef || ':' || p.provolatile::text || ':' || pg_get_userbyid(p.proowner), ','
                     ORDER BY p.proname)
     FROM pg_proc p WHERE p.oid IN ('app.assignment_status_export(uuid,text)'::regprocedure,
                                    'app.course_status_export(uuid,text)'::regprocedure)),
  'assignment_status_export:true:v:ductus_identity,course_status_export:true:v:ductus_identity',
  'both exports are SECURITY DEFINER functions of the identity role');

-- 2. Who may export one assignment. Refusals write nothing.
SELECT is(pg_temp.assignment_outcome(c.actor, '{z1}'), c.result,
          format('assignment export of Z1 for %s: %s', c.actor, c.result))
FROM (VALUES ('vesna', 'ok'), ('marko', 'forbidden'), ('iva', 'forbidden'), ('ana', 'forbidden'),
             ('dora', 'forbidden'), ('boris', 'forbidden'), ('nina', 'forbidden'),
             ('petra', 'not_found'), ('tomo', 'not_found'), ('lea', 'not_found'),
             ('anon', 'ZD401: not authenticated')) AS c (actor, result);
SELECT is(pg_temp.events(), 'vesna|z1|csv|2', 'only the allowed export left a trail row, with its row count');
SELECT is(pg_temp.assignment_outcome('vesna', '{nepoznat}'), 'not_found', 'an unknown assignment is not_found');
SELECT is(pg_temp.assignment_outcome('vesna', 'NULL'), 'not_found', 'a null assignment is not_found');
SELECT is(pg_temp.assignment_outcome('vesna', '{z3}'), 'not_found', 'another institution''s assignment is not_found');
SELECT is(pg_temp.assignment_outcome('petra', '{z1}'), 'not_found', 'Z1 is not_found for a teacher of fak-b');
SELECT is(pg_temp.assignment_outcome('petra', '{z3}', 'xlsx'), 'ok', 'Petra exports her own Z3');
SELECT is(pg_temp.assignment_outcome('vesna', '{z1}', 'pdf'), 'ZD422: invalid input', 'another format is refused');
SELECT is(pg_temp.assignment_outcome('vesna', '{z1}', 'NULL'), 'ZD422: invalid input', 'a null format is refused');
SELECT is(pg_temp.assignment_outcome('vesna', '{z1}', 'CSV'), 'ZD422: invalid input', 'the format is lowercase');
SELECT is(pg_temp.assignment_outcome('anon', '{z1}', 'pdf'), 'ZD401: not authenticated',
  'without a session the format is not looked at');

-- 3. A practice assignment is never exported; the relation is still asked first.
SELECT is(pg_temp.assignment_outcome('vesna', '{vjezba}'), 'not_found', 'the teacher reads the practice assignment as not_found');
SELECT is(pg_temp.assignment_outcome('marko', '{vjezba}'), 'forbidden', 'another teacher is still forbidden on it');

-- 4. The rows of Z1 for Vesna: Ana with no work, the extension and two
-- revision requests; Dora with a work and only a withdrawn request.
SELECT is(pg_temp.ask('vesna', $$
  SELECT string_agg(concat_ws('|', given_name, family_name, work_state, coalesce(submitted_minute::text, '-'),
                              coalesce(after_deadline::text, '-'), coalesce(extended_due_at::text, '-'), revision_count),
                    ',')
    FROM app.assignment_status_export({z1}, 'xlsx') $$),
  'Ana|Šimić|not_started|-|-|2030-01-15 12:00:00+00|2,Dora|Tomić|in_progress|-|-|-|0',
  'one row per student, Šimić before Tomić (hr collation, not code points): name, state, extended deadline, revisions');
SELECT is(pg_temp.ask('vesna', $$ SELECT string_agg(family_name, ',') FROM app.course_status_export({k1}, 'csv') $$),
  'Šimić,Tomić', 'the course export is in the same Croatian order');
SELECT is(pg_temp.ask('vesna', $$ SELECT string_agg(DISTINCT student_id::text, ',')
                                    FROM app.assignment_status_export({z2}, 'csv') $$),
  NULL, 'Vesna is no teacher of Z2');
SELECT is(pg_temp.ask('marko', $$ SELECT count(*) || '|' || string_agg(outcome, ',') || '|' || count(student_id)
                                    FROM app.assignment_status_export({z2}, 'csv') $$),
  '1|ok|0', 'an assignment with no student is one ok row without a student, not a refusal');

-- 5. The whole course: Z1 only, the practice assignment left out.
SELECT is(pg_temp.course_outcome(c.actor, '{k1}'), c.result, format('course export of K1 for %s: %s', c.actor, c.result))
FROM (VALUES ('vesna', 'ok'), ('marko', 'forbidden'), ('iva', 'forbidden'), ('ana', 'forbidden'),
             ('boris', 'forbidden'), ('nina', 'forbidden'), ('petra', 'not_found'), ('lea', 'not_found'),
             ('anon', 'ZD401: not authenticated')) AS c (actor, result);
SELECT is(pg_temp.ask('vesna', $$
  SELECT string_agg(DISTINCT assignment_id::text, ',') || '|' || count(*) FROM app.course_status_export({k1}, 'csv') $$),
  '00000000-0000-4000-8000-0000000000a1|2', 'K1 exports the two students of Z1 and not the practice assignment');
SELECT is(pg_temp.ask('vesna', $$
  SELECT string_agg(DISTINCT assignment_title, ',') FROM app.course_status_export({k1}, 'csv') $$),
  (SELECT v.title FROM institution.assignment a
     JOIN institution.assignment_version v ON v.assignment_id = a.id AND v.version_no = a.current_version
    WHERE a.id = pg_temp.id('z1')),
  'the title is that of the current version');
SELECT is(pg_temp.course_outcome('vesna', '{nepoznat}'), 'not_found', 'an unknown course is not_found');
SELECT is(pg_temp.course_outcome('vesna', '{k3}'), 'not_found', 'another institution''s course is not_found');
SELECT is(pg_temp.course_outcome('vesna', '{k1}', 'docx'), 'ZD422: invalid input', 'another format is refused');
SELECT is(pg_temp.ask('marko', $$ SELECT count(*) || '|' || count(assignment_id) FROM app.course_status_export({k2}, 'csv') $$),
  '1|0', 'a course with no student is one ok row without an assignment');

-- 6. The trail: one row per allowed export, none for a refusal, never changed.
SELECT is((SELECT count(*) FROM audit.status_export_event), 9::bigint,
  'nine exports were allowed in this file, and only they left a row');
SELECT is((SELECT string_agg(e.format || '|' || e.row_count || '|' || (e.assignment_id IS NULL), ',' ORDER BY e.row_count)
             FROM audit.status_export_event e
            WHERE e.course_id = pg_temp.id('k1') AND e.assignment_id IS NULL),
  'csv|2|true,csv|2|true,csv|2|true,csv|2|true', 'each of the four course exports of K1 is one row without an assignment');
SELECT is(pg_temp.ask('vesna', $$ SELECT count(*)::text FROM audit.status_export_event $$),
  '42501: permission denied for schema audit', 'the application does not read the trail');
SELECT is(pg_temp.ask('vesna', $$ INSERT INTO audit.status_export_event (institution_id, actor_id, course_id, format, row_count)
                                   VALUES ({fak_a}, {vesna}, {k1}, 'csv', 0) RETURNING 'written' $$),
  '42501: permission denied for schema audit', 'the application does not write the trail directly');
SELECT throws_ok($$ UPDATE audit.status_export_event SET row_count = 0 $$, 'ZD403', 'append-only row', 'the trail is not updated');
SELECT throws_ok($$ DELETE FROM audit.status_export_event $$, 'ZD403', 'append-only row', 'the trail is not deleted');

SELECT * FROM finish();
ROLLBACK;
