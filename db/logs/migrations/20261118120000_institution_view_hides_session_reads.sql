-- migrate:up
-- KONZ-PREGLED-VIDLJIV-SRV (owner decision of 11 Dec 2026, "1"): a read of
-- the live sessions leaves one sessions_viewed record per account it showed
-- (subject `account`), so the account sees the read in its own view. Those
-- records never show in the institution's view: otherwise the institution's
-- log would keep, for good, which accounts (students too) had a live session
-- at each read, and no view lists a student's logins (D-105, P-4). They stay
-- in the own view of that account and in the operator's whole-log read
-- (operator_action_records). The read itself (subject `institution`, or none
-- for the operator) still shows. The body is that of 20261118110000 with
-- this one condition in the institution branch; nothing else changes.
DO $$
BEGIN
  IF current_user <> 'ductus_logs_migrator' OR current_database() <> 'ductus_logs' THEN
    RAISE EXCEPTION 'logs migrations run only as ductus_logs_migrator in ductus_logs (current: % in %)',
      current_user, current_database();
  END IF;
END
$$;

CREATE OR REPLACE FUNCTION public.scoped_action_records(
  p_view text, p_viewer uuid, p_accounts uuid[], p_subjects text[],
  p_from timestamptz, p_to timestamptz, p_after_seq bigint DEFAULT 0)
RETURNS TABLE (
  seq bigint, at timestamptz, actor_kind text, actor_id uuid, actor_role text, system_job text,
  action text, subject_kind text, subject_id text, request_id uuid, session_id uuid,
  device_label uuid
)
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF p_view IS NULL OR p_view NOT IN ('institution', 'course', 'own') OR p_viewer IS NULL
     OR p_accounts IS NULL OR p_subjects IS NULL
     OR pg_catalog.cardinality(p_accounts) OPERATOR(pg_catalog.>) 200000
     OR pg_catalog.cardinality(p_subjects) OPERATOR(pg_catalog.>) 200000
     OR pg_catalog.array_position(p_accounts, NULL) IS NOT NULL
     OR pg_catalog.array_position(p_subjects, NULL) IS NOT NULL THEN
    RAISE EXCEPTION 'scoped_action_records needs a view, its reader and its scope' USING ERRCODE = '22023';
  END IF;
  IF p_from IS NULL OR p_to IS NULL OR p_after_seq IS NULL OR p_after_seq OPERATOR(pg_catalog.<) 0
     OR NOT pg_catalog.isfinite(p_from) OR NOT pg_catalog.isfinite(p_to)
     OR p_from OPERATOR(pg_catalog.>=) p_to
     OR p_to OPERATOR(pg_catalog.-) p_from OPERATOR(pg_catalog.>) interval '31 days' THEN
    RAISE EXCEPTION 'scoped_action_records reads a finite window of at most 31 days' USING ERRCODE = '22023';
  END IF;
  RETURN QUERY
  WITH w AS MATERIALIZED (
    SELECT x.* FROM public.action_record x
    WHERE x.at OPERATOR(pg_catalog.>=) p_from AND x.at OPERATOR(pg_catalog.<) p_to
      AND x.seq OPERATOR(pg_catalog.>) p_after_seq
  ), shown AS (
    SELECT w.* FROM w
    WHERE CASE p_view
      WHEN 'institution' THEN
        w.actor_kind = 'account' AND w.actor_id OPERATOR(pg_catalog.=) ANY (p_accounts)
          AND w.actor_role <> 'student'
          AND NOT (w.action = 'sessions_viewed' AND w.subject_kind = 'account')
        OR w.actor_kind = 'system'
          AND (w.subject_kind = 'none'
               OR w.subject_kind = 'institution' AND w.subject_id OPERATOR(pg_catalog.=) ANY (p_subjects))
      WHEN 'course' THEN
        w.subject_kind IN ('course', 'assignment', 'work') AND w.subject_id OPERATOR(pg_catalog.=) ANY (p_subjects)
          AND (w.actor_kind = 'system' OR w.actor_role <> 'student')
          AND w.action <> 'access_denied'
      ELSE
        w.actor_kind = 'account' AND w.actor_id OPERATOR(pg_catalog.=) p_viewer
          AND w.action IN ('login_succeeded', 'logout', 'session_created', 'session_expired', 'session_revoked')
        OR w.actor_id IS DISTINCT FROM p_viewer AND w.action <> 'access_denied'
          AND (w.subject_kind = 'account' AND w.subject_id = p_viewer::text
               OR w.subject_kind IN ('session', 'work') AND w.subject_id OPERATOR(pg_catalog.=) ANY (p_subjects))
    END
  )
  SELECT s.seq, s.at, s.actor_kind,
         CASE WHEN p_view = 'own' AND s.actor_role = 'student' AND s.actor_id IS DISTINCT FROM p_viewer
              THEN NULL ELSE s.actor_id END,
         s.actor_role, s.system_job, s.action, s.subject_kind, s.subject_id,
         CASE WHEN p_view = 'institution' THEN s.request_id END,
         CASE WHEN p_view = 'institution' OR p_view = 'own' AND s.actor_id OPERATOR(pg_catalog.=) p_viewer
              THEN s.session_id END,
         CASE WHEN p_view = 'institution' OR p_view = 'own' AND s.actor_id OPERATOR(pg_catalog.=) p_viewer
              THEN s.device_label END
  FROM shown s
  ORDER BY s.seq LIMIT 1000;
END
$$;

REVOKE ALL ON FUNCTION public.scoped_action_records(text, uuid, uuid[], text[], timestamptz, timestamptz, bigint)
  FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.scoped_action_records(text, uuid, uuid[], text[], timestamptz, timestamptz, bigint)
  TO ductus_logs_reader;

-- migrate:down
-- The body of 20261118110000, unchanged.
CREATE OR REPLACE FUNCTION public.scoped_action_records(
  p_view text, p_viewer uuid, p_accounts uuid[], p_subjects text[],
  p_from timestamptz, p_to timestamptz, p_after_seq bigint DEFAULT 0)
RETURNS TABLE (
  seq bigint, at timestamptz, actor_kind text, actor_id uuid, actor_role text, system_job text,
  action text, subject_kind text, subject_id text, request_id uuid, session_id uuid,
  device_label uuid
)
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF p_view IS NULL OR p_view NOT IN ('institution', 'course', 'own') OR p_viewer IS NULL
     OR p_accounts IS NULL OR p_subjects IS NULL
     OR pg_catalog.cardinality(p_accounts) OPERATOR(pg_catalog.>) 200000
     OR pg_catalog.cardinality(p_subjects) OPERATOR(pg_catalog.>) 200000
     OR pg_catalog.array_position(p_accounts, NULL) IS NOT NULL
     OR pg_catalog.array_position(p_subjects, NULL) IS NOT NULL THEN
    RAISE EXCEPTION 'scoped_action_records needs a view, its reader and its scope' USING ERRCODE = '22023';
  END IF;
  IF p_from IS NULL OR p_to IS NULL OR p_after_seq IS NULL OR p_after_seq OPERATOR(pg_catalog.<) 0
     OR NOT pg_catalog.isfinite(p_from) OR NOT pg_catalog.isfinite(p_to)
     OR p_from OPERATOR(pg_catalog.>=) p_to
     OR p_to OPERATOR(pg_catalog.-) p_from OPERATOR(pg_catalog.>) interval '31 days' THEN
    RAISE EXCEPTION 'scoped_action_records reads a finite window of at most 31 days' USING ERRCODE = '22023';
  END IF;
  RETURN QUERY
  WITH w AS MATERIALIZED (
    SELECT x.* FROM public.action_record x
    WHERE x.at OPERATOR(pg_catalog.>=) p_from AND x.at OPERATOR(pg_catalog.<) p_to
      AND x.seq OPERATOR(pg_catalog.>) p_after_seq
  ), shown AS (
    SELECT w.* FROM w
    WHERE CASE p_view
      WHEN 'institution' THEN
        w.actor_kind = 'account' AND w.actor_id OPERATOR(pg_catalog.=) ANY (p_accounts)
          AND w.actor_role <> 'student'
        OR w.actor_kind = 'system'
          AND (w.subject_kind = 'none'
               OR w.subject_kind = 'institution' AND w.subject_id OPERATOR(pg_catalog.=) ANY (p_subjects))
      WHEN 'course' THEN
        w.subject_kind IN ('course', 'assignment', 'work') AND w.subject_id OPERATOR(pg_catalog.=) ANY (p_subjects)
          AND (w.actor_kind = 'system' OR w.actor_role <> 'student')
          AND w.action <> 'access_denied'
      ELSE
        w.actor_kind = 'account' AND w.actor_id OPERATOR(pg_catalog.=) p_viewer
          AND w.action IN ('login_succeeded', 'logout', 'session_created', 'session_expired', 'session_revoked')
        OR w.actor_id IS DISTINCT FROM p_viewer AND w.action <> 'access_denied'
          AND (w.subject_kind = 'account' AND w.subject_id = p_viewer::text
               OR w.subject_kind IN ('session', 'work') AND w.subject_id OPERATOR(pg_catalog.=) ANY (p_subjects))
    END
  )
  SELECT s.seq, s.at, s.actor_kind,
         CASE WHEN p_view = 'own' AND s.actor_role = 'student' AND s.actor_id IS DISTINCT FROM p_viewer
              THEN NULL ELSE s.actor_id END,
         s.actor_role, s.system_job, s.action, s.subject_kind, s.subject_id,
         CASE WHEN p_view = 'institution' THEN s.request_id END,
         CASE WHEN p_view = 'institution' OR p_view = 'own' AND s.actor_id OPERATOR(pg_catalog.=) p_viewer
              THEN s.session_id END,
         CASE WHEN p_view = 'institution' OR p_view = 'own' AND s.actor_id OPERATOR(pg_catalog.=) p_viewer
              THEN s.device_label END
  FROM shown s
  ORDER BY s.seq LIMIT 1000;
END
$$;

REVOKE ALL ON FUNCTION public.scoped_action_records(text, uuid, uuid[], text[], timestamptz, timestamptz, bigint)
  FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.scoped_action_records(text, uuid, uuid[], text[], timestamptz, timestamptz, bigint)
  TO ductus_logs_reader;
