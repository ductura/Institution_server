-- migrate:up
-- KONZ-ZAPIS-SRV: the one record form of the operator console. One row says
-- who did what, to what, when and from where:
-- - who: an account (actor_id) and the role it acted in at that moment
--   (actor_role), or a job of the system (system_job), never both;
-- - what: a kind of action from the closed list below (action), no free text;
-- - to what: a kind of subject from a closed list and its id (subject_kind,
--   subject_id), or `none` without an id;
-- - when: the server's time (at, set by the database, never by the writer)
--   and the request id (request_id; every account action has one, a job of
--   the system may have none);
-- - from where: the session id (session_id), never the cookie or its token.
--   The events of login and access (SESSION_ACTIONS below) always name the
--   account and its session.
-- Every column is a uuid, a time, a number, a digest or a code from a closed
-- list, so a row has no place for the text of a work, a password, an OIB or
-- an AAI e-mail. server/log/action-record.ts holds the same lists and
-- checks a record before it reaches this table (action-record.test.ts reads
-- the lists below and fails when the two differ).
--
-- Append-only and chained as public.log_entry (20261116160000,
-- 20261116170000), in its own chain: the writer may only INSERT the columns
-- above; the triggers ENABLE ALWAYS refuse UPDATE, DELETE and TRUNCATE for
-- everyone; the insert trigger gives each row seq, prev_hash and hash over
-- the previous row and moves the one-row head; action_record_chain_verify()
-- reports every break. The reader (the operator's read login) reads only
-- through the two SECURITY DEFINER functions below, never the table. No
-- retention role holds anything yet: deleting old rows gets its own step.
DO $$
BEGIN
  IF current_user <> 'ductus_logs_migrator' OR current_database() <> 'ductus_logs' THEN
    RAISE EXCEPTION 'logs migrations run only as ductus_logs_migrator in ductus_logs (current: % in %)',
      current_user, current_database();
  END IF;
END
$$;

CREATE TABLE public.action_record (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  actor_kind text NOT NULL CONSTRAINT action_record_actor_kind CHECK (actor_kind IN ('account', 'system')),
  actor_id uuid,
  actor_role text CONSTRAINT action_record_actor_role CHECK (actor_role IN (
    'student', 'teacher', 'institution_admin', 'app_admin', 'network_engineer',
    'registry_clerk', 'operator')),
  system_job text CONSTRAINT action_record_system_job CHECK (system_job IN (
    'signing', 'submission_verdict', 'reconstruction', 'chain_check', 'daily_root',
    'backup', 'retention')),
  action text NOT NULL CONSTRAINT action_record_action CHECK (action IN (
    'login_succeeded', 'logout', 'session_created', 'session_expired', 'session_revoked',
    'access_denied', 'work_read',
    'sessions_viewed', 'log_read', 'app_state_changed',
    'infrastructure_permission_granted', 'infrastructure_permission_revoked',
    'network_tool_run', 'job_completed', 'job_failed')),
  subject_kind text NOT NULL CONSTRAINT action_record_subject_kind CHECK (subject_kind IN (
    'none', 'account', 'session', 'institution', 'work', 'app_state_change',
    'infrastructure_permission', 'network_tool_run')),
  -- A lowercase UUID; the change of the application state alone is a whole
  -- number (identity.app_state_change). Never any other text.
  subject_id text,
  request_id uuid,
  session_id uuid,
  -- The chain (below): seq, the digest of the row before and its own.
  seq bigint NOT NULL CONSTRAINT action_record_seq_positive CHECK (seq >= 1),
  prev_hash bytea NOT NULL CONSTRAINT action_record_prev_hash_size CHECK (pg_catalog.octet_length(prev_hash) = 32),
  hash bytea NOT NULL CONSTRAINT action_record_hash_size CHECK (pg_catalog.octet_length(hash) = 32),
  CONSTRAINT action_record_seq_unique UNIQUE (seq),
  CONSTRAINT action_record_prev_hash_unique UNIQUE (prev_hash),
  CONSTRAINT action_record_actor CHECK (
    actor_kind = 'account' AND actor_id IS NOT NULL AND actor_role IS NOT NULL AND system_job IS NULL
    OR actor_kind = 'system' AND actor_id IS NULL AND actor_role IS NULL AND system_job IS NOT NULL
       AND session_id IS NULL),
  CONSTRAINT action_record_subject CHECK ((subject_kind = 'none') = (subject_id IS NULL)),
  CONSTRAINT action_record_subject_id_shape CHECK (
    subject_kind = 'app_state_change' AND subject_id ~ '^[1-9][0-9]{0,17}$'
    OR subject_kind <> 'app_state_change'
       AND subject_id ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'),
  CONSTRAINT action_record_request CHECK (actor_kind = 'system' OR request_id IS NOT NULL),
  -- SESSION_ACTIONS: the events of login and access name the account and its session.
  CONSTRAINT action_record_session CHECK (
    action NOT IN ('login_succeeded', 'logout', 'session_created', 'session_expired',
                   'session_revoked', 'access_denied', 'work_read')
    OR actor_kind = 'account' AND session_id IS NOT NULL),
  -- Only a job of the system completes or fails a job.
  CONSTRAINT action_record_job CHECK ((action IN ('job_completed', 'job_failed')) = (actor_kind = 'system'))
);
CREATE INDEX action_record_at ON public.action_record (at);

CREATE FUNCTION public.action_record_refuse_change() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  RAISE EXCEPTION 'action_record is append-only: % refused', TG_OP USING ERRCODE = '55000';
END
$$;
REVOKE ALL ON FUNCTION public.action_record_refuse_change() FROM PUBLIC;
CREATE TRIGGER action_record_no_change BEFORE UPDATE OR DELETE ON public.action_record
  FOR EACH ROW EXECUTE FUNCTION public.action_record_refuse_change();
CREATE TRIGGER action_record_no_truncate BEFORE TRUNCATE ON public.action_record
  FOR EACH STATEMENT EXECUTE FUNCTION public.action_record_refuse_change();
ALTER TABLE public.action_record ENABLE ALWAYS TRIGGER action_record_no_change;
ALTER TABLE public.action_record ENABLE ALWAYS TRIGGER action_record_no_truncate;

-- The chain, as log_entry's (20261116170000): seq from 1 with no gap,
-- prev_hash the digest of the row before (32 zero bytes for the first), hash
-- SHA-256 over prev_hash, seq and id (8 bytes each), the epoch of at (as text,
-- after its length as 4 bytes) and the text of one jsonb object of the other
-- columns (jsonb prints one way; a NULL column is a JSON null).
CREATE TABLE public.action_record_chain_head (
  only_row boolean PRIMARY KEY DEFAULT true CONSTRAINT action_record_chain_head_one_row CHECK (only_row),
  seq bigint NOT NULL CONSTRAINT action_record_chain_head_seq CHECK (seq >= 0),
  hash bytea NOT NULL CONSTRAINT action_record_chain_head_hash_size CHECK (pg_catalog.octet_length(hash) = 32)
);
INSERT INTO public.action_record_chain_head (seq, hash)
  VALUES (0, pg_catalog.decode(pg_catalog.repeat('00', 32), 'hex'));

CREATE FUNCTION public.action_record_digest(prev_hash bytea, seq bigint, id bigint, at timestamptz, body jsonb)
RETURNS bytea
  LANGUAGE sql STABLE STRICT SET search_path = pg_catalog AS $$
  SELECT pg_catalog.sha256(
    prev_hash
    OPERATOR(pg_catalog.||) pg_catalog.int8send(seq)
    OPERATOR(pg_catalog.||) pg_catalog.int8send(id)
    OPERATOR(pg_catalog.||) pg_catalog.int4send(pg_catalog.octet_length(pg_catalog.extract('epoch', at)::text))
    OPERATOR(pg_catalog.||) pg_catalog.convert_to(pg_catalog.extract('epoch', at)::text, 'UTF8')
    OPERATOR(pg_catalog.||) pg_catalog.convert_to(body::text, 'UTF8'))
$$;

-- The columns of a row the digest covers, besides id, at and the chain.
CREATE FUNCTION public.action_record_body(r public.action_record) RETURNS jsonb
  LANGUAGE sql STABLE SET search_path = pg_catalog AS $$
  SELECT pg_catalog.jsonb_build_object(
    'actorKind', r.actor_kind, 'actorId', r.actor_id, 'actorRole', r.actor_role,
    'systemJob', r.system_job, 'action', r.action, 'subjectKind', r.subject_kind,
    'subjectId', r.subject_id, 'requestId', r.request_id, 'sessionId', r.session_id)
$$;

CREATE FUNCTION public.action_record_chain() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  head record;
BEGIN
  SELECT h.seq, h.hash INTO STRICT head FROM public.action_record_chain_head h FOR UPDATE;
  NEW.at := pg_catalog.clock_timestamp();
  NEW.seq := head.seq OPERATOR(pg_catalog.+) 1;
  NEW.prev_hash := head.hash;
  NEW.hash := public.action_record_digest(NEW.prev_hash, NEW.seq, NEW.id, NEW.at, public.action_record_body(NEW));
  UPDATE public.action_record_chain_head SET seq = NEW.seq, hash = NEW.hash;
  RETURN NEW;
END
$$;
CREATE TRIGGER action_record_chain BEFORE INSERT ON public.action_record
  FOR EACH ROW EXECUTE FUNCTION public.action_record_chain();
ALTER TABLE public.action_record ENABLE ALWAYS TRIGGER action_record_chain;

-- The head moves only from inside the insert trigger and one step on.
CREATE FUNCTION public.action_record_chain_head_guard() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND pg_catalog.pg_trigger_depth() OPERATOR(pg_catalog.>) 1
     AND NEW.only_row AND OLD.only_row
     AND NEW.seq OPERATOR(pg_catalog.=) (OLD.seq OPERATOR(pg_catalog.+) 1) THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'action_record_chain_head moves only with an append: % refused', TG_OP USING ERRCODE = '55000';
END
$$;
CREATE TRIGGER action_record_chain_head_guard BEFORE INSERT OR UPDATE OR DELETE ON public.action_record_chain_head
  FOR EACH ROW EXECUTE FUNCTION public.action_record_chain_head_guard();
CREATE TRIGGER action_record_chain_head_no_truncate BEFORE TRUNCATE ON public.action_record_chain_head
  FOR EACH STATEMENT EXECUTE FUNCTION public.action_record_chain_head_guard();
ALTER TABLE public.action_record_chain_head ENABLE ALWAYS TRIGGER action_record_chain_head_guard;
ALTER TABLE public.action_record_chain_head ENABLE ALWAYS TRIGGER action_record_chain_head_no_truncate;

-- Every break of the chain, one row per place and kind, as log_chain_verify():
-- hash, link, gap and head.
CREATE FUNCTION public.action_record_chain_verify() RETURNS TABLE (seq bigint, problem text)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  WITH entry AS (
    SELECT e.seq, e.prev_hash, e.hash,
           public.action_record_digest(e.prev_hash, e.seq, e.id, e.at, public.action_record_body(e)) AS computed,
           pg_catalog.lag(e.seq, 1, 0::bigint) OVER w AS before_seq,
           pg_catalog.lag(e.hash, 1, pg_catalog.decode(pg_catalog.repeat('00', 32), 'hex')) OVER w AS before_hash
    FROM public.action_record e
    WINDOW w AS (ORDER BY e.seq)
  ), last AS (
    SELECT coalesce(pg_catalog.max(e.seq), 0) AS seq,
           coalesce((SELECT x.hash FROM public.action_record x ORDER BY x.seq DESC LIMIT 1),
                    pg_catalog.decode(pg_catalog.repeat('00', 32), 'hex')) AS hash
    FROM public.action_record e
  )
  SELECT x.seq, x.problem FROM (
    SELECT entry.seq, 'hash' AS problem FROM entry WHERE entry.hash IS DISTINCT FROM entry.computed
    UNION ALL
    SELECT entry.seq, 'link' FROM entry WHERE entry.prev_hash IS DISTINCT FROM entry.before_hash
    UNION ALL
    SELECT entry.seq, 'gap' FROM entry
    WHERE entry.seq IS DISTINCT FROM (entry.before_seq OPERATOR(pg_catalog.+) 1)
    UNION ALL
    SELECT h.seq, 'head' FROM public.action_record_chain_head h, last
    WHERE h.seq IS DISTINCT FROM last.seq OR h.hash IS DISTINCT FROM last.hash
    UNION ALL
    SELECT NULL::bigint, 'head'
    WHERE (SELECT pg_catalog.count(*) FROM public.action_record_chain_head) OPERATOR(pg_catalog.<>) 1
  ) x
  ORDER BY x.seq NULLS FIRST, x.problem
$$;

-- The operator's read: a finite window of at most 24 hours, at most 1000
-- rows a call in seq order, the next call after the last seq (p_after_seq),
-- as public.operator_log. Every column is already closed, so it comes out as stored.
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

ALTER TABLE public.action_record ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY action_record_append ON public.action_record FOR INSERT TO ductus_logs_writer
  WITH CHECK (true);
-- The owner reads for the two SECURITY DEFINER functions; the reader holds nothing.
CREATE POLICY action_record_owner_read ON public.action_record FOR SELECT TO ductus_logs_migrator
  USING (true);
ALTER TABLE public.action_record_chain_head ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY action_record_chain_head_chain_read ON public.action_record_chain_head FOR SELECT
  TO ductus_logs_migrator USING (true);
CREATE POLICY action_record_chain_head_chain_move ON public.action_record_chain_head FOR UPDATE
  TO ductus_logs_migrator USING (true) WITH CHECK (true);

REVOKE ALL ON public.action_record, public.action_record_chain_head FROM PUBLIC;
REVOKE UPDATE, DELETE, TRUNCATE ON public.action_record FROM ductus_logs_migrator;
REVOKE INSERT, DELETE, TRUNCATE ON public.action_record_chain_head FROM ductus_logs_migrator;
GRANT INSERT (actor_kind, actor_id, actor_role, system_job, action, subject_kind, subject_id,
              request_id, session_id) ON public.action_record TO ductus_logs_writer;

REVOKE ALL ON FUNCTION public.action_record_digest(bytea, bigint, bigint, timestamptz, jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.action_record_body(public.action_record) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.action_record_chain() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.action_record_chain_head_guard() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.action_record_chain_verify() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.operator_action_records(timestamptz, timestamptz, bigint) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.action_record_chain_verify() TO ductus_logs_reader;
GRANT EXECUTE ON FUNCTION public.operator_action_records(timestamptz, timestamptz, bigint) TO ductus_logs_reader;

-- migrate:down
DROP FUNCTION public.operator_action_records(timestamptz, timestamptz, bigint);
DROP FUNCTION public.action_record_chain_verify();
DROP TABLE public.action_record_chain_head;
DROP FUNCTION public.action_record_chain_head_guard();
DROP FUNCTION public.action_record_body(public.action_record);
DROP TABLE public.action_record;
DROP FUNCTION public.action_record_chain();
DROP FUNCTION public.action_record_digest(bytea, bigint, bigint, timestamptz, jsonb);
DROP FUNCTION public.action_record_refuse_change();
