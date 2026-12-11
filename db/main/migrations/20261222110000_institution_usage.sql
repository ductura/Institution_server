-- migrate:up
-- NF-O-POTROSNJA-SRV (orchestrator 6. 12. 2026., answer c.7606101670): the
-- usage of one institution for an operator, for one calendar month in
-- Europe/Zagreb. Only totals of the institution: seats per role (allowed and
-- occupied), assistant requests and their estimated cost per provider, and
-- storage. Never a number per student or teacher, never an identifier, a
-- text or an AI measure of a person; no measure of the writing (PRODUCT §5).
--
-- One definer function, read only, owned by the identity owner (it owns
-- identity.*, platform_operator included, and assistant.* and already reads
-- the role relations for app.my_account). Only an operator reads it: the caller's account has a row
-- in identity.platform_operator that is not revoked (as
-- app.operator_live_sessions, 20261221460000). The server also mounts it only
-- behind an operator path (/api/v1/ops, step 8: the operator list and the
-- second factor); the check here holds even if a route ever calls it
-- elsewhere.
--
--   ZD401  no live session
--   ZD403  any account that is not an operator
--   ZD422  a month that is not the first day of a month, before 2000 or
--          after the current month in Zagreb; NULL is the current month
--   NULL   no institution with that slug (the route answers 404)
--
-- The month ends at the start of the current day in Zagreb at the latest, as
-- the pilot numbers do, so repeated reads during a day never show a single
-- request as it happens.
--
-- Seats and storage have no history: both are the state at the time of the
-- read and are given only for the current month (NULL for an earlier one).
-- Occupied seats count the relations in force (app.my_account): teacher and
-- institution_admin from a confirmed, not revoked institution_role,
-- network_engineer from an active appointment, student from an open student
-- membership or an account with no other role. An account with two roles is
-- counted under both.
--
-- Requests: every assistant request of the month (requested_at); a refused
-- one (state rejected) is counted apart and never under a provider, even when
-- the refusal row names one (the request RPCs keep p_provider_id on a refusal,
-- and a stale reservation turned rejected keeps its provider). The estimated cost (micro-euros)
-- is the settled amount, else the open reservation; a released reservation
-- costs nothing.
--
-- Storage: databaseBytes is the size of every table of the whole shared
-- database (all institutions; with their indexes and TOAST), named so: one
-- institution's share is not kept apart. pg_database_size() needs CONNECT,
-- which the owner roles do not hold. Object storage has no source in the database yet,
-- so it is always NULL (the evidence payload_bytes is not the storage).
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA app TO ductus_identity;

SET LOCAL ROLE ductus_identity;
CREATE FUNCTION app.institution_usage(p_slug text, p_month date)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_actor record;
  v_institution uuid;
  v_today timestamptz := pg_catalog.date_trunc('day', pg_catalog.statement_timestamp(), 'Europe/Zagreb');
  v_current date := (pg_catalog.date_trunc('month', pg_catalog.statement_timestamp() AT TIME ZONE 'Europe/Zagreb'))::date;
  v_from timestamptz;
  v_to timestamptz;
  v_is_current boolean;
  v_seats jsonb;
  v_providers jsonb;
  v_refused bigint;
BEGIN
  SELECT * INTO v_actor FROM app.current_actor();
  IF v_actor.user_id IS NULL OR v_actor.institution_id IS NULL THEN
    RAISE EXCEPTION 'not authenticated' USING ERRCODE = 'ZD401';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM identity.platform_operator o
                  WHERE o.user_id = v_actor.user_id AND o.institution_id = v_actor.institution_id
                    AND o.revoked_at IS NULL AND o.created_at <= pg_catalog.now()) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  p_month := coalesce(p_month, v_current);
  IF p_month < DATE '2000-01-01' OR p_month > v_current
     OR p_month <> (pg_catalog.date_trunc('month', p_month))::date THEN
    RAISE EXCEPTION 'invalid month' USING ERRCODE = 'ZD422';
  END IF;
  SELECT i.id INTO v_institution FROM identity.institution i WHERE i.slug = p_slug;
  IF v_institution IS NULL THEN
    RETURN NULL;
  END IF;

  v_is_current := p_month = v_current;
  v_from := p_month::timestamp AT TIME ZONE 'Europe/Zagreb';
  v_to := least((p_month + interval '1 month')::timestamp AT TIME ZONE 'Europe/Zagreb', v_today);

  IF v_is_current THEN
    WITH held AS (
      SELECT ir.user_id, CASE ir.role WHEN 'admin' THEN 'institution_admin' ELSE ir.role END AS role
        FROM institution.institution_role ir
       WHERE ir.institution_id = v_institution
         AND ir.confirmed_at IS NOT NULL AND ir.revoked_at IS NULL
      UNION
      SELECT ne.user_id, 'network_engineer'
        FROM identity.network_engineer_appointment ne
       WHERE ne.institution_id = v_institution
         AND ne.revoked_at IS NULL AND ne.appointed_at <= pg_catalog.now()
      UNION
      SELECT m.user_id, 'student'
        FROM institution.course_member m
       WHERE m.institution_id = v_institution AND m.role = 'student' AND m.member_to IS NULL
      UNION
      SELECT a.id, 'student'
        FROM identity.user_account a
       WHERE a.institution_id = v_institution
         AND NOT EXISTS (SELECT 1 FROM institution.institution_role ir
                          WHERE ir.user_id = a.id AND ir.institution_id = v_institution
                            AND ir.confirmed_at IS NOT NULL AND ir.revoked_at IS NULL)
         AND NOT EXISTS (SELECT 1 FROM identity.network_engineer_appointment ne
                          WHERE ne.user_id = a.id AND ne.institution_id = v_institution
                            AND ne.revoked_at IS NULL AND ne.appointed_at <= pg_catalog.now())
    )
    SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
             'role', r.role,
             'allowed', s.seats,
             'occupied', (SELECT count(*) FROM held h WHERE h.role = r.role))
           ORDER BY r.ord)
      INTO v_seats
      FROM (VALUES ('student', 1), ('teacher', 2), ('network_engineer', 3), ('institution_admin', 4)) r (role, ord)
      LEFT JOIN identity.institution_seat s ON s.institution_id = v_institution AND s.role = r.role;
  END IF;

  SELECT coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
           'provider', p.provider_id, 'requests', p.requests, 'costMicro', p.cost_micro)
           ORDER BY p.provider_id), '[]'::jsonb)
    INTO v_providers
    FROM (
      SELECT q.provider_id, count(*) AS requests,
             coalesce(sum(CASE l.state WHEN 'settled' THEN l.actual_micro
                                        WHEN 'reserved' THEN l.reserved_micro
                                        ELSE 0 END), 0) AS cost_micro
        FROM assistant.request q
        LEFT JOIN assistant.cost_ledger l ON l.request_id = q.id
       WHERE q.institution_id = v_institution AND q.state <> 'rejected'
         AND q.requested_at >= v_from AND q.requested_at < v_to
       GROUP BY q.provider_id
    ) p;
  SELECT count(*) INTO v_refused
    FROM assistant.request q
   WHERE q.institution_id = v_institution AND q.state = 'rejected'
     AND q.requested_at >= v_from AND q.requested_at < v_to;

  RETURN pg_catalog.jsonb_build_object(
    'asOf', v_to,
    'month', pg_catalog.to_char(p_month, 'YYYY-MM'),
    'seats', v_seats,
    'providers', v_providers,
    'refusedRequests', v_refused,
    'databaseBytes', CASE WHEN v_is_current THEN
      (SELECT coalesce(sum(pg_catalog.pg_total_relation_size(c.oid)), 0)
         FROM pg_catalog.pg_class c WHERE c.relkind IN ('r', 'm')) END,
    'objectBytes', NULL
  );
END
$$;
REVOKE ALL ON FUNCTION app.institution_usage(text, date) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.institution_usage(text, date) TO ductus_app;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_identity;

-- migrate:down
-- Local only; staging and production migrate forward.
SET LOCAL ROLE ductus_migrator;
SET LOCAL ROLE ductus_identity;
DROP FUNCTION app.institution_usage(text, date);
RESET ROLE;
