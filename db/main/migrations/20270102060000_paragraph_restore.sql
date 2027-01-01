-- 3-R19: the server records that a revision put back one paragraph of an
-- earlier one, next to the revision, as evidence.revision_restore does for a
-- whole version. The evidence format and the stored work are unchanged: the
-- paragraph is an ordinary change of the author; this row only says which
-- earlier revision it came from.
--
-- The client names the earlier revision, the revision that holds the paragraph
-- again and the paragraph. None of them is believed: the signed receipt of the
-- exact revision and the stored texts decide. Recorded only when
--   * the paragraph stands in both revisions with the same content;
--   * the revision just before the restoring one does not hold it at all.
-- A paragraph changed before the save, or one that never left, gets
-- no_matching_revision: a label the server cannot verify is never written.
--
-- Only the owning student records; anyone else, a malformed id and a missing
-- document get the same not_found (C-23). The owner and the teacher read the
-- marks with the replay (app.read_replay_paragraph_restores), which logs the
-- teacher's read and answers only a record that ends at its head.
-- migrate:up

SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA evidence, app TO ductus_evidence;
GRANT CREATE ON SCHEMA app TO ductus_identity;

SET LOCAL ROLE ductus_evidence;

CREATE TABLE evidence.paragraph_restore (
  document_id text NOT NULL,
  institution_id uuid NOT NULL,
  revision bigint NOT NULL CHECK (revision BETWEEN 2 AND 9007199254740991),
  block_id uuid NOT NULL,
  restored_from_revision bigint NOT NULL CHECK (restored_from_revision BETWEEN 1 AND 9007199254740991),
  principal_id uuid NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  PRIMARY KEY (document_id, institution_id, revision, block_id),
  CHECK (restored_from_revision < revision),
  FOREIGN KEY (document_id, institution_id, revision)
    REFERENCES evidence.document_revision (document_id, institution_id, revision),
  FOREIGN KEY (document_id, institution_id, restored_from_revision)
    REFERENCES evidence.document_revision (document_id, institution_id, revision)
);
CREATE INDEX paragraph_restore_from
  ON evidence.paragraph_restore (document_id, institution_id, restored_from_revision);

CREATE TRIGGER paragraph_restore_immutable BEFORE UPDATE OR DELETE ON evidence.paragraph_restore
  FOR EACH ROW EXECUTE FUNCTION evidence.reject_append_only_change();
CREATE TRIGGER paragraph_restore_no_truncate BEFORE TRUNCATE ON evidence.paragraph_restore
  FOR EACH STATEMENT EXECUTE FUNCTION evidence.reject_append_only_change();

ALTER TABLE evidence.paragraph_restore ENABLE ROW LEVEL SECURITY;
ALTER TABLE evidence.paragraph_restore FORCE ROW LEVEL SECURITY;
CREATE POLICY evidence_paragraph_restore_owner ON evidence.paragraph_restore
  TO ductus_evidence USING (true) WITH CHECK (true);

-- The content of one paragraph of a document: of exactly one paragraph in the
-- body of the work with this id, NULL otherwise.
CREATE FUNCTION app.paragraph_content(p_document jsonb, p_block_id uuid) RETURNS jsonb
LANGUAGE sql IMMUTABLE SET search_path = ''
AS $$
  SELECT CASE WHEN count(*) = 1 THEN min((n.node -> 'children')::text)::jsonb END
    FROM pg_catalog.jsonb_array_elements(
           CASE WHEN pg_catalog.jsonb_typeof(p_document -> 'nodes') = 'array'
                THEN p_document -> 'nodes' ELSE '[]'::jsonb END) AS n (node)
   WHERE n.node ->> 'type' = 'paragraph' AND n.node ->> 'id' = p_block_id::text
$$;
REVOKE ALL ON FUNCTION app.paragraph_content(jsonb, uuid) FROM PUBLIC;

-- The record of the actor's own document: identity and institution come from
-- current_actor(), never a parameter. The caller has already checked that the
-- actor is the owning student and that the numbers are in order.
CREATE FUNCTION app.paragraph_restore_record(p_document_id text, p_from_revision bigint, p_revision bigint,
                                             p_block_id uuid)
RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_actor record;
  v_body text;
  v_from jsonb;
  v_target jsonb;
  v_before jsonb;
  v_text jsonb;
BEGIN
  SELECT a.institution_id, a.user_id INTO v_actor FROM app.current_actor() a;
  IF NOT EXISTS (
    SELECT 1 FROM evidence.document d
    JOIN evidence.document_revision source
      ON source.document_id = d.id AND source.institution_id = d.institution_id
    JOIN evidence.document_revision target
      ON target.document_id = d.id AND target.institution_id = d.institution_id
    JOIN evidence.package p
      ON p.document_id = target.document_id AND p.institution_id = target.institution_id
      AND p.principal_id = target.principal_id
    JOIN evidence.receipt receipt
      ON receipt.evidence_package_id = p.id AND receipt.institution_id = p.institution_id
      AND receipt.principal_id = target.principal_id
    WHERE d.id = p_document_id AND d.institution_id = v_actor.institution_id AND d.principal_id = v_actor.user_id
      AND source.revision = p_from_revision AND target.revision = p_revision AND p_revision > p_from_revision
      AND source.principal_id = v_actor.user_id AND target.principal_id = v_actor.user_id
      AND receipt.status = 'signed'
      AND receipt.receipt_payload::jsonb->>'documentId' = target.document_id
      AND receipt.receipt_payload::jsonb->>'revision' = target.revision::text
  ) THEN
    RETURN 'no_matching_revision';
  END IF;
  -- The three stored texts. One that is no longer kept proves nothing.
  SELECT c.body INTO v_body FROM evidence.document_checkpoint c
   WHERE c.document_id = p_document_id AND c.institution_id = v_actor.institution_id AND c.revision = p_from_revision;
  v_from := CASE WHEN pg_catalog.pg_input_is_valid(v_body, 'jsonb') THEN v_body::jsonb END;
  SELECT c.body INTO v_body FROM evidence.document_checkpoint c
   WHERE c.document_id = p_document_id AND c.institution_id = v_actor.institution_id AND c.revision = p_revision;
  v_target := CASE WHEN pg_catalog.pg_input_is_valid(v_body, 'jsonb') THEN v_body::jsonb END;
  SELECT c.body INTO v_body FROM evidence.document_checkpoint c
   WHERE c.document_id = p_document_id AND c.institution_id = v_actor.institution_id AND c.revision = p_revision - 1;
  v_before := CASE WHEN pg_catalog.pg_input_is_valid(v_body, 'jsonb') THEN v_body::jsonb END;
  v_text := app.paragraph_content(v_from, p_block_id);
  IF v_text IS NULL OR v_text IS DISTINCT FROM app.paragraph_content(v_target, p_block_id)
     OR v_before IS NULL
     OR pg_catalog.jsonb_path_exists(v_before, '$.**.id ? (@ == $id)',
                                     pg_catalog.jsonb_build_object('id', p_block_id::text)) THEN
    RETURN 'no_matching_revision';
  END IF;
  INSERT INTO evidence.paragraph_restore
    (document_id, institution_id, revision, block_id, restored_from_revision, principal_id)
  VALUES (p_document_id, v_actor.institution_id, p_revision, p_block_id, p_from_revision, v_actor.user_id)
  ON CONFLICT (document_id, institution_id, revision, block_id) DO NOTHING;
  IF FOUND THEN
    RETURN 'recorded';
  END IF;
  -- A row already there is never relabelled.
  IF EXISTS (SELECT 1 FROM evidence.paragraph_restore x
              WHERE x.document_id = p_document_id AND x.institution_id = v_actor.institution_id
                AND x.revision = p_revision AND x.block_id = p_block_id
                AND x.restored_from_revision = p_from_revision AND x.principal_id = v_actor.user_id) THEN
    RETURN 'already_recorded';
  END IF;
  RETURN 'no_matching_revision';
END
$$;

REVOKE ALL ON FUNCTION app.paragraph_restore_record(text, bigint, bigint, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.paragraph_restore_record(text, bigint, bigint, uuid) TO ductus_identity;

-- The restored paragraphs of the given segments, in chain order and then by
-- paragraph. The shape is that of app.replay_restore_marks (20261229220000):
-- the list of hashes is hashed once, and a document with no such mark reads no
-- segment.
CREATE FUNCTION app.replay_paragraph_restore_marks(p_document_id text, p_segment_hashes text[])
RETURNS TABLE (segment_hash text, revision bigint, block_id uuid, restored_from_revision bigint)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT s.segment_hash, x.revision, x.block_id, x.restored_from_revision
    FROM app.current_actor() a
    JOIN evidence.package p ON p.institution_id = a.institution_id
    JOIN evidence.segment s ON s.evidence_package_id = p.id AND s.institution_id = p.institution_id
    CROSS JOIN LATERAL (
      SELECT CASE WHEN pg_catalog.jsonb_typeof(c.receipt_payload::jsonb -> 'revision') = 'number'
                  THEN (c.receipt_payload::jsonb ->> 'revision')::numeric END AS revision
        FROM evidence.receipt c
       WHERE c.segment_id = s.id AND c.evidence_package_id = s.evidence_package_id
         AND c.institution_id = s.institution_id
       ORDER BY c.created_at, c.id
      OFFSET 0) r
    CROSS JOIN LATERAL (
      SELECT CASE WHEN r.revision BETWEEN 2 AND 9007199254740991 AND r.revision = pg_catalog.trunc(r.revision)
                  THEN r.revision::bigint END AS revision
      OFFSET 0) n
    CROSS JOIN LATERAL (
      SELECT y.revision, y.block_id, y.restored_from_revision
        FROM evidence.paragraph_restore y
       WHERE y.document_id = p.document_id AND y.institution_id = p.institution_id
         AND y.revision >= n.revision AND y.revision <= n.revision
       ORDER BY y.revision, y.block_id
      OFFSET 0) x
   WHERE p.document_id = p_document_id
     AND (s.segment_hash IN (SELECT h.segment_hash FROM pg_catalog.unnest(p_segment_hashes) AS h (segment_hash))) IS TRUE
     AND EXISTS (SELECT FROM evidence.paragraph_restore y WHERE y.document_id = p_document_id)
   ORDER BY s.sequence_from, x.block_id
$$;
REVOKE ALL ON FUNCTION app.replay_paragraph_restore_marks(text, text[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.replay_paragraph_restore_marks(text, text[]) TO ductus_identity;

-- The new table joins the two lists that name every table and guard.
DO $$
DECLARE
  v_def text := pg_catalog.pg_get_functiondef('evidence.owner_separation_problems()'::regprocedure);
  v_old text := E'      (''revision_restore'', ''revision_restore_no_truncate'', ''evidence.reject_append_only_change'', 34),\n';
  v_new text :=
    E'      (''paragraph_restore'', ''paragraph_restore_immutable'', ''evidence.reject_append_only_change'', 27),\n'
    '      (''paragraph_restore'', ''paragraph_restore_no_truncate'', ''evidence.reject_append_only_change'', 34),\n';
BEGIN
  IF (length(v_def) - length(replace(v_def, v_old, ''))) <> length(v_old) THEN
    RAISE EXCEPTION 'owner_separation_problems does not contain the expected text once: %', v_old;
  END IF;
  EXECUTE replace(v_def, v_old, v_old || v_new);
END
$$;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
SET LOCAL ROLE ductus_identity;
DO $$
DECLARE
  v_def text := pg_catalog.pg_get_functiondef('app.institution_exit_sources()'::regprocedure);
  v_old text := E'    (''evidence.revision_restore'', 13, ''{}''::text[]),\n';
  v_new text :=
    E'    (''evidence.paragraph_restore'', 13, ''{}''::text[]),\n';
BEGIN
  IF (length(v_def) - length(replace(v_def, v_old, ''))) <> length(v_old) THEN
    RAISE EXCEPTION 'institution_exit_sources does not contain the expected text once: %', v_old;
  END IF;
  EXECUTE replace(v_def, v_old, v_old || v_new);
END
$$;

CREATE FUNCTION app.record_paragraph_restore(p_document_id text, p_from_revision bigint, p_revision bigint,
                                             p_block_id uuid)
RETURNS TABLE (outcome text, revision bigint)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_scope record;
  v_outcome text;
BEGIN
  PERFORM institution.require_actor();
  IF p_from_revision IS NULL OR p_from_revision NOT BETWEEN 1 AND 9007199254740990
     OR p_revision IS NULL OR p_revision NOT BETWEEN 2 AND 9007199254740991 OR p_revision <= p_from_revision
     OR p_block_id IS NULL THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  IF p_document_id IS NULL OR length(p_document_id) NOT BETWEEN 1 AND 256
     OR p_document_id ~ '[[:cntrl:]]' OR p_document_id <> pg_catalog.btrim(p_document_id) THEN
    RETURN QUERY SELECT 'not_found'::text, NULL::bigint;
    RETURN;
  END IF;
  SELECT * INTO v_scope FROM collaboration.document_scope(p_document_id);
  IF v_scope.institution_id IS NULL OR collaboration.actor_role(v_scope.institution_id, v_scope.assignment_id, v_scope.principal_id)
     IS DISTINCT FROM 'student' THEN
    RETURN QUERY SELECT 'not_found'::text, NULL::bigint;
    RETURN;
  END IF;
  v_outcome := app.paragraph_restore_record(p_document_id, p_from_revision, p_revision, p_block_id);
  RETURN QUERY SELECT v_outcome, CASE WHEN v_outcome <> 'no_matching_revision' THEN p_revision END;
END
$$;
REVOKE ALL ON FUNCTION app.record_paragraph_restore(text, bigint, bigint, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.record_paragraph_restore(text, bigint, bigint, uuid) TO ductus_app;

-- The read of the replay, as app.read_replay_restores (20261223810000,
-- 20261229200000): the same access, log and cut.
CREATE FUNCTION app.read_replay_paragraph_restores(p_document_id text)
RETURNS TABLE (segment_hash text, revision bigint, block_id uuid, restored_from_revision bigint)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_scope record;
  v_role text;
  v_record record;
  v_hashes text[];
  v_head text;
  v_packages integer := 0;
BEGIN
  -- The session first, before the input: no session is ZD401 whatever is asked.
  PERFORM institution.require_actor();
  IF p_document_id IS NULL OR length(p_document_id) NOT BETWEEN 1 AND 256
     OR p_document_id ~ '[[:cntrl:]]' OR p_document_id <> pg_catalog.btrim(p_document_id) THEN
    RETURN;
  END IF;
  SELECT * INTO v_scope FROM collaboration.document_scope(p_document_id);
  v_role := collaboration.actor_role(v_scope.institution_id, v_scope.assignment_id, v_scope.principal_id);
  IF v_scope.institution_id IS NULL OR v_role IS NULL THEN
    RETURN;
  END IF;
  IF v_role = 'teacher' THEN
    PERFORM audit.record_work_opening(v_scope.institution_id, p_document_id, v_scope.assignment_id,
                                      v_scope.principal_id, 'replay');
  END IF;
  FOR v_record IN SELECT r.head_segment_hash, r.segment_hashes FROM app.process_summary_record(p_document_id) r LOOP
    v_packages := v_packages + 1;
    v_hashes := v_record.segment_hashes;
    v_head := v_record.head_segment_hash;
  END LOOP;
  IF v_packages <> 1 OR v_hashes IS NULL
     OR v_head IS DISTINCT FROM v_hashes[pg_catalog.cardinality(v_hashes)] THEN
    RETURN;
  END IF;
  RETURN QUERY SELECT m.segment_hash, m.revision, m.block_id, m.restored_from_revision
                 FROM app.replay_paragraph_restore_marks(p_document_id, v_hashes) m;
END
$$;
REVOKE ALL ON FUNCTION app.read_replay_paragraph_restores(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.read_replay_paragraph_restores(text) TO ductus_app;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_identity;
REVOKE CREATE ON SCHEMA evidence, app FROM ductus_evidence;

-- migrate:down
-- Local only; staging and production only go forward (docs/BACKEND.md §6).

SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA evidence, app TO ductus_evidence;
GRANT CREATE ON SCHEMA app TO ductus_identity;

SET LOCAL ROLE ductus_identity;
DROP FUNCTION app.read_replay_paragraph_restores(text);
DROP FUNCTION app.record_paragraph_restore(text, bigint, bigint, uuid);
DO $$
DECLARE
  v_def text := pg_catalog.pg_get_functiondef('app.institution_exit_sources()'::regprocedure);
  v_new text :=
    E'    (''evidence.paragraph_restore'', 13, ''{}''::text[]),\n';
BEGIN
  IF (length(v_def) - length(replace(v_def, v_new, ''))) <> length(v_new) THEN
    RAISE EXCEPTION 'institution_exit_sources does not contain the expected text once: %', v_new;
  END IF;
  EXECUTE replace(v_def, v_new, '');
END
$$;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
SET LOCAL ROLE ductus_evidence;
DO $$
DECLARE
  v_def text := pg_catalog.pg_get_functiondef('evidence.owner_separation_problems()'::regprocedure);
  v_new text :=
    E'      (''paragraph_restore'', ''paragraph_restore_immutable'', ''evidence.reject_append_only_change'', 27),\n'
    '      (''paragraph_restore'', ''paragraph_restore_no_truncate'', ''evidence.reject_append_only_change'', 34),\n';
BEGIN
  IF (length(v_def) - length(replace(v_def, v_new, ''))) <> length(v_new) THEN
    RAISE EXCEPTION 'owner_separation_problems does not contain the expected text once: %', v_new;
  END IF;
  EXECUTE replace(v_def, v_new, '');
END
$$;
DROP FUNCTION app.replay_paragraph_restore_marks(text, text[]);
DROP FUNCTION app.paragraph_restore_record(text, bigint, bigint, uuid);
DROP FUNCTION app.paragraph_content(jsonb, uuid);
DROP TABLE evidence.paragraph_restore;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_identity;
REVOKE CREATE ON SCHEMA evidence, app FROM ductus_evidence;
