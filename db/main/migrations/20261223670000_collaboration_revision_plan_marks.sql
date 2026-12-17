-- migrate:up
-- SRV-PLAN-DORADE (Ductus#2071; Lab-editor proposal of 12 Dec 2026,
-- c.7660784257, B.8, from the prototype of the teacher's review, DAN-1622):
-- the revision plan with marked comments, built on what exists, not beside it.
--
--   * The plan is the NAST-4 revision plan (20261223420000,
--     collaboration.revision_plan and revision_plan_item): the teacher of the
--     work confirms it and the student who owns the work reads it
--     (work.revision-plans.get). Nothing of it changes here.
--   * New, the mark of an item (collaboration.revision_plan_mark): a label and
--     a priority, closed sets, and optionally the revision request of the same
--     work the item comes from (an open or reopened one). The teacher confirms
--     a plan with its marks in one call (create_marked_revision_plan), which
--     makes the plan through create_revision_plan itself and then adds the
--     marks; both sides read them (list_revision_plan_marks).
--   * New, the student's request for a new review of the newest plan
--     (collaboration.revision_plan_review): it is collaboration.send_revision
--     (20261220180000) itself, under the same lock, so it opens the next round
--     of the work with the same counter and the same rule (a round needs a
--     request opened or reopened since the previous one); the review row only
--     ties that round to the plan, one round per plan.
--
-- A mark and a review are only added, never changed or removed, as the plan
-- they belong to. Nothing here writes the document, a revision, a segment, a
-- receipt, a hash, a request or its versions.
--
-- Who (C-23, from the relation, never from the role alone;
-- collaboration.consultation_relation as the plan functions): the teacher of
-- the work confirms, the student who owns the work asks for the review, both
-- read. The other side, nobody, an unknown and a malformed work are ZD403 (the
-- route answers 404, as the plan routes). A plan of another work is ZD403 too.
--
-- Errors in check order: ZD401 no session, ZD403 no relation or the other
-- side, ZD422 invalid input (a request that is not an open or reopened request
-- of the same work included), ZD409 a review of a plan that is not the newest
-- or already has one, a submitted work, and every ZD409 of send_revision.
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA collaboration TO ductus_identity;
SET LOCAL ROLE ductus_identity;

-- The mark of one item of a plan. No foreign key to the request: the
-- retention delete of the requests (delete_revision_requests) must not be
-- blocked by a plan that is only added to; the request is checked when the
-- plan is confirmed.
CREATE TABLE collaboration.revision_plan_mark (
  item_id uuid PRIMARY KEY,
  plan_id uuid NOT NULL,
  institution_id uuid NOT NULL,
  document_id text NOT NULL CHECK (length(document_id) BETWEEN 1 AND 256),
  request_id uuid,
  label text NOT NULL CHECK (label IN ('content', 'structure', 'sources', 'language', 'formatting')),
  priority text NOT NULL CHECK (priority IN ('required', 'recommended', 'optional')),
  -- One item per request in a plan; items without a request are any number.
  UNIQUE (plan_id, request_id),
  FOREIGN KEY (item_id, institution_id) REFERENCES collaboration.revision_plan_item (id, institution_id),
  FOREIGN KEY (plan_id, institution_id) REFERENCES collaboration.revision_plan (id, institution_id)
);
CREATE INDEX revision_plan_mark_document_idx ON collaboration.revision_plan_mark (document_id, institution_id);

-- The student's request for a new review of one plan: the round it opened.
CREATE TABLE collaboration.revision_plan_review (
  plan_id uuid PRIMARY KEY,
  institution_id uuid NOT NULL,
  document_id text NOT NULL CHECK (length(document_id) BETWEEN 1 AND 256),
  round integer NOT NULL CHECK (round BETWEEN 1 AND 1000),
  author_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (document_id, institution_id, round),
  FOREIGN KEY (plan_id, institution_id) REFERENCES collaboration.revision_plan (id, institution_id),
  FOREIGN KEY (author_id, institution_id) REFERENCES identity.user_account (id, institution_id)
);

-- Forced RLS with only the owner's policy, as the plan tables: the web role
-- has no privilege on the tables and goes through the functions alone.
ALTER TABLE collaboration.revision_plan_mark ENABLE ROW LEVEL SECURITY;
ALTER TABLE collaboration.revision_plan_mark FORCE ROW LEVEL SECURITY;
ALTER TABLE collaboration.revision_plan_review ENABLE ROW LEVEL SECURITY;
ALTER TABLE collaboration.revision_plan_review FORCE ROW LEVEL SECURITY;
CREATE POLICY revision_plan_mark_owner ON collaboration.revision_plan_mark TO ductus_identity
  USING (true) WITH CHECK (true);
CREATE POLICY revision_plan_review_owner ON collaboration.revision_plan_review TO ductus_identity
  USING (true) WITH CHECK (true);

-- Only added to, as the plan (refuse_revision_plan_change of 20261223420000).
CREATE TRIGGER revision_plan_mark_append_only BEFORE UPDATE OR DELETE ON collaboration.revision_plan_mark
  FOR EACH ROW EXECUTE FUNCTION collaboration.refuse_revision_plan_change();
CREATE TRIGGER revision_plan_mark_no_truncate BEFORE TRUNCATE ON collaboration.revision_plan_mark
  FOR EACH STATEMENT EXECUTE FUNCTION collaboration.refuse_revision_plan_change();
CREATE TRIGGER revision_plan_review_append_only BEFORE UPDATE OR DELETE ON collaboration.revision_plan_review
  FOR EACH ROW EXECUTE FUNCTION collaboration.refuse_revision_plan_change();
CREATE TRIGGER revision_plan_review_no_truncate BEFORE TRUNCATE ON collaboration.revision_plan_review
  FOR EACH STATEMENT EXECUTE FUNCTION collaboration.refuse_revision_plan_change();

-- The teacher of the work confirms a plan with marked items: p_items a JSON
-- array of 1 to 30 objects {text, nodeId?, requestId?, label, priority}.
-- text and nodeId are create_revision_plan's (its checks, its limits); label
-- and priority are required; requestId, when not null, names a distinct open
-- or reopened revision request of the same work. The send lock is taken first
-- (it waits for every request writer of the work), so a request's state
-- cannot change between the check and the plan. One row per item, in order,
-- as create_revision_plan.
CREATE FUNCTION collaboration.create_marked_revision_plan(p_document_id text, p_revision bigint, p_items jsonb)
RETURNS TABLE (plan_id uuid, plan_minute timestamptz, item_id uuid, item_position smallint)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
#variable_conflict use_column
DECLARE
  rel record;
  c record;
  v_item jsonb;
BEGIN
  SELECT * INTO rel FROM collaboration.consultation_relation(p_document_id);
  IF rel.role <> 'teacher' THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  -- The marks' part of the input; the rest is create_revision_plan's.
  IF p_items IS NULL OR jsonb_typeof(p_items) <> 'array'
     OR jsonb_array_length(p_items) NOT BETWEEN 1 AND 30
     OR EXISTS (
       SELECT 1 FROM jsonb_array_elements(p_items) e(item)
        WHERE jsonb_typeof(e.item) <> 'object'
           OR (e.item - 'text' - 'nodeId' - 'requestId' - 'label' - 'priority') <> '{}'::jsonb
           OR jsonb_typeof(e.item -> 'label') IS DISTINCT FROM 'string'
           OR (e.item ->> 'label') NOT IN ('content', 'structure', 'sources', 'language', 'formatting')
           OR jsonb_typeof(e.item -> 'priority') IS DISTINCT FROM 'string'
           OR (e.item ->> 'priority') NOT IN ('required', 'recommended', 'optional')
           OR (e.item ? 'requestId' AND jsonb_typeof(e.item -> 'requestId') <> 'null'
               AND (jsonb_typeof(e.item -> 'requestId') <> 'string'
                    OR (e.item ->> 'requestId') !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'))
     )
     OR (SELECT count(*) <> count(DISTINCT e.item ->> 'requestId')
           FROM jsonb_array_elements(p_items) e(item)
          WHERE jsonb_typeof(e.item -> 'requestId') = 'string') THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  PERFORM collaboration.lock_document_for_send(p_document_id);
  IF EXISTS (
    SELECT 1 FROM jsonb_array_elements(p_items) e(item)
     WHERE jsonb_typeof(e.item -> 'requestId') = 'string'
       AND NOT EXISTS (
         SELECT 1 FROM collaboration.revision_request r
          WHERE r.id = (e.item ->> 'requestId')::uuid
            AND r.document_id = p_document_id AND r.institution_id = rel.institution_id
            AND r.state IN ('open', 'reopened'))
  ) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  FOR c IN
    SELECT made.plan_id, made.plan_minute, made.item_id, made.item_position
      FROM collaboration.create_revision_plan(
             p_document_id, p_revision,
             (SELECT jsonb_agg(e.item - 'requestId' - 'label' - 'priority' ORDER BY e.ord)
                FROM jsonb_array_elements(p_items) WITH ORDINALITY e(item, ord))) made
     ORDER BY made.item_position
  LOOP
    v_item := p_items -> (c.item_position - 1);
    INSERT INTO collaboration.revision_plan_mark
      (item_id, plan_id, institution_id, document_id, request_id, label, priority)
    VALUES (c.item_id, c.plan_id, rel.institution_id, p_document_id,
            CASE WHEN jsonb_typeof(v_item -> 'requestId') = 'string' THEN (v_item ->> 'requestId')::uuid END,
            v_item ->> 'label', v_item ->> 'priority');
    plan_id := c.plan_id;
    plan_minute := c.plan_minute;
    item_id := c.item_id;
    item_position := c.item_position;
    RETURN NEXT;
  END LOOP;
END
$$;
REVOKE ALL ON FUNCTION collaboration.create_marked_revision_plan(text, bigint, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION collaboration.create_marked_revision_plan(text, bigint, jsonb) TO ductus_app;

-- The marks of every plan of the work, by plan and item position. The same
-- rows for the student and the teacher; no author.
CREATE FUNCTION collaboration.list_revision_plan_marks(p_document_id text)
RETURNS TABLE (plan_id uuid, item_id uuid, request_id uuid, label text, priority text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
#variable_conflict use_column
DECLARE
  rel record;
BEGIN
  SELECT * INTO rel FROM collaboration.consultation_relation(p_document_id);
  RETURN QUERY
    SELECT k.plan_id, k.item_id, k.request_id, k.label, k.priority
      FROM collaboration.revision_plan_mark k
      JOIN collaboration.revision_plan p ON p.id = k.plan_id AND p.institution_id = k.institution_id
      JOIN collaboration.revision_plan_item i ON i.id = k.item_id AND i.institution_id = k.institution_id
     WHERE k.document_id = p_document_id AND k.institution_id = rel.institution_id
     ORDER BY p.created_at, p.id, i.position;
END
$$;
REVOKE ALL ON FUNCTION collaboration.list_revision_plan_marks(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION collaboration.list_revision_plan_marks(text) TO ductus_app;

-- The review requests of the work's plans, oldest first: the plan, the round
-- it opened and its whole UTC minute (D-24). The same rows for both sides.
CREATE FUNCTION collaboration.list_revision_plan_reviews(p_document_id text)
RETURNS TABLE (plan_id uuid, round integer, review_minute timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
#variable_conflict use_column
DECLARE
  rel record;
BEGIN
  SELECT * INTO rel FROM collaboration.consultation_relation(p_document_id);
  RETURN QUERY
    SELECT v.plan_id, v.round, pg_catalog.date_trunc('minute', v.created_at, 'UTC')
      FROM collaboration.revision_plan_review v
     WHERE v.document_id = p_document_id AND v.institution_id = rel.institution_id
     ORDER BY v.round;
END
$$;
REVOKE ALL ON FUNCTION collaboration.list_revision_plan_reviews(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION collaboration.list_revision_plan_reviews(text) TO ductus_app;

-- The student who owns the work asks for a new review of the newest plan of
-- the work, with an optional message to the teacher (the revision text rule).
-- Order: relation, message, the send lock, the plan of this work, newest and
-- without a review, then send_revision (its own checks again: submitted, a
-- request opened or reopened since the previous round) and the review row.
CREATE FUNCTION collaboration.request_revision_plan_review(p_document_id text, p_plan_id uuid, p_message text)
RETURNS TABLE (round integer, review_minute timestamptz)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
#variable_conflict use_column
DECLARE
  rel record;
  v_newest uuid;
  v_round integer;
  v_at timestamptz;
BEGIN
  SELECT * INTO rel FROM collaboration.consultation_relation(p_document_id);
  IF rel.role <> 'student' THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  IF p_message IS NOT NULL AND NOT coalesce(collaboration.is_revision_text(p_message), false) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  PERFORM collaboration.lock_document_for_send(p_document_id);
  PERFORM 1 FROM collaboration.revision_plan p
   WHERE p.id = p_plan_id AND p.document_id = p_document_id AND p.institution_id = rel.institution_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  SELECT p.id INTO v_newest FROM collaboration.revision_plan p
   WHERE p.document_id = p_document_id AND p.institution_id = rel.institution_id
   ORDER BY p.created_at DESC, p.id DESC LIMIT 1;
  IF v_newest <> p_plan_id OR EXISTS (
    SELECT 1 FROM collaboration.revision_plan_review v WHERE v.plan_id = p_plan_id
  ) THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = 'ZD409';
  END IF;
  SELECT s.round INTO v_round FROM collaboration.send_revision(p_document_id, p_message) s;
  INSERT INTO collaboration.revision_plan_review (plan_id, institution_id, document_id, round, author_id)
  VALUES (p_plan_id, rel.institution_id, p_document_id, v_round, rel.user_id)
  RETURNING pg_catalog.date_trunc('minute', created_at, 'UTC') INTO v_at;
  RETURN QUERY SELECT v_round, v_at;
END
$$;
REVOKE ALL ON FUNCTION collaboration.request_revision_plan_review(text, uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION collaboration.request_revision_plan_review(text, uuid, text) TO ductus_app;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA collaboration FROM ductus_identity;

-- migrate:down
-- Local only; staging and production only go forward (docs/BACKEND.md §6).
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA collaboration TO ductus_identity;
SET LOCAL ROLE ductus_identity;
DROP FUNCTION collaboration.request_revision_plan_review(text, uuid, text);
DROP FUNCTION collaboration.list_revision_plan_reviews(text);
DROP FUNCTION collaboration.list_revision_plan_marks(text);
DROP FUNCTION collaboration.create_marked_revision_plan(text, bigint, jsonb);
DROP TABLE collaboration.revision_plan_review;
DROP TABLE collaboration.revision_plan_mark;
RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA collaboration FROM ductus_identity;
