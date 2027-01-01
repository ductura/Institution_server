-- DEMO-BOGATO: a rich invented demo of demo-fakultet for the presentation,
-- loaded after db/main/local/seed.sql (which makes demo-operater an
-- administrator of demo-fakultet and, on the local stack only, the platform
-- operator, and the faculty work rules). Local stack and
-- staging only, never production, never a migration. `node
-- db/main/local/demo-bogato.ts` runs it locally; docs/STAGING.md step 6c
-- gives the staging command, which
-- drops the psql guard below and replaces the issuer, as for seed.sql.
--
-- Every row is written by an application function under the session of an
-- invented account, as the product does after a sign-in: no direct INSERT and
-- nothing that needs a superuser or BYPASSRLS. Reads that decide whether a
-- step is already done are plain reads of identity and institution, which the
-- session role of the seed (the owner, `ductus_identity` on staging) sees.
--
-- Contents (all invented, demo-fakultet, academic year 2026/2027):
-- * five teachers with a login: demo-teacher, demo-teacher-2, demo-profesor,
--   demo-docentica (holders of four courses each) and demo-asistentica
--   (assistant in three courses, committee member);
-- * six students with a login (demo-student, demo-student-12, demo-student-8 to
--   demo-student-11), each enrolled in all 16 courses;
-- * 80 students without a login (demo-popis-01 to demo-popis-80, no account of
--   the fake provider), only in the large course and as mentees;
-- * the large course "Uvod u gradske studije" with 86 students in
--   four seminar groups, each with its own teacher;
-- * one or two assignments with deadlines per course and four exam terms;
-- * a rubric of three criteria, with the points of each level, on the
--   seminar paper of the large course (OC-1);
-- * eleven mentorships of four mentors (opened, or asked for and approved),
--   two open requests, and thesis topics, committees and stages.
--
-- A rerun adds no row except closed sessions: each step is idempotent or
-- skipped when done. One DO block is one transaction.
\set ON_ERROR_STOP on
SELECT pg_catalog.inet_server_addr() IS NULL AS local_socket \gset
\if :local_socket
\else
  DO $$ BEGIN RAISE EXCEPTION 'db/main/local/demo-bogato.sql is for the local stack only'; END $$;
\endif

DO $bogato$
DECLARE
  c_issuer constant text := 'http://localhost:8090';
  c_home_org constant text := 'demo.ductus.test';
  c_year constant text := '2026/2027';
  -- 1 operator, 2-6 teachers, 7-12 students with a login; 13.. the list.
  c_subjects constant text[] := ARRAY['demo-operater', 'demo-teacher', 'demo-teacher-2', 'demo-profesor',
    'demo-docentica', 'demo-asistentica', 'demo-student', 'demo-student-12', 'demo-student-8',
    'demo-student-9', 'demo-student-10', 'demo-student-11'];
  c_given constant text[] := ARRAY['Oto', 'Petar', 'Maja', 'Zoran', 'Tea', 'Nina', 'Lucija', 'Marko',
    'Ena', 'Filip', 'Klara', 'Toma'];
  c_family constant text[] := ARRAY['Operić', 'Kranjčec', 'Džombić', 'Kamenjak', 'Mrežić', 'Pavlačić',
    'Đaković', 'Ljubić', 'Brodarić', 'Mlinarić', 'Ožegović', 'Bilješko'];
  c_list_given constant text[] := ARRAY['Ana', 'Borna', 'Cvita', 'Dora', 'Erik', 'Frane', 'Gita', 'Hana',
    'Ivo', 'Jura'];
  c_list_family constant text[] := ARRAY['Bršljanić', 'Ćirkovac', 'Dubravić', 'Gromačić', 'Jelenčić',
    'Kestenić', 'Lipovčak', 'Žirovac'];
  c_list constant integer := 80;
  c_staff constant integer := 6;
  -- The courses: name, holder (index above), AI policy.
  c_courses constant text[] := ARRAY[
    'Uvod u gradske studije', 'Povijest gradskih trgova',
    'Praktikum iz kartografije četvrti', 'Seminar iz prometa pješaka',
    'Sociologija susjedstva', 'Seminar iz gradske buke',
    'Praktikum iz anketiranja stanara', 'Ekonomija tržnica',
    'Seminar iz gradskog zelenila', 'Hidrologija kišnih vrtova',
    'Praktikum iz mjerenja svjetla', 'Klimatologija ulice',
    'Seminar iz javnih knjižnica', 'Etika javnog prostora',
    'Praktikum iz akademskog čitanja', 'Retorika gradskih vijeća'];
  c_holders constant integer[] := ARRAY[2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5];
  c_policies constant text[] := ARRAY['partially_allowed', 'prohibited', 'encouraged', 'partially_allowed'];
  -- The large course's groups and their teachers.
  c_groups constant text[] := ARRAY['Grupa A', 'Grupa B', 'Grupa C', 'Grupa D'];
  c_group_teachers constant integer[] := ARRAY[2, 3, 4, 5];
  -- demo-asistentica assists in three courses of three holders.
  c_assisted constant integer[] := ARRAY[5, 9, 13];
  c_terms constant text[] := ARRAY['Zimski ispitni rok, 1. termin', 'Zimski ispitni rok, 2. termin',
    'Ljetni ispitni rok', 'Jesenski ispitni rok'];
  c_term_days constant date[] := ARRAY[DATE '2027-01-25', DATE '2027-02-08', DATE '2027-06-21',
    DATE '2027-09-06'];
  c_term_source constant text := 'https://demo.ductus.test/ispitni-rokovi';
  -- Mentorships opened by the mentor: mentor index, student index, type, topic.
  -- Students 13.. are the list (13 = demo-popis-01).
  c_open_mentor constant integer[] := ARRAY[2, 2, 3, 3, 3, 4, 4, 4, 5, 5];
  c_open_student constant integer[] := ARRAY[13, 14, 15, 16, 17, 9, 18, 19, 20, 21];
  c_open_type constant text[] := ARRAY['bachelor_thesis', 'master_thesis', 'bachelor_thesis',
    'bachelor_thesis', 'master_thesis', 'bachelor_thesis', 'master_thesis', 'bachelor_thesis',
    'master_thesis', 'bachelor_thesis'];
  c_open_topic constant text[] := ARRAY[
    'Zapis procesa pisanja kao potpora učenju', 'Ductura i prijava preko AAI@EduHr',
    'Pregled radova nastavnika u Ducturi', 'Pravila o AI pomoćniku po kolegiju u Ducturi',
    'Mentorstvo završnih radova u Ducturi', 'Predaja rada i potvrda primitka u Ducturi',
    'Ankete u Ducturi kao alat nastave', 'Izvori i citiranje u uređivaču Ducture',
    'Ductura na fakultetu: prvi semestar', 'Pristup iz odnosa: kolegij, zadatak i mentorstvo'];
  -- Thesis progress, by student index: topic title, target state.
  c_thesis_student constant integer[] := ARRAY[9, 13, 15, 18, 20, 10];
  c_thesis_target constant text[] := ARRAY['defense_scheduled', 'submitted_to_office', 'defended',
    'proposed', 'defense_scheduled', 'proposed'];
  c_thesis_title constant text[] := ARRAY[
    'Ductura i zapis procesa pisanja studentskih radova', 'Mentorstvo završnog rada u Ducturi',
    'Pravila o AI pomoćniku u Ducturi: od fakulteta do zadatka', 'Predaja i pregled radova u Ducturi',
    'Ductura kao zajednički prostor studenta i mentora', 'Uvođenje Ducture na fakultetu'];
  -- The assignment of each course: a paper about Ductura (odd: seminar paper,
  -- even: short paper).
  c_assignment_title constant text[] := ARRAY[
    'Seminarski rad: jasna pravila o AI pomoćniku u zadatku', 'Kratki osvrt: prijava u Ducturu preko AAI@EduHr',
    'Seminarski rad: zapis procesa pisanja u Ducturi', 'Kratki osvrt: predaja rada i potvrda primitka',
    'Seminarski rad: kako nastavnik u Ducturi pregledava radove', 'Kratki osvrt: rokovi i produljenja u Ducturi',
    'Seminarski rad: mentorstvo završnog rada u Ducturi', 'Kratki osvrt: izvori i citiranje u uređivaču Ducture',
    'Seminarski rad: Ductura kao zajednički prostor studenta i nastavnika', 'Kratki osvrt: ankete u Ducturi',
    'Seminarski rad: u Ducturi pristup nastaje iz odnosa, ne iz uloge', 'Kratki osvrt: uvoz teksta u uređivač Ducture',
    'Seminarski rad: pravila fakulteta o AI pomoćniku u Ducturi', 'Kratki osvrt: komentari mentora i dorada rada',
    'Seminarski rad: kako Ductura čuva podatke studenata', 'Kratki osvrt: prvi tjedan s Ducturom na kolegiju'];
  v_institution uuid;
  v_n integer;
  v_tokens text[] := ARRAY[]::text[];
  v_ids uuid[] := ARRAY[]::uuid[];
  v_subject text;
  v_courses uuid[] := ARRAY[]::uuid[];
  v_assignments uuid[] := ARRAY[]::uuid[];
  v_groups uuid[] := ARRAY[]::uuid[];
  v_missing integer[];
  v_code text;
  v_outcome text;
  v_mentorship uuid;
  v_mentor_index integer;
  v_request uuid;
  v_assignment uuid;
  v_version integer;
  v_document text;
  v_state text;
  v_stage text;
  v_mentor uuid;
  v_committee jsonb;
  v_others integer[];
  i integer;
  j integer;
BEGIN
  SELECT id INTO STRICT v_institution FROM identity.institution
   WHERE slug = 'demo-fakultet' AND aai_home_org = c_home_org;
  v_n := cardinality(c_subjects) + c_list;

  -- 1. Sign-in of every account, as the login callback does after the OIDC
  -- check. The list students sign in here once so that their account exists;
  -- the fake provider has no account for them, so nobody signs in as them.
  SET LOCAL ROLE ductus_auth;
  FOR i IN 1 .. v_n LOOP
    v_subject := CASE WHEN i <= cardinality(c_subjects) THEN c_subjects[i]
                      ELSE 'demo-popis-' || lpad((i - cardinality(c_subjects))::text, 2, '0') END;
    v_tokens := v_tokens || rtrim(translate(encode(
      sha256(uuid_send(gen_random_uuid()) || uuid_send(gen_random_uuid())), 'base64'), '+/', '-_'), '=');
    IF i <= cardinality(c_subjects) THEN
      PERFORM identity.open_session(c_issuer, v_subject, v_subject || '@' || c_home_org, c_home_org,
                                    sha256(convert_to(v_tokens[i], 'UTF8')), c_given[i], c_family[i], NULL,
                                    CASE WHEN i <= c_staff THEN 'hrEduPersonAffiliation' END, NULL,
                                    i > c_staff);
    ELSE
      j := i - cardinality(c_subjects) - 1;
      PERFORM identity.open_session(c_issuer, v_subject, v_subject || '@' || c_home_org, c_home_org,
                                    sha256(convert_to(v_tokens[i], 'UTF8')),
                                    c_list_given[j % 10 + 1], c_list_family[j / 10 + 1], NULL, NULL, NULL, true);
    END IF;
  END LOOP;
  RESET ROLE;
  FOR i IN 1 .. v_n LOOP
    v_subject := CASE WHEN i <= cardinality(c_subjects) THEN c_subjects[i]
                      ELSE 'demo-popis-' || lpad((i - cardinality(c_subjects))::text, 2, '0') END;
    v_ids := v_ids || (SELECT u.id FROM identity.user_account u
                        WHERE u.oidc_issuer = c_issuer AND u.oidc_subject = v_subject
                          AND u.institution_id = v_institution);
  END LOOP;
  IF array_position(v_ids, NULL) IS NOT NULL THEN
    RAISE EXCEPTION 'demo-bogato accounts are not in demo-fakultet';
  END IF;

  -- 2. The administrator (demo-operater, from seed.sql) confirms the teachers,
  -- creates the courses with their holders and adds the exam terms.
  SET LOCAL ROLE ductus_app;
  PERFORM set_config('app.session_token', v_tokens[1], true);
  FOR i IN 2 .. c_staff LOOP
    IF NOT EXISTS (SELECT 1 FROM institution.teacher_roles() t WHERE t.user_id = v_ids[i]
                    AND t.confirmed_at IS NOT NULL AND t.revoked_at IS NULL) THEN
      PERFORM institution.confirm_teacher_role(v_ids[i]);
    END IF;
  END LOOP;
  FOR i IN 1 .. cardinality(c_courses) LOOP
    v_courses := v_courses || institution.admin_create_course(
      c_courses[i], c_year, c_policies[(i - 1) % 4 + 1], v_ids[c_holders[i]]);
  END LOOP;
  FOR i IN 1 .. cardinality(c_terms) LOOP
    PERFORM institution.add_faculty_exam_term(c_terms[i], c_term_days[i], c_term_source);
  END LOOP;
  -- QA-DEMO-CISTO: the faculty rule of the seminar paper, the kind of the demo
  -- assignment of seed.sql. Encouraged, the highest rank, so that every demo
  -- seminar paper (prohibited, partially allowed, encouraged) stays within it.
  -- Only when no version is published yet (the admin reads the own faculty's).
  IF NOT EXISTS (SELECT 1 FROM institution.faculty_rule_version v WHERE v.work_type = 'seminar_paper') THEN
    PERFORM institution.publish_faculty_rule_version('seminar_paper', 0, 'encouraged',
      ARRAY['proofreading', 'literature_search'], 'basic', false);
  END IF;

  -- 3. Each holder sets the assignments of the own courses (a fixed request id
  -- makes each one idempotent); the large course has two.
  FOR i IN 1 .. cardinality(c_courses) LOOP
    PERFORM set_config('app.session_token', v_tokens[c_holders[i]], true);
    v_assignments := v_assignments || institution.create_assignment(
      v_courses[i], ('b09a0000-0000-4000-8000-0000000000' || lpad(i::text, 2, '0'))::uuid,
      c_assignment_title[i],
      'Napiši rad o Ducturi na zadanu temu: što Ductura nudi studentima i nastavnicima i kako se '
        || 'koristi na kolegiju. Osloni se na najmanje dva izvora i citiraj ih prema uputama fakulteta.',
      CASE WHEN i % 2 = 0 THEN 'short_paper' ELSE 'seminar_paper' END,
      '2026-10-05 08:00:00+02',
      -- Deadlines around the presentation: two past, the rest ahead.
      CASE WHEN i IN (3, 8) THEN timestamptz '2026-11-27 23:59:00+01'
           ELSE timestamptz '2026-12-14 23:59:00+01' + (i * interval '4 days') END,
      c_policies[(i - 1) % 4 + 1],
      CASE WHEN c_policies[(i - 1) % 4 + 1] = 'prohibited' THEN ARRAY[]::text[]
           ELSE ARRAY['proofreading', 'literature_search'] END, 'basic', false,
      CASE WHEN i % 2 = 0 THEN NULL ELSE 1500 END, CASE WHEN i % 2 = 0 THEN NULL ELSE 2500 END, 1);
  END LOOP;
  PERFORM set_config('app.session_token', v_tokens[2], true);
  PERFORM institution.create_assignment(
    v_courses[1], 'b09a0000-0000-4000-8000-000000000101', 'Esej: Ductura za deset godina',
    'Opiši kako bi Ductura mogla izgledati i što bi mogla nuditi za deset godina.',
    'seminar_paper', '2026-11-02 08:00:00+01', '2027-01-29 23:59:00+01', 'partially_allowed',
    ARRAY['proofreading'], 'basic', false, 2000, 3000, 1);
  -- OC-1: the seminar paper of the large course has a rubric; the points stand
  -- beside each level, the product neither adds them nor proposes a grade.
  IF NOT EXISTS (SELECT 1 FROM app.read_assignment_rubric_teacher(v_assignments[1])) THEN
    PERFORM app.publish_scaled_assignment_rubric(v_assignments[1], 0, $rubric$[
      {"id": "teza", "title": "Teza i argumentacija", "levels": [
        {"label": "Početno", "descriptor": "Teza nije jasna ili se u radu gubi."},
        {"label": "Dobro", "descriptor": "Teza je jasna, a većina tvrdnji ima obrazloženje."},
        {"label": "Izvrsno", "descriptor": "Teza je jasna, a svaka tvrdnja vodi prema zaključku."}]},
      {"id": "izvori", "title": "Izvori i citiranje", "levels": [
        {"label": "Početno", "descriptor": "Manje od dva izvora ili navodi bez izvora."},
        {"label": "Dobro", "descriptor": "Najmanje dva izvora, uz manje pogreške u citiranju."},
        {"label": "Izvrsno", "descriptor": "Izvori su dobro odabrani i dosljedno citirani."}]},
      {"id": "jezik", "title": "Jezik i struktura", "levels": [
        {"label": "Početno", "descriptor": "Odlomci nisu povezani, a pogreške otežavaju čitanje."},
        {"label": "Dobro", "descriptor": "Rad ima jasne dijelove i malo pogrešaka."},
        {"label": "Izvrsno", "descriptor": "Rad se čita lako, a dijelovi se prirodno nastavljaju."}]}
    ]$rubric$::jsonb, $scale$[
      {"id": "teza", "weight": null, "points": [2, 6, 10]},
      {"id": "izvori", "weight": null, "points": [1, 3, 5]},
      {"id": "jezik", "weight": null, "points": [1, 3, 5]}
    ]$scale$::jsonb);
  END IF;

  -- 4. Enrolment with a code, as a student does: the holder makes a code only
  -- when someone is missing, every missing student enrols with it and the
  -- holder revokes it. The large course takes the list as well.
  FOR i IN 1 .. cardinality(c_courses) LOOP
    v_missing := ARRAY[]::integer[];
    FOR j IN c_staff + 1 .. CASE WHEN i = 1 THEN v_n ELSE cardinality(c_subjects) END LOOP
      PERFORM set_config('app.session_token', v_tokens[j], true);
      IF institution.actor_course_role(v_courses[i]) IS NULL THEN
        v_missing := v_missing || j;
      END IF;
    END LOOP;
    CONTINUE WHEN cardinality(v_missing) = 0;
    PERFORM set_config('app.session_token', v_tokens[c_holders[i]], true);
    v_code := institution.create_enrollment_code(v_courses[i], now() + interval '1 day');
    FOREACH j IN ARRAY v_missing LOOP
      PERFORM set_config('app.session_token', v_tokens[j], true);
      SELECT e.outcome INTO v_outcome FROM institution.enroll_with_code(v_code) e;
      IF v_outcome IS DISTINCT FROM 'enrolled' THEN
        RAISE EXCEPTION 'demo-bogato: account % was not enrolled in course % (%)', j, i, v_outcome;
      END IF;
    END LOOP;
    PERFORM set_config('app.session_token', v_tokens[c_holders[i]], true);
    PERFORM institution.revoke_enrollment_code(v_courses[i]);
  END LOOP;

  -- 5. The large course: four groups with their teachers and the students
  -- round robin. (A group teacher cannot be the course editor: the editor must
  -- be a teacher member of the course, and no function adds a second one.)
  PERFORM set_config('app.session_token', v_tokens[2], true);
  FOR i IN 1 .. cardinality(c_groups) LOOP
    v_groups := v_groups || institution.create_seminar_group(v_courses[1], c_groups[i]);
    PERFORM institution.assign_group_teacher(v_groups[i], v_ids[c_group_teachers[i]]);
  END LOOP;
  FOR j IN c_staff + 1 .. v_n LOOP
    PERFORM institution.assign_group_student(v_groups[(j - c_staff - 1) % 4 + 1], v_ids[j]);
  END LOOP;

  -- 6. demo-asistentica assists in three courses (replacing the assistants is
  -- idempotent).
  FOREACH i IN ARRAY c_assisted LOOP
    PERFORM set_config('app.session_token', v_tokens[c_holders[i]], true);
    PERFORM institution.replace_course_assistants(v_courses[i], ARRAY[v_ids[6]]);
  END LOOP;
  RESET ROLE;

  -- 7. Mentorships opened by the mentor; an active one of the type is kept.
  FOR i IN 1 .. cardinality(c_open_mentor) LOOP
    CONTINUE WHEN EXISTS (SELECT 1 FROM institution.mentorship m
                           WHERE m.institution_id = v_institution AND m.student_id = v_ids[c_open_student[i]]
                             AND m.work_type = c_open_type[i] AND m.ended_at IS NULL);
    SET LOCAL ROLE ductus_app;
    PERFORM set_config('app.session_token', v_tokens[c_open_mentor[i]], true);
    PERFORM app.open_mentorship(v_ids[c_open_student[i]], c_open_type[i], c_open_topic[i]);
    RESET ROLE;
  END LOOP;

  -- 8. demo-student-9 asks demo-docentica for a master thesis mentorship and
  -- she approves; demo-student-10 and demo-popis-10 leave a request open.
  -- Rerun: an active mentorship or an open request is not asked again.
  IF NOT EXISTS (SELECT 1 FROM institution.mentorship m
                  WHERE m.institution_id = v_institution AND m.student_id = v_ids[10]
                    AND m.work_type = 'master_thesis' AND m.ended_at IS NULL) THEN
    SELECT r.id INTO v_request FROM institution.mentorship_request r
     WHERE r.institution_id = v_institution AND r.student_id = v_ids[10] AND r.teacher_id = v_ids[5]
       AND r.work_type = 'master_thesis'
       AND r.withdrawn_at IS NULL AND r.approved_at IS NULL AND r.declined_at IS NULL;
    SET LOCAL ROLE ductus_app;
    IF v_request IS NULL THEN
      PERFORM set_config('app.session_token', v_tokens[10], true);
      v_request := institution.request_mentorship(v_ids[5], 'master_thesis');
    END IF;
    PERFORM set_config('app.session_token', v_tokens[5], true);
    PERFORM app.approve_mentorship_request_once(v_request);
    RESET ROLE;
  END IF;
  FOR i IN 1 .. 2 LOOP
    j := CASE i WHEN 1 THEN 11 ELSE 22 END;
    v_mentor_index := CASE i WHEN 1 THEN 3 ELSE 4 END;
    CONTINUE WHEN EXISTS (
      SELECT 1 FROM institution.mentorship_request r
       WHERE r.institution_id = v_institution AND r.student_id = v_ids[j]
         AND r.withdrawn_at IS NULL AND r.declined_at IS NULL);
    SET LOCAL ROLE ductus_app;
    PERFORM set_config('app.session_token', v_tokens[j], true);
    PERFORM institution.request_mentorship(v_ids[v_mentor_index],
                                           CASE i WHEN 1 THEN 'bachelor_thesis' ELSE 'master_thesis' END);
    RESET ROLE;
  END LOOP;

  -- 9. Thesis progress: the student opens the thesis work and proposes a
  -- topic, the mentor approves it, the administrator names a committee and
  -- the mentor sets the stage. Each step is skipped when already done.
  FOR i IN 1 .. cardinality(c_thesis_student) LOOP
    SELECT m.id, m.mentor_id INTO STRICT v_mentorship, v_mentor FROM institution.mentorship m
     WHERE m.institution_id = v_institution AND m.student_id = v_ids[c_thesis_student[i]]
       AND m.ended_at IS NULL;
    SELECT a.id, a.current_version INTO STRICT v_assignment, v_version FROM institution.assignment a
     WHERE a.mentorship_id = v_mentorship;
    v_mentor_index := array_position(v_ids, v_mentor);
    SET LOCAL ROLE ductus_app;
    PERFORM set_config('app.session_token', v_tokens[c_thesis_student[i]], true);
    PERFORM institution.acknowledge_notice(v_assignment, v_version, 1);
    SELECT w.document_id INTO v_document FROM app.open_student_work(v_assignment, true) w
     WHERE w.outcome = 'opened';
    IF v_document IS NULL THEN
      RAISE EXCEPTION 'demo-bogato: the thesis work % did not open', i;
    END IF;
    SELECT t.state, t.version INTO v_state, v_version FROM app.read_work_thesis_topic(v_document) t;
    IF v_state = 'none' THEN
      SELECT t.state, t.version INTO v_state, v_version
        FROM app.set_work_thesis_topic(v_document, c_thesis_title[i],
               'Rad opisuje kako Ductura podržava pisanje, predaju i pregled radova.') t;
    END IF;
    IF c_thesis_target[i] <> 'proposed' THEN
      PERFORM set_config('app.session_token', v_tokens[v_mentor_index], true);
      IF v_state = 'proposed' THEN
        PERFORM app.decide_work_thesis_topic(v_document, v_version, 'approved', NULL);
      END IF;
      IF c_thesis_target[i] <> 'submitted_to_office' THEN
        -- A chair and a member from the other holders, and demo-asistentica.
        SELECT array_agg(k ORDER BY k) INTO v_others FROM generate_series(2, 5) k WHERE k <> v_mentor_index;
        v_committee := jsonb_build_array(
          jsonb_build_object('userId', v_ids[v_others[1]], 'role', 'chair'),
          jsonb_build_object('userId', v_ids[v_others[2]], 'role', 'member'),
          jsonb_build_object('userId', v_ids[6], 'role', 'member'));
        PERFORM set_config('app.session_token', v_tokens[1], true);
        PERFORM app.set_work_thesis_committee(v_document, v_committee);
        PERFORM set_config('app.session_token', v_tokens[v_mentor_index], true);
      END IF;
      SELECT s.stage INTO v_stage FROM app.read_work_thesis_stage(v_document) s;
      IF v_stage = 'none' THEN
        PERFORM app.set_work_thesis_stage(v_document, c_thesis_target[i],
          CASE c_thesis_target[i] WHEN 'defense_scheduled' THEN timestamptz '2027-01-22 10:00:00+01'
                                  WHEN 'defended' THEN timestamptz '2026-11-27 11:00:00+01' END);
      END IF;
    END IF;
    RESET ROLE;
  END LOOP;

  -- 10. Sign-out of every session.
  SET LOCAL ROLE ductus_app;
  FOR i IN 1 .. cardinality(v_tokens) LOOP
    PERFORM set_config('app.session_token', v_tokens[i], true);
    IF NOT identity.close_current_session() THEN
      RAISE EXCEPTION 'demo-bogato session % did not close', i;
    END IF;
  END LOOP;
  PERFORM set_config('app.session_token', '', true);
  RESET ROLE;
END
$bogato$;
