-- migrate:up
-- ARH-S9a: two reads whose refusal depended on the plan of the query, and the class
-- numbers of the review flags as a function.
--
-- list_revision_requests_due and peer_review_overview_v2 asked who the caller is only
-- inside a function joined with a table. Over an empty table the planner may never run
-- that function, and a caller without access got an empty list instead of the refusal.
-- Both now ask first and join afterwards; signature, owner, grants and rows are the same.
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA collaboration TO ductus_identity;
SET LOCAL ROLE ductus_identity;

CREATE OR REPLACE FUNCTION collaboration.list_revision_requests_due(p_document_id text)
 RETURNS TABLE(request_id uuid, request_state text, request_version integer, request_row_seq bigint, anchor jsonb, version integer, instruction text, requested_revision bigint, opened_is_own boolean, opened_window timestamp with time zone, response_kind text, response_explanation text, response_revision bigint, response_is_own boolean, response_window timestamp with time zone, closed_as text, closed_is_own boolean, closed_window timestamp with time zone, accepted_revision bigint, accepted_range_hash text, due_at timestamp with time zone)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $$
BEGIN
  -- The refusal comes first and does not depend on the plan of the join below.
  PERFORM 1 FROM collaboration.list_revision_requests(p_document_id);
  RETURN QUERY
    -- The access decision and the order are list_revision_requests'; the join
    -- only adds the due date of each row's request (the request id is unique).
    SELECT l.request_id, l.request_state, l.request_version, l.request_row_seq, l.anchor,
           l.version, l.instruction, l.requested_revision, l.opened_is_own, l.opened_window,
           l.response_kind, l.response_explanation, l.response_revision, l.response_is_own,
           l.response_window, l.closed_as, l.closed_is_own, l.closed_window,
           l.accepted_revision, l.accepted_range_hash, r.due_at
      FROM collaboration.list_revision_requests(p_document_id) WITH ORDINALITY AS l
      JOIN collaboration.revision_request r ON r.id = l.request_id
     ORDER BY l.ordinality;
END
$$;

SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA collaboration FROM ductus_identity;
GRANT CREATE ON SCHEMA app TO ductus_identity;
SET LOCAL ROLE ductus_identity;

CREATE OR REPLACE FUNCTION app.peer_review_overview_v2(p_assignment_id uuid)
 RETURNS TABLE(review_id uuid, reviewer_id uuid, reviewer_given_name text, reviewer_family_name text, author_id uuid, author_given_name text, author_family_name text, state text, moderated boolean, moderation text)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $$
BEGIN
  -- The refusal comes first and does not depend on the plan of the join below.
  PERFORM 1 FROM app.peer_review_overview(p_assignment_id);
  RETURN QUERY
    SELECT coalesce(x.id, o.review_id), o.reviewer_id, o.reviewer_given_name, o.reviewer_family_name,
           o.author_id, o.author_given_name, o.author_family_name,
           CASE WHEN x.id IS NOT NULL AND d.decision IS NULL THEN 'submitted' ELSE o.state END,
           r.moderated, CASE WHEN x.id IS NOT NULL THEN coalesce(d.decision, 'awaiting') END
      FROM app.peer_review_overview($1) o
      JOIN institution.peer_review_allocation a ON a.assignment_id = $1 AND a.reviewer_id = o.reviewer_id
                                              AND a.author_id = o.author_id
      JOIN institution.peer_review_round r ON r.id = a.round_id
      LEFT JOIN LATERAL (SELECT m.id FROM institution.peer_review_attempt m WHERE m.task_id = a.id
                          ORDER BY m.attempt DESC LIMIT 1) x ON true
      LEFT JOIN institution.peer_review_decision d ON d.attempt_id = x.id
     ORDER BY o.reviewer_family_name, o.reviewer_given_name, o.reviewer_id,
              o.author_family_name, o.author_given_name, o.author_id;
END
$$;

-- The numbers behind the review flags of the class of one work, a row per student of
-- its assignment whose work the caller may read. The caller must read the named work
-- as a reader, not as its owner; each work of the class is then judged by the readers
-- themselves, and one they refuse is left out. A caller who may read the work but not
-- the works of its assignment gets no rows. The composition and the rhythm are kept
-- per assignment and student, so any of the student's works gives the same numbers.
CREATE FUNCTION app.review_flag_class_facts(p_document_id text)
RETURNS TABLE(total bigint, pasted numeric, changes bigint, gap double precision)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_access record;
  v_work record;
BEGIN
  SELECT a.assignment_id, a.is_owner INTO v_access FROM app.origin_work_access(p_document_id, false) a;
  IF v_access.is_owner IS DISTINCT FROM false THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  BEGIN
    FOR v_work IN
      SELECT w.student_id, min(w.document_id) AS document_id
        FROM app.assignment_works(v_access.assignment_id) w
       GROUP BY w.student_id
    LOOP
      BEGIN
        SELECT coalesce(sum(c.characters), 0),
               max(c.percent) FILTER (WHERE c.kind = 'pasted_unknown'),
               coalesce(sum(c.changes), 0),
               (SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY g.ms)
                  FROM app.input_rhythm_read(v_work.document_id) r CROSS JOIN LATERAL unnest(r.gaps_ms) AS g (ms))
          INTO total, pasted, changes, gap
          FROM app.work_origin_composition_v2(v_work.document_id) c;
      EXCEPTION WHEN SQLSTATE 'ZD403' OR SQLSTATE 'ZD404' THEN
        CONTINUE;
      END;
      RETURN NEXT;
    END LOOP;
  EXCEPTION WHEN SQLSTATE 'ZD403' OR SQLSTATE 'ZD404' THEN
    RETURN;
  END;
END
$$;
REVOKE ALL ON FUNCTION app.review_flag_class_facts(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.review_flag_class_facts(text) TO ductus_app;

SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_identity;

-- migrate:down
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA app TO ductus_identity;
SET LOCAL ROLE ductus_identity;

DROP FUNCTION app.review_flag_class_facts(text);

CREATE OR REPLACE FUNCTION app.peer_review_overview_v2(p_assignment_id uuid)
 RETURNS TABLE(review_id uuid, reviewer_id uuid, reviewer_given_name text, reviewer_family_name text, author_id uuid, author_given_name text, author_family_name text, state text, moderated boolean, moderation text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $$
  SELECT coalesce(x.id, o.review_id), o.reviewer_id, o.reviewer_given_name, o.reviewer_family_name,
         o.author_id, o.author_given_name, o.author_family_name,
         CASE WHEN x.id IS NOT NULL AND d.decision IS NULL THEN 'submitted' ELSE o.state END,
         r.moderated, CASE WHEN x.id IS NOT NULL THEN coalesce(d.decision, 'awaiting') END
    FROM app.peer_review_overview($1) o
    JOIN institution.peer_review_allocation a ON a.assignment_id = $1 AND a.reviewer_id = o.reviewer_id
                                            AND a.author_id = o.author_id
    JOIN institution.peer_review_round r ON r.id = a.round_id
    LEFT JOIN LATERAL (SELECT m.id FROM institution.peer_review_attempt m WHERE m.task_id = a.id
                        ORDER BY m.attempt DESC LIMIT 1) x ON true
    LEFT JOIN institution.peer_review_decision d ON d.attempt_id = x.id
   ORDER BY o.reviewer_family_name, o.reviewer_given_name, o.reviewer_id,
            o.author_family_name, o.author_given_name, o.author_id
$$;

SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_identity;
GRANT CREATE ON SCHEMA collaboration TO ductus_identity;
SET LOCAL ROLE ductus_identity;

CREATE OR REPLACE FUNCTION collaboration.list_revision_requests_due(p_document_id text)
 RETURNS TABLE(request_id uuid, request_state text, request_version integer, request_row_seq bigint, anchor jsonb, version integer, instruction text, requested_revision bigint, opened_is_own boolean, opened_window timestamp with time zone, response_kind text, response_explanation text, response_revision bigint, response_is_own boolean, response_window timestamp with time zone, closed_as text, closed_is_own boolean, closed_window timestamp with time zone, accepted_revision bigint, accepted_range_hash text, due_at timestamp with time zone)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $$
  -- The access decision and the order are list_revision_requests'; the join
  -- only adds the due date of each row's request (the request id is unique).
  SELECT l.request_id, l.request_state, l.request_version, l.request_row_seq, l.anchor,
         l.version, l.instruction, l.requested_revision, l.opened_is_own, l.opened_window,
         l.response_kind, l.response_explanation, l.response_revision, l.response_is_own,
         l.response_window, l.closed_as, l.closed_is_own, l.closed_window,
         l.accepted_revision, l.accepted_range_hash, r.due_at
    FROM collaboration.list_revision_requests(p_document_id) WITH ORDINALITY AS l
    JOIN collaboration.revision_request r ON r.id = l.request_id
   ORDER BY l.ordinality
$$;

SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA collaboration FROM ductus_identity;
