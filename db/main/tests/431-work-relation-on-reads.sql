-- ARH-S8b (plan ARHITEKTURA-ULOGA, Constitution C-23; 20261227210000): reading
-- what belongs to a work asks for the same relation as the work itself. The
-- document of a team, the action log of a course, grants and language overrides
-- of a work, granting access to it and a conversation about it follow one rule,
-- institution.actor_course_work.
-- K1/Z1 of institution.inc. Vesna taught from the start; Nina came later; Karlo
-- and Lena were students of K1 and teach there now, Lena once in Ana's team;
-- Marko teaches K2; Dora's work and Karlo's own are older than the later
-- memberships, Ana's is newer. Peer review is in 433. Names are invented.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/institution.inc
\ir fixtures/mentorship.inc
\ir fixtures/work-reach.inc
SELECT no_plan();

INSERT INTO person (name, id, institution_id, faculty)
SELECT n.name, ('00000000-0000-4000-8000-0000000004' || lpad(n.n::text, 2, '0'))::uuid, pg_temp.id('fak_a'), 'fak-a'
  FROM (VALUES ('karlo', 1), ('lena', 2)) AS n (name, n);
INSERT INTO identity.user_account (id, institution_id, oidc_issuer, oidc_subject, hr_edu_person_unique_id)
SELECT p.id, p.institution_id, 'https://issuer.test', 'sub-' || p.name, p.name || '@fak-a.example'
  FROM person p WHERE p.name IN ('karlo', 'lena');
INSERT INTO tok SELECT p.name, repeat(p.letter, 43)
  FROM (VALUES ('karlo', 'k'), ('lena', 'l')) AS p (name, letter);
INSERT INTO ref SELECT p.name, p.id::text FROM person p WHERE p.name IN ('karlo', 'lena');
INSERT INTO identity.session (token_hash, user_id, institution_id, expires_at)
SELECT sha256(convert_to(t.token, 'UTF8')), p.id, p.institution_id, now() + interval '1 hour'
  FROM person p JOIN tok t USING (name) WHERE p.name IN ('karlo', 'lena');
INSERT INTO institution.course_member (course_id, institution_id, user_id, role)
SELECT pg_temp.id('k1'), pg_temp.id('fak_a'), pg_temp.id(s.who), 'student'
  FROM (VALUES ('karlo'), ('lena'), ('boris')) AS s (who);
INSERT INTO ref
SELECT 'doc_' || d.who, '00000000-0000-4000-8000-0000000d0e0' || d.n
  FROM (VALUES ('ana', 1), ('dora', 2), ('karlo', 3)) AS d (who, n);
CREATE FUNCTION pg_temp.val(p_name text) RETURNS text LANGUAGE sql AS $$ SELECT val FROM ref WHERE name = p_name $$;

-- A work on Z1, started now.
CREATE FUNCTION pg_temp.add_work(p_owner text) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE v_id text := pg_temp.val('doc_' || p_owner);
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
-- A team with the shared document held by its first member.
CREATE FUNCTION pg_temp.add_team(p_name text, p_members text[]) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE v_team uuid := gen_random_uuid();
BEGIN
  INSERT INTO ref VALUES (p_name, v_team::text);
  INSERT INTO institution.work_team (id, institution_id, assignment_id, created_by)
  VALUES (v_team, pg_temp.id('fak_a'), pg_temp.id('z1'), pg_temp.id('vesna'));
  INSERT INTO institution.work_team_member_event (institution_id, assignment_id, team_id, student_id, action, actor_id, actor_role)
  SELECT pg_temp.id('fak_a'), pg_temp.id('z1'), v_team, pg_temp.id(m), 'join', pg_temp.id('vesna'), 'teacher'
    FROM unnest(p_members) m;
END $$;
CREATE FUNCTION pg_temp.share(p_name text, p_holder text) RETURNS void
LANGUAGE plpgsql AS $$
BEGIN
  SET LOCAL ROLE ductus_evidence;
  INSERT INTO evidence.team_document (document_id, institution_id, assignment_id, team_id, holder_id)
  VALUES (pg_temp.val('doc_' || p_holder), pg_temp.id('fak_a'), pg_temp.id('z1'), pg_temp.val(p_name)::uuid, pg_temp.id(p_holder));
  RESET ROLE;
END $$;

SELECT pg_temp.add_team('team_ana', ARRAY['ana', 'lena']);
SELECT pg_temp.add_team('team_dora', ARRAY['dora', 'boris']);
-- No one of this team has started a document.
SELECT pg_temp.add_team('team_lena', ARRAY['lena']);
SELECT pg_temp.add_work('dora');
SELECT pg_temp.add_work('karlo');
SELECT pg_temp.share('team_dora', 'dora');
SELECT is(pg_temp.ask('vesna', format($$ SELECT count(institution.set_work_language({z1}, %L, 'en'))::text $$, pg_temp.id(s.who))),
          '1', 'Vesna sets the language of the work of ' || s.who)
  FROM (VALUES ('ana'), ('dora'), ('karlo')) AS s (who);

-- Karlo and Lena stop being students; with Nina they teach K1 from now on.
INSERT INTO institution.work_team_member_event (institution_id, assignment_id, team_id, student_id, action, actor_id, actor_role)
VALUES (pg_temp.id('fak_a'), pg_temp.id('z1'), pg_temp.val('team_ana')::uuid, pg_temp.id('lena'), 'leave', pg_temp.id('vesna'), 'teacher'),
       (pg_temp.id('fak_a'), pg_temp.id('z1'), pg_temp.val('team_lena')::uuid, pg_temp.id('lena'), 'leave', pg_temp.id('vesna'), 'teacher');
SELECT pg_temp.tick();
UPDATE institution.course_member SET member_to = now()
 WHERE course_id = pg_temp.id('k1') AND user_id IN (pg_temp.id('karlo'), pg_temp.id('lena'));
UPDATE institution.institution_role SET confirmed_at = now(), confirmed_by = pg_temp.id('iva')
 WHERE user_id = pg_temp.id('nina');
INSERT INTO institution.institution_role (institution_id, user_id, role, confirmed_by, confirmed_at)
SELECT pg_temp.id('fak_a'), pg_temp.id(t.who), 'teacher', pg_temp.id('iva'), now() FROM (VALUES ('karlo'), ('lena')) AS t (who);
INSERT INTO institution.course_member (course_id, institution_id, user_id, role)
SELECT pg_temp.id('k1'), pg_temp.id('fak_a'), pg_temp.id(t.who), 'teacher' FROM (VALUES ('nina'), ('karlo'), ('lena')) AS t (who);
SELECT pg_temp.tick();
SELECT pg_temp.add_work('ana');
SELECT pg_temp.share('team_ana', 'ana');

-- One change of each team's document.
INSERT INTO institution.work_team_document (id, institution_id, assignment_id, team_id, created_by)
SELECT pg_temp.val('doc_' || t.who)::uuid, pg_temp.id('fak_a'), pg_temp.id('z1'), pg_temp.val('team_' || t.who)::uuid, pg_temp.id(t.who)
  FROM (VALUES ('ana'), ('dora')) AS t (who);
INSERT INTO institution.work_team_document_change (institution_id, assignment_id, team_id, document_id, author_id, content_hash)
SELECT pg_temp.id('fak_a'), pg_temp.id('z1'), pg_temp.val('team_' || t.who)::uuid, pg_temp.val('doc_' || t.who)::uuid, pg_temp.id(t.who), sha256('x')
  FROM (VALUES ('ana'), ('dora')) AS t (who);

-- Which owners' works p_sql gives p_actor, in order, "-" for none, or the refusal.
CREATE FUNCTION pg_temp.reads(p_actor text, p_from text) RETURNS text LANGUAGE sql AS $$
  SELECT coalesce((SELECT string_agg(n.who, ',' ORDER BY n.who)
                     FROM unnest(string_to_array(r, ',')) AS u (key)
                     JOIN (SELECT x.who, x.key FROM (VALUES ('ana'), ('dora'), ('karlo')) AS w (who)
                             CROSS JOIN LATERAL (VALUES (w.who, pg_temp.id(w.who)::text), (w.who, pg_temp.val('doc_' || w.who)),
                                                        (w.who, pg_temp.id('z1') || ':' || pg_temp.id(w.who))) AS x (who, key)) n ON n.key = u.key),
                  CASE WHEN r ~ '^[0-9A-Z]{5}: ' THEN substr(r, 1, 5) ELSE '-' END)
    FROM (SELECT pg_temp.ask(p_actor, p_from) AS r) q
$$;
CREATE FUNCTION pg_temp.log(p_actor text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.reads(p_actor, $q$ SELECT array_to_string(subjects, ',') FROM app.action_log_scope('course', {k1}) $q$)
$$;
CREATE FUNCTION pg_temp.open_works(p_actor text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.reads(p_actor, $q$ SELECT array_to_string(institution.actor_open_work_keys(), ',') $q$)
$$;
-- 'rows' or the refusal, for the record and the changes of a team's document.
CREATE FUNCTION pg_temp.team_doc(p_actor text, p_team text) RETURNS text LANGUAGE sql AS $$
  SELECT string_agg(CASE WHEN r ~ '^[0-9A-Z]{5}: ' THEN substr(r, 1, 5) ELSE 'ok' END, '+' ORDER BY f)
    FROM (SELECT f, pg_temp.ask(p_actor, format('SELECT count(*)::text FROM app.%I({z1}, %L)', f, pg_temp.val(p_team))) AS r
            FROM unnest(ARRAY['team_document_changes', 'team_document_record']) f) x
$$;
CREATE FUNCTION pg_temp.talks(p_who text) RETURNS text LANGUAGE sql AS $$
  SELECT coalesce(string_agg(w.who, ',' ORDER BY w.who), '-') FROM (VALUES ('ana'), ('dora'), ('karlo')) AS w (who)
   WHERE institution.conversation_context_member(pg_temp.id(p_who), NULL, pg_temp.id('z1'), pg_temp.id(w.who))
$$;
CREATE FUNCTION pg_temp.grants(p_actor text, p_student text, p_grantee text) RETURNS text LANGUAGE sql AS $$
  SELECT CASE WHEN r ~ '^[0-9A-Z]{5}: ' THEN substr(r, 1, 5) ELSE 'ok' END
    FROM (SELECT pg_temp.ask(p_actor, format($q$ SELECT institution.grant_work_access({z1}, %L, %L, 'co_mentor',
            '{read_text}', NULL, now() + interval '1 day')::text $q$, pg_temp.id(p_student), pg_temp.id(p_grantee))) AS r) x
$$;

-- 1. The shared document of a team.
SELECT is(pg_temp.team_doc(a.who, 'team_dora'), a.said, 'the older document of Dora''s team: ' || a.who || ' ' || a.said)
  FROM (VALUES ('vesna', 'ok+ok'), ('nina', 'ZD404+ZD404'), ('karlo', 'ZD404+ZD404'), ('lena', 'ZD404+ZD404'), ('marko', 'ZD404+ZD404'),
               ('dora', 'ok+ok'), ('boris', 'ok+ok'), ('ana', 'ZD404+ZD404'), ('iva', 'ZD404+ZD404'), ('anon', 'ZD401+ZD401')) AS a (who, said);
SELECT is(pg_temp.team_doc(a.who, 'team_ana'), a.said, 'the newer document of Ana''s team: ' || a.who || ' ' || a.said)
  FROM (VALUES ('vesna', 'ok+ok'), ('nina', 'ok+ok'), ('karlo', 'ok+ok'), ('lena', 'ZD404+ZD404'), ('marko', 'ZD404+ZD404'), ('ana', 'ok+ok')) AS a (who, said);

-- 3. The action log of the course names only the documents the teacher reads.
SELECT is(pg_temp.log(a.who), a.said, 'the action log of K1 for ' || a.who || ': ' || a.said)
  FROM (VALUES ('vesna', 'ana,dora,karlo'), ('nina', 'ana'), ('karlo', 'ana'), ('lena', '-'),
               ('marko', 'ZD404'), ('ana', 'ZD404'), ('anon', 'ZD401')) AS a (who, said);
SELECT is(pg_temp.ask('nina', $$ SELECT ({k1}::text = ANY (subjects) AND {z1}::text = ANY (subjects))::text FROM app.action_log_scope('course', {k1}) $$),
          'true', 'the course and its assignments stay in the log of every teacher');

-- A later teacher who also has a place in a group reads the works of that group.
INSERT INTO ref VALUES ('g431', '00000000-0000-4000-8000-000000043101');
INSERT INTO institution.seminar_group (id, course_id, institution_id, name, created_by)
VALUES (pg_temp.id('g431'), pg_temp.id('k1'), pg_temp.id('fak_a'), 'Skupina 431', pg_temp.id('vesna'));
INSERT INTO institution.seminar_group_member (group_id, course_id, institution_id, user_id, assigned_by, valid_from)
SELECT pg_temp.id('g431'), pg_temp.id('k1'), pg_temp.id('fak_a'), pg_temp.id(s.who), pg_temp.id('vesna'), now() - interval '1 day'
  FROM (VALUES ('dora'), ('boris')) AS s (who);
INSERT INTO institution.seminar_group_teacher (group_id, course_id, institution_id, user_id, assigned_by, valid_from)
VALUES (pg_temp.id('g431'), pg_temp.id('k1'), pg_temp.id('fak_a'), pg_temp.id('nina'), pg_temp.id('vesna'), now() - interval '1 day');
SELECT is(concat_ws(' | ', pg_temp.log('nina'), pg_temp.open_works('nina'), pg_temp.talks('nina')), 'ana,dora | ana,dora | ana,dora',
          'Nina with a place in Dora''s group: the log, the open works and the conversations');
UPDATE institution.seminar_group_teacher SET valid_to = now() WHERE group_id = pg_temp.id('g431');
SELECT is(pg_temp.log('nina'), 'ana', 'and without it as before');

-- 5. Only who reaches the work grants it, and a grant lasts while they do.
SELECT is(pg_temp.grants(a.who, a.student, a.grantee), a.said, a.who || ' grants the work of ' || a.student || ': ' || a.said)
  FROM (VALUES ('vesna', 'dora', 'marko', 'ok'), ('vesna', 'ana', 'marko', 'ok'), ('nina', 'dora', 'marko', 'ZD403'),
               ('nina', 'ana', 'marko', 'ok'), ('karlo', 'dora', 'marko', 'ZD403'), ('karlo', 'karlo', 'marko', 'ZD403'),
               ('lena', 'ana', 'marko', 'ZD403'), ('lena', 'dora', 'marko', 'ZD403'), ('marko', 'dora', 'vesna', 'ZD403')) AS a (who, student, grantee, said);
UPDATE institution.work_grant SET revoked_at = now(), revoked_by = granted_by;
CREATE FUNCTION pg_temp.granted(p_granter text, p_student text) RETURNS text LANGUAGE plpgsql AS $$
DECLARE v_id uuid; v_said text;
BEGIN
  INSERT INTO institution.work_grant (institution_id, assignment_id, student_id, grantee_id, kind, actions, valid_from, valid_to, granted_by)
  VALUES (pg_temp.id('fak_a'), pg_temp.id('z1'), pg_temp.id(p_student), pg_temp.id('marko'), 'co_mentor', '{read_text}',
          now(), now() + interval '1 day', pg_temp.id(p_granter)) RETURNING id INTO v_id;
  v_said := pg_temp.ask('marko', format($q$ SELECT institution.grant_can('read_text', %L)::text $q$, pg_temp.val('doc_' || p_student)));
  UPDATE institution.work_grant SET revoked_at = now(), revoked_by = granted_by WHERE id = v_id;
  RETURN v_said;
END $$;
SELECT is(pg_temp.granted(a.who, a.student), a.said, 'a grant by ' || a.who || ' for the work of ' || a.student || ' opens it: ' || a.said)
  FROM (VALUES ('vesna', 'dora', 'true'), ('vesna', 'ana', 'true'), ('nina', 'ana', 'true'), ('nina', 'dora', 'false'),
               ('karlo', 'dora', 'false'), ('lena', 'ana', 'false')) AS a (who, student, said);

-- 4. Grants and language overrides are read with the work. A person reads the
-- rows about their own work as its student.
DELETE FROM institution.work_grant;
INSERT INTO institution.work_grant (institution_id, assignment_id, student_id, grantee_id, kind, actions, valid_from, valid_to, granted_by)
SELECT pg_temp.id('fak_a'), pg_temp.id('z1'), pg_temp.id(s.who), pg_temp.id('marko'), 'co_mentor', '{read_text}', now(), now() + interval '1 day', pg_temp.id('vesna')
  FROM (VALUES ('ana'), ('dora')) AS s (who);
SELECT is(pg_temp.reads(a.who, 'SELECT string_agg(student_id::text, '','') FROM institution.work_language_override'), a.said,
          'language overrides ' || a.who || ' reads: ' || a.said)
  FROM (VALUES ('vesna', 'ana,dora,karlo'), ('nina', 'ana'), ('karlo', 'ana,karlo'), ('lena', '-'), ('marko', '-'),
               ('ana', 'ana'), ('dora', 'dora'), ('boris', '-'), ('iva', '-')) AS a (who, said);
SELECT is(pg_temp.reads(a.who, 'SELECT string_agg(student_id::text, '','') FROM institution.work_grant'), a.said,
          'grants ' || a.who || ' reads: ' || a.said)
  FROM (VALUES ('vesna', 'ana,dora'), ('nina', 'ana'), ('karlo', 'ana'), ('lena', '-'), ('marko', 'ana,dora'),
               ('ana', 'ana'), ('dora', 'dora'), ('boris', '-'), ('iva', '-')) AS a (who, said);
SELECT is(pg_temp.open_works(a.who), a.said, 'open works of ' || a.who || ': ' || a.said)
  FROM (VALUES ('vesna', 'ana,dora,karlo'), ('nina', 'ana'), ('karlo', 'ana'), ('lena', '-'), ('marko', '-'),
               ('ana', '-'), ('iva', '-'), ('anon', '-')) AS a (who, said);

-- 7. A conversation about a work, for the named person.
SELECT is(pg_temp.talks(a.who), a.said, 'conversations about the works of Z1 for ' || a.who || ': ' || a.said)
  FROM (VALUES ('vesna', 'ana,dora,karlo'), ('nina', 'ana'), ('karlo', 'ana,karlo'), ('lena', '-'), ('marko', '-'),
               ('ana', 'ana'), ('dora', 'dora'), ('iva', '-')) AS a (who, said);

-- A mentorship that ended opens nothing of its work; the one that lasts does.
SELECT ok(NOT institution.conversation_context_member(pg_temp.id('vesna'), NULL, pg_temp.id('zm2'), pg_temp.id('dora')),
          'the former mentor is in no conversation about the work');
SELECT ok(institution.conversation_context_member(pg_temp.id('marko'), NULL, pg_temp.id('zm1'), pg_temp.id('ana')),
          'the mentor is');
SELECT matches(pg_temp.ask('vesna', $$ SELECT institution.grant_work_access({zm2}, {dora}, {marko}, 'co_mentor', '{read_text}', NULL, now() + interval '1 day')::text $$),
               '^ZD403', 'the former mentor grants no access');
SELECT matches(pg_temp.ask('marko', $$ SELECT institution.grant_work_access({zm1}, {ana}, {vesna}, 'co_mentor', '{read_text}', NULL, now() + interval '1 day')::text $$),
               '^[0-9a-f-]{36}$', 'the mentor grants it');
INSERT INTO institution.work_language_override (institution_id, assignment_id, student_id, work_language, set_by)
VALUES (pg_temp.id('fak_a'), pg_temp.id('zm2'), pg_temp.id('dora'), 'en', pg_temp.id('vesna')),
       (pg_temp.id('fak_a'), pg_temp.id('zm1'), pg_temp.id('ana'), 'en', pg_temp.id('marko'));
SELECT is(pg_temp.ask('vesna', 'SELECT count(*)::text FROM institution.work_language_override WHERE assignment_id = {zm2}'), '0', 'the former mentor reads no override');
SELECT is(pg_temp.ask('marko', 'SELECT count(*)::text FROM institution.work_language_override WHERE assignment_id = {zm1}'), '1', 'the mentor reads it');

-- The holder of the document counts, not another member: Boris has no work of
-- his own, and the relation stays the same when the holder leaves the team.
SELECT is((SELECT count(*) FROM evidence.project WHERE assignment_id = pg_temp.id('z1') AND principal_id = pg_temp.id('boris')), 0::bigint,
          'Boris, a member of Dora''s team, has no work of his own');
INSERT INTO institution.work_team_member_event (institution_id, assignment_id, team_id, student_id, action, actor_id, actor_role)
VALUES (pg_temp.id('fak_a'), pg_temp.id('z1'), pg_temp.val('team_dora')::uuid, pg_temp.id('dora'), 'leave', pg_temp.id('vesna'), 'teacher');
SELECT is(pg_temp.team_doc(a.who, 'team_dora'), a.said, 'the document of the team its holder left: ' || a.who || ' ' || a.said)
  FROM (VALUES ('vesna', 'ok+ok'), ('nina', 'ZD404+ZD404'), ('karlo', 'ZD404+ZD404'), ('lena', 'ZD404+ZD404'), ('marko', 'ZD404+ZD404'),
               ('boris', 'ok+ok')) AS a (who, said);

INSERT INTO institution.work_team_member_event (institution_id, assignment_id, team_id, student_id, action, actor_id, actor_role)
VALUES (pg_temp.id('fak_a'), pg_temp.id('z1'), pg_temp.val('team_dora')::uuid, pg_temp.id('boris'), 'leave', pg_temp.id('vesna'), 'teacher'),
       (pg_temp.id('fak_a'), pg_temp.id('z1'), pg_temp.val('team_ana')::uuid, pg_temp.id('ana'), 'leave', pg_temp.id('vesna'), 'teacher');
SELECT is(pg_temp.team_doc(a.who, a.team), a.said, 'the document of a team without members, ' || a.team || ': ' || a.who || ' ' || a.said)
  FROM (VALUES ('vesna', 'team_dora', 'ok+ok'), ('nina', 'team_dora', 'ZD404+ZD404'), ('karlo', 'team_dora', 'ZD404+ZD404'),
               ('lena', 'team_dora', 'ZD404+ZD404'), ('marko', 'team_dora', 'ZD404+ZD404'),
               ('vesna', 'team_ana', 'ok+ok'), ('nina', 'team_ana', 'ok+ok'), ('lena', 'team_ana', 'ZD404+ZD404'),
               -- Without a holder only the membership of Lena decides.
               ('nina', 'team_lena', 'ok+ok'), ('lena', 'team_lena', 'ZD404+ZD404')) AS a (who, team, said);

-- After the course is handed over (ARH-D4) the new holder reads the works that
-- had started, and the previous holder none.
SELECT is(pg_temp.ask('vesna', $$ SELECT 'ok' FROM institution.set_course_holder({k1}, {vesna}) $$), 'ok', 'Vesna holds K1');
-- She was an assistant once.
INSERT INTO institution.course_assistant (course_id, institution_id, user_id)
VALUES (pg_temp.id('k1'), pg_temp.id('fak_a'), pg_temp.id('vesna'));
SELECT matches(pg_temp.ask('iva', $$ SELECT institution.hand_over_course({k1}, {marko}, {vesna})::text $$), '^[0-9a-f-]{36}$', 'Iva hands K1 over to Marko');
SELECT is(concat_ws(' | ', pg_temp.team_doc(a.who, 'team_dora'), pg_temp.log(a.who),
                    pg_temp.reads(a.who, 'SELECT string_agg(student_id::text, '','') FROM institution.work_language_override WHERE assignment_id = {z1}'),
                    pg_temp.open_works(a.who), pg_temp.talks(a.who), pg_temp.grants(a.who, 'dora', 'nina')), a.said,
          'after the handover ' || a.who || ' reads: ' || a.said)
  FROM (VALUES ('marko', 'ok+ok | ana,dora,karlo | ana,dora,karlo | ana,dora,karlo | ana,dora,karlo | ok'),
               ('vesna', 'ZD404+ZD404 | ZD404 | - | - | - | ZD403'),
               ('nina', 'ZD404+ZD404 | ana | ana | ana | ana | ZD403')) AS a (who, said);

-- A place in a group is given with its effect or refused, never without either:
-- only the holder takes back an assistant whose place ended. The new place opens
-- the works started after it.
CREATE FUNCTION pg_temp.places(p_who text) RETURNS text LANGUAGE sql AS $$
  SELECT concat_ws(' | ', (SELECT count(*) FROM institution.seminar_group_teacher t
                            WHERE t.group_id = pg_temp.id('g431') AND t.user_id = pg_temp.id(p_who) AND t.valid_to IS NULL),
                   (SELECT x.revoked_at IS NULL FROM institution.course_assistant x WHERE x.course_id = pg_temp.id('k1') AND x.user_id = pg_temp.id(p_who)))
$$;
SELECT is(pg_temp.ask('iva', 'SELECT institution.assign_group_teacher({g431}, {vesna})::text'), 'ZD422: the assistant place has ended',
          'the administrator gives no place that would open nothing');
SELECT is(pg_temp.places('vesna'), '0 | f', 'and none is written');
SELECT is(pg_temp.ask('marko', 'SELECT institution.assign_group_teacher({g431}, {vesna})::text'), 'true', 'the holder gives it');
SELECT is(pg_temp.places('vesna'), '1 | t', 'with the place of the assistant');
SELECT is(pg_temp.ask('iva', 'SELECT institution.assign_group_teacher({g431}, {vesna})::text'), 'false', 'a second time changes nothing');
SELECT pg_temp.tick();
INSERT INTO ref VALUES ('doc_boris', '00000000-0000-4000-8000-0000000d0e04');
SELECT pg_temp.add_work('boris');
SELECT is(pg_temp.can('vesna', pg_temp.val('doc_' || a.who)), a.said, 'Vesna in the group of ' || a.who || ': ' || a.said)
  FROM (VALUES ('boris', 'read,comment,open_fast_path,propose'), ('dora', '-')) AS a (who, said);

-- Karlo and Nina stop teaching K1: a relation that ended is no relation, not
-- even for the newer work, although the boundary alone refuses them nothing. The
-- grant Nina still reads is the one Marko gave her above.
UPDATE institution.course_member SET member_to = clock_timestamp()
 WHERE course_id = pg_temp.id('k1') AND user_id IN (pg_temp.id('nina'), pg_temp.id('karlo')) AND role = 'teacher' AND member_to IS NULL;
SELECT is(concat_ws(' | ', pg_temp.team_doc(a.who, 'team_ana'), pg_temp.team_doc(a.who, 'team_dora'), pg_temp.log(a.who),
                    pg_temp.reads(a.who, 'SELECT string_agg(student_id::text, '','') FROM institution.work_language_override WHERE assignment_id = {z1}'),
                    pg_temp.reads(a.who, 'SELECT string_agg(student_id::text, '','') FROM institution.work_grant WHERE assignment_id = {z1}'),
                    pg_temp.talks(a.who), pg_temp.grants(a.who, 'ana', 'marko'), pg_temp.granted(a.who, 'ana')), a.said,
          'a former teacher of the course, ' || a.who || ': ' || a.said)
  FROM (VALUES ('nina', 'ZD404+ZD404 | ZD404+ZD404 | ZD404 | - | dora | - | ZD403 | false'),
               ('karlo', 'ZD404+ZD404 | ZD404+ZD404 | ZD404 | karlo | - | karlo | ZD403 | false')) AS a (who, said);

SELECT * FROM finish();
ROLLBACK;
