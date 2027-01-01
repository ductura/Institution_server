-- migrate:up
-- OC-85 and IDN-6-SRV: a sensitive action asks a person with an active second
-- factor for a confirmation at most 15 minutes old. The routes that ask for it
-- before the handler call app.fresh_second_factor_refusal()
-- (server/http/fresh-second-factor.ts); a change of a grade already published
-- asks here, because only this function knows that the grade is published.
-- A person with no factor is not asked, unless their institution requires the
-- factor of its teachers (20261225540000). No table changes and no stored
-- record is touched.
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA app, identity, collaboration TO ductus_identity;
SET LOCAL ROLE ductus_identity;

-- The body of identity.second_factor_confirmed (20261224510000) with the oldest
-- moment that counts; the function without it calls this one.
CREATE FUNCTION identity.second_factor_confirmed_since(
  p_session identity.session, p_now timestamptz, p_since timestamptz
) RETURNS boolean
LANGUAGE sql STABLE SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1 FROM identity.session_webauthn_confirmation f
     WHERE f.session_id = p_session.id AND f.institution_id = p_session.institution_id
       AND f.confirmed_at <= p_now AND f.expires_at > p_now AND f.confirmed_at > p_since
       AND CASE f.factor_kind
             WHEN 'webauthn' THEN EXISTS (
               SELECT 1 FROM identity.webauthn_credential c
                WHERE c.id = f.credential_id AND c.user_id = p_session.user_id
                  AND c.institution_id = p_session.institution_id AND c.revoked_at IS NULL)
             WHEN 'totp' THEN EXISTS (
               SELECT 1 FROM identity.totp_credential t
                WHERE t.id = f.credential_id AND t.user_id = p_session.user_id
                  AND t.institution_id = p_session.institution_id
                  AND t.confirmed_at IS NOT NULL AND t.revoked_at IS NULL)
             ELSE false
           END)
$$;
REVOKE ALL ON FUNCTION identity.second_factor_confirmed_since(identity.session, timestamptz, timestamptz)
  FROM PUBLIC;

CREATE OR REPLACE FUNCTION identity.second_factor_confirmed(p_session identity.session, p_now timestamptz)
RETURNS boolean
LANGUAGE sql STABLE SET search_path = ''
AS $$
  SELECT identity.second_factor_confirmed_since(p_session, p_now, '-infinity')
$$;

-- NULL: the action may go on. Otherwise the reason of the refusal. ZD401 without
-- a live session (app.my_second_factor).
CREATE FUNCTION app.fresh_second_factor_refusal() RETURNS text
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_state jsonb := app.my_second_factor();
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_session identity.session%ROWTYPE;
BEGIN
  IF v_state ->> 'totp' <> 'active' AND NOT (v_state ->> 'webauthn')::boolean THEN
    RETURN CASE WHEN (v_state ->> 'teacher_required')::boolean
                THEN 'second_factor_enrolment_required' END;
  END IF;
  SELECT s.* INTO v_session FROM identity.session s WHERE s.token_hash = app.session_key();
  IF identity.second_factor_confirmed_since(v_session, v_now, v_now - interval '15 minutes') THEN
    RETURN NULL;
  END IF;
  RETURN 'second_factor_required';
END
$$;
REVOKE ALL ON FUNCTION app.fresh_second_factor_refusal() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.fresh_second_factor_refusal() TO ductus_app;

-- A change of the factors themselves is a sensitive action too: new recovery
-- codes, a replaced TOTP credential and a further security key ask for the same
-- 15 minutes. The first factor of a person is enrolled as before.
DO $$
DECLARE
  v_change record;
  v_def text;
BEGIN
  FOR v_change IN SELECT * FROM (VALUES
    ('identity.begin_totp_enrolment(bytea,uuid,bytea,bytea)',
     $s$identity.second_factor_confirmed(v_session, pg_catalog.clock_timestamp())$s$,
     $s$identity.second_factor_confirmed_since(v_session,
       pg_catalog.clock_timestamp(), pg_catalog.clock_timestamp() - interval '15 minutes')$s$),
    ('identity.replace_totp_recovery_codes(bytea,bytea[])',
     $s$identity.second_factor_confirmed(v_session, pg_catalog.clock_timestamp())$s$,
     $s$identity.second_factor_confirmed_since(v_session,
       pg_catalog.clock_timestamp(), pg_catalog.clock_timestamp() - interval '15 minutes')$s$),
    ('identity.confirm_totp_session(bytea,uuid,bigint,bytea[])',
     $s$identity.second_factor_confirmed(v_session, v_now)$s$,
     $s$identity.second_factor_confirmed_since(v_session, v_now, v_now - interval '15 minutes')$s$),
    ('identity.add_webauthn_credential(bytea,bytea,bigint)',
     $s$identity.second_factor_confirmed(
       (SELECT s FROM identity.session s WHERE s.token_hash = app.session_key()),
       pg_catalog.clock_timestamp())$s$,
     $s$identity.second_factor_confirmed_since(
       (SELECT s FROM identity.session s WHERE s.token_hash = app.session_key()),
       pg_catalog.clock_timestamp(), pg_catalog.clock_timestamp() - interval '15 minutes')$s$)
  ) AS c (signature, was, becomes) LOOP
    v_def := pg_catalog.pg_get_functiondef(v_change.signature::regprocedure);
    IF pg_catalog.length(v_def) - pg_catalog.length(pg_catalog.replace(v_def, v_change.was, ''))
       <> pg_catalog.length(v_change.was) THEN
      RAISE EXCEPTION 'OC-85: % does not contain the expected condition once', v_change.signature;
    END IF;
    EXECUTE pg_catalog.replace(v_def, v_change.was, v_change.becomes);
  END LOOP;
END
$$;

-- The one writer of a grade: after every other refusal, so that no one without
-- the relation to the work learns anything, and only when the published value changes.
DO $$
DECLARE
  v_line constant text := E'\n  INSERT INTO collaboration.work_grade (\n';
  v_def text := pg_catalog.pg_get_functiondef(
    'collaboration.write_work_grade(text,text,text,boolean,boolean,numeric,numeric,integer)'::regprocedure);
BEGIN
  IF pg_catalog.length(v_def) - pg_catalog.length(pg_catalog.replace(v_def, v_line, '')) <> pg_catalog.length(v_line)
     OR pg_catalog.strpos(v_def, E'  v_same boolean;\n') = 0 THEN
    RAISE EXCEPTION 'OC-85: write_work_grade does not contain the expected lines once';
  END IF;
  EXECUTE pg_catalog.replace(pg_catalog.replace(v_def, v_line, $body$
  -- OC-85: a change of the grade the student already sees needs a fresh second factor.
  IF p_publish AND v_shown.grade IS NOT NULL
     AND (v_shown.grade <> p_grade
          OR v_shown.points IS DISTINCT FROM v_points
          OR v_shown.max_points IS DISTINCT FROM v_max_points) THEN
    v_confirmation := app.fresh_second_factor_refusal();
    IF v_confirmation IS NOT NULL THEN
      RAISE EXCEPTION '%', v_confirmation USING ERRCODE = 'ZD428';
    END IF;
  END IF;
$body$ || v_line), E'  v_same boolean;\n', E'  v_same boolean;\n  v_confirmation text;\n');
END
$$;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app, identity, collaboration FROM ductus_identity;

-- migrate:down
-- Local only; staging and production only go forward (docs/BACKEND.md §6).
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA app, identity, collaboration TO ductus_identity;
SET LOCAL ROLE ductus_identity;

DO $$
DECLARE
  v_def text := pg_catalog.pg_get_functiondef(
    'collaboration.write_work_grade(text,text,text,boolean,boolean,numeric,numeric,integer)'::regprocedure);
BEGIN
  EXECUTE pg_catalog.replace(pg_catalog.replace(v_def, $body$
  -- OC-85: a change of the grade the student already sees needs a fresh second factor.
  IF p_publish AND v_shown.grade IS NOT NULL
     AND (v_shown.grade <> p_grade
          OR v_shown.points IS DISTINCT FROM v_points
          OR v_shown.max_points IS DISTINCT FROM v_max_points) THEN
    v_confirmation := app.fresh_second_factor_refusal();
    IF v_confirmation IS NOT NULL THEN
      RAISE EXCEPTION '%', v_confirmation USING ERRCODE = 'ZD428';
    END IF;
  END IF;
$body$, ''), E'  v_confirmation text;\n', '');
END
$$;
DO $$
DECLARE
  v_change record;
  v_def text;
BEGIN
  FOR v_change IN SELECT * FROM (VALUES
    ('identity.begin_totp_enrolment(bytea,uuid,bytea,bytea)',
     $s$identity.second_factor_confirmed_since(v_session,
       pg_catalog.clock_timestamp(), pg_catalog.clock_timestamp() - interval '15 minutes')$s$,
     $s$identity.second_factor_confirmed(v_session, pg_catalog.clock_timestamp())$s$),
    ('identity.replace_totp_recovery_codes(bytea,bytea[])',
     $s$identity.second_factor_confirmed_since(v_session,
       pg_catalog.clock_timestamp(), pg_catalog.clock_timestamp() - interval '15 minutes')$s$,
     $s$identity.second_factor_confirmed(v_session, pg_catalog.clock_timestamp())$s$),
    ('identity.confirm_totp_session(bytea,uuid,bigint,bytea[])',
     $s$identity.second_factor_confirmed_since(v_session, v_now, v_now - interval '15 minutes')$s$,
     $s$identity.second_factor_confirmed(v_session, v_now)$s$),
    ('identity.add_webauthn_credential(bytea,bytea,bigint)',
     $s$identity.second_factor_confirmed_since(
       (SELECT s FROM identity.session s WHERE s.token_hash = app.session_key()),
       pg_catalog.clock_timestamp(), pg_catalog.clock_timestamp() - interval '15 minutes')$s$,
     $s$identity.second_factor_confirmed(
       (SELECT s FROM identity.session s WHERE s.token_hash = app.session_key()),
       pg_catalog.clock_timestamp())$s$)
  ) AS c (signature, was, becomes) LOOP
    v_def := pg_catalog.pg_get_functiondef(v_change.signature::regprocedure);
    IF pg_catalog.length(v_def) - pg_catalog.length(pg_catalog.replace(v_def, v_change.was, ''))
       <> pg_catalog.length(v_change.was) THEN
      RAISE EXCEPTION 'OC-85: % does not contain the expected condition once', v_change.signature;
    END IF;
    EXECUTE pg_catalog.replace(v_def, v_change.was, v_change.becomes);
  END LOOP;
END
$$;
DROP FUNCTION app.fresh_second_factor_refusal();
CREATE OR REPLACE FUNCTION identity.second_factor_confirmed(p_session identity.session, p_now timestamptz)
RETURNS boolean
LANGUAGE sql STABLE SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1 FROM identity.session_webauthn_confirmation f
     WHERE f.session_id = p_session.id AND f.institution_id = p_session.institution_id
       AND f.confirmed_at <= p_now AND f.expires_at > p_now
       AND CASE f.factor_kind
             WHEN 'webauthn' THEN EXISTS (
               SELECT 1 FROM identity.webauthn_credential c
                WHERE c.id = f.credential_id AND c.user_id = p_session.user_id
                  AND c.institution_id = p_session.institution_id AND c.revoked_at IS NULL)
             WHEN 'totp' THEN EXISTS (
               SELECT 1 FROM identity.totp_credential t
                WHERE t.id = f.credential_id AND t.user_id = p_session.user_id
                  AND t.institution_id = p_session.institution_id
                  AND t.confirmed_at IS NOT NULL AND t.revoked_at IS NULL)
             ELSE false
           END)
$$;
DROP FUNCTION identity.second_factor_confirmed_since(identity.session, timestamptz, timestamptz);

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app, identity, collaboration FROM ductus_identity;
