-- migrate:up
-- ARH-B1b (plan ARHITEKTURA-ULOGA, ductura/.github#232; owner's decisions O1
-- and O5, supplement of 21 December 2026): a person with no role no longer
-- reads the default role student. app.my_account() answers an empty roles
-- list when the person holds no confirmed institution role in force, no
-- active network engineer appointment and no open student membership of a
-- course; the front then shows the unconfirmed screen with the enrolment code
-- (ARH-B1a). The roles of everyone else are unchanged.
--
-- app.my_isvu_sync() (20261221260000) read "no role" as roles = {student};
-- the same rule now reads it as an empty list. Without an open membership
-- (its other condition) the old {student} came only from the default, so the
-- answer of unrecognized is the same for every person.
--
-- Both are CREATE OR REPLACE of the last definitions (app.my_account of
-- 20261224320000, app.my_isvu_sync of 20261221260000) with only the lines
-- named here changed: same signatures, owner (ductus_identity), SECURITY
-- DEFINER, volatility, search_path and grants (CREATE OR REPLACE keeps them).
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA app TO ductus_identity;
SET LOCAL ROLE ductus_identity;

CREATE OR REPLACE FUNCTION app.my_account(
  OUT institution_slug text,
  OUT institution_display_name text,
  OUT display_name text,
  OUT roles text[]
)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_user uuid;
  v_institution uuid;
BEGIN
  SELECT a.user_id, a.institution_id INTO v_user, v_institution FROM app.current_actor() a;
  IF v_user IS NULL THEN
    RAISE EXCEPTION 'not authenticated' USING ERRCODE = 'ZD401';
  END IF;
  SELECT i.slug, s.display_name INTO institution_slug, institution_display_name
  FROM identity.institution i
  LEFT JOIN institution.institution_settings s ON s.institution_id = i.id
  WHERE i.id = v_institution;
  SELECT n.given_name || ' ' || n.family_name INTO display_name
  FROM identity.person_name n WHERE n.user_id = v_user AND n.institution_id = v_institution;

  SELECT pg_catalog.array_agg(r.role ORDER BY r.role) INTO roles FROM (
    SELECT CASE ir.role WHEN 'admin' THEN 'institution_admin' ELSE ir.role END AS role
      FROM institution.institution_role ir
     WHERE ir.user_id = v_user AND ir.institution_id = v_institution
       AND institution.role_in_force(ir)
    UNION
    SELECT 'network_engineer' FROM identity.network_engineer_appointment ne
     WHERE ne.user_id = v_user AND ne.institution_id = v_institution
       AND ne.revoked_at IS NULL AND ne.appointed_at <= pg_catalog.now()
    UNION
    SELECT 'student' FROM institution.course_member m
     WHERE m.user_id = v_user AND m.institution_id = v_institution
       AND m.role = 'student' AND m.member_to IS NULL
  ) r;
  roles := coalesce(roles, ARRAY[]::text[]);
END
$$;

CREATE OR REPLACE FUNCTION app.my_isvu_sync(OUT synced_at timestamptz, OUT unrecognized boolean)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_user uuid;
  v_institution uuid;
  v_member boolean;
BEGIN
  SELECT r.user_id, r.institution_id INTO v_user, v_institution FROM institution.require_actor() r;

  SELECT pg_catalog.max(i.confirmed_at) INTO synced_at
    FROM institution.roster_import i
   WHERE i.institution_id = v_institution AND i.source = 'isvu' AND i.confirmed_at IS NOT NULL
     AND EXISTS (SELECT 1 FROM institution.course_member m
                  WHERE m.course_id = i.course_id AND m.institution_id = v_institution
                    AND m.user_id = v_user AND m.member_to IS NULL);

  v_member := EXISTS (SELECT 1 FROM institution.course_member m
                       WHERE m.user_id = v_user AND m.institution_id = v_institution
                         AND m.member_to IS NULL);
  unrecognized := NOT v_member
    AND EXISTS (SELECT 1 FROM institution.roster_import i
                 WHERE i.institution_id = v_institution AND i.source = 'isvu'
                   AND i.confirmed_at IS NOT NULL)
    AND pg_catalog.cardinality((SELECT a.roles FROM app.my_account() a)) = 0;
END
$$;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_identity;

-- migrate:down
-- Local only: staging and production migrate forward (docs/BACKEND.md 6).
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA app TO ductus_identity;
SET LOCAL ROLE ductus_identity;

CREATE OR REPLACE FUNCTION app.my_account(
  OUT institution_slug text,
  OUT institution_display_name text,
  OUT display_name text,
  OUT roles text[]
)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_user uuid;
  v_institution uuid;
BEGIN
  SELECT a.user_id, a.institution_id INTO v_user, v_institution FROM app.current_actor() a;
  IF v_user IS NULL THEN
    RAISE EXCEPTION 'not authenticated' USING ERRCODE = 'ZD401';
  END IF;
  SELECT i.slug, s.display_name INTO institution_slug, institution_display_name
  FROM identity.institution i
  LEFT JOIN institution.institution_settings s ON s.institution_id = i.id
  WHERE i.id = v_institution;
  SELECT n.given_name || ' ' || n.family_name INTO display_name
  FROM identity.person_name n WHERE n.user_id = v_user AND n.institution_id = v_institution;

  SELECT pg_catalog.array_agg(r.role ORDER BY r.role) INTO roles FROM (
    SELECT CASE ir.role WHEN 'admin' THEN 'institution_admin' ELSE ir.role END AS role
      FROM institution.institution_role ir
     WHERE ir.user_id = v_user AND ir.institution_id = v_institution
       AND institution.role_in_force(ir)
    UNION
    SELECT 'network_engineer' FROM identity.network_engineer_appointment ne
     WHERE ne.user_id = v_user AND ne.institution_id = v_institution
       AND ne.revoked_at IS NULL AND ne.appointed_at <= pg_catalog.now()
    UNION
    SELECT 'student' FROM institution.course_member m
     WHERE m.user_id = v_user AND m.institution_id = v_institution
       AND m.role = 'student' AND m.member_to IS NULL
  ) r;
  roles := coalesce(roles, ARRAY['student']);
END
$$;

CREATE OR REPLACE FUNCTION app.my_isvu_sync(OUT synced_at timestamptz, OUT unrecognized boolean)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_user uuid;
  v_institution uuid;
  v_member boolean;
BEGIN
  SELECT r.user_id, r.institution_id INTO v_user, v_institution FROM institution.require_actor() r;

  SELECT pg_catalog.max(i.confirmed_at) INTO synced_at
    FROM institution.roster_import i
   WHERE i.institution_id = v_institution AND i.source = 'isvu' AND i.confirmed_at IS NOT NULL
     AND EXISTS (SELECT 1 FROM institution.course_member m
                  WHERE m.course_id = i.course_id AND m.institution_id = v_institution
                    AND m.user_id = v_user AND m.member_to IS NULL);

  v_member := EXISTS (SELECT 1 FROM institution.course_member m
                       WHERE m.user_id = v_user AND m.institution_id = v_institution
                         AND m.member_to IS NULL);
  unrecognized := NOT v_member
    AND EXISTS (SELECT 1 FROM institution.roster_import i
                 WHERE i.institution_id = v_institution AND i.source = 'isvu'
                   AND i.confirmed_at IS NOT NULL)
    AND (SELECT a.roles FROM app.my_account() a) = ARRAY['student'];
END
$$;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_identity;
