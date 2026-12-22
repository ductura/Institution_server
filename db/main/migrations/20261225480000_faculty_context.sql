-- migrate:up
-- IDE-F1-SRV-USTANOVE-TABLICA (Daniel 17. 12. 2026., Ductus#2074
-- c.7807481355, step 1): the faculty context of the application. One table
-- maps the scope of a home institution, as AAI@EduHr releases it in
-- eduPersonScopedAffiliation (identity.session.home_scope, 384), to the
-- university, its constituent faculty and the Lekta profile of that faculty.
-- Nothing of the mapping is in code: the rows come from the seed (local and
-- staging, db/main/local/demo-fsb.sql) or from the operator and the
-- administrator of the institution.
--
--   institution.faculty_context          one row per scope of an institution:
--                                        the scope, the university, the
--                                        faculty, the Lekta profile id (a
--                                        profile of Lekta's
--                                        verified-profiles-index, as the
--                                        packages of server/domain/lekta name
--                                        it), the version of the Lekta package
--                                        the profile was taken from, whether
--                                        the profile is confirmed, and the
--                                        version of the row (1, then +1 on
--                                        every change)
--   app.put_faculty_context(...)         a confirmed administrator of the
--                                        caller's own institution adds or
--                                        changes one row, at the version of
--                                        the row it saw (0 for a new scope)
--   institution.operator_put_faculty_context(slug, request, ...)
--                                        the platform operator and the seed,
--                                        as institution.operator_put_institution_branding:
--                                        SECURITY INVOKER and no grant, so
--                                        only the operator's own session runs it
--
-- Reading: everyone with a live session of the institution reads the rows of
-- that institution through RLS (a student, a teacher and an administrator
-- alike); a session of another institution and no session read nothing. The
-- source asks for "everyone signed in"; a signed-in user is always signed in
-- to one institution, and the rows of another one are not shown (C-23).
--
-- The institution always comes from the session; no function here takes an
-- institution id (033, U1): the operator names it by its slug. The table
-- checks every value, so a direct write by the owner cannot store what the
-- RPCs refuse. The Lekta profile id has the slug shape of the catalogue; that
-- it is a profile of the catalogue (LEKTA_PROFILE_IDS) is the server's check,
-- as for work_rules_choice. A write with the same values as the stored row
-- changes nothing and keeps its version, so a seed run twice leaves the row
-- as it was. Errors carry no input: ZD401 no live session, ZD403 not an
-- administrator, ZD404 unknown institution (operator only), ZD409 not the
-- version of the row the caller saw, ZD422 invalid input.
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA institution TO ductus_identity;
GRANT CREATE ON SCHEMA app TO ductus_identity;
SET LOCAL ROLE ductus_identity;

CREATE TABLE institution.faculty_context (
  institution_id uuid NOT NULL REFERENCES identity.institution (id),
  -- The spelling of identity.session.home_scope (20261223950000).
  home_scope text NOT NULL CHECK (
    char_length(home_scope) <= 253
    AND home_scope ~ '^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$'
  ),
  university_name text NOT NULL
    CHECK (institution.is_plain_label(university_name) AND university_name = btrim(university_name)),
  faculty_name text NOT NULL
    CHECK (institution.is_plain_label(faculty_name) AND faculty_name = btrim(faculty_name)),
  -- The slug shape of a Lekta profile id (work_rules_choice, 20261223200000).
  lekta_profile_id text NOT NULL
    CHECK (char_length(lekta_profile_id) <= 120 AND lekta_profile_id ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  -- The packageVersion of the Lekta package (server/domain/lekta/package.ts).
  lekta_profile_version text NOT NULL
    CHECK (char_length(lekta_profile_version) <= 32 AND lekta_profile_version ~ '^[0-9]+\.[0-9]+\.[0-9]+$'),
  profile_confirmed boolean NOT NULL,
  version integer NOT NULL CHECK (version >= 1),
  updated_at timestamptz NOT NULL DEFAULT now(),
  -- The administrator who wrote the row; null when the operator did, who is
  -- not a user of the institution, and then the request reference names it.
  updated_by uuid,
  operator_request_ref text
    CHECK (operator_request_ref IS NULL OR (operator_request_ref = btrim(operator_request_ref)
           AND char_length(operator_request_ref) BETWEEN 1 AND 200 AND operator_request_ref !~ '[[:cntrl:]]')),
  PRIMARY KEY (institution_id, home_scope),
  FOREIGN KEY (updated_by, institution_id) REFERENCES identity.user_account (id, institution_id),
  CHECK ((updated_by IS NULL) <> (operator_request_ref IS NULL))
);
CREATE INDEX faculty_context_updated_by_idx ON institution.faculty_context (updated_by, institution_id);

ALTER TABLE institution.faculty_context ENABLE ROW LEVEL SECURITY;
ALTER TABLE institution.faculty_context FORCE ROW LEVEL SECURITY;
CREATE POLICY faculty_context_owner ON institution.faculty_context TO ductus_identity USING (true) WITH CHECK (true);
-- Everyone with a live session of the institution reads its rows; no session
-- reads nothing.
CREATE POLICY faculty_context_read ON institution.faculty_context FOR SELECT TO ductus_app
  USING (institution_id = (SELECT app.current_institution_id()));
GRANT SELECT ON institution.faculty_context TO ductus_app;

-- The one write of both RPCs, for an institution the caller has already
-- resolved: the version of the row after the write. p_expected_version is
-- the version the writer saw (0 for a scope without a row) or NULL for the
-- operator, who acts on an order and does not compare. The row of the scope
-- is locked first, so two writers of one scope wait for each other and
-- versions never skip or repeat; a new scope written twice at once is
-- refused by the key and reported as ZD409. Not callable by any role.
CREATE FUNCTION institution.write_faculty_context(
  p_target uuid, p_expected_version integer, p_home_scope text, p_university_name text,
  p_faculty_name text, p_lekta_profile_id text, p_lekta_profile_version text,
  p_profile_confirmed boolean, p_updated_by uuid, p_request_ref text)
RETURNS integer
LANGUAGE plpgsql VOLATILE SET search_path = ''
AS $$
DECLARE
  v_row institution.faculty_context;
BEGIN
  IF p_home_scope IS NULL OR p_expected_version < 0 THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  SELECT * INTO v_row FROM institution.faculty_context c
   WHERE c.institution_id = p_target AND c.home_scope = p_home_scope FOR UPDATE;
  IF p_expected_version IS NOT NULL AND coalesce(v_row.version, 0) <> p_expected_version THEN
    RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
  END IF;
  IF v_row.version IS NOT NULL
     AND v_row.university_name IS NOT DISTINCT FROM p_university_name
     AND v_row.faculty_name IS NOT DISTINCT FROM p_faculty_name
     AND v_row.lekta_profile_id IS NOT DISTINCT FROM p_lekta_profile_id
     AND v_row.lekta_profile_version IS NOT DISTINCT FROM p_lekta_profile_version
     AND v_row.profile_confirmed IS NOT DISTINCT FROM p_profile_confirmed THEN
    RETURN v_row.version;
  END IF;
  BEGIN
    IF v_row.version IS NULL THEN
      INSERT INTO institution.faculty_context
        (institution_id, home_scope, university_name, faculty_name, lekta_profile_id,
         lekta_profile_version, profile_confirmed, version, updated_at, updated_by, operator_request_ref)
      VALUES (p_target, p_home_scope, p_university_name, p_faculty_name, p_lekta_profile_id,
              p_lekta_profile_version, p_profile_confirmed, 1, pg_catalog.clock_timestamp(),
              p_updated_by, p_request_ref);
      RETURN 1;
    END IF;
    UPDATE institution.faculty_context c SET
      university_name = p_university_name, faculty_name = p_faculty_name,
      lekta_profile_id = p_lekta_profile_id, lekta_profile_version = p_lekta_profile_version,
      profile_confirmed = p_profile_confirmed, version = c.version + 1,
      updated_at = pg_catalog.clock_timestamp(), updated_by = p_updated_by,
      operator_request_ref = p_request_ref
     WHERE c.institution_id = p_target AND c.home_scope = p_home_scope;
    RETURN v_row.version + 1;
  EXCEPTION
    WHEN unique_violation THEN
      RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
    WHEN check_violation OR not_null_violation OR string_data_right_truncation THEN
      RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END;
END
$$;

CREATE FUNCTION app.put_faculty_context(
  p_expected_version integer, p_home_scope text, p_university_name text, p_faculty_name text,
  p_lekta_profile_id text, p_lekta_profile_version text, p_profile_confirmed boolean)
RETURNS integer
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_actor record;
BEGIN
  SELECT * INTO v_actor FROM institution.require_actor();
  IF NOT institution.actor_has_role('admin') THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = 'ZD403';
  END IF;
  IF p_expected_version IS NULL THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  RETURN institution.write_faculty_context(
    v_actor.institution_id, p_expected_version, p_home_scope, p_university_name, p_faculty_name,
    p_lekta_profile_id, p_lekta_profile_version, p_profile_confirmed, v_actor.user_id, NULL);
END
$$;

-- Operator only (see the header). The request reference names the order the
-- operator acted on; the row keeps it in place of an administrator.
CREATE FUNCTION institution.operator_put_faculty_context(
  p_slug text, p_request_ref text, p_home_scope text, p_university_name text, p_faculty_name text,
  p_lekta_profile_id text, p_lekta_profile_version text, p_profile_confirmed boolean)
RETURNS integer
LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path = ''
AS $$
DECLARE
  v_target uuid;
BEGIN
  IF p_request_ref IS NULL THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  SELECT i.id INTO v_target FROM identity.institution i WHERE i.slug = p_slug;
  IF v_target IS NULL THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;
  RETURN institution.write_faculty_context(
    v_target, NULL, p_home_scope, p_university_name, p_faculty_name,
    p_lekta_profile_id, p_lekta_profile_version, p_profile_confirmed, NULL, p_request_ref);
END
$$;

REVOKE ALL ON FUNCTION
  institution.write_faculty_context(uuid, integer, text, text, text, text, text, boolean, uuid, text),
  institution.operator_put_faculty_context(text, text, text, text, text, text, text, boolean),
  app.put_faculty_context(integer, text, text, text, text, text, boolean)
FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.put_faculty_context(integer, text, text, text, text, text, boolean) TO ductus_app;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_identity;
REVOKE CREATE ON SCHEMA institution FROM ductus_identity;

-- migrate:down
-- Local only: staging and production migrate forward (docs/BACKEND.md 6).
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA institution TO ductus_identity;
GRANT CREATE ON SCHEMA app TO ductus_identity;
SET LOCAL ROLE ductus_identity;

DROP FUNCTION institution.operator_put_faculty_context(text, text, text, text, text, text, text, boolean);
DROP FUNCTION app.put_faculty_context(integer, text, text, text, text, text, boolean);
DROP FUNCTION institution.write_faculty_context(uuid, integer, text, text, text, text, text, boolean, uuid, text);
DROP TABLE institution.faculty_context;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_identity;
REVOKE CREATE ON SCHEMA institution FROM ductus_identity;
