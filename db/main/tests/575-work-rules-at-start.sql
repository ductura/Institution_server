-- R-155: a work is read by the rules its assignment was created with (20261231230000). The access
-- matrix of app.work_rules_at_start: the student owner of the work and its reader (the teacher of the
-- course, the mentor); another student, a teacher of another course, another institution and an unknown
-- document get ZD403, no session ZD401. All people, courses, rules and works are invented.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
SET CONSTRAINTS ALL DEFERRED;
\ir fixtures/mentorship.inc
SELECT no_plan();

CREATE FUNCTION pg_temp.start_of(p_actor text, p_doc text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    $q$ SELECT coalesce(string_agg(concat_ws('|', coalesce(faculty_rule_version::text, 'none'), evidence_profile), ','), 'no row')
          FROM app.work_rules_at_start(%L) $q$, p_doc))
$$;
CREATE FUNCTION pg_temp.publish_rule(p_expected integer, p_profile text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask('iva', format(
    'SELECT institution.publish_faculty_rule_version(%L, %s, %L, %L::text[], %L, false)',
    'essay', p_expected, 'partially_allowed', '{proofreading}', p_profile))
$$;
CREATE FUNCTION pg_temp.create_essay(p_profile text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask('vesna', format(
    'SELECT institution.create_assignment({k1}, %L, %L, %L, now(), now() + interval %L, %L, %L::text[], %L, false, NULL, NULL)',
    'Esej', 'Upute za izmišljeni zadatak.', 'essay', '30 days', 'partially_allowed', '{proofreading}', p_profile))
$$;
CREATE FUNCTION pg_temp.publish_version(p_assignment text, p_expected integer, p_work_type text, p_profile text)
RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask('vesna', format(
    'SELECT institution.publish_assignment_version(%L::uuid, %s, %L, %L, %L, now(), now() + interval %L, %L, %L::text[], %L, false, NULL::integer, NULL::integer)',
    p_assignment, p_expected, 'Esej', 'Nove upute.', p_work_type, '30 days', 'partially_allowed', '{proofreading}', p_profile))
$$;
-- A work of Ana in p_assignment, written by the evidence role as the fixture does.
CREATE FUNCTION pg_temp.add_work(p_doc text, p_assignment text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  SET CONSTRAINTS ALL DEFERRED;
  SET LOCAL ROLE ductus_evidence;
  INSERT INTO evidence.project (id, institution_id, assignment_id, principal_id)
    VALUES ('project-' || p_doc, pg_temp.id('fak_a'), p_assignment::uuid, pg_temp.id('ana'));
  INSERT INTO evidence.document (id, institution_id, project_id, principal_id, current_content_hash)
    VALUES (p_doc, pg_temp.id('fak_a'), 'project-' || p_doc, pg_temp.id('ana'), pg_temp.h('a'));
  INSERT INTO evidence.document_revision (document_id, institution_id, revision, principal_id, content_hash)
    VALUES (p_doc, pg_temp.id('fak_a'), 0, pg_temp.id('ana'), pg_temp.h('a'));
  RESET ROLE;
END
$$;

-- 1. Catalogue.
SELECT is_empty(
  $$ SELECT r.rolname
     FROM (SELECT rolname::text FROM pg_roles
           WHERE rolname LIKE 'ductus\_%' AND NOT rolcanlogin AND rolname NOT IN ('ductus_app', 'ductus_identity')
           UNION ALL SELECT 'public') AS r
     WHERE has_function_privilege(r.rolname, 'app.work_rules_at_start(text)', 'EXECUTE') $$,
  'only the web role (and the owner) execute the RPC');
SELECT ok(p.prosecdef AND p.provolatile = 's' AND p.proconfig @> ARRAY['search_path=""']
    AND p.proowner = 'ductus_identity'::regrole AND has_function_privilege('ductus_app', p.oid, 'EXECUTE'),
  'it is a stable SECURITY DEFINER read of the identity role with an empty search_path')
  FROM pg_proc p WHERE p.oid = 'app.work_rules_at_start(text)'::regprocedure;
SELECT ok(NOT has_schema_privilege('ductus_identity', 'app', 'CREATE'), 'after the migration the role keeps no CREATE');

-- 2. Who may.
SELECT is(pg_temp.start_of(a.name, 'doc-a'), 'none|extended', a.name || ' reads the start of Ana''s work')
FROM (VALUES ('ana'), ('vesna')) AS a (name);
SELECT matches(pg_temp.start_of(a.name, 'doc-a'), '^ZD403', a.name || ' reads nothing of Ana''s work')
FROM (VALUES ('dora'), ('marko'), ('boris'), ('tomo'), ('petra'), ('iva')) AS a (name);
SELECT matches(pg_temp.start_of(t.name, 'doc-a'), '^ZD401', 'session ' || t.name || ' is not signed in')
FROM (VALUES ('anon'), ('expired'), ('closed'), ('unknown')) AS t (name);
SELECT matches(pg_temp.start_of(d.actor, d.doc), '^ZD403', d.what)
FROM (VALUES ('vesna', 'doc-nema', 'an unknown document'), ('vesna', '', 'an empty document'),
  ('vesna', NULL, 'no document'), ('vesna', 'doc-b', 'a work of another institution')) AS d (actor, doc, what);

-- 3. The rules and the profile change: the old work keeps those of its start, a new one has the new.
SELECT is(pg_temp.publish_rule(0, 'extended'), '1', 'Iva publishes version 1 of the essay rule, extended');
INSERT INTO ref VALUES ('e1', pg_temp.create_essay('extended'));
SELECT pg_temp.add_work('doc-e1', (SELECT val FROM ref WHERE name = 'e1'));
SELECT is(pg_temp.start_of('ana', 'doc-e1'), '1|extended', 'the work starts under version 1, extended');
SELECT is(pg_temp.publish_rule(1, 'basic'), '2', 'Iva publishes version 2, basic');
SELECT is(pg_temp.publish_version((SELECT val FROM ref WHERE name = 'e1'), 1, 'essay', 'basic'), '2',
  'Vesna moves the running assignment to basic');
SELECT is((SELECT evidence_profile FROM institution.assignment_version
            WHERE assignment_id = (SELECT val FROM ref WHERE name = 'e1')::uuid AND version_no = 2), 'basic',
  'its current version is basic');
SELECT is(pg_temp.publish_version((SELECT val FROM ref WHERE name = 'e1'), 2, 'seminar_paper', 'basic'), '3',
  'and makes it a kind of work without a faculty rule');
SELECT is(pg_temp.start_of(a.name, 'doc-e1'), '1|extended', a.name || ' still reads the start of the old work')
FROM (VALUES ('ana'), ('vesna')) AS a (name);
INSERT INTO ref VALUES ('e2', pg_temp.create_essay('basic'));
SELECT pg_temp.add_work('doc-e2', (SELECT val FROM ref WHERE name = 'e2'));
SELECT is(pg_temp.start_of(a.name, 'doc-e2'), '2|basic', a.name || ' reads the new rules on a new work')
FROM (VALUES ('ana'), ('vesna')) AS a (name);

-- 4. A mentored work: the mentor and the student, not the teacher of a course of hers.
SELECT pg_temp.add_work('doc-m1', pg_temp.id('zm1')::text);
SELECT is(pg_temp.start_of(a.name, 'doc-m1'), '1|extended', a.name || ' reads the start of the mentored work')
FROM (VALUES ('ana'), ('marko')) AS a (name);
SELECT matches(pg_temp.start_of('vesna', 'doc-m1'), '^ZD403', 'vesna mentors no work of Ana');

SELECT * FROM finish();
ROLLBACK;
