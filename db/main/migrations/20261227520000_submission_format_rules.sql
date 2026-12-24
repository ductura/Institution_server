-- migrate:up
-- LEKTA-PRAVILA-PRI-PREDAJI (DAN-1671; attack plan Ductus#2082; Daniel's
-- decision, Ductus#2077, 2026-12-24): a submitted work keeps the formatting
-- rules that held when it was submitted, as it keeps its citation style
-- (D-332). A work in progress follows the current rules; a withdrawn or
-- returned submission no longer holds, so its work follows them too, until the
-- next submission, which keeps its own.
--
-- The rules are three things: the student's choice for the work, the
-- institution's lekta.profile and the Lekta release the server serves. The
-- choice has no history and the database does not know the release, so the
-- click that asks to submit records the profile the three lead to and the
-- release, on the request itself, which never changes. The server names its
-- release in app.lekta_release for that transaction; it keeps the rules of
-- every release it served (server/domain/lekta/history.json).
--
-- The moment is the click (evidence.submission_request), not the later record
-- of the submission; a repeated click writes no request, so it changes nothing.
--
--   evidence.submission_request.lekta_release     the commit of the release;
--                       null: the server named none. Only a server from before
--                       this migration does that, and it served one release,
--                       the first, which the reader takes.
--   evidence.submission_request.rules_profile_id  the profile then; null: none
--   evidence.submission_request.rules_source  click: recorded by the click;
--                       history, found: 20261227530000, for earlier ones
--   app.work_rules_profile   the profile a work follows now; called by the
--                            trigger only
--   app.live_submission_rules  what the live submission recorded; called by
--                            the two readers only
--   app.work_submitted_rules  for whoever may export the work, admitted as
--                            app.work_export_format admits them
--   app.my_submitted_rules   for the student of the assignment, of a team's
--                            work the same as for its holder
--
-- Both readers answer no row when there is no live submission, and the same
-- to anybody without the relation; ZD401 without a session. A submission is
-- never refused because of its formatting rules. No existing function changes:
-- the server before this migration keeps working on the new schema.

SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA app TO ductus_identity;
SET LOCAL ROLE ductus_identity;

-- The same order as app.work_export_format (20261226130000).
CREATE FUNCTION app.work_rules_profile(p_institution_id uuid, p_assignment_id uuid, p_principal_id uuid)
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
REVOKE ALL ON FUNCTION app.work_rules_profile(uuid, uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.work_rules_profile(uuid, uuid, uuid) TO ductus_evidence;

SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_identity;
GRANT CREATE ON SCHEMA evidence, app TO ductus_evidence;
SET LOCAL ROLE ductus_evidence;

-- NOT VALID: they hold for every new row at once; 20261227530000 checks the
-- earlier rows without blocking a submission.
ALTER TABLE evidence.submission_request
  ADD COLUMN lekta_release text,
  ADD COLUMN rules_profile_id text,
  ADD COLUMN rules_source text,
  ADD CONSTRAINT submission_request_lekta_release CHECK (lekta_release ~ '^[0-9a-f]{12}$') NOT VALID,
  ADD CONSTRAINT submission_request_rules_source CHECK (rules_source IN ('click', 'history', 'found')) NOT VALID;

CREATE FUNCTION evidence.pin_format_rules() RETURNS trigger
LANGUAGE plpgsql SET search_path = ''
AS $$
BEGIN
  -- As declaration.pin_request: only the click itself, which runs as the owner.
  IF current_user <> 'ductus_evidence' THEN RETURN NEW; END IF;
  NEW.lekta_release := substring(current_setting('app.lekta_release', true) FROM '^[0-9a-f]{12}$');
  -- One statement reads the choice and the setting, so a change of either at
  -- the same moment is recorded whole or not at all.
  NEW.rules_profile_id := app.work_rules_profile(NEW.institution_id, NEW.assignment_id, NEW.principal_id);
  NEW.rules_source := 'click';
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION evidence.pin_format_rules() FROM PUBLIC;
CREATE TRIGGER pin_format_rules BEFORE INSERT ON evidence.submission_request
  FOR EACH ROW EXECUTE FUNCTION evidence.pin_format_rules();

CREATE FUNCTION app.live_submission_rules(p_institution_id uuid, p_assignment_id uuid, p_principal_id uuid)
RETURNS TABLE (lekta_release text, profile_id text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT r.lekta_release, r.rules_profile_id
    FROM evidence.submission s
    JOIN evidence.submission_request r
      ON r.id = s.submission_request_id AND r.institution_id = s.institution_id
   WHERE s.institution_id = p_institution_id
     AND s.assignment_id = p_assignment_id
     AND s.principal_id = p_principal_id
     AND NOT evidence.submission_withdrawn(s.id)
   ORDER BY s.requested_at DESC
   LIMIT 1
$$;
REVOKE ALL ON FUNCTION app.live_submission_rules(uuid, uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.live_submission_rules(uuid, uuid, uuid) TO ductus_identity;

SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA evidence, app FROM ductus_evidence;
GRANT CREATE ON SCHEMA app TO ductus_identity;
SET LOCAL ROLE ductus_identity;

CREATE FUNCTION app.work_submitted_rules(p_document_id text)
RETURNS TABLE (lekta_release text, profile_id text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_scope record;
BEGIN
  PERFORM institution.require_actor();
  SELECT * INTO v_scope FROM collaboration.document_scope(p_document_id);
  IF v_scope.institution_id IS NULL
     OR collaboration.actor_role(v_scope.institution_id, v_scope.assignment_id, v_scope.principal_id) IS NULL THEN
    RETURN;
  END IF;
  RETURN QUERY
    SELECT r.* FROM app.live_submission_rules(v_scope.institution_id, v_scope.assignment_id, v_scope.principal_id) r;
END
$$;
REVOKE ALL ON FUNCTION app.work_submitted_rules(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.work_submitted_rules(text) TO ductus_app;

CREATE FUNCTION app.my_submitted_rules(p_assignment_id uuid)
RETURNS TABLE (lekta_release text, profile_id text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_actor record;
BEGIN
  SELECT * INTO v_actor FROM institution.require_actor();
  IF institution.actor_assignment_role(p_assignment_id) IS DISTINCT FROM 'student' THEN
    RETURN;
  END IF;
  RETURN QUERY
    SELECT r.* FROM app.live_submission_rules(v_actor.institution_id, p_assignment_id,
                                              app.my_submission_principal(p_assignment_id)) r;
END
$$;
REVOKE ALL ON FUNCTION app.my_submitted_rules(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.my_submitted_rules(uuid) TO ductus_app;

SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_identity;

-- migrate:down
-- Local only; staging and production only go forward (docs/BACKEND.md §6).
SET LOCAL ROLE ductus_migrator;
SET LOCAL ROLE ductus_identity;
DROP FUNCTION app.my_submitted_rules(uuid);
DROP FUNCTION app.work_submitted_rules(text);
SET LOCAL ROLE ductus_migrator;
SET LOCAL ROLE ductus_evidence;
DROP FUNCTION app.live_submission_rules(uuid, uuid, uuid);
DROP TRIGGER pin_format_rules ON evidence.submission_request;
DROP FUNCTION evidence.pin_format_rules();
ALTER TABLE evidence.submission_request DROP COLUMN lekta_release, DROP COLUMN rules_profile_id, DROP COLUMN rules_source;
SET LOCAL ROLE ductus_migrator;
SET LOCAL ROLE ductus_identity;
DROP FUNCTION app.work_rules_profile(uuid, uuid, uuid);
SET LOCAL ROLE ductus_migrator;
