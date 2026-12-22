-- migrate:up

-- ARH-E5, step 1a: one place that says which citation style holds for an
-- assignment. The order is the assignment's template if it names a style, then
-- the institution's setting citation.style, then 'fpzg'. The answer is the
-- current one for everybody, for submitted works too, as before; keeping the
-- style of the moment of submission is a separate decision.
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA app, settings TO ductus_identity;
SET LOCAL ROLE ductus_identity;

-- 1. The institution's style. No row, or a value outside the catalogue, is
-- 'fpzg', the default of the catalogue.
CREATE FUNCTION settings.institution_citation_style(p_institution_id uuid) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT coalesce((
    SELECT v.value #>> '{}'
      FROM settings.value v
     WHERE v.level = 'institution' AND v.institution_id = p_institution_id AND v.key = 'citation.style'
       AND v.value #>> '{}' IN ('fpzg', 'apa', 'chicago', 'ieee', 'vancouver', 'fusnote')
  ), 'fpzg')
$$;
REVOKE ALL ON FUNCTION settings.institution_citation_style(uuid) FROM PUBLIC;

-- 2. The style of an assignment. Internal: the callers below check the
-- relation. A template adds its style in front of the institution's once it can
-- name one (step 1b; until then every version holds 'fpzg' by its CHECK and
-- nobody chose it), a course after that.
CREATE FUNCTION app.citation_style_of(p_institution_id uuid, p_assignment_id uuid) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT settings.institution_citation_style(p_institution_id)
$$;
REVOKE ALL ON FUNCTION app.citation_style_of(uuid, uuid) FROM PUBLIC;

-- 3. The student of the assignment (course or mentorship) reads its style;
-- anybody else's assignment is ZD403, as a missing one.
CREATE FUNCTION app.my_citation_style(p_assignment_id uuid) RETURNS text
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
  RETURN app.citation_style_of(v_actor.institution_id, p_assignment_id);
END
$$;
REVOKE ALL ON FUNCTION app.my_citation_style(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.my_citation_style(uuid) TO ductus_app;

-- 4. The teacher or mentor of a work reads the same style, by the same relation
-- as every read of a work (audit.reader_role). Null for any other document, so
-- a foreign one looks like a missing one. Only the style's name is returned, so
-- an assignment graded anonymously gives nothing away.
CREATE FUNCTION app.work_citation_style(p_document_id text) RETURNS text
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
    RETURN NULL;
  END IF;
  RETURN app.citation_style_of(v_scope.institution_id, v_scope.assignment_id);
END
$$;
REVOKE ALL ON FUNCTION app.work_citation_style(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.work_citation_style(text) TO ductus_app;

SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app, settings FROM ductus_identity;

-- migrate:down
-- Local only; staging and production only go forward (docs/BACKEND.md §6).
SET LOCAL ROLE ductus_identity;
DROP FUNCTION app.work_citation_style(text);
DROP FUNCTION app.my_citation_style(uuid);
DROP FUNCTION app.citation_style_of(uuid, uuid);
DROP FUNCTION settings.institution_citation_style(uuid);
RESET ROLE;
