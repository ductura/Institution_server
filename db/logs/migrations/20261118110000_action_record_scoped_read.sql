-- migrate:up
-- KONZ-CITANJE-SRV: the reads of the action record (20261118040000) outside
-- the operator's whole-log read, each over what the main database says the
-- reader may see. The logs database knows no account, institution, course or
-- work: the server asks the main database for the scope of the caller first
-- (app.action_log_scope, main 20261222010000, from the caller's own relations
-- only) and passes it here. What a view shows of a row, and which rows it
-- never shows, is decided here, so pgTAP holds it (060, 080):
--
-- institution (the institution's administrator and the operator of the
--   institution): actions of the staff and logins and sessions of the staff
--   of the institution (an account of p_accounts acting in any role but
--   student), and the jobs of the system without a subject or on the
--   institution. An action an account took as a student never shows, so no
--   view lists a student's logins, refusals or reads (D-105, P-4).
-- course (a teacher of the course): actions of the staff and of the system on
--   the course, an assignment of it or a work of it (p_subjects); no action taken as a student, no
--   refusal, no request or session id.
-- own (any account, about itself): its own logins and sessions; and what
--   another account or the system did to its account, its sessions or its
--   works (p_subjects), refusals left out. Another student's id is hidden (a
--   peer reviewer stays anonymous, OP-V19-6); no request id; a session id and
--   a device label (KONZ-UREDJAJ-SRV, 20261118050000) only for its own events.
-- The device label goes as the session id: whole in the institution's view,
-- in the own view only for the reader's own events, never in the course's.
--
-- No view counts, ranks or marks anything: a page is rows in seq order. A
-- window is finite and at most 31 days, a page at most 1000 rows, the next
-- after the last seq, as operator_action_records. A row has no text of a work.
--
-- The subject kind `course` (a teacher's read of the log of a course is
-- itself a record about that course) joins the closed list after `assignment`
-- (the actions of teaching, KONZ-NASTAVA-SRV, logs 20261118100000).
DO $$
BEGIN
  IF current_user <> 'ductus_logs_migrator' OR current_database() <> 'ductus_logs' THEN
    RAISE EXCEPTION 'logs migrations run only as ductus_logs_migrator in ductus_logs (current: % in %)',
      current_user, current_database();
  END IF;
END
$$;

-- The list only grows (every stored row still holds), so dropping the old
-- check removes no guarantee, and checking the new one over the stored rows
-- inside this transaction is one short scan of a log that holds only codes.
-- squawk-ignore ban-drop-constraint
ALTER TABLE public.action_record DROP CONSTRAINT action_record_subject_kind;
-- squawk-ignore constraint-missing-not-valid
ALTER TABLE public.action_record ADD CONSTRAINT action_record_subject_kind CHECK (subject_kind IN (
    'none', 'account', 'session', 'institution', 'work', 'app_state_change',
    'infrastructure_permission', 'network_tool_run', 'assignment', 'course'));

CREATE FUNCTION public.scoped_action_records(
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

-- migrate:down
DROP FUNCTION public.scoped_action_records(text, uuid, uuid[], text[], timestamptz, timestamptz, bigint);
-- squawk-ignore ban-drop-constraint
ALTER TABLE public.action_record DROP CONSTRAINT action_record_subject_kind;
-- squawk-ignore constraint-missing-not-valid
ALTER TABLE public.action_record ADD CONSTRAINT action_record_subject_kind CHECK (subject_kind IN (
    'none', 'account', 'session', 'institution', 'work', 'app_state_change',
    'infrastructure_permission', 'network_tool_run', 'assignment'));
