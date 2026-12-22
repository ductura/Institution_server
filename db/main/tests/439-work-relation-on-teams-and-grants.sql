-- ARH-S8d (plan ARHITEKTURA-ULOGA, Constitution C-23; 20261227345000): the list
-- of teams and the end of a grant ask for the relation to the work.
-- K1/Z1 of institution.inc. Vesna taught from the start; Nina came later; Karlo
-- was a student of K1 and teaches there now; Marko teaches K2. The works of Dora
-- and Filip are older than the later memberships, Ana's is newer. Boris is in
-- Dora's team, Tena has no team and no work. Names are invented.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/institution.inc
\ir fixtures/work-reach.inc
SELECT no_plan();

INSERT INTO person (name, id, institution_id, faculty)
SELECT n.name, ('00000000-0000-4000-8000-0000000004' || lpad(n.n::text, 2, '0'))::uuid, pg_temp.id('fak_a'), 'fak-a'
  FROM (VALUES ('karlo', 1), ('filip', 2), ('tena', 3)) AS n (name, n);
INSERT INTO identity.user_account (id, institution_id, oidc_issuer, oidc_subject, hr_edu_person_unique_id)
SELECT p.id, p.institution_id, 'https://issuer.test', 'sub-' || p.name, p.name || '@fak-a.example'
  FROM person p WHERE p.name IN ('karlo', 'filip', 'tena');
INSERT INTO tok VALUES ('karlo', repeat('k', 43));
INSERT INTO ref SELECT p.name, p.id::text FROM person p WHERE p.name IN ('karlo', 'filip', 'tena');
INSERT INTO identity.session (token_hash, user_id, institution_id, expires_at)
SELECT sha256(convert_to(t.token, 'UTF8')), p.id, p.institution_id, now() + interval '1 hour'
  FROM person p JOIN tok t USING (name) WHERE p.name = 'karlo';
INSERT INTO institution.course_member (course_id, institution_id, user_id, role)
SELECT pg_temp.id('k1'), pg_temp.id('fak_a'), pg_temp.id(s.who), 'student'
  FROM (VALUES ('karlo'), ('filip'), ('boris'), ('tena')) AS s (who);
INSERT INTO ref
SELECT 'doc_' || d.who, '00000000-0000-4000-8000-0000000d0e0' || d.n
  FROM (VALUES ('ana', 1), ('dora', 2), ('filip', 3)) AS d (who, n);

CREATE FUNCTION pg_temp.add_work(p_owner text) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE v_id text := (SELECT val FROM ref WHERE name = 'doc_' || p_owner);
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
END $$;

INSERT INTO institution.assignment_team_setting (institution_id, assignment_id, enabled, min_size, max_size, formation, set_by, document_mode)
VALUES (pg_temp.id('fak_a'), pg_temp.id('z1'), true, 2, 4, 'student_choice', pg_temp.id('vesna'), 'shared_document');
INSERT INTO ref SELECT 'team_' || t.who, gen_random_uuid()::text FROM (VALUES ('ana'), ('dora'), ('empty')) AS t (who);
INSERT INTO institution.work_team (id, institution_id, assignment_id, created_by)
SELECT pg_temp.id('team_' || t.who), pg_temp.id('fak_a'), pg_temp.id('z1'), pg_temp.id('vesna')
  FROM (VALUES ('ana'), ('dora'), ('empty')) AS t (who);
INSERT INTO institution.work_team_member_event (institution_id, assignment_id, team_id, student_id, action, actor_id, actor_role)
SELECT pg_temp.id('fak_a'), pg_temp.id('z1'), pg_temp.id(m.team), pg_temp.id(m.who), 'join', pg_temp.id('vesna'), 'teacher'
  FROM (VALUES ('team_ana', 'ana'), ('team_dora', 'dora'), ('team_dora', 'boris')) AS m (team, who);
SELECT pg_temp.add_work('dora');
SELECT pg_temp.add_work('filip');
SET LOCAL ROLE ductus_evidence;
INSERT INTO evidence.team_document (document_id, institution_id, assignment_id, team_id, holder_id)
VALUES ((SELECT val FROM ref WHERE name = 'doc_dora'), pg_temp.id('fak_a'), pg_temp.id('z1'), pg_temp.id('team_dora'), pg_temp.id('dora'));
RESET ROLE;

-- Karlo stops being a student; with Nina he teaches K1 from now on.
SELECT pg_temp.tick();
UPDATE institution.course_member SET member_to = now()
 WHERE course_id = pg_temp.id('k1') AND user_id = pg_temp.id('karlo');
UPDATE institution.institution_role SET confirmed_at = now(), confirmed_by = pg_temp.id('iva')
 WHERE user_id = pg_temp.id('nina');
INSERT INTO institution.institution_role (institution_id, user_id, role, confirmed_by, confirmed_at)
VALUES (pg_temp.id('fak_a'), pg_temp.id('karlo'), 'teacher', pg_temp.id('iva'), now());
INSERT INTO institution.course_member (course_id, institution_id, user_id, role)
SELECT pg_temp.id('k1'), pg_temp.id('fak_a'), pg_temp.id(t.who), 'teacher' FROM (VALUES ('nina'), ('karlo')) AS t (who);
SELECT pg_temp.tick();
SELECT pg_temp.add_work('ana');

-- 1. The list: "team: member state, ..." for each team, then the students
-- without one, or the refusal.
CREATE FUNCTION pg_temp.teams(p_actor text) RETURNS text LANGUAGE sql AS $$
  SELECT CASE WHEN r ~ '^[0-9A-Z]{5}: ' THEN substr(r, 1, 5) ELSE
           (SELECT string_agg(coalesce(t.name, 'none') || ': ' || coalesce(p.name || ' ' || x.state, '-'), ', '
                              ORDER BY t.name NULLS LAST, p.name)
              FROM jsonb_to_recordset(r::jsonb) AS x (team uuid, student uuid, state text)
              LEFT JOIN ref t ON t.name LIKE 'team\_%' AND t.val = x.team::text
              LEFT JOIN person p ON p.id = x.student) END
    FROM (SELECT pg_temp.ask(p_actor, $q$ SELECT jsonb_agg(jsonb_build_object('team', team_id, 'student', student_id, 'state', work_state))::text
                                            FROM app.teacher_teams({z1}) $q$) AS r) q
$$;
SELECT is(pg_temp.teams(a.who), a.said, 'the teams of Z1 for ' || a.who)
  FROM (VALUES
    ('vesna', 'team_ana: ana in_progress, team_dora: boris in_progress, team_dora: dora in_progress, team_empty: -, none: filip in_progress, none: tena not_started'),
    ('nina', 'team_ana: ana in_progress, team_empty: -, none: tena not_started'),
    ('karlo', 'team_ana: ana in_progress, team_empty: -, none: tena not_started'),
    ('marko', 'ZD404'), ('ana', 'ZD404'), ('iva', 'ZD404'), ('anon', 'ZD401')) AS a (who, said);

-- The list and the change of a team agree on every team.
CREATE FUNCTION pg_temp.changes(p_actor text, p_team text) RETURNS text LANGUAGE plpgsql AS $$
DECLARE v_said text;
BEGIN
  v_said := pg_temp.ask(p_actor, format('SELECT ''ok'' FROM app.teacher_team_member({z1}, %L, {tena}, ''add'')', pg_temp.id(p_team)));
  RAISE EXCEPTION USING ERRCODE = 'ZT000';
EXCEPTION WHEN SQLSTATE 'ZT000' THEN RETURN left(v_said, 5);
END $$;
SELECT is(pg_temp.changes(w.who, t.team), CASE WHEN pg_temp.teams(w.who) LIKE '%' || t.team || ':%' THEN 'ok' ELSE 'ZD404' END,
          w.who || ' changes ' || t.team || ' as the list has it')
  FROM (VALUES ('vesna'), ('nina'), ('karlo')) AS w (who), (VALUES ('team_ana'), ('team_dora'), ('team_empty')) AS t (team);

-- 2. The end of a grant: the one who granted, or a teacher who reaches the work.
INSERT INTO ref SELECT 'grant_' || g.name, gen_random_uuid()::text FROM (VALUES ('dora'), ('ana'), ('nina')) AS g (name);
INSERT INTO institution.work_grant (id, institution_id, assignment_id, student_id, grantee_id, kind, actions, granted_by, valid_from, valid_to)
SELECT pg_temp.id('grant_' || g.name), pg_temp.id('fak_a'), pg_temp.id('z1'), pg_temp.id(g.student), pg_temp.id(g.grantee), 'co_mentor',
       '{read_text}', pg_temp.id(g.by), now(), now() + interval '1 day'
  FROM (VALUES ('dora', 'dora', 'marko', 'vesna'), ('ana', 'ana', 'marko', 'vesna'), ('nina', 'dora', 'karlo', 'nina')) AS g (name, student, grantee, by);
CREATE FUNCTION pg_temp.ends(p_actor text, p_grant text) RETURNS text LANGUAGE plpgsql AS $$
DECLARE v_said text; v_open boolean;
BEGIN
  v_said := pg_temp.ask(p_actor, format('SELECT institution.revoke_work_access(%L)::text', pg_temp.id(p_grant)));
  v_open := (SELECT g.revoked_at IS NULL FROM institution.work_grant g WHERE g.id = pg_temp.id(p_grant));
  RAISE EXCEPTION USING ERRCODE = 'ZT000';
EXCEPTION WHEN SQLSTATE 'ZT000' THEN RETURN left(v_said, 5) || CASE WHEN v_open THEN ', open' ELSE ', ended' END;
END $$;
SELECT is(pg_temp.ends(a.who, a.grant_name), a.said, a.who || ' ends ' || a.grant_name || ': ' || a.said)
  FROM (VALUES
    ('vesna', 'grant_dora', 'true, ended'), ('nina', 'grant_dora', 'ZD403, open'), ('karlo', 'grant_dora', 'ZD403, open'),
    ('marko', 'grant_dora', 'ZD403, open'), ('dora', 'grant_dora', 'ZD403, open'), ('iva', 'grant_dora', 'ZD403, open'),
    ('vesna', 'grant_ana', 'true, ended'), ('nina', 'grant_ana', 'true, ended'), ('karlo', 'grant_ana', 'true, ended'),
    ('marko', 'grant_ana', 'ZD403, open'),
    -- The one who granted ends their own grant whatever the relation is now.
    ('nina', 'grant_nina', 'true, ended'), ('vesna', 'grant_nina', 'true, ended'), ('karlo', 'grant_nina', 'ZD403, open')) AS a (who, grant_name, said);

SELECT * FROM finish();
ROLLBACK;
