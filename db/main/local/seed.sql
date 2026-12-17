-- Local and CI stack only: invented institutions for the demo login (B-6).
-- `pnpm db:seed` runs it after `pnpm db:migrate`; `pnpm lokalno` runs it
-- without the psql guard below, over loopback TCP (scripts/lokalno). The fake
-- OIDC provider (packages/test-fakes/oidc, http://localhost:8090) releases hrEduPersonHomeOrg demo.ductus.test or
-- b.demo.ductus.test, so each of its accounts lands in exactly one of "Demo
-- fakultet" and "Demo fakultet B" (DAN-483). The third institution takes no
-- logins (aai_home_org NULL): an unknown home organisation is refused, never
-- mapped to a default. Production institutions are provisioned, never seeded.
\set ON_ERROR_STOP on
SELECT pg_catalog.inet_server_addr() IS NULL AS local_socket \gset
\if :local_socket
\else
  DO $$ BEGIN RAISE EXCEPTION 'db/local/seed.sql is for the local compose stack only'; END $$;
\endif

INSERT INTO identity.institution (slug, aai_home_org) VALUES
  ('demo-fakultet', 'demo.ductus.test'),
  ('demo-fakultet-b', 'b.demo.ductus.test'),
  ('demo-bez-prijave', NULL)
ON CONFLICT (slug) DO UPDATE SET aai_home_org = EXCLUDED.aai_home_org;

-- Both login institutions take the fake provider's issuer, in the spelling
-- the login route stores (DAN-159); the home organisation, not the issuer,
-- tells them apart. The institution without logins takes no issuer either.
INSERT INTO identity.institution_issuer (institution_id, oidc_issuer)
SELECT id, 'http://localhost:8090'
  FROM identity.institution WHERE slug IN ('demo-fakultet', 'demo-fakultet-b')
ON CONFLICT DO NOTHING;

-- Only the invented login institutions can enroll in the local demo. The
-- table defaults are the owner's five attempts / fifteen minutes; a rerun
-- must leave any configured display name and limits untouched.
INSERT INTO institution.institution_settings (institution_id, display_name)
SELECT id, CASE slug WHEN 'demo-fakultet' THEN 'Demo fakultet (test)' ELSE 'Demo fakultet B (test)' END
  FROM identity.institution WHERE slug IN ('demo-fakultet', 'demo-fakultet-b')
ON CONFLICT (institution_id) DO NOTHING;

-- The invented bachelor and master thesis requests can become mentored works
-- (DEMO-POP-4: without a master thesis rule its approval is ZD503).
INSERT INTO institution.faculty_work_rule (
  institution_id, work_type, ai_policy, ai_purposes, evidence_profile, import_allowed
)
SELECT i.id, t.work_type, 'prohibited', ARRAY[]::text[], 'basic', false
FROM identity.institution i
CROSS JOIN (VALUES ('bachelor_thesis'), ('master_thesis')) AS t(work_type)
WHERE i.slug = 'demo-fakultet'
ON CONFLICT (institution_id, work_type) DO NOTHING;
-- A rule with no version yet becomes version 1 of the operator, which a new
-- mentored work names (M2.12-P01b); a rerun leaves the chain as it is.
INSERT INTO institution.faculty_rule_version (
  institution_id, work_type, version_no, ai_policy, ai_purposes, evidence_profile, import_allowed, origin
)
SELECT r.institution_id, r.work_type, 1, r.ai_policy, r.ai_purposes, r.evidence_profile, r.import_allowed, 'operator'
FROM institution.faculty_work_rule r
JOIN identity.institution i ON i.id = r.institution_id AND i.slug = 'demo-fakultet'
WHERE NOT EXISTS (SELECT 1 FROM institution.faculty_rule_version v
                   WHERE v.institution_id = r.institution_id AND v.work_type = r.work_type);

-- Every invented institution with logins gets its one evidence domain, so
-- open_student_work can start a work (the same row and region that
-- evidence-signing-key.sql makes when none exists).
INSERT INTO evidence.domain (institution_id, region)
SELECT i.id, 'local' FROM identity.institution i
 WHERE i.slug = 'demo-fakultet'
   AND NOT EXISTS (SELECT 1 FROM evidence.domain d WHERE d.institution_id = i.id);

-- SRV-01 (Ductus#2028, c.7008147932): the invented people, courses and work of
-- the local demo in demo-fakultet, so every screen of waves 1, 2 and 4 can be
-- clicked. Every row comes from the function the application calls, under the
-- session of an invented account, as withActor does (db/main/local/demo-k3.sql);
-- the identity is never a parameter. The direct writes are only those an
-- operator makes: the first administrator (appoint_institution_admin, as
-- provisioning does) and the two enrolment codes with fixed text, which the
-- product only ever generates at random (only code_hash is stored).
--
-- Accounts (packages/test-fakes/oidc/accounts.ts and
-- db/main/local/lazni-oidc-racuni.json):
--   demo-admin      administrator of demo-fakultet (file account, djelatnik)
--   demo-teacher    confirmed teacher, holder of both courses
--   demo-teacher-2  confirmed teacher, teaches group B (course team, collaborator)
--   demo-student    enrolled in the seminar, group A, notice confirmed, work open (v4, revision 0);
--                   mentee of demo-teacher (bachelor thesis) with an open practice
--   demo-student-12 not enrolled (empty "Moji zadaci")
--   demo-operater   second administrator (djelatnik): the local operator
--   demo-mrezni-inzenjer  network engineer (djelatnik), appointed by the administrator; not an administrator
--   demo-bez-uloge  file account (djelatnik) with no confirmed role; not made here
-- Codes: UPIS2026DEMO (seminar, valid), STARI2025KOD (seminar, expired and
-- replaced), PRAZNI2026DEMO (the course without an assignment, valid).
--
-- A rerun adds no row: every step is idempotent or skipped when done. Each run
-- leaves seven closed sessions, as seven sign-ins and sign-outs would. One DO
-- block is one transaction: a failed step leaves nothing behind.
DO $demo$
DECLARE
  c_issuer constant text := 'http://localhost:8090';
  c_home_org constant text := 'demo.ductus.test';
  -- Order: admin, teacher, teacher 2, student, student 2, operator, network
  -- engineer. The admin is a file account of the simulator, so its subject is
  -- the simulator's account id; the others are accounts of accounts.ts, whose
  -- subject is the account id.
  c_subjects constant text[] := ARRAY['sim:nastavnik:demo-admin@demo.ductus.test', 'demo-teacher',
                                      'demo-teacher-2', 'demo-student', 'demo-student-12',
                                      'demo-operater', 'demo-mrezni-inzenjer'];
  c_users constant text[] := ARRAY['demo-admin', 'demo-teacher', 'demo-teacher-2', 'demo-student',
                                   'demo-student-12', 'demo-operater', 'demo-mrezni-inzenjer'];
  c_given constant text[] := ARRAY['Vesna', 'Petar', 'Maja', 'Lucija', 'Marko', 'Oto', 'Iva'];
  c_family constant text[] := ARRAY['Upravić', 'Kranjčec', 'Džombić', 'Đaković', 'Ljubić', 'Operić',
                                    'Kabelić'];
  c_eligible constant boolean[] := ARRAY[true, true, true, false, false, true, true];
  -- F4S-V4-STUDENT: the student affiliation, which enrolment as a student needs.
  c_student constant boolean[] := ARRAY[false, false, false, true, true, false, false];
  c_request constant uuid := 'c5ed0000-0000-4000-8000-000000000001';
  c_course constant text := 'Izmišljeni seminar iz ekologije grada';
  c_empty_course constant text := 'Izmišljeni praktikum iz urbane sociologije';
  c_late_course constant text := 'Izmišljeni seminar iz urbane hidrologije';
  c_late_request constant uuid := 'c5ed0000-0000-4000-8000-000000000017';
  c_year constant text := '2026/2027';
  c_title constant text := 'Seminarski rad: kućno kompostiranje';
  c_instructions constant text :=
    'Opiši kako kućno kompostiranje u gradskom kućanstvu smanjuje količinu otpada. '
    || 'Osloni se na najmanje tri izvora i citiraj ih prema uputama fakulteta.' || E'\n\n'
    || 'Kolegij, zadatak i tekst su izmišljeni i služe samo za lokalni demo.';
  v_institution uuid;
  v_tokens text[] := ARRAY[]::text[];
  v_ids uuid[] := ARRAY[]::uuid[];
  v_course uuid;
  v_empty uuid;
  v_late uuid;
  v_group_a uuid;
  v_group_b uuid;
  v_assignment uuid;
  v_version integer;
  v_outcome text;
  v_document text;
  v_mentor_request uuid;
  v_mentor uuid;
  v_mentorship uuid;
  i integer;
BEGIN
  SELECT id INTO STRICT v_institution FROM identity.institution
   WHERE slug = 'demo-fakultet' AND aai_home_org = c_home_org;

  -- 1. Sign-in, as the login callback does after the OIDC check.
  SET LOCAL ROLE ductus_auth;
  FOR i IN 1 .. cardinality(c_subjects) LOOP
    v_tokens := v_tokens || rtrim(translate(encode(
      sha256(uuid_send(gen_random_uuid()) || uuid_send(gen_random_uuid())), 'base64'), '+/', '-_'), '=');
    PERFORM identity.open_session(c_issuer, c_subjects[i], c_users[i] || '@' || c_home_org, c_home_org,
                                  sha256(convert_to(v_tokens[i], 'UTF8')), c_given[i], c_family[i], NULL,
                                  CASE WHEN c_eligible[i] THEN 'hrEduPersonAffiliation' END, NULL, c_student[i]);
  END LOOP;
  RESET ROLE;
  FOR i IN 1 .. cardinality(c_subjects) LOOP
    v_ids := v_ids || (SELECT u.id FROM identity.user_account u
                        WHERE u.oidc_issuer = c_issuer AND u.oidc_subject = c_subjects[i]
                          AND u.institution_id = v_institution);
  END LOOP;
  IF array_position(v_ids, NULL) IS NOT NULL THEN
    RAISE EXCEPTION 'demo accounts are not in demo-fakultet';
  END IF;

  -- 2. The first administrator, as provisioning appoints one (no actor).
  PERFORM institution.appoint_institution_admin(v_ids[1], 'lokalni-seed');
  -- SEED-OIDC-OPERATER: the invented local operator account, a second
  -- administrator of demo-fakultet (the dev fake lets the administrator stand in
  -- for the operator, packages/test-fakes/dev-server/ops-routes.ts). It is not
  -- a network engineer: that is demo-mrezni-inzenjer (step 3).
  PERFORM institution.appoint_institution_admin(v_ids[6], 'lokalni-seed');

  -- 3. The administrator confirms both teachers (the product flow).
  SET LOCAL ROLE ductus_app;
  PERFORM set_config('app.session_token', v_tokens[1], true);
  FOR i IN 2..3 LOOP
    IF NOT EXISTS (SELECT 1 FROM institution.teacher_roles() t WHERE t.user_id = v_ids[i]
                    AND t.confirmed_at IS NOT NULL AND t.revoked_at IS NULL) THEN
      PERFORM institution.confirm_teacher_role(v_ids[i]);
    END IF;
  END LOOP;
  -- SEED-OPERATER-PRAKSA, DEMO-TEME-DUCTURA: the administrator appoints
  -- demo-mrezni-inzenjer network engineer (the product flow; false and nothing
  -- written when already done), so the operator's own pages (/operater/*,
  -- account network_engineer) open for that account locally. It is never an
  -- administrator, so it sees ids and technical data, no names.
  PERFORM identity.appoint_network_engineer(v_ids[7]);

  -- 4. The holder's courses, groups, codes and assignment.
  PERFORM set_config('app.session_token', v_tokens[2], true);
  v_course := institution.create_course(c_course, c_year, 'partially_allowed');
  v_empty := institution.create_course(c_empty_course, c_year, 'encouraged');
  v_late := institution.create_course(c_late_course, c_year, 'partially_allowed');
  PERFORM institution.set_course_holder(v_course, v_ids[2]);
  PERFORM institution.set_course_holder(v_empty, v_ids[2]);
  PERFORM institution.set_course_holder(v_late, v_ids[2]);
  v_group_a := institution.create_seminar_group(v_course, 'Grupa A');
  v_group_b := institution.create_seminar_group(v_course, 'Grupa B');
  PERFORM institution.assign_group_teacher(v_group_b, v_ids[3]);
  v_assignment := institution.create_assignment(
    v_course, c_request, c_title, c_instructions, 'seminar_paper',
    '2026-10-01 08:00:00+02', '2027-01-31 23:59:00+01', 'partially_allowed',
    ARRAY['proofreading', 'literature_search'], 'basic', false, 1500, 2500, 1);
  PERFORM institution.create_assignment(
    v_late, c_late_request, 'Kratki osvrt: gradski vrtovi',
    'Opiši ulogu gradskih vrtova u upravljanju oborinskom vodom.', 'short_paper',
    '2026-09-01 08:00:00+02', '2026-09-30 23:59:00+02', 'partially_allowed',
    ARRAY['proofreading'], 'basic', false, NULL, NULL, 1);
  RESET ROLE;

  -- The fixed codes: an operator row with the hash the product stores.
  INSERT INTO institution.course_enrollment_code (course_id, code_hash, valid_until, active, created_by, created_at)
  VALUES
    (v_course, sha256(convert_to('STARI2025KOD', 'UTF8')), '2025-10-31 23:59:00+01', false, v_ids[2],
     '2025-10-01 09:00:00+02'),
    (v_course, sha256(convert_to('UPIS2026DEMO', 'UTF8')), '2027-09-30 23:59:00+02', true, v_ids[2], now()),
    (v_empty, sha256(convert_to('PRAZNI2026DEMO', 'UTF8')), '2027-09-30 23:59:00+02', true, v_ids[2], now()),
    (v_late, sha256(convert_to('HIDRO2026DEMO', 'UTF8')), '2027-09-30 23:59:00+02', true, v_ids[2], now())
  ON CONFLICT (code_hash) DO NOTHING;

  -- 5. demo-student enrols with the code, joins group A, confirms the notice
  -- and opens the work (PRODUCT 5 rule 6: the notice before the work).
  SET LOCAL ROLE ductus_app;
  PERFORM set_config('app.session_token', v_tokens[4], true);
  IF institution.actor_course_role(v_course) IS NULL THEN
    SELECT e.outcome INTO v_outcome FROM institution.enroll_with_code('UPIS2026DEMO') e;
    IF v_outcome IS DISTINCT FROM 'enrolled' THEN
      RAISE EXCEPTION 'demo-student was not enrolled (%)', v_outcome;
    END IF;
  END IF;
  PERFORM set_config('app.session_token', v_tokens[2], true);
  PERFORM institution.assign_group_student(v_group_a, v_ids[4]);
  PERFORM set_config('app.session_token', v_tokens[4], true);
  IF NOT institution.has_acknowledged_current(v_assignment) THEN
    SELECT a.current_version INTO STRICT v_version FROM institution.assignment a WHERE a.id = v_assignment;
    PERFORM institution.acknowledge_notice(v_assignment, v_version, 1);
  END IF;
  SELECT w.document_id INTO v_document FROM app.open_student_work(v_assignment, true) w
   WHERE w.outcome = 'opened';
  IF v_document IS NULL THEN
    RAISE EXCEPTION 'the work of demo-student did not open';
  END IF;
  RESET ROLE;
  -- F4-V18-22-R10-SEED: the WEB e2e e2e/val21-razlika.spec.js needs the demo
  -- work of demo-student to be a v4 work (revision 0, schemaVersion 4). Since
  -- KR-V4-SRV (20261221230000) app.open_student_work starts every new text work
  -- from evidence.revision_zero_document_v4(), so no extra row is made; this
  -- only fails the seed loudly if that ever stops being true. The area that
  -- offers the tool `formula` is the student's own choice in the client (the
  -- "Zahtjevi rada" card), not a server field.
  IF NOT EXISTS (SELECT 1 FROM evidence.document_checkpoint c
                  WHERE c.document_id = v_document AND c.revision = 0
                    AND c.body = evidence.revision_zero_document_v4()) THEN
    RAISE EXCEPTION 'the work of demo-student does not start from the v4 revision 0';
  END IF;

  -- 6. One access log row: demo-teacher opened the work of demo-student.
  IF NOT EXISTS (SELECT 1 FROM audit.access_log l WHERE l.document_id = v_document AND l.reader_id = v_ids[2]) THEN
    -- The evidence role, as the server's fast path route calls it.
    SET LOCAL ROLE ductus_evidence;
    PERFORM set_config('app.session_token', v_tokens[2], true);
    PERFORM app.record_fast_path_opening(v_document);
    RESET ROLE;
  END IF;

  -- 6a. SEED-OPERATER-PRAKSA: demo-student asks demo-teacher for a bachelor
  -- thesis mentorship, the mentor approves and opens an invented practice whose
  -- period holds today, so the student's practice journal ("Dnevnik prakse")
  -- can be written locally. Rerun safe on a used local database: an active
  -- mentorship is reused, an open request to demo-teacher is approved instead
  -- of asked again, and an open request to another teacher is withdrawn first
  -- (one open request of a kind per student). An active bachelor mentorship
  -- with another mentor is left alone and the step is skipped.
  SELECT m.id, m.mentor_id INTO v_mentorship, v_mentor FROM institution.mentorship m
   WHERE m.institution_id = v_institution AND m.student_id = v_ids[4]
     AND m.work_type = 'bachelor_thesis' AND m.ended_at IS NULL;
  SET LOCAL ROLE ductus_app;
  IF v_mentorship IS NULL THEN
    -- Read as demo-student, so the policy shows the own request to any teacher;
    -- open means the predicate of mentorship_request_open_idx.
    PERFORM set_config('app.session_token', v_tokens[4], true);
    SELECT r.id, r.teacher_id INTO v_mentor_request, v_mentor FROM institution.mentorship_request r
     WHERE r.institution_id = v_institution AND r.student_id = v_ids[4] AND r.work_type = 'bachelor_thesis'
       AND r.withdrawn_at IS NULL AND r.approved_at IS NULL AND r.declined_at IS NULL;
    IF v_mentor_request IS NOT NULL AND v_mentor IS DISTINCT FROM v_ids[2] THEN
      PERFORM institution.withdraw_mentorship_request(v_mentor_request);
      v_mentor_request := NULL;
    END IF;
    IF v_mentor_request IS NULL THEN
      v_mentor_request := institution.request_mentorship(v_ids[2], 'bachelor_thesis');
    END IF;
    PERFORM set_config('app.session_token', v_tokens[2], true);
    v_mentorship := app.approve_mentorship_request_once(v_mentor_request);
    v_mentor := v_ids[2];
  END IF;
  RESET ROLE;
  IF v_mentor IS DISTINCT FROM v_ids[2] THEN
    RAISE NOTICE 'demo-student has a bachelor mentorship with another mentor; no practice is opened';
  ELSIF NOT EXISTS (SELECT 1 FROM institution.practice_placement p WHERE p.mentorship_id = v_mentorship) THEN
    SET LOCAL ROLE ductus_app;
    PERFORM set_config('app.session_token', v_tokens[2], true);
    PERFORM app.open_practice_placement(v_mentorship, 'Izmišljena udruga za gradske vrtove',
                                        DATE '2026-10-01', DATE '2027-06-30');
    RESET ROLE;
  END IF;

  -- 7. Sign-out of all seven sessions.
  SET LOCAL ROLE ductus_app;
  FOR i IN 1 .. cardinality(v_tokens) LOOP
    PERFORM set_config('app.session_token', v_tokens[i], true);
    IF NOT identity.close_current_session() THEN
      RAISE EXCEPTION 'demo session % did not close', i;
    END IF;
  END LOOP;
  PERFORM set_config('app.session_token', '', true);
  RESET ROLE;
END
$demo$;

-- SRV-V18-UPITNIK-BAZA (val 18): an invented questionnaire in the seminar of
-- demo-fakultet, made, opened and filled by hand by demo-teacher through the
-- functions the application calls (as the block above). Twelve invented sheets
-- carry no person; nothing here is a real answer. A rerun adds nothing: the
-- block is skipped when the questionnaire exists. One DO block is one
-- transaction; the session it opens is closed at its end.
DO $questionnaire$
DECLARE
  c_issuer constant text := 'http://localhost:8090';
  c_home_org constant text := 'demo.ductus.test';
  c_course constant text := 'Izmišljeni seminar iz ekologije grada';
  c_title constant text := 'Izmišljeno istraživanje: navike kompostiranja';
  c_questions constant jsonb := $q$[
    {"kind": "single", "text": "Kompostirate li otpad iz kućanstva?", "options": [{"code": "da", "label": "Da"}, {"code": "ne", "label": "Ne"}, {"code": "ponekad", "label": "Ponekad"}]},
    {"kind": "multiple", "text": "Što stavljate u kompost?", "options": [{"code": "voce", "label": "Ostatke voća"}, {"code": "povrce", "label": "Ostatke povrća"}, {"code": "lisce", "label": "Lišće"}, {"code": "kava", "label": "Talog kave"}]},
    {"kind": "scale", "text": "Koliko vam je kompostiranje naporno? (1 nimalo, 5 jako)", "scale": {"min": 1, "max": 5}},
    {"kind": "number", "text": "Koliko kilograma otpada mjesečno kompostirate?"},
    {"kind": "single", "text": "Imate li vrt?", "options": [{"code": "da", "label": "Da"}, {"code": "ne", "label": "Ne"}]},
    {"kind": "scale", "text": "Koliko vam je važno smanjiti otpad? (1 nimalo, 5 jako)", "scale": {"min": 1, "max": 5}},
    {"kind": "number", "text": "Koliko osoba živi u vašem kućanstvu?"},
    {"kind": "text", "text": "Što bi vam olakšalo kompostiranje?"}
  ]$q$;
  v_institution uuid;
  v_token text;
  v_teacher uuid;
  v_course uuid;
  v_id uuid;
  v_ids uuid[];
  v_n integer;
  v_answers jsonb;
BEGIN
  SELECT id INTO STRICT v_institution FROM identity.institution
   WHERE slug = 'demo-fakultet' AND aai_home_org = c_home_org;
  SELECT c.id INTO v_course FROM institution.course c
   WHERE c.institution_id = v_institution AND c.name = c_course LIMIT 1;
  IF v_course IS NULL OR EXISTS (SELECT 1 FROM institution.questionnaire q WHERE q.title = c_title) THEN
    RETURN;
  END IF;

  v_token := rtrim(translate(encode(
    sha256(uuid_send(gen_random_uuid()) || uuid_send(gen_random_uuid())), 'base64'), '+/', '-_'), '=');
  SET LOCAL ROLE ductus_auth;
  PERFORM identity.open_session(c_issuer, 'demo-teacher', 'demo-teacher@' || c_home_org, c_home_org,
                                sha256(convert_to(v_token, 'UTF8')), 'Petar', 'Kranjčec', NULL,
                                'hrEduPersonAffiliation', NULL, false);
  RESET ROLE;

  SET LOCAL ROLE ductus_app;
  PERFORM set_config('app.session_token', v_token, true);
  v_id := app.create_questionnaire(v_course, c_title, c_questions);
  PERFORM app.set_questionnaire_state(v_id, 'open');
  SELECT array_agg(q.question_id ORDER BY q.ord) INTO v_ids FROM app.teacher_questionnaire(v_id) q;
  FOR v_n IN 1 .. 12 LOOP
    v_answers := jsonb_build_array(
      jsonb_build_object('questionId', v_ids[1], 'value', (ARRAY['da', 'ne', 'ponekad'])[1 + v_n % 3]),
      jsonb_build_object('questionId', v_ids[2], 'value',
        CASE v_n % 3 WHEN 0 THEN '["voce", "povrce"]'::jsonb WHEN 1 THEN '["lisce"]'::jsonb ELSE '["voce", "kava"]'::jsonb END),
      jsonb_build_object('questionId', v_ids[3], 'value', 1 + v_n % 5),
      jsonb_build_object('questionId', v_ids[4], 'value', 2 + (v_n % 4) * 1.5),
      jsonb_build_object('questionId', v_ids[5], 'value', CASE WHEN v_n % 2 = 0 THEN 'da' ELSE 'ne' END),
      jsonb_build_object('questionId', v_ids[6], 'value', 1 + (v_n * 2) % 5),
      jsonb_build_object('questionId', v_ids[7], 'value', 1 + v_n % 4));
    -- Every third sheet leaves the free text empty, as people do.
    IF v_n % 3 <> 0 THEN
      v_answers := v_answers || jsonb_build_array(jsonb_build_object(
        'questionId', v_ids[8], 'value', 'Izmišljena primjedba broj ' || v_n));
    END IF;
    PERFORM app.manual_questionnaire_response(v_id, v_answers);
  END LOOP;
  PERFORM set_config('app.session_token', v_token, true);
  PERFORM identity.close_current_session();
  PERFORM set_config('app.session_token', '', true);
  RESET ROLE;
END
$questionnaire$;

-- SRV-V18-KODIRANJE-BAZA (val 18): invented material for qualitative coding of
-- demo-student, kept through the functions the application calls (as the blocks
-- above): two texts (`Intervju A` and `Bilješka A`), a codebook of six codes and
-- a few marked passages. The offsets are found in the text by position(), so a
-- wrong one is refused by the function itself. Nothing here is a real interview
-- or a real person. A rerun adds nothing: the block is skipped when the first
-- material exists. One DO block is one transaction; the session it opens is
-- closed at its end.
DO $coding$
DECLARE
  c_issuer constant text := 'http://localhost:8090';
  c_home_org constant text := 'demo.ductus.test';
  c_interview constant text :=
    E'Pitanje: Kako biste opisali svoje iskustvo s kompostiranjem?\n'
    || E'Odgovor: Isprva je bilo naporno, ali sada mi je to navika. Susjedi su se smijali, a sada pitaju za savjet.\n'
    || E'Pitanje: Što vam je najteže?\n'
    || E'Odgovor: Najteže je održati redovitost zimi, kad je hladno i ništa se ne raspada.';
  c_note constant text :=
    E'Bilješka s terena: dvorište iza zgrade, tri kontejnera za kompost.\n'
    || E'Čini se da se stanari međusobno podsjećaju na red.';
  c_codes constant text[][] := ARRAY[
    ['Navika', 'Radnja koja je postala svakodnevna'],
    ['Napor', 'Trud i poteškoće'],
    ['Susjedstvo', 'Odnosi sa susjedima'],
    ['Zima', 'Utjecaj hladnoće'],
    ['Znanje', 'Savjet i iskustvo'],
    ['Prostor', 'Mjesto i oprema']];
  -- material (1 interview, 2 note), code (1..6), paragraph, quote, memo
  c_marks constant jsonb := $m$[
    [1, 2, 1, "naporno", null],
    [1, 1, 1, "navika", "Promjena u odnosu na početak."],
    [1, 3, 1, "Susjedi su se smijali", null],
    [1, 5, 1, "pitaju za savjet", null],
    [1, 4, 3, "zimi", "Zima se spominje kao glavna prepreka."],
    [1, 2, 3, "Najteže je održati redovitost", null],
    [2, 6, 0, "tri kontejnera za kompost", null],
    [2, 3, 1, "stanari međusobno podsjećaju", null]]$m$;
  v_institution uuid;
  v_token text;
  v_materials uuid[];
  v_codes uuid[] := ARRAY[]::uuid[];
  v_n integer;
  v_mark jsonb;
  v_body text;
  v_line text;
BEGIN
  SELECT id INTO STRICT v_institution FROM identity.institution
   WHERE slug = 'demo-fakultet' AND aai_home_org = c_home_org;
  IF EXISTS (SELECT 1 FROM institution.qual_material m
              JOIN identity.user_account u ON u.id = m.owner_id AND u.institution_id = m.institution_id
             WHERE m.institution_id = v_institution AND u.oidc_subject = 'demo-student' AND m.title = 'Intervju A') THEN
    RETURN;
  END IF;

  v_token := rtrim(translate(encode(
    sha256(uuid_send(gen_random_uuid()) || uuid_send(gen_random_uuid())), 'base64'), '+/', '-_'), '=');
  SET LOCAL ROLE ductus_auth;
  PERFORM identity.open_session(c_issuer, 'demo-student', 'demo-student@' || c_home_org, c_home_org,
                                sha256(convert_to(v_token, 'UTF8')), 'Lucija', 'Đaković', NULL, NULL, NULL, true);
  RESET ROLE;

  SET LOCAL ROLE ductus_app;
  PERFORM set_config('app.session_token', v_token, true);
  v_materials := ARRAY[app.create_qual_material('Intervju A', 'interview', c_interview),
                       app.create_qual_material('Bilješka A', 'note', c_note)];
  FOR v_n IN 1 .. array_length(c_codes, 1) LOOP
    v_codes := v_codes || app.create_qual_code(c_codes[v_n][1], c_codes[v_n][2]);
  END LOOP;
  FOR v_mark IN SELECT * FROM jsonb_array_elements(c_marks) LOOP
    v_body := CASE (v_mark ->> 0)::integer WHEN 1 THEN c_interview ELSE c_note END;
    v_line := (string_to_array(v_body, E'\n'))[(v_mark ->> 2)::integer + 1];
    v_n := strpos(v_line, v_mark ->> 3) - 1;
    PERFORM app.create_qual_segment(
      v_materials[(v_mark ->> 0)::integer], v_codes[(v_mark ->> 1)::integer],
      (v_mark ->> 2)::integer, v_n, v_n + char_length(v_mark ->> 3), v_mark ->> 3,
      CASE WHEN jsonb_typeof(v_mark -> 4) = 'string' THEN v_mark ->> 4 END);
  END LOOP;
  PERFORM set_config('app.session_token', v_token, true);
  PERFORM identity.close_current_session();
  PERFORM set_config('app.session_token', '', true);
  RESET ROLE;
END
$coding$;

-- SEED-MEN-POSLANA-VERZIJA (Ductus#2059; F4-MEN R06): a mentored work with a
-- SENT version, so the mentor's reading of a sent version (revision request
-- with its text, work.seen.post) can be checked locally. Invented student
-- `demo-student-6` (the simulator's `sim:student:demo-student-6@demo.ductus.test`,
-- no real person, no e-mail, no OIB) asks demo-teacher for a bachelor thesis;
-- demo-teacher approves, the student opens the work, the mentor opens a
-- revision request with an instruction on an invented passage, the student
-- opens it (seen mark) and sends the revision ("Pošalji doradu", round 1).
-- Every row comes from the function the application calls, under the session
-- of an invented account, as the blocks above. `demo-student-5` (request only,
-- scripts/lokalno/seed-predaja.ts) and every work without a version stay as
-- they are (R11). A rerun adds nothing: the block is skipped once the student
-- has a mentorship. One DO block is one transaction; both sessions it opens
-- are closed at its end.
DO $sent$
DECLARE
  c_issuer constant text := 'http://localhost:8090';
  c_home_org constant text := 'demo.ductus.test';
  c_student constant text := 'sim:student:demo-student-6@demo.ductus.test';
  c_work_type constant text := 'bachelor_thesis';
  c_anchor constant jsonb := jsonb_build_object(
    'nodeId', 'c5ed0000-0000-4000-8000-0000000000a1', 'quote', 'komposter',
    'prefix', 'Izmišljeni rad o kućanstvima i ', 'suffix', ' u gradskim četvrtima.',
    'startHint', 0, 'endHint', 9);
  v_institution uuid;
  v_tokens text[] := ARRAY[]::text[];
  v_ids uuid[] := ARRAY[]::uuid[];
  v_subjects constant text[] := ARRAY['demo-teacher', c_student];
  v_request uuid;
  v_mentorship uuid;
  v_assignment uuid;
  v_document text;
  v_item uuid;
  v_version integer;
  i integer;
BEGIN
  SELECT id INTO STRICT v_institution FROM identity.institution
   WHERE slug = 'demo-fakultet' AND aai_home_org = c_home_org;
  IF EXISTS (SELECT 1 FROM institution.mentorship m
              JOIN identity.user_account u ON u.id = m.student_id AND u.institution_id = m.institution_id
             WHERE m.institution_id = v_institution AND u.oidc_subject = c_student) THEN
    RETURN;
  END IF;

  SET LOCAL ROLE ductus_auth;
  FOR i IN 1 .. 2 LOOP
    v_tokens := v_tokens || rtrim(translate(encode(
      sha256(uuid_send(gen_random_uuid()) || uuid_send(gen_random_uuid())), 'base64'), '+/', '-_'), '=');
  END LOOP;
  PERFORM identity.open_session(c_issuer, v_subjects[1], 'demo-teacher@' || c_home_org, c_home_org,
                                sha256(convert_to(v_tokens[1], 'UTF8')), 'Petar', 'Kranjčec', NULL,
                                'hrEduPersonAffiliation', NULL, false);
  PERFORM identity.open_session(c_issuer, v_subjects[2], 'demo-student-6@' || c_home_org, c_home_org,
                                sha256(convert_to(v_tokens[2], 'UTF8')), 'Simulirani', 'Student', NULL, NULL, NULL,
                                true);
  RESET ROLE;
  FOR i IN 1 .. 2 LOOP
    v_ids := v_ids || (SELECT u.id FROM identity.user_account u
                        WHERE u.oidc_issuer = c_issuer AND u.oidc_subject = v_subjects[i]
                          AND u.institution_id = v_institution);
  END LOOP;

  SET LOCAL ROLE ductus_app;
  -- The student asks, the mentor approves (mentorship, assignment, version 1).
  PERFORM set_config('app.session_token', v_tokens[2], true);
  v_request := institution.request_mentorship(v_ids[1], c_work_type);
  PERFORM set_config('app.session_token', v_tokens[1], true);
  v_mentorship := app.approve_mentorship_request_once(v_request);
  SELECT a.id INTO STRICT v_assignment FROM institution.assignment a WHERE a.mentorship_id = v_mentorship;

  -- The student confirms the notice (PRODUCT 5 rule 6), then opens the work.
  PERFORM set_config('app.session_token', v_tokens[2], true);
  IF NOT institution.has_acknowledged_current(v_assignment) THEN
    SELECT a.current_version INTO STRICT v_version FROM institution.assignment a WHERE a.id = v_assignment;
    PERFORM institution.acknowledge_notice(v_assignment, v_version, 1);
  END IF;
  SELECT w.document_id INTO v_document FROM app.open_student_work(v_assignment, true) w
   WHERE w.outcome = 'opened';
  IF v_document IS NULL THEN
    RAISE EXCEPTION 'the mentored work of demo-student-6 did not open';
  END IF;

  -- The mentor asks for a revision, with the instruction text.
  PERFORM set_config('app.session_token', v_tokens[1], true);
  SELECT r.request_id INTO STRICT v_item FROM collaboration.create_revision_request(
    v_document, c_anchor, 'Izmišljena uputa mentora: objasni pojam komposter jednom rečenicom.', 0) r;

  -- The student opens the request (seen mark) and sends the revision.
  PERFORM set_config('app.session_token', v_tokens[2], true);
  PERFORM collaboration.mark_work_items_seen(v_document, ARRAY['revision_request'], ARRAY[v_item]);
  PERFORM collaboration.send_revision(v_document, 'Izmišljena poruka studenta: dorada je poslana.');

  FOR i IN 1 .. 2 LOOP
    PERFORM set_config('app.session_token', v_tokens[i], true);
    IF NOT identity.close_current_session() THEN
      RAISE EXCEPTION 'demo session % did not close', i;
    END IF;
  END LOOP;
  PERFORM set_config('app.session_token', '', true);
  RESET ROLE;
END
$sent$;

-- SEED-PREDANI-RAD (seed-predani-rad-a2; Ductus#2063): an assignment that allows
-- import (`import_allowed`), in a course of its own, so the local demo can hold
-- a SUBMITTED work with an import-capable assignment (the gap of the A2 check of
-- POST /api/v1/works/{documentId}/imports/preview). Only the course, the
-- enrolment code and the assignment are made here, by demo-teacher through the
-- functions the application calls (as the blocks above); the invented student
-- `demo-student-7` enrols, confirms the notice, writes and submits through the
-- routes of the product in scripts/lokalno/seed-predaja.ts, so the receipt is
-- the server's own signed one. Everything is invented. A rerun adds nothing: the
-- block is skipped once the course exists. One DO block is one transaction; the
-- session it opens is closed at its end.
DO $import$
DECLARE
  c_issuer constant text := 'http://localhost:8090';
  c_home_org constant text := 'demo.ductus.test';
  c_course constant text := 'Izmišljeni seminar iz akademskog pisanja';
  c_request constant uuid := 'c5ed0000-0000-4000-8000-0000000000b1';
  v_institution uuid;
  v_token text;
  v_teacher uuid;
  v_course uuid;
BEGIN
  SELECT id INTO STRICT v_institution FROM identity.institution
   WHERE slug = 'demo-fakultet' AND aai_home_org = c_home_org;
  IF EXISTS (SELECT 1 FROM institution.course c
              WHERE c.institution_id = v_institution AND c.name = c_course) THEN
    RETURN;
  END IF;

  v_token := rtrim(translate(encode(
    sha256(uuid_send(gen_random_uuid()) || uuid_send(gen_random_uuid())), 'base64'), '+/', '-_'), '=');
  SET LOCAL ROLE ductus_auth;
  PERFORM identity.open_session(c_issuer, 'demo-teacher', 'demo-teacher@' || c_home_org, c_home_org,
                                sha256(convert_to(v_token, 'UTF8')), 'Petar', 'Kranjčec', NULL,
                                'hrEduPersonAffiliation', NULL, false);
  RESET ROLE;
  SELECT u.id INTO STRICT v_teacher FROM identity.user_account u
   WHERE u.oidc_issuer = c_issuer AND u.oidc_subject = 'demo-teacher' AND u.institution_id = v_institution;

  SET LOCAL ROLE ductus_app;
  PERFORM set_config('app.session_token', v_token, true);
  v_course := institution.create_course(c_course, '2026/2027', 'partially_allowed');
  PERFORM institution.set_course_holder(v_course, v_teacher);
  PERFORM institution.create_assignment(
    v_course, c_request, 'Esej: uvoz izmišljenog teksta',
    'Uvezi izmišljeni tekst iz datoteke i dovrši ga u uređivaču.' || E'\n\n'
      || 'Kolegij, zadatak i tekst su izmišljeni i služe samo za lokalni demo.',
    'short_paper', '2026-09-01 08:00:00+02', '2027-06-30 23:59:00+02', 'partially_allowed',
    ARRAY['proofreading'], 'basic', true, NULL, NULL, 1);
  RESET ROLE;

  INSERT INTO institution.course_enrollment_code (course_id, code_hash, valid_until, active, created_by, created_at)
  VALUES (v_course, sha256(convert_to('UVOZ2026DEMO', 'UTF8')), '2027-09-30 23:59:00+02', true, v_teacher, now())
  ON CONFLICT (code_hash) DO NOTHING;

  SET LOCAL ROLE ductus_app;
  PERFORM set_config('app.session_token', v_token, true);
  IF NOT identity.close_current_session() THEN
    RAISE EXCEPTION 'demo session did not close';
  END IF;
  PERFORM set_config('app.session_token', '', true);
  RESET ROLE;
END
$import$;

-- SEED-DEMO-OPERATER-SRV (Ductus#2071, demo 14. 12. 2026.): demo-operater is
-- the invented operator of the platform, so the operator's database checks
-- (identity.platform_operator, e.g. app.pilot_metrics and the operator log)
-- pass for it locally. identity.platform_operator is written only by a
-- superuser outside the application (20261221460000), so this block writes the
-- row only as a superuser (the local stack); for any other role (staging, step 6
-- of docs/STAGING.md) it writes nothing and says so in a NOTICE.
-- Then the operator grants the permission "infrastructure" through the
-- application function, under its own session (the product flow, with its log
-- row), to demo-mrezni-inzenjer: the network engineer may hold it, the
-- operator's own account may not (ZD409, 20261221910000). A rerun adds only one
-- closed session: the row in force stays, the grant answers changed false.
DO $operater$
DECLARE
  c_issuer constant text := 'http://localhost:8090';
  c_home_org constant text := 'demo.ductus.test';
  v_institution uuid;
  v_token text;
  v_operator uuid;
  v_engineer uuid;
BEGIN
  IF NOT coalesce((SELECT r.rolsuper FROM pg_catalog.pg_roles r WHERE r.rolname = current_user), false) THEN
    RAISE NOTICE 'demo operator skipped: identity.platform_operator is written only by a superuser';
    RETURN;
  END IF;
  SELECT id INTO STRICT v_institution FROM identity.institution
   WHERE slug = 'demo-fakultet' AND aai_home_org = c_home_org;
  SELECT u.id INTO STRICT v_operator FROM identity.user_account u
   WHERE u.oidc_issuer = c_issuer AND u.oidc_subject = 'demo-operater' AND u.institution_id = v_institution;
  SELECT u.id INTO STRICT v_engineer FROM identity.user_account u
   WHERE u.oidc_issuer = c_issuer AND u.oidc_subject = 'demo-mrezni-inzenjer'
     AND u.institution_id = v_institution;

  -- 1. The operator row, as the owner of the platform writes it (no actor).
  INSERT INTO identity.platform_operator (user_id, institution_id)
  SELECT v_operator, v_institution
   WHERE NOT EXISTS (SELECT 1 FROM identity.platform_operator o
                      WHERE o.user_id = v_operator AND o.institution_id = v_institution
                        AND o.revoked_at IS NULL);

  -- 2. The operator signs in and grants the permission (product flow).
  v_token := rtrim(translate(encode(
    sha256(uuid_send(gen_random_uuid()) || uuid_send(gen_random_uuid())), 'base64'), '+/', '-_'), '=');
  SET LOCAL ROLE ductus_auth;
  PERFORM identity.open_session(c_issuer, 'demo-operater', 'demo-operater@' || c_home_org, c_home_org,
                                sha256(convert_to(v_token, 'UTF8')), 'Oto', 'Operić', NULL,
                                'hrEduPersonAffiliation', NULL, false);
  RESET ROLE;
  SET LOCAL ROLE ductus_app;
  PERFORM set_config('app.session_token', v_token, true);
  PERFORM app.operator_infrastructure_grant(v_engineer);
  IF NOT identity.close_current_session() THEN
    RAISE EXCEPTION 'demo session did not close';
  END IF;
  PERFORM set_config('app.session_token', '', true);
  RESET ROLE;
END
$operater$;
