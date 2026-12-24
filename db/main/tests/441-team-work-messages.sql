-- ARH-SRV-1 (Constitution C-23; 20261227378000, 20261227378500): who writes and
-- who is told of a message about a work of a team's shared document, and the
-- messages about a work in the export of one's own data. The people and helpers
-- are those of 440-former-holder-correspondence.sql. Names are invented.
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

-- What the package of p_who's own data holds about works, through the link.
CREATE FUNCTION pg_temp.exported(p_who text) RETURNS text LANGUAGE plpgsql AS $$
DECLARE v jsonb; v_token text := p_who || '-' || gen_random_uuid();
BEGIN
  UPDATE app.my_data_export SET status = 'downloaded', downloaded_at = now(), token_hash = NULL
   WHERE user_id = pg_temp.id(p_who) AND token_hash IS NOT NULL;
  PERFORM pg_temp.ask(p_who, format('SELECT export_id::text FROM app.request_my_data_export(sha256(%L::bytea))', v_token));
  v := pg_temp.ask_as('ductus_app', 'anon', format('SELECT contents::text FROM app.consume_my_data_export(sha256(%L::bytea))', v_token))::jsonb;
  RETURN coalesce((SELECT string_agg(m ->> 'body', ' ' ORDER BY n) FROM jsonb_array_elements(v -> 'workMessages') WITH ORDINALITY AS w (m, n)), '-');
END $$;

SELECT pg_temp.add_work('dora');
SELECT pg_temp.add_team('team_dora', ARRAY['dora', 'boris', 'karlo']);
SELECT pg_temp.share('team_dora', 'dora');

-- Who writes. A member who does not hold the document is refused, not failed.
SELECT is(pg_temp.say(m.who, m.name), m.said, m.who || ' writes about the work: ' || m.name)
  FROM (VALUES (1, 'dora', '1dora', 'ok'), (2, 'vesna', '2vesna', 'ok'), (3, 'boris', 'x', 'ZD403'),
               (4, 'boris', '', 'ZD403'), (5, 'dora', '', 'ZD422'), (6, 'tena', 'x', 'ZD403'), (7, 'marko', 'x', 'ZD403'))
    AS m (n, who, name, said) ORDER BY m.n;
SELECT is(pg_temp.work_said('boris'), '1dora 2vesna', 'a refused member still reads, and nothing of theirs was kept');

-- While the holder is in the team, the holder is told and the members are not.
SELECT is(pg_temp.notices(a.who), a.said, 'while the holder is in the team, told: ' || a.who)
  FROM (VALUES ('dora', '2vesna'), ('boris', '-'), ('karlo', '-'), ('vesna', '1dora')) AS a (who, said);
SELECT ok(NOT pg_temp.written(a.who, '2vesna'), 'and no notice was written for ' || a.who) FROM (VALUES ('boris'), ('karlo'), ('vesna')) AS a (who);

-- A conversation about the work which the holder has started stays theirs.
INSERT INTO ref SELECT 'talk', pg_temp.ask('dora', format('SELECT conversation_id::text FROM institution.start_conversation(ARRAY[%L]::uuid[], NULL, ''x'', NULL, %L)',
  pg_temp.id('vesna'), pg_temp.val('doc_dora')));
CREATE FUNCTION pg_temp.talk_of(p_who text) RETURNS text LANGUAGE sql AS $$
  SELECT string_agg(pg_temp.told(p_who, format(w.sql, pg_temp.val('talk'))), ' ' ORDER BY w.n)
    FROM (VALUES (1, 'SELECT count(*)::text FROM institution.my_conversations(NULL) WHERE id = %L'),
                 (2, 'SELECT count(*)::text FROM institution.conversation_messages(%L, NULL)'),
                 (3, 'SELECT count(*)::text FROM institution.my_conversation_contexts(ARRAY[%L]::uuid[])'),
                 (4, 'SELECT count(institution.post_conversation_message(%L, ''y''))::text')) AS w (n, sql)
$$;
SELECT is(pg_temp.talk_of(a.who), a.said, 'the holder in the team, the conversation for ' || a.who)
  FROM (VALUES (1, 'dora', '1 1 1 1'), (2, 'vesna', '1 2 1 1'), (3, 'boris', '0 ZD404 0 ZD404')) AS a (n, who, said) ORDER BY a.n;

-- The holder leaves: a teacher's message is announced to the members.
SELECT pg_temp.member('dora', 'leave');
SELECT is(pg_temp.talk_of(a.who), a.said, 'after the holder left, the conversation for ' || a.who)
  FROM (VALUES (1, 'dora', '1 3 1 1'), (2, 'vesna', '1 4 1 1'), (3, 'boris', '0 ZD404 0 ZD404')) AS a (n, who, said) ORDER BY a.n;
SELECT is(pg_temp.say(m.who, m.name), m.said, 'after the holder left, ' || m.who || ' writes: ' || m.name)
  FROM (VALUES (1, 'vesna', '3vesna', 'ok'), (2, 'dora', 'x', 'ZD403'), (3, 'boris', 'x', 'ZD403')) AS m (n, who, name, said) ORDER BY m.n;
SELECT is(pg_temp.notices(a.who), a.said, 'after the holder left, told: ' || a.who)
  FROM (VALUES ('dora', '2vesna'), ('boris', '3vesna'), ('karlo', '3vesna'), ('lena', '-'), ('tena', '-'), ('vesna', '1dora')) AS a (who, said);
SELECT is((SELECT count(*) FROM institution.notification n WHERE n.event_key = 'message_posted:' || pg_temp.val('msg_3vesna')), 2::bigint,
          'two notices, one for each member');
SELECT is((SELECT string_agg(DISTINCT n.kind || ' ' || (n.target_id = pg_temp.id('z1')), ',') FROM institution.notification n
            WHERE n.event_key = 'message_posted:' || pg_temp.val('msg_3vesna')), 'message_posted true', 'of the kind and target the holder''s have');

-- Another team of the same assignment is told of nothing here.
SELECT pg_temp.add_team('team_lena', ARRAY['lena', 'tena']);
SELECT is(pg_temp.say('vesna', '4vesna'), 'ok', 'Vesna writes with another team there');
SELECT is(pg_temp.notices(a.who), a.said, 'with another team there, told: ' || a.who)
  FROM (VALUES ('boris', '3vesna 4vesna'), ('lena', '-'), ('tena', '-')) AS a (who, said);
SELECT ok(NOT pg_temp.written('lena', '4vesna'), 'no notice was written for the other team');

-- A member who left keeps the row, but it lists nothing; a new member is told of what follows.
SELECT pg_temp.member('karlo', 'leave');
SELECT is(pg_temp.notices('karlo') || ' ' || pg_temp.written('karlo', '4vesna'), '- true', 'a member who left is shown no notice');
SELECT is(pg_temp.say('vesna', '5vesna'), 'ok', 'Vesna writes after Karlo left');
SELECT ok(NOT pg_temp.written('karlo', '5vesna'), 'a member who left is not told');
SAVEPOINT course;
SELECT pg_temp.tick();
UPDATE institution.course_member SET member_to = now() WHERE course_id = pg_temp.id('k1') AND user_id = pg_temp.id('boris');
SELECT is(pg_temp.notices('boris'), '-', 'a member who no longer studies the course is shown none');
SELECT is(pg_temp.say('vesna', '6gone'), 'ok', 'Vesna writes after Boris left the course');
SELECT ok(NOT pg_temp.written('boris', '6gone'), 'and is not told');
ROLLBACK TO course;

-- The holder comes back: told again, the members no longer, and they keep what they had.
SELECT pg_temp.member('dora', 'join');
SELECT is(pg_temp.say('vesna', '7vesna'), 'ok', 'Vesna writes after the holder came back');
SELECT is(pg_temp.notices(a.who), a.said, 'after the holder came back, told: ' || a.who)
  FROM (VALUES ('dora', '2vesna 7vesna'), ('boris', '3vesna 4vesna 5vesna')) AS a (who, said);

-- A teacher is told of the student's messages only while the relation lasts.
SELECT pg_temp.tick();
SAVEPOINT taught;
UPDATE institution.course_member SET member_to = now() WHERE course_id = pg_temp.id('k1') AND user_id = pg_temp.id('vesna');
SELECT is(pg_temp.notices('vesna'), '-', 'a teacher who no longer teaches the course is shown none');
ROLLBACK TO taught;

-- One's own messages about works, and nobody else's, are in one's own package.
SELECT is(pg_temp.exported(a.who), a.said, 'the package of ' || a.who)
  FROM (VALUES ('dora', '1dora'), ('vesna', '2vesna 3vesna 4vesna 5vesna 7vesna'), ('boris', '-')) AS a (who, said);
SELECT pg_temp.member('dora', 'leave');
SELECT is(pg_temp.exported('dora'), '1dora', 'the package of a holder who left the team');

-- The variant with a request key (20261227390000) keeps the same rule for a repeat, which writes nothing:
-- a holder who left the team is refused, and so is a member who does not hold the document.
SELECT pg_temp.member('dora', 'join');
CREATE FUNCTION pg_temp.keyed(p_who text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.told(p_who, format('SELECT message_id::text FROM collaboration.create_work_message_with_key(%L, %L, ''z'')',
    pg_temp.val('doc_dora'), '00000000-0000-4000-8000-000000441001'))
$$;
INSERT INTO ref SELECT 'keyed', pg_temp.keyed('dora');
SELECT matches(pg_temp.val('keyed'), '^[0-9a-f-]{36}$', 'the holder writes with a key');
SELECT is(pg_temp.keyed('dora'), pg_temp.val('keyed'), 'and the repeat answers the same message');
SELECT pg_temp.member('dora', 'leave');
SELECT is(pg_temp.keyed('dora'), 'ZD403', 'a repeat of a holder who left the team is refused');
SELECT pg_temp.member('dora', 'join');
SELECT is(pg_temp.keyed('dora'), pg_temp.val('keyed'), 'and answered again once they are back');
-- As if Boris had written it while holding the document.
SET LOCAL session_replication_role = replica;
UPDATE collaboration.work_message SET author_id = pg_temp.id('boris'), owner_id = pg_temp.id('boris') WHERE id = pg_temp.val('keyed')::uuid;
UPDATE institution.request_key SET user_id = pg_temp.id('boris') WHERE request_key = '00000000-0000-4000-8000-000000441001';
SET LOCAL session_replication_role = origin;
SELECT is(pg_temp.keyed('boris'), 'ZD403', 'a repeat of a member who does not hold the document is refused');
SELECT is((SELECT count(*) FROM collaboration.work_message WHERE body = 'z'), 1::bigint, 'and one message was written in all');

SELECT * FROM finish();
ROLLBACK;
