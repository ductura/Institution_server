-- ARH-E5, step 1b (20261227601000): a work template may name the citation style.
-- The template's style goes in front of the institution's, for a submitted work
-- as for one in progress. Personas of institution.inc, all invented: Iva administers fak-a,
-- Vesna teaches K1 (Z1), Ana and Dora are students there; Lea administers fak-b,
-- Petra teaches K3 (Z3) and Tomo is a student there.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/institution.inc
\ir fixtures/mentorship.inc
\ir fixtures/work-reach.inc
\ir fixtures/citation-style.inc
SELECT no_plan();

CREATE FUNCTION pg_temp.publish(p_actor text, p_expected int, p_style text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format('SELECT app.publish_styled_work_template(''essay'', %s, ''["title"]'', ''[{"title":"Uvod","hint":""}]'', %L)::text', p_expected, p_style))
$$;
CREATE FUNCTION pg_temp.publish_first(p_actor text, p_expected int, p_style text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format('SELECT app.publish_work_template(''essay'', %s, ''["title"]'', ''[{"title":"Uvod","hint":""}]'', %L)::text', p_expected, p_style))
$$;
CREATE FUNCTION pg_temp.styles(p_actor text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, $q$ SELECT coalesce(string_agg(version || ':' || coalesce(citation_style, '-'), ' ' ORDER BY version), 'none') FROM app.read_styled_work_template('essay') $q$)
$$;
CREATE FUNCTION pg_temp.setpin(p_actor text, p_assignment text, p_use boolean) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format('SELECT app.set_assignment_template(%L::uuid, %L)::text', pg_temp.id(p_assignment), p_use))
$$;
SELECT pg_temp.add_work('ana', 'fak_a', 'z1');
SELECT pg_temp.add_work('dora', 'fak_a', 'z1');
SELECT pg_temp.add_work('tomo', 'fak_b', 'z3');
SELECT pg_temp.tick();

-- 1. The administrator chooses a style or leaves it to the institution.
SELECT is(pg_temp.styles('iva'), 'none', 'no template yet');
SELECT is(pg_temp.publish('iva', 0, NULL), '1', 'a template without a style');
SELECT is(pg_temp.publish('iva', v.n, v.style), (v.n + 1)::text, 'a template with ' || v.style)
  FROM (VALUES (1, 'fpzg'), (2, 'apa'), (3, 'chicago'), (4, 'ieee'), (5, 'vancouver'), (6, 'fusnote')) AS v (n, style);
SELECT is(pg_temp.styles('iva'), '1:- 2:fpzg 3:apa 4:chicago 5:ieee 6:vancouver 7:fusnote', 'each version reads back its choice, inherited is not fpzg');
SELECT is(pg_temp.publish('iva', 7, v.style), 'ZD422: invalid input', 'refused style: ' || v.style)
  FROM (VALUES ('mla'), ('APA'), ('')) AS v (style);
SELECT is(pg_temp.publish('iva', 6, 'apa'), 'ZD409: conflict', 'a version that is not the latest is a conflict');

-- 2. The first publish knows only fpzg and does not drop a chosen style.
SELECT is(pg_temp.publish_first('iva', 7, 'apa'), 'ZD422: invalid input', 'the first publish still takes only fpzg');
SELECT is(pg_temp.publish_first('iva', 7, NULL), 'ZD422: invalid input', 'and not an empty style');
SELECT is(pg_temp.publish_first('iva', 7, 'fpzg'), '8', 'the first publish adds a version');
SELECT is(right(pg_temp.styles('iva'), 9), '8:fusnote', 'which keeps the style of the version before');
SELECT is(pg_temp.ask('iva', $$ SELECT string_agg(DISTINCT citation_style, ',') FROM app.read_work_template('essay') $$), 'fpzg', 'the first read says fpzg for every version, as before');
SELECT is(pg_temp.publish_first('lea', 0, 'fpzg'), '1', 'the first version through the first publish');
SELECT is(pg_temp.styles('lea'), '1:-', 'inherits, for nobody chose; and fak-b sees only its own');

-- 3. Who may.
SELECT is(pg_temp.styles(a.who) || ' / ' || pg_temp.publish(a.who, 8, 'apa'), a.said || ' / ' || a.said, a.who || ': ' || a.said)
  FROM (VALUES ('vesna', 'ZD403: forbidden'), ('ana', 'ZD403: forbidden'), ('boris', 'ZD403: forbidden'), ('anon', 'ZD401: not authenticated'),
               ('expired', 'ZD401: not authenticated')) AS a (who, said);
SELECT is(pg_temp.ask('iva', $$ SELECT count(*)::text FROM app.read_styled_work_template('novel') $$), 'ZD422: invalid input', 'an unknown work type');

-- 4. The template goes in front of the setting; one that inherits does not.
SELECT pg_temp.style('fak_a', 'iva', NULL, '"apa"', '9 hours');
SELECT is(pg_temp.publish('iva', 8, 'ieee'), '9', 'version 9 names ieee');
SELECT is(pg_temp.both('dora'), 'apa | apa', 'an assignment without a template follows the institution');
SELECT is(pg_temp.setpin('vesna', 'z1', true), '9', 'Vesna pins version 9');
SELECT is(pg_temp.both('dora'), 'ieee | ieee', 'the style of the template goes first');
SELECT is(pg_temp.publish('iva', 9, 'chicago'), '10', 'version 10 names chicago');
SELECT is(pg_temp.both('dora'), 'ieee | ieee', 'a later version changes nothing for a pinned assignment');
SELECT is(pg_temp.setpin('vesna', 'z1', true), '9', 'switching on again keeps version 9');
SELECT is(pg_temp.setpin('petra', 'z3', true), '1', 'Petra pins the version that inherits');
SELECT pg_temp.style('fak_b', 'lea', NULL, '"vancouver"', '9 hours');
SELECT is(pg_temp.both('tomo'), 'vancouver | vancouver', 'a template that inherits leaves the style to its institution');

-- 5. Submitting freezes nothing: the template of now holds for every work.
SELECT pg_temp.submit('ana', 1, '5 hours');
SELECT is(pg_temp.both('ana'), 'ieee | ieee', 'a submitted work reads the pinned template');
SELECT is(pg_temp.setpin('vesna', 'z1', false), '0', 'Vesna removes the template');
SELECT is(pg_temp.both('ana') || ' / ' || pg_temp.both('dora'), 'apa | apa / apa | apa', 'both works follow the institution');
SELECT is(pg_temp.setpin('vesna', 'z1', true), '10', 'pinned again, now version 10');
SELECT is(pg_temp.both('ana') || ' / ' || pg_temp.both('dora'), 'chicago | chicago / chicago | chicago', 'both works get version 10');
SELECT pg_temp.withdraw('ana');
SELECT is(pg_temp.both('ana'), 'chicago | chicago', 'withdrawing changes nothing');
SELECT is(pg_temp.both('tomo'), 'vancouver | vancouver', 'nothing of this reaches the other institution');

-- 6. The functions: definer, fixed search_path, no grant beyond the callers.
SELECT is(
  (SELECT concat_ws(' ', p.prosecdef, 'search_path=""' = ANY (p.proconfig), pg_get_userbyid(p.proowner),
                    has_function_privilege('ductus_app', p.oid, 'EXECUTE'), has_function_privilege('ductus_worker', p.oid, 'EXECUTE'),
                    has_function_privilege('public', p.oid, 'EXECUTE'))
     FROM pg_proc p WHERE p.oid = f.name::regprocedure), f.said, f.name)
  FROM (VALUES ('app.publish_styled_work_template(text,integer,jsonb,jsonb,text)', 't t ductus_identity t f f'),
               ('app.publish_work_template(text,integer,jsonb,jsonb,text)', 't t ductus_identity t f f'),
               ('app.read_styled_work_template(text)', 't t ductus_identity t f f'),
               ('app.citation_style_of(uuid,uuid)', 't t ductus_identity f f f'),
               ('institution.check_next_work_template(text,integer,jsonb,jsonb,boolean)', 't t ductus_identity f f f'),
               ('institution.assignment_template_style(uuid,uuid)', 't t ductus_identity f f f')) AS f (name, said);

SELECT * FROM finish();
ROLLBACK;
