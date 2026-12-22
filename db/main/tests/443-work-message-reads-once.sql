-- ARH-SRV-1 (Constitution C-23; 20261227378700): the messages a student reads are
-- the ones the rule of 20261227377000 names, message by message, whatever the
-- history of the team; and one read of them measures the team once, not once per
-- message, notice or conversation. Reads of tables are counted, not time.
-- Names are invented. K1/Z1 of institution.inc; Dora holds the document of the
-- team of Dora and Boris, Karlo a work of his own, Lena was in the team before.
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
  FROM (VALUES ('ana', 1), ('dora', 2), ('karlo', 3), ('boris', 4)) AS d (who, n);
CREATE FUNCTION pg_temp.val(p_name text) RETURNS text LANGUAGE sql AS $$ SELECT val FROM ref WHERE name = p_name $$;

-- A work on Z1, or on the assignment of a mentorship, started now.
CREATE FUNCTION pg_temp.add_work(p_owner text, p_assignment text DEFAULT 'z1') RETURNS void
LANGUAGE plpgsql AS $$
DECLARE v_id text := pg_temp.val('doc_' || p_owner);
BEGIN
  SET CONSTRAINTS ALL DEFERRED;
  SET LOCAL ROLE ductus_evidence;
  INSERT INTO evidence.project (id, institution_id, assignment_id, principal_id)
  VALUES ('project-' || v_id, pg_temp.id('fak_a'), pg_temp.id(p_assignment), pg_temp.id(p_owner));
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
  INSERT INTO evidence.team_document (document_id, institution_id, assignment_id, team_id, holder_id, created_at)
  VALUES (pg_temp.val('doc_' || p_holder), pg_temp.id('fak_a'), pg_temp.id('z1'), pg_temp.val(p_name)::uuid, pg_temp.id(p_holder), now());
  RESET ROLE;
END $$;

INSERT INTO institution.assignment_team_setting (institution_id, assignment_id, enabled, min_size, max_size, formation, set_by, document_mode)
VALUES (pg_temp.id('fak_a'), pg_temp.id('z1'), true, 2, 4, 'student_choice', pg_temp.id('vesna'), 'shared_document');

-- The rule as 20261227377000 wrote it, asked about one message.
CREATE FUNCTION pg_temp.rule_by_message(
  p_user_id uuid, p_institution_id uuid, p_assignment_id uuid, p_owner_id uuid, p_at timestamptz)
RETURNS boolean
LANGUAGE sql STABLE
SET search_path TO ''
AS $function$
  SELECT coalesce(institution.work_relation(p_user_id, p_assignment_id) = 'student', false)
     AND coalesce((
       SELECT CASE
           WHEN p_user_id = p_owner_id AND o.own_time THEN true
           WHEN m.team_id IS DISTINCT FROM d.team_id THEN false
           WHEN NOT o.own_time THEN true
           ELSE app.shared_document_team_of(p_assignment_id, p_owner_id) IS NOT DISTINCT FROM d.team_id
                AND NOT EXISTS (
                  SELECT 1 FROM institution.work_team_member_event e
                   WHERE e.assignment_id = p_assignment_id AND e.team_id = d.team_id
                     AND e.student_id = p_owner_id AND e.action = 'leave'
                     AND e.at > greatest(p_at, d.shared_at))
         END
         FROM collaboration.team_document_works(p_institution_id, p_assignment_id) d
        CROSS JOIN LATERAL (SELECT app.shared_document_team_of(p_assignment_id, p_user_id) AS team_id) m
        CROSS JOIN LATERAL (
          SELECT p_at < d.shared_at OR coalesce((
            SELECT e.action = 'join' FROM institution.work_team_member_event e
             WHERE e.assignment_id = p_assignment_id AND e.team_id = d.team_id
               AND e.student_id = p_owner_id AND e.at <= p_at
             ORDER BY e.seq DESC LIMIT 1), false) AS own_time) o
        WHERE d.holder_id = p_owner_id
     ), p_user_id = p_owner_id)
$function$;

-- What p_who did in the team of Dora, or in another one, p_minutes from now.
CREATE FUNCTION pg_temp.member(p_who text, p_action text, p_minutes numeric DEFAULT 0, p_team text DEFAULT 'team_dora') RETURNS void LANGUAGE sql AS $$
  INSERT INTO institution.work_team_member_event (institution_id, assignment_id, team_id, student_id, action, actor_id, actor_role, at)
  VALUES (pg_temp.id('fak_a'), pg_temp.id('z1'), pg_temp.val(p_team)::uuid, pg_temp.id(p_who), p_action, pg_temp.id('vesna'), 'teacher',
          now() + p_minutes * interval '1 minute')
$$;
CREATE TEMP TABLE compared (label text, owner text, reader text, minute numeric, by_message boolean, by_work boolean);
-- Both answers for every reader and all works (or for the team of Dora alone), and
-- every time at, between and around the events. Ana's work is on ZM1, where Marko
-- is the mentor; Karlo, Tena and Marko have no relation to the work of Dora.
CREATE FUNCTION pg_temp.compare(p_label text, p_all boolean) RETURNS SETOF compared LANGUAGE sql AS $$
  SELECT p_label, p.o, p.r, t.m,
         pg_temp.rule_by_message(pg_temp.id(p.r), pg_temp.id('fak_a'), pg_temp.id(p.z), pg_temp.id(p.o), now() + t.m * interval '1 minute'),
         collaboration.student_reads_work_message(pg_temp.id(p.r), pg_temp.id('fak_a'), pg_temp.id(p.z), pg_temp.id(p.o), now() + t.m * interval '1 minute')
    FROM (VALUES ('z1', 'dora', 'dora'), ('z1', 'dora', 'boris'), ('z1', 'dora', 'lena'), ('z1', 'dora', 'vesna'), ('z1', 'dora', 'karlo'),
                 ('z1', 'dora', 'tena'), ('z1', 'dora', 'marko'), ('z1', 'karlo', 'karlo'), ('z1', 'karlo', 'dora'), ('z1', 'karlo', 'vesna'),
                 ('zm1', 'ana', 'ana'), ('zm1', 'ana', 'marko'), ('zm1', 'ana', 'dora')) AS p (z, o, r)
   CROSS JOIN (VALUES (-1.5), (-1), (-0.5), (0), (0.5), (1), (1.5)) AS t (m)
   WHERE p_all OR p.r IN ('dora', 'boris') AND p.o = 'dora'
$$;
-- The answers after the events p_steps of Dora ("+" joins, "-" leaves, "<" and ">"
-- the same for the other team, then the minute), written in that order; the events
-- are taken back after.
CREATE FUNCTION pg_temp.after(p_steps text[]) RETURNS SETOF compared LANGUAGE plpgsql AS $$
DECLARE
  v_rows compared[];
  v_step text;
BEGIN
  BEGIN
    FOREACH v_step IN ARRAY p_steps LOOP
      PERFORM pg_temp.member('dora', CASE WHEN left(v_step, 1) IN ('+', '<') THEN 'join' ELSE 'leave' END, substr(v_step, 2)::numeric,
                             CASE WHEN left(v_step, 1) IN ('+', '-') THEN 'team_dora' ELSE 'team_tena' END);
    END LOOP;
    SELECT array_agg(c) INTO v_rows FROM pg_temp.compare(array_to_string(p_steps, ' '), cardinality(p_steps) < 2) c;
    RAISE EXCEPTION USING ERRCODE = 'ZZ000';
  EXCEPTION WHEN SQLSTATE 'ZZ000' THEN NULL;
  END;
  RETURN QUERY SELECT * FROM unnest(v_rows);
END $$;

SELECT pg_temp.add_work('dora');
SELECT pg_temp.add_work('karlo');
SELECT pg_temp.add_work('ana', 'zm1');
INSERT INTO compared SELECT * FROM pg_temp.compare('no team', true);
SELECT pg_temp.add_team('team_dora', ARRAY['boris', 'lena']);
SELECT pg_temp.add_team('team_tena', ARRAY['tena']);
SELECT pg_temp.member('lena', 'leave');
SELECT pg_temp.share('team_dora', 'dora');
-- Every history of up to three events before, at and after the time the document
-- was shared, in and out of the order of time.
WITH step AS (SELECT s || m AS step FROM unnest(ARRAY['+', '-']) s, unnest(ARRAY['-1', '0', '1']) m),
history AS (
  SELECT ARRAY[]::text[] AS steps
  UNION ALL SELECT ARRAY[a.step] FROM step a
  UNION ALL SELECT ARRAY[a.step, b.step] FROM step a, step b
  UNION ALL SELECT ARRAY[a.step, b.step, c.step] FROM step a, step b, step c
  UNION ALL SELECT ARRAY['+-1', '-0', '+0.5', '-1', '+1.2'] UNION ALL SELECT ARRAY['+-1', '-0', '+0.5', '-1']
  UNION ALL SELECT ARRAY['+-1', '-0', '<0.5'] UNION ALL SELECT ARRAY['+-1', '-0', '<0.5', '>1', '+1'])
INSERT INTO compared SELECT x.* FROM history h CROSS JOIN LATERAL pg_temp.after(h.steps) x;
SELECT is((SELECT count(DISTINCT label)::int FROM compared), 264, 'histories are compared');
SELECT is((SELECT count(*)::int FROM compared WHERE by_message IS DISTINCT FROM by_work), 0, 'one answer per work is the answer per message')
UNION ALL
SELECT ok(count(*) FILTER (WHERE by_message) > 0 AND count(*) FILTER (WHERE NOT by_message) > 0, reader || ' has both answers about the work of Dora')
  FROM compared WHERE owner = 'dora' AND reader IN ('dora', 'boris') GROUP BY reader;
SELECT is((SELECT string_agg(DISTINCT reader || ' of ' || owner, ', ' ORDER BY reader || ' of ' || owner) FROM compared WHERE by_message AND label = '+0'),
          'ana of ana, boris of dora, dora of dora, karlo of karlo', 'a former member, a teacher, a mentor and a student without a relation read nothing as students');

-- The reads of the tables of the team and of the relation, around one call.
CREATE FUNCTION pg_temp.scans() RETURNS bigint LANGUAGE sql VOLATILE AS $$
  SELECT sum(coalesce(seq_scan, 0) + coalesce(idx_scan, 0))::bigint FROM pg_stat_xact_all_tables
   WHERE (schemaname, relname) IN (('institution', 'work_team_member_event'), ('institution', 'course_member'), ('evidence', 'team_document'))
$$;
CREATE TEMP TABLE asked (who text, what text, said text, scans bigint);
CREATE FUNCTION pg_temp.count_scans(p_who text, p_what text, p_sql text) RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  v_before bigint := pg_temp.scans();
  v_said text := pg_temp.ask(p_who, p_sql);
BEGIN
  INSERT INTO asked VALUES (p_who, p_what, v_said, pg_temp.scans() - v_before);
END $$;
-- Messages of Vesna and Dora in turn, one second apart, the last p_minutes from now.
CREATE FUNCTION pg_temp.fill(p_label text, p_minutes int) RETURNS void LANGUAGE sql AS $$
  INSERT INTO collaboration.work_message (institution_id, document_id, assignment_id, owner_id, author_id, sender_role, body, created_at)
  SELECT pg_temp.id('fak_a'), pg_temp.val('doc_dora'), pg_temp.id('z1'), pg_temp.id('dora'),
         pg_temp.id(CASE WHEN g % 2 = 0 THEN 'vesna' ELSE 'dora' END), CASE WHEN g % 2 = 0 THEN 'teacher' ELSE 'student' END,
         p_label || g, now() + p_minutes * interval '1 minute' - (200 - g) * interval '1 second'
    FROM generate_series(1, 200) g
$$;
-- Dora is in the team, writes, leaves; Vesna writes on.
SELECT pg_temp.member('dora', 'join');
SELECT pg_temp.fill('own', 10);
SELECT pg_temp.member('dora', 'leave', 10.5);
SELECT pg_temp.fill('team', 20);
SELECT pg_temp.count_scans(w.who, 'list', format('SELECT string_agg(message_id::text, '','' ORDER BY message_id) FROM collaboration.list_work_messages(%L)', pg_temp.val('doc_dora')))
  FROM (VALUES ('dora'), ('boris')) AS w (who);
SELECT pg_temp.count_scans(w.who, 'mark', format('SELECT string_agg(item_id::text, '','' ORDER BY item_id) FROM collaboration.mark_work_items_seen(%L, array_fill(''message''::text, ARRAY[200]), %L::uuid[])',
         pg_temp.val('doc_dora'), (SELECT array_agg(m.id) FROM collaboration.work_message m WHERE m.sender_role = 'teacher')))
  FROM (VALUES ('dora'), ('boris')) AS w (who);
SELECT is(a.said, (SELECT string_agg(m.id::text, ',' ORDER BY m.id) FROM collaboration.work_message m
                    WHERE (a.what = 'list' OR m.sender_role = 'teacher')
                      AND pg_temp.rule_by_message(pg_temp.id(a.who), m.institution_id, m.assignment_id, m.owner_id, m.created_at)),
          a.who || ' reads the messages the rule names: ' || a.what) FROM asked a;
SELECT is(cardinality(string_to_array(a.said, ',')), CASE a.what WHEN 'list' THEN 200 ELSE 100 END, a.who || ' reads half of them: ' || a.what) FROM asked a;

-- A notice of every message of Vesna for Boris, also of the half he does not read,
-- and of one about a work of his own on the same assignment.
SELECT pg_temp.add_work('boris');
INSERT INTO collaboration.work_message (institution_id, document_id, assignment_id, owner_id, author_id, sender_role, body, created_at)
VALUES (pg_temp.id('fak_a'), pg_temp.val('doc_boris'), pg_temp.id('z1'), pg_temp.id('boris'), pg_temp.id('vesna'), 'teacher', 'vlastiti', now());
INSERT INTO institution.notification (institution_id, recipient_id, kind, target_id, event_key)
SELECT m.institution_id, pg_temp.id('boris'), 'message_posted', m.assignment_id, 'message_posted:' || m.id
  FROM collaboration.work_message m WHERE m.sender_role = 'teacher'
ON CONFLICT DO NOTHING;
SELECT is((SELECT count(*)::int FROM institution.notification n WHERE n.recipient_id = pg_temp.id('boris') AND n.kind = 'message_posted'), 201, 'Boris has a notice of every message');
SELECT pg_temp.count_scans('boris', 'notices', 'SELECT string_agg(id::text, '','' ORDER BY created_at DESC, id DESC) FROM institution.list_message_slot_notifications(NULL)');
SELECT is((SELECT said FROM asked WHERE what = 'notices'),
          (SELECT string_agg(q.id::text, ',' ORDER BY q.created_at DESC, q.id DESC) FROM (
             SELECT n.id, n.created_at FROM institution.notification n JOIN collaboration.work_message m ON n.event_key = 'message_posted:' || m.id
              WHERE n.recipient_id = pg_temp.id('boris') AND pg_temp.rule_by_message(n.recipient_id, m.institution_id, m.assignment_id, m.owner_id, m.created_at)
              ORDER BY n.created_at DESC, n.id DESC LIMIT 51) q), 'Boris is told about the newest page of the messages the rule names');

-- Who else asks for the messages: the teacher and the mentor read all of them, a
-- former member and those without a relation to the work none.
INSERT INTO collaboration.work_message (institution_id, document_id, assignment_id, owner_id, author_id, sender_role, body, created_at)
SELECT pg_temp.id('fak_a'), pg_temp.val('doc_ana'), pg_temp.id('zm1'), pg_temp.id('ana'),
       pg_temp.id(CASE WHEN g % 2 = 0 THEN 'marko' ELSE 'ana' END), CASE WHEN g % 2 = 0 THEN 'teacher' ELSE 'student' END,
       'mentorstvo' || g, now() - (10 - g) * interval '1 second'
  FROM generate_series(1, 10) g;
SELECT is(pg_temp.ask(w.who, format('SELECT count(*)::text FROM collaboration.list_work_messages(%L)', pg_temp.val(w.doc))), w.answer,
          w.who || ' asks for the messages of ' || w.doc)
  FROM (VALUES ('vesna', 'doc_dora', '400'), ('marko', 'doc_ana', '10'), ('ana', 'doc_ana', '10'),
               ('lena', 'doc_dora', 'ZD403: forbidden'), ('karlo', 'doc_dora', 'ZD403: forbidden'), ('tena', 'doc_dora', 'ZD403: forbidden'),
               ('marko', 'doc_dora', 'ZD403: forbidden'), ('vesna', 'doc_ana', 'ZD403: forbidden'), ('dora', 'doc_ana', 'ZD403: forbidden')) AS w (who, doc, answer);

-- Conversations of Karlo with Vesna, one a minute, about his own work; every third is
-- about the work of Dora, which he has no relation to.
CREATE TEMP TABLE talk (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), n int NOT NULL, work text NOT NULL);
CREATE FUNCTION pg_temp.talks(p_from int, p_to int) RETURNS void LANGUAGE sql AS $$
  INSERT INTO talk (n, work) SELECT g, pg_temp.val(CASE WHEN g % 3 = 0 THEN 'doc_dora' ELSE 'doc_karlo' END) FROM generate_series(p_from, p_to) g;
  INSERT INTO institution.conversation (id, institution_id, kind, title, created_by, created_at, context_work_id)
  SELECT t.id, pg_temp.id('fak_a'), 'group', 'Razgovor ' || t.n, pg_temp.id('vesna'), now() - t.n * interval '1 minute', t.work FROM talk t WHERE t.n BETWEEN p_from AND p_to;
  INSERT INTO institution.conversation_member (conversation_id, institution_id, user_id)
  SELECT t.id, pg_temp.id('fak_a'), pg_temp.id(w.who) FROM talk t, (VALUES ('vesna'), ('karlo')) AS w (who) WHERE t.n BETWEEN p_from AND p_to;
$$;
CREATE FUNCTION pg_temp.page(p_after int) RETURNS text LANGUAGE sql AS $$
  SELECT format('SELECT string_agg(title, '','' ORDER BY o) FROM institution.my_conversations(%L) WITH ORDINALITY AS c (id, kind, title, created_by, created_at, member_ids, last_message_id, last_sender_id, last_body, last_at, unread_count, o)',
                (SELECT id FROM talk WHERE n = p_after))
$$;
CREATE FUNCTION pg_temp.expected(p_after int) RETURNS text LANGUAGE sql AS $$
  SELECT string_agg('Razgovor ' || q.n, ',' ORDER BY q.n) FROM (SELECT n FROM talk WHERE n % 3 <> 0 AND n > p_after ORDER BY n LIMIT 51) q
$$;
SELECT pg_temp.talks(1, 90);
SELECT pg_temp.count_scans('karlo', 'conversations of 90', pg_temp.page(NULL));
SELECT pg_temp.talks(91, 300);
SELECT pg_temp.count_scans('karlo', 'conversations of 300', pg_temp.page(NULL));
SELECT is(a.said, pg_temp.expected(0), 'the first page in order, without the ones about the work of Dora: ' || a.what) FROM asked a WHERE a.what LIKE 'conversations%';
SELECT is(pg_temp.ask('karlo', pg_temp.page(76)), pg_temp.expected(76), 'the second page goes on after the first');
SELECT is(pg_temp.ask('karlo', pg_temp.page(184)), pg_temp.expected(184), 'and the last one ends the list');

SELECT cmp_ok(a.scans, '<', 40::bigint, a.who || ' reads the tables of the team once per call, not per message: ' || a.what)
  FROM asked a WHERE a.what NOT LIKE 'conversations%';
SELECT is((SELECT scans FROM asked WHERE what = 'conversations of 300'), (SELECT scans FROM asked WHERE what = 'conversations of 90'),
          'older conversations are not measured for the first page');

-- The holder of a work who now teaches the course does not read it as a student.
UPDATE institution.course_member SET role = 'teacher' WHERE course_id = pg_temp.id('k1') AND user_id = pg_temp.id('karlo');
INSERT INTO institution.institution_role (institution_id, user_id, role, confirmed_by, confirmed_at)
VALUES (pg_temp.id('fak_a'), pg_temp.id('karlo'), 'teacher', pg_temp.id('vesna'), now());
SELECT is(institution.work_relation(pg_temp.id('karlo'), pg_temp.id('z1')), 'teacher', 'Karlo teaches the course');
SELECT is((SELECT count(*)::int FROM pg_temp.compare('teaches', true) c WHERE c.reader = 'karlo' AND (c.by_message OR c.by_work)), 0, 'and reads nothing as a student');

SELECT * FROM finish();
ROLLBACK;
