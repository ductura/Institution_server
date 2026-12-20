-- IZVJ-UKLONI-IZVOR-SRV (Ductus#2074; Daniel 18 Dec 2026, c.7826641994 point 3):
-- a teacher of a work excludes one item of the work's report (a range of origin
-- or a finding of the match with the assistant) with a required reason, and may
-- restore it (20261226110000). The access matrix: a reader of the work (Vesna,
-- the teacher of the course) excludes and restores; the owner (Ana) and the
-- reader read the same record; the owner never writes; another student, a
-- teacher of another course, another institution, an unknown document and no
-- session get ZD403 or ZD401. The report (ranges and findings) is never
-- changed, and no exclusion or restoration is ever rewritten or removed. All
-- people and texts are the invented ones of the shared fixture.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
SELECT no_plan();

CREATE FUNCTION pg_temp.u(p_name text) RETURNS uuid LANGUAGE sql IMMUTABLE AS $$
  SELECT ('00000000-0000-4000-8000-' || substr(md5('izvjestaj-' || p_name), 1, 12))::uuid
$$;
CREATE TEMP TABLE b (a text, c text);
INSERT INTO b VALUES ('1b0c2d3e-4f50-4a61-8b72-0c1d2e3f4a51', '2c1d0e9f-8a7b-4c6d-9e5f-1a2b3c4d5e62');
GRANT SELECT ON b TO PUBLIC;
-- Exclude a range of revision 1 of Ana's work.
CREATE FUNCTION pg_temp.exclude_seg(p_actor text, p_start integer, p_end integer,
                                    p_reason text DEFAULT 'assignment_template', p_text text DEFAULT 'Predložak zadatka.',
                                    p_doc text DEFAULT 'doc-a', p_revision bigint DEFAULT 1)
RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    $q$ SELECT app.exclude_from_report(%L, 'origin_segment', %s, %L, %s, %s, NULL, NULL, %L, %L) IS NOT NULL $q$,
    p_doc, p_revision, (SELECT a FROM b), p_start, p_end, p_reason, p_text))
$$;
CREATE FUNCTION pg_temp.exclude_match(p_actor text, p_segment text, p_text text DEFAULT 'Citirani dio.')
RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    $q$ SELECT app.exclude_from_report('doc-a', 'assistant_match', NULL, NULL, NULL, NULL, %L, %L, 'quotation', %L) IS NOT NULL $q$,
    p_segment, pg_temp.u('m2'), p_text))
$$;
CREATE FUNCTION pg_temp.read(p_actor text, p_doc text DEFAULT 'doc-a') RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format($q$ SELECT coalesce(string_agg(concat_ws('|', target,
      coalesce(start_at::text, segment_ref), reason, reason_text, coalesce(excluded_by_name, '-'), excluded_by_role,
      coalesce(restore_text, '-'), coalesce(restored_by_role, '-')), ',' ORDER BY excluded_at, start_at), '-')
    FROM app.report_exclusions(%L) $q$, p_doc))
$$;
CREATE FUNCTION pg_temp.first_id(p_target text, p_restored boolean) RETURNS uuid LANGUAGE sql AS $$
  SELECT e.id FROM evidence.report_exclusion e
   WHERE e.target = p_target
     AND EXISTS (SELECT 1 FROM evidence.report_exclusion_restore r WHERE r.exclusion_id = e.id) = p_restored
   ORDER BY e.excluded_at, e.start_at LIMIT 1
$$;
GRANT EXECUTE ON FUNCTION pg_temp.first_id(text, boolean) TO PUBLIC;

-- Saved revision 1 of Ana's work with two ranges, a finding of the match, and Vesna's name.
SET CONSTRAINTS ALL DEFERRED;
SET LOCAL ROLE ductus_evidence;
INSERT INTO evidence.document_revision (document_id, institution_id, revision, base_revision, principal_id, content_hash)
VALUES ('doc-a', pg_temp.id('fak_a'), 1, 0, pg_temp.id('ana'), pg_temp.h('e'));
RESET ROLE;
SET CONSTRAINTS ALL IMMEDIATE;
SELECT is(pg_temp.ask('ana', format($$ SELECT app.work_origin_segments_record('doc-a', 1, %L::jsonb, NULL, NULL) $$,
    jsonb_build_array(
      jsonb_build_object('blockId', (SELECT a FROM b), 'start', 0, 'end', 40, 'kind', 'pasted_unknown'),
      jsonb_build_object('blockId', (SELECT a FROM b), 'start', 40, 'end', 90, 'kind', 'typed')))),
  '2', 'Ana records two ranges of revision 1');
SET LOCAL ROLE ductus_identity;
INSERT INTO assistant.conversation (id, institution_id, student_id, assignment_id) VALUES
  (pg_temp.u('conv_a'), pg_temp.id('fak_a'), pg_temp.id('ana'), pg_temp.id('z1'));
INSERT INTO assistant.request (id, institution_id, student_id, assignment_id, assignment_version, conversation_id,
  idempotency_key, request_sha256, purpose_catalog_version, purpose_key, provider_id, model_id, config_version, state) VALUES
  (pg_temp.u('r1'), pg_temp.id('fak_a'), pg_temp.id('ana'), pg_temp.id('z1'), 2, pg_temp.u('conv_a'),
   '00000000-0000-4000-8000-0000000019e1', pg_temp.sha('r1'), 1, 'proofreading', 'provider-test-a', 'model-test-1', 'test-1', 'reserved');
UPDATE assistant.request SET state = 'sent', sent_at = now() WHERE id = pg_temp.u('r1');
UPDATE assistant.request SET state = 'completed', finished_at = now() WHERE id = pg_temp.u('r1');
INSERT INTO assistant.message (id, conversation_id, institution_id, seq, request_id, role, content, content_sha256) VALUES
  (pg_temp.u('m2'), pg_temp.u('conv_a'), pg_temp.id('fak_a'), 1, pg_temp.u('r1'), 'provider_response',
   'Izmišljeni odgovor o kišobranima na stanici.', pg_temp.sha('Izmišljeni odgovor o kišobranima na stanici.'));
INSERT INTO identity.person_name (user_id, institution_id, given_name, family_name)
VALUES (pg_temp.id('vesna'), pg_temp.id('fak_a'), 'Vesna', 'Izmišljena');
RESET ROLE;
SELECT is(pg_temp.ask('ana', format($$ SELECT app.assistant_match_record('doc-a', 'blok-1', %L, 9) $$, pg_temp.u('m2'))),
  'true', 'Ana records a finding of the match');

-- 1. Catalogue.
SELECT ok(c.relrowsecurity AND c.relforcerowsecurity AND c.relowner = 'ductus_evidence'::regrole
    AND NOT EXISTS (
      SELECT 1 FROM pg_roles r WHERE r.rolname LIKE 'ductus\_%' AND NOT r.rolcanlogin AND r.rolname <> 'ductus_evidence'
        AND has_table_privilege(r.oid, c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE'))
    AND NOT has_table_privilege('public', c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE'),
  t.name || ' has forced RLS, the evidence owner and no privilege for another role')
FROM (VALUES ('report_exclusion'), ('report_exclusion_restore')) AS t (name)
JOIN pg_class c ON c.oid = ('evidence.' || t.name)::regclass;
SELECT policies_are('evidence', 'report_exclusion', ARRAY['report_exclusion_owner'], 'only the owner''s policy');
SELECT policies_are('evidence', 'report_exclusion_restore', ARRAY['report_exclusion_restore_owner'],
  'only the owner''s policy on the restorations');
SELECT is_empty(
  $$ SELECT r.rolname || ' may execute ' || f
     FROM (SELECT rolname::text FROM pg_roles
           WHERE rolname LIKE 'ductus\_%' AND NOT rolcanlogin AND rolname NOT IN ('ductus_app', 'ductus_identity')
           UNION ALL SELECT 'public') AS r
     CROSS JOIN unnest(ARRAY['app.exclude_from_report(text,text,bigint,text,integer,integer,text,uuid,text,text)',
       'app.restore_to_report(text,uuid,text)', 'app.report_exclusions(text)']) f
     WHERE has_function_privilege(r.rolname, f, 'EXECUTE') $$,
  'only the web role (and the owner) execute the RPCs');
SELECT is_empty(
  $$ SELECT r.rolname || ' may execute ' || f
     FROM (SELECT rolname::text FROM pg_roles
           WHERE rolname LIKE 'ductus\_%' AND NOT rolcanlogin AND rolname NOT IN ('ductus_identity', 'ductus_evidence')
           UNION ALL SELECT 'public') AS r
     CROSS JOIN unnest(ARRAY['app.report_exclusion_add(uuid,uuid,text,text,text,bigint,text,integer,integer,text,uuid,text,text)',
       'app.report_exclusion_restore_add(uuid,uuid,uuid,text,text)', 'app.report_exclusions_of(uuid,uuid)',
       'app.report_exclusion_reader(text)', 'app.report_exclusion_lock(uuid,uuid)']) f
     WHERE has_function_privilege(r.rolname, f, 'EXECUTE') $$,
  'the workers belong to the evidence and identity roles only');
SELECT ok(p.prosecdef AND p.proconfig @> ARRAY['search_path=""'], f || ' is SECURITY DEFINER with an empty search_path')
FROM unnest(ARRAY['app.exclude_from_report(text,text,bigint,text,integer,integer,text,uuid,text,text)',
  'app.restore_to_report(text,uuid,text)', 'app.report_exclusions(text)', 'app.report_exclusion_reader(text)',
  'app.report_exclusion_add(uuid,uuid,text,text,text,bigint,text,integer,integer,text,uuid,text,text)',
  'app.report_exclusion_restore_add(uuid,uuid,uuid,text,text)', 'app.report_exclusions_of(uuid,uuid)']) f
JOIN pg_proc p ON p.oid = f::regprocedure;
SELECT ok(NOT has_schema_privilege('ductus_identity', 'app', 'CREATE') AND NOT has_schema_privilege('ductus_evidence', 'app', 'CREATE')
    AND NOT has_schema_privilege('ductus_evidence', 'evidence', 'CREATE')
    AND NOT has_schema_privilege('ductus_evidence', 'institution', 'USAGE')
    AND NOT has_schema_privilege('ductus_evidence', 'identity', 'USAGE')
    AND NOT has_table_privilege('ductus_evidence', 'institution.assignment', 'REFERENCES'),
  'after the migration no role keeps CREATE, USAGE or REFERENCES it got for it');
SELECT matches(pg_temp.ask(t.name, $$ SELECT count(*) FROM evidence.report_exclusion $$), '^42501',
  'session ' || t.name || ' does not read the table directly')
FROM (VALUES ('ana'), ('vesna')) AS t (name);

-- 2. Input: a reason from the closed list and its text, an item of exactly one kind.
SELECT matches(pg_temp.exclude_seg('vesna', 0, 40, v.reason, v.body), '^ZD422', v.what)
FROM (VALUES
  ('an unknown reason is refused', 'plagiarism', 'Tekst.'),
  ('no reason is refused', NULL, 'Tekst.'),
  ('an empty text is refused', 'other', ''),
  ('a blank text is refused', 'other', E'  \n\t '),
  ('2001 characters are refused', 'other', repeat('a', 2001)),
  ('a control character is refused', 'other', E'Prvi\u0001drugi'),
  ('a bidirectional control is refused', 'other', E'Prvi\u202Edrugi')
) AS v (what, reason, body);
SELECT matches(pg_temp.exclude_seg('vesna', 40, 40), '^ZD422', 'an empty range is refused');
SELECT matches(pg_temp.ask('vesna', $$ SELECT app.exclude_from_report('doc-a', 'origin_segment', 1, 'nije-blok', 0, 40, NULL, NULL, 'other', 'Tekst.') $$),
  '^ZD422', 'a block that is not a node id is refused');
SELECT matches(pg_temp.ask('vesna', format($$ SELECT app.exclude_from_report('doc-a', 'origin_segment', 1, %L, 0, 40, 'blok-1', NULL, 'other', 'Tekst.') $$, (SELECT a FROM b))),
  '^ZD422', 'a range with a segment reference is refused');
SELECT matches(pg_temp.ask('vesna', format($$ SELECT app.exclude_from_report('doc-a', 'assistant_match', 1, NULL, NULL, NULL, 'blok-1', %L, 'other', 'Tekst.') $$, pg_temp.u('m2'))),
  '^ZD422', 'a finding with a revision is refused');
SELECT matches(pg_temp.ask('vesna', $$ SELECT app.exclude_from_report('doc-a', 'source', NULL, NULL, NULL, NULL, NULL, NULL, 'other', 'Tekst.') $$),
  '^ZD422', 'an unknown kind of item is refused');
SELECT is((SELECT count(*) FROM evidence.report_exclusion), 0::bigint, 'nothing was saved');

-- 3. The item must stand in the work's report.
SELECT matches(pg_temp.exclude_seg('vesna', 0, 41), '^ZD403', 'a range that was not recorded: ZD403');
SELECT matches(pg_temp.exclude_seg('vesna', 0, 40, p_revision => 0), '^ZD403', 'the range in another revision: ZD403');
SELECT matches(pg_temp.exclude_match('vesna', 'blok-9'), '^ZD403', 'a finding that was not recorded: ZD403');
SELECT matches(pg_temp.exclude_seg('vesna', 0, 40, p_doc => 'doc-nema'), '^ZD403', 'an unknown document: ZD403');

-- 4. Only a reader writes; the owner and the rest do not.
SELECT matches(pg_temp.exclude_seg(a.name, 0, 40), '^ZD403', a.name || ' excludes nothing of Ana''s work')
FROM (VALUES ('ana'), ('dora'), ('marko'), ('boris'), ('tomo'), ('petra')) AS a (name);
SELECT matches(pg_temp.exclude_seg(t.name, 0, 40), '^ZD401', 'session ' || t.name || ' is not signed in')
FROM (VALUES ('anon'), ('expired'), ('closed'), ('unknown')) AS t (name);
SELECT is((SELECT count(*) FROM evidence.report_exclusion), 0::bigint, 'still nothing was saved');

-- 5. Vesna excludes a range and the finding; the same item twice is ZD409.
SELECT is(pg_temp.exclude_seg('vesna', 0, 40), 'true', 'Vesna excludes the pasted range');
SELECT matches(pg_temp.exclude_seg('vesna', 0, 40, 'other', 'Opet.'), '^ZD409', 'the same range again: ZD409');
SELECT is(pg_temp.exclude_match('vesna', 'blok-1'), 'true', 'Vesna excludes the finding');
SELECT is(pg_temp.exclude_seg('vesna', 40, 90, 'own_earlier_work', repeat('ž', 2000)), 'true',
  '2000 characters are accepted');
SELECT is((SELECT string_agg(excluded_by_role || '/' || (excluded_by = pg_temp.id('vesna')), ',') FROM evidence.report_exclusion),
  'teacher/true,teacher/true,teacher/true', 'each records who, with the reader role at the time');

-- 6. The owner and the reader read the same; nobody else reads anything.
SELECT is(pg_temp.read('ana'), pg_temp.read('vesna'), 'the student reads the same record as the teacher');
SELECT is(pg_temp.read('ana'),
  'origin_segment|0|assignment_template|Predložak zadatka.|Vesna Izmišljena|teacher|-|-,'
  || 'assistant_match|blok-1|quotation|Citirani dio.|Vesna Izmišljena|teacher|-|-,'
  || 'origin_segment|40|own_earlier_work|' || repeat('ž', 2000) || '|Vesna Izmišljena|teacher|-|-',
  'who, why and the item of each exclusion, in order');
SELECT matches(pg_temp.read(a.name), '^ZD403', a.name || ' reads no exclusions of Ana''s work')
FROM (VALUES ('dora'), ('marko'), ('tomo')) AS a (name);
SELECT matches(pg_temp.read('anon'), '^ZD401', 'no session reads nothing');
SELECT is(pg_temp.ask('ana', $$ SELECT count(*) FROM app.report_exclusions('doc-a') WHERE excluded_by_name IS NULL $$), '0',
  'the account ids never leave the database, the name does');

-- 7. The report itself is unchanged.
SELECT is(pg_temp.ask('vesna', $$ SELECT string_agg(start_at || '-' || end_at || ':' || kind, ',') FROM app.work_origin_segments('doc-a', NULL) $$),
  '0-40:pasted_unknown,40-90:typed', 'the ranges stay as recorded');
SELECT is(pg_temp.ask('vesna', $$ SELECT count(*) FROM app.assistant_match_read('doc-a') $$), '1', 'the finding stays');

-- 8. Restoring: a reader, once, with a reason; then the item may be excluded again.
SELECT matches(pg_temp.ask(a.name, format($$ SELECT app.restore_to_report('doc-a', %L, 'Vraćam.') $$, pg_temp.first_id('origin_segment', false))),
  a.result, a.name || ' restoring')
FROM (VALUES ('ana', '^ZD403'), ('dora', '^ZD403'), ('marko', '^ZD403'), ('tomo', '^ZD403'), ('anon', '^ZD401')) AS a (name, result);
SELECT matches(pg_temp.ask('vesna', format($$ SELECT app.restore_to_report('doc-a', %L, '') $$, pg_temp.first_id('origin_segment', false))),
  '^ZD422', 'a restoration without a reason is refused');
SELECT matches(pg_temp.ask('vesna', $$ SELECT app.restore_to_report('doc-a', gen_random_uuid(), 'Vraćam.') $$),
  '^ZD403', 'an unknown exclusion: ZD403');
SELECT matches(pg_temp.ask('vesna', format($$ SELECT app.restore_to_report('doc-b', %L, 'Vraćam.') $$, pg_temp.first_id('origin_segment', false))),
  '^ZD403', 'the exclusion through another work: ZD403');
SELECT is(pg_temp.ask('vesna', format($$ SELECT app.restore_to_report('doc-a', %L, 'Ipak nije predložak.') IS NOT NULL $$, pg_temp.first_id('origin_segment', false))),
  'true', 'Vesna restores the first range');
SELECT matches(pg_temp.ask('vesna', format($$ SELECT app.restore_to_report('doc-a', %L, 'Opet.') $$, pg_temp.first_id('origin_segment', true))),
  '^ZD409', 'the same exclusion restored again: ZD409');
SELECT is(pg_temp.ask('ana', $$ SELECT concat_ws('|', restore_text, restored_by_name, restored_by_role) FROM app.report_exclusions('doc-a') WHERE start_at = 0 $$),
  'Ipak nije predložak.|Vesna Izmišljena|teacher', 'the student reads who restored it and why');
SELECT is(pg_temp.exclude_seg('vesna', 0, 40, 'quotation', 'Ipak je citat.'), 'true', 'a restored range may be excluded again');
SELECT is(pg_temp.ask('ana', $$ SELECT count(*) FROM app.report_exclusions('doc-a') WHERE start_at = 0 $$), '2',
  'both exclusions of the range stay in the record');

-- 9. Never rewritten or removed, not even by the owner of the tables.
SELECT is(pg_temp.ask_as('ductus_evidence', 'anon', v.statement), 'ZD403: report exclusion is append-only', v.what)
FROM (VALUES
  ('no exclusion is deleted', $$ DELETE FROM evidence.report_exclusion $$),
  ('no exclusion is rewritten', $$ UPDATE evidence.report_exclusion SET reason_text = 'Drugo.' $$),
  ('no restoration is deleted', $$ DELETE FROM evidence.report_exclusion_restore $$),
  ('no restoration is rewritten', $$ UPDATE evidence.report_exclusion_restore SET restore_text = 'Drugo.' $$)
) AS v (what, statement);

-- 10. The switch of the match: off, exclusions of findings are neither written nor read.
SET LOCAL ROLE ductus_evidence;
INSERT INTO evidence.assistant_match_setting (institution_id, enabled) VALUES (pg_temp.id('fak_a'), false);
RESET ROLE;
SELECT is(pg_temp.ask('vesna', $$ SELECT count(*) FROM app.report_exclusions('doc-a') WHERE target = 'assistant_match' $$), '0',
  'no exclusion of a finding is read while it is off');
SELECT is(pg_temp.ask('vesna', $$ SELECT count(*) FROM app.report_exclusions('doc-a') $$), '3', 'the ranges still are');
SELECT matches(pg_temp.ask('vesna', format($$ SELECT app.restore_to_report('doc-a', %L, 'Vraćam.') $$, pg_temp.first_id('assistant_match', false))),
  '^ZD403', 'no exclusion of a finding is restored while it is off');
SET LOCAL ROLE ductus_evidence;
UPDATE evidence.assistant_match_setting SET enabled = true;
RESET ROLE;
SELECT is(pg_temp.ask('ana', $$ SELECT count(*) FROM app.report_exclusions('doc-a') $$), '4', 'on again, all are there');

-- 11. The limit: 1000 exclusions of a work.
SET LOCAL ROLE ductus_evidence;
ALTER TABLE evidence.report_exclusion DISABLE TRIGGER report_exclusion_append_only;
INSERT INTO evidence.report_exclusion (institution_id, assignment_id, student_id, document_id, target, revision, block_id,
  start_at, end_at, reason, reason_text, excluded_by, excluded_by_role)
SELECT pg_temp.id('fak_a'), pg_temp.id('z1'), pg_temp.id('ana'), 'doc-a', 'origin_segment', 1, (SELECT c FROM b),
       n, n + 1, 'other', 'Izmišljeno.', pg_temp.id('vesna'), 'teacher'
  FROM generate_series(1, 996) n;
ALTER TABLE evidence.report_exclusion ENABLE TRIGGER report_exclusion_append_only;
RESET ROLE;
SELECT matches(pg_temp.exclude_seg('vesna', 40, 90, 'other', 'Previše.'), '^ZD409', 'the active exclusion still answers first');
SELECT is((SELECT count(*) FROM evidence.report_exclusion), 1000::bigint, 'the work has 1000 exclusions');
SELECT is(pg_temp.ask('vesna', format($$ SELECT app.restore_to_report('doc-a', %L, 'Vraćam.') IS NOT NULL $$,
    (SELECT id FROM evidence.report_exclusion WHERE start_at = 40 AND end_at = 90))), 'true', 'a restoration is still possible');
SELECT matches(pg_temp.exclude_seg('vesna', 40, 90, 'other', 'Previše.'), '^ZD422', 'but a 1001st exclusion is refused');

SELECT * FROM finish();
ROLLBACK;
