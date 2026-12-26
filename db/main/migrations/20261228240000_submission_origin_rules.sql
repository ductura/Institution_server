-- R-155: a submitted work keeps the thresholds of origin that held at the student's click on
-- submission. Until now a work was always compared with the thresholds of today, so a change made
-- after the submission changed what was said about it.
--
--   evidence.submission_request_origin_rules   the whole set in force at the click, one row per request,
--                                              never changed. An empty set is a row too. No row: the
--                                              rules of that submission are not known
--   app.origin_rules_in_force                  the set of an institution now, and since when. Called by
--                                              the evidence role and the comparison
--   app.origin_rules_at_click                  what the latest submission of a student for an assignment
--                                              is held to: not_submitted, bound or unknown
--   app.work_origin_comparison                 the comparison and the rules it follows, one answer for
--                                              the owner and the readers of the work
--
-- The trigger reads the set in one statement of the click's own transaction, so a change made at the
-- same time gives the whole old or the whole new set. A refused or repeated click writes no request and
-- binds nothing. After a withdrawal the work is not submitted and follows the rules of now; a work
-- returned for revision keeps those of its submission until the next click, as its retention rule does
-- (20261228080000).
--
-- Requests from before this migration get the set replayed from audit.origin_threshold_event, once, and
-- only where that trail is complete (it gives the set the institution has now) and says it clearly (no
-- change within a minute of the click: the trail holds the start of a change, not its commit). The
-- others stay without a row, and are never compared with the rules of today.
-- migrate:up
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA app TO ductus_identity, ductus_evidence;
GRANT CREATE ON SCHEMA evidence TO ductus_evidence;
SET LOCAL ROLE ductus_identity;

-- ROWS here and below: without it the planner expects a thousand rows of each and compiles every read (JIT).
-- typed and unknown_input hold no threshold (D-343, D-345), also one from before.
CREATE FUNCTION app.origin_rules_in_force(p_institution_id uuid)
RETURNS TABLE (thresholds jsonb, in_force_since timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER ROWS 1 SET search_path = ''
AS $$
  SELECT (SELECT coalesce(jsonb_agg(jsonb_build_object('kind', t.kind, 'percent', t.threshold_percent,
                                                       'strictness', t.strictness) ORDER BY t.kind COLLATE "C"), '[]'::jsonb)
            FROM institution.origin_threshold t
           WHERE t.institution_id = p_institution_id AND t.kind NOT IN ('typed', 'unknown_input')),
         (SELECT max(e.occurred_at) FROM audit.origin_threshold_event e
           WHERE e.institution_id = p_institution_id AND e.kind NOT IN ('typed', 'unknown_input'))
$$;
REVOKE ALL ON FUNCTION app.origin_rules_in_force(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.origin_rules_in_force(uuid) TO ductus_evidence;

-- For this migration only: the set of an institution at a time, from the trail; no row when not known.
CREATE FUNCTION app.earlier_origin_rules(p_institution_id uuid, p_at timestamptz)
RETURNS TABLE (thresholds jsonb, in_force_since timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  WITH trail AS (
    SELECT e.kind, e.action, e.threshold_percent, e.strictness, e.occurred_at
      FROM audit.origin_threshold_event e
     WHERE e.institution_id = p_institution_id AND e.kind NOT IN ('typed', 'unknown_input')
  ), replayed AS (
    SELECT at.name, coalesce(jsonb_agg(jsonb_build_object('kind', l.kind, 'percent', l.threshold_percent,
                                                          'strictness', l.strictness) ORDER BY l.kind COLLATE "C")
                             FILTER (WHERE l.action = 'set'), '[]'::jsonb) AS thresholds
      FROM (VALUES ('click', p_at), ('now', 'infinity'::timestamptz)) AS at(name, moment)
      LEFT JOIN LATERAL (SELECT DISTINCT ON (t.kind) t.kind, t.action, t.threshold_percent, t.strictness
                           FROM trail t WHERE t.occurred_at <= at.moment
                          ORDER BY t.kind, t.occurred_at DESC) l ON true
     GROUP BY at.name
  )
  SELECT r.thresholds, (SELECT max(t.occurred_at) FROM trail t WHERE t.occurred_at <= p_at)
    FROM replayed r
   WHERE r.name = 'click'
     AND (SELECT n.thresholds FROM replayed n WHERE n.name = 'now')
         = (SELECT f.thresholds FROM app.origin_rules_in_force(p_institution_id) f)
     AND NOT EXISTS (SELECT 1 FROM trail t
                      WHERE t.occurred_at BETWEEN p_at - interval '1 minute' AND p_at + interval '1 minute')
$$;
REVOKE ALL ON FUNCTION app.earlier_origin_rules(uuid, timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.earlier_origin_rules(uuid, timestamptz) TO ductus_evidence;

DO $$
DECLARE
  v_def text := pg_catalog.pg_get_functiondef('app.institution_exit_sources()'::regprocedure);
  v_line text := '    (''evidence.submission_request_message'', 16, ''{}''::text[]),' || E'\n';
BEGIN
  IF pg_catalog.length(v_def) - pg_catalog.length(pg_catalog.replace(v_def, v_line, '')) <> pg_catalog.length(v_line) THEN
    RAISE EXCEPTION 'R-155: institution_exit_sources does not contain the expected line once: %', v_line;
  END IF;
  EXECUTE pg_catalog.replace(v_def, v_line,
    v_line || '    (''evidence.submission_request_origin_rules'', 16, ''{}''::text[]),' || E'\n');
END
$$;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
SET LOCAL ROLE ductus_evidence;

-- A list of {kind, percent, strictness}, each kind once and in order, of the kinds that hold a threshold.
CREATE FUNCTION evidence.is_origin_rules(p_thresholds jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = ''
AS $$
  SELECT CASE WHEN jsonb_typeof(p_thresholds) IS DISTINCT FROM 'array' THEN false ELSE (
    SELECT coalesce(bool_and(
             CASE WHEN jsonb_typeof(r.rule) IS DISTINCT FROM 'object'
                    OR jsonb_typeof(r.rule -> 'percent') IS DISTINCT FROM 'number' THEN false
                  ELSE r.rule - ARRAY['kind', 'percent', 'strictness'] = '{}'::jsonb
                       AND coalesce(r.rule ->> 'kind' IN ('assistant_inserted', 'assistant_match', 'imported_file',
                                                          'pasted_known', 'pasted_unknown'), false)
                       AND (r.rule ->> 'percent')::numeric BETWEEN 0 AND 100
                       AND coalesce(r.rule ->> 'strictness' IN ('hard', 'soft'), false) END), true)
           AND coalesce(array_agg(r.rule ->> 'kind' ORDER BY r.n)
                        = array_agg(DISTINCT (r.rule ->> 'kind') COLLATE "C"), true)
      FROM jsonb_array_elements(p_thresholds) WITH ORDINALITY AS r(rule, n)) END
$$;
REVOKE ALL ON FUNCTION evidence.is_origin_rules(jsonb) FROM PUBLIC;

CREATE TABLE evidence.submission_request_origin_rules (
  request_id uuid PRIMARY KEY,
  institution_id uuid NOT NULL,
  -- The principal of the request (for a team's document its holder).
  principal_id uuid NOT NULL,
  thresholds jsonb NOT NULL,
  -- The last change of the set before the click; NULL when nothing had ever been set.
  in_force_since timestamptz,
  CONSTRAINT submission_request_origin_rules_set CHECK (evidence.is_origin_rules(thresholds)),
  FOREIGN KEY (request_id, institution_id, principal_id)
    REFERENCES evidence.submission_request (id, institution_id, principal_id)
);
ALTER TABLE evidence.submission_request_origin_rules ENABLE ROW LEVEL SECURITY;
ALTER TABLE evidence.submission_request_origin_rules FORCE ROW LEVEL SECURITY;
CREATE POLICY evidence_submission_request_origin_rules_owner ON evidence.submission_request_origin_rules
  TO ductus_evidence USING (true) WITH CHECK (true);
REVOKE ALL ON evidence.submission_request_origin_rules FROM PUBLIC, ductus_app;
CREATE TRIGGER submission_request_origin_rules_append_only
  BEFORE UPDATE OR DELETE ON evidence.submission_request_origin_rules
  FOR EACH ROW EXECUTE FUNCTION evidence.reject_append_only_change();
CREATE TRIGGER submission_request_origin_rules_no_truncate
  BEFORE TRUNCATE ON evidence.submission_request_origin_rules
  FOR EACH STATEMENT EXECUTE FUNCTION evidence.reject_append_only_change();

CREATE FUNCTION evidence.bind_origin_rules() RETURNS trigger
LANGUAGE plpgsql SET search_path = ''
AS $$
BEGIN
  INSERT INTO evidence.submission_request_origin_rules (request_id, institution_id, principal_id, thresholds, in_force_since)
  SELECT NEW.id, NEW.institution_id, NEW.principal_id, f.thresholds, f.in_force_since
    FROM app.origin_rules_in_force(NEW.institution_id) f;
  RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION evidence.bind_origin_rules() FROM PUBLIC;
-- The lock of the trigger holds new clicks until the end, so none is left between it and the rows below.
CREATE TRIGGER bind_origin_rules AFTER INSERT ON evidence.submission_request
  FOR EACH ROW EXECUTE FUNCTION evidence.bind_origin_rules();

INSERT INTO evidence.submission_request_origin_rules (request_id, institution_id, principal_id, thresholds, in_force_since)
SELECT q.id, q.institution_id, q.principal_id, e.thresholds, e.in_force_since
  FROM evidence.submission_request q
 CROSS JOIN LATERAL app.earlier_origin_rules(q.institution_id, q.requested_at) e;

-- By assignment and student, as the shares it is compared with (app.origin_composition_v2_of). Not
-- evidence.submission_withdrawn: that also covers a return for revision (20261228080000).
CREATE FUNCTION app.origin_rules_at_click(p_assignment_id uuid, p_student_id uuid)
RETURNS TABLE (outcome text, requested_at timestamptz, thresholds jsonb, in_force_since timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER ROWS 1 SET search_path = ''
AS $$
  WITH latest AS (
    SELECT q.id, q.institution_id, q.requested_at
      FROM app.current_actor() a
      JOIN evidence.submission_request q ON q.institution_id = a.institution_id
     WHERE q.assignment_id = p_assignment_id AND q.principal_id = p_student_id
     ORDER BY q.attempt DESC LIMIT 1
  ), holding AS (
    SELECT l.id, l.requested_at FROM latest l
     WHERE NOT EXISTS (
       SELECT 1 FROM evidence.submission s
       JOIN evidence.submission_withdrawal w ON w.submission_id = s.id
       WHERE s.submission_request_id = l.id AND s.institution_id = l.institution_id
     )
  )
  SELECT CASE WHEN h.id IS NULL THEN 'not_submitted'
              WHEN r.request_id IS NULL THEN 'unknown' ELSE 'bound' END,
         h.requested_at, r.thresholds, r.in_force_since
    FROM (VALUES (1)) AS one(n)
    LEFT JOIN holding h ON true
    LEFT JOIN evidence.submission_request_origin_rules r ON r.request_id = h.id
$$;
REVOKE ALL ON FUNCTION app.origin_rules_at_click(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.origin_rules_at_click(uuid, uuid) TO ductus_identity;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
SET LOCAL ROLE ductus_identity;

-- basis: current (not submitted), submission (the rules of the click) or unknown. At least one row; kind
-- is NULL when nothing is compared. differs says whether the rules of now are others than those used.
CREATE FUNCTION app.work_origin_comparison(p_document_id text)
RETURNS TABLE (basis text, submitted_at timestamptz, in_force_since timestamptz, differs boolean,
               kind text, status text, measured_percent numeric, threshold_percent numeric)
LANGUAGE plpgsql STABLE SECURITY DEFINER ROWS 5 SET search_path = ''
AS $$
DECLARE
  v_institution uuid;
  v_access record;
BEGIN
  SELECT r.institution_id INTO v_institution FROM institution.require_actor() r;
  SELECT * INTO v_access FROM app.origin_work_access(p_document_id, false);
  RETURN QUERY
    WITH rules AS (
      SELECT CASE c.outcome WHEN 'bound' THEN 'submission' WHEN 'unknown' THEN 'unknown' ELSE 'current' END AS basis,
             c.requested_at, c.in_force_since,
             CASE WHEN c.outcome = 'bound' THEN c.thresholds IS DISTINCT FROM f.thresholds END AS differs,
             CASE c.outcome WHEN 'bound' THEN c.thresholds WHEN 'not_submitted' THEN f.thresholds END AS thresholds
        FROM app.origin_rules_at_click(v_access.assignment_id, v_access.student_id) c
       CROSS JOIN app.origin_rules_in_force(v_institution) f
    )
    SELECT r.basis, r.requested_at, r.in_force_since, r.differs, x.kind, x.status, x.measured, x.threshold
      FROM rules r
      LEFT JOIN LATERAL (
        SELECT t.kind,
               CASE WHEN m.percent <= t.percent THEN 'in_line'
                    WHEN t.strictness = 'hard' THEN 'exceeded'
                    ELSE 'for_review' END AS status,
               m.percent AS measured, t.percent AS threshold
          FROM jsonb_to_recordset(r.thresholds) AS t(kind text, percent numeric, strictness text)
          JOIN app.origin_composition_v2_of(v_access.assignment_id, v_access.student_id) m ON m.kind = t.kind
      ) x ON true
     ORDER BY array_position(ARRAY['assistant_inserted', 'assistant_match', 'imported_file',
                                   'pasted_known', 'pasted_unknown'], x.kind);
END
$$;
REVOKE ALL ON FUNCTION app.work_origin_comparison(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.work_origin_comparison(text) TO ductus_app;

-- The review notes and the server from before read these two; they follow the same rules.
CREATE OR REPLACE FUNCTION app.work_origin_threshold_status(p_document_id text)
RETURNS TABLE (kind text, status text, measured_percent numeric, threshold_percent numeric)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT c.kind, c.status, c.measured_percent, c.threshold_percent
    FROM app.work_origin_comparison(p_document_id) c WHERE c.kind IS NOT NULL
   ORDER BY array_position(ARRAY['assistant_inserted', 'assistant_match', 'imported_file',
                                 'pasted_known', 'pasted_unknown'], c.kind)
$$;
CREATE OR REPLACE FUNCTION app.work_origin_threshold_status_v2(p_document_id text)
RETURNS TABLE (kind text, status text, measured_percent numeric, threshold_percent numeric)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT s.kind, s.status, s.measured_percent, s.threshold_percent FROM app.work_origin_threshold_status(p_document_id) s
$$;

-- Created above, in this migration; nothing else ever calls it.
-- squawk-ignore ban-drop-function
DROP FUNCTION app.earlier_origin_rules(uuid, timestamptz);

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_identity, ductus_evidence;
REVOKE CREATE ON SCHEMA evidence FROM ductus_evidence;
RESET ROLE;

-- migrate:down
-- Local only; staging and production only go forward (Ductus docs/BACKEND.md §6).
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA app TO ductus_identity;
SET LOCAL ROLE ductus_identity;
CREATE OR REPLACE FUNCTION app.work_origin_threshold_status(p_document_id text)
 RETURNS TABLE(kind text, status text, measured_percent numeric, threshold_percent numeric)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $$
DECLARE
  v_institution uuid;
  v_access record;
BEGIN
  SELECT r.institution_id INTO v_institution FROM institution.require_actor() r;
  SELECT * INTO v_access FROM app.origin_work_access(p_document_id, false);
  RETURN QUERY
    SELECT t.kind,
           CASE WHEN c.percent <= t.threshold_percent THEN 'in_line'
                WHEN t.strictness = 'hard' THEN 'exceeded'
                ELSE 'for_review' END,
           c.percent,
           t.threshold_percent::numeric
      FROM institution.origin_threshold t
      JOIN app.origin_composition_v2_of(v_access.assignment_id, v_access.student_id) c ON c.kind = t.kind
     WHERE t.institution_id = v_institution AND t.kind NOT IN ('typed', 'unknown_input')
     ORDER BY array_position(ARRAY['assistant_inserted', 'assistant_match', 'imported_file',
                                   'pasted_known', 'pasted_unknown'], t.kind);
END
$$;
CREATE OR REPLACE FUNCTION app.work_origin_threshold_status_v2(p_document_id text)
 RETURNS TABLE(kind text, status text, measured_percent numeric, threshold_percent numeric)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $$
DECLARE
  v_institution uuid;
  v_access record;
BEGIN
  SELECT r.institution_id INTO v_institution FROM institution.require_actor() r;
  SELECT * INTO v_access FROM app.origin_work_access(p_document_id, false);
  RETURN QUERY
    SELECT t.kind,
           CASE WHEN c.percent <= t.threshold_percent THEN 'in_line'
                WHEN t.strictness = 'hard' THEN 'exceeded'
                ELSE 'for_review' END,
           c.percent,
           t.threshold_percent::numeric
      FROM institution.origin_threshold t
      JOIN app.origin_composition_v2_of(v_access.assignment_id, v_access.student_id) c ON c.kind = t.kind
     WHERE t.institution_id = v_institution AND t.kind NOT IN ('typed', 'unknown_input')
     ORDER BY array_position(ARRAY['assistant_inserted', 'assistant_match', 'imported_file',
                                   'pasted_known', 'pasted_unknown'], t.kind);
END
$$;
DROP FUNCTION app.work_origin_comparison(text);
DO $$
BEGIN
  EXECUTE pg_catalog.replace(pg_catalog.pg_get_functiondef('app.institution_exit_sources()'::regprocedure),
    '    (''evidence.submission_request_origin_rules'', 16, ''{}''::text[]),' || E'\n', '');
END
$$;
RESET ROLE;
SET LOCAL ROLE ductus_migrator;
SET LOCAL ROLE ductus_evidence;
DROP FUNCTION app.origin_rules_at_click(uuid, uuid);
DROP TRIGGER bind_origin_rules ON evidence.submission_request;
DROP FUNCTION evidence.bind_origin_rules();
DROP TABLE evidence.submission_request_origin_rules;
DROP FUNCTION evidence.is_origin_rules(jsonb);
RESET ROLE;
SET LOCAL ROLE ductus_migrator;
SET LOCAL ROLE ductus_identity;
DROP FUNCTION app.origin_rules_in_force(uuid);
RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_identity;
RESET ROLE;
