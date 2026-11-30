-- migrate:up
-- SRV-DS-ISVU-SINK (Ductus#2063): the signed-in person's last ISVU sync and
-- whether ISVU recognised them in any course, so WEB can offer enrolment by
-- code ("Upiši kodom") where ISVU did not. No call to ISVU: the facts come
-- from the roster imports an administrator confirmed (institution.roster_import,
-- 20261215120000) and the course memberships they wrote. Nothing is written.
--
-- app.my_isvu_sync(): one row; who asks comes only from the session
-- (institution.require_actor, ZD401 without a live session), no parameter
-- names anyone.
--   synced_at     the latest confirmed_at of a confirmed source 'isvu' import
--                 of the caller's institution, over the courses where the
--                 caller holds an open membership (member_to IS NULL, any
--                 role); NULL when there is none.
--   unrecognized  true only when the caller's institution has at least one
--                 confirmed source 'isvu' import, the caller holds no open
--                 membership of any course, and the caller holds no role but
--                 the default student. The roles are read from app.my_account
--                 (20261118200000) itself, so the rule stays one: without an
--                 open membership its roles are exactly {student} only when
--                 there is no confirmed, unrevoked institution role and no
--                 active network engineer appointment. Otherwise false.
-- A Merlin import, an unconfirmed preview and another institution's import
-- never count. The answer names no course and no other person.
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA app TO ductus_identity;
SET LOCAL ROLE ductus_identity;

CREATE FUNCTION app.my_isvu_sync(OUT synced_at timestamptz, OUT unrecognized boolean)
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
REVOKE ALL ON FUNCTION app.my_isvu_sync() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.my_isvu_sync() TO ductus_app;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_identity;

-- migrate:down
-- Local only: staging and production migrate forward (docs/BACKEND.md 6).
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA app TO ductus_identity;
SET LOCAL ROLE ductus_identity;

DROP FUNCTION app.my_isvu_sync();

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_identity;
