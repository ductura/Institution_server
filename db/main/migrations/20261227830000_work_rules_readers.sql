-- migrate:up
-- FAK-3-SRV, part 2b (attack plan Ductus#2098): everybody who asks which guidelines a work follows
-- gets the answer of institution.work_rules_of (20261227800000), so the editor, the title page, the
-- export and the record of a submission cannot differ. From here a work follows the guidelines of
-- the faculty that runs its course by itself, without a setting of the administrator.
--
--   app.work_rules_profile, app.work_export_format, app.read_assignment_title_page
--                       same shape as before; the profile comes from work_rules_of
--   app.my_work_rules   new: the guidelines of the caller's work, with where they come from or why
--                       there are none. For the student of the work only: a teacher must not learn
--                       that the student chose (O7), so the readers a teacher may call keep their shape
--                       may_choose: whether the caller holds the choice (rules_student_of)
--   institution.rules_student_of  whose choice counts: of a team's document its holder, so every
--                       member and the export read the same. Another member reads that choice and
--                       cannot change it (ZD403)
--
-- An essay and a short paper no longer follow the setting of the institution (D-349): the
-- guidelines for a seminar paper are offered and hold only once the student takes them.
--
-- institution.work_rules_of changes in two points of its review (srv#2004): the reason is `study`
-- only when there are several guidelines to choose between, a single one that does not hold by
-- itself is `offered`; and if a later migration ever lets two of them hold by themselves, none does.
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA app, institution TO ductus_identity;
SET LOCAL ROLE ductus_identity;

CREATE OR REPLACE FUNCTION institution.work_rules_of(p_assignment_id uuid, p_principal_id uuid)
RETURNS TABLE (mode text, profile_id text, source text, reason text, confirmed boolean, offered text[])
LANGUAGE plpgsql STABLE SET search_path = ''
AS $$
DECLARE
  v_institution uuid;
  v_type text;
  v_by_university boolean;
  v_unit text;
  v_shared boolean;
  v_profile institution.rules_profile;
BEGIN
  -- A home organisation of one faculty names the faculty by itself, also for a mentorship.
  SELECT a.institution_id, v.work_type, coalesce(c.run_by_university, false), coalesce(c.unit_id, own.id),
         EXISTS (SELECT 1 FROM institution.faculty_unit u WHERE u.home_org = i.aai_home_org AND u.shares_home_org)
    INTO v_institution, v_type, v_by_university, v_unit, v_shared
    FROM institution.assignment a
    JOIN institution.assignment_version v
      ON v.assignment_id = a.id AND v.version_no = a.current_version AND v.institution_id = a.institution_id
    JOIN identity.institution i ON i.id = a.institution_id
    LEFT JOIN institution.course c ON c.id = a.course_id AND c.institution_id = a.institution_id
    LEFT JOIN institution.faculty_unit own ON own.home_org = i.aai_home_org AND NOT own.shares_home_org
   WHERE a.id = p_assignment_id;
  IF NOT FOUND THEN
    RETURN;
  END IF;
  IF v_by_university THEN
    v_unit := NULL;
  END IF;

  offered := ARRAY(
    SELECT r.id FROM institution.rules_profile r
     WHERE r.unit_id = v_unit
       AND CASE WHEN v_type IN ('essay', 'short_paper') THEN 'seminar_paper' ELSE v_type END = ANY (r.work_types)
     ORDER BY r.id);

  SELECT c.mode, c.profile_id INTO mode, profile_id
    FROM institution.work_rules_choice c
   WHERE c.institution_id = v_institution AND c.assignment_id = p_assignment_id AND c.student_id = p_principal_id;
  mode := coalesce(mode, 'unit');

  IF mode = 'free' THEN
    reason := 'free';
  ELSIF mode = 'other' THEN
    SELECT * INTO v_profile FROM institution.rules_profile r WHERE r.id = profile_id;
    IF FOUND THEN
      source := 'student';
    ELSE
      reason := 'unavailable';
    END IF;
  ELSE
    SELECT r.* INTO v_profile
      FROM settings.value v
      JOIN institution.rules_profile r ON jsonb_typeof(v.value) = 'string' AND r.id = v.value #>> '{}'
     WHERE v.level = 'institution' AND v.institution_id = v_institution AND v.key = 'lekta.profile'
       AND v_type = ANY (r.work_types)
       AND NOT v_by_university
       AND (NOT v_shared OR r.unit_id = v_unit);
    IF FOUND THEN
      source := 'institution';
    ELSE
      SELECT * INTO v_profile FROM institution.rules_profile r
       WHERE r.unit_id = v_unit AND v_type = ANY (r.applied_to)
         AND NOT EXISTS (SELECT 1 FROM institution.rules_profile other
                          WHERE other.unit_id = v_unit AND v_type = ANY (other.applied_to) AND other.id <> r.id);
      IF FOUND THEN
        source := 'faculty';
      ELSE
        reason := CASE
          WHEN v_by_university THEN 'university'
          WHEN v_unit IS NULL THEN 'no_unit'
          WHEN cardinality(offered) = 0 THEN 'no_profile'
          WHEN v_type IN ('essay', 'short_paper') OR cardinality(offered) = 1 THEN 'offered'
          ELSE 'study'
        END;
      END IF;
    END IF;
  END IF;

  source := coalesce(source, 'none');
  profile_id := v_profile.id;
  confirmed := v_profile.confirmed;
  RETURN NEXT;
END
$$;

CREATE FUNCTION institution.rules_student_of(p_assignment_id uuid, p_user_id uuid) RETURNS uuid
LANGUAGE sql STABLE SET search_path = ''
AS $$
  SELECT coalesce(app.team_submission_principal(p_assignment_id, p_user_id), p_user_id)
$$;
REVOKE ALL ON FUNCTION institution.rules_student_of(uuid, uuid) FROM PUBLIC;

CREATE OR REPLACE FUNCTION app.work_rules_profile(p_institution_id uuid, p_assignment_id uuid, p_principal_id uuid)
RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT r.profile_id
    FROM institution.assignment a
    CROSS JOIN LATERAL institution.work_rules_of(a.id, p_principal_id) r
   WHERE a.id = p_assignment_id AND a.institution_id = p_institution_id
$$;

CREATE OR REPLACE FUNCTION app.work_export_format(p_document_id text)
RETURNS TABLE (outcome text, mode text, profile_id text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_scope record;
  v_mode text;
  v_profile text;
BEGIN
  PERFORM institution.require_actor();
  IF p_document_id IS NULL OR length(p_document_id) NOT BETWEEN 1 AND 256
     OR p_document_id ~ '[[:cntrl:]]' OR p_document_id <> pg_catalog.btrim(p_document_id) THEN
    RETURN QUERY SELECT 'not_found'::text, NULL::text, NULL::text;
    RETURN;
  END IF;
  SELECT * INTO v_scope FROM collaboration.document_scope(p_document_id);
  IF v_scope.institution_id IS NULL
     OR collaboration.actor_role(v_scope.institution_id, v_scope.assignment_id, v_scope.principal_id) IS NULL THEN
    RETURN QUERY SELECT 'not_found'::text, NULL::text, NULL::text;
    RETURN;
  END IF;
  -- A chosen profile that is no longer served leaves the work without rules, as free does.
  SELECT CASE WHEN r.mode = 'other' AND r.profile_id IS NULL THEN 'free' ELSE r.mode END, r.profile_id
    INTO v_mode, v_profile
    FROM institution.work_rules_of(v_scope.assignment_id, v_scope.principal_id) r;
  RETURN QUERY SELECT 'found'::text, v_mode, v_profile;
END
$$;

CREATE OR REPLACE FUNCTION app.read_assignment_title_page(p_assignment_id uuid)
RETURNS TABLE (university text, faculty text, work_type text, mentor text, author text, year integer,
               profile_id text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  actor record;
  v_course uuid;
  v_mentorship uuid;
  v_mentor_id uuid;
  v_work_type text;
  v_due timestamptz;
  v_profile text;
BEGIN
  SELECT * INTO actor FROM institution.require_actor();
  IF p_assignment_id IS NULL THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  SELECT a.course_id, a.mentorship_id, v.work_type, v.due_at
    INTO v_course, v_mentorship, v_work_type, v_due
    FROM institution.assignment a
    JOIN institution.assignment_version v
      ON v.assignment_id = a.id AND v.version_no = a.current_version AND v.institution_id = a.institution_id
   WHERE a.id = p_assignment_id AND a.institution_id = actor.institution_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;

  IF v_course IS NOT NULL THEN
    IF institution.actor_course_role(v_course) IS DISTINCT FROM 'student' THEN
      RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
    END IF;
    SELECT h.user_id INTO v_mentor_id
      FROM institution.course_holder h
     WHERE h.course_id = v_course AND h.institution_id = actor.institution_id AND h.valid_to IS NULL;
  ELSE
    SELECT m.mentor_id INTO v_mentor_id
      FROM institution.mentorship m
     WHERE m.id = v_mentorship AND m.institution_id = actor.institution_id
       AND m.student_id = actor.user_id AND m.ended_at IS NULL;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
    END IF;
  END IF;

  SELECT r.profile_id INTO v_profile
    FROM institution.work_rules_of(p_assignment_id, institution.rules_student_of(p_assignment_id, actor.user_id)) r;

  RETURN QUERY
    SELECT b.university_name_hr,
           s.display_name,
           v_work_type,
           (SELECT n.given_name || ' ' || n.family_name FROM identity.person_name n
             WHERE n.user_id = v_mentor_id AND n.institution_id = actor.institution_id),
           (SELECT n.given_name || ' ' || n.family_name FROM identity.person_name n
             WHERE n.user_id = actor.user_id AND n.institution_id = actor.institution_id),
           extract(year FROM v_due AT TIME ZONE 'Europe/Zagreb')::integer,
           v_profile
      FROM institution.institution_settings s
      LEFT JOIN institution.branding b ON b.institution_id = s.institution_id
     WHERE s.institution_id = actor.institution_id;
END
$$;

CREATE OR REPLACE FUNCTION institution.work_rules_choice_of(p_assignment_id uuid)
RETURNS TABLE (mode text, profile_id text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_user uuid;
BEGIN
  SELECT a.user_id INTO v_user FROM institution.require_actor() a;
  IF institution.work_source_access(p_assignment_id, v_user) IS DISTINCT FROM 'student' THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD403';
  END IF;
  RETURN QUERY
    SELECT coalesce(c.mode, 'unit'), c.profile_id
      FROM (SELECT 1) AS one
      LEFT JOIN institution.work_rules_choice c
        ON c.assignment_id = p_assignment_id AND c.student_id = institution.rules_student_of(p_assignment_id, v_user);
END
$$;

CREATE OR REPLACE FUNCTION institution.save_work_rules_choice(p_assignment_id uuid, p_mode text, p_profile_id text)
RETURNS TABLE (mode text, profile_id text)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_user uuid;
  v_institution uuid;
BEGIN
  SELECT a.user_id, a.institution_id INTO v_user, v_institution FROM institution.require_actor() a;
  IF institution.work_source_access(p_assignment_id, v_user) IS DISTINCT FROM 'student' THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD403';
  END IF;
  -- The rules of a team's document are those of the student who holds it.
  IF institution.rules_student_of(p_assignment_id, v_user) IS DISTINCT FROM v_user THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD403';
  END IF;
  IF p_mode IS NULL OR p_mode NOT IN ('unit', 'other', 'free')
     OR (p_mode = 'other') IS DISTINCT FROM (p_profile_id IS NOT NULL) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  RETURN QUERY
    INSERT INTO institution.work_rules_choice AS c (institution_id, assignment_id, student_id, mode, profile_id)
    VALUES (v_institution, p_assignment_id, v_user, p_mode, p_profile_id)
    ON CONFLICT (assignment_id, student_id) DO UPDATE
      SET mode = excluded.mode, profile_id = excluded.profile_id, updated_at = clock_timestamp()
    RETURNING c.mode, c.profile_id;
EXCEPTION WHEN check_violation THEN
  RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
END
$$;

CREATE OR REPLACE FUNCTION institution.work_profile_row(p_assignment_id uuid, p_student_id uuid)
RETURNS TABLE (title text, author text, kind text, pattern text, export_settings jsonb,
               rules_mode text, rules_profile_id text)
LANGUAGE sql STABLE SET search_path = ''
AS $$
  SELECT p.title, p.author, p.kind, coalesce(p.pattern, 'auto'), p.export_settings,
         coalesce(c.mode, 'unit'), c.profile_id
    FROM (SELECT 1) AS one
    LEFT JOIN institution.work_profile p
      ON p.assignment_id = p_assignment_id AND p.student_id = p_student_id
    LEFT JOIN institution.work_rules_choice c
      ON c.assignment_id = p_assignment_id AND c.student_id = institution.rules_student_of(p_assignment_id, p_student_id)
$$;

CREATE FUNCTION app.my_work_rules(p_assignment_id uuid)
RETURNS TABLE (mode text, profile_id text, source text, reason text, confirmed boolean, offered text[], may_choose boolean)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_user uuid;
BEGIN
  SELECT a.user_id INTO v_user FROM institution.require_actor() a;
  IF institution.work_source_access(p_assignment_id, v_user) IS DISTINCT FROM 'student' THEN
    RETURN;
  END IF;
  RETURN QUERY
    SELECT r.*, h.holder = v_user
      FROM (SELECT institution.rules_student_of(p_assignment_id, v_user) AS holder) h
      CROSS JOIN LATERAL institution.work_rules_of(p_assignment_id, h.holder) r;
END
$$;
REVOKE ALL ON FUNCTION app.my_work_rules(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.my_work_rules(uuid) TO ductus_app;

SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app, institution FROM ductus_identity;
RESET ROLE;

-- migrate:down
-- Local only; staging and production only go forward (docs/BACKEND.md §6).
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA app, institution TO ductus_identity;
SET LOCAL ROLE ductus_identity;
DROP FUNCTION app.my_work_rules(uuid);

CREATE OR REPLACE FUNCTION institution.work_rules_of(p_assignment_id uuid, p_principal_id uuid)
RETURNS TABLE (mode text, profile_id text, source text, reason text, confirmed boolean, offered text[])
LANGUAGE plpgsql STABLE SET search_path = ''
AS $$
DECLARE
  v_institution uuid;
  v_type text;
  v_by_university boolean;
  v_unit text;
  v_shared boolean;
  v_profile institution.rules_profile;
BEGIN
  -- A home organisation of one faculty names the faculty by itself, also for a mentorship.
  SELECT a.institution_id, v.work_type, coalesce(c.run_by_university, false), coalesce(c.unit_id, own.id),
         EXISTS (SELECT 1 FROM institution.faculty_unit u WHERE u.home_org = i.aai_home_org AND u.shares_home_org)
    INTO v_institution, v_type, v_by_university, v_unit, v_shared
    FROM institution.assignment a
    JOIN institution.assignment_version v
      ON v.assignment_id = a.id AND v.version_no = a.current_version AND v.institution_id = a.institution_id
    JOIN identity.institution i ON i.id = a.institution_id
    LEFT JOIN institution.course c ON c.id = a.course_id AND c.institution_id = a.institution_id
    LEFT JOIN institution.faculty_unit own ON own.home_org = i.aai_home_org AND NOT own.shares_home_org
   WHERE a.id = p_assignment_id;
  IF NOT FOUND THEN
    RETURN;
  END IF;
  IF v_by_university THEN
    v_unit := NULL;
  END IF;

  offered := ARRAY(
    SELECT r.id FROM institution.rules_profile r
     WHERE r.unit_id = v_unit
       AND CASE WHEN v_type IN ('essay', 'short_paper') THEN 'seminar_paper' ELSE v_type END = ANY (r.work_types)
     ORDER BY r.id);

  SELECT c.mode, c.profile_id INTO mode, profile_id
    FROM institution.work_rules_choice c
   WHERE c.institution_id = v_institution AND c.assignment_id = p_assignment_id AND c.student_id = p_principal_id;
  mode := coalesce(mode, 'unit');

  IF mode = 'free' THEN
    reason := 'free';
  ELSIF mode = 'other' THEN
    SELECT * INTO v_profile FROM institution.rules_profile r WHERE r.id = profile_id;
    IF FOUND THEN
      source := 'student';
    ELSE
      reason := 'unavailable';
    END IF;
  ELSE
    SELECT r.* INTO v_profile
      FROM settings.value v
      JOIN institution.rules_profile r ON jsonb_typeof(v.value) = 'string' AND r.id = v.value #>> '{}'
     WHERE v.level = 'institution' AND v.institution_id = v_institution AND v.key = 'lekta.profile'
       AND v_type = ANY (r.work_types)
       AND NOT v_by_university
       AND (NOT v_shared OR r.unit_id = v_unit);
    IF FOUND THEN
      source := 'institution';
    ELSE
      SELECT * INTO v_profile FROM institution.rules_profile r WHERE r.unit_id = v_unit AND v_type = ANY (r.applied_to);
      IF FOUND THEN
        source := 'faculty';
      ELSE
        reason := CASE
          WHEN v_by_university THEN 'university'
          WHEN v_unit IS NULL THEN 'no_unit'
          WHEN cardinality(offered) = 0 THEN 'no_profile'
          WHEN v_type IN ('essay', 'short_paper') THEN 'offered'
          ELSE 'study'
        END;
      END IF;
    END IF;
  END IF;

  source := coalesce(source, 'none');
  profile_id := v_profile.id;
  confirmed := v_profile.confirmed;
  RETURN NEXT;
END
$$;

CREATE OR REPLACE FUNCTION app.work_rules_profile(p_institution_id uuid, p_assignment_id uuid, p_principal_id uuid)
RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT CASE coalesce(c.mode, 'unit')
           WHEN 'other' THEN c.profile_id
           WHEN 'unit' THEN (
             SELECT CASE WHEN jsonb_typeof(v.value) = 'string' THEN v.value #>> '{}' END
               FROM settings.value v
              WHERE v.level = 'institution' AND v.institution_id = p_institution_id AND v.key = 'lekta.profile')
         END
    FROM (SELECT 1) AS one
    LEFT JOIN institution.work_rules_choice c
      ON c.institution_id = p_institution_id AND c.assignment_id = p_assignment_id AND c.student_id = p_principal_id
$$;

CREATE OR REPLACE FUNCTION app.work_export_format(p_document_id text)
RETURNS TABLE (outcome text, mode text, profile_id text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_scope record;
  v_mode text;
  v_profile text;
  v_setting jsonb;
BEGIN
  PERFORM institution.require_actor();
  IF p_document_id IS NULL OR length(p_document_id) NOT BETWEEN 1 AND 256
     OR p_document_id ~ '[[:cntrl:]]' OR p_document_id <> pg_catalog.btrim(p_document_id) THEN
    RETURN QUERY SELECT 'not_found'::text, NULL::text, NULL::text;
    RETURN;
  END IF;
  SELECT * INTO v_scope FROM collaboration.document_scope(p_document_id);
  IF v_scope.institution_id IS NULL
     OR collaboration.actor_role(v_scope.institution_id, v_scope.assignment_id, v_scope.principal_id) IS NULL THEN
    RETURN QUERY SELECT 'not_found'::text, NULL::text, NULL::text;
    RETURN;
  END IF;
  SELECT c.mode, c.profile_id INTO v_mode, v_profile
    FROM institution.work_rules_choice c
   WHERE c.institution_id = v_scope.institution_id AND c.assignment_id = v_scope.assignment_id
     AND c.student_id = v_scope.principal_id;
  v_mode := coalesce(v_mode, 'unit');
  IF v_mode = 'unit' THEN
    -- The work's institution's setting, read by the work and never by the caller: every
    -- account that may export this work (actor_role above) gets the same profile, so the
    -- student and the teacher get the same bytes (PRODUCT §5, rule 5). It reads the one key
    -- lekta.profile only, which the institution's settings reader already shows to every
    -- member of the institution (131-settings-levels lists this reader).
    SELECT v.value INTO v_setting FROM settings.value v
     WHERE v.level = 'institution' AND v.institution_id = v_scope.institution_id AND v.key = 'lekta.profile';
    v_profile := CASE WHEN jsonb_typeof(v_setting) = 'string' THEN v_setting #>> '{}' END;
  ELSIF v_mode = 'free' THEN
    v_profile := NULL;
  END IF;
  RETURN QUERY SELECT 'found'::text, v_mode, v_profile;
END
$$;

CREATE OR REPLACE FUNCTION app.read_assignment_title_page(p_assignment_id uuid)
RETURNS TABLE (university text, faculty text, work_type text, mentor text, author text, year integer,
               profile_id text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  actor record;
  v_course uuid;
  v_mentorship uuid;
  v_mentor_id uuid;
  v_work_type text;
  v_due timestamptz;
  v_mode text;
  v_setting jsonb;
  v_profile text;
BEGIN
  SELECT * INTO actor FROM institution.require_actor();
  IF p_assignment_id IS NULL THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  SELECT a.course_id, a.mentorship_id, v.work_type, v.due_at
    INTO v_course, v_mentorship, v_work_type, v_due
    FROM institution.assignment a
    JOIN institution.assignment_version v
      ON v.assignment_id = a.id AND v.version_no = a.current_version AND v.institution_id = a.institution_id
   WHERE a.id = p_assignment_id AND a.institution_id = actor.institution_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;

  IF v_course IS NOT NULL THEN
    IF institution.actor_course_role(v_course) IS DISTINCT FROM 'student' THEN
      RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
    END IF;
    SELECT h.user_id INTO v_mentor_id
      FROM institution.course_holder h
     WHERE h.course_id = v_course AND h.institution_id = actor.institution_id AND h.valid_to IS NULL;
  ELSE
    SELECT m.mentor_id INTO v_mentor_id
      FROM institution.mentorship m
     WHERE m.id = v_mentorship AND m.institution_id = actor.institution_id
       AND m.student_id = actor.user_id AND m.ended_at IS NULL;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
    END IF;
  END IF;

  SELECT c.mode, c.profile_id INTO v_mode, v_profile
    FROM institution.work_rules_choice c
   WHERE c.institution_id = actor.institution_id AND c.assignment_id = p_assignment_id
     AND c.student_id = actor.user_id;
  IF coalesce(v_mode, 'unit') = 'unit' THEN
    BEGIN
      SELECT r.value INTO v_setting FROM settings.read_institution_values() r WHERE r.key = 'lekta.profile';
    EXCEPTION WHEN SQLSTATE 'ZD403' THEN
      v_setting := NULL;
    END;
    v_profile := CASE WHEN jsonb_typeof(v_setting) = 'string' THEN v_setting #>> '{}' END;
  ELSIF v_mode = 'free' THEN
    v_profile := NULL;
  END IF;

  RETURN QUERY
    SELECT b.university_name_hr,
           s.display_name,
           v_work_type,
           (SELECT n.given_name || ' ' || n.family_name FROM identity.person_name n
             WHERE n.user_id = v_mentor_id AND n.institution_id = actor.institution_id),
           (SELECT n.given_name || ' ' || n.family_name FROM identity.person_name n
             WHERE n.user_id = actor.user_id AND n.institution_id = actor.institution_id),
           extract(year FROM v_due AT TIME ZONE 'Europe/Zagreb')::integer,
           v_profile
      FROM institution.institution_settings s
      LEFT JOIN institution.branding b ON b.institution_id = s.institution_id
     WHERE s.institution_id = actor.institution_id;
END
$$;

CREATE OR REPLACE FUNCTION institution.work_rules_choice_of(p_assignment_id uuid)
RETURNS TABLE (mode text, profile_id text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_user uuid;
BEGIN
  SELECT a.user_id INTO v_user FROM institution.require_actor() a;
  IF institution.work_source_access(p_assignment_id, v_user) IS DISTINCT FROM 'student' THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD403';
  END IF;
  RETURN QUERY
    SELECT coalesce(c.mode, 'unit'), c.profile_id
      FROM (SELECT 1) AS one
      LEFT JOIN institution.work_rules_choice c
        ON c.assignment_id = p_assignment_id AND c.student_id = v_user;
END
$$;

CREATE OR REPLACE FUNCTION institution.save_work_rules_choice(p_assignment_id uuid, p_mode text, p_profile_id text)
RETURNS TABLE (mode text, profile_id text)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_user uuid;
  v_institution uuid;
BEGIN
  SELECT a.user_id, a.institution_id INTO v_user, v_institution FROM institution.require_actor() a;
  IF institution.work_source_access(p_assignment_id, v_user) IS DISTINCT FROM 'student' THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD403';
  END IF;
  IF p_mode IS NULL OR p_mode NOT IN ('unit', 'other', 'free')
     OR (p_mode = 'other') IS DISTINCT FROM (p_profile_id IS NOT NULL) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  RETURN QUERY
    INSERT INTO institution.work_rules_choice AS c (institution_id, assignment_id, student_id, mode, profile_id)
    VALUES (v_institution, p_assignment_id, v_user, p_mode, p_profile_id)
    ON CONFLICT (assignment_id, student_id) DO UPDATE
      SET mode = excluded.mode, profile_id = excluded.profile_id, updated_at = clock_timestamp()
    RETURNING c.mode, c.profile_id;
EXCEPTION WHEN check_violation THEN
  RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
END
$$;

CREATE OR REPLACE FUNCTION institution.work_profile_row(p_assignment_id uuid, p_student_id uuid)
RETURNS TABLE (title text, author text, kind text, pattern text, export_settings jsonb,
               rules_mode text, rules_profile_id text)
LANGUAGE sql STABLE SET search_path = ''
AS $$
  SELECT p.title, p.author, p.kind, coalesce(p.pattern, 'auto'), p.export_settings,
         coalesce(c.mode, 'unit'), c.profile_id
    FROM (SELECT 1) AS one
    LEFT JOIN institution.work_profile p
      ON p.assignment_id = p_assignment_id AND p.student_id = p_student_id
    LEFT JOIN institution.work_rules_choice c
      ON c.assignment_id = p_assignment_id AND c.student_id = p_student_id
$$;

DROP FUNCTION institution.rules_student_of(uuid, uuid);
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app, institution FROM ductus_identity;
RESET ROLE;
