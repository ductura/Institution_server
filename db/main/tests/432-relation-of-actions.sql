-- ARH-S8a: sending a score to the learning platform, changing a team and the
-- link of the add-in ask for the relation that reading the work asks for. The
-- whole of each is in 422, 248 and 326. Every person and work is invented.
--
--   Vesna teaches K1 from the start and Ana starts her work on Z1; then Nina
--   joins the teachers as any later member; then Dora starts hers. Boris was a
--   student of K1 in one team with Dora, whose document the team shares, and
--   now teaches K1 too. Marko becomes the holder by a handover.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/institution.inc
\ir fixtures/mentorship.inc
\ir fixtures/work-reach.inc
SELECT no_plan();

CREATE FUNCTION pg_temp.add_work(p_owner text) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  v_id text := 'doc-' || p_owner;
BEGIN
  SET CONSTRAINTS ALL DEFERRED;
  SET LOCAL ROLE ductus_evidence;
  INSERT INTO evidence.project (id, institution_id, assignment_id, principal_id)
  VALUES ('project-' || v_id, pg_temp.id('fak_a'), pg_temp.id('z1'), pg_temp.id(p_owner));
  INSERT INTO evidence.document (id, institution_id, project_id, principal_id, current_content_hash)
  VALUES (v_id, pg_temp.id('fak_a'), 'project-' || v_id, pg_temp.id(p_owner), pg_temp.text_hash());
  INSERT INTO evidence.document_revision (document_id, institution_id, revision, principal_id, content_hash)
  VALUES (v_id, pg_temp.id('fak_a'), 0, pg_temp.id(p_owner), pg_temp.text_hash());
  SET CONSTRAINTS ALL IMMEDIATE;
  RESET ROLE;
END
$$;
-- "ok" or the refusal; the change itself is undone, so every actor meets the same state.
CREATE FUNCTION pg_temp.tried(p_actor text, p_sql text) RETURNS text
LANGUAGE plpgsql AS $$
DECLARE
  v_result text;
BEGIN
  BEGIN
    v_result := pg_temp.ask(p_actor, p_sql);
    RAISE EXCEPTION USING ERRCODE = 'ZZ001';
  EXCEPTION WHEN SQLSTATE 'ZZ001' THEN NULL;
  END;
  RETURN CASE WHEN v_result ~ '^[0-9A-Z]{5}: ' THEN v_result ELSE 'ok' END;
END
$$;
CREATE FUNCTION pg_temp.score(p_actor text, p_student text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.tried(p_actor, format('SELECT app.lti_score_begin({z1}, {%s})::text', p_student))
$$;
CREATE FUNCTION pg_temp.member(p_actor text, p_team text, p_student text, p_action text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.tried(p_actor, format('SELECT ''ok'' FROM app.teacher_team_member({z1}, {%s}, {%s}, %L)', p_team, p_student, p_action))
$$;
CREATE FUNCTION pg_temp.reads(p_actor text, p_owner text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format('SELECT institution.can(''read'', %L)::text', 'doc-' || p_owner))
$$;

-- Setup.
INSERT INTO ref VALUES ('ta', '00000000-0000-4000-8000-000000000432'), ('td', '00000000-0000-4000-8000-000000000433'),
                       ('te', '00000000-0000-4000-8000-000000000434');
INSERT INTO ref SELECT 'h_' || n, encode(sha256(convert_to('demo-' || n, 'UTF8')), 'hex')
  FROM unnest(ARRAY['c1', 'c2', 'c3', 'c4', 'c5', 'c6', 't1', 't2', 't3', 't4']) AS n;
SELECT is(pg_temp.ask('vesna', $$ SELECT 'ok' FROM institution.set_course_holder({k1}, {vesna}) $$), 'ok', 'Vesna holds K1');
INSERT INTO institution.institution_role (institution_id, user_id, role, confirmed_by, confirmed_at)
VALUES (pg_temp.id('fak_a'), pg_temp.id('boris'), 'teacher', pg_temp.id('iva'), now());
UPDATE institution.institution_role SET confirmed_at = now(), confirmed_by = pg_temp.id('iva') WHERE user_id = pg_temp.id('nina');
INSERT INTO institution.assignment_team_setting (institution_id, assignment_id, enabled, min_size, max_size, formation, set_by, document_mode)
VALUES (pg_temp.id('fak_a'), pg_temp.id('z1'), true, 2, 4, 'student_choice', pg_temp.id('vesna'), 'shared_document');
INSERT INTO institution.lti_resource_link (institution_id, issuer, client_id, deployment_id, resource_link_id, assignment_id, lineitem_url, linked_by)
VALUES (pg_temp.id('fak_a'), 'https://lms.invalid', 'client-1', 'dep-1', 'rl-1', pg_temp.id('z1'), 'https://lms.invalid/lineitems/1', pg_temp.id('vesna'));
INSERT INTO institution.lti_account_link (institution_id, issuer, platform_user_id, user_id)
SELECT pg_temp.id('fak_a'), 'https://lms.invalid', 'sub-' || n, pg_temp.id(n) FROM unnest(ARRAY['ana', 'dora']) n;
DO $$ BEGIN PERFORM pg_temp.add_work('ana'); END $$;
SELECT pg_temp.tick();
INSERT INTO institution.course_member (course_id, institution_id, user_id, role)
SELECT pg_temp.id('k1'), pg_temp.id('fak_a'), pg_temp.id(n), 'teacher' FROM unnest(ARRAY['nina', 'boris']) n;
SELECT pg_temp.tick();
DO $$ BEGIN PERFORM pg_temp.add_work('dora'); END $$;
-- The teams: Ana's, Dora's (Boris was in it) and an empty one.
INSERT INTO institution.work_team (id, institution_id, assignment_id, created_by)
SELECT pg_temp.id(t), pg_temp.id('fak_a'), pg_temp.id('z1'), pg_temp.id('vesna') FROM unnest(ARRAY['ta', 'td', 'te']) t;
INSERT INTO institution.work_team_member_event (institution_id, assignment_id, team_id, student_id, action, actor_id, actor_role)
SELECT pg_temp.id('fak_a'), pg_temp.id('z1'), pg_temp.id(e.team), pg_temp.id(e.who), e.action, pg_temp.id('vesna'), 'teacher'
  FROM (VALUES (1, 'ta', 'ana', 'join'), (2, 'td', 'dora', 'join'), (3, 'td', 'boris', 'join'), (4, 'td', 'boris', 'leave'))
       AS e (n, team, who, action) ORDER BY e.n;
SET LOCAL ROLE ductus_evidence;
INSERT INTO evidence.team_document (document_id, institution_id, assignment_id, team_id, holder_id)
VALUES ('doc-dora', pg_temp.id('fak_a'), pg_temp.id('z1'), pg_temp.id('td'), pg_temp.id('dora'));
RESET ROLE;

-- For each teacher and work: reading it, sending its score and changing its team agree.
CREATE FUNCTION pg_temp.agree(p_actor text, p_owner text, p_team text) RETURNS text LANGUAGE sql AS $$
  SELECT concat_ws(' | ', pg_temp.reads(p_actor, p_owner), pg_temp.score(p_actor, p_owner), pg_temp.member(p_actor, p_team, p_owner, 'remove'))
$$;
SELECT is(pg_temp.agree(c.actor, c.owner, c.team), CASE WHEN c.open THEN 'true | ok | ok' ELSE 'false | ZD404: not found | ZD404: not found' END,
  c.actor || ' and the work of ' || c.owner || CASE WHEN c.open THEN ': open' ELSE ': closed' END)
FROM (VALUES (1, 'vesna', 'ana', 'ta', true), (2, 'vesna', 'dora', 'td', true),
             (3, 'nina', 'ana', 'ta', false), (4, 'nina', 'dora', 'td', true),
             (5, 'boris', 'ana', 'ta', false), (6, 'boris', 'dora', 'td', false),
             (7, 'marko', 'ana', 'ta', false), (8, 'petra', 'ana', 'ta', false)) AS c (n, actor, owner, team, open) ORDER BY c.n;

-- Adding: the student's work as well as the team. Ana is on no team first.
INSERT INTO institution.work_team_member_event (institution_id, assignment_id, team_id, student_id, action, actor_id, actor_role)
SELECT pg_temp.id('fak_a'), pg_temp.id('z1'), pg_temp.id(t), pg_temp.id(w), 'leave', pg_temp.id('vesna'), 'teacher'
  FROM (VALUES ('ta', 'ana')) AS e (t, w);
SELECT is(pg_temp.member(c.actor, c.team, 'ana', 'add'), c.want, c.actor || ' adds Ana to ' || c.team)
FROM (VALUES (1, 'vesna', 'te', 'ok'), (2, 'vesna', 'td', 'ok'), (3, 'nina', 'te', 'ZD404: not found'), (4, 'nina', 'td', 'ZD404: not found'),
             (5, 'boris', 'te', 'ZD404: not found'), (6, 'boris', 'td', 'ZD404: not found')) AS c (n, actor, team, want) ORDER BY c.n;
INSERT INTO institution.work_team_member_event (institution_id, assignment_id, team_id, student_id, action, actor_id, actor_role)
VALUES (pg_temp.id('fak_a'), pg_temp.id('z1'), pg_temp.id('ta'), pg_temp.id('ana'), 'join', pg_temp.id('vesna'), 'teacher');

-- A teacher who reaches the work through a seminar group, being a later member too, acts on it.
INSERT INTO ref VALUES ('ga', pg_temp.ask('vesna', $$ SELECT institution.create_seminar_group({k1}, 'Grupa A') $$));
INSERT INTO institution.seminar_group_member (group_id, course_id, institution_id, user_id, assigned_by, valid_from)
VALUES (pg_temp.id('ga'), pg_temp.id('k1'), pg_temp.id('fak_a'), pg_temp.id('ana'), pg_temp.id('vesna'), now() - interval '1 day');
INSERT INTO institution.seminar_group_teacher (group_id, course_id, institution_id, user_id, assigned_by, valid_from)
VALUES (pg_temp.id('ga'), pg_temp.id('k1'), pg_temp.id('fak_a'), pg_temp.id('nina'), pg_temp.id('vesna'), now() - interval '1 day');
SELECT is(pg_temp.agree('nina', 'ana', 'ta'), 'true | ok | ok', 'Nina, now a teacher of Ana''s group from before the work, acts on it');

-- The new holder after a handover, and the previous one.
SELECT matches(pg_temp.ask('iva', $$ SELECT institution.hand_over_course({k1}, {marko}, {vesna})::text $$), '^[0-9a-f-]{36}$', 'K1 is handed over to Marko');
SELECT is(pg_temp.agree('marko', w.owner, w.team), 'true | ok | ok', 'Marko, the new holder, acts on the work of ' || w.owner)
FROM (VALUES ('ana', 'ta'), ('dora', 'td')) AS w (owner, team);
SELECT is(pg_temp.agree('vesna', 'ana', 'ta'), 'false | ZD404: not found | ZD404: not found', 'Vesna no longer');

-- The add-in: a code, a token and a new link live as long as the membership or the mentorship.
CREATE FUNCTION pg_temp.linked(p_student text, p_assignment text, p_code text, p_token text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_student, format('SELECT state FROM app.addin_link_create({%s}, {%s})', p_assignment, p_code)) || ' '
      || pg_temp.ask('anon', format('SELECT source FROM app.addin_pair({%s}, {%s}, ''addin_word'')', p_code, p_token)) || ' '
      || pg_temp.ask('anon', format('SELECT source FROM app.addin_record_add({%s}, ''paste'', NULL, NULL, 7)', p_token))
$$;
CREATE FUNCTION pg_temp.sends(p_token text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask('anon', format('SELECT source FROM app.addin_record_add({%s}, ''paste'', NULL, NULL, 7)', p_token))
$$;
SELECT is(pg_temp.linked('dora', 'z1', 'h_c1', 'h_t1'), 'pending addin_word addin_word', 'Dora, a student of K1, links her work');
SELECT is(pg_temp.linked('ana', 'zm1', 'h_c2', 'h_t2'), 'pending addin_word addin_word', 'Ana, in a mentorship with Marko, links hers');
SELECT is(pg_temp.ask('ana', 'SELECT state FROM app.addin_link_create({z1}, {h_c3})'), 'pending', 'and has a code waiting for the course work');
SELECT is(pg_temp.ask('marko', $$ SELECT institution.remove_student({k1}, {dora})::text $$), 'true', 'Dora is removed from K1');
UPDATE institution.course_member SET member_to = now() WHERE course_id = pg_temp.id('k1') AND user_id = pg_temp.id('ana') AND member_to IS NULL;
SELECT is(pg_temp.sends('h_t2'), 'addin_word', 'the mentorship is open, so its token still sends');
UPDATE institution.mentorship SET ended_at = now() WHERE id = pg_temp.id('ms1');
SELECT is(pg_temp.sends(t), 'ZD401: not authenticated', 'after the end the token sends nothing: ' || t) FROM unnest(ARRAY['h_t1', 'h_t2']) t;
SELECT is(pg_temp.ask('anon', 'SELECT source FROM app.addin_pair({h_c3}, {h_t3}, ''addin_word'')'), 'ZD404: not found', 'nor does the waiting code pair');
SELECT is(pg_temp.ask(c.who, format('SELECT state FROM app.addin_link_create({%s}, {h_c4})', c.z)), 'ZD403: forbidden', c.who || ' asks for a new link on ' || c.z || ' and is refused, not told of a conflict')
FROM (VALUES ('dora', 'z1'), ('ana', 'zm1'), ('ana', 'z1')) AS c (who, z);

SELECT * FROM finish();
ROLLBACK;
