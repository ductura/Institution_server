-- ARH-SRV-1 (Constitution C-23; 20261227377000): who reads the messages about a
-- work of a team's shared document, and conversations about a work. The
-- correspondence of a holder who left the team is read by the holder and by the
-- teachers who still have a relation to the work; every other message by the
-- members of the moment. Names are invented.
-- K1/Z1 of institution.inc. Dora holds the document of the team of Dora and
-- Boris. Karlo, Lena and Tena are students of K1. Vesna taught from the start;
-- Nina teaches later; Marko teaches K2.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/institution.inc
\ir fixtures/mentorship.inc
\ir fixtures/work-reach.inc
SELECT no_plan();

INSERT INTO person (name, id, institution_id, faculty)
SELECT n.name, ('00000000-0000-4000-8000-0000000004' || lpad(n.n::text, 2, '0'))::uuid, pg_temp.id('fak_a'), 'fak-a'
  FROM (VALUES ('karlo', 1), ('lena', 2), ('tena', 3)) AS n (name, n);
INSERT INTO identity.user_account (id, institution_id, oidc_issuer, oidc_subject, hr_edu_person_unique_id)
SELECT p.id, p.institution_id, 'https://issuer.test', 'sub-' || p.name, p.name || '@fak-a.example'
  FROM person p WHERE p.name IN ('karlo', 'lena', 'tena');
INSERT INTO tok SELECT p.name, repeat(p.letter, 43)
  FROM (VALUES ('karlo', 'k'), ('lena', 'l'), ('tena', 'p')) AS p (name, letter);
INSERT INTO ref SELECT p.name, p.id::text FROM person p WHERE p.name IN ('karlo', 'lena', 'tena');
INSERT INTO identity.session (token_hash, user_id, institution_id, expires_at)
SELECT sha256(convert_to(t.token, 'UTF8')), p.id, p.institution_id, now() + interval '1 hour'
  FROM person p JOIN tok t USING (name) WHERE p.name IN ('karlo', 'lena', 'tena');
INSERT INTO institution.course_member (course_id, institution_id, user_id, role)
SELECT pg_temp.id('k1'), pg_temp.id('fak_a'), pg_temp.id(s.who), 'student'
  FROM (VALUES ('karlo'), ('lena'), ('boris'), ('tena')) AS s (who);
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

INSERT INTO institution.assignment_team_setting (institution_id, assignment_id, enabled, min_size, max_size, formation, set_by, document_mode)
VALUES (pg_temp.id('fak_a'), pg_temp.id('z1'), true, 2, 4, 'student_choice', pg_temp.id('vesna'), 'shared_document');

-- What p_who did in the team, now.
CREATE FUNCTION pg_temp.member(p_who text, p_action text, p_team text DEFAULT 'team_dora') RETURNS void LANGUAGE sql AS $$
  INSERT INTO institution.work_team_member_event (institution_id, assignment_id, team_id, student_id, action, actor_id, actor_role)
  VALUES (pg_temp.id('fak_a'), pg_temp.id('z1'), pg_temp.val(p_team)::uuid, pg_temp.id(p_who), p_action, pg_temp.id('vesna'), 'teacher')
$$;
-- p_who writes the message p_name about Dora's work: 'ok' or the refusal.
CREATE FUNCTION pg_temp.say(p_who text, p_name text) RETURNS text LANGUAGE plpgsql AS $$
DECLARE v text := pg_temp.ask(p_who, format('SELECT message_id::text FROM collaboration.create_work_message(%L, %L)', pg_temp.val('doc_dora'), p_name));
BEGIN
  IF v !~ '^[0-9a-f-]{36}$' THEN RETURN CASE WHEN v ~ '^ZD' THEN left(v, 5) ELSE v END; END IF;
  INSERT INTO ref VALUES ('msg_' || p_name, v);
  RETURN 'ok';
END $$;
CREATE FUNCTION pg_temp.told(p_who text, p_sql text) RETURNS text LANGUAGE sql AS $$
  SELECT CASE WHEN r ~ '^[0-9A-Z]{5}: ' THEN left(r, 5) ELSE coalesce(r, '-') END FROM (SELECT pg_temp.ask(p_who, p_sql) AS r) q
$$;
-- The messages p_who lists, in order.
CREATE FUNCTION pg_temp.work_said(p_who text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.told(p_who, format('SELECT string_agg(body, %L) FROM collaboration.list_work_messages(%L)', ' ', pg_temp.val('doc_dora')))
$$;
-- The messages p_who may mark as seen, by name; their own are never marked.
CREATE FUNCTION pg_temp.marks(p_who text) RETURNS text LANGUAGE plpgsql AS $$
DECLARE v text;
BEGIN
  v := pg_temp.told(p_who, format('SELECT string_agg(item_id::text, %L) FROM collaboration.mark_work_items_seen(%L, %L::text[], %L::uuid[])', ',',
    pg_temp.val('doc_dora'), (SELECT array_agg('message'::text) FROM ref WHERE name LIKE 'msg\_%'), (SELECT array_agg(val) FROM ref WHERE name LIKE 'msg\_%')));
  RETURN coalesce((SELECT string_agg(substr(r.name, 5), ' ' ORDER BY r.name) FROM ref r WHERE r.name LIKE 'msg\_%' AND r.val = ANY (string_to_array(v, ','))), v);
END $$;
-- The messages p_who is told about, by name.
CREATE FUNCTION pg_temp.notices(p_who text) RETURNS text LANGUAGE sql AS $$
  SELECT coalesce((SELECT string_agg(substr(r.name, 5), ' ' ORDER BY r.name) FROM ref r
                     JOIN institution.notification n ON n.event_key = 'message_posted:' || r.val AND n.recipient_id = pg_temp.id(p_who)
                    WHERE r.name LIKE 'msg\_%' AND n.id::text = ANY (string_to_array(
                      pg_temp.ask(p_who, 'SELECT string_agg(id::text, '','') FROM institution.list_message_slot_notifications(NULL)'), ','))), '-')
$$;
-- Whether the notice of p_name was written for p_who at all.
CREATE FUNCTION pg_temp.written(p_who text, p_name text) RETURNS boolean LANGUAGE sql AS $$
  SELECT EXISTS (SELECT 1 FROM institution.notification n
                  WHERE n.recipient_id = pg_temp.id(p_who) AND n.event_key = 'message_posted:' || pg_temp.val('msg_' || p_name))
$$;

SELECT pg_temp.add_work('dora');
-- Asked directly: without a shared document a work's messages are read by its
-- holder alone, whatever its callers check before that.
SELECT is(collaboration.student_reads_work_message(pg_temp.id(a.who), pg_temp.id('fak_a'), pg_temp.id('z1'), pg_temp.id('dora'), now()),
          a.said, 'the message of a work without a shared document is read by ' || a.who || ': ' || a.said)
  FROM (VALUES ('dora', true), ('boris', false), ('vesna', false)) AS a (who, said);
SELECT is(pg_temp.say('dora', '1own'), 'ok', 'Dora writes before there is a team');
SELECT pg_temp.add_team('team_dora', ARRAY['dora', 'boris']);
-- What the holder did before the document was shared closes nothing.
SELECT pg_temp.member('dora', 'leave');
SELECT pg_temp.member('dora', 'join');
SELECT pg_temp.share('team_dora', 'dora');
SELECT is(pg_temp.say(m.who, m.name), 'ok', m.who || ' writes ' || m.name)
  FROM (VALUES (1, 'dora', '2dora'), (2, 'vesna', '3vesna')) AS m (n, who, name) ORDER BY m.n;

SELECT is(pg_temp.work_said(a.who), a.said, 'while Dora holds the document, listed for ' || a.who)
  FROM (VALUES ('dora', '1own 2dora 3vesna'), ('boris', '1own 2dora 3vesna'), ('vesna', '1own 2dora 3vesna'),
               ('tena', 'ZD403'), ('marko', 'ZD403')) AS a (who, said);
SELECT is(pg_temp.notices(a.who), a.said, 'told of the messages of the other side: ' || a.who)
  FROM (VALUES ('dora', '3vesna'), ('vesna', '1own 2dora')) AS a (who, said);
SAVEPOINT held;
SELECT pg_temp.tick();
UPDATE institution.course_member SET member_to = now() WHERE course_id = pg_temp.id('k1') AND user_id = pg_temp.id('dora');
SELECT is(pg_temp.work_said(a.who), a.said, 'after the holder no longer studies the course, listed for ' || a.who)
  FROM (VALUES ('dora', 'ZD403'), ('boris', '-'), ('vesna', '1own 2dora 3vesna')) AS a (who, said);
ROLLBACK TO held;

-- A member who joins while the holder is still there is a member like the others.
SELECT pg_temp.member('karlo', 'join');
SELECT is(pg_temp.work_said('karlo'), '1own 2dora 3vesna', 'a member who joins the holder reads the messages');

-- Dora leaves; Lena, who was never in the team with her, joins.
SELECT pg_temp.member('dora', 'leave');
SELECT pg_temp.member('lena', 'join');
SELECT is(pg_temp.work_said(a.who), a.said, 'after the holder left, listed for ' || a.who)
  FROM (VALUES ('dora', '1own 2dora 3vesna'), ('boris', '-'), ('karlo', '-'), ('lena', '-'),
               ('vesna', '1own 2dora 3vesna'), ('tena', 'ZD403'), ('marko', 'ZD403')) AS a (who, said);
SELECT is(pg_temp.marks(a.who), a.said, 'after the holder left, marked as seen by ' || a.who)
  FROM (VALUES ('dora', '3vesna'), ('boris', '-'), ('karlo', '-'), ('lena', '-'), ('vesna', '1own 2dora'),
               ('tena', 'ZD403'), ('marko', 'ZD403')) AS a (who, said);
SELECT is(pg_temp.notices('dora'), '3vesna', 'the former holder keeps the notice of their correspondence');
SELECT is(pg_temp.told('dora', format('SELECT count(*)::text FROM collaboration.mark_work_items_seen(%L, ARRAY[''message'', %L], ARRAY[%L, %L]::uuid[])',
                                      pg_temp.val('doc_dora'), k.kind, pg_temp.val('msg_3vesna'), pg_temp.val('msg_3vesna'))),
          'ZD403', 'the former holder marks messages only, not with ' || k.kind)
  FROM (VALUES ('comment'), ('revision_request'), ('milestone_revision')) AS k (kind);
SELECT is(pg_temp.say('dora', '9no'), 'ZD403', 'the former holder does not write');

-- What follows is the team's.
SELECT is(pg_temp.say(m.who, m.name), 'ok', m.who || ' writes ' || m.name)
  FROM (VALUES (1, 'vesna', '4vesna')) AS m (n, who, name) ORDER BY m.n;
SELECT is(pg_temp.work_said(a.who), a.said, 'the team''s messages, listed for ' || a.who)
  FROM (VALUES ('dora', '1own 2dora 3vesna'), ('boris', '4vesna'), ('karlo', '4vesna'), ('lena', '4vesna'),
               ('vesna', '1own 2dora 3vesna 4vesna'), ('tena', 'ZD403')) AS a (who, said);
SELECT is(pg_temp.marks(a.who), a.said, 'the team''s messages, marked as seen by ' || a.who)
  FROM (VALUES ('dora', '3vesna'), ('boris', '4vesna'), ('lena', '4vesna')) AS a (who, said);
SELECT is(pg_temp.notices('dora') || ', written: ' || pg_temp.written('dora', '4vesna'), '3vesna, written: false',
          'the former holder is not told of the team''s messages');

-- A holder of another team's document who comes over reads as a member.
SELECT pg_temp.add_team('team_tena', ARRAY['tena']);
INSERT INTO ref VALUES ('doc_tena', '00000000-0000-4000-8000-0000000d0e04');
SELECT pg_temp.add_work('tena');
SELECT pg_temp.share('team_tena', 'tena');
SELECT pg_temp.member('tena', 'leave', 'team_tena');
SELECT pg_temp.member('tena', 'join');
SELECT is(pg_temp.work_said('tena'), '4vesna', 'the holder of another document reads as a member');

-- A member who left reads nothing here.
SELECT pg_temp.member('boris', 'leave');
SELECT is(pg_temp.work_said('boris') || ' ' || pg_temp.marks('boris'), 'ZD403 ZD403', 'a member who left reads nothing');
SELECT pg_temp.member('boris', 'join');
SELECT is(pg_temp.work_said('boris'), '4vesna', 'a member who returns reads the team''s messages');

-- The holder comes back: a member again, whose earlier correspondence stays closed to the others.
SELECT pg_temp.member('dora', 'join');
SELECT is(pg_temp.say(m.who, m.name), 'ok', m.who || ' writes ' || m.name)
  FROM (VALUES (1, 'dora', '5dora'), (2, 'vesna', '6vesna')) AS m (n, who, name) ORDER BY m.n;
SELECT is(pg_temp.work_said(a.who), a.said, 'after the holder came back, listed for ' || a.who)
  FROM (VALUES ('dora', '1own 2dora 3vesna 4vesna 5dora 6vesna'), ('boris', '4vesna 5dora 6vesna'),
               ('lena', '4vesna 5dora 6vesna'), ('vesna', '1own 2dora 3vesna 4vesna 5dora 6vesna')) AS a (who, said);
SELECT is(pg_temp.notices('dora'), '3vesna 6vesna', 'the holder who came back is told again');
SELECT pg_temp.member('dora', 'leave');
SELECT is(pg_temp.work_said(a.who), a.said, 'after the holder left again, listed for ' || a.who)
  FROM (VALUES ('dora', '1own 2dora 3vesna 5dora 6vesna'), ('boris', '4vesna'), ('lena', '4vesna')) AS a (who, said);

-- Teachers: the relation to the work decides, not the course alone.
SELECT pg_temp.tick();
UPDATE institution.institution_role SET confirmed_at = now(), confirmed_by = pg_temp.id('iva') WHERE user_id = pg_temp.id('nina');
INSERT INTO institution.course_member (course_id, institution_id, user_id, role)
VALUES (pg_temp.id('k1'), pg_temp.id('fak_a'), pg_temp.id('nina'), 'teacher');
SELECT is(pg_temp.work_said('nina') || ' ' || pg_temp.marks('nina') || ' ' || pg_temp.notices('nina'), 'ZD403 ZD403 -',
          'a teacher who came after the work was started');
SAVEPOINT taught;
SELECT pg_temp.tick();
UPDATE institution.course_member SET member_to = now() WHERE course_id = pg_temp.id('k1') AND user_id = pg_temp.id('vesna');
SELECT is(pg_temp.work_said('vesna') || ' ' || pg_temp.marks('vesna') || ' ' || pg_temp.notices('vesna'), 'ZD403 ZD403 -',
          'a teacher who no longer teaches the course');
SELECT is(pg_temp.work_said('dora'), '1own 2dora 3vesna 5dora 6vesna', 'the former holder reads on without that teacher');
ROLLBACK TO taught;
SAVEPOINT studied;
SELECT pg_temp.tick();
UPDATE institution.course_member SET member_to = now() WHERE course_id = pg_temp.id('k1') AND user_id = pg_temp.id('dora');
SELECT is(pg_temp.work_said('dora') || ' ' || pg_temp.marks('dora') || ' ' || pg_temp.notices('dora'), 'ZD403 ZD403 -',
          'a former holder who no longer studies the course');
SELECT is(pg_temp.work_said('lena'), '4vesna', 'and the members read what they read before');
ROLLBACK TO studied;

-- A work without a team is its owner's and the teachers'.
SELECT pg_temp.add_work('ana');
SELECT is(pg_temp.told('ana', format('SELECT sender_role FROM collaboration.create_work_message(%L, ''a'')', pg_temp.val('doc_ana'))), 'student', 'Ana writes');
SELECT is(pg_temp.told(a.who, format('SELECT count(*)::text FROM collaboration.list_work_messages(%L)', pg_temp.val('doc_ana'))), a.said,
          'a work without a team, listed for ' || a.who)
  FROM (VALUES ('ana', '1'), ('nina', '1'), ('vesna', '1'), ('lena', 'ZD403')) AS a (who, said);
SELECT is(pg_temp.told('ana', 'SELECT count(*)::text FROM collaboration.list_work_messages(''no-such-work'')'), 'ZD403', 'an unknown work');

-- Conversations about a work and about nothing in particular, both with Vesna.
CREATE FUNCTION pg_temp.talk(p_name text, p_from text, p_to text, p_work text) RETURNS void LANGUAGE sql AS $$
  INSERT INTO ref SELECT 'talk_' || p_name, pg_temp.ask(p_from, format('SELECT conversation_id::text FROM institution.start_conversation(ARRAY[%L]::uuid[], %L, ''x'', NULL, %L)',
    pg_temp.id(p_to), CASE p_name WHEN 'quiet' THEN 'Tihi razgovor' END, p_work))
$$;
SELECT pg_temp.talk('work', 'vesna', 'dora', pg_temp.val('doc_dora'));
SELECT pg_temp.talk('plain', 'vesna', 'dora', NULL);
SELECT pg_temp.talk('quiet', 'vesna', 'dora', pg_temp.val('doc_dora'));
SELECT matches(pg_temp.val('talk_' || t.t), '^[0-9a-f-]{36}$', 'the conversation starts: ' || t.t) FROM (VALUES ('work'), ('plain'), ('quiet')) AS t (t);
INSERT INTO identity.user_away (user_id, institution_id, starts_at, ends_at, note)
SELECT pg_temp.id(a.who), pg_temp.id('fak_a'), now() - interval '1 day', now() + interval '1 day', 'away' FROM (VALUES ('vesna'), ('dora')) AS a (who);
-- What each way into p_talk gives p_who: list, unread, messages, context, away, post, read,
-- archive, the page after it.
CREATE FUNCTION pg_temp.ways(p_who text, p_talk text) RETURNS text LANGUAGE sql AS $$
  SELECT string_agg(CASE WHEN w.sql LIKE '%{t}%' THEN pg_temp.told(p_who, replace(w.sql, '{t}', quote_literal(pg_temp.val('talk_' || p_talk)))) END, ' ' ORDER BY w.n)
    FROM (VALUES (1, 'SELECT count(*)::text FROM institution.my_conversations(NULL) WHERE id = {t}'),
                 (2, 'SELECT count(*)::text FROM institution.conversation_messages({t}, NULL)'),
                 (3, 'SELECT count(*)::text FROM institution.my_conversation_contexts(ARRAY[{t}]::uuid[])'),
                 (4, 'SELECT count(*)::text FROM institution.my_conversation_away(ARRAY[{t}]::uuid[])'),
                 (5, 'SELECT count(institution.post_conversation_message({t}, ''y''))::text'),
                 (6, 'SELECT count(*)::text FROM (SELECT institution.read_conversation({t})) q'),
                 (7, 'SELECT count(*)::text FROM institution.archive_conversation({t}, false)'),
                 (8, 'SELECT (count(*) >= 0)::text FROM institution.my_conversations({t})')) AS w (n, sql)
$$;
SELECT is(pg_temp.ways(a.who, a.talk), a.said, 'while both have the relation: ' || a.who || ', ' || a.talk)
  FROM (VALUES ('dora', 'work', '1 1 1 1 1 1 1 true'), ('vesna', 'work', '1 2 1 1 1 1 1 true'), ('dora', 'plain', '1 1 0 1 1 1 1 true'),
               ('nina', 'work', '0 ZD404 0 0 ZD404 ZD404 ZD404 ZD404'))
    AS a (who, talk, said);
CREATE FUNCTION pg_temp.told_of(p_who text, p_talk text) RETURNS bigint LANGUAGE sql AS $$
  SELECT count(*) FROM institution.notification n WHERE n.recipient_id = pg_temp.id(p_who) AND n.kind = 'conversation_message' AND n.target_id = pg_temp.val('talk_' || p_talk)::uuid
$$;
INSERT INTO ref SELECT 'before_' || t.t, pg_temp.told_of('vesna', t.t)::text FROM (VALUES ('work'), ('plain')) AS t (t);
SELECT pg_temp.tick();
UPDATE institution.course_member SET member_to = now() WHERE course_id = pg_temp.id('k1') AND user_id = pg_temp.id('vesna');
SELECT is(pg_temp.ways(a.who, a.talk), a.said, 'after Vesna''s relation ended: ' || a.who || ', ' || a.talk)
  FROM (VALUES ('vesna', 'work', '0 ZD404 0 0 ZD404 ZD404 ZD404 ZD404'), ('dora', 'work', '1 3 1 0 1 1 1 true'), ('dora', 'plain', '1 2 0 1 1 1 1 true'),
               ('vesna', 'plain', '1 3 0 1 1 1 1 true'))
    AS a (who, talk, said);
SELECT is(pg_temp.told_of('vesna', t.t) - pg_temp.val('before_' || t.t)::bigint, t.n, 'Vesna is told of new messages in the conversation: ' || t.t)
  FROM (VALUES ('work', 0::bigint), ('plain', 1::bigint)) AS t (t, n);
SELECT is(pg_temp.told('dora', format('SELECT count(institution.post_conversation_message(%L, ''z''))::text', pg_temp.val('talk_quiet'))), '1', 'Dora writes on');
SELECT is((SELECT count(*) FROM institution.conversation_away_notice n WHERE n.away_user_id = pg_temp.id('vesna') AND n.conversation_id = pg_temp.val('talk_' || t.t)::uuid),
          t.n, 'the notes of Vesna''s absence written in the conversation: ' || t.t)
  FROM (VALUES ('quiet', 0::bigint), ('plain', 1::bigint)) AS t (t, n);

SELECT * FROM finish();
ROLLBACK;
