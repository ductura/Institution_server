-- FAK-15-SRV, part 3: what an administrator reads before setting the faculty (unit, "sastavnica") of a
-- course with institution.admin_set_course_unit (20261227493000). Plan and decisions O3, O4 and O6:
-- ductura/.github docs/plan/FAKULTET-AUTOMATSKI.md; attack plan: Ductus#2080.
--
--   institution.admin_units()             the units of the caller's institution; shares_home_org: a
--                                         university of several, which may also run a course itself.
--                                         Nothing where the directory does not know the home organisation
--   institution.admin_course_units(year)  the courses of one academic year with their unit, whether the
--                                         university runs them and whether that can still be changed. One
--                                         merged away is left out. ZD422 for a year that is not YYYY/YYYY+1
--
-- Both: ZD401 without a session, ZD403 for anyone who is not a confirmed administrator.
-- migrate:up
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA institution TO ductus_identity;
SET LOCAL ROLE ductus_identity;

CREATE FUNCTION institution.admin_units()
RETURNS TABLE (unit_id text, unit_name text, shares_home_org boolean)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  actor record;
BEGIN
  SELECT * INTO actor FROM institution.require_actor();
  IF NOT institution.actor_has_role('admin') THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  RETURN QUERY
  SELECT u.id, u.name, u.shares_home_org
    FROM identity.institution i JOIN institution.faculty_unit u ON u.home_org = i.aai_home_org
   WHERE i.id = actor.institution_id
   ORDER BY u.name COLLATE pg_catalog."hr-x-icu", u.id;
END
$$;

CREATE FUNCTION institution.admin_course_units(p_academic_year text)
RETURNS TABLE (course_id uuid, course_name text, unit_id text, run_by_university boolean, changeable boolean)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  actor record;
BEGIN
  SELECT * INTO actor FROM institution.require_actor();
  IF NOT institution.actor_has_role('admin') THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  IF NOT coalesce(CASE WHEN p_academic_year ~ '^[0-9]{4}/[0-9]{4}$'
                       THEN right(p_academic_year, 4)::integer = left(p_academic_year, 4)::integer + 1
                  END, false) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  RETURN QUERY
  SELECT c.id, c.name, c.unit_id, c.run_by_university,
         -- As admin_set_course_unit decides: an undecided one at any time, a known one until the first submission.
         (c.unit_id IS NULL AND NOT c.run_by_university)
           OR NOT app.any_assignment_submitted(ARRAY(SELECT a.id FROM institution.assignment a WHERE a.course_id = c.id))
    FROM institution.course c
   WHERE c.institution_id = actor.institution_id AND c.academic_year = p_academic_year
     AND NOT EXISTS (SELECT 1 FROM audit.teacher_course_event e WHERE e.course_id = c.id AND e.kind = 'merged')
   ORDER BY c.name COLLATE pg_catalog."hr-x-icu", c.id;
END
$$;

REVOKE ALL ON FUNCTION institution.admin_units(), institution.admin_course_units(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION institution.admin_units(), institution.admin_course_units(text) TO ductus_app;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA institution FROM ductus_identity;
RESET ROLE;

-- migrate:down
-- Local only; staging and production only go forward (docs/BACKEND.md §6).
SET LOCAL ROLE ductus_migrator;
SET LOCAL ROLE ductus_identity;
DROP FUNCTION institution.admin_course_units(text);
DROP FUNCTION institution.admin_units();
RESET ROLE;
