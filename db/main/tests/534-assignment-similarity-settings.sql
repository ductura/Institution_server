-- PODUDARNOST-POSTAVKE-SRV (D-260): the teacher of a course sets how the share of the similarity check is
-- counted for one course assignment (20261229320000). The access matrix: the teacher of the course (Vesna)
-- reads and writes by the assignment; the student owner of a work in it (Ana) and its reader read by the
-- work; the student never reads or writes by the assignment; another student, a teacher of another course,
-- another institution, an unknown assignment or document and no session get ZD404, ZD403 or ZD401. All
-- people and settings are invented.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
SELECT no_plan();

CREATE FUNCTION pg_temp.row_of(p_call text) RETURNS text LANGUAGE sql AS $$
  SELECT format($q$ SELECT coalesce(string_agg(concat_ws('|', array_to_string(categories, '+'), min_words, min_source,
    coalesce(without_source, '-')), ','), 'none') FROM %s $q$, p_call)
$$;
CREATE FUNCTION pg_temp.set_it(p_actor text, p_categories text DEFAULT '{uncited}', p_min_words integer DEFAULT 15,
                               p_min_source numeric DEFAULT 0.5, p_without text DEFAULT 'web', p_assignment uuid DEFAULT pg_temp.id('z1'))
RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, pg_temp.row_of(format('app.set_assignment_similarity_settings(%L, %L::text[], %L::integer, %L::numeric, %L)',
    p_assignment, p_categories, p_min_words, p_min_source, p_without)))
$$;
CREATE FUNCTION pg_temp.read_it(p_actor text, p_assignment uuid DEFAULT pg_temp.id('z1')) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, pg_temp.row_of(format('app.assignment_similarity_settings(%L)', p_assignment)))
$$;
CREATE FUNCTION pg_temp.of_work(p_actor text, p_doc text DEFAULT 'doc-a') RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, pg_temp.row_of(format('app.work_similarity_settings(%L)', p_doc)))
$$;

-- 1. Catalogue.
SELECT ok(c.relrowsecurity AND c.relforcerowsecurity AND c.relowner = 'ductus_identity'::regrole
    AND NOT EXISTS (
      SELECT 1 FROM pg_roles r WHERE r.rolname LIKE 'ductus\_%' AND NOT r.rolcanlogin AND r.rolname <> 'ductus_identity'
        AND has_table_privilege(r.oid, c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE'))
    AND NOT has_table_privilege('public', c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE'),
  'the table has forced RLS, the identity owner and no privilege for another role')
  FROM pg_class c WHERE c.oid = 'institution.assignment_similarity_setting'::regclass;
SELECT policies_are('institution', 'assignment_similarity_setting', ARRAY['assignment_similarity_setting_owner'],
  'only the owner''s policy');
SELECT is_empty(
  $$ SELECT r.rolname || ' may execute ' || f
     FROM (SELECT rolname::text FROM pg_roles
           WHERE rolname LIKE 'ductus\_%' AND NOT rolcanlogin AND rolname NOT IN ('ductus_app', 'ductus_identity')
           UNION ALL SELECT 'public') AS r
     CROSS JOIN unnest(ARRAY['app.assignment_similarity_settings(uuid)', 'app.work_similarity_settings(text)',
       'app.set_assignment_similarity_settings(uuid,text[],integer,numeric,text)']) f
     WHERE has_function_privilege(r.rolname, f, 'EXECUTE') $$,
  'only the web role (and the owner) execute the RPCs');
SELECT ok(p.prosecdef AND p.proconfig @> ARRAY['search_path=""'], f || ' is SECURITY DEFINER with an empty search_path')
FROM unnest(ARRAY['app.assignment_similarity_settings(uuid)', 'app.work_similarity_settings(text)',
  'app.set_assignment_similarity_settings(uuid,text[],integer,numeric,text)']) f
JOIN pg_proc p ON p.oid = f::regprocedure;
SELECT ok(NOT has_schema_privilege('ductus_identity', 'app', 'CREATE') AND NOT has_schema_privilege('ductus_identity', 'institution', 'CREATE'),
  'after the migration the role keeps no CREATE');
SELECT matches(pg_temp.ask(t.name, 'SELECT count(*) FROM institution.assignment_similarity_setting'), '^42501',
  'session ' || t.name || ' does not read the table directly')
FROM (VALUES ('ana'), ('vesna')) AS t (name);

-- 2. Who may, before anything is set.
SELECT is(pg_temp.read_it('vesna'), 'none', 'nothing is set at first');
SELECT is(pg_temp.of_work('ana'), 'none', 'and the student reads that too');
SELECT matches(pg_temp.set_it(a.name), '^ZD404', a.name || ' sets nothing on the assignment of Vesna''s course')
FROM (VALUES ('ana'), ('dora'), ('marko'), ('boris'), ('tomo'), ('petra')) AS a (name);
SELECT matches(pg_temp.read_it(a.name), '^ZD404', a.name || ' does not read them by the assignment')
FROM (VALUES ('ana'), ('dora'), ('marko'), ('boris'), ('tomo'), ('petra')) AS a (name);
SELECT matches(pg_temp.set_it(t.name), '^ZD401', 'session ' || t.name || ' is not signed in')
FROM (VALUES ('anon'), ('expired'), ('closed'), ('unknown')) AS t (name);
SELECT matches(pg_temp.set_it('vesna', p_assignment => a.id), '^ZD404', a.what)
FROM (VALUES ('an unknown assignment', gen_random_uuid()), ('no assignment', NULL),
  ('an assignment of another institution', pg_temp.id('z3'))) AS a (what, id);

-- 3. Input.
SELECT matches(pg_temp.set_it('vesna', v.categories, v.words, v.source, v.without), '^ZD422', v.what)
FROM (VALUES
  ('no kind of match is refused', '{}', 15, 0.5, NULL),
  ('an unknown kind is refused', '{nepoznato}', 15, 0.5, NULL),
  ('an empty element is refused', '{uncited,NULL}', 15, 0.5, NULL),
  ('a kind twice is refused', '{uncited,uncited}', 15, 0.5, NULL),
  ('another number of words is refused', '{uncited}', 9, 0.5, NULL),
  ('no number of words is refused', '{uncited}', NULL, 0.5, NULL),
  ('another part of a source is refused', '{uncited}', 15, 3, NULL),
  ('a part that would be rounded is refused', '{uncited}', 15, 0.96, NULL),
  ('no part of a source is refused', '{uncited}', 15, NULL, NULL),
  ('an unknown kind of source is refused', '{uncited}', 15, 0.5, 'sve')
) AS v (what, categories, words, source, without);
SELECT is((SELECT count(*) FROM institution.assignment_similarity_setting), 0::bigint, 'still nothing was saved');

-- 4. Vesna sets them; Ana reads the same with her work, nobody else does.
SELECT is(pg_temp.set_it('vesna', '{uncited,own-earlier}'), 'uncited+own-earlier|15|0.5|web', 'Vesna sets the settings');
SELECT matches(pg_temp.set_it(a.name, NULL, NULL, NULL, NULL), '^ZD404', a.name || ' cannot reset the settings')
FROM (VALUES ('ana'), ('dora'), ('marko'), ('boris'), ('tomo'), ('petra')) AS a (name);
SELECT matches(pg_temp.set_it('anon', NULL, NULL, NULL, NULL), '^ZD401', 'a reset without a session is refused');
SELECT is(pg_temp.read_it('vesna'), 'uncited+own-earlier|15|0.5|web', 'she reads them back');
SELECT is(pg_temp.of_work('ana'), 'uncited+own-earlier|15|0.5|web', 'the student reads them with her work');
SELECT is(pg_temp.of_work('vesna'), 'uncited+own-earlier|15|0.5|web', 'so does the reader of the work');
SELECT matches(pg_temp.of_work(a.name), '^ZD403', a.name || ' reads nothing of Ana''s work')
FROM (VALUES ('dora'), ('marko'), ('tomo')) AS a (name);
SELECT matches(pg_temp.of_work('anon'), '^ZD401', 'no session reads nothing');
SELECT matches(pg_temp.of_work('vesna', 'doc-nema'), '^ZD403', 'an unknown document: ZD403');
SELECT is(pg_temp.of_work('tomo', 'doc-b'), 'none', 'a work of another assignment has no settings');

-- 5. The same again keeps the time, whatever the order; a change moves it; NULL removes.
UPDATE institution.assignment_similarity_setting SET set_at = '2026-01-01T00:00:00Z';
SELECT is(pg_temp.set_it('vesna', '{own-earlier,uncited}'), 'uncited+own-earlier|15|0.5|web', 'the same settings in another order');
SELECT is((SELECT set_at FROM institution.assignment_similarity_setting), '2026-01-01T00:00:00Z'::timestamptz, 'keep their time');
SELECT is(pg_temp.set_it('vesna', '{uncited}', 8, 0, NULL), 'uncited|8|0.0|-', 'other settings replace them');
SELECT ok((SELECT set_at > '2026-01-01T00:00:00Z' FROM institution.assignment_similarity_setting), 'with a new time');
SELECT is(pg_temp.set_it('vesna', NULL, NULL, NULL, NULL), 'none', 'Vesna removes them');
SELECT is(pg_temp.of_work('ana'), 'none', 'and the student reads none');
SELECT is((SELECT count(*) FROM institution.assignment_similarity_setting), 0::bigint, 'no row is left');

-- 6. The institution's exit package carries the table.
SELECT is((SELECT count(*)::int FROM app.institution_exit_sources() WHERE source = 'institution.assignment_similarity_setting'), 1,
  'the exit package carries the settings');

SELECT * FROM finish();
ROLLBACK;
