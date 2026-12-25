-- RITAM-ROK-SRV, part C2 (20261227500000; attack plan Ductus#2084 §6 and §9): the student's click binds
-- the retention rule in force to the request, whole and for good. The numbers in brackets are those
-- of the plan; two connections are in tests/db/course-unit-submission-race.integration.test.ts.
-- Everything is invented.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
SET CONSTRAINTS institution.assignment_current_version_institution_fkey DEFERRED;
\ir fixtures/mentorship.inc
SET CONSTRAINTS institution.assignment_current_version_institution_fkey IMMEDIATE;
SELECT no_plan();

INSERT INTO institution.faculty_unit (id, name, home_org, shares_home_org) VALUES
  ('alfa-test', 'Fakultet Alfa (test)', 'zajednicka.example', true),
  ('beta-test', 'Fakultet Beta (test)', 'zajednicka.example', true),
  ('jedini-test', 'Fakultet Jedini (test)', 'druga.example', false);

CREATE FUNCTION pg_temp.put(p_unit text, p_type text, p_years integer, p_list text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask('iva', format('SELECT institution.admin_set_retention_rule(%L, %L, ''years'', %L, ''closed'', %L, ''8.1'')::text',
    p_unit, p_type, p_years, p_list)) $$;
CREATE FUNCTION pg_temp.unit(p_unit text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask('iva', format('SELECT institution.admin_set_course_unit({k1}, %L, %L)::text', p_unit, p_unit IS NULL)) $$;
CREATE FUNCTION pg_temp.click(p_actor text DEFAULT 'ana', p_revision bigint DEFAULT 1) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format('SELECT outcome FROM app.request_submission(''doc-a'', %s)', p_revision)) $$;
CREATE FUNCTION pg_temp.record(p_attempt integer, p_body text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask('ana', format('SELECT outcome FROM app.record_submission((SELECT id FROM evidence.submission_request
    WHERE attempt = %s), %L)', p_attempt, pg_temp.h(p_body))) $$;
-- What each request has, by attempt.
CREATE FUNCTION pg_temp.bound() RETURNS text LANGUAGE sql AS $$
  SELECT string_agg(concat_ws(' ', q.attempt || ':', CASE WHEN r.request_id IS NULL THEN 'not set' ELSE concat_ws(' ', coalesce(r.unit_id, '-'), r.work_type, r.kind, r.years,
                                                                     r.starts, r.list_name, r.list_mark) END), ', ' ORDER BY q.attempt)
    FROM evidence.submission_request q LEFT JOIN evidence.submission_request_retention r ON r.request_id = q.id $$;
-- The rule in force for a version of an assignment.
CREATE FUNCTION pg_temp.rule(p_assignment text, p_version integer) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask_as('ductus_evidence', 'ana', format('SELECT coalesce((SELECT concat_ws('' '', coalesce(unit_id, ''-''), work_type, years)
    FROM app.assignment_retention_rule(%L, %s)), ''not set'')', pg_temp.id(p_assignment), p_version)) $$;

-- 1. Catalogue (4.3, 8.2).
SELECT is((SELECT format('%s|%s|%s', c.relrowsecurity, c.relforcerowsecurity, c.relowner::regrole)
             FROM pg_class c WHERE c.oid = 'evidence.submission_request_retention'::regclass),
  't|t|ductus_evidence', 'the table belongs to the evidence role, with RLS enabled and forced');
SELECT is_empty(
  $$ SELECT r || ':' || p FROM unnest(ARRAY['ductus_app', 'ductus_identity', 'ductus_auth', 'ductus_worker', 'ductus_retention',
                                            'ductus_test_stranger', 'public']) r
      CROSS JOIN unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE']) p
      WHERE has_table_privilege(r, 'evidence.submission_request_retention', p) $$, 'no runtime role touches its rows');
SELECT bag_eq(
  $$ SELECT r || ' ' || f FROM unnest(ARRAY['ductus_app', 'ductus_evidence', 'ductus_auth', 'ductus_worker', 'ductus_retention', 'public']) r
      CROSS JOIN unnest(ARRAY['app.assignment_retention_rule(uuid,integer)', 'evidence.bind_retention()']) f
      WHERE has_function_privilege(r, f, 'EXECUTE') $$,
  ARRAY['ductus_evidence app.assignment_retention_rule(uuid,integer)', 'ductus_evidence evidence.bind_retention()'],
  'only the evidence role asks for the rule of an assignment');
SELECT ok(NOT has_schema_privilege('ductus_identity', 'app', 'CREATE') AND NOT has_schema_privilege('ductus_evidence', 'evidence', 'CREATE'),
  'no CREATE is left');
SELECT is((SELECT data_class::text FROM app.institution_exit_sources() WHERE source = 'evidence.submission_request_retention'), '16',
  'it leaves with the institution, as the request does');

-- 2. A refused click binds nothing (6.5e).
SELECT is(pg_temp.call('ana', 'pkg-a', 'request-1', pg_temp.descriptor(), 0, repeat('a', 64), repeat('d', 64), repeat('b', 64)),
  'reserved', 'fixture: Ana commits revision 1');
SAVEPOINT bare;
UPDATE identity.institution SET aai_home_org = 'zajednicka.example' WHERE id = pg_temp.id('fak_a');
SAVEPOINT unknown;
SELECT is(pg_temp.unit('alfa-test'), '', 'Alfa runs K1');
SELECT is(pg_temp.put('alfa-test', 'essay', 5, 'Popis Alfa (test)'), '', 'Alfa keeps essays 5 years');
SELECT is(pg_temp.put('beta-test', 'essay', 7, 'Popis Beta (test)'), '', 'Beta 7');
SELECT is(pg_temp.click('ana', 9), 'stale_revision', 'a click on another revision is refused');
SELECT is(pg_temp.click('dora'), 'unauthorized', 'and a click on another''s work');
SELECT is((SELECT count(*) FROM evidence.submission_request_retention), 0::bigint, 'nothing is bound');
SELECT is_empty(
  $$ SELECT to_hex(c) FROM unnest(ARRAY[160, 5760, 8192, 8199, 8202, 8239, 8287, 12288]) c
      WHERE institution.is_retention_rule('permanent', NULL, NULL, 'Popis' || chr(c), NULL)
         OR institution.is_retention_rule('permanent', NULL, NULL, 'Popis' || chr(c) || 'Alfa', NULL)
         OR institution.is_retention_rule('permanent', NULL, NULL, 'Popis', '8.1' || chr(c)) $$,
  'a list is written with ordinary spaces only, so never in two forms that look the same');
SELECT ok(institution.is_retention_rule('permanent', NULL, NULL, 'Popis građe Alfa', '8.1 a'), 'and those it may have');

-- 3. The click binds the rule of the faculty and the type of work (6.1), once (6.5d).
SAVEPOINT clicked;
SELECT is(pg_temp.click(), 'requested', 'Ana clicks');
SELECT is(pg_temp.bound(), '1: alfa-test essay years 5 closed Popis Alfa (test) 8.1', 'the rule of Alfa, not of Beta');
SELECT is(pg_temp.put('alfa-test', 'essay', 1, 'Popis Alfa 2 (test)'), '', 'Alfa shortens it before the record');
SELECT is(pg_temp.click(), 'existing', 'she clicks again');
SELECT is(pg_temp.record(1, 'd'), 'recorded', 'the submission is recorded after the change');
SELECT is(pg_temp.record(1, 'd'), 'existing', 'and once more');
SELECT is(pg_temp.bound(), '1: alfa-test essay years 5 closed Popis Alfa (test) 8.1', 'the rule of the click stays (6.5, 6.5c)');
SELECT is(pg_temp.unit('beta-test'), 'ZD409: conflict', 'the course does not move after a submission (6.3)');

-- 4. Returned for revision and submitted again (6.6c): the new click binds what holds then.
SELECT is(pg_temp.ask('vesna', $$ SELECT outcome FROM app.return_work_for_revision('doc-a', 'Doradi uvod.', now() + interval '9 days') $$),
  'returned', 'Vesna returns the work');
SELECT is(pg_temp.bound(), '1: alfa-test essay years 5 closed Popis Alfa (test) 8.1', 'the return changes no rule');
SELECT is(pg_temp.call('ana', 'pkg-a', 'request-2',
    pg_temp.descriptor(p_segment => 'segment-a-2', p_sequence_from => 2, p_sequence_to => 2,
                       p_hash => repeat('c', 64), p_predecessor => repeat('b', 64)),
    1, repeat('d', 64), repeat('e', 64), repeat('c', 64)), 'reserved', 'Ana commits revision 2');
SELECT is(pg_temp.click('ana', 2), 'requested', 'and clicks again');
SELECT is(pg_temp.bound(), '1: alfa-test essay years 5 closed Popis Alfa (test) 8.1, 2: alfa-test essay years 1 closed Popis Alfa 2 (test) 8.1',
  'the second submission has the new rule and the first keeps its own');

-- 5. Nobody changes what is bound.
SELECT matches(pg_temp.ask_as('ductus_evidence', 'ana', q), '^ZD403:', 'refused also to the owner: ' || q)
  FROM unnest(ARRAY['UPDATE evidence.submission_request_retention SET years = 9 RETURNING 1',
                    'DELETE FROM evidence.submission_request_retention RETURNING 1',
                    'TRUNCATE evidence.submission_request_retention']) q;
SELECT matches(pg_temp.ask('ana', q), '^42501:', 'refused to the web role: ' || q)
  FROM unnest(ARRAY['SELECT years FROM evidence.submission_request_retention',
                    'SELECT years FROM app.assignment_retention_rule({z1}, 2)']) q;
ROLLBACK TO SAVEPOINT clicked;

-- 6. A rule taken out, or written only after the click, or of another type (5.4, 5.7, 6.5a).
SELECT is(pg_temp.ask('iva', $$ SELECT institution.admin_clear_retention_rule('alfa-test', 'essay')::text $$), '', 'Alfa takes it out');
SELECT is(pg_temp.put('alfa-test', 'master_thesis', 10, 'Popis Alfa (test)'), '', 'and has one for master''s theses only');
SELECT is(pg_temp.click(), 'requested', 'Ana clicks');
SELECT is(pg_temp.put('alfa-test', 'essay', 5, 'Popis Alfa (test)'), '', 'the rule for essays comes later');
SELECT is(pg_temp.record(1, 'd'), 'recorded', 'then the record');
SELECT is(pg_temp.bound(), '1: not set', 'the work stays without a rule');
ROLLBACK TO SAVEPOINT clicked;

-- 7. The type is that of the version the student submitted by (6.4).
SELECT is(pg_temp.put('alfa-test', 'seminar_paper', 3, 'Popis Alfa (test)'), '', 'Alfa keeps seminar papers 3 years');
SELECT is(pg_temp.click(), 'requested', 'Ana submits by version 2, an essay');
SET LOCAL ROLE ductus_identity;
INSERT INTO institution.assignment_version (assignment_id, version_no, title, instructions, work_type, opens_at, due_at, ai_policy,
                                            ai_purposes, evidence_profile, import_allowed, created_by)
VALUES (pg_temp.id('z1'), 3, 'Z1', 'Upute za izmišljeni zadatak.', 'seminar_paper', now(), now() + interval '30 days',
        'partially_allowed', '{proofreading}', 'extended', true, pg_temp.id('vesna'));
UPDATE institution.assignment SET current_version = 3 WHERE id = pg_temp.id('z1');
RESET ROLE;
SELECT is(pg_temp.bound(), '1: alfa-test essay years 5 closed Popis Alfa (test) 8.1', 'the later version changes nothing for her');
SELECT is(pg_temp.rule('z1', 2) || ', ' || pg_temp.rule('z1', 3) || ', ' || pg_temp.rule('z1', 9),
  'alfa-test essay 5, alfa-test seminar_paper 3, not set', 'each version has the rule of its own type');
ROLLBACK TO SAVEPOINT clicked;

-- 8. No faculty is guessed: the university's course, an unknown one, a mentorship (6.2, 6.3a).
SELECT is(pg_temp.unit(NULL), '', 'the university takes K1 over');
SELECT is(pg_temp.rule('z1', 2), 'not set', 'no rule of a faculty reaches it');
SELECT is(pg_temp.put(NULL, 'essay', 2, 'Popis sveučilišta (test)'), '', 'the university writes its own');
SELECT is(pg_temp.rule('z1', 2), '- essay 2', 'and that one holds');
ROLLBACK TO SAVEPOINT unknown;
SELECT is(pg_temp.put('alfa-test', 'essay', 5, 'Popis Alfa (test)'), '', 'Alfa keeps essays 5 years');
SELECT is(pg_temp.click(), 'requested', 'Ana submits while the faculty of K1 is not known');
SELECT is(pg_temp.unit('alfa-test'), '', 'it is written afterwards');
SELECT is(pg_temp.bound(), '1: not set', 'the submitted work stays without a rule');
SELECT is(pg_temp.rule('z1', 2), 'alfa-test essay 5', 'the next one gets the rule of Alfa');
ROLLBACK TO SAVEPOINT unknown;
SELECT is(pg_temp.put('alfa-test', 'bachelor_thesis', 5, 'Popis Alfa (test)'), '', 'Alfa keeps bachelor''s theses 5 years');
SELECT is(pg_temp.put('alfa-test', 'master_thesis', 5, 'Popis Alfa (test)'), '', 'and master''s');
SELECT is(pg_temp.rule('zm1', 1), 'not set', 'a mentorship at a university of several faculties has none');
ROLLBACK TO SAVEPOINT bare;
UPDATE identity.institution SET aai_home_org = 'druga.example' WHERE id = pg_temp.id('fak_a');
SELECT is(pg_temp.put('jedini-test', t, 6, 'Popis Jedini (test)'), '', 'the one faculty: ' || t)
  FROM unnest(institution.retention_work_types()) t;
SELECT matches(pg_temp.rule('zm1', 1), '^jedini-test [a-z_]+ 6$', 'at an institution that is one faculty the mentorship follows it');
SELECT is(pg_temp.rule('z3', 1), 'not set', 'and no other institution');

SELECT * FROM finish();
ROLLBACK;
