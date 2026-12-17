-- migrate:up
-- SRV-ED-1 srv-ed-1-predlosci-plan-zapisnik (Ductus#2071, LAB-EDITOR
-- c.7666424185 §3): what the teacher editor package keeps only in the
-- browser goes to the server. Three additive parts; every table, function and
-- grant made before stays as it is.
--
-- (a) "Moji komentari": the comment bank (collaboration.comment_template,
--     teacher.comment-bank.*) already holds the templates. New is how often
--     each was used, so the editor can offer the most used ones: a count and
--     the time of the last use, raised by the author alone after a comment
--     made from the template is added.
--
--       collaboration.record_comment_template_use   the author counts one use
--       collaboration.list_comment_template_usage   the author's counts
--
-- (b) NAST-4 plan dorade: the teacher of the work confirms a revision plan
--     for one revision of the work, a list of 1 to 30 items (a text and an
--     optional block id). Each item then carries a chain of steps: the student
--     who owns the work answers (revised, or kept with an optional reason),
--     the teacher decides (accepted, or returned with a reason), and after a
--     return the student answers again. A plan, an item and a step are only
--     added, never changed or removed.
--
--       collaboration.revision_plan, revision_plan_item, revision_plan_step
--       collaboration.list_revision_plans    the plans of a work with steps
--       collaboration.create_revision_plan   the teacher confirms a plan
--       collaboration.add_revision_plan_step the next step of an item
--
-- (c) NAST-5 zapisnik: the consultation record, its additions, the agreed
--     tasks and the student's confirmation exist (20261121103000,
--     20261216130000, 20261221450000). New is the kind of an agreed task and
--     its deadline, kept beside the task and written with it.
--
--       collaboration.consultation_task_detail
--       collaboration.add_consultation_task_v2       a task with kind and deadline
--       collaboration.list_consultation_task_details the kinds and deadlines
--
-- Access: (a) the template's author only; (b) and (c) the relation to the
-- work, decided on every call by collaboration.consultation_relation (the
-- teacher of the work or the student who owns it, C-23). Another's, an
-- unknown or a malformed work, plan, item or template is the answer for a
-- missing one. Errors carry no input: ZD401 no session, ZD403 not allowed or
-- not there, ZD409 the state forbids the step, ZD422 invalid input.
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA collaboration TO ductus_identity;
SET LOCAL ROLE ductus_identity;

-- (a) -----------------------------------------------------------------------

-- Only record_comment_template_use writes them: the count and the time of
-- the last use rise together, so a count of 0 has no time.
ALTER TABLE collaboration.comment_template
  ADD COLUMN use_count integer NOT NULL DEFAULT 0,
  ADD COLUMN last_used_at timestamptz;

-- One more use of the caller's own template; the count stops at the largest
-- integer. One row: the count and the whole UTC minute of this use (D-24).
CREATE FUNCTION collaboration.record_comment_template_use(p_template_id uuid)
RETURNS TABLE (uses integer, last_used_minute timestamptz)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  actor record;
  v_uses integer;
  v_at timestamptz;
BEGIN
  SELECT * INTO actor FROM institution.require_actor();
  UPDATE collaboration.comment_template t
     SET use_count = CASE WHEN t.use_count < 2147483647 THEN t.use_count + 1 ELSE t.use_count END,
         last_used_at = clock_timestamp()
   WHERE t.id = p_template_id AND t.author_id = actor.user_id AND t.institution_id = actor.institution_id
  RETURNING t.use_count, pg_catalog.date_trunc('minute', t.last_used_at, 'UTC') INTO v_uses, v_at;
  IF v_uses IS NULL THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  RETURN QUERY SELECT v_uses, v_at;
END
$$;

-- The caller's templates with their counts, the most used first; a template
-- never used has 0 and no time.
CREATE FUNCTION collaboration.list_comment_template_usage()
RETURNS TABLE (template_id uuid, uses integer, last_used_minute timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  actor record;
BEGIN
  SELECT * INTO actor FROM institution.require_actor();
  RETURN QUERY
    SELECT t.id, t.use_count, pg_catalog.date_trunc('minute', t.last_used_at, 'UTC')
      FROM collaboration.comment_template t
     WHERE t.author_id = actor.user_id AND t.institution_id = actor.institution_id
     ORDER BY t.use_count DESC, t.last_used_at DESC NULLS LAST, t.created_at, t.id;
END
$$;

-- (b) -----------------------------------------------------------------------

-- No foreign key to evidence: the plan holds the scope of the work, as the
-- consultation record does; the revision is checked when the plan is made.
CREATE TABLE collaboration.revision_plan (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  institution_id uuid NOT NULL,
  document_id text NOT NULL CHECK (length(document_id) BETWEEN 1 AND 256),
  assignment_id uuid NOT NULL,
  owner_id uuid NOT NULL,
  revision bigint NOT NULL CHECK (revision >= 1),
  author_id uuid NOT NULL,
  -- clock_timestamp: rows made in one transaction still keep their order.
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (id, institution_id),
  FOREIGN KEY (assignment_id, institution_id) REFERENCES institution.assignment (id, institution_id),
  FOREIGN KEY (owner_id, institution_id) REFERENCES identity.user_account (id, institution_id),
  FOREIGN KEY (author_id, institution_id) REFERENCES identity.user_account (id, institution_id)
);
CREATE INDEX revision_plan_document_idx ON collaboration.revision_plan (document_id, institution_id, created_at);

CREATE TABLE collaboration.revision_plan_item (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  plan_id uuid NOT NULL,
  institution_id uuid NOT NULL,
  position smallint NOT NULL CHECK (position BETWEEN 1 AND 30),
  body text NOT NULL CHECK (collaboration.is_consultation_text(body, 1, 1000)),
  -- The block of the work the item is about (a block id, as a text anchor's nodeId).
  node_id text CHECK (node_id ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}$'),
  UNIQUE (id, institution_id),
  UNIQUE (plan_id, position),
  FOREIGN KEY (plan_id, institution_id) REFERENCES collaboration.revision_plan (id, institution_id)
);

-- The steps of an item in order: a response of the owning student (revised,
-- or kept with an optional reason) and a decision of the teacher (accepted,
-- or returned with a reason). Which step may follow is the function's.
CREATE TABLE collaboration.revision_plan_step (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  item_id uuid NOT NULL,
  institution_id uuid NOT NULL,
  seq smallint NOT NULL CHECK (seq BETWEEN 1 AND 200),
  kind text NOT NULL CHECK (kind IN ('response', 'decision')),
  state text NOT NULL,
  body text,
  author_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (item_id, seq),
  CONSTRAINT revision_plan_step_state CHECK (
    (kind = 'response' AND state IN ('revised', 'kept')
       AND (body IS NULL OR collaboration.is_consultation_text(body, 1, 2000)))
    OR (kind = 'decision' AND state = 'accepted' AND body IS NULL)
    OR (kind = 'decision' AND state = 'returned' AND collaboration.is_consultation_text(body, 1, 2000))
  ),
  FOREIGN KEY (item_id, institution_id) REFERENCES collaboration.revision_plan_item (id, institution_id),
  FOREIGN KEY (author_id, institution_id) REFERENCES identity.user_account (id, institution_id)
);

-- Forced RLS with only the owner's policy, as the record tables: the web role
-- has no privilege on the tables and goes through the functions alone.
ALTER TABLE collaboration.revision_plan ENABLE ROW LEVEL SECURITY;
ALTER TABLE collaboration.revision_plan FORCE ROW LEVEL SECURITY;
ALTER TABLE collaboration.revision_plan_item ENABLE ROW LEVEL SECURITY;
ALTER TABLE collaboration.revision_plan_item FORCE ROW LEVEL SECURITY;
ALTER TABLE collaboration.revision_plan_step ENABLE ROW LEVEL SECURITY;
ALTER TABLE collaboration.revision_plan_step FORCE ROW LEVEL SECURITY;
CREATE POLICY revision_plan_owner ON collaboration.revision_plan TO ductus_identity
  USING (true) WITH CHECK (true);
CREATE POLICY revision_plan_item_owner ON collaboration.revision_plan_item TO ductus_identity
  USING (true) WITH CHECK (true);
CREATE POLICY revision_plan_step_owner ON collaboration.revision_plan_step TO ductus_identity
  USING (true) WITH CHECK (true);

CREATE FUNCTION collaboration.refuse_revision_plan_change() RETURNS trigger
LANGUAGE plpgsql SET search_path = ''
AS $$
BEGIN
  RAISE EXCEPTION 'a revision plan is only added to' USING ERRCODE = 'ZD403';
END
$$;
REVOKE ALL ON FUNCTION collaboration.refuse_revision_plan_change() FROM PUBLIC;
CREATE TRIGGER revision_plan_append_only BEFORE UPDATE OR DELETE ON collaboration.revision_plan
  FOR EACH ROW EXECUTE FUNCTION collaboration.refuse_revision_plan_change();
CREATE TRIGGER revision_plan_no_truncate BEFORE TRUNCATE ON collaboration.revision_plan
  FOR EACH STATEMENT EXECUTE FUNCTION collaboration.refuse_revision_plan_change();
CREATE TRIGGER revision_plan_item_append_only BEFORE UPDATE OR DELETE ON collaboration.revision_plan_item
  FOR EACH ROW EXECUTE FUNCTION collaboration.refuse_revision_plan_change();
CREATE TRIGGER revision_plan_item_no_truncate BEFORE TRUNCATE ON collaboration.revision_plan_item
  FOR EACH STATEMENT EXECUTE FUNCTION collaboration.refuse_revision_plan_change();
CREATE TRIGGER revision_plan_step_append_only BEFORE UPDATE OR DELETE ON collaboration.revision_plan_step
  FOR EACH ROW EXECUTE FUNCTION collaboration.refuse_revision_plan_change();
CREATE TRIGGER revision_plan_step_no_truncate BEFORE TRUNCATE ON collaboration.revision_plan_step
  FOR EACH STATEMENT EXECUTE FUNCTION collaboration.refuse_revision_plan_change();

-- The plans of the work, oldest first, one row per item and step (an item
-- without a step has null step columns). The same rows for the student and
-- the teacher; no author id, and times as whole UTC minutes (D-24).
CREATE FUNCTION collaboration.list_revision_plans(p_document_id text)
RETURNS TABLE (plan_id uuid, plan_revision bigint, plan_minute timestamptz,
               item_id uuid, item_position smallint, item_body text, item_node text,
               step_seq smallint, step_kind text, step_state text, step_body text,
               step_minute timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  rel record;
BEGIN
  SELECT * INTO rel FROM collaboration.consultation_relation(p_document_id);
  RETURN QUERY
    SELECT p.id, p.revision, pg_catalog.date_trunc('minute', p.created_at, 'UTC'),
           i.id, i.position, i.body, i.node_id,
           s.seq, s.kind, s.state, s.body, pg_catalog.date_trunc('minute', s.created_at, 'UTC')
      FROM collaboration.revision_plan p
      JOIN collaboration.revision_plan_item i ON i.plan_id = p.id AND i.institution_id = p.institution_id
      LEFT JOIN collaboration.revision_plan_step s ON s.item_id = i.id AND s.institution_id = i.institution_id
     WHERE p.document_id = p_document_id AND p.institution_id = rel.institution_id
     ORDER BY p.created_at, p.id, i.position, s.seq;
END
$$;

-- The teacher of the work confirms a plan for a revision of the same work:
-- p_items a JSON array of 1 to 30 objects {text, nodeId?}. At most 100 plans
-- a work. One row per item, in order, with the plan's id and minute.
CREATE FUNCTION collaboration.create_revision_plan(p_document_id text, p_revision bigint, p_items jsonb)
RETURNS TABLE (plan_id uuid, plan_minute timestamptz, item_id uuid, item_position smallint)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  rel record;
  scope record;
  v_plan uuid;
  v_at timestamptz;
BEGIN
  SELECT * INTO rel FROM collaboration.consultation_relation(p_document_id);
  IF rel.role <> 'teacher' THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  -- Checked before the table constraints, whose errors would quote the row.
  IF p_revision IS NULL OR p_revision < 1
     OR NOT collaboration.consultation_revision_exists(p_document_id, p_revision)
     OR p_items IS NULL OR jsonb_typeof(p_items) <> 'array'
     OR jsonb_array_length(p_items) NOT BETWEEN 1 AND 30
     OR EXISTS (
       SELECT 1 FROM jsonb_array_elements(p_items) e(item)
        WHERE jsonb_typeof(e.item) <> 'object'
           OR (e.item - 'text' - 'nodeId') <> '{}'::jsonb
           OR jsonb_typeof(e.item -> 'text') IS DISTINCT FROM 'string'
           OR NOT coalesce(collaboration.is_consultation_text(e.item ->> 'text', 1, 1000), false)
           OR (e.item ? 'nodeId' AND jsonb_typeof(e.item -> 'nodeId') <> 'null'
               AND (jsonb_typeof(e.item -> 'nodeId') <> 'string'
                    OR (e.item ->> 'nodeId') !~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}$'))
     ) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  IF (SELECT count(*) FROM collaboration.revision_plan p
       WHERE p.document_id = p_document_id AND p.institution_id = rel.institution_id) >= 100 THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  SELECT * INTO scope FROM collaboration.document_scope(p_document_id);
  INSERT INTO collaboration.revision_plan (institution_id, document_id, assignment_id, owner_id, revision, author_id)
  VALUES (rel.institution_id, p_document_id, scope.assignment_id, scope.principal_id, p_revision, rel.user_id)
  RETURNING id, pg_catalog.date_trunc('minute', created_at, 'UTC') INTO v_plan, v_at;
  INSERT INTO collaboration.revision_plan_item (plan_id, institution_id, position, body, node_id)
  SELECT v_plan, rel.institution_id, e.ord::smallint, e.item ->> 'text',
         CASE WHEN jsonb_typeof(e.item -> 'nodeId') = 'string' THEN e.item ->> 'nodeId' END
    FROM jsonb_array_elements(p_items) WITH ORDINALITY e(item, ord);
  RETURN QUERY
    SELECT v_plan, v_at, i.id, i.position
      FROM collaboration.revision_plan_item i
     WHERE i.plan_id = v_plan AND i.institution_id = rel.institution_id
     ORDER BY i.position;
END
$$;

-- The next step of an item of a plan of the work. A response only by the
-- owning student, when the item has no step yet or its last step returned it;
-- a decision only by the teacher of the work, when the last step is a
-- response. Any other order is ZD409; after an acceptance nothing follows.
-- One row: the number of the step and its whole UTC minute.
CREATE FUNCTION collaboration.add_revision_plan_step(
  p_document_id text, p_plan_id uuid, p_item_id uuid, p_kind text, p_state text, p_body text
) RETURNS TABLE (step_seq smallint, step_minute timestamptz)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  rel record;
  it record;
  last record;
  v_seq integer;
  v_at timestamptz;
BEGIN
  SELECT * INTO rel FROM collaboration.consultation_relation(p_document_id);
  IF p_kind IS NULL OR p_kind NOT IN ('response', 'decision') THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  -- The student answers, the teacher decides; the other side reads as a missing item.
  IF (p_kind = 'response' AND rel.role <> 'student') OR (p_kind = 'decision' AND rel.role <> 'teacher') THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  SELECT i.id, i.institution_id INTO it
    FROM collaboration.revision_plan_item i
    JOIN collaboration.revision_plan p ON p.id = i.plan_id AND p.institution_id = i.institution_id
   WHERE i.id = p_item_id AND i.plan_id = p_plan_id
     AND p.document_id = p_document_id AND p.institution_id = rel.institution_id
   FOR UPDATE OF i;
  IF it.id IS NULL THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  IF p_state IS NULL
     OR (p_kind = 'response' AND (p_state NOT IN ('revised', 'kept')
         OR (p_body IS NOT NULL AND NOT coalesce(collaboration.is_consultation_text(p_body, 1, 2000), false))))
     OR (p_kind = 'decision' AND (p_state NOT IN ('accepted', 'returned')
         OR (p_state = 'accepted' AND p_body IS NOT NULL)
         OR (p_state = 'returned' AND NOT coalesce(collaboration.is_consultation_text(p_body, 1, 2000), false)))) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  SELECT s.seq, s.kind, s.state INTO last FROM collaboration.revision_plan_step s
   WHERE s.item_id = it.id AND s.institution_id = it.institution_id
   ORDER BY s.seq DESC LIMIT 1;
  IF (p_kind = 'response' AND last.seq IS NOT NULL AND NOT (last.kind = 'decision' AND last.state = 'returned'))
     OR (p_kind = 'decision' AND last.kind IS DISTINCT FROM 'response')
     OR coalesce(last.seq, 0) >= 200 THEN
    RAISE EXCEPTION 'out of order' USING ERRCODE = 'ZD409';
  END IF;
  v_seq := coalesce(last.seq, 0) + 1;
  INSERT INTO collaboration.revision_plan_step (item_id, institution_id, seq, kind, state, body, author_id)
  VALUES (it.id, it.institution_id, v_seq, p_kind, p_state, p_body, rel.user_id)
  RETURNING pg_catalog.date_trunc('minute', created_at, 'UTC') INTO v_at;
  RETURN QUERY SELECT v_seq::smallint, v_at;
END
$$;

-- (c) -----------------------------------------------------------------------

-- The kind and deadline of an agreed task, written with the task and never
-- changed. A task made by the first function has no row here.
CREATE TABLE collaboration.consultation_task_detail (
  task_id uuid PRIMARY KEY,
  institution_id uuid NOT NULL,
  kind text CHECK (kind IN ('agreement', 'student_task', 'teacher_task', 'open_question')),
  due_on date,
  CHECK (kind IS NOT NULL OR due_on IS NOT NULL),
  FOREIGN KEY (task_id, institution_id) REFERENCES collaboration.consultation_task (id, institution_id)
);
ALTER TABLE collaboration.consultation_task_detail ENABLE ROW LEVEL SECURITY;
ALTER TABLE collaboration.consultation_task_detail FORCE ROW LEVEL SECURITY;
CREATE POLICY consultation_task_detail_owner ON collaboration.consultation_task_detail TO ductus_identity
  USING (true) WITH CHECK (true);
CREATE TRIGGER consultation_task_detail_append_only BEFORE UPDATE OR DELETE ON collaboration.consultation_task_detail
  FOR EACH ROW EXECUTE FUNCTION collaboration.refuse_consultation_change();
CREATE TRIGGER consultation_task_detail_no_truncate BEFORE TRUNCATE ON collaboration.consultation_task_detail
  FOR EACH STATEMENT EXECUTE FUNCTION collaboration.refuse_consultation_change();

-- As add_consultation_task (the teacher of the work, at most 20 a record),
-- with an optional kind and an optional deadline: a day from the day the
-- meeting was held to five years after it. Returns the task id.
CREATE FUNCTION collaboration.add_consultation_task_v2(
  p_document_id text, p_record_id uuid, p_body text, p_kind text, p_due_on date
) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_id uuid;
  v_held date;
BEGIN
  -- Access, the record of this work, the text and the limit; an error below
  -- undoes the task with the statement.
  v_id := collaboration.add_consultation_task(p_document_id, p_record_id, p_body);
  SELECT r.held_on INTO v_held FROM collaboration.consultation_record r WHERE r.id = p_record_id;
  IF (p_kind IS NOT NULL AND p_kind NOT IN ('agreement', 'student_task', 'teacher_task', 'open_question'))
     OR (p_due_on IS NOT NULL AND (p_due_on < v_held OR p_due_on > (v_held + interval '5 years')::date)) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  IF p_kind IS NOT NULL OR p_due_on IS NOT NULL THEN
    INSERT INTO collaboration.consultation_task_detail (task_id, institution_id, kind, due_on)
    SELECT t.id, t.institution_id, p_kind, p_due_on FROM collaboration.consultation_task t WHERE t.id = v_id;
  END IF;
  RETURN v_id;
END
$$;

-- The kinds and deadlines of the agreed tasks of the work; tasks without
-- either have no row. The same rows for the student and the teacher.
CREATE FUNCTION collaboration.list_consultation_task_details(p_document_id text)
RETURNS TABLE (task_id uuid, kind text, due_on date)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  rel record;
BEGIN
  SELECT * INTO rel FROM collaboration.consultation_relation(p_document_id);
  RETURN QUERY
    SELECT d.task_id, d.kind, d.due_on
      FROM collaboration.consultation_task_detail d
      JOIN collaboration.consultation_task t ON t.id = d.task_id AND t.institution_id = d.institution_id
      JOIN collaboration.consultation_record r ON r.id = t.record_id AND r.institution_id = t.institution_id
     WHERE r.document_id = p_document_id AND r.institution_id = rel.institution_id
     ORDER BY r.held_on, r.created_at, r.id, t.position;
END
$$;

REVOKE ALL ON FUNCTION
  collaboration.record_comment_template_use(uuid),
  collaboration.list_comment_template_usage(),
  collaboration.list_revision_plans(text),
  collaboration.create_revision_plan(text, bigint, jsonb),
  collaboration.add_revision_plan_step(text, uuid, uuid, text, text, text),
  collaboration.add_consultation_task_v2(text, uuid, text, text, date),
  collaboration.list_consultation_task_details(text)
FROM PUBLIC;
GRANT EXECUTE ON FUNCTION
  collaboration.record_comment_template_use(uuid),
  collaboration.list_comment_template_usage(),
  collaboration.list_revision_plans(text),
  collaboration.create_revision_plan(text, bigint, jsonb),
  collaboration.add_revision_plan_step(text, uuid, uuid, text, text, text),
  collaboration.add_consultation_task_v2(text, uuid, text, text, date),
  collaboration.list_consultation_task_details(text)
TO ductus_app;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA collaboration FROM ductus_identity;
RESET ROLE;
SET LOCAL ROLE ductus_migrator;

-- migrate:down
-- Local only; staging and production only go forward (docs/BACKEND.md §6).
-- Counts, plans and task details written since this migration are lost.
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA collaboration TO ductus_identity;
SET LOCAL ROLE ductus_identity;
DROP FUNCTION collaboration.list_consultation_task_details(text);
DROP FUNCTION collaboration.add_consultation_task_v2(text, uuid, text, text, date);
DROP TABLE collaboration.consultation_task_detail;
DROP FUNCTION collaboration.add_revision_plan_step(text, uuid, uuid, text, text, text);
DROP FUNCTION collaboration.create_revision_plan(text, bigint, jsonb);
DROP FUNCTION collaboration.list_revision_plans(text);
DROP TABLE collaboration.revision_plan_step;
DROP TABLE collaboration.revision_plan_item;
DROP TABLE collaboration.revision_plan;
DROP FUNCTION collaboration.refuse_revision_plan_change();
DROP FUNCTION collaboration.list_comment_template_usage();
DROP FUNCTION collaboration.record_comment_template_use(uuid);
ALTER TABLE collaboration.comment_template
  DROP COLUMN last_used_at, DROP COLUMN use_count;
RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA collaboration FROM ductus_identity;
RESET ROLE;
SET LOCAL ROLE ductus_migrator;
