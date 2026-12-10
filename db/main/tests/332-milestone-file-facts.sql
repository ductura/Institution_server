-- PROC-META-SRV cinjenice-metapodataka-uvoza (20261221870000; contract
-- docs/contracts/import-file-facts-v1.md): the technical facts a version of a work written
-- outside Ductura states about itself. Acceptance: nothing is kept or read while the
-- institution's switch is off (the default); only the student owner records facts, once,
-- for an own version that is not yet confirmed; the owner reads them before confirming
-- and sending (C-4), a teacher of the assignment only for a version sent for review, with
-- the same fields; everybody else and a missing work get one answer; the table keeps only
-- the fields of the contract, no column for a person, an e-mail, a file name or an rsid
-- value; no runtime role touches the two tables directly. Every person, work and text below
-- is invented; the documents are those of the shared fixture.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
SELECT no_plan();

SET LOCAL ROLE ductus_identity;
INSERT INTO institution.work_milestone (id, institution_id, assignment_id, position, title) VALUES
  ('0c5c2a7e-3f1d-4c8e-9a6b-0000000000f1', pg_temp.id('fak_a'), pg_temp.id('z1'), 1, 'Izmišljena etapa'),
  ('0c5c2a7e-3f1d-4c8e-9a6b-0000000000f3', pg_temp.id('fak_b'), pg_temp.id('z3'), 1, 'Izmišljena etapa Z3');
RESET ROLE;

CREATE TEMP TABLE ver (name text PRIMARY KEY, id text NOT NULL);
INSERT INTO ver VALUES
  ('m1', '0c5c2a7e-3f1d-4c8e-9a6b-0000000000f1'), ('m3', '0c5c2a7e-3f1d-4c8e-9a6b-0000000000f3'),
  ('v1', '0c5c2a7e-3f1d-4c8e-9a6b-0000000000a1'), ('v2', '0c5c2a7e-3f1d-4c8e-9a6b-0000000000a2'),
  ('v3', '0c5c2a7e-3f1d-4c8e-9a6b-0000000000a3'), ('v4', '0c5c2a7e-3f1d-4c8e-9a6b-0000000000a4');
GRANT SELECT ON ver TO PUBLIC;
CREATE FUNCTION pg_temp.v(p_name text) RETURNS text LANGUAGE sql STABLE AS $$ SELECT id FROM ver WHERE name = p_name $$;
CREATE FUNCTION pg_temp.doc(p_text text) RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT '{"nodes":[{"children":[{"marks":[],"text":"' || p_text
      || '","type":"text"}],"id":"n1","type":"paragraph"}],"schemaVersion":2,"sources":[]}'
$$;
CREATE FUNCTION pg_temp.prepare(p_actor text, p_milestone text, p_version text, p_document text DEFAULT 'doc-a')
RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    'SELECT outcome FROM collaboration.prepare_milestone_version(%L, %L, %L, %L, 4821, %L, %L)',
    p_document, pg_temp.v(p_milestone), pg_temp.v(p_version), 'docx', pg_temp.doc('Verzija'),
    pg_temp.sha(pg_temp.doc('Verzija'))))
$$;
CREATE FUNCTION pg_temp.record(p_actor text, p_version text, p_document text DEFAULT 'doc-a',
  p_created text DEFAULT '2026-11-02T08:15Z', p_application text DEFAULT 'Microsoft Word',
  p_version_text text DEFAULT '16.0000', p_minutes integer DEFAULT 134) RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    'SELECT collaboration.record_milestone_version_file_facts(%L, %L, %L, %L, %s, 7, %L, %L, 3, 3)',
    p_document, pg_temp.v(p_version), p_created, '2026-11-20T21:03', coalesce(p_minutes::text, 'NULL'),
    p_application, p_version_text))
$$;
CREATE FUNCTION pg_temp.facts(p_actor text, p_version text, p_document text DEFAULT 'doc-a') RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    $q$SELECT coalesce(string_agg(concat_ws('|', created_stated, modified_stated, editing_minutes, revision_count,
       application, application_version, tracked_change_count, rsid_count), ','), '')
       FROM collaboration.read_milestone_version_file_facts(%L, %L)$q$,
    p_document, pg_temp.v(p_version)))
$$;
CREATE FUNCTION pg_temp.enabled(p_actor text, p_document text DEFAULT 'doc-a') RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format('SELECT collaboration.milestone_file_facts_enabled(%L)::text', p_document))
$$;
CREATE FUNCTION pg_temp.switch(p_faculty text, p_on boolean) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  SET LOCAL ROLE ductus_identity;
  INSERT INTO collaboration.import_file_facts_setting (institution_id, enabled) VALUES (pg_temp.id(p_faculty), p_on)
  ON CONFLICT (institution_id) DO UPDATE SET enabled = excluded.enabled;
  RESET ROLE;
END
$$;
CREATE FUNCTION pg_temp.full_facts() RETURNS text LANGUAGE sql AS $$
  SELECT '2026-11-02T08:15Z|2026-11-20T21:03|134|7|Microsoft Word|16.0000|3|3'
$$;

-- 1. Catalogue: owner, forced RLS, one owner policy each, no direct privilege, only the fields.
SELECT bag_eq(
  $$ SELECT relname::text FROM pg_class WHERE relnamespace = 'collaboration'::regnamespace AND relkind = 'r'
      AND relname IN ('import_file_facts_setting', 'milestone_file_facts')
      AND relowner = 'ductus_identity'::regrole AND relrowsecurity AND relforcerowsecurity $$,
  $$ VALUES ('import_file_facts_setting'), ('milestone_file_facts') $$,
  'the identity role owns both tables and RLS is forced on each');
SELECT bag_eq(
  $$ SELECT tablename::text, policyname::text, roles::text, cmd FROM pg_policies
      WHERE schemaname = 'collaboration' AND tablename IN ('import_file_facts_setting', 'milestone_file_facts') $$,
  $$ VALUES ('import_file_facts_setting', 'import_file_facts_setting_owner', '{ductus_identity}', 'ALL'),
            ('milestone_file_facts', 'milestone_file_facts_owner', '{ductus_identity}', 'ALL') $$,
  'each table has one policy, for its owner alone');
SELECT is_empty(
  $$ SELECT r || ' ' || t || ' ' || p FROM unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER']) AS p
      CROSS JOIN unnest(ARRAY['ductus_app', 'ductus_worker', 'ductus_retention', 'ductus_auth', 'ductus_evidence', 'ductus_test_stranger', 'public']) AS r
      CROSS JOIN unnest(ARRAY['collaboration.import_file_facts_setting', 'collaboration.milestone_file_facts']) AS t
      WHERE has_table_privilege(r, t, p) $$,
  'no runtime role reads or writes a fact or the switch directly');
SELECT bag_eq(
  $$ SELECT attname::text FROM pg_attribute
      WHERE attrelid = 'collaboration.milestone_file_facts'::regclass AND attnum > 0 AND NOT attisdropped $$,
  $$ VALUES ('version_id'), ('institution_id'), ('document_id'), ('owner_id'), ('created_stated'), ('modified_stated'),
            ('editing_minutes'), ('revision_count'), ('application'), ('application_version'),
            ('tracked_change_count'), ('rsid_count'), ('recorded_at') $$,
  'the table keeps only the facts of Ustav v1.13 C-14 t. 1: no person, e-mail, file name or rsid value');
SELECT is_empty(
  $$ SELECT p.oid::regprocedure::text FROM pg_proc p
      WHERE p.oid IN ('collaboration.milestone_file_facts_enabled(text)'::regprocedure,
        'collaboration.record_milestone_version_file_facts(text,uuid,text,text,integer,integer,text,text,integer,integer)'::regprocedure,
        'collaboration.read_milestone_version_file_facts(text,uuid)'::regprocedure)
        AND (NOT p.prosecdef OR p.proowner <> 'ductus_identity'::regrole OR NOT 'search_path=""' = ANY (p.proconfig)) $$,
  'the three RPCs are SECURITY DEFINER functions of the identity role with an empty search_path');
SELECT bag_eq(
  $$ SELECT r || ' ' || f FROM unnest(ARRAY['ductus_app', 'ductus_worker', 'ductus_retention', 'ductus_auth', 'ductus_evidence', 'ductus_test_stranger', 'public']) AS r
      CROSS JOIN unnest(ARRAY['collaboration.milestone_file_facts_enabled(text)',
        'collaboration.record_milestone_version_file_facts(text,uuid,text,text,integer,integer,text,text,integer,integer)',
        'collaboration.read_milestone_version_file_facts(text,uuid)', 'collaboration.import_file_facts_on(uuid)']) AS f
      WHERE has_function_privilege(r, f, 'EXECUTE') $$,
  $$ VALUES ('ductus_app collaboration.milestone_file_facts_enabled(text)'),
            ('ductus_app collaboration.record_milestone_version_file_facts(text,uuid,text,text,integer,integer,text,text,integer,integer)'),
            ('ductus_app collaboration.read_milestone_version_file_facts(text,uuid)') $$,
  'only the web role executes the three entries; the switch helper is nobody''s');
SELECT ok(NOT has_schema_privilege('ductus_identity', 'collaboration', 'CREATE'),
  'after the migration the identity role keeps no CREATE on the schema');
SELECT is((SELECT count(*)::int FROM collaboration.import_file_facts_setting), 0,
  'no institution has the switch on after the migration');

-- 2. Off by default: nothing is kept and nothing is read.
SELECT is(pg_temp.prepare('ana', 'm1', 'v1'), 'prepared', 'Ana prepares a version');
SELECT is(pg_temp.enabled('ana'), 'false', 'the switch of Ana''s faculty is off without a row');
SELECT is(pg_temp.record('ana', 'v1'), 'off', 'while off, recording keeps nothing');
SELECT is((SELECT count(*)::int FROM collaboration.milestone_file_facts), 0, 'no row was written');
SELECT pg_temp.switch('fak_a', false);
SELECT is(pg_temp.record('ana', 'v1'), 'off', 'a row with enabled false is off too');

-- 3. On: only the owner records, once, before confirming.
SELECT pg_temp.switch('fak_a', true);
SELECT is(pg_temp.enabled('ana'), 'true', 'the switch is on for Ana''s work');
SELECT is(pg_temp.enabled(a.name), 'ZD403: forbidden', a.name || ' may not ask about Ana''s work')
FROM (VALUES ('vesna'), ('dora'), ('tomo')) AS a (name);
SELECT matches(pg_temp.enabled('anon'), '^ZD401', 'asking needs a session');
SELECT is(pg_temp.record(a.name, 'v1'), 'ZD403: forbidden', a.name || ' may not record facts of Ana''s version')
FROM (VALUES ('vesna'), ('marko'), ('dora'), ('iva'), ('tomo'), ('petra'), ('boris')) AS a (name);
SELECT matches(pg_temp.record('anon', 'v1'), '^ZD401', 'recording needs a session');
SELECT is(pg_temp.record('ana', 'v3'), 'ZD403: forbidden', 'an unknown version reads as another''s');
SELECT is(pg_temp.record('ana', 'v1', p_created => 'Lorem Ipsumović'), 'ZD422: invalid input',
  'a name in a time field is refused before the table');
SELECT is(pg_temp.record('ana', 'v1', p_application => 'Lorem Ipsumović'), 'ZD422: invalid input',
  'a program outside the closed list is refused');
SELECT is(pg_temp.record('ana', 'v1', p_version_text => 'lorem@primjer.invalid'), 'ZD422: invalid input',
  'an e-mail as a version is refused');
SELECT is(pg_temp.record('ana', 'v1', p_minutes => -1), 'ZD422: invalid input', 'a negative editing time is refused');
SELECT is(pg_temp.facts('ana', 'v1'), '', 'before recording the owner reads no facts');
SELECT is(pg_temp.record('ana', 'v1'), 'recorded', 'Ana''s upload keeps the facts of her own version');
SELECT is(pg_temp.record('ana', 'v1'), 'ZD409: conflict', 'facts are kept once per version');
SELECT is(pg_temp.prepare('ana', 'm1', 'v2'), 'prepared', 'Ana prepares a second version');
SELECT is(pg_temp.ask('ana', format('SELECT outcome FROM collaboration.confirm_milestone_version(%L, %L, %L, %L)',
    'doc-a', pg_temp.v('m1'), pg_temp.v('v2'), pg_temp.sha(pg_temp.doc('Verzija')))), 'confirmed', 'and confirms it');
SELECT is(pg_temp.record('ana', 'v2'), 'ZD409: conflict', 'no facts are added to a confirmed version');
SELECT is(pg_temp.record('ana', 'v1', p_document => 'doc-b'), 'ZD403: forbidden', 'Ana may not write to Tomo''s work');

-- 4. Reading: the owner before sending, the teacher after, the same fields (C-4).
SELECT is(pg_temp.facts('ana', 'v1'), pg_temp.full_facts(), 'the owner reads the facts of a version not yet confirmed');
SELECT is(pg_temp.facts('ana', 'v2'), '', 'a version without facts reads nothing (the route answers 404)');
SELECT is(pg_temp.facts('vesna', 'v1'), '', 'the teacher reads nothing of a version not sent for review');
SELECT is(pg_temp.ask('ana', format('SELECT outcome FROM collaboration.confirm_milestone_version(%L, %L, %L, %L)',
    'doc-a', pg_temp.v('m1'), pg_temp.v('v1'), pg_temp.sha(pg_temp.doc('Verzija')))), 'confirmed', 'Ana confirms v1');
SELECT is(pg_temp.ask('ana', format('SELECT outcome FROM collaboration.share_milestone_version(%L, %L, %L)',
    'doc-a', pg_temp.v('m1'), pg_temp.v('v1'))), 'shared', 'and sends it for review');
SELECT is(pg_temp.facts('vesna', 'v1'), pg_temp.full_facts(), 'the teacher now reads exactly what the owner reads');
SELECT is(pg_temp.facts(a.name, 'v1'), 'ZD403: forbidden', a.name || ' reads no facts of Ana''s work')
FROM (VALUES ('marko'), ('dora'), ('iva'), ('tomo'), ('petra'), ('boris')) AS a (name);
SELECT matches(pg_temp.facts('anon', 'v1'), '^ZD401', 'reading needs a session');
SELECT is(pg_temp.facts('ana', 'v1', 'doc-nema'), 'ZD403: forbidden', 'a missing work reads as a forbidden one');
SELECT is(pg_temp.facts('ana', 'v1', 'doc-b'), 'ZD403: forbidden', 'Ana sees nothing of Tomo''s work');
SELECT is((SELECT count(*)::int FROM audit.access_log WHERE document_id = 'doc-a'), 0, 'reading facts writes no log row');

-- The other faculty's switch is its own: Tomo's work at fak_b stays off.
SELECT is(pg_temp.prepare('tomo', 'm3', 'v4', 'doc-b'), 'prepared', 'Tomo prepares a version at the other faculty');
SELECT is(pg_temp.record('tomo', 'v4', 'doc-b'), 'off', 'the switch of fak_b is still off: nothing kept');

-- Turning the switch off hides facts already kept.
SELECT pg_temp.switch('fak_a', false);
SELECT is(pg_temp.facts('ana', 'v1'), '', 'with the switch off the owner reads nothing');
SELECT is(pg_temp.facts('vesna', 'v1'), '', 'and the teacher reads nothing');

-- 5. Append only.
SELECT is(pg_temp.ask_as('ductus_identity', 'ana', $$ UPDATE collaboration.milestone_file_facts SET rsid_count = 0 $$),
  'ZD409: append only', 'facts are never rewritten, by the owner role either');
SELECT is(pg_temp.ask_as('ductus_identity', 'ana', $$ DELETE FROM collaboration.milestone_file_facts $$),
  'ZD409: append only', 'facts are never removed');
SELECT is(pg_temp.ask_as('ductus_identity', 'ana', $$ TRUNCATE collaboration.milestone_file_facts $$),
  'ZD409: append only', 'and never truncated');

SELECT * FROM finish();
ROLLBACK;
