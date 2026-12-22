-- ARH-S8a: sending a score to the learning platform, changing a team and the
-- link of the add-in ask for the relation that reading the work asks for. The
-- whole of each is in 422, 248 and 326. Every person and work is invented.
--
--   Vesna teaches K1 from the start and Ana starts her work on Z1; then Nina
--   joins the teachers as any later member; then Dora starts hers. Boris was a
--   student of K1 in one team with Dora, whose document the team shares, and
--   now teaches K1 too. Ivo and Jana are students of K1 with no work of their
--   own; Ivo is in Ana's team, whose document she holds. Marko becomes the holder
--   by a handover. Two open connections are in
--   server/database/work-team/membership-race.pg.integration.test.ts.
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

-- The preview of the grades of Z1 for one student, or of the course when p_assignment is NULL.
CREATE FUNCTION pg_temp.grades(p_actor text, p_student text, p_assignment text DEFAULT '{z1}') RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.tried(p_actor, format('SELECT app.isvu_grade_export_preview({k1}, %s, ARRAY[{%s}]::uuid[])::text', p_assignment, p_student))
$$;

-- Setup.
INSERT INTO person (name, id, institution_id, faculty)
SELECT n.name, ('00000000-0000-4000-8000-0000000002' || lpad(n.n::text, 2, '0'))::uuid, pg_temp.id('fak_a'), 'fak-a'
  FROM (VALUES ('ivo', 1), ('jana', 2)) AS n (name, n);
INSERT INTO identity.user_account (id, institution_id, oidc_issuer, oidc_subject, hr_edu_person_unique_id)
SELECT p.id, p.institution_id, 'https://issuer.test', 'sub-' || p.name, p.name || '@fak-a.example' FROM person p WHERE p.name IN ('ivo', 'jana');
INSERT INTO ref SELECT p.name, p.id::text FROM person p WHERE p.name IN ('ivo', 'jana');
INSERT INTO tok VALUES ('jana', repeat('j', 43));
INSERT INTO identity.session (token_hash, user_id, institution_id, expires_at)
VALUES (sha256(convert_to(repeat('j', 43), 'UTF8')), pg_temp.id('jana'), pg_temp.id('fak_a'), now() + interval '1 hour');
INSERT INTO institution.course_member (course_id, institution_id, user_id, role)
SELECT pg_temp.id('k1'), pg_temp.id('fak_a'), pg_temp.id(n), 'student' FROM unnest(ARRAY['ivo', 'jana']) n;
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
SELECT pg_temp.id('fak_a'), 'https://lms.invalid', 'sub-' || n, pg_temp.id(n) FROM unnest(ARRAY['ana', 'dora', 'ivo']) n;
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
  FROM (VALUES (1, 'ta', 'ana', 'join'), (2, 'td', 'dora', 'join'), (3, 'td', 'boris', 'join'), (4, 'td', 'boris', 'leave'),
                    (5, 'ta', 'ivo', 'join'))
       AS e (n, team, who, action) ORDER BY e.n;
SET LOCAL ROLE ductus_evidence;
INSERT INTO evidence.team_document (document_id, institution_id, assignment_id, team_id, holder_id)
VALUES ('doc-dora', pg_temp.id('fak_a'), pg_temp.id('z1'), pg_temp.id('td'), pg_temp.id('dora')),
       ('doc-ana', pg_temp.id('fak_a'), pg_temp.id('z1'), pg_temp.id('ta'), pg_temp.id('ana'));
RESET ROLE;

-- For each teacher and work: reading it, sending its score, changing its team and
-- previewing its grade agree.
CREATE FUNCTION pg_temp.agree(p_actor text, p_owner text, p_team text) RETURNS text LANGUAGE sql AS $$
  SELECT concat_ws(' | ', pg_temp.reads(p_actor, p_owner), pg_temp.score(p_actor, p_owner), pg_temp.member(p_actor, p_team, p_owner, 'remove'),
                   pg_temp.grades(p_actor, p_owner))
$$;
SELECT is(pg_temp.agree(c.actor, c.owner, c.team), CASE WHEN c.open THEN 'true | ok | ok | ok' ELSE 'false | ZD404: not found | ZD404: not found | ZD404: not found' END,
  c.actor || ' and the work of ' || c.owner || CASE WHEN c.open THEN ': open' ELSE ': closed' END)
FROM (VALUES (1, 'vesna', 'ana', 'ta', true), (2, 'vesna', 'dora', 'td', true),
             (3, 'nina', 'ana', 'ta', false), (4, 'nina', 'dora', 'td', true),
             (5, 'boris', 'ana', 'ta', false),
             (9, 'boris', 'dora', 'td', false)) AS c (n, actor, owner, team, open) ORDER BY c.n;

-- A member without a work of their own stands by the document the team shares.
SELECT is(concat_ws(' | ', pg_temp.score(c.actor, 'ivo'), pg_temp.member(c.actor, 'ta', 'ivo', 'remove'), pg_temp.grades(c.actor, 'ivo')),
  CASE WHEN c.open THEN 'ok | ok | ok' ELSE 'ZD404: not found | ZD404: not found | ZD404: not found' END,
  c.actor || ' and Ivo, a member of Ana''s team' || CASE WHEN c.open THEN ': open' ELSE ': closed' END)
FROM (VALUES (1, 'vesna', true), (2, 'nina', false), (3, 'boris', false)) AS c (n, actor, open) ORDER BY c.n;
SELECT is(pg_temp.grades('nina', 'ana', 'NULL'), 'ok', 'the grade of the whole course asks for the course only');
SELECT is(pg_temp.score('nina', 'jana'), 'ok', 'a student with no work and no team is open to every teacher of the course');

-- Adding: the student's work as well as the team. Ana is on no team first.
INSERT INTO institution.work_team_member_event (institution_id, assignment_id, team_id, student_id, action, actor_id, actor_role)
SELECT pg_temp.id('fak_a'), pg_temp.id('z1'), pg_temp.id(t), pg_temp.id(w), 'leave', pg_temp.id('vesna'), 'teacher'
  FROM (VALUES ('ta', 'ana')) AS e (t, w);
SELECT is(pg_temp.member(c.actor, c.team, 'ana', 'add'), c.want, c.actor || ' adds Ana to ' || c.team)
FROM (VALUES (1, 'vesna', 'te', 'ok'), (2, 'vesna', 'td', 'ok'), (3, 'nina', 'te', 'ZD404: not found'), (4, 'nina', 'td', 'ZD404: not found'),
             (5, 'boris', 'te', 'ZD404: not found'), (6, 'boris', 'td', 'ZD404: not found')) AS c (n, actor, team, want) ORDER BY c.n;
-- Ana, who holds the document, is off the team now; the team still stands by it.
SELECT is(pg_temp.member(c.actor, 'ta', c.who, c.what), c.want, 'Ana off her team: ' || c.actor || ' and ' || c.what || ' ' || c.who)
FROM (VALUES (1, 'vesna', 'ivo', 'remove', 'ok'), (2, 'vesna', 'jana', 'add', 'ok'),
             (3, 'nina', 'ivo', 'remove', 'ZD404: not found'), (4, 'nina', 'jana', 'add', 'ZD404: not found')) AS c (n, actor, who, what, want) ORDER BY c.n;
INSERT INTO institution.work_team_member_event (institution_id, assignment_id, team_id, student_id, action, actor_id, actor_role)
VALUES (pg_temp.id('fak_a'), pg_temp.id('z1'), pg_temp.id('ta'), pg_temp.id('ana'), 'join', pg_temp.id('vesna'), 'teacher');

-- A teacher who reaches the work through a seminar group, being a later member too, acts on it.
INSERT INTO ref VALUES ('ga', pg_temp.ask('vesna', $$ SELECT institution.create_seminar_group({k1}, 'Grupa A') $$));
INSERT INTO institution.seminar_group_member (group_id, course_id, institution_id, user_id, assigned_by, valid_from)
VALUES (pg_temp.id('ga'), pg_temp.id('k1'), pg_temp.id('fak_a'), pg_temp.id('ana'), pg_temp.id('vesna'), now() - interval '1 day');
INSERT INTO institution.seminar_group_teacher (group_id, course_id, institution_id, user_id, assigned_by, valid_from)
VALUES (pg_temp.id('ga'), pg_temp.id('k1'), pg_temp.id('fak_a'), pg_temp.id('nina'), pg_temp.id('vesna'), now() - interval '1 day');
SELECT is(pg_temp.agree('nina', 'ana', 'ta'), 'true | ok | ok | ok', 'Nina, now a teacher of Ana''s group from before the work, acts on it');
INSERT INTO institution.work_team_member_event (institution_id, assignment_id, team_id, student_id, action, actor_id, actor_role)
VALUES (pg_temp.id('fak_a'), pg_temp.id('z1'), pg_temp.id('ta'), pg_temp.id('ana'), 'leave', pg_temp.id('vesna'), 'teacher');
SELECT is(pg_temp.member('nina', 'te', 'ana', 'add'), 'ok', 'and adds Ana to a team');
SELECT is(pg_temp.member('boris', 'te', 'ana', 'add'), 'ZD404: not found', 'Boris, in no group of hers, does not');
INSERT INTO institution.work_team_member_event (institution_id, assignment_id, team_id, student_id, action, actor_id, actor_role)
VALUES (pg_temp.id('fak_a'), pg_temp.id('z1'), pg_temp.id('ta'), pg_temp.id('ana'), 'join', pg_temp.id('vesna'), 'teacher');

-- The new holder after a handover, and the previous one.
SELECT matches(pg_temp.ask('iva', $$ SELECT institution.hand_over_course({k1}, {marko}, {vesna})::text $$), '^[0-9a-f-]{36}$', 'K1 is handed over to Marko');
SELECT is(pg_temp.agree('marko', w.owner, w.team), 'true | ok | ok | ok', 'Marko, the new holder, acts on the work of ' || w.owner)
FROM (VALUES ('ana', 'ta'), ('dora', 'td')) AS w (owner, team);
SELECT is(pg_temp.agree('vesna', 'ana', 'ta'), 'false | ZD404: not found | ZD404: not found | ZD403: forbidden', 'Vesna no longer, nor the course');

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
-- What was received stays the student's own to read, on the course and in the mentorship.
SELECT is(pg_temp.ask(c.who, format('SELECT total::text FROM app.addin_records({%s}, 10) LIMIT 1', c.z)), c.want, c.who || ' still reads the records of ' || c.z)
FROM (VALUES ('dora', 'z1', '1'), ('ana', 'zm1', '2')) AS c (who, z, want);
SELECT is(pg_temp.ask('dora', format('SELECT characters::text FROM app.addin_record_read({z1}, %L)',
    (SELECT r.id FROM institution.addin_record r JOIN institution.addin_link l ON l.id = r.link_id WHERE l.student_id = pg_temp.id('dora')))), '7', 'and each of them');
SELECT is(pg_temp.ask('jana', 'SELECT total::text FROM app.addin_records({zm1}, 10)'), 'ZD403: forbidden', 'nobody reads those of another');

-- A student who returns: the old token stays dead, and the old link is not in the way.
INSERT INTO institution.course_member (course_id, institution_id, user_id, role, member_from)
SELECT pg_temp.id('k1'), pg_temp.id('fak_a'), pg_temp.id(n), 'student', clock_timestamp() FROM unnest(ARRAY['dora', 'ana']) n;
SELECT is(pg_temp.sends('h_t1'), 'ZD401: not authenticated', 'Dora is back; the token of before is not');
SELECT is(pg_temp.ask('anon', 'SELECT source FROM app.addin_pair({h_c3}, {h_t3}, ''addin_word'')'), 'ZD404: not found', 'nor is Ana''s waiting code');
SELECT is(pg_temp.ask('dora', 'SELECT count(*)::text FROM app.addin_link_current({z1})'), '0', 'and she has no current link');
SELECT is(pg_temp.linked('dora', 'z1', 'h_c5', 'h_t4'), 'pending addin_word addin_word', 'she links the work anew');
SELECT is(pg_temp.ask('dora', 'SELECT state FROM app.addin_link_create({z1}, {h_c6})'), 'ZD409: conflict', 'and this link is in the way of another');

-- Disconnecting one's own link needs no open relation.
UPDATE institution.course_member SET member_to = clock_timestamp()
 WHERE course_id = pg_temp.id('k1') AND user_id = pg_temp.id('dora') AND role = 'student' AND member_to IS NULL;
SELECT is(pg_temp.ask('dora', 'SELECT state FROM app.addin_link_revoke({z1})'), 'revoked', 'Dora, off the course again, disconnects her link');
SELECT is(pg_temp.ask('dora', 'SELECT state FROM app.addin_link_revoke({z1})'), 'ZD404: not found', 'and there is no other of hers');
SELECT is(pg_temp.ask('jana', 'SELECT state FROM app.addin_link_revoke({zm1})'), 'ZD403: forbidden', 'nobody disconnects a link of another');

SELECT * FROM finish();
ROLLBACK;
