-- migrate:up
-- ED-POCETNI-PAPIR-SRV: the values of the title page of a student's work with an assignment.
--
-- A work started from an assignment opens with a title page by the faculty's rules and the
-- work type (orchestrator, option B, 19 Dec 2026). The page needs values, not only labels, and
-- it needs them whether or not the assignment uses the institution's work template, so this is
-- a reader of its own and app.read_assignment_template is unchanged.
--
--   app.read_assignment_title_page  a student of the assignment reads, from data that exists:
--     university  institution.branding.university_name_hr, null when none is set
--     faculty     institution.institution_settings.display_name
--     work_type   the work type of the assignment's current version (one dictionary)
--     mentor      the course's open holder for a course assignment, the mentor for a
--                 mentorship assignment; null when there is none or no name is known
--     author      the caller's own name; null when no name is known
--     year        the year of the assignment's due date (never null) in Europe/Zagreb
--     profile_id  the Lekta profile the work follows, as app.work_export_format reads it: the
--                 institution's lekta.profile ('unit', the default), the profile the student
--                 chose ('other') or none ('free'); the server derives titlePageRequired
--                 from its package
-- There is no place: no table holds one, and a new administrator field is not part of this step.
--
-- Who may comes from relations only (C-23): a student of the assignment's course, or the
-- student of the mentorship in force, both in the caller's institution. Everyone else, an
-- unknown and a null assignment get ZD403 or ZD422, ZD401 without a session; the HTTP edge
-- makes ZD403 a 404. The profile is read through settings.read_institution_values (the
-- sanctioned reader, 131-settings-levels), whose refusal leaves the profile null.
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA app TO ductus_identity;
SET LOCAL ROLE ductus_identity;

CREATE FUNCTION app.read_assignment_title_page(p_assignment_id uuid)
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

REVOKE ALL ON FUNCTION app.read_assignment_title_page(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.read_assignment_title_page(uuid) TO ductus_app;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_identity;

-- migrate:down
-- Local only; staging and production only go forward (docs/BACKEND.md §6).
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA app TO ductus_identity;
SET LOCAL ROLE ductus_identity;
DROP FUNCTION app.read_assignment_title_page(uuid);
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_identity;
