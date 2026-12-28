-- migrate:up
-- The private appearance document belongs to the account, across its roles.
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA identity TO ductus_identity;
SET LOCAL ROLE ductus_identity;

CREATE TABLE identity.user_appearance (
  user_id uuid PRIMARY KEY,
  institution_id uuid NOT NULL,
  revision integer NOT NULL CHECK (revision > 0),
  data text NOT NULL CHECK (octet_length(data) BETWEEN 1 AND 524288),
  FOREIGN KEY (user_id, institution_id) REFERENCES identity.user_account (id, institution_id)
);

ALTER TABLE identity.user_appearance ENABLE ROW LEVEL SECURITY;
ALTER TABLE identity.user_appearance FORCE ROW LEVEL SECURITY;
CREATE POLICY user_appearance_session_owner ON identity.user_appearance TO ductus_identity
  USING (user_id = (SELECT app.current_user_id()) AND institution_id = (SELECT app.current_institution_id()))
  WITH CHECK (user_id = (SELECT app.current_user_id()) AND institution_id = (SELECT app.current_institution_id()));
REVOKE ALL ON identity.user_appearance FROM PUBLIC, ductus_app;

CREATE FUNCTION identity.my_appearance() RETURNS TABLE(revision integer, data text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_user uuid;
BEGIN
  SELECT a.user_id INTO v_user FROM app.current_actor() a;
  IF v_user IS NULL THEN
    RAISE EXCEPTION 'not authenticated' USING ERRCODE = 'ZD401';
  END IF;
  RETURN QUERY SELECT p.revision, p.data FROM identity.user_appearance p WHERE p.user_id = v_user;
  IF NOT FOUND THEN
    RETURN QUERY SELECT 0, ''::text;
  END IF;
END
$$;

CREATE FUNCTION identity.set_my_appearance(p_revision integer, p_data text)
RETURNS TABLE(revision integer, data text)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_user uuid;
  v_institution uuid;
BEGIN
  -- Serialize against logout before resolving the live actor again.
  PERFORM 1 FROM identity.session s WHERE s.token_hash = app.session_key() FOR SHARE;
  SELECT a.user_id, a.institution_id INTO v_user, v_institution FROM app.current_actor() a;
  IF v_user IS NULL OR v_institution IS NULL THEN
    RAISE EXCEPTION 'not authenticated' USING ERRCODE = 'ZD401';
  END IF;
  IF p_revision IS NULL OR p_revision NOT BETWEEN 0 AND 2147483646
     OR p_data IS NULL OR pg_catalog.octet_length(p_data) NOT BETWEEN 1 AND 524288 THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  IF p_data IS NOT JSON OBJECT THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  IF (p_data::json -> 'version')::jsonb IS DISTINCT FROM '1'::jsonb THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;

  -- Two first writes cannot both succeed. Later writes check the revision
  -- in the UPDATE predicate, including after any wait for a concurrent writer.
  IF p_revision = 0 THEN
    RETURN QUERY
      INSERT INTO identity.user_appearance AS p (user_id, institution_id, revision, data)
      VALUES (v_user, v_institution, 1, p_data)
      ON CONFLICT (user_id) DO NOTHING
      RETURNING p.revision, p.data;
  ELSE
    RETURN QUERY
      UPDATE identity.user_appearance AS p SET revision = p.revision + 1, data = p_data
      WHERE p.user_id = v_user AND p.revision = p_revision
      RETURNING p.revision, p.data;
  END IF;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'revision conflict' USING ERRCODE = 'ZD409';
  END IF;
END
$$;

REVOKE ALL ON FUNCTION identity.my_appearance(), identity.set_my_appearance(integer, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION identity.my_appearance(), identity.set_my_appearance(integer, text) TO ductus_app;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA identity FROM ductus_identity;

-- migrate:down
GRANT CREATE ON SCHEMA identity TO ductus_identity;
SET LOCAL ROLE ductus_identity;
DROP FUNCTION identity.set_my_appearance(integer, text);
DROP FUNCTION identity.my_appearance();
DROP TABLE identity.user_appearance;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA identity FROM ductus_identity;
