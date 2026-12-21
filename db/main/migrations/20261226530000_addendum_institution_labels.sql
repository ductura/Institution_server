-- migrate:up
-- addendum_institution_labels (ARH-D3, D-301): the open proposals of the
-- legal addendum come from the legal database, which knows an institution
-- only by its id. Whoever decides, finally, must see which institution it is.
-- This function gives the short name and the display name of the institutions
-- asked for, to the same two callers who may decide: the application
-- administrator and the operator with a confirmed session. It changes nothing.
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA app TO ductus_identity;
SET LOCAL ROLE ductus_identity;

-- VOLATILE because app.operator_session_state() is. An id with no institution
-- has no row; an institution with no display name has NULL.
CREATE FUNCTION app.addendum_institution_labels(p_ids uuid[])
  RETURNS TABLE (institution_id uuid, slug text, display_name text)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF (SELECT a.user_id FROM app.current_actor() a) IS NULL THEN
    RAISE EXCEPTION 'not authenticated' USING ERRCODE = 'ZD401';
  END IF;
  IF identity.app_admin_actor() IS NULL
     AND app.operator_session_state() IS DISTINCT FROM 'confirmed' THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  IF p_ids IS NULL OR pg_catalog.cardinality(p_ids) > 100 THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  RETURN QUERY
    SELECT i.id, i.slug, s.display_name
    FROM identity.institution i
    LEFT JOIN institution.institution_settings s ON s.institution_id = i.id
    WHERE i.id = ANY (p_ids);
END
$$;
REVOKE ALL ON FUNCTION app.addendum_institution_labels(uuid[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.addendum_institution_labels(uuid[]) TO ductus_app;

SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_identity;

-- migrate:down
-- Local only; deployed databases migrate forward.
SET LOCAL ROLE ductus_identity;
DROP FUNCTION app.addendum_institution_labels(uuid[]);
SET LOCAL ROLE ductus_migrator;
