-- migrate:up
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA collaboration TO ductus_identity;
SET LOCAL ROLE ductus_identity;

-- Historical items remain unlinked. Never infer a thread from a shared paragraph.
ALTER TABLE collaboration.revision_plan_item ADD COLUMN thread_id uuid,
  ADD CONSTRAINT revision_plan_item_thread_fk FOREIGN KEY (thread_id, institution_id)
  REFERENCES collaboration.comment_thread (id, institution_id) NOT VALID;

CREATE OR REPLACE FUNCTION collaboration.create_revision_plan(p_document_id text, p_revision bigint, p_items jsonb)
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
           OR (e.item - 'text' - 'nodeId' - 'threadId') <> '{}'::jsonb
           OR (e.item ? 'threadId' AND NOT EXISTS (
                 SELECT 1 FROM collaboration.comment_thread t
                   JOIN collaboration.comment c ON c.thread_id = t.id AND c.institution_id = t.institution_id
                  WHERE t.institution_id = rel.institution_id AND t.document_id = p_document_id
                    AND t.id::text = e.item ->> 'threadId'
                    AND (t.revision IS NULL OR t.revision <= p_revision)
                    AND (t.anchor ->> 'nodeId') IS NOT DISTINCT FROM (e.item ->> 'nodeId')
                    AND c.position = 1 AND c.author_role = 'teacher' AND c.deleted_at IS NULL
               ))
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
  INSERT INTO collaboration.revision_plan_item (plan_id, institution_id, position, body, node_id, thread_id)
  SELECT v_plan, rel.institution_id, e.ord::smallint, e.item ->> 'text',
         CASE WHEN jsonb_typeof(e.item -> 'nodeId') = 'string' THEN e.item ->> 'nodeId' END, (e.item ->> 'threadId')::uuid
    FROM jsonb_array_elements(p_items) WITH ORDINALITY e(item, ord);
  RETURN QUERY
    SELECT v_plan, v_at, i.id, i.position
      FROM collaboration.revision_plan_item i
     WHERE i.plan_id = v_plan AND i.institution_id = rel.institution_id
     ORDER BY i.position;
END
$$;

CREATE FUNCTION collaboration.list_revision_plans_v2(p_document_id text)
RETURNS TABLE (plan_id uuid, plan_revision bigint, plan_minute timestamptz,
               item_id uuid, item_position smallint, item_body text, item_node text, source_thread uuid,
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
           i.id, i.position, i.body, i.node_id, i.thread_id,
           s.seq, s.kind, s.state, s.body, pg_catalog.date_trunc('minute', s.created_at, 'UTC')
      FROM collaboration.revision_plan p
      JOIN collaboration.revision_plan_item i ON i.plan_id = p.id AND i.institution_id = p.institution_id
      LEFT JOIN collaboration.revision_plan_step s ON s.item_id = i.id AND s.institution_id = i.institution_id
     WHERE p.document_id = p_document_id AND p.institution_id = rel.institution_id
     ORDER BY p.created_at, p.id, i.position, s.seq;
END
$$;

REVOKE ALL ON FUNCTION collaboration.list_revision_plans_v2(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION collaboration.list_revision_plans_v2(text) TO ductus_app;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA collaboration FROM ductus_identity;

-- migrate:down
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA collaboration TO ductus_identity;
SET LOCAL ROLE ductus_identity;

CREATE OR REPLACE FUNCTION collaboration.create_revision_plan(p_document_id text, p_revision bigint, p_items jsonb)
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

DROP FUNCTION collaboration.list_revision_plans_v2(text);
ALTER TABLE collaboration.revision_plan_item DROP COLUMN thread_id;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA collaboration FROM ductus_identity;
