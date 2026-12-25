-- ARH-E5 (20261227380600, 20261227380700): one place says which citation style
-- holds. The student of an assignment and the teacher of a work get the same
-- answer; a submitted work keeps the style that held when it was submitted, a
-- withdrawn or returned one follows the setting until it is submitted again.
-- The two older functions keep naming the current setting, submitted or not.
-- What the history cannot tell is 'fpzg'. K1/Z1 (fak-a) and K3/Z3 (fak-b) of
-- institution.inc. Names are invented.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/institution.inc
\ir fixtures/mentorship.inc
\ir fixtures/work-reach.inc
\ir fixtures/citation-style.inc
SELECT no_plan();

SELECT pg_temp.add_work('ana', 'fak_a', 'z1');
SELECT pg_temp.add_work('dora', 'fak_a', 'z1');
SELECT pg_temp.add_work('tomo', 'fak_b', 'z3');
SELECT pg_temp.tick();

-- 1. Nothing is set: 'fpzg', the default of the catalogue.
SELECT is(pg_temp.both('ana'), 'fpzg | fpzg', 'without a setting both read fpzg');
SELECT is(pg_temp.both('ana', ''), 'fpzg | fpzg', 'and so do the older functions');

-- 2. The institution changes the style twice; Ana submitted in between.
SELECT pg_temp.style('fak_a', 'iva', NULL, '"apa"', '3 hours');
SELECT pg_temp.submit('ana', 1, '2 hours');
SELECT is(pg_temp.both('ana') || ' / ' || pg_temp.both('dora'), 'apa | apa / apa | apa', 'one change: everybody reads it');
SELECT pg_temp.style('fak_a', 'iva', '"apa"', '"chicago"', '1 hour');
SELECT is(pg_temp.both('ana'), 'apa | apa', 'a submitted work keeps the style of the moment it was submitted');
SELECT is(pg_temp.both('ana', ''), 'chicago | chicago', 'the older functions name the current setting for the submitted work');
SELECT is(pg_temp.both('dora'), 'chicago | chicago', 'a work in progress follows the change at once');
-- The same through the real writer, whose history row the freeze reads.
SELECT isnt(pg_temp.ask('iva', $$ SELECT settings.set_value('institution', NULL, 'citation.style', '"ieee"')::text $$), NULL, 'the administrator sets ieee');
SELECT is(pg_temp.both('ana') || ' / ' || pg_temp.both('dora'), 'apa | apa / ieee | ieee', 'the real writer changes only the work in progress');
SELECT is(pg_temp.both('ana', '') || ' / ' || pg_temp.both('dora', ''), 'ieee | ieee / ieee | ieee', 'the older functions follow the real writer for both works');
-- Removed: the default again, for the work in progress only.
SELECT isnt(pg_temp.ask('iva', $$ SELECT settings.set_value('institution', NULL, 'citation.style', NULL)::text $$), NULL, 'the administrator removes the setting');
SELECT is(pg_temp.both('ana') || ' / ' || pg_temp.both('dora'), 'apa | apa / fpzg | fpzg', 'a removed setting is the default, not for a submitted work');
SELECT is(pg_temp.both('ana', ''), 'fpzg | fpzg', 'the older functions name the default at once');
SELECT isnt(pg_temp.ask('iva', $$ SELECT settings.set_value('institution', NULL, 'citation.style', '"vancouver"')::text $$), NULL, 'the administrator sets vancouver');

-- 3. Withdrawn, the work follows the setting; submitted again, it keeps the
-- style of the new submission, not of the first one.
SELECT pg_temp.withdraw('ana');
SELECT is(pg_temp.both('ana'), 'vancouver | vancouver', 'a withdrawn work follows the setting again');
SELECT is(pg_temp.both('ana', ''), 'vancouver | vancouver', 'withdrawn, old and new agree');
SELECT pg_temp.submit('ana', 2, '30 minutes');
SELECT is(pg_temp.both('ana'), 'chicago | chicago', 'submitted again, it keeps the style of the second submission');
SELECT is(pg_temp.both('ana', ''), 'vancouver | vancouver', 'submitted again, the older functions still name the setting');

-- 4. Two students, two institutions: neither setting nor history crosses over.
SELECT is(pg_temp.both('tomo'), 'fpzg | fpzg', 'the other institution has no setting');
SELECT pg_temp.submit('tomo', 1, '5 hours');
SELECT pg_temp.style('fak_b', 'lea', NULL, '"fusnote"', '3 hours');
SELECT pg_temp.style('fak_b', 'lea', '"fusnote"', '"apa"', '1 hour');

-- 5. Submitted before the institution first chose: 'fpzg' stays. Returned for
-- revision, the work follows the setting; the next submission keeps its own.
SELECT is(pg_temp.both('tomo'), 'fpzg | fpzg', 'submitted before the first choice, both read fpzg');
SELECT is(pg_temp.both('tomo', ''), 'apa | apa', 'the older functions name the later choice');
SELECT pg_temp.return_work('tomo', 'petra');
SELECT is(pg_temp.both('tomo'), 'apa | apa', 'returned for revision, the work follows the setting');
SELECT is(pg_temp.both('tomo', ''), 'apa | apa', 'returned, old and new agree');
SELECT pg_temp.submit('tomo', 2, '2 hours');
SELECT is(pg_temp.both('tomo') || ' / ' || pg_temp.both('ana') || ' / ' || pg_temp.both('dora'),
          'fusnote | fusnote / chicago | chicago / vancouver | vancouver',
          'the revised work keeps the style of its own submission, each work that of its own institution');
SELECT is(pg_temp.both('tomo', ''), 'apa | apa', 'revised and submitted, the older functions still name the setting');
-- Every submission keeps its own style, the returned one too (20261227479000).
CREATE FUNCTION pg_temp.styles(p_list text) RETURNS text LANGUAGE sql AS $$ SELECT regexp_replace(p_list, '[0-9a-f-]{36}:', '', 'g') $$;
CREATE FUNCTION pg_temp.kept(p_owner text) RETURNS text LANGUAGE sql AS $$
  SELECT string_agg(s.id::text, ' ' ORDER BY s.requested_at, s.id) FROM evidence.submission s WHERE s.principal_id = pg_temp.id(p_owner)
$$;
SELECT is(pg_temp.styles(pg_temp.all_mine('tomo', 'z3')), 'fpzg fusnote', 'the returned submission and the next one, each with its own style');
SELECT is(regexp_replace(pg_temp.all_mine('tomo', 'z3'), ':[a-z]+', '', 'g'), pg_temp.kept('tomo'), 'each under its own id, oldest first');
SELECT is(pg_temp.all_theirs('petra', pg_temp.val('doc_tomo')), pg_temp.all_mine('tomo', 'z3'), 'the teacher reads the same list');
SELECT is(pg_temp.all_mine('dora', 'z1') || ' ' || pg_temp.all_theirs('vesna', pg_temp.val('doc_dora')), '- none',
          'never submitted: nothing for the student, a readable work without a submission for the teacher');

-- 6. Moments the history covers, and those it does not. The resolver itself.
CREATE FUNCTION pg_temp.at(p_ago interval) RETURNS text LANGUAGE sql AS $$
  SELECT settings.institution_citation_style(pg_temp.id('fak_b'), now() - p_ago)
$$;
SELECT is(pg_temp.at('4 hours'), 'fpzg', 'before the first change its old value, here none, is fpzg');
SELECT is(pg_temp.at('3 hours'), 'fusnote', 'a change holds from its own moment');
SELECT is(pg_temp.at('0'), 'apa', 'the last change holds now');
SELECT is(settings.institution_citation_style(pg_temp.id('fak_b'), NULL), 'apa', 'without a moment the stored value');
SELECT is(settings.institution_citation_style(gen_random_uuid(), NULL), 'fpzg', 'an unknown institution is fpzg');

ALTER TABLE settings.change DISABLE TRIGGER change_refuse_row_rewrite;
UPDATE settings.change SET old_value = '"ieee"' WHERE institution_id = pg_temp.id('fak_b') AND new_value = '"fusnote"';
SELECT is(pg_temp.at('4 hours'), 'ieee', 'before the first change the old value it names');
DELETE FROM settings.change WHERE institution_id = pg_temp.id('fak_b');
ALTER TABLE settings.change ENABLE TRIGGER change_refuse_row_rewrite;
SELECT is(pg_temp.at('30 minutes'), 'apa', 'a value without a history holds from its last write');
SELECT is(pg_temp.at('2 hours'), 'fpzg', 'before that write nothing is known, so fpzg and no guess');
SELECT is(pg_temp.both('tomo'), 'fpzg | fpzg', 'and an old submitted work reads fpzg');
-- Two changes at almost the same time: the one that started first waited for
-- the lock and was written second, so its changed_at is the earlier one.
SAVEPOINT reversed;
SELECT pg_temp.style('fak_b', 'lea', '"ieee"', '"apa"', '40 minutes');
SELECT pg_temp.style('fak_b', 'lea', '"apa"', '"vancouver"', '50 minutes');
SELECT is(pg_temp.at('0'), settings.institution_citation_style(pg_temp.id('fak_b'), NULL), 'the change written last holds, as the stored value');
SELECT is(pg_temp.at('0'), 'vancouver', 'the change written last holds, not the one that started last');
SELECT is(pg_temp.at('2 hours'), 'ieee', 'before both, the old value of the one written first');
ROLLBACK TO SAVEPOINT reversed;

-- 7. A team shares one submitted work: the holder, a member who does not hold it
-- and the teacher read the style it was submitted with, whatever is set later.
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
SELECT is(app.team_submission_principal(pg_temp.id('z1'), pg_temp.id('dora')), pg_temp.id('ana'), 'dora is on the team whose work ana holds');
CREATE FUNCTION pg_temp.team(p_kind text DEFAULT 'submitted_') RETURNS text LANGUAGE sql AS $$
  SELECT concat_ws(' ', pg_temp.mine('ana', 'z1', p_kind), pg_temp.mine('dora', 'z1', p_kind),
                   pg_temp.theirs('vesna', pg_temp.val('doc_ana'), p_kind))
$$;
SELECT is(pg_temp.team(), 'chicago chicago chicago', 'the holder, the other member and the teacher read one style');
SELECT isnt(pg_temp.ask('iva', $$ SELECT settings.set_value('institution', NULL, 'citation.style', '"ieee"')::text $$), NULL, 'the administrator sets ieee');
SELECT is(pg_temp.team(), 'chicago chicago chicago', 'a later change reaches none of the three');
SELECT is(pg_temp.team(''), 'ieee ieee ieee', 'the older functions show the later change to all three');
SELECT pg_temp.withdraw('ana');
SELECT is(pg_temp.team(), 'ieee ieee ieee', 'withdrawn, all three follow the setting');
SELECT pg_temp.submit('ana', 3, '30 minutes');
SELECT is(pg_temp.team(), 'chicago chicago chicago', 'submitted again, all three read the style of that submission');
-- Teams switched off after the submission: the holder keeps the submitted work
-- and its style; a member without a document of her own reads the setting.
SAVEPOINT teams_off;
INSERT INTO institution.assignment_team_setting (institution_id, assignment_id, enabled, min_size, max_size, formation, set_by, document_mode)
VALUES (pg_temp.id('fak_a'), pg_temp.id('z1'), false, 2, 4, 'student_choice', pg_temp.id('vesna'), 'shared_document');
SELECT is(pg_temp.team(), 'chicago ieee chicago', 'teams off, the holder still reads the style of the submission');
ROLLBACK TO SAVEPOINT teams_off;
-- The holder left the team: the work stays with the team, she reads the setting.
SAVEPOINT holder_left;
INSERT INTO institution.work_team_member_event (institution_id, assignment_id, team_id, student_id, action, actor_id, actor_role)
VALUES (pg_temp.id('fak_a'), pg_temp.id('z1'), pg_temp.id('team'), pg_temp.id('ana'), 'leave', pg_temp.id('vesna'), 'teacher');
SELECT is(pg_temp.team(), 'ieee chicago chicago', 'the former holder follows the setting, the team and the teacher the submission');
ROLLBACK TO SAVEPOINT holder_left;

-- 8. The six styles pass as stored; anything else is the default.
CREATE FUNCTION pg_temp.stored(p_value jsonb) RETURNS text LANGUAGE plpgsql AS $$
BEGIN
  UPDATE settings.value SET value = p_value WHERE institution_id = pg_temp.id('fak_b') AND key = 'citation.style';
  RETURN settings.institution_citation_style(pg_temp.id('fak_b'), NULL);
END $$;
SELECT is(pg_temp.stored(v.value::jsonb), v.said, 'stored ' || v.value || ' is ' || v.said)
  FROM (VALUES ('"fpzg"', 'fpzg'), ('"apa"', 'apa'), ('"chicago"', 'chicago'), ('"ieee"', 'ieee'), ('"vancouver"', 'vancouver'),
               ('"fusnote"', 'fusnote'), ('"mla"', 'fpzg'), ('"APA"', 'fpzg'), ('7', 'fpzg'), ('["apa"]', 'fpzg'), ('{"a":"apa"}', 'fpzg'),
               ('null', 'fpzg')) AS v (value, said);

-- 9. Who reads. The student through the assignment, never through a role. The
-- older functions let in and refuse the same people.
SELECT is(left(pg_temp.mine(a.who, a.z), 5), a.said, a.who || ' on ' || a.z || ': ' || a.said)
  FROM (VALUES ('dora', 'z1', 'chica'), ('ana', 'zm1', 'ieee'), ('dora', 'zm2', 'ZD403'), ('dora', 'z2', 'ZD403'), ('boris', 'z1', 'ZD403'),
               ('tomo', 'z1', 'ZD403'), ('vesna', 'z1', 'ZD403'), ('iva', 'z1', 'ZD403'), ('anon', 'z1', 'ZD401'),
               ('expired', 'z1', 'ZD401'), ('dora', 'nobody', 'ZD403')) AS a (who, z, said);
SELECT is(left(pg_temp.mine(a.who, a.z, ''), 5), a.said, a.who || ' on ' || a.z || ', current setting: ' || a.said)
  FROM (VALUES ('dora', 'z1', 'ieee'), ('ana', 'zm1', 'ieee'), ('dora', 'zm2', 'ZD403'), ('dora', 'z2', 'ZD403'), ('boris', 'z1', 'ZD403'),
               ('tomo', 'z1', 'ZD403'), ('vesna', 'z1', 'ZD403'), ('iva', 'z1', 'ZD403'), ('anon', 'z1', 'ZD401'),
               ('expired', 'z1', 'ZD401'), ('dora', 'nobody', 'ZD403')) AS a (who, z, said);
-- text-check-config asks after the workspace has shown the assignment: whatever
-- either workspace lists must have an answer, or that route would start failing.
SELECT is(pg_temp.ask(w.who, $$
    SELECT concat_ws(' ', count(*), count(app.my_submitted_citation_style(a.assignment_id)))
      FROM (SELECT assignment_id FROM app.student_workspace()
            UNION ALL SELECT assignment_id FROM app.student_mentored_workspace()) AS a $$), w.said,
    w.who || ': every assignment of the workspace has a style')
  FROM (VALUES ('ana', '2 2'), ('dora', '1 1'), ('tomo', '1 1')) AS w (who, said);
-- The teacher through the work; a foreign work looks like a missing one.
SELECT is(left(pg_temp.theirs(a.who, pg_temp.val('doc_ana')), 7), a.said, a.who || ' on the work of ana: ' || a.said)
  FROM (VALUES ('vesna', 'chicago'), ('marko', '-'), ('nina', '-'), ('iva', '-'), ('dora', '-'), ('ana', '-'), ('petra', '-'),
               ('lea', '-'), ('anon', 'ZD401: '), ('expired', 'ZD401: ')) AS a (who, said);
SELECT is(left(pg_temp.theirs(a.who, pg_temp.val('doc_ana'), ''), 7), a.said, a.who || ' on the work of ana, current setting: ' || a.said)
  FROM (VALUES ('vesna', 'ieee'), ('marko', '-'), ('nina', '-'), ('iva', '-'), ('dora', '-'), ('ana', '-'), ('petra', '-'),
               ('lea', '-'), ('anon', 'ZD401: '), ('expired', 'ZD401: ')) AS a (who, said);
SELECT is(pg_temp.theirs('vesna', d.doc) || pg_temp.theirs('vesna', d.doc, ''), '--', 'no such work: ' || d.doc)
  FROM (VALUES ('00000000-0000-4000-8000-0000000d0eff'), (''), ('not-a-document')) AS d (doc);

-- Every submission: the withdrawn ones are in it, and the same people read it.
SELECT is(pg_temp.styles(pg_temp.all_mine('ana', 'z1')), 'apa chicago chicago', 'two withdrawn submissions keep their styles beside the one that holds');
SELECT is(regexp_replace(pg_temp.all_mine('ana', 'z1'), ':[a-z]+', '', 'g'), pg_temp.kept('ana'), 'the three ids of ana, no other');
SELECT is(left(pg_temp.styles(pg_temp.all_mine(a.who, a.z)), 6), a.said, a.who || ' on ' || a.z || ', every submission: ' || a.said)
  FROM (VALUES ('dora', 'z1', 'apa ch'), ('ana', 'zm1', '-'), ('dora', 'zm2', 'ZD403:'), ('dora', 'z2', 'ZD403:'), ('boris', 'z1', 'ZD403:'),
               ('tomo', 'z1', 'ZD403:'), ('vesna', 'z1', 'ZD403:'), ('iva', 'z1', 'ZD403:'), ('anon', 'z1', 'ZD401:'),
               ('expired', 'z1', 'ZD401:'), ('dora', 'nobody', 'ZD403:')) AS a (who, z, said);
SELECT is(left(pg_temp.styles(pg_temp.all_theirs(a.who, pg_temp.val('doc_ana'))), 6), a.said, a.who || ' on every submission of ana: ' || a.said)
  FROM (VALUES ('vesna', 'apa ch'), ('marko', '-'), ('nina', '-'), ('iva', '-'), ('dora', '-'), ('ana', '-'), ('petra', '-'),
               ('lea', '-'), ('anon', 'ZD401:'), ('expired', 'ZD401:')) AS a (who, said);
SELECT is(pg_temp.all_theirs('vesna', d.doc), '-', 'no such work, no submission: ' || d.doc)
  FROM (VALUES ('00000000-0000-4000-8000-0000000d0eff'), (''), ('not-a-document')) AS d (doc);

-- 10. Graded anonymously: the same one name, nothing else.
INSERT INTO ref VALUES ('open', pg_temp.theirs('vesna', pg_temp.val('doc_ana')));
INSERT INTO collaboration.anonymous_grading_event (institution_id, assignment_id, kind, actor_id)
VALUES (pg_temp.id('fak_a'), pg_temp.id('z1'), 'enabled', pg_temp.id('vesna'));
SELECT is(pg_temp.ask('vesna', $$ SELECT collaboration.anonymous_grading_hides({z1}::uuid)::text $$), 'true', 'the names on z1 are hidden');
SELECT is(pg_temp.theirs('vesna', pg_temp.val('doc_ana')), pg_temp.val('open'), 'anonymous grading changes nothing in the answer');
SELECT is(pg_get_function_result('app.work_submitted_citation_style(text)'::regprocedure), 'text', 'the answer is one text, the name of the style');
SELECT is(pg_get_function_result('app.work_submission_citation_styles(text)'::regprocedure), 'TABLE(assignment_id uuid, submission_id uuid, citation_style text)', 'every submission: no time and no student');

-- 11. The functions: definer, fixed search_path, no grant beyond the callers.
SELECT is(
  (SELECT concat_ws(' ', p.prosecdef, 'search_path=""' = ANY (p.proconfig), pg_get_userbyid(p.proowner),
                    has_function_privilege('ductus_app', p.oid, 'EXECUTE'), has_function_privilege('ductus_identity', p.oid, 'EXECUTE'),
                    has_function_privilege('ductus_evidence', p.oid, 'EXECUTE'))
     FROM pg_proc p WHERE p.oid = f.name::regprocedure), f.said, f.name)
  FROM (VALUES ('app.my_citation_style(uuid)', 't t ductus_identity t t f'),
               ('app.work_citation_style(text)', 't t ductus_identity t t f'),
               ('app.my_submitted_citation_style(uuid)', 't t ductus_identity t t f'),
               ('app.work_submitted_citation_style(text)', 't t ductus_identity t t f'),
               ('app.citation_style_of(uuid,uuid)', 't t ductus_identity f t f'),
               ('settings.institution_citation_style(uuid)', 't t ductus_identity f t f'),
               ('app.citation_style_of(uuid,uuid,uuid)', 't t ductus_identity f t f'),
               ('settings.institution_citation_style(uuid,timestamptz)', 't t ductus_identity f t f'),
               ('app.live_submission_requested_at(uuid,uuid,uuid)', 't t ductus_evidence f t t'),
               ('app.my_submission_citation_styles(uuid)', 't t ductus_identity t t f'),
               ('app.work_submission_citation_styles(text)', 't t ductus_identity t t f'),
               ('app.submission_citation_styles_of(uuid,uuid,uuid)', 't t ductus_identity f t f'),
               ('app.submission_moments(uuid,uuid,uuid)', 't t ductus_evidence f t t')) AS f (name, said);

SELECT * FROM finish();
ROLLBACK;
