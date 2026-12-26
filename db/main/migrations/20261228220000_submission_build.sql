-- migrate:up
-- R-189: the click that submits a work records which build of the application
-- took it, so that later one can say under which version a work was submitted.
--
-- evidence.submission_request, all null for a submission from before the record:
--   api_version        the version of the published API, app.build_api_version
--   build_commit       the commit of the release, app.build_commit; kept for the
--                      operator, whose status alone carries it, so no reader
--                      below gives it
--   components_sha256  the SHA-256 of the list of components the build was made
--                      from (pnpm-lock.yaml), app.build_components
-- A value that is not named, or not in its shape, is null, never the raw text;
-- the submission itself is never refused for it.
--
--   app.submission_builds_of      every submission of a work; for the readers below
--   app.my_submission_builds      the caller's own, admitted as
--                                 app.my_submission_print_versions
--   app.work_submission_builds    for a reader of the work, admitted as
--                                 app.work_submission_print_versions; no row while
--                                 the names of the assignment are hidden, because
--                                 the version tells the days of the submission
-- No existing function changes, there is no new table and nothing earlier is
-- rewritten. No time leaves the readers.

SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA evidence, app TO ductus_evidence;
SET LOCAL ROLE ductus_evidence;

-- NOT VALID: it holds for every new row, and every earlier row is null.
ALTER TABLE evidence.submission_request
  ADD COLUMN api_version text,
  ADD COLUMN build_commit text,
  ADD COLUMN components_sha256 text,
  ADD CONSTRAINT submission_request_api_version
    CHECK (api_version ~ '^[0-9]{1,6}\.[0-9]{1,6}\.[0-9]{1,6}$') NOT VALID,
  ADD CONSTRAINT submission_request_build_commit CHECK (build_commit ~ '^[0-9a-f]{7,40}$') NOT VALID,
  ADD CONSTRAINT submission_request_components_sha256 CHECK (components_sha256 ~ '^[0-9a-f]{64}$') NOT VALID;

CREATE FUNCTION evidence.pin_build() RETURNS trigger
LANGUAGE plpgsql SET search_path = ''
AS $$
BEGIN
  -- As evidence.pin_print_version: only the click itself, which runs as the owner.
  IF current_user <> 'ductus_evidence' THEN RETURN NEW; END IF;
  NEW.api_version := substring(current_setting('app.build_api_version', true)
                               FROM '^[0-9]{1,6}\.[0-9]{1,6}\.[0-9]{1,6}$');
  NEW.build_commit := substring(current_setting('app.build_commit', true) FROM '^[0-9a-f]{7,40}$');
  NEW.components_sha256 := substring(current_setting('app.build_components', true) FROM '^[0-9a-f]{64}$');
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION evidence.pin_build() FROM PUBLIC;
CREATE TRIGGER pin_build BEFORE INSERT ON evidence.submission_request
  FOR EACH ROW EXECUTE FUNCTION evidence.pin_build();

CREATE FUNCTION app.submission_builds_of(
  p_institution_id uuid, p_assignment_id uuid, p_principal_id uuid
) RETURNS TABLE (submission_id uuid, api_version text, components_sha256 text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT s.id, r.api_version, r.components_sha256
    FROM evidence.submission s
    JOIN evidence.submission_request r
      ON r.id = s.submission_request_id AND r.institution_id = s.institution_id
   WHERE s.institution_id = p_institution_id
     AND s.assignment_id = p_assignment_id
     AND s.principal_id = p_principal_id
$$;
REVOKE ALL ON FUNCTION app.submission_builds_of(uuid, uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.submission_builds_of(uuid, uuid, uuid) TO ductus_identity;

SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA evidence, app FROM ductus_evidence;
GRANT CREATE ON SCHEMA app TO ductus_identity;
SET LOCAL ROLE ductus_identity;

CREATE FUNCTION app.my_submission_builds(p_assignment_id uuid)
RETURNS TABLE (submission_id uuid, api_version text, components_sha256 text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_actor record;
BEGIN
  SELECT * INTO v_actor FROM app.current_actor();
  IF v_actor.user_id IS NULL OR v_actor.institution_id IS NULL THEN
    RAISE EXCEPTION 'not authenticated' USING ERRCODE = 'ZD401';
  END IF;
  IF institution.actor_assignment_role(p_assignment_id) IS DISTINCT FROM 'student' THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  RETURN QUERY
    SELECT b.* FROM app.submission_builds_of(v_actor.institution_id, p_assignment_id,
                      app.my_submission_principal(p_assignment_id)) b;
END
$$;
REVOKE ALL ON FUNCTION app.my_submission_builds(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.my_submission_builds(uuid) TO ductus_app;

-- No row: the caller may not read the work, nothing was submitted, or the names are hidden.
CREATE FUNCTION app.work_submission_builds(p_document_id text)
RETURNS TABLE (submission_id uuid, api_version text, components_sha256 text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_actor record;
  v_scope record;
BEGIN
  SELECT * INTO v_actor FROM app.current_actor();
  IF v_actor.user_id IS NULL OR v_actor.institution_id IS NULL THEN
    RAISE EXCEPTION 'not authenticated' USING ERRCODE = 'ZD401';
  END IF;
  SELECT * INTO v_scope FROM collaboration.document_scope(p_document_id);
  IF v_scope.assignment_id IS NULL
     OR audit.reader_role(v_scope.institution_id, v_scope.assignment_id, v_scope.principal_id) IS NULL
     OR collaboration.anonymous_grading_on(v_scope.assignment_id, v_scope.institution_id) THEN
    RETURN;
  END IF;
  RETURN QUERY
    SELECT b.* FROM app.submission_builds_of(
                      v_scope.institution_id, v_scope.assignment_id, v_scope.principal_id) b;
END
$$;
REVOKE ALL ON FUNCTION app.work_submission_builds(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.work_submission_builds(text) TO ductus_app;

SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_identity;

-- migrate:down
-- Local only; staging and production only go forward (docs/BACKEND.md §6).
SET LOCAL ROLE ductus_migrator;
SET LOCAL ROLE ductus_identity;
DROP FUNCTION app.work_submission_builds(text);
DROP FUNCTION app.my_submission_builds(uuid);
SET LOCAL ROLE ductus_migrator;
SET LOCAL ROLE ductus_evidence;
DROP FUNCTION app.submission_builds_of(uuid, uuid, uuid);
DROP TRIGGER pin_build ON evidence.submission_request;
DROP FUNCTION evidence.pin_build();
ALTER TABLE evidence.submission_request
  DROP COLUMN api_version, DROP COLUMN build_commit, DROP COLUMN components_sha256;
SET LOCAL ROLE ductus_migrator;
