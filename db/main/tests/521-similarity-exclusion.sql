-- PODUDARNOST-IZUZIMANJE-SRV (D-260): a teacher of a work leaves a public source out of the share of its
-- check with a required reason, and may take it back (20261229020000). The access matrix: a reader of the
-- work (Vesna, the teacher of the course) writes; the owner (Ana) and the reader read the same record; the
-- owner never writes; another student, a teacher of another course, another institution, an unknown
-- document and no session get ZD403 or ZD401. No row is ever rewritten or removed. All people, sources and
-- texts are invented.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
SELECT no_plan();

CREATE FUNCTION pg_temp.exclude(p_actor text, p_source text, p_reason text DEFAULT 'assignment_template',
                                p_text text DEFAULT 'Predložak zadatka.', p_doc text DEFAULT 'doc-a',
                                p_title text DEFAULT 'Izmišljena stranica', p_url text DEFAULT 'https://izvor.example.invalid/a')
RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format('SELECT app.exclude_similarity_source(%L, %L, %L, %L, %L, %L) IS NOT NULL',
    p_doc, p_source, p_title, p_url, p_reason, p_text))
$$;
CREATE FUNCTION pg_temp.restore(p_actor text, p_id uuid, p_text text DEFAULT 'Vraćam.', p_doc text DEFAULT 'doc-a')
RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format('SELECT app.restore_similarity_source(%L, %L, %L) IS NOT NULL', p_doc, p_id, p_text))
$$;
CREATE FUNCTION pg_temp.read(p_actor text, p_doc text DEFAULT 'doc-a') RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format($q$ SELECT coalesce(string_agg(concat_ws('|', left(source_id, 2), source_title,
      coalesce(source_url, '-'), reason, reason_text, coalesce(excluded_by_name, '-'), excluded_by_role,
      coalesce(restore_text, '-'), coalesce(restored_by_name, '-'), coalesce(restored_by_role, '-')), ',' ORDER BY excluded_at, id), '-')
    FROM app.similarity_exclusions(%L) $q$, p_doc))
$$;
CREATE FUNCTION pg_temp.of_source(p_source text, p_restored boolean) RETURNS uuid LANGUAGE sql AS $$
  SELECT e.id FROM evidence.similarity_exclusion e
   WHERE e.source_id = p_source
     AND EXISTS (SELECT 1 FROM evidence.similarity_exclusion_restore r WHERE r.exclusion_id = e.id) = p_restored
   ORDER BY e.excluded_at LIMIT 1
$$;
SET LOCAL ROLE ductus_identity;
INSERT INTO identity.person_name (user_id, institution_id, given_name, family_name)
VALUES (pg_temp.id('vesna'), pg_temp.id('fak_a'), 'Vesna', 'Izmišljena');
RESET ROLE;

-- 1. Catalogue.
SELECT ok(c.relrowsecurity AND c.relforcerowsecurity AND c.relowner = 'ductus_evidence'::regrole
    AND NOT EXISTS (
      SELECT 1 FROM pg_roles r WHERE r.rolname LIKE 'ductus\_%' AND NOT r.rolcanlogin AND r.rolname <> 'ductus_evidence'
        AND has_table_privilege(r.oid, c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE'))
    AND NOT has_table_privilege('public', c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE'),
  t.name || ' has forced RLS, the evidence owner and no privilege for another role')
FROM (VALUES ('similarity_exclusion'), ('similarity_exclusion_restore')) AS t (name)
JOIN pg_class c ON c.oid = ('evidence.' || t.name)::regclass;
SELECT policies_are('evidence', 'similarity_exclusion', ARRAY['similarity_exclusion_owner'], 'only the owner''s policy');
SELECT policies_are('evidence', 'similarity_exclusion_restore', ARRAY['similarity_exclusion_restore_owner'],
  'only the owner''s policy on the restorations');
SELECT is_empty(
  $$ SELECT r.rolname || ' may execute ' || f
     FROM (SELECT rolname::text FROM pg_roles
           WHERE rolname LIKE 'ductus\_%' AND NOT rolcanlogin AND rolname NOT IN ('ductus_app', 'ductus_identity')
           UNION ALL SELECT 'public') AS r
     CROSS JOIN unnest(ARRAY['app.exclude_similarity_source(text,text,text,text,text,text)',
       'app.restore_similarity_source(text,uuid,text)', 'app.similarity_exclusions(text)']) f
     WHERE has_function_privilege(r.rolname, f, 'EXECUTE') $$,
  'only the web role (and the owner) execute the RPCs');
SELECT is_empty(
  $$ SELECT r.rolname || ' may execute ' || f
     FROM (SELECT rolname::text FROM pg_roles
           WHERE rolname LIKE 'ductus\_%' AND NOT rolcanlogin AND rolname NOT IN ('ductus_identity', 'ductus_evidence')
           UNION ALL SELECT 'public') AS r
     CROSS JOIN unnest(ARRAY['app.similarity_exclusion_add(uuid,uuid,text,text,text,text,text,text,text)',
       'app.similarity_exclusion_restore_add(uuid,uuid,uuid,text,text)', 'app.similarity_exclusions_of(uuid,uuid)',
       'app.similarity_exclusion_lock(uuid,uuid)']) f
     WHERE has_function_privilege(r.rolname, f, 'EXECUTE') $$,
  'the workers belong to the evidence and identity roles only');
SELECT ok(p.prosecdef AND p.proconfig @> ARRAY['search_path=""'], f || ' is SECURITY DEFINER with an empty search_path')
FROM unnest(ARRAY['app.exclude_similarity_source(text,text,text,text,text,text)',
  'app.restore_similarity_source(text,uuid,text)', 'app.similarity_exclusions(text)',
  'app.similarity_exclusion_add(uuid,uuid,text,text,text,text,text,text,text)',
  'app.similarity_exclusion_restore_add(uuid,uuid,uuid,text,text)', 'app.similarity_exclusions_of(uuid,uuid)']) f
JOIN pg_proc p ON p.oid = f::regprocedure;
SELECT ok(NOT has_schema_privilege('ductus_identity', 'app', 'CREATE') AND NOT has_schema_privilege('ductus_evidence', 'app', 'CREATE')
    AND NOT has_schema_privilege('ductus_evidence', 'evidence', 'CREATE')
    AND NOT has_schema_privilege('ductus_evidence', 'institution', 'USAGE')
    AND NOT has_schema_privilege('ductus_evidence', 'identity', 'USAGE')
    AND NOT has_table_privilege('ductus_evidence', 'institution.assignment', 'REFERENCES')
    AND NOT has_table_privilege('ductus_evidence', 'identity.user_account', 'REFERENCES'),
  'after the migration no role keeps CREATE, USAGE or REFERENCES it got for it');
SELECT matches(pg_temp.ask(t.name, format('SELECT count(*) FROM evidence.%I', r.name)), '^42501',
  'session ' || t.name || ' does not read ' || r.name || ' directly')
FROM (VALUES ('ana'), ('vesna')) AS t (name), (VALUES ('similarity_exclusion'), ('similarity_exclusion_restore')) AS r (name);

-- 2. Input.
SELECT matches(pg_temp.exclude('vesna', v.source, v.reason, v.body, p_title => v.title, p_url => v.url), '^ZD422', v.what)
FROM (VALUES
  ('an unknown reason is refused', repeat('a', 16), 'plagiarism', 'Tekst.', 'Naslov', NULL),
  ('no reason is refused', repeat('a', 16), NULL, 'Tekst.', 'Naslov', NULL),
  ('an empty text is refused', repeat('a', 16), 'other', '', 'Naslov', NULL),
  ('a blank text is refused', repeat('a', 16), 'other', E' \n\t ', 'Naslov', NULL),
  ('2001 characters are refused', repeat('a', 16), 'other', repeat('a', 2001), 'Naslov', NULL),
  ('a bidirectional control is refused', repeat('a', 16), 'other', E'Prvi\u202Edrugi', 'Naslov', NULL),
  ('a source id of another shape is refused', 'nije-izvor', 'other', 'Tekst.', 'Naslov', NULL),
  ('no source id is refused', NULL, 'other', 'Tekst.', 'Naslov', NULL),
  ('no title is refused', repeat('a', 16), 'other', 'Tekst.', NULL, NULL),
  ('an address that is not of the web is refused', repeat('a', 16), 'other', 'Tekst.', 'Naslov', 'ftp://izvor.example.invalid/')
) AS v (what, source, reason, body, title, url);

-- 3. Only a reader writes; the owner and the rest do not.
SELECT matches(pg_temp.exclude(a.name, repeat('a', 16)), '^ZD403', a.name || ' excludes nothing of Ana''s work')
FROM (VALUES ('ana'), ('dora'), ('marko'), ('boris'), ('tomo'), ('petra')) AS a (name);
SELECT matches(pg_temp.exclude(t.name, repeat('a', 16)), '^ZD401', 'session ' || t.name || ' is not signed in')
FROM (VALUES ('anon'), ('expired'), ('closed'), ('unknown')) AS t (name);
SELECT matches(pg_temp.exclude('vesna', repeat('a', 16), p_doc => 'doc-nema'), '^ZD403', 'an unknown document: ZD403');
SELECT is((SELECT count(*) FROM evidence.similarity_exclusion), 0::bigint, 'still nothing was saved');

-- 4. Vesna excludes two sources; the same one twice is ZD409.
SELECT is(pg_temp.exclude('vesna', repeat('a', 16)), 'true', 'Vesna excludes a source');
SELECT matches(pg_temp.exclude('vesna', repeat('a', 16), 'other', 'Opet.'), '^ZD409', 'the same source again: ZD409');
SELECT is(pg_temp.exclude('vesna', repeat('b', 16), 'own_earlier_work', 'Studentov blog.', p_url => NULL), 'true',
  'a source without an address may be excluded too');

-- 5. The owner and the reader read the same; nobody else reads anything.
SELECT is(pg_temp.read('ana'), pg_temp.read('vesna'), 'the student reads the same record as the teacher');
SELECT is(pg_temp.read('ana'),
  'aa|Izmišljena stranica|https://izvor.example.invalid/a|assignment_template|Predložak zadatka.|Vesna Izmišljena|teacher|-|-|-,'
  || 'bb|Izmišljena stranica|-|own_earlier_work|Studentov blog.|Vesna Izmišljena|teacher|-|-|-',
  'the source, who and why of each exclusion, in order');
SELECT matches(pg_temp.read(a.name), '^ZD403', a.name || ' reads no exclusions of Ana''s work')
FROM (VALUES ('dora'), ('marko'), ('tomo')) AS a (name);
SELECT matches(pg_temp.read('anon'), '^ZD401', 'no session reads nothing');

-- 6. Restoring: a reader, once, with a reason; then the source may be excluded again.
SELECT matches(pg_temp.restore(a.name, pg_temp.of_source(repeat('a', 16), false)), a.result, a.name || ' restoring')
FROM (VALUES ('ana', '^ZD403'), ('dora', '^ZD403'), ('marko', '^ZD403'), ('tomo', '^ZD403'), ('anon', '^ZD401')) AS a (name, result);
SELECT matches(pg_temp.restore('vesna', pg_temp.of_source(repeat('a', 16), false), ''), '^ZD422', 'a restoration without a reason is refused');
SELECT matches(pg_temp.restore('vesna', gen_random_uuid()), '^ZD403', 'an unknown exclusion: ZD403');
SELECT matches(pg_temp.restore('vesna', pg_temp.of_source(repeat('a', 16), false), p_doc => 'doc-b'), '^ZD403',
  'the exclusion through another work: ZD403');
SELECT is(pg_temp.restore('vesna', pg_temp.of_source(repeat('a', 16), false), 'Ipak nije predložak.'), 'true', 'Vesna restores the source');
SELECT matches(pg_temp.restore('vesna', pg_temp.of_source(repeat('a', 16), true)), '^ZD409', 'the same exclusion restored again: ZD409');
SELECT is(pg_temp.ask('ana', $$ SELECT concat_ws('|', restore_text, restored_by_name, restored_by_role)
    FROM app.similarity_exclusions('doc-a') WHERE source_id = repeat('a', 16) $$),
  'Ipak nije predložak.|Vesna Izmišljena|teacher', 'the student reads who restored it and why');
SELECT is(pg_temp.exclude('vesna', repeat('a', 16), 'quotation', 'Ipak je citat.'), 'true', 'a restored source may be excluded again');
SELECT is(pg_temp.ask('ana', $$ SELECT count(*) FROM app.similarity_exclusions('doc-a') WHERE source_id = repeat('a', 16) $$), '2',
  'both exclusions of the source stay in the record');

-- 7. Never rewritten or removed, not even by the owner of the tables.
SELECT is(pg_temp.ask_as('ductus_evidence', 'anon', v.statement), 'ZD403: report exclusion is append-only', v.what)
FROM (VALUES
  ('no exclusion is deleted', $$ DELETE FROM evidence.similarity_exclusion $$),
  ('no exclusion is rewritten', $$ UPDATE evidence.similarity_exclusion SET reason_text = 'Drugo.' $$),
  ('no restoration is deleted', $$ DELETE FROM evidence.similarity_exclusion_restore $$),
  ('no restoration is rewritten', $$ UPDATE evidence.similarity_exclusion_restore SET restore_text = 'Drugo.' $$)
) AS v (what, statement);

-- 8. The limit: 1000 exclusions of a work.
SET LOCAL ROLE ductus_evidence;
INSERT INTO evidence.similarity_exclusion (institution_id, assignment_id, student_id, document_id, source_id,
  source_title, reason, reason_text, excluded_by, excluded_by_role)
SELECT pg_temp.id('fak_a'), pg_temp.id('z1'), pg_temp.id('ana'), 'doc-a', lpad(to_hex(n), 16, '0'),
       'Izmišljeno', 'other', 'Izmišljeno.', pg_temp.id('vesna'), 'teacher'
  FROM generate_series(1, 997) n;
RESET ROLE;
SELECT is((SELECT count(*) FROM evidence.similarity_exclusion), 1000::bigint, 'the work has 1000 exclusions');
SELECT is(pg_temp.restore('vesna', pg_temp.of_source(repeat('b', 16), false)), 'true', 'a restoration is still possible');
SELECT matches(pg_temp.exclude('vesna', repeat('b', 16), 'other', 'Previše.'), '^ZD422', 'but a 1001st exclusion is refused');

-- 9. The institution's exit package carries both tables.
SELECT is((SELECT count(*)::int FROM app.institution_exit_sources() WHERE source LIKE 'evidence.similarity\_exclusion%'), 2,
  'the exit package carries the record');

SELECT * FROM finish();
ROLLBACK;
