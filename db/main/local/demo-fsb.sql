-- DEMO-FSB: the invented third institution of the demo, Fakultet strojarstva i
-- brodogradnje, Sveučilište u Zagrebu (FSB), for studentica 2 (demo-student-2).
-- Loaded after db/main/local/seed.sql. Local stack and staging only, never
-- production, never a migration. `node db/main/local/demo-fsb.ts` runs it
-- locally; docs/STAGING.md step 6d gives the staging command, which drops the
-- psql guard below and replaces the issuer, as for demo-bogato.sql.
--
-- Nothing about FSB is in application code: the institution comes from the
-- home organisation fsb.demo.ductus.test that the fake provider releases for these accounts
-- (packages/test-fakes/oidc/accounts.ts), and everything below is rows tied
-- to that institution. All people, courses and works are invented.
--
-- Contents (academic year 2026/2027):
-- * the institution fsb (aai_home_org fsb.demo.ductus.test), its display name, issuer,
--   evidence domain, work rules and exam terms;
-- * an administratorica (demo-fsb-admin) and three teachers with a login;
-- * six courses (Nauka o čvrstoći, Termodinamika, Mehanika fluida, Elementi
--   konstrukcija, Tehnologija materijala, Brodske konstrukcije), each with an
--   assignment and a deadline; studentica 2 (Marta Kotlić, preddiplomski
--   studij Strojarstvo) is enrolled in all of them;
-- * a bachelor-thesis mentorship for her with a proposed thesis topic.
--
-- A rerun adds no row except closed sessions. One DO block is one transaction.
\set ON_ERROR_STOP on
SELECT pg_catalog.inet_server_addr() IS NULL AS local_socket \gset
\if :local_socket
\else
  DO $$ BEGIN RAISE EXCEPTION 'db/main/local/demo-fsb.sql is for the local stack only'; END $$;
\endif

INSERT INTO identity.institution (slug, aai_home_org) VALUES ('fsb', 'fsb.demo.ductus.test')
ON CONFLICT (slug) DO UPDATE SET aai_home_org = EXCLUDED.aai_home_org;

INSERT INTO identity.institution_issuer (institution_id, oidc_issuer)
SELECT id, 'http://localhost:8090' FROM identity.institution WHERE slug = 'fsb'
ON CONFLICT DO NOTHING;

INSERT INTO institution.institution_settings (institution_id, display_name)
SELECT id, 'Fakultet strojarstva i brodogradnje, Sveučilište u Zagrebu (test)'
  FROM identity.institution WHERE slug = 'fsb'
ON CONFLICT (institution_id) DO NOTHING;

INSERT INTO institution.faculty_work_rule (
  institution_id, work_type, ai_policy, ai_purposes, evidence_profile, import_allowed
)
SELECT i.id, t.work_type, 'prohibited', ARRAY[]::text[], 'basic', false
FROM identity.institution i
CROSS JOIN (VALUES ('bachelor_thesis'), ('master_thesis')) AS t(work_type)
WHERE i.slug = 'fsb'
ON CONFLICT (institution_id, work_type) DO NOTHING;
INSERT INTO institution.faculty_rule_version (
  institution_id, work_type, version_no, ai_policy, ai_purposes, evidence_profile, import_allowed, origin
)
SELECT r.institution_id, r.work_type, 1, r.ai_policy, r.ai_purposes, r.evidence_profile, r.import_allowed, 'operator'
FROM institution.faculty_work_rule r
JOIN identity.institution i ON i.id = r.institution_id AND i.slug = 'fsb'
WHERE NOT EXISTS (SELECT 1 FROM institution.faculty_rule_version v
                   WHERE v.institution_id = r.institution_id AND v.work_type = r.work_type);

INSERT INTO evidence.domain (institution_id, region)
SELECT i.id, 'local' FROM identity.institution i
 WHERE i.slug = 'fsb'
   AND NOT EXISTS (SELECT 1 FROM evidence.domain d WHERE d.institution_id = i.id);

-- IDE-F1-SRV-USTANOVE-TABLICA: the faculty context of fsb, as data. The scope
-- of the home institution maps to the university, the faculty and the Lekta
-- profile fsb-opci-akademski-rad of the package server/domain/lekta/paketi
-- (packageVersion 1.0.0, statusProfila nepotvrdeno, so not confirmed). It is
-- written through the operator's function with the request reference
-- 'lokalni-seed'; a rerun with the same values keeps version 1.
SELECT institution.operator_put_faculty_context(
  'fsb', 'lokalni-seed', 'fsb.demo.ductus.test', 'Sveučilište u Zagrebu',
  'Fakultet strojarstva i brodogradnje', 'fsb-opci-akademski-rad', '1.0.0', false) AS faculty_context_version
\gset

DO $fsb$
DECLARE
  c_issuer constant text := 'http://localhost:8090';
  c_home_org constant text := 'fsb.demo.ductus.test';
  c_year constant text := '2026/2027';
  -- 1 administratorica, 2-4 teachers, 5 studentica 2.
  c_subjects constant text[] := ARRAY['demo-fsb-admin', 'demo-fsb-nastavnik', 'demo-fsb-nastavnica',
    'demo-fsb-docent', 'demo-student-2'];
  c_given constant text[] := ARRAY['Dubravka', 'Tomislav', 'Jelena', 'Ivan', 'Marta'];
  c_family constant text[] := ARRAY['Upravić', 'Strojić', 'Brodić', 'Zavarić', 'Kotlić'];
  c_staff constant integer := 4;
  c_courses constant text[] := ARRAY[
    'Nauka o čvrstoći', 'Termodinamika', 'Mehanika fluida',
    'Elementi konstrukcija', 'Tehnologija materijala', 'Brodske konstrukcije'];
  c_holders constant integer[] := ARRAY[2, 3, 3, 2, 4, 4];
  c_policies constant text[] := ARRAY['prohibited', 'partially_allowed', 'partially_allowed',
    'prohibited', 'partially_allowed', 'encouraged'];
  c_assignment_title constant text[] := ARRAY[
    'Seminarski rad: naprezanja i progib konzolne grede',
    'Seminarski rad: Rankineov kružni proces parne turbine',
    'Kratki osvrt: gubici tlaka u cjevovodu',
    'Seminarski rad: proračun vijčanog spoja pod dinamičkim opterećenjem',
    'Kratki osvrt: toplinska obrada čelika i tvrdoća',
    'Seminarski rad: uzdužna čvrstoća trupa broda za rasuti teret'];
  c_assignment_text constant text[] := ARRAY[
    'Izračunaj najveće normalno naprezanje i progib konzolne grede zadanog presjeka, usporedi s dopuštenim naprezanjem i obrazloži odabir presjeka.',
    'Opiši Rankineov kružni proces parne turbine, izračunaj termički stupanj djelovanja i predloži poboljšanje procesa.',
    'Odredi gubitke tlaka u cjevovodu zadanog promjera i duljine te odaberi crpku uz obrazloženje.',
    'Provjeri vijčani spoj prirubnice na dinamičko opterećenje i odredi potrebnu klasu čvrstoće vijaka.',
    'Opiši utjecaj kaljenja i popuštanja na tvrdoću i žilavost konstrukcijskog čelika.',
    'Opiši postupak proračuna uzdužne čvrstoće trupa broda za rasuti teret na valu i usporedi s pravilima klasifikacijskog društva.'];
  c_terms constant text[] := ARRAY['Zimski ispitni rok, 1. termin', 'Zimski ispitni rok, 2. termin',
    'Ljetni ispitni rok', 'Jesenski ispitni rok'];
  c_term_days constant date[] := ARRAY[DATE '2027-01-26', DATE '2027-02-09', DATE '2027-06-22',
    DATE '2027-09-07'];
  c_term_source constant text := 'https://fsb.demo.ductus.test/ispitni-rokovi';
  c_thesis_topic constant text := 'Proračun čvrstoće tlačne posude s ulaznim priključkom';
  c_open_topic constant text := 'Proračun i konstrukcija tlačne posude';
  v_institution uuid;
  v_tokens text[] := ARRAY[]::text[];
  v_ids uuid[] := ARRAY[]::uuid[];
  v_courses uuid[] := ARRAY[]::uuid[];
  v_assignment uuid;
  v_version integer;
  v_document text;
  v_state text;
  v_code text;
  v_outcome text;
  v_mentorship uuid;
  i integer;
BEGIN
  SELECT id INTO STRICT v_institution FROM identity.institution
   WHERE slug = 'fsb' AND aai_home_org = c_home_org;

  -- 1. Sign-in of every account, as the login callback does.
  SET LOCAL ROLE ductus_auth;
  FOR i IN 1 .. cardinality(c_subjects) LOOP
    v_tokens := v_tokens || rtrim(translate(encode(
      sha256(uuid_send(gen_random_uuid()) || uuid_send(gen_random_uuid())), 'base64'), '+/', '-_'), '=');
    PERFORM identity.open_session(c_issuer, c_subjects[i], c_subjects[i] || '@' || c_home_org, c_home_org,
                                  sha256(convert_to(v_tokens[i], 'UTF8')), c_given[i], c_family[i], NULL,
                                  CASE WHEN i <= c_staff THEN 'hrEduPersonAffiliation' END, NULL,
                                  i > c_staff);
  END LOOP;
  RESET ROLE;
  FOR i IN 1 .. cardinality(c_subjects) LOOP
    v_ids := v_ids || (SELECT u.id FROM identity.user_account u
                        WHERE u.oidc_issuer = c_issuer AND u.oidc_subject = c_subjects[i]
                          AND u.institution_id = v_institution);
  END LOOP;
  IF array_position(v_ids, NULL) IS NOT NULL THEN
    RAISE EXCEPTION 'demo-fsb accounts are not in fsb';
  END IF;

  -- 2. The first administrator, as provisioning appoints one (no actor).
  PERFORM institution.appoint_institution_admin(v_ids[1], 'lokalni-seed');

  -- 3. The administratorica confirms the teachers, creates the courses with
  -- their holders and adds the exam terms and the seminar-paper rule.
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
      c_courses[i], c_year, c_policies[i], v_ids[c_holders[i]]);
  END LOOP;
  FOR i IN 1 .. cardinality(c_terms) LOOP
    PERFORM institution.add_faculty_exam_term(c_terms[i], c_term_days[i], c_term_source);
  END LOOP;
  IF NOT EXISTS (SELECT 1 FROM institution.faculty_rule_version v WHERE v.work_type = 'seminar_paper') THEN
    PERFORM institution.publish_faculty_rule_version('seminar_paper', 0, 'encouraged',
      ARRAY['proofreading', 'literature_search'], 'basic', false);
  END IF;

  -- 4. Each holder sets the assignment of the own course (a fixed request id
  -- makes each one idempotent). Deadlines after the date of this demo.
  FOR i IN 1 .. cardinality(c_courses) LOOP
    PERFORM set_config('app.session_token', v_tokens[c_holders[i]], true);
    PERFORM institution.create_assignment(
      v_courses[i], ('f5b00000-0000-4000-8000-0000000000' || lpad(i::text, 2, '0'))::uuid,
      c_assignment_title[i], c_assignment_text[i] || ' Osloni se na najmanje dva izvora i citiraj ih prema uputama fakulteta.',
      CASE WHEN c_assignment_title[i] LIKE 'Kratki%' THEN 'short_paper' ELSE 'seminar_paper' END,
      '2026-10-05 08:00:00+02', timestamptz '2027-01-11 23:59:00+01' + (i * interval '5 days'),
      CASE WHEN c_policies[i] = 'prohibited' THEN 'prohibited' ELSE c_policies[i] END,
      CASE WHEN c_policies[i] = 'prohibited' THEN ARRAY[]::text[]
           ELSE ARRAY['proofreading', 'literature_search'] END, 'basic', false,
      CASE WHEN c_assignment_title[i] LIKE 'Kratki%' THEN NULL ELSE 1500 END,
      CASE WHEN c_assignment_title[i] LIKE 'Kratki%' THEN NULL ELSE 2500 END, 1);
  END LOOP;

  -- 5. Enrolment with a code, as the student does.
  FOR i IN 1 .. cardinality(c_courses) LOOP
    PERFORM set_config('app.session_token', v_tokens[5], true);
    CONTINUE WHEN institution.actor_course_role(v_courses[i]) IS NOT NULL;
    PERFORM set_config('app.session_token', v_tokens[c_holders[i]], true);
    v_code := institution.create_enrollment_code(v_courses[i], now() + interval '1 day');
    PERFORM set_config('app.session_token', v_tokens[5], true);
    SELECT e.outcome INTO v_outcome FROM institution.enroll_with_code(v_code) e;
    IF v_outcome IS DISTINCT FROM 'enrolled' THEN
      RAISE EXCEPTION 'demo-fsb: studentica 2 was not enrolled in course % (%)', i, v_outcome;
    END IF;
    PERFORM set_config('app.session_token', v_tokens[c_holders[i]], true);
    PERFORM institution.revoke_enrollment_code(v_courses[i]);
  END LOOP;
  RESET ROLE;

  -- 6. The mentorship of her bachelor thesis, opened by the mentor.
  IF NOT EXISTS (SELECT 1 FROM institution.mentorship m
                  WHERE m.institution_id = v_institution AND m.student_id = v_ids[5]
                    AND m.work_type = 'bachelor_thesis' AND m.ended_at IS NULL) THEN
    SET LOCAL ROLE ductus_app;
    PERFORM set_config('app.session_token', v_tokens[2], true);
    PERFORM app.open_mentorship(v_ids[5], 'bachelor_thesis', c_open_topic);
    RESET ROLE;
  END IF;

  -- 7. She opens the thesis work and proposes the topic.
  SELECT m.id INTO STRICT v_mentorship FROM institution.mentorship m
   WHERE m.institution_id = v_institution AND m.student_id = v_ids[5] AND m.ended_at IS NULL
     AND m.work_type = 'bachelor_thesis';
  SELECT a.id, a.current_version INTO STRICT v_assignment, v_version FROM institution.assignment a
   WHERE a.mentorship_id = v_mentorship;
  SET LOCAL ROLE ductus_app;
  PERFORM set_config('app.session_token', v_tokens[5], true);
  PERFORM institution.acknowledge_notice(v_assignment, v_version, 1);
  SELECT w.document_id INTO v_document FROM app.open_student_work(v_assignment, true) w
   WHERE w.outcome = 'opened';
  IF v_document IS NULL THEN
    RAISE EXCEPTION 'demo-fsb: the thesis work did not open';
  END IF;
  SELECT t.state, t.version INTO v_state, v_version FROM app.read_work_thesis_topic(v_document) t;
  IF v_state = 'none' THEN
    PERFORM app.set_work_thesis_topic(v_document, c_thesis_topic,
      'Rad opisuje proračun čvrstoće cilindrične tlačne posude s ulaznim priključkom prema EN 13445.');
  END IF;
  RESET ROLE;

  -- 8. Sign-out of every session.
  SET LOCAL ROLE ductus_app;
  FOR i IN 1 .. cardinality(v_tokens) LOOP
    PERFORM set_config('app.session_token', v_tokens[i], true);
    IF NOT identity.close_current_session() THEN
      RAISE EXCEPTION 'demo-fsb session % did not close', i;
    END IF;
  END LOOP;
  PERFORM set_config('app.session_token', '', true);
  RESET ROLE;
END
$fsb$;
