-- migrate:up
-- KONZ-UREDJAJ-SRV: the device label of an action record, the second half of
-- "from where" next to session_id. The server issues it, never the client:
-- server/session/device-label.ts derives it from the session token the
-- server itself issued at login (256 random bits, fixed for the life of the
-- session row), so one session has one label and every new login another.
-- A request cannot name a label; it can only present its cookie.
--
-- - device_label: a lowercase UUID (version 8), or NULL when the action came
--   without a session cookie. Only an account acts from a device: a job of the
--   system never carries one (action_record_device).
-- - The writer may INSERT it, as the other columns of a record.
-- - The chain: the digest covers the label only when there is one, so every
--   row written before this migration (all with NULL) keeps its digest and
--   action_record_chain_verify() stays empty over them.
-- - The operator's read returns it as the last column.
DO $$
BEGIN
  IF current_user <> 'ductus_logs_migrator' OR current_database() <> 'ductus_logs' THEN
    RAISE EXCEPTION 'logs migrations run only as ductus_logs_migrator in ductus_logs (current: % in %)',
      current_user, current_database();
  END IF;
END
$$;

-- The column is new, so every row holds NULL and passes the check; the scan
-- reads a table of rare console actions under the lock of this ALTER anyway.
ALTER TABLE public.action_record
  ADD COLUMN device_label uuid,
  -- squawk-ignore constraint-missing-not-valid
  ADD CONSTRAINT action_record_device CHECK (device_label IS NULL OR actor_kind = 'account');

-- As 20261118040000, and the label only when the row has one.
CREATE OR REPLACE FUNCTION public.action_record_body(r public.action_record) RETURNS jsonb
  LANGUAGE sql STABLE SET search_path = pg_catalog AS $$
  SELECT pg_catalog.jsonb_build_object(
    'actorKind', r.actor_kind, 'actorId', r.actor_id, 'actorRole', r.actor_role,
    'systemJob', r.system_job, 'action', r.action, 'subjectKind', r.subject_kind,
    'subjectId', r.subject_id, 'requestId', r.request_id, 'sessionId', r.session_id)
    OPERATOR(pg_catalog.||) CASE WHEN r.device_label IS NULL THEN '{}'::jsonb
                                 ELSE pg_catalog.jsonb_build_object('deviceLabel', r.device_label) END
$$;
REVOKE ALL ON FUNCTION public.action_record_body(public.action_record) FROM PUBLIC;

-- The result type changes, so the read is dropped and created again, as
-- 20261118040000 with device_label last.
-- Created again at once in this transaction, with the same name, arguments
-- and grant; a caller that names its columns reads them as before.
-- squawk-ignore ban-drop-function
DROP FUNCTION public.operator_action_records(timestamptz, timestamptz, bigint);
CREATE FUNCTION public.operator_action_records(p_from timestamptz, p_to timestamptz, p_after_seq bigint DEFAULT 0)
RETURNS TABLE (
  seq bigint, at timestamptz, actor_kind text, actor_id uuid, actor_role text, system_job text,
  action text, subject_kind text, subject_id text, request_id uuid, session_id uuid,
  device_label uuid
)
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF p_from IS NULL OR p_to IS NULL OR p_after_seq IS NULL
     OR NOT pg_catalog.isfinite(p_from) OR NOT pg_catalog.isfinite(p_to)
     OR p_from OPERATOR(pg_catalog.>=) p_to
     OR p_to OPERATOR(pg_catalog.-) p_from OPERATOR(pg_catalog.>) interval '24 hours' THEN
    RAISE EXCEPTION 'operator_action_records reads a finite window of at most 24 hours' USING ERRCODE = '22023';
  END IF;
  RETURN QUERY
  WITH w AS MATERIALIZED (
    SELECT x.* FROM public.action_record x
    WHERE x.at OPERATOR(pg_catalog.>=) p_from AND x.at OPERATOR(pg_catalog.<) p_to
  )
  SELECT w.seq, w.at, w.actor_kind, w.actor_id, w.actor_role, w.system_job, w.action,
         w.subject_kind, w.subject_id, w.request_id, w.session_id, w.device_label
  FROM w WHERE w.seq OPERATOR(pg_catalog.>) p_after_seq
  ORDER BY w.seq LIMIT 1000;
END
$$;
REVOKE ALL ON FUNCTION public.operator_action_records(timestamptz, timestamptz, bigint) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.operator_action_records(timestamptz, timestamptz, bigint) TO ductus_logs_reader;

GRANT INSERT (device_label) ON public.action_record TO ductus_logs_writer;

-- migrate:down
REVOKE INSERT (device_label) ON public.action_record FROM ductus_logs_writer;

DROP FUNCTION public.operator_action_records(timestamptz, timestamptz, bigint);
CREATE FUNCTION public.operator_action_records(p_from timestamptz, p_to timestamptz, p_after_seq bigint DEFAULT 0)
RETURNS TABLE (
  seq bigint, at timestamptz, actor_kind text, actor_id uuid, actor_role text, system_job text,
  action text, subject_kind text, subject_id text, request_id uuid, session_id uuid
)
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF p_from IS NULL OR p_to IS NULL OR p_after_seq IS NULL
     OR NOT pg_catalog.isfinite(p_from) OR NOT pg_catalog.isfinite(p_to)
     OR p_from OPERATOR(pg_catalog.>=) p_to
     OR p_to OPERATOR(pg_catalog.-) p_from OPERATOR(pg_catalog.>) interval '24 hours' THEN
    RAISE EXCEPTION 'operator_action_records reads a finite window of at most 24 hours' USING ERRCODE = '22023';
  END IF;
  RETURN QUERY
  WITH w AS MATERIALIZED (
    SELECT x.* FROM public.action_record x
    WHERE x.at OPERATOR(pg_catalog.>=) p_from AND x.at OPERATOR(pg_catalog.<) p_to
  )
  SELECT w.seq, w.at, w.actor_kind, w.actor_id, w.actor_role, w.system_job, w.action,
         w.subject_kind, w.subject_id, w.request_id, w.session_id
  FROM w WHERE w.seq OPERATOR(pg_catalog.>) p_after_seq
  ORDER BY w.seq LIMIT 1000;
END
$$;
REVOKE ALL ON FUNCTION public.operator_action_records(timestamptz, timestamptz, bigint) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.operator_action_records(timestamptz, timestamptz, bigint) TO ductus_logs_reader;

-- The digest of 20261118040000. Rows with a label would no longer verify
-- after the column is gone, so down refuses while one exists.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.action_record WHERE device_label IS NOT NULL) THEN
    RAISE EXCEPTION 'action_record holds device labels; the down migration would break the chain'
      USING ERRCODE = '55000';
  END IF;
END
$$;
CREATE OR REPLACE FUNCTION public.action_record_body(r public.action_record) RETURNS jsonb
  LANGUAGE sql STABLE SET search_path = pg_catalog AS $$
  SELECT pg_catalog.jsonb_build_object(
    'actorKind', r.actor_kind, 'actorId', r.actor_id, 'actorRole', r.actor_role,
    'systemJob', r.system_job, 'action', r.action, 'subjectKind', r.subject_kind,
    'subjectId', r.subject_id, 'requestId', r.request_id, 'sessionId', r.session_id)
$$;
ALTER TABLE public.action_record DROP CONSTRAINT action_record_device, DROP COLUMN device_label;
