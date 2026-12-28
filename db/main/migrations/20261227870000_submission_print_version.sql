-- migrate:up
-- LEKTA-INACICA-ISPISA (DAN-1684; attack plan Ductus#2102): the click that
-- submits a work records which version of our printing of citations, notes,
-- bibliography and page setup it was made under, so that a later correction of
-- the printing changes no submitted work.
--
-- evidence.submission_request.print_version:
--   null   no version was named: a server from before this record. It knows
--          only version 1, and is read as 1.
--   1..    the version the server named in app.print_version.
--   0      something was named that is no version. Read as 0, never as 1: no
--          version is known, and nothing is printed under another one.
-- The submission itself is never refused for it.
--
--   app.submission_print_versions_of   every submission of a work, with the
--                                      version and whether it is the one that
--                                      holds; for the readers below
--   app.my_submission_print_versions   the caller's own, admitted as
--                                      app.my_submission_citation_styles
--   app.work_submission_print_versions for a reader of the work, admitted as
--                                      app.work_submission_citation_styles
--   app.work_export_print_version      of the submission an export follows,
--                                      admitted as app.work_export_rules; null
--                                      for everything else
--   app.worker_unknown_print_versions  how many submissions of a window were
--                                      recorded as 0; the worker's nightly
--                                      alarm, a number and nothing else
-- No existing function changes, there is no new table and nothing earlier is
-- rewritten. No time leaves the readers.

SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA evidence, app TO ductus_evidence;
SET LOCAL ROLE ductus_evidence;

-- NOT VALID: it holds for every new row, and every earlier row is null.
ALTER TABLE evidence.submission_request
  ADD COLUMN print_version integer,
  ADD CONSTRAINT submission_request_print_version CHECK (print_version >= 0) NOT VALID;

CREATE FUNCTION evidence.pin_print_version() RETURNS trigger
LANGUAGE plpgsql SET search_path = ''
AS $$
DECLARE
  v_named text := current_setting('app.print_version', true);
BEGIN
  -- As evidence.pin_format_rules: only the click itself, which runs as the owner.
  IF current_user <> 'ductus_evidence' THEN RETURN NEW; END IF;
  NEW.print_version := NULL;
  -- A connection another server used before has it empty: not named either.
  IF coalesce(v_named, '') = '' THEN RETURN NEW; END IF;
  IF v_named ~ '^[1-9][0-9]{0,5}$' THEN
    NEW.print_version := v_named::integer;
  ELSE
    NEW.print_version := 0;
    RAISE WARNING 'a submission was recorded without a known print version';
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION evidence.pin_print_version() FROM PUBLIC;
CREATE TRIGGER pin_print_version BEFORE INSERT ON evidence.submission_request
  FOR EACH ROW EXECUTE FUNCTION evidence.pin_print_version();

-- The one that holds is the one app.live_submission_rules names.
CREATE FUNCTION app.submission_print_versions_of(
  p_institution_id uuid, p_assignment_id uuid, p_principal_id uuid
) RETURNS TABLE (submission_id uuid, print_version integer, holds boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT s.id, coalesce(r.print_version, 1),
         s.id IS NOT DISTINCT FROM (
           SELECT l.id FROM evidence.submission l
            WHERE l.institution_id = p_institution_id
              AND l.assignment_id = p_assignment_id
              AND l.principal_id = p_principal_id
              AND NOT evidence.submission_withdrawn(l.id)
            ORDER BY l.requested_at DESC
            LIMIT 1)
    FROM evidence.submission s
    JOIN evidence.submission_request r
      ON r.id = s.submission_request_id AND r.institution_id = s.institution_id
   WHERE s.institution_id = p_institution_id
     AND s.assignment_id = p_assignment_id
     AND s.principal_id = p_principal_id
$$;
REVOKE ALL ON FUNCTION app.submission_print_versions_of(uuid, uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.submission_print_versions_of(uuid, uuid, uuid) TO ductus_identity;

CREATE FUNCTION app.worker_unknown_print_versions(p_from timestamptz, p_to timestamptz) RETURNS bigint
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT count(*) FROM evidence.submission_request r
   WHERE r.print_version = 0 AND r.requested_at >= p_from AND r.requested_at < p_to
$$;
REVOKE ALL ON FUNCTION app.worker_unknown_print_versions(timestamptz, timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.worker_unknown_print_versions(timestamptz, timestamptz) TO ductus_worker;

SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA evidence, app FROM ductus_evidence;
GRANT CREATE ON SCHEMA app TO ductus_identity;
SET LOCAL ROLE ductus_identity;

CREATE FUNCTION app.my_submission_print_versions(p_assignment_id uuid)
RETURNS TABLE (submission_id uuid, print_version integer, holds boolean)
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
    SELECT v.* FROM app.submission_print_versions_of(v_actor.institution_id, p_assignment_id,
                      app.my_submission_principal(p_assignment_id)) v;
END
$$;
REVOKE ALL ON FUNCTION app.my_submission_print_versions(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.my_submission_print_versions(uuid) TO ductus_app;

-- No row: the caller may not read the work, or nothing was submitted.
CREATE FUNCTION app.work_submission_print_versions(p_document_id text)
RETURNS TABLE (submission_id uuid, print_version integer, holds boolean)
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
     OR audit.reader_role(v_scope.institution_id, v_scope.assignment_id, v_scope.principal_id) IS NULL THEN
    RETURN;
  END IF;
  RETURN QUERY
    SELECT v.* FROM app.submission_print_versions_of(
                      v_scope.institution_id, v_scope.assignment_id, v_scope.principal_id) v;
END
$$;
REVOKE ALL ON FUNCTION app.work_submission_print_versions(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.work_submission_print_versions(text) TO ductus_app;

CREATE FUNCTION app.work_export_print_version(p_document_id text, p_submission_id uuid)
RETURNS integer
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_scope record;
BEGIN
  PERFORM institution.require_actor();
  SELECT * INTO v_scope FROM collaboration.document_scope(p_document_id);
  IF v_scope.institution_id IS NULL
     OR collaboration.actor_role(v_scope.institution_id, v_scope.assignment_id, v_scope.principal_id) IS NULL THEN
    RETURN NULL;
  END IF;
  RETURN (SELECT v.print_version
            FROM app.submission_print_versions_of(
                   v_scope.institution_id, v_scope.assignment_id, v_scope.principal_id) v
           WHERE v.submission_id = p_submission_id);
END
$$;
REVOKE ALL ON FUNCTION app.work_export_print_version(text, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.work_export_print_version(text, uuid) TO ductus_app;

SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_identity;

-- migrate:down
-- Local only; staging and production only go forward (docs/BACKEND.md §6).
SET LOCAL ROLE ductus_migrator;
SET LOCAL ROLE ductus_identity;
DROP FUNCTION app.work_export_print_version(text, uuid);
DROP FUNCTION app.work_submission_print_versions(text);
DROP FUNCTION app.my_submission_print_versions(uuid);
SET LOCAL ROLE ductus_migrator;
SET LOCAL ROLE ductus_evidence;
DROP FUNCTION app.worker_unknown_print_versions(timestamptz, timestamptz);
DROP FUNCTION app.submission_print_versions_of(uuid, uuid, uuid);
DROP TRIGGER pin_print_version ON evidence.submission_request;
DROP FUNCTION evidence.pin_print_version();
ALTER TABLE evidence.submission_request DROP COLUMN print_version;
SET LOCAL ROLE ductus_migrator;
