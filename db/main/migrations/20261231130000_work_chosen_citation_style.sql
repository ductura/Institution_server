-- migrate:up

-- FAK-4-SRV: the citation style of a work comes from its faculty by itself.
-- The server finds it in the Lekta catalogue it carries; the database answers
-- only what somebody chose before that: the style of the assignment's template,
-- then the one of the institution's setting, at the moment of the submission
-- the work follows, or now. NULL: nobody chose one. The existing functions
-- answer 'fpzg' for that and stay as they are, with the routes that read them.
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA app, settings TO ductus_identity;
SET LOCAL ROLE ductus_identity;

-- 1. As settings.institution_citation_style(uuid, timestamptz) of
-- 20261227380700, with NULL where that one falls back to 'fpzg'. A setting that
-- was removed is chosen by nobody from then on.
CREATE FUNCTION settings.institution_chosen_citation_style(p_institution_id uuid, p_at timestamptz) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  WITH history AS (
    SELECT c.id, c.old_value, c.new_value, c.changed_at
      FROM settings.change c
     WHERE c.level = 'institution' AND c.institution_id = p_institution_id AND c.key = 'citation.style'
  ), stored AS (
    SELECT v.value, v.updated_at
      FROM settings.value v
     WHERE v.level = 'institution' AND v.institution_id = p_institution_id AND v.key = 'citation.style'
  ), chosen AS (
    SELECT CASE
      WHEN p_at IS NULL THEN (SELECT s.value FROM stored s)
      WHEN EXISTS (SELECT 1 FROM history h WHERE h.changed_at <= p_at) THEN
        (SELECT h.new_value FROM history h WHERE h.changed_at <= p_at ORDER BY h.id DESC LIMIT 1)
      WHEN EXISTS (SELECT 1 FROM history h) THEN
        (SELECT h.old_value FROM history h ORDER BY h.id LIMIT 1)
      ELSE (SELECT s.value FROM stored s WHERE s.updated_at <= p_at)
    END #>> '{}' AS style
  )
  SELECT c.style FROM chosen c
   WHERE c.style IN ('fpzg', 'apa', 'chicago', 'ieee', 'vancouver', 'fusnote')
$$;
REVOKE ALL ON FUNCTION settings.institution_chosen_citation_style(uuid, timestamptz) FROM PUBLIC;

-- 2. The chosen style of one work, for whoever may export it: the student and
-- the teacher or mentor get the same answer. p_submission_id: the submission
-- the work follows (app.work_export_rules), NULL for a work that follows none.
-- not_found: another's or an unknown work, or a submission of another work.
CREATE FUNCTION app.work_chosen_citation_style(p_document_id text, p_submission_id uuid)
RETURNS TABLE (outcome text, citation_style text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_scope record;
  v_at timestamptz;
BEGIN
  PERFORM institution.require_actor();
  IF p_document_id IS NULL OR length(p_document_id) NOT BETWEEN 1 AND 256
     OR p_document_id ~ '[[:cntrl:]]' OR p_document_id <> pg_catalog.btrim(p_document_id) THEN
    RETURN QUERY SELECT 'not_found'::text, NULL::text;
    RETURN;
  END IF;
  SELECT * INTO v_scope FROM collaboration.document_scope(p_document_id);
  IF v_scope.institution_id IS NULL
     OR collaboration.actor_role(v_scope.institution_id, v_scope.assignment_id, v_scope.principal_id) IS NULL THEN
    RETURN QUERY SELECT 'not_found'::text, NULL::text;
    RETURN;
  END IF;
  IF p_submission_id IS NOT NULL THEN
    SELECT m.requested_at INTO v_at
      FROM app.submission_moments(v_scope.institution_id, v_scope.assignment_id, v_scope.principal_id) m
     WHERE m.submission_id = p_submission_id;
    IF v_at IS NULL THEN
      RETURN QUERY SELECT 'not_found'::text, NULL::text;
      RETURN;
    END IF;
  END IF;
  RETURN QUERY SELECT 'found'::text, coalesce(
    institution.assignment_template_style(v_scope.institution_id, v_scope.assignment_id, v_at),
    settings.institution_chosen_citation_style(v_scope.institution_id, v_at));
END
$$;
REVOKE ALL ON FUNCTION app.work_chosen_citation_style(text, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.work_chosen_citation_style(text, uuid) TO ductus_app;

SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app, settings FROM ductus_identity;
RESET ROLE;

-- migrate:down
-- Local only; staging and production only go forward (docs/BACKEND.md §6).
SET LOCAL ROLE ductus_identity;
DROP FUNCTION app.work_chosen_citation_style(text, uuid);
DROP FUNCTION settings.institution_chosen_citation_style(uuid, timestamptz);
RESET ROLE;
