-- migrate:up
-- SRV-ED-PRAVA-STUDENT (ED-CIJELI, WEB #1424): a student reads the faculty
-- rules of the own institution, so the editor can show what the faculty
-- requires and check the work against it. Until now only the administrator
-- read institution.faculty_rule_version (faculty_rule_version_read), and a
-- student got one boolean of it (student_assignment_differs_from_faculty_rule).
--
-- Access comes from a relation, not from the role (C-23): the caller has an
-- open student membership of a course of the own institution, or is the
-- student of an assignment of an open mentorship (actor_course_ids and
-- actor_assignment_ids with '{student}', the helpers of the read policies). A
-- teacher, an administrator who is not such a student and a student whose
-- memberships are all closed get nothing from these two functions.
--
-- The table and its policy do not change: the administrator still reads it
-- through faculty_rule_version_read, and every other ductus_app read of the
-- table sees what it saw before. The definer returns the published versions
-- (the same columns the administrator's read returns, without published_by) of
-- the caller's institution only. Nothing is written; who asks comes only from
-- the session.
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA institution TO ductus_identity;
SET LOCAL ROLE ductus_identity;

CREATE FUNCTION institution.actor_reads_faculty_rules_as_student() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT cardinality((SELECT institution.actor_course_ids('{student}'))::uuid[]) > 0
      OR cardinality((SELECT institution.actor_assignment_ids('{student}'))::uuid[]) > 0
$$;
REVOKE ALL ON FUNCTION institution.actor_reads_faculty_rules_as_student() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION institution.actor_reads_faculty_rules_as_student() TO ductus_app;

CREATE FUNCTION institution.student_faculty_rule_versions()
RETURNS TABLE (
  work_type text,
  version_no integer,
  ai_policy text,
  ai_purposes text[],
  evidence_profile text,
  import_allowed boolean,
  origin text,
  published_at timestamptz
)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT v.work_type, v.version_no, v.ai_policy, v.ai_purposes, v.evidence_profile,
         v.import_allowed, v.origin, v.published_at
    FROM app.current_actor() a
    JOIN institution.faculty_rule_version v ON v.institution_id = a.institution_id
   WHERE (SELECT institution.actor_reads_faculty_rules_as_student())
$$;
REVOKE ALL ON FUNCTION institution.student_faculty_rule_versions() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION institution.student_faculty_rule_versions() TO ductus_app;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA institution FROM ductus_identity;

-- migrate:down
-- Local only: staging and production migrate forward (docs/BACKEND.md 6).
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA institution TO ductus_identity;
SET LOCAL ROLE ductus_identity;

DROP FUNCTION institution.student_faculty_rule_versions();
DROP FUNCTION institution.actor_reads_faculty_rules_as_student();

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA institution FROM ductus_identity;
