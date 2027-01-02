-- ARH-S8b (plan ARHITEKTURA-ULOGA, Constitution C-23; 20261227300000): reading
-- what belongs to a work asks for the same relation as the work itself. The
-- document of a team, the action log of a course, grants and language overrides
-- of a work, granting access to it and a conversation about it follow one rule,
-- institution.actor_course_work.
-- K1/Z1 of institution.inc. Vesna taught from the start; Nina came later; Karlo
-- and Lena were students of K1 and teach there now, Lena once in Ana's team;
-- Marko teaches K2; Dora's work and Karlo's own are older than the later
-- memberships, Ana's is newer. Tena has no team and no work. Peer review is in 433. Names are invented.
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

-- What a member of a team adds to the shared work is read with that work. Boris
-- has none of his own, so the holder of the document counts for his rows.
SELECT is((SELECT count(*) FROM evidence.project WHERE assignment_id = pg_temp.id('z1') AND principal_id = pg_temp.id('boris')), 0::bigint,
          'Boris has started no work of his own');
CREATE TEMP TABLE adds (who text, student text, z text) ON COMMIT DROP;
INSERT INTO adds VALUES ('boris', 'boris', 'z1'), ('ana', 'ana', 'z1'), ('lena', 'lena', 'z1'), ('tena', 'tena', 'z1'), ('mentored', 'ana', 'zm1');
INSERT INTO ref SELECT x.kind || '_' || w.who, gen_random_uuid()::text
  FROM adds w, (VALUES ('image'), ('drawing'), ('version'), ('source'), ('research')) AS x (kind);
INSERT INTO institution.work_attachment (id, institution_id, assignment_id, student_id, media_type, byte_size, sha256, storage_ref)
SELECT pg_temp.id('image_' || w.who), pg_temp.id('fak_a'), pg_temp.id(w.z), pg_temp.id(w.student), 'image/png', 10, repeat('a', 64), 'prilozi/' || w.who
  FROM adds w;
INSERT INTO institution.work_drawing (id, institution_id, assignment_id, student_id, title)
SELECT pg_temp.id('drawing_' || w.who), pg_temp.id('fak_a'), pg_temp.id(w.z), pg_temp.id(w.student), 'Izmišljen crtež'
  FROM adds w;
INSERT INTO institution.work_drawing_version (id, drawing_id, institution_id, version, author_id, file_name, media_type, byte_size, sha256, storage_ref,
                                              preview_media_type, preview_byte_size, preview_sha256, preview_storage_ref)
SELECT pg_temp.id('version_' || w.who), pg_temp.id('drawing_' || w.who), pg_temp.id('fak_a'), 1, pg_temp.id(w.student), 'crtez.dwg', 'image/vnd.dwg', 10,
       repeat('b', 64), 'crtezi/' || w.who, 'application/pdf', 10, repeat('c', 64), 'pregledi/' || w.who
  FROM adds w;
INSERT INTO institution.work_source (institution_id, assignment_id, student_id, id, record, added_by)
SELECT pg_temp.id('fak_a'), pg_temp.id(w.z), pg_temp.id(w.student), pg_temp.id('source_' || w.who),
       jsonb_build_object('id', pg_temp.val('source_' || w.who), 'type', 'book', 'year', 2024, 'title', 'Izmišljen izvor',
         'authors', jsonb_build_array(jsonb_build_object('kind', 'person', 'family', 'Izmišljenić', 'given', 'Mara')), 'place', 'Zagreb', 'publisher', 'Izmišljena naklada'), pg_temp.id(w.student)
  FROM adds w;
INSERT INTO institution.research_attachment (id, institution_id, assignment_id, student_id, kind, file_name, media_type, byte_size, sha256, storage_ref)
SELECT pg_temp.id('research_' || w.who), pg_temp.id('fak_a'), pg_temp.id(w.z), pg_temp.id(w.student), 'dataset', 'podaci.csv', 'text/csv', 10, repeat('d', 64), 'istrazivanje/' || w.who
  FROM adds w;
INSERT INTO institution.research_attachment_version (attachment_id, version, institution_id, title, authors, included)
SELECT pg_temp.id('research_' || w.who), 1, pg_temp.id('fak_a'), 'Izmišljeni podaci', ARRAY['Izmišljena osoba'], true
  FROM adds w;
-- The rows, or the refusal, of the lists and then of the single reads.
CREATE FUNCTION pg_temp.added(p_actor text, p_owner text) RETURNS text LANGUAGE sql AS $$
  SELECT string_agg(CASE WHEN r ~ '^[0-9A-Z]{5}: ' THEN substr(r, 1, 5) ELSE r END, ' ' ORDER BY n)
    FROM (SELECT f.n, pg_temp.ask(p_actor, format('SELECT count(*)::text FROM institution.%I(%s)', f.name,
                   CASE WHEN f.of IS NULL THEN (SELECT format('{%s}, %L', w.z, pg_temp.id(w.student)) FROM adds w WHERE w.who = p_owner) ELSE format('%L', pg_temp.val(f.of || '_' || p_owner)) END)) AS r
            FROM (VALUES (1, 'work_attachments', NULL), (2, 'work_drawings', NULL), (3, 'work_sources', NULL), (4, 'research_attachments', NULL),
                         (5, 'read_work_attachment', 'image'), (6, 'read_work_drawing_version', 'version'), (7, 'read_research_attachment', 'research')) AS f (n, name, of)) x
$$;
SELECT is(pg_temp.added(a.who, a.owner), a.said, 'attachments, drawings, sources and research of ' || a.owner || ' for ' || a.who)
  FROM (VALUES ('vesna', 'boris', '0 0 1 0 ZD403 ZD403 ZD403'), ('nina', 'boris', 'ZD403 ZD403 ZD403 ZD403 ZD403 ZD403 ZD403'), ('karlo', 'boris', 'ZD403 ZD403 ZD403 ZD403 ZD403 ZD403 ZD403'),
               ('lena', 'boris', 'ZD403 ZD403 ZD403 ZD403 ZD403 ZD403 ZD403'), ('marko', 'boris', 'ZD403 ZD403 ZD403 ZD403 ZD403 ZD403 ZD403'), ('boris', 'boris', '1 1 1 1 1 1 1'),
               ('vesna', 'ana', '0 0 1 0 ZD403 ZD403 ZD403'), ('nina', 'ana', '0 0 1 0 ZD403 ZD403 ZD403'), ('marko', 'ana', 'ZD403 ZD403 ZD403 ZD403 ZD403 ZD403 ZD403')) AS a (who, owner, said);

-- A row names a student and an assignment, not one work, so a teacher reads it
-- with every work it can belong to by its own time: the shared document of each
-- team the student was in then, and the student's own outside of one. 'left out':
-- the teacher reads another work of the student, so the lists open without the
-- row and its single read is refused. The steps run and are taken back.
CREATE FUNCTION pg_temp.added_after(p_steps text[], p_owner text) RETURNS text LANGUAGE plpgsql AS $$
DECLARE v_step text; v_said text;
BEGIN
  FOREACH v_step IN ARRAY p_steps LOOP
    IF v_step ~ '^[a-z]+: ' THEN
      v_said := pg_temp.ask(split_part(v_step, ': ', 1), substr(v_step, strpos(v_step, ': ') + 2));
      IF v_said ~ '^[0-9A-Z]{5}: ' THEN RETURN v_step || ' -> ' || v_said; END IF;
    ELSE
      EXECUTE v_step;
    END IF;
  END LOOP;
  SELECT string_agg(a.who || ' ' || CASE a.r WHEN '1 1 1 1 1 1 1' THEN 'reads'
                      WHEN '0 0 1 0 ZD403 ZD403 ZD403' THEN 'reads without private files'
                      WHEN 'ZD403 ZD403 ZD403 ZD403 ZD403 ZD403 ZD403' THEN 'refused'
                      WHEN '0 0 0 0 ZD403 ZD403 ZD403' THEN 'left out' ELSE a.r END, ', ' ORDER BY a.n)
    INTO v_said
    FROM (SELECT u.who, u.n, pg_temp.added(u.who, p_owner) AS r
            FROM unnest(ARRAY['vesna', 'nina', 'karlo', 'lena', 'marko']) WITH ORDINALITY AS u (who, n)) a;
  RAISE EXCEPTION USING ERRCODE = 'ZT000';
EXCEPTION WHEN SQLSTATE 'ZT000' THEN RETURN v_said;
END $$;
INSERT INTO ref VALUES ('doc_boris', '00000000-0000-4000-8000-0000000d0e04'), ('doc_tena', '00000000-0000-4000-8000-0000000d0e05');
SELECT is(pg_temp.added_after(a.steps, 'boris'), a.said, 'what Boris added, after ' || a.what)
  FROM (VALUES
    ('he leaves the team', ARRAY[$q$boris: SELECT app.team_action({z1}, 'leave', NULL)::text$q$],
     'vesna reads without private files, nina refused, karlo refused, lena refused, marko refused'),
    ('the teacher takes him out of the team', ARRAY[$q$vesna: SELECT 'ok' FROM app.teacher_team_member({z1}, {team_dora}, {boris}, 'remove')$q$],
     'vesna reads without private files, nina refused, karlo refused, lena refused, marko refused'),
    ('his membership of the course ends', ARRAY[$q$UPDATE institution.course_member SET member_to = clock_timestamp()
                                                   WHERE course_id = pg_temp.id('k1') AND user_id = pg_temp.id('boris') AND role = 'student'$q$],
     'vesna reads without private files, nina refused, karlo refused, lena refused, marko refused'),
    ('he goes over to a newer team', ARRAY[$q$boris: SELECT app.team_action({z1}, 'leave', NULL)::text$q$,
                                           $q$boris: SELECT app.team_action({z1}, 'join', {team_ana})::text$q$],
     'vesna reads without private files, nina left out, karlo left out, lena refused, marko refused'),
    ('he starts a work of his own and leaves the team', ARRAY[$q$SELECT pg_temp.add_work('boris')$q$,
                                                              $q$boris: SELECT app.team_action({z1}, 'leave', NULL)::text$q$],
     'vesna reads without private files, nina left out, karlo left out, lena left out, marko refused')) AS a (what, steps, said);
-- Only her own work is older here: Tena's one team is the newer one.
SELECT is(pg_temp.added_after(ARRAY[
            $q$SELECT pg_temp.add_work('tena')$q$,
            $q$UPDATE evidence.project SET created_at = (SELECT p.created_at FROM evidence.project p WHERE p.id = 'project-' || pg_temp.val('doc_dora')) WHERE id = 'project-' || pg_temp.val('doc_tena')$q$,
            $q$tena: SELECT app.team_action({z1}, 'join', {team_ana})::text$q$], 'tena'),
          'vesna reads without private files, nina left out, karlo left out, lena refused, marko refused', 'what Tena added, with an older work of her own and a newer team');
-- With no older work a later teacher reads on, in the team and after it. Lena was
-- in the newer team and in one without a document.
SELECT is(pg_temp.added_after(ARRAY[
            $q$tena: SELECT app.team_action({z1}, 'join', {team_ana})::text$q$] || a.steps, 'tena'),
          'vesna reads without private files, nina reads without private files, karlo reads without private files, lena refused, marko refused', 'what Tena added to the newer work: ' || a.what)
  FROM (VALUES ('in the team', '{}'::text[]), ('after she left it', ARRAY[$q$tena: SELECT app.team_action({z1}, 'leave', NULL)::text$q$])) AS a (what, steps);
SELECT is(pg_temp.added_after('{}', 'lena'), 'vesna reads without private files, nina reads without private files, karlo reads without private files, lena refused, marko refused', 'what a former member added to the newer work');
SELECT is(pg_temp.added_after(ARRAY[$q$boris: SELECT app.team_action({z1}, 'leave', NULL)::text$q$, $q$vesna: SELECT 'ok' FROM institution.set_course_holder({k1}, {vesna})$q$,
                                    $q$iva: SELECT institution.hand_over_course({k1}, {marko}, {vesna})::text$q$], 'boris'),
          'vesna refused, nina refused, karlo refused, lena refused, marko reads without private files', 'after the handover the new holder reads what Boris added');

-- A mentored work has no team: the mentor reads its rows, and so does a
-- substitute once confirmed.
SELECT is(pg_temp.added_after(a.steps, 'mentored'), a.said, 'what Ana added to the mentored work, ' || a.what)
  FROM (VALUES
    ('with no substitute', '{}'::text[], 'vesna refused, nina refused, karlo refused, lena refused, marko reads without private files'),
    ('with a proposed substitute', ARRAY[$q$marko: SELECT status FROM app.propose_mentor_substitute({ms1}, {vesna}, now(), now() + interval '30 days')$q$], 'vesna refused, nina refused, karlo refused, lena refused, marko reads without private files'),
    ('with a confirmed substitute', ARRAY[$q$marko: SELECT status FROM app.propose_mentor_substitute({ms1}, {vesna}, now(), now() + interval '30 days')$q$,
        $q$INSERT INTO ref SELECT 'substitution', s.id::text FROM institution.mentor_substitution s WHERE s.mentorship_id = pg_temp.id('ms1')$q$,
        $q$iva: SELECT status FROM app.decide_mentor_substitution({substitution}, true)$q$],
     'vesna reads without private files, nina refused, karlo refused, lena refused, marko reads without private files')) AS a (what, steps, said);

-- Every kind of row, at every time of one student, for every reader. Luka is in
-- Dora's team from minute 2 to 6 and in Ana's from minute 10 to 14, both with
-- the shared document; Nina, Karlo and Lena read none of Dora's, and Lena none
-- of Ana's. The minutes are ahead of the test, so its own time is before both.
CREATE FUNCTION pg_temp.row_reads(p_own text) RETURNS text[] LANGUAGE plpgsql AS $$
DECLARE v_said text[];
BEGIN
  INSERT INTO person (name, id, institution_id, faculty) VALUES ('luka', '00000000-0000-4000-8000-000000000404', pg_temp.id('fak_a'), 'fak-a');
  INSERT INTO identity.user_account (id, institution_id, oidc_issuer, oidc_subject, hr_edu_person_unique_id)
  VALUES ('00000000-0000-4000-8000-000000000404', pg_temp.id('fak_a'), 'https://issuer.test', 'sub-luka', 'luka@fak-a.example');
  INSERT INTO tok VALUES ('luka', repeat('u', 43));
  INSERT INTO ref VALUES ('luka', '00000000-0000-4000-8000-000000000404'), ('doc_luka', '00000000-0000-4000-8000-0000000d0e06');
  INSERT INTO identity.session (token_hash, user_id, institution_id, expires_at)
  VALUES (sha256(convert_to(repeat('u', 43), 'UTF8')), pg_temp.id('luka'), pg_temp.id('fak_a'), now() + interval '1 hour');
  INSERT INTO institution.course_member (course_id, institution_id, user_id, role)
  VALUES (pg_temp.id('k1'), pg_temp.id('fak_a'), pg_temp.id('luka'), 'student');
  IF p_own <> 'none' THEN
    PERFORM pg_temp.add_work('luka');
    UPDATE evidence.project SET created_at = CASE p_own
        WHEN 'older' THEN (SELECT d.created_at FROM evidence.project d WHERE d.id = 'project-' || pg_temp.val('doc_dora'))
        WHEN 'newer' THEN now()
        WHEN 'between the teams' THEN now() + interval '7 minutes' END
     WHERE id = 'project-' || pg_temp.val('doc_luka');
  END IF;
  INSERT INTO institution.work_team_member_event (institution_id, assignment_id, team_id, student_id, action, actor_id, actor_role, at)
  SELECT pg_temp.id('fak_a'), pg_temp.id('z1'), pg_temp.val(e.team)::uuid, pg_temp.id('luka'), e.action, pg_temp.id('vesna'), 'teacher', now() + e.m * interval '1 minute'
    FROM (VALUES (1, 'team_dora', 'join', 2), (2, 'team_dora', 'leave', 6), (3, 'team_ana', 'join', 10), (4, 'team_ana', 'leave', 14)) AS e (n, team, action, m)
   ORDER BY e.n;

  -- One row of every kind at each time; the time of the change is the second one.
  CREATE TEMP TABLE span ON COMMIT DROP AS
  SELECT s.n, s.at, now() + s.a * interval '1 minute' AS a, now() + s.b * interval '1 minute' AS b, gen_random_uuid() AS id
    FROM (VALUES (1, 'before', 1, 1), (2, 'in Dora''s team', 4, 4), (3, 'changed after Dora''s team', 4, 8), (4, 'between', 8, 8),
                 (5, 'changed in Ana''s team', 8, 12), (6, 'in Ana''s team', 12, 12), (7, 'after both', 16, 16)) AS s (n, at, a, b);
  INSERT INTO institution.work_attachment (id, institution_id, assignment_id, student_id, media_type, byte_size, sha256, storage_ref, created_at)
  SELECT s.id, pg_temp.id('fak_a'), pg_temp.id('z1'), pg_temp.id('luka'), 'image/png', 10, repeat('a', 63) || s.n, 'prilozi/luka-' || s.n, s.a FROM span s;
  INSERT INTO institution.work_drawing (id, institution_id, assignment_id, student_id, title, created_at)
  SELECT s.id, pg_temp.id('fak_a'), pg_temp.id('z1'), pg_temp.id('luka'), 'Izmišljen crtež', s.a FROM span s;
  INSERT INTO institution.work_drawing_version (id, drawing_id, institution_id, version, author_id, file_name, media_type, byte_size, sha256, storage_ref,
                                                preview_media_type, preview_byte_size, preview_sha256, preview_storage_ref, created_at)
  SELECT s.id, s.id, pg_temp.id('fak_a'), 1, pg_temp.id('luka'), 'crtez.dwg', 'image/vnd.dwg', 10, repeat('b', 63) || s.n, 'crtezi/luka-' || s.n,
         'application/pdf', 10, repeat('c', 63) || s.n, 'pregledi/luka-' || s.n, s.b FROM span s;
  INSERT INTO institution.work_source (institution_id, assignment_id, student_id, id, record, added_by, created_at, updated_at)
  SELECT pg_temp.id('fak_a'), pg_temp.id('z1'), pg_temp.id('luka'), s.id, w.record || jsonb_build_object('id', s.id), pg_temp.id('luka'), s.a, s.b
    FROM span s, institution.work_source w WHERE w.id = pg_temp.id('source_boris');
  INSERT INTO institution.source_proof (id, institution_id, assignment_id, student_id, source_id, page, image, byte_size, sha256, created_at)
  SELECT s.id, pg_temp.id('fak_a'), pg_temp.id('z1'), pg_temp.id('luka'), s.id, '1', '\xffd8ffe0', 4, encode(sha256('\xffd8ffe0'), 'hex'), s.b FROM span s;
  INSERT INTO institution.source_proof_request (id, institution_id, assignment_id, student_id, source_id, instruction, due_at, requested_by, created_at)
  SELECT s.id, pg_temp.id('fak_a'), pg_temp.id('z1'), pg_temp.id('luka'), s.id, 'Izmišljena uputa', now() + interval '1 day', pg_temp.id('vesna'), s.b FROM span s;
  INSERT INTO institution.research_attachment (id, institution_id, assignment_id, student_id, kind, file_name, media_type, byte_size, sha256, storage_ref, created_at)
  SELECT s.id, pg_temp.id('fak_a'), pg_temp.id('z1'), pg_temp.id('luka'), 'dataset', 'podaci.csv', 'text/csv', 10, repeat('d', 63) || s.n, 'istrazivanje/luka-' || s.n, s.a FROM span s;
  INSERT INTO institution.research_attachment_version (attachment_id, version, institution_id, title, authors, included, recorded_at)
  SELECT s.id, 1, pg_temp.id('fak_a'), 'Izmišljeni podaci', ARRAY['Izmišljena osoba'], true, s.b FROM span s;
  INSERT INTO evidence.submission_note (id, institution_id, assignment_id, student_id, text, created_at)
  SELECT s.id, pg_temp.id('fak_a'), pg_temp.id('z1'), pg_temp.id('luka'), 'Izmišljena bilješka', s.a FROM span s;
  INSERT INTO evidence.event_dispute (id, institution_id, assignment_id, student_id, kind, event_id, text, created_at)
  SELECT s.id, pg_temp.id('fak_a'), pg_temp.id('z1'), pg_temp.id('luka'), 'dispute', 'izmisljen-' || s.n, 'Izmišljen prigovor', s.a FROM span s;

  -- A confirmed submission, without which a teacher sees no attachment package.
  SET LOCAL session_replication_role = replica;
  INSERT INTO evidence.submission (id, submission_request_id, institution_id, principal_id, assignment_id, assignment_version, revision, artifact_hash,
                                   requested_at, due_at, recorded_at)
  VALUES (pg_temp.id('luka'), gen_random_uuid(), pg_temp.id('fak_a'), pg_temp.id('luka'), pg_temp.id('z1'), 1, 1, repeat('e', 64), now(), now(), now());
  INSERT INTO evidence.submission_receipt (submission_id, institution_id, principal_id, issuance_id, key_id, key_version, signed_at, receipt_payload,
                                           payload_digest_sha256, signature)
  VALUES (pg_temp.id('luka'), pg_temp.id('fak_a'), pg_temp.id('luka'), gen_random_uuid(), 'kljuc-izmisljeni', '1', now(), '{}',
          encode(sha256('{}'), 'hex'), '{"keyId":"kljuc-izmisljeni","keyVersion":"1"}');
  SET LOCAL session_replication_role = origin;

  -- One word when every kind says the same, or each kind with what it said.
  SELECT array_agg(x.at || ': ' || x.said ORDER BY x.n) INTO v_said
    FROM (SELECT y.n, y.at, string_agg(y.who || ' ' || y.said, ', ' ORDER BY y.o) AS said
            FROM (SELECT z.n, z.at, z.who, z.o,
                         CASE WHEN bool_and(z.r = '1') THEN 'reads'
                              WHEN bool_and(z.r = CASE
                                WHEN z.kind IN ('attachments', 'research', 'drawings') THEN '0'
                                WHEN z.kind IN ('attachment', 'dataset', 'drawing') THEN 'ZD403'
                                ELSE '1' END) THEN 'reads without private files'
                              WHEN bool_and(z.r = 'ZD403') THEN 'refused'
                              WHEN bool_and(z.r = CASE WHEN z.lists THEN '0' ELSE 'ZD403' END) THEN 'left out'
                              ELSE string_agg(z.kind || '=' || z.r, ' ' ORDER BY z.kind) END AS said
                    FROM (SELECT s.n, s.at, a.who, a.o, a.kind, true AS lists,
                                 CASE WHEN a.r ~ '^[0-9A-Z]{5}: ' THEN left(a.r, 5) WHEN strpos(a.r, s.id::text) > 0 THEN '1' ELSE '0' END AS r
                            FROM span s
                            CROSS JOIN (SELECT u.who, u.o, k.kind, coalesce(pg_temp.ask(u.who, 'SELECT ' || k.ask), '') AS r
                                          FROM unnest(ARRAY['vesna', 'nina', 'karlo', 'lena', 'marko', 'luka']) WITH ORDINALITY AS u (who, o)
                                          CROSS JOIN (VALUES
                                            ('attachments', 'string_agg(id::text, '','') FROM institution.work_attachments({z1}, {luka})'),
                                            ('drawings', 'string_agg(drawing_id::text, '','') FROM institution.work_drawings({z1}, {luka})'),
                                            ('sources', 'string_agg(id::text, '','') FROM institution.work_sources({z1}, {luka})'),
                                            ('research', 'string_agg(id::text, '','') FROM institution.research_attachments({z1}, {luka})'),
                                            ('package', 'attachments::text FROM institution.research_attachment_package({z1}, {luka})'),
                                            ('notes', 'string_agg(id::text, '','') FROM app.submission_notes({z1}, {luka})'),
                                            ('disputes', 'string_agg(id::text, '','') FROM app.event_disputes({z1}, {luka})')) AS k (kind, ask)) a
                          UNION ALL
                          SELECT s.n, s.at, u.who, u.o, k.kind, false,
                                 regexp_replace(pg_temp.ask(u.who, format('SELECT count(*)::text FROM ' || k.ask, s.id)), '^([0-9A-Z]{5}): .*$', '\1')
                            FROM span s
                            CROSS JOIN unnest(ARRAY['vesna', 'nina', 'karlo', 'lena', 'marko', 'luka']) WITH ORDINALITY AS u (who, o)
                            CROSS JOIN (VALUES
                              ('proofs', 'institution.source_proofs({z1}, %1$L, {luka}) WHERE id = %1$L'),
                              ('proof', 'institution.read_source_proof_image({z1}, %1$L, %1$L, {luka})'),
                              ('attachment', 'institution.read_work_attachment(%1$L)'),
                              ('drawing', 'institution.read_work_drawing_version(%1$L)'),
                              ('dataset', 'institution.read_research_attachment(%1$L)')) AS k (kind, ask)) z
                   -- These have one time only, so there is no later change of theirs.
                   WHERE NOT (z.n IN (3, 5) AND z.kind IN ('attachments', 'attachment', 'notes', 'disputes'))
                   GROUP BY z.n, z.at, z.who, z.o) y
           GROUP BY y.n, y.at) x;
  RAISE EXCEPTION USING ERRCODE = 'ZT000';
EXCEPTION WHEN SQLSTATE 'ZT000' THEN RETURN v_said;
END $$;
CREATE TEMP TABLE row_said ON COMMIT DROP AS
SELECT o.own, r.n, r.said FROM (VALUES ('none'), ('older'), ('newer'), ('between the teams')) AS o (own)
 CROSS JOIN LATERAL unnest(pg_temp.row_reads(o.own)) WITH ORDINALITY AS r (said, n);
SELECT is(r.said, format('%s: vesna reads without private files, nina %s, karlo %s, lena %s, marko refused, luka reads', e.at,
  CASE e.later WHEN 'reads' THEN 'reads without private files' ELSE e.later END,
  CASE e.later WHEN 'reads' THEN 'reads without private files' ELSE e.later END,
  CASE e.lena WHEN 'reads' THEN 'reads without private files' ELSE e.lena END),
          'every row of a student, own work ' || e.own || ', ' || e.at)
  FROM (VALUES
    ('none', 1, 'before', 'left out', 'refused'),
    ('none', 2, 'in Dora''s team', 'left out', 'refused'),
    ('none', 3, 'changed after Dora''s team', 'left out', 'refused'),
    ('none', 4, 'between', 'reads', 'refused'),
    ('none', 5, 'changed in Ana''s team', 'reads', 'refused'),
    ('none', 6, 'in Ana''s team', 'reads', 'refused'),
    ('none', 7, 'after both', 'reads', 'refused'),
    ('older', 1, 'before', 'left out', 'refused'),
    ('older', 2, 'in Dora''s team', 'left out', 'refused'),
    ('older', 3, 'changed after Dora''s team', 'left out', 'refused'),
    ('older', 4, 'between', 'left out', 'refused'),
    ('older', 5, 'changed in Ana''s team', 'left out', 'refused'),
    ('older', 6, 'in Ana''s team', 'reads', 'refused'),
    ('older', 7, 'after both', 'left out', 'refused'),
    ('newer', 1, 'before', 'reads', 'reads'),
    ('newer', 2, 'in Dora''s team', 'left out', 'left out'),
    ('newer', 3, 'changed after Dora''s team', 'left out', 'left out'),
    ('newer', 4, 'between', 'reads', 'reads'),
    ('newer', 5, 'changed in Ana''s team', 'reads', 'left out'),
    ('newer', 6, 'in Ana''s team', 'reads', 'left out'),
    ('newer', 7, 'after both', 'reads', 'reads'),
    ('between the teams', 1, 'before', 'left out', 'left out'),
    ('between the teams', 2, 'in Dora''s team', 'left out', 'left out'),
    ('between the teams', 3, 'changed after Dora''s team', 'left out', 'left out'),
    ('between the teams', 4, 'between', 'reads', 'reads'),
    ('between the teams', 5, 'changed in Ana''s team', 'reads', 'left out'),
    ('between the teams', 6, 'in Ana''s team', 'reads', 'left out'),
    ('between the teams', 7, 'after both', 'reads', 'reads')) AS e (own, n, at, later, lena)
  LEFT JOIN row_said r ON r.own = e.own AND r.n = e.n;

-- What a teacher writes is measured by the row too, a new row by now. Every
-- step is a statement of its own, so the rows carry their real times. Mia
-- starts her own work after Nina came, is in Ana's team, then in Dora's.
INSERT INTO person (name, id, institution_id, faculty) VALUES ('mia', '00000000-0000-4000-8000-000000000405', pg_temp.id('fak_a'), 'fak-a');
INSERT INTO ref VALUES ('mia', '00000000-0000-4000-8000-000000000405'), ('doc_mia', '00000000-0000-4000-8000-0000000d0e07');
INSERT INTO identity.user_account (id, institution_id, oidc_issuer, oidc_subject, hr_edu_person_unique_id)
VALUES (pg_temp.id('mia'), pg_temp.id('fak_a'), 'https://issuer.test', 'sub-mia', 'mia@fak-a.example');
INSERT INTO institution.course_member (course_id, institution_id, user_id, role)
VALUES (pg_temp.id('k1'), pg_temp.id('fak_a'), pg_temp.id('mia'), 'student');
SELECT pg_temp.add_work('mia');
INSERT INTO ref SELECT 'mia_' || s.w, gen_random_uuid()::text
  FROM (VALUES ('ana_1'), ('ana_2'), ('dora_1'), ('dora_2'), ('dora_3'), ('own')) AS s (w);
INSERT INTO ref VALUES ('proof_ana', gen_random_uuid()::text), ('proof_dora', gen_random_uuid()::text);
-- The writer of the guidance is the holder of the course; here Nina, until the end of this part.
INSERT INTO institution.course_holder (course_id, institution_id, user_id, assigned_by)
VALUES (pg_temp.id('k1'), pg_temp.id('fak_a'), pg_temp.id('nina'), pg_temp.id('iva'));
CREATE FUNCTION pg_temp.mia_team(p_team text, p_action text) RETURNS void LANGUAGE sql AS $$
  INSERT INTO institution.work_team_member_event (institution_id, assignment_id, team_id, student_id, action, actor_id, actor_role)
  VALUES (pg_temp.id('fak_a'), pg_temp.id('z1'), pg_temp.val(p_team)::uuid, pg_temp.id('mia'), p_action, pg_temp.id('vesna'), 'teacher')
$$;
-- 'ok', or the error code: a source for Mia, a request for its proof, the end of both.
CREATE FUNCTION pg_temp.writes(p_who text, p_what text, p_source text) RETURNS text LANGUAGE sql AS $$
  SELECT regexp_replace(pg_temp.ask(p_who, CASE p_what
    WHEN 'save' THEN format($q$ SELECT 'ok' FROM institution.save_teacher_work_source({z1}, {mia}, %L::jsonb, 'required') $q$,
      jsonb_build_object('id', pg_temp.val('mia_' || p_source), 'type', 'book', 'year', 2020, 'title', 'Izmišljena knjiga', 'place', 'Zagreb',
        'publisher', 'Izmišljeni izdavač', 'authors', '[{"kind":"person","family":"Horvat","given":"Ivan"}]'::jsonb))
    WHEN 'delete' THEN format('SELECT institution.delete_teacher_work_source({z1}, {mia}, {mia_%s})::text', p_source)
    WHEN 'ask for a proof' THEN format($q$ SELECT 'ok' FROM app.teacher_proof_request_put({doc_mia}, {mia_%s}, 'Priloži stranicu.', now() + interval '7 days') $q$, p_source)
    WHEN 'close the request' THEN format('SELECT app.teacher_proof_request_close({doc_mia}, {mia_%s})::text', p_source)
  END), '^([0-9A-Z]{5}): .*$', '\1')
$$;
-- The sources and requests the guidance shows, by the time they were added.
CREATE FUNCTION pg_temp.guidance(p_who text) RETURNS text LANGUAGE sql AS $$
  SELECT CASE WHEN g.said ~ '^[0-9A-Z]{5}: ' THEN substr(g.said, 1, 5)
         ELSE (SELECT concat_ws(' | ', coalesce(string_agg(substr(r.name, 5), ',' ORDER BY r.name) FILTER (WHERE g.said::jsonb -> 'sources' @> jsonb_build_array(jsonb_build_object('id', r.val))), '-'),
                                coalesce(string_agg(substr(r.name, 5), ',' ORDER BY r.name) FILTER (WHERE g.said::jsonb -> 'proofRequests' @> jsonb_build_array(jsonb_build_object('sourceId', r.val))), '-'))
                 FROM ref r WHERE r.name LIKE 'mia\_%') END
    FROM (SELECT pg_temp.ask(p_who, 'SELECT app.teacher_source_guidance({doc_mia})::text') AS said) g
$$;
-- A proof of the source from Ana's team, added at the time of the call.
CREATE FUNCTION pg_temp.add_proof(p_name text) RETURNS void LANGUAGE sql AS $$
  INSERT INTO institution.source_proof (id, institution_id, assignment_id, student_id, source_id, page, image, byte_size, sha256)
  VALUES (pg_temp.id(p_name), pg_temp.id('fak_a'), pg_temp.id('z1'), pg_temp.id('mia'), pg_temp.id('mia_ana_2'), '1', '\xffd8ffe0', 4, encode(sha256('\xffd8ffe0'), 'hex'))
$$;
SELECT pg_temp.mia_team('team_ana', 'join');
SELECT is(pg_temp.writes('nina', 'save', s.w), 'ok', 'in Ana''s team Nina adds a source, ' || s.w) FROM (VALUES ('ana_1'), ('ana_2')) AS s (w);
SELECT pg_temp.add_proof('proof_ana');
SELECT pg_temp.mia_team('team_ana', 'leave');
SELECT pg_temp.mia_team('team_dora', 'join');
SELECT is(pg_temp.writes('vesna', 'save', s.w), 'ok', 'in Dora''s team Vesna adds a source, ' || s.w) FROM (VALUES ('dora_1'), ('dora_2'), ('dora_3')) AS s (w);
SELECT pg_temp.add_proof('proof_dora');
INSERT INTO institution.source_proof_request (institution_id, assignment_id, student_id, source_id, instruction, due_at, requested_by)
SELECT pg_temp.id('fak_a'), pg_temp.id('z1'), pg_temp.id('mia'), pg_temp.val('mia_' || s.w)::uuid, 'Priloži stranicu.', now() + interval '7 days', pg_temp.id('vesna')
  FROM (VALUES ('ana_2'), ('dora_1')) AS s (w);
SELECT is(pg_temp.writes(a.who, a.what, a.source), a.said, format('in Dora''s team, %s: %s %s is %s', a.who, a.what, a.source, a.said))
  FROM (VALUES (1, 'nina', 'save', 'own', 'ZD403'), (2, 'nina', 'save', 'ana_1', 'ZD403'), (3, 'nina', 'save', 'dora_1', 'ZD403'),
               (4, 'nina', 'delete', 'dora_1', 'ZD403'), (5, 'nina', 'ask for a proof', 'dora_1', 'ZD403'),
               (6, 'nina', 'ask for a proof', 'ana_2', 'ZD403'), (7, 'nina', 'close the request', 'dora_1', 'false'),
               (8, 'lena', 'save', 'own', 'ZD403'), (9, 'iva', 'save', 'own', 'ZD403'), (10, 'marko', 'save', 'own', 'ZD403'),
               (11, 'iva', 'delete', 'ana_1', 'ZD403'), (12, 'ana', 'delete', 'ana_1', 'ZD403'), (13, 'anon', 'delete', 'ana_1', 'ZD401'),
               (14, 'vesna', 'save', 'ana_1', 'ok')) AS a (n, who, what, source, said);
SELECT is(pg_temp.guidance(a.who), a.said, 'the sources and requests of Mia for ' || a.who || ': ' || a.said)
  FROM (VALUES ('vesna', 'ana_1,ana_2,dora_1,dora_2,dora_3 | ana_2,dora_1'), ('nina', 'ana_2 | -'), ('karlo', 'ana_2 | -'),
               ('marko', 'ZD403'), ('iva', 'ZD403'), ('anon', 'ZD401')) AS a (who, said);
-- A proof is a row of its own: a reader of the source still needs the work the proof was added in.
SELECT is(concat_ws(' | ',
            pg_temp.ask(a.who, 'SELECT count(*)::text FROM institution.source_proofs({z1}, {mia_ana_2}, {mia})'),
            regexp_replace(pg_temp.ask(a.who, 'SELECT ''ok'' FROM institution.read_source_proof_image({z1}, {mia_ana_2}, {proof_ana}, {mia})'), '^([0-9A-Z]{5}): .*$', '\1'),
            regexp_replace(pg_temp.ask(a.who, 'SELECT ''ok'' FROM institution.read_source_proof_image({z1}, {mia_ana_2}, {proof_dora}, {mia})'), '^([0-9A-Z]{5}): .*$', '\1'),
            pg_temp.ask(a.who, 'SELECT g ->> ''proofCount'' FROM jsonb_array_elements(app.teacher_source_guidance({doc_mia}) -> ''sources'') g WHERE g ->> ''id'' = {mia_ana_2}::text')),
          a.said, 'the proofs of one source from two times for ' || a.who || ': ' || a.said)
  FROM (VALUES ('vesna', '2 | ok | ok | 2'), ('nina', '1 | ok | ZD403 | 1'), ('karlo', '1 | ok | ZD403 | 1')) AS a (who, said);
SELECT is(regexp_replace(pg_temp.ask(a.who, 'SELECT ''ok'' FROM institution.work_profile_of({z1}, {mia})'), '^([0-9A-Z]{5}): .*$', '\1'), 'ok',
          'no profile yet, nothing to refuse: ' || a.who)
  FROM (VALUES ('vesna'), ('nina')) AS a (who);
INSERT INTO institution.work_profile (institution_id, assignment_id, student_id, title)
VALUES (pg_temp.id('fak_a'), pg_temp.id('z1'), pg_temp.id('mia'), 'Izmišljen naslov');
SELECT pg_temp.mia_team('team_dora', 'leave');
-- A request made now does not open a source from Dora's team.
SELECT is(pg_temp.writes('nina', 'ask for a proof', 'dora_3'), 'ZD403', 'after both teams, nina: a new request for dora_3 is ZD403');
INSERT INTO institution.source_proof_request (institution_id, assignment_id, student_id, source_id, instruction, due_at, requested_by)
VALUES (pg_temp.id('fak_a'), pg_temp.id('z1'), pg_temp.id('mia'), pg_temp.id('mia_dora_3'), 'Priloži stranicu.', now() + interval '7 days', pg_temp.id('vesna'));
SELECT is(pg_temp.writes('nina', 'close the request', 'dora_3'), 'false', 'after both teams, nina: close the request dora_3 is false');
SELECT is(pg_temp.writes(a.who, a.what, a.source), a.said, format('after both teams, %s: %s %s is %s', a.who, a.what, a.source, a.said))
  FROM (VALUES (1, 'nina', 'save', 'own', 'ok'), (2, 'nina', 'ask for a proof', 'own', 'ok'), (3, 'nina', 'ask for a proof', 'ana_2', 'ZD403'),
               (4, 'nina', 'close the request', 'ana_2', 'false'), (5, 'nina', 'save', 'dora_2', 'ZD403'), (6, 'nina', 'delete', 'dora_2', 'ZD403'),
               (7, 'nina', 'delete', 'ana_1', 'ZD403'), (8, 'vesna', 'delete', 'dora_2', 'true'), (9, 'nina', 'delete', 'dora_2', 'false'))
       AS a (n, who, what, source, said);
SELECT is(pg_temp.guidance(a.who), a.said, 'after both teams, the sources and requests for ' || a.who || ': ' || a.said)
  FROM (VALUES ('nina', 'ana_2,own | own'), ('vesna', 'ana_1,ana_2,dora_1,dora_3,own | ana_2,dora_1,dora_3,own')) AS a (who, said);
SELECT is(pg_temp.writes(a.who, a.what, a.source), a.said, format('at the end, %s: %s %s is %s', a.who, a.what, a.source, a.said))
  FROM (VALUES (1, 'nina', 'close the request', 'own', 'true'), (2, 'nina', 'delete', 'own', 'true'), (3, 'nina', 'delete', 'ana_2', 'true'))
       AS a (n, who, what, source, said);
SELECT is(regexp_replace(pg_temp.ask(a.who, 'SELECT title FROM institution.work_profile_of({z1}, {mia})'), '^([0-9A-Z]{5}): .*$', '\1'), a.said,
          'the profile Mia kept in Dora''s team for ' || a.who || ': ' || a.said)
  FROM (VALUES ('vesna', 'Izmišljen naslov'), ('nina', 'ZD403'), ('karlo', 'ZD403'), ('lena', 'ZD403'), ('marko', 'ZD403'), ('iva', 'ZD403'), ('anon', 'ZD401')) AS a (who, said);
DELETE FROM institution.course_holder WHERE course_id = pg_temp.id('k1') AND user_id = pg_temp.id('nina');

-- 3. The action log of the course names only the documents the teacher reads.
SELECT is(pg_temp.log(a.who), a.said, 'the action log of K1 for ' || a.who || ': ' || a.said)
  FROM (VALUES ('vesna', 'ana,dora,karlo'), ('nina', 'ana'), ('karlo', 'ana'), ('lena', '-'),
               ('marko', 'ZD404'), ('ana', 'ZD404'), ('anon', 'ZD401')) AS a (who, said);
SELECT is(pg_temp.ask('nina', $$ SELECT ({k1}::text = ANY (subjects) AND {z1}::text = ANY (subjects))::text FROM app.action_log_scope('course', {k1}) $$),
          'true', 'the course and its assignments stay in the log of every teacher');

-- The documents of a course are the works each person reaches, one by one.
SELECT is((SELECT string_agg(d, ',' ORDER BY d) FROM institution.user_course_documents(pg_temp.id(a.who), pg_temp.id('k1')) d),
          (SELECT string_agg(d.id, ',' ORDER BY d.id) FROM evidence.document d JOIN evidence.project p ON p.id = d.project_id
             JOIN institution.assignment z ON z.id = p.assignment_id AND z.course_id = pg_temp.id('k1')
            WHERE institution.user_course_work(pg_temp.id(a.who), p.assignment_id, p.principal_id)
               OR institution.user_group_work(pg_temp.id(a.who), p.assignment_id, p.principal_id)),
          'the documents of K1 for ' || a.who || ' are the works they reach')
  FROM (VALUES ('vesna'), ('nina'), ('karlo'), ('lena')) AS a (who);
SELECT is((SELECT count(*) FROM institution.user_course_documents(pg_temp.id(a.who), pg_temp.id('k1'))), 0::bigint,
          'and none for ' || a.who || ', who teaches nothing there')
  FROM (VALUES ('marko'), ('ana'), ('boris'), ('iva')) AS a (who);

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
SELECT is((SELECT string_agg(d, ',' ORDER BY d) FROM institution.user_course_documents(pg_temp.id('nina'), pg_temp.id('k1')) d),
          concat_ws(',', pg_temp.val('doc_ana'), pg_temp.val('doc_dora'), pg_temp.val('doc_mia')), 'and the documents of the course, with the new own work of Mia');
-- What is kept of one member of a team is read with the work of the team: a
-- place in the group of the member alone does not open it, one in the group of
-- the holder does.
SAVEPOINT two_groups;
INSERT INTO ref VALUES ('g432', '00000000-0000-4000-8000-000000043201'), ('n432', '00000000-0000-4000-8000-000000043202');
INSERT INTO institution.seminar_group (id, course_id, institution_id, name, created_by)
VALUES (pg_temp.id('g432'), pg_temp.id('k1'), pg_temp.id('fak_a'), 'Skupina 432', pg_temp.id('vesna'));
UPDATE institution.seminar_group_member SET valid_to = valid_from + interval '1 second' WHERE group_id = pg_temp.id('g431') AND user_id = pg_temp.id('dora');
INSERT INTO institution.seminar_group_member (group_id, course_id, institution_id, user_id, assigned_by, valid_from)
VALUES (pg_temp.id('g432'), pg_temp.id('k1'), pg_temp.id('fak_a'), pg_temp.id('dora'), pg_temp.id('vesna'), now() - interval '1 day' + interval '1 second');
INSERT INTO evidence.submission_note (id, institution_id, assignment_id, student_id, text, created_at)
VALUES (pg_temp.id('n432'), pg_temp.id('fak_a'), pg_temp.id('z1'), pg_temp.id('boris'), 'Izmišljena bilješka', now());
CREATE FUNCTION pg_temp.note_of_boris(p_who text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_who, 'SELECT count(*)::text FROM app.submission_notes({z1}, {boris}) n WHERE n.id = {n432}')
$$;
SELECT is(pg_temp.note_of_boris('nina'), 'ZD403: forbidden', 'a place in the group of the member alone does not open what is kept of the member');
INSERT INTO institution.seminar_group_teacher (group_id, course_id, institution_id, user_id, assigned_by, valid_from)
VALUES (pg_temp.id('g432'), pg_temp.id('k1'), pg_temp.id('fak_a'), pg_temp.id('nina'), pg_temp.id('vesna'), now() - interval '1 day');
SELECT is(pg_temp.note_of_boris('nina'), '1', 'with a place in the group of the holder as well it does');
SELECT is(pg_temp.note_of_boris('vesna'), '1', 'and for the teacher of the whole course');
ROLLBACK TO SAVEPOINT two_groups;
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

-- 7b. A notification about a work is listed with the work.
INSERT INTO ref SELECT 'talk_' || w.who, pg_temp.ask(w.who, format($$ SELECT message_id::text FROM collaboration.create_work_message(%L, 'Izmišljeno pitanje.') $$,
                                                                   pg_temp.val('doc_' || w.who)))
  FROM (VALUES ('ana'), ('dora')) AS w (who);
INSERT INTO ref SELECT 'slot_' || w.who, pg_temp.ask(w.who, format($$ SELECT id::text FROM institution.request_consultation_slot(%L, now() + interval '3 days') $$,
                                                                   pg_temp.val('doc_' || w.who)))
  FROM (VALUES ('ana'), ('dora')) AS w (who);
INSERT INTO ref SELECT x.kind || '_' || w.who, gen_random_uuid()::text FROM (VALUES ('ana'), ('dora')) AS w (who), (VALUES ('request'), ('handed'), ('sent')) AS x (kind);
SET CONSTRAINTS ALL DEFERRED;
CREATE TEMP TABLE z1_now ON COMMIT DROP AS SELECT a.current_version, v.due_at
  FROM institution.assignment a JOIN institution.assignment_version v ON v.assignment_id = a.id AND v.version_no = a.current_version WHERE a.id = pg_temp.id('z1');
GRANT SELECT ON z1_now TO PUBLIC;
CREATE FUNCTION pg_temp.submitted_body() RETURNS text LANGUAGE sql AS $$
  SELECT jsonb_build_object('type', 'image', 'attachmentId', pg_temp.id('image_ana'),
                            'attachmentSha256', repeat('a', 64))::text
$$;
SET LOCAL ROLE ductus_evidence;
INSERT INTO evidence.document_revision (document_id, institution_id, revision, base_revision, principal_id, content_hash)
SELECT pg_temp.val('doc_' || w.who), pg_temp.id('fak_a'), 1, 0, pg_temp.id(w.who),
       CASE WHEN w.who = 'ana' THEN encode(sha256(convert_to(pg_temp.submitted_body(), 'UTF8')), 'hex') ELSE pg_temp.text_hash() END
  FROM (VALUES ('ana'), ('dora')) AS w (who);
INSERT INTO evidence.document_checkpoint (document_id, institution_id, revision, body)
VALUES (pg_temp.val('doc_ana'), pg_temp.id('fak_a'), 1, pg_temp.submitted_body());
INSERT INTO evidence.submission_request (id, institution_id, assignment_id, assignment_version, project_id, document_id, principal_id, revision, content_hash, requested_at)
SELECT pg_temp.id('request_' || w.who), pg_temp.id('fak_a'), pg_temp.id('z1'), z.current_version, 'project-' || pg_temp.val('doc_' || w.who),
       pg_temp.val('doc_' || w.who), pg_temp.id(w.who), 1,
       CASE WHEN w.who = 'ana' THEN encode(sha256(convert_to(pg_temp.submitted_body(), 'UTF8')), 'hex') ELSE pg_temp.text_hash() END, now()
  FROM (VALUES ('ana'), ('dora')) AS w (who), z1_now z;
INSERT INTO evidence.submission (id, submission_request_id, institution_id, principal_id, assignment_id, assignment_version, revision, artifact_hash, requested_at, due_at, recorded_at)
SELECT pg_temp.id('handed_' || w.who), q.id, q.institution_id, q.principal_id, q.assignment_id, q.assignment_version, q.revision, q.content_hash, q.requested_at, z.due_at, clock_timestamp()
  FROM (VALUES ('ana'), ('dora')) AS w (who) JOIN evidence.submission_request q ON q.id = pg_temp.id('request_' || w.who), z1_now z;
RESET ROLE;
SET CONSTRAINTS ALL IMMEDIATE;
INSERT INTO collaboration.revision_send (id, institution_id, assignment_id, owner_id, document_id, round, answered_seq)
SELECT pg_temp.id('sent_' || w.who), pg_temp.id('fak_a'), pg_temp.id('z1'), pg_temp.id(w.who), pg_temp.val('doc_' || w.who), 1, 1
  FROM (VALUES ('ana'), ('dora')) AS w (who);
INSERT INTO institution.notification (institution_id, recipient_id, kind, event_key, target_id)
SELECT pg_temp.id('fak_a'), pg_temp.id(t.who), k.kind, k.kind || ':' || pg_temp.val(k.of || '_' || w.who), pg_temp.id('z1')
  FROM (VALUES ('vesna'), ('nina'), ('lena')) AS t (who), (VALUES ('ana'), ('dora')) AS w (who),
       (VALUES ('message_posted', 'talk'), ('slot_requested', 'slot'), ('submission_received', 'handed'), ('revision_sent', 'sent')) AS k (kind, of)
ON CONFLICT DO NOTHING;
CREATE FUNCTION pg_temp.news(p_actor text) RETURNS text LANGUAGE sql AS $$
  SELECT concat_ws(' | ', pg_temp.reads(p_actor, $q$ SELECT string_agg(document_id, ',') FROM institution.list_message_slot_notifications(NULL) WHERE kind = 'message_posted' $q$),
                   pg_temp.reads(p_actor, $q$ SELECT string_agg(document_id, ',') FROM institution.list_message_slot_notifications(NULL) WHERE kind = 'slot_requested' $q$),
                   pg_temp.reads(p_actor, $q$ SELECT string_agg(student_id::text, ',') FROM institution.list_work_event_notifications(NULL) WHERE kind = 'submission_received' $q$),
                   pg_temp.reads(p_actor, $q$ SELECT string_agg(student_id::text, ',') FROM institution.list_work_event_notifications(NULL) WHERE kind = 'revision_sent' $q$))
$$;
SELECT is(pg_temp.news(a.who), a.said, 'notifications about messages, slots, submissions and revisions for ' || a.who || ': ' || a.said)
  FROM (VALUES ('vesna', 'ana,dora | ana,dora | ana,dora | ana,dora'), ('nina', 'ana | ana | ana | ana'), ('lena', '- | - | - | -')) AS a (who, said);

-- The named image in Ana's recorded submission opens before a receipt.
-- Its research attachment opens only after the receipt names the same submission.
SELECT is(pg_temp.added('vesna', 'ana'), '1 0 1 0 1 ZD403 ZD403', 'Vesna reads the submitted image but not an unconfirmed research file');
SET LOCAL session_replication_role = replica;
SET LOCAL ROLE ductus_evidence;
INSERT INTO evidence.submission_receipt (submission_id, institution_id, principal_id, issuance_id,
  key_id, key_version, signed_at, receipt_payload, payload_digest_sha256, signature)
SELECT s.id, s.institution_id, s.principal_id, gen_random_uuid(), 'fixture', '1', clock_timestamp(), '{}',
       encode(sha256('{}'), 'hex'), '{"keyId":"fixture","keyVersion":"1"}'
FROM evidence.submission s WHERE s.id = pg_temp.id('handed_ana');
RESET ROLE;
SET LOCAL session_replication_role = origin;
SELECT is(pg_temp.added('vesna', 'ana'), '1 0 1 1 1 ZD403 1', 'Vesna reads Ana''s image and research file once both are published');
SELECT is(pg_temp.added('nina', 'ana'), '1 0 1 1 1 ZD403 1', 'Nina has the same access to the published files of Ana''s work');
SELECT is(pg_temp.added('marko', 'ana'), 'ZD403 ZD403 ZD403 ZD403 ZD403 ZD403 ZD403',
  'publication does not give a different course teacher access to the files');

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

-- The deadline of the team follows the same work: it is granted and listed by
-- the relation with the holder, also once the holder is no longer a member.
SELECT is(regexp_replace(pg_temp.ask(a.who, format($$ SELECT 'ok' FROM institution.grant_team_deadline({z1}, {team_dora}, 'late_exception', %L::timestamptz, 'justified') $$,
                                                   now() + interval '40 days')), '^([0-9A-Z]{5}): .*$', '\1'), a.said,
          'a deadline for the team its holder left: ' || a.who || ' ' || a.said)
  FROM (VALUES (1, 'nina', 'ZD403'), (2, 'karlo', 'ZD403'), (3, 'lena', 'ZD403'), (4, 'marko', 'ZD403'), (5, 'iva', 'ZD403'), (6, 'boris', 'ZD403'),
               (7, 'vesna', 'ok')) AS a (n, who, said);
SELECT is(regexp_replace(pg_temp.ask(a.who, 'SELECT count(*)::text FROM institution.team_deadline_grants({z1}) g WHERE g.team_id = {team_dora}'),
                         '^([0-9A-Z]{5}): .*$', '\1'), a.said, 'the deadlines of that team listed by ' || a.who || ': ' || a.said)
  FROM (VALUES ('vesna', '1'), ('nina', '0'), ('karlo', '0'), ('lena', '0'), ('marko', 'ZD403'), ('iva', 'ZD403'), ('boris', 'ZD403')) AS a (who, said);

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
-- A teacher of the course needs no place of an assistant, also with one that
-- ended: the place in the group is given and the ended one stays ended.
INSERT INTO institution.course_assistant (course_id, institution_id, user_id, revoked_at)
SELECT pg_temp.id('k1'), pg_temp.id('fak_a'), pg_temp.id(t.who), now() FROM (VALUES ('marko'), ('nina')) AS t (who);
SELECT is(pg_temp.ask(a.giver, format('SELECT institution.assign_group_teacher({g431}, %L)::text', pg_temp.id(a.who))) || ' | ' || pg_temp.places(a.who),
          'true | 1 | f', a.giver || ' gives a teacher of the course a place in the group: ' || a.who)
  FROM (VALUES ('iva', 'marko'), ('marko', 'nina')) AS a (giver, who);
SELECT is(pg_temp.ask('marko', format('SELECT ''ok'' FROM institution.replace_course_assistants({k1}, %L::uuid[])',
                                      (SELECT array_agg(x.user_id) FROM institution.course_assistant x
                                        WHERE x.course_id = pg_temp.id('k1') AND x.revoked_at IS NULL))),
          'ok', 'and the list of the assistants can be saved as it is');
SELECT pg_temp.tick();
SELECT pg_temp.add_work('boris');
SELECT is(pg_temp.can('vesna', pg_temp.val('doc_' || a.who)), a.said, 'Vesna in the group of ' || a.who || ': ' || a.said)
  FROM (VALUES ('boris', 'read,comment,open_fast_path,propose'), ('dora', '-')) AS a (who, said);

SELECT ok(institution.user_group_work(pg_temp.id(a.who), pg_temp.id('z1'), pg_temp.id('boris')), 'the place in the group opens the new work: ' || a.who)
  FROM (VALUES ('marko'), ('nina')) AS a (who);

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

SELECT is(pg_temp.added('marko', 'ana'), '1 0 1 1 1 ZD403 1',
  'the new holder reads the same published files after the handover');
SELECT is(pg_temp.added('vesna', 'ana'), 'ZD403 ZD403 ZD403 ZD403 ZD403 ZD403 ZD403',
  'the former holder loses access to the published files');

SELECT * FROM finish();
ROLLBACK;
