-- migrate:up
-- ED-PAPIR-WORD-SRV (BLOK #2074 c.7869481152; approved by the orchestrator
-- 19. 12. 2026.): the DOCX and ODT export of a work takes the page shape of
-- the faculty's rules (margins, font, size, line spacing) from the Lekta
-- profile the work follows. The teacher and the student must get the same
-- file (PRODUCT §5 rule 5), so the profile is read by the work, not by the
-- caller's workspace:
--
--   app.work_export_format(text)   the Lekta profile the work follows, for
--                                  whoever may export it
--
-- Who may: the same check as app.read_work_export, collaboration.document_scope
-- and collaboration.actor_role (the student of the work, its teacher or
-- mentor; C-23). Any other caller, a malformed id and an unknown work get
-- outcome not_found and nothing else. The profile follows the student's choice
-- for the work (institution.work_rules_choice, SRV-PRAVILA-FAKULTETA): unit,
-- the default, the institution's lekta.profile; other, the chosen profile;
-- free, none. The teacher learns only the profile id the export uses, never
-- anything of the text. Nothing is written, so no audit.access_log row (the
-- text itself is read and logged by app.read_work_export). ZD401 no session.
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA app TO ductus_identity;
SET LOCAL ROLE ductus_identity;

CREATE FUNCTION app.work_export_format(p_document_id text)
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
REVOKE ALL ON FUNCTION app.work_export_format(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.work_export_format(text) TO ductus_app;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_identity;

-- migrate:down
-- Local only; staging and production only go forward (docs/BACKEND.md §6).
SET LOCAL ROLE ductus_migrator;
SET LOCAL ROLE ductus_identity;
DROP FUNCTION app.work_export_format(text);
SET LOCAL ROLE ductus_migrator;
