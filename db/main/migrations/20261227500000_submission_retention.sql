-- RITAM-ROK-SRV, part C2 (attack plan Ductus#2084 §6 and §9; NN 105/2020 čl. 9. st. 4): the retention
-- rule of a work is bound to it at the student's click on submission.
--
--   evidence.submission_request_retention   the rule in force at the click, one row per request:
--                                           copied whole and never changed. No row: nothing was set
--                                           at the click, the work stays "not set"
--   app.assignment_retention_rule           the rule for a version of an assignment: of the faculty
--                                           that runs its course, or for a mentorship of the
--                                           institution's one faculty, and of the type of work of
--                                           that version. Called only by the evidence role
--
-- The trigger reads the rule in one statement of the click's own transaction, so a change made at the
-- same time gives the whole old or the whole new rule. Later changes of the rule, of the faculty or of
-- the assignment reach only new clicks. A click that is refused or repeated writes no request, and
-- so binds nothing. Requests made before this migration stay without a rule.
--
-- institution.is_retention_rule also refuses every space but the ordinary one in the name and the mark
-- of a list, so that one list is not written in two forms that look the same (review of part C1).
--
-- app.institution_exit_sources() gains the table. Nobody reads it yet otherwise (the next part).
-- migrate:up
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA institution, app TO ductus_identity;
GRANT CREATE ON SCHEMA evidence TO ductus_evidence;
SET LOCAL ROLE ductus_identity;

CREATE OR REPLACE FUNCTION institution.is_retention_rule(
  p_kind text, p_years integer, p_starts text, p_list_name text, p_list_mark text
) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = ''
AS $$
  SELECT coalesce(
    CASE WHEN p_kind = 'years' THEN p_years BETWEEN 1 AND 100 AND p_starts IN ('created', 'closed', 'not_stated')
         ELSE p_kind IN ('permanent', 'until_graduation', 'until_academic_year_end')
              AND p_years IS NULL AND p_starts IS NULL END
    AND institution.is_plain_label(p_list_name) AND p_list_name !~ '[<>]' AND p_list_name = btrim(p_list_name)
    AND (p_list_mark IS NULL OR (institution.is_plain_label(p_list_mark) AND length(p_list_mark) <= 50
                                 AND p_list_mark !~ '[<>]' AND p_list_mark = btrim(p_list_mark)))
    AND concat(p_list_name, p_list_mark) !~ '[\x00A0\x1680\x2000-\x200A\x202F\x205F\x3000]', false)
$$;

CREATE FUNCTION app.assignment_retention_rule(p_assignment_id uuid, p_version integer)
RETURNS TABLE (unit_id text, work_type text, kind text, years integer, starts text, list_name text, list_mark text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT r.unit_id, r.work_type, r.kind, r.years, r.starts, r.list_name, r.list_mark
    FROM institution.assignment a
    JOIN institution.assignment_version v ON v.assignment_id = a.id AND v.version_no = p_version
    JOIN institution.retention_rule r ON r.institution_id = a.institution_id AND r.work_type = v.work_type
   WHERE a.id = p_assignment_id
     AND r.unit_id IS NOT DISTINCT FROM CASE
       WHEN a.course_id IS NOT NULL THEN (SELECT c.unit_id FROM institution.course c WHERE c.id = a.course_id)
       ELSE (SELECT u.id FROM identity.institution i
               JOIN institution.faculty_unit u ON u.home_org = i.aai_home_org AND NOT u.shares_home_org
              WHERE i.id = a.institution_id)
     END
$$;
REVOKE ALL ON FUNCTION app.assignment_retention_rule(uuid, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.assignment_retention_rule(uuid, integer) TO ductus_evidence;

DO $$
DECLARE
  v_def text := pg_catalog.pg_get_functiondef('app.institution_exit_sources()'::regprocedure);
  v_line text := '    (''evidence.submission_request_message'', 16, ''{}''::text[]),' || E'\n';
BEGIN
  IF pg_catalog.length(v_def) - pg_catalog.length(pg_catalog.replace(v_def, v_line, '')) <> pg_catalog.length(v_line) THEN
    RAISE EXCEPTION 'RITAM-ROK-SRV: institution_exit_sources does not contain the expected line once: %', v_line;
  END IF;
  EXECUTE pg_catalog.replace(v_def, v_line,
    v_line || '    (''evidence.submission_request_retention'', 16, ''{}''::text[]),' || E'\n');
END
$$;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
SET LOCAL ROLE ductus_evidence;

-- The columns are those of institution.retention_rule, which alone says what a rule may be.
CREATE TABLE evidence.submission_request_retention (
  request_id uuid PRIMARY KEY,
  institution_id uuid NOT NULL,
  -- The principal of the request (for a team's document its holder).
  principal_id uuid NOT NULL,
  unit_id text,
  work_type text NOT NULL,
  kind text NOT NULL,
  years integer,
  starts text,
  list_name text NOT NULL,
  list_mark text,
  FOREIGN KEY (request_id, institution_id, principal_id)
    REFERENCES evidence.submission_request (id, institution_id, principal_id)
);
ALTER TABLE evidence.submission_request_retention ENABLE ROW LEVEL SECURITY;
ALTER TABLE evidence.submission_request_retention FORCE ROW LEVEL SECURITY;
CREATE POLICY evidence_submission_request_retention_owner ON evidence.submission_request_retention
  TO ductus_evidence USING (true) WITH CHECK (true);
REVOKE ALL ON evidence.submission_request_retention FROM PUBLIC, ductus_app;
CREATE TRIGGER submission_request_retention_append_only
  BEFORE UPDATE OR DELETE ON evidence.submission_request_retention
  FOR EACH ROW EXECUTE FUNCTION evidence.reject_append_only_change();
CREATE TRIGGER submission_request_retention_no_truncate
  BEFORE TRUNCATE ON evidence.submission_request_retention
  FOR EACH STATEMENT EXECUTE FUNCTION evidence.reject_append_only_change();

CREATE FUNCTION evidence.bind_retention() RETURNS trigger
LANGUAGE plpgsql SET search_path = ''
AS $$
BEGIN
  INSERT INTO evidence.submission_request_retention (request_id, institution_id, principal_id, unit_id, work_type, kind,
                                                     years, starts, list_name, list_mark)
  SELECT NEW.id, NEW.institution_id, NEW.principal_id, r.unit_id, r.work_type, r.kind, r.years, r.starts, r.list_name,
         r.list_mark
    FROM app.assignment_retention_rule(NEW.assignment_id, NEW.assignment_version) r;
  RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION evidence.bind_retention() FROM PUBLIC;
CREATE TRIGGER bind_retention AFTER INSERT ON evidence.submission_request
  FOR EACH ROW EXECUTE FUNCTION evidence.bind_retention();

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA institution, app FROM ductus_identity;
REVOKE CREATE ON SCHEMA evidence FROM ductus_evidence;
RESET ROLE;

-- migrate:down
-- Local only; staging and production only go forward (Ductus docs/BACKEND.md §6).
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA institution, app TO ductus_identity;
SET LOCAL ROLE ductus_evidence;
DROP TRIGGER bind_retention ON evidence.submission_request;
DROP FUNCTION evidence.bind_retention();
DROP TABLE evidence.submission_request_retention;
RESET ROLE;
SET LOCAL ROLE ductus_migrator;
SET LOCAL ROLE ductus_identity;
DO $$
BEGIN
  EXECUTE pg_catalog.replace(pg_catalog.pg_get_functiondef('app.institution_exit_sources()'::regprocedure),
    '    (''evidence.submission_request_retention'', 16, ''{}''::text[]),' || E'\n', '');
END
$$;
DROP FUNCTION app.assignment_retention_rule(uuid, integer);
CREATE OR REPLACE FUNCTION institution.is_retention_rule(
  p_kind text, p_years integer, p_starts text, p_list_name text, p_list_mark text
) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = ''
AS $$
  SELECT coalesce(
    CASE WHEN p_kind = 'years' THEN p_years BETWEEN 1 AND 100 AND p_starts IN ('created', 'closed', 'not_stated')
         ELSE p_kind IN ('permanent', 'until_graduation', 'until_academic_year_end')
              AND p_years IS NULL AND p_starts IS NULL END
    AND institution.is_plain_label(p_list_name) AND p_list_name !~ '[<>]' AND p_list_name = btrim(p_list_name)
    AND (p_list_mark IS NULL OR (institution.is_plain_label(p_list_mark) AND length(p_list_mark) <= 50
                                 AND p_list_mark !~ '[<>]' AND p_list_mark = btrim(p_list_mark))), false)
$$;
RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA institution, app FROM ductus_identity;
RESET ROLE;
