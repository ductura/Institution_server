-- FAK-4-SRV (20261231085000): the citation style somebody chose for a work, by
-- the template of its assignment or by the setting of its institution, and
-- 'nobody' where the older functions say 'fpzg'. The student and the teacher get
-- the same answer; a submitted work keeps the choice of its moment. Otherwise it
-- says what the older functions say. The student of the work chooses a style
-- while nobody else did and nothing is submitted. K1/Z1 (fak-a) and K3/Z3 (fak-b) of
-- institution.inc. Names are invented.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/institution.inc
\ir fixtures/mentorship.inc
\ir fixtures/work-reach.inc
\ir fixtures/citation-style.inc
SELECT no_plan();

-- 'nobody': found, without a chosen style.
CREATE FUNCTION pg_temp.chosen(p_actor text, p_doc text, p_submission text DEFAULT NULL) RETURNS text LANGUAGE sql AS $$
  SELECT coalesce(pg_temp.ask(p_actor, format(
    'SELECT CASE outcome WHEN ''found'' THEN coalesce(citation_style, ''nobody'') ELSE outcome || coalesce(citation_style, '''') END FROM app.work_chosen_citation_style(%L, %L::uuid)',
    p_doc, p_submission)), '-')
$$;
-- The student's own choice beside it: 'none' without one.
CREATE FUNCTION pg_temp.own(p_actor text, p_doc text, p_submission text DEFAULT NULL) RETURNS text LANGUAGE sql AS $$
  SELECT coalesce(pg_temp.ask(p_actor, format(
    'SELECT coalesce(student_style, ''none'') FROM app.work_chosen_citation_style(%L, %L::uuid)', p_doc, p_submission)), '-')
$$;
CREATE FUNCTION pg_temp.choose(p_actor text, p_doc text, p_style text) RETURNS text LANGUAGE sql AS $$
  SELECT coalesce(pg_temp.ask(p_actor, format('SELECT app.set_work_citation_style(%L, %L)', p_doc, p_style)), '-')
$$;
CREATE FUNCTION pg_temp.live(p_owner text) RETURNS text LANGUAGE sql AS $$ SELECT pg_temp.val('live_' || p_owner) $$;
-- What the student and the teacher of the work read, for its submission or for now.
CREATE FUNCTION pg_temp.pair(p_owner text, p_submission text DEFAULT NULL) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.chosen(p_owner, pg_temp.val('doc_' || p_owner), p_submission) || ' | '
      || pg_temp.chosen(CASE p_owner WHEN 'tomo' THEN 'petra' ELSE 'vesna' END, pg_temp.val('doc_' || p_owner), p_submission)
$$;

SELECT pg_temp.add_work('ana', 'fak_a', 'z1');
SELECT pg_temp.add_work('dora', 'fak_a', 'z1');
SELECT pg_temp.add_work('tomo', 'fak_b', 'z3');
SELECT pg_temp.tick();

-- 1. Nobody chose: the older functions say fpzg, this one says nobody.
SELECT is(pg_temp.pair('ana'), 'nobody | nobody', 'without a template and a setting nobody chose');
SELECT is(pg_temp.both('ana'), 'fpzg | fpzg', 'the older functions still say fpzg');
SELECT pg_temp.submit('ana', 1, '5 hours');
SELECT is(pg_temp.pair('ana', pg_temp.live('ana')), 'nobody | nobody', 'and nobody chose for a work submitted then');

-- 2. The setting, at the moment of the submission and now.
SELECT pg_temp.style('fak_a', 'iva', NULL, '"apa"', '4 hours');
SELECT is(pg_temp.pair('ana', pg_temp.live('ana')) || ' / ' || pg_temp.pair('dora'), 'nobody | nobody / apa | apa',
  'a later choice reaches the work in progress, not the submitted one');
SELECT pg_temp.submit('dora', 1, '3 hours');
SELECT pg_temp.style('fak_a', 'iva', '"apa"', '"fpzg"', '2 hours');
SELECT is(pg_temp.pair('dora', pg_temp.live('dora')) || ' / ' || pg_temp.pair('dora'), 'apa | apa / fpzg | fpzg',
  'the submitted work keeps apa; an fpzg somebody chose is a choice');
SELECT isnt(pg_temp.ask('iva', $$ SELECT settings.set_value('institution', NULL, 'citation.style', NULL)::text $$), NULL, 'the administrator removes the setting');
SELECT is(pg_temp.pair('dora', pg_temp.live('dora')) || ' / ' || pg_temp.pair('dora'), 'apa | apa / nobody | nobody',
  'removed through the real writer, nobody chooses any more, not for the submitted work');
SELECT is(pg_temp.pair('tomo'), 'nobody | nobody', 'nothing of this reaches the other institution');

-- 3. A stored value that is no style of ours is nobody's choice.
CREATE FUNCTION pg_temp.stored(p_value jsonb) RETURNS text LANGUAGE plpgsql AS $$
BEGIN
  UPDATE settings.value SET value = p_value WHERE institution_id = pg_temp.id('fak_b') AND key = 'citation.style';
  RETURN pg_temp.chosen('tomo', pg_temp.val('doc_tomo'));
END $$;
SELECT pg_temp.style('fak_b', 'lea', NULL, '"apa"', '3 hours');
SELECT is(pg_temp.stored(v.value::jsonb), v.said, 'stored ' || v.value || ' is ' || v.said)
  FROM (VALUES ('"fpzg"', 'fpzg'), ('"apa"', 'apa'), ('"chicago"', 'chicago'), ('"ieee"', 'ieee'), ('"vancouver"', 'vancouver'),
               ('"fusnote"', 'fusnote'), ('"mla"', 'nobody'), ('"APA"', 'nobody'), ('7', 'nobody'), ('["apa"]', 'nobody'),
               ('null', 'nobody')) AS v (value, said);

-- 4. The same answer as the older resolver at every moment, but for its fpzg.
SELECT is(coalesce(settings.institution_chosen_citation_style(pg_temp.id(f.name), m.at), 'fpzg'),
          settings.institution_citation_style(pg_temp.id(f.name), m.at), f.name || ' at ' || coalesce(m.ago::text, 'the stored value'))
  FROM (VALUES ('fak_a'), ('fak_b')) AS f (name)
  CROSS JOIN (SELECT a.ago, now() - a.ago AS at
                FROM (VALUES (NULL::interval), ('0'), ('1 hour'), ('2 hours'), ('150 minutes'), ('3 hours'), ('4 hours'), ('9 hours')) AS a (ago)) AS m;
SELECT is(settings.institution_chosen_citation_style(gen_random_uuid(), NULL), NULL, 'an unknown institution chose nothing');
SAVEPOINT without_history;
ALTER TABLE settings.change DISABLE TRIGGER change_refuse_row_rewrite;
DELETE FROM settings.change WHERE institution_id = pg_temp.id('fak_b');
UPDATE settings.value SET value = '"ieee"' WHERE institution_id = pg_temp.id('fak_b') AND key = 'citation.style';
SELECT is(settings.institution_chosen_citation_style(pg_temp.id('fak_b'), now() - interval '1 hour'), 'ieee', 'a value without a history holds from its last write');
SELECT is(settings.institution_chosen_citation_style(pg_temp.id('fak_b'), now() - interval '4 hours'), NULL, 'before that write no choice is known');
ROLLBACK TO SAVEPOINT without_history;

-- 5. The template of the assignment goes in front of the setting.
SELECT pg_temp.style('fak_a', 'iva', NULL, '"vancouver"', '90 minutes');
SELECT is(pg_temp.ask('iva', $$ SELECT app.publish_styled_work_template('essay', 0, '["title"]', '[{"title":"Uvod","hint":""}]', 'ieee')::text $$), '1', 'a template that names ieee');
SELECT is(pg_temp.ask('vesna', format('SELECT app.set_assignment_template(%L::uuid, true)::text', pg_temp.id('z1'))), '1', 'Vesna pins it');
SELECT is(pg_temp.pair('dora') || ' / ' || pg_temp.pair('dora', pg_temp.live('dora')), 'ieee | ieee / apa | apa',
  'the template decides now, the submission before it keeps the setting of its moment');
SELECT is(pg_temp.ask('lea', $$ SELECT app.publish_styled_work_template('essay', 0, '["title"]', '[{"title":"Uvod","hint":""}]', NULL)::text $$), '1', 'a template that names no style');
SELECT is(pg_temp.ask('petra', format('SELECT app.set_assignment_template(%L::uuid, true)::text', pg_temp.id('z3'))), '1', 'Petra pins it');
SELECT is(pg_temp.stored('"chicago"'), 'chicago', 'a template that inherits leaves the choice to the setting');
SELECT pg_temp.style('fak_b', 'lea', '"apa"', NULL, '10 minutes');
SELECT is(pg_temp.pair('tomo'), 'nobody | nobody', 'and to nobody without one');

-- 6. A withdrawn and a returned submission keep their choice under their own id.
SELECT pg_temp.withdraw('dora');
SELECT is(pg_temp.pair('dora', pg_temp.live('dora')), 'apa | apa', 'a withdrawn submission');
SELECT pg_temp.return_work('ana', 'vesna');
SELECT is(pg_temp.pair('ana', pg_temp.live('ana')), 'nobody | nobody', 'a returned submission');

-- 7. Who reads: every refusal is the same not_found, only a session decides ZD401.
SELECT is(left(pg_temp.chosen(a.who, pg_temp.val('doc_ana')), 9), a.said, a.who || ' on the work of ana: ' || a.said)
  FROM (VALUES ('ana', 'ieee'), ('vesna', 'ieee'), ('dora', 'not_found'), ('marko', 'not_found'), ('nina', 'not_found'), ('boris', 'not_found'),
               ('iva', 'not_found'), ('petra', 'not_found'), ('tomo', 'not_found'), ('lea', 'not_found'),
               ('anon', 'ZD401: no'), ('expired', 'ZD401: no')) AS a (who, said);
SELECT is(pg_temp.chosen(a.who, pg_temp.val('doc_ana'), pg_temp.live('ana')), a.said, a.who || ' on the submission of ana: ' || a.said)
  FROM (VALUES ('ana', 'nobody'), ('vesna', 'nobody'), ('dora', 'not_found'), ('iva', 'not_found'), ('petra', 'not_found')) AS a (who, said);
SELECT is(pg_temp.chosen('vesna', pg_temp.val('doc_ana'), s.id), 'not_found', 'a submission of ' || s.name)
  FROM (VALUES ('another work the teacher reads too', pg_temp.live('dora')), ('nobody', '00000000-0000-4000-8000-0000000d0eff')) AS s (name, id);
SELECT is(pg_temp.chosen('vesna', d.doc), 'not_found', 'no such work: ' || quote_nullable(d.doc))
  FROM (VALUES ('00000000-0000-4000-8000-0000000d0eff'), (''), (NULL), (' x'), (E'a\nb'), (repeat('x', 257))) AS d (doc);

-- 8. A team: the member who does not hold the work reads what the holder reads.
INSERT INTO institution.assignment_team_setting (institution_id, assignment_id, enabled, min_size, max_size, formation, set_by, document_mode) VALUES
  (pg_temp.id('fak_a'), pg_temp.id('z1'), true, 2, 4, 'student_choice', pg_temp.id('vesna'), 'shared_document');
INSERT INTO ref VALUES ('team', '00000000-0000-4000-8000-0000000d0f01');
INSERT INTO institution.work_team (id, institution_id, assignment_id, created_by)
VALUES (pg_temp.id('team'), pg_temp.id('fak_a'), pg_temp.id('z1'), pg_temp.id('ana'));
INSERT INTO institution.work_team_member_event (institution_id, assignment_id, team_id, student_id, action, actor_id, actor_role)
SELECT pg_temp.id('fak_a'), pg_temp.id('z1'), pg_temp.id('team'), pg_temp.id(m.who), 'join', pg_temp.id('vesna'), 'teacher'
  FROM (VALUES ('ana'), ('dora')) AS m (who);
INSERT INTO evidence.team_document (document_id, institution_id, assignment_id, team_id, holder_id)
VALUES (pg_temp.val('doc_ana'), pg_temp.id('fak_a'), pg_temp.id('z1'), pg_temp.id('team'), pg_temp.id('ana'));
SELECT is(pg_temp.chosen('dora', pg_temp.val('doc_ana')) || ' ' || pg_temp.chosen('dora', pg_temp.val('doc_ana'), pg_temp.live('ana')),
          'ieee nobody', 'the other member, now and for the submission');

-- 9. The choice of the student, on a work of the other institution, where nobody chose.
CREATE FUNCTION pg_temp.trio(p_submission text DEFAULT NULL) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.own('tomo', pg_temp.val('doc_tomo'), p_submission) || ' | ' || pg_temp.own('petra', pg_temp.val('doc_tomo'), p_submission)
      || ' | ' || pg_temp.chosen('tomo', pg_temp.val('doc_tomo'), p_submission)
$$;
CREATE FUNCTION pg_temp.rows() RETURNS text LANGUAGE sql AS $$
  SELECT coalesce(string_agg(coalesce(style, 'back'), ' ' ORDER BY id), 'none') FROM institution.work_citation_style_choice
$$;
SELECT is(pg_temp.trio(), 'none | none | nobody', 'nobody chose yet');
SELECT is(pg_temp.choose('tomo', pg_temp.val('doc_tomo'), s.style), 'saved', 'the student chooses ' || s.style)
  FROM (VALUES ('fpzg'), ('apa'), ('chicago'), ('ieee'), ('vancouver'), ('fusnote')) AS s (style);
SELECT is(pg_temp.trio(), 'fusnote | fusnote | nobody', 'the last one holds, the same for the teacher, and stays apart from the setting');
SELECT is(pg_temp.choose('tomo', pg_temp.val('doc_tomo'), 'fusnote'), 'saved', 'the same choice again');
SELECT is(pg_temp.rows(), 'fpzg apa chicago ieee vancouver fusnote', 'stores nothing');
SELECT is(pg_temp.choose('tomo', pg_temp.val('doc_tomo'), NULL) || ' ' || pg_temp.trio(), 'saved none | none | nobody', 'the student takes it back');
SELECT is(pg_temp.choose('tomo', pg_temp.val('doc_tomo'), 'ieee') || ' ' || pg_temp.trio(), 'saved ieee | ieee | nobody', 'and chooses again');
SELECT is((SELECT concat_ws(' ', institution_id = pg_temp.id('fak_b'), assignment_id = pg_temp.id('z3'), student_id = pg_temp.id('tomo'))
             FROM institution.work_citation_style_choice ORDER BY id DESC LIMIT 1), 't t t', 'under the student, the assignment and the institution of the work');
SELECT is(left(pg_temp.choose('tomo', pg_temp.val('doc_tomo'), s.style), 5), 'ZD422', 'no style of ours: ' || quote_literal(s.style))
  FROM (VALUES ('mla'), ('APA'), (''), (' apa')) AS s (style);
SELECT is(left(pg_temp.choose(a.who, pg_temp.val('doc_tomo'), 'apa'), 9), a.said, a.who || ' cannot choose for tomo: ' || a.said)
  FROM (VALUES ('petra', 'not_found'), ('lea', 'not_found'), ('ana', 'not_found'), ('vesna', 'not_found'), ('dora', 'not_found'),
               ('nina', 'not_found'), ('marko', 'not_found'), ('anon', 'ZD401: no'), ('expired', 'ZD401: no')) AS a (who, said);
SELECT is(pg_temp.choose('dora', pg_temp.val('doc_ana'), 'apa'), 'not_found', 'nor a member of the team that does not hold the work');
SELECT is(pg_temp.choose('tomo', d.doc, 'apa'), 'not_found', 'no such work to choose for: ' || quote_nullable(d.doc))
  FROM (VALUES ('00000000-0000-4000-8000-0000000d0eff'), (''), (NULL), (' x'), (E'a\nb'), (repeat('x', 257))) AS d (doc);
SELECT is(pg_temp.choose('ana', pg_temp.val('doc_ana'), 'apa'), 'conflict', 'the template already names a style');
SELECT is(pg_temp.rows(), 'fpzg apa chicago ieee vancouver fusnote back ieee', 'no refusal stored anything');

-- 10. The setting closes the choice, which stays for the day the setting is gone.
SELECT pg_temp.style('fak_b', 'lea', NULL, '"apa"', '5 minutes');
SELECT is(pg_temp.choose('tomo', pg_temp.val('doc_tomo'), v.style), 'conflict', 'the setting names a style: ' || coalesce(v.style, 'back'))
  FROM (VALUES ('chicago'), (NULL)) AS v (style);
SELECT is(pg_temp.trio(), 'ieee | ieee | apa', 'both are told apart');
SELECT isnt(pg_temp.ask('lea', $$ SELECT settings.set_value('institution', NULL, 'citation.style', NULL)::text $$), NULL, 'the administrator removes the setting');

-- 11. A submission: the choice of its moment, and no change until it is returned or withdrawn.
ALTER TABLE institution.work_citation_style_choice DISABLE TRIGGER work_citation_style_choice_immutable;
UPDATE institution.work_citation_style_choice SET chosen_at = now() - interval '3 hours' + id * interval '1 second';
ALTER TABLE institution.work_citation_style_choice ENABLE TRIGGER work_citation_style_choice_immutable;
SELECT pg_temp.submit('tomo', 1, '1 hour');
SELECT is(pg_temp.choose('tomo', pg_temp.val('doc_tomo'), v.style), 'conflict', 'submitted: ' || coalesce(v.style, 'back'))
  FROM (VALUES ('chicago'), ('ieee'), (NULL)) AS v (style);
SELECT pg_temp.return_work('tomo', 'petra');
SELECT is(pg_temp.choose('tomo', pg_temp.val('doc_tomo'), 'chicago'), 'saved', 'returned, the student chooses again');
SELECT is(pg_temp.trio() || ' / ' || pg_temp.trio(pg_temp.live('tomo')), 'chicago | chicago | nobody / ieee | ieee | apa',
  'the returned submission keeps the choice of its moment, apart from the setting of that moment');

-- 12. Append-only, and in the exit package of the institution.
SELECT throws_ok($$ UPDATE institution.work_citation_style_choice SET style = 'apa' $$, 'ZD403', NULL, 'no row is changed');
SELECT throws_ok($$ DELETE FROM institution.work_citation_style_choice $$, 'ZD403', NULL, 'nor removed');
SELECT throws_ok($$ TRUNCATE institution.work_citation_style_choice $$, 'ZD403', NULL, 'nor all of them');
SELECT is((SELECT count(*)::text FROM app.institution_exit_sources() WHERE source = 'institution.work_citation_style_choice'), '1', 'the exit package names the table once');

-- 13. Rights and shape: one name and an outcome, no time, no student; it writes nothing.
SELECT is(pg_get_function_result('app.work_chosen_citation_style(text,uuid)'::regprocedure), 'TABLE(outcome text, citation_style text, student_style text)', 'no more than the styles');
SELECT is((SELECT concat_ws(' ', p.provolatile, p.prosecdef, pg_get_userbyid(p.proowner), array_to_string(p.proconfig, ',')) FROM pg_proc p
            WHERE p.oid = f.sig::regprocedure), 's t ductus_identity search_path=""', f.sig || ' reads only, as its owner')
  FROM (VALUES ('app.work_chosen_citation_style(text,uuid)'), ('settings.institution_chosen_citation_style(uuid,timestamptz)')) AS f (sig);
SELECT is(has_function_privilege(r.role, f.sig, 'EXECUTE'), r.may AND f.sig LIKE 'app.%', r.role || ' on ' || f.sig)
  FROM (VALUES ('ductus_app', true), ('ductus_test_stranger', false), ('ductus_auth', false), ('ductus_worker', false)) AS r (role, may)
  CROSS JOIN (VALUES ('app.work_chosen_citation_style(text,uuid)'), ('app.set_work_citation_style(text,text)'),
                     ('institution.work_citation_style_choice_at(uuid,uuid,uuid,timestamptz)'), ('settings.institution_chosen_citation_style(uuid,timestamptz)')) AS f (sig);

SELECT * FROM finish();
ROLLBACK;
