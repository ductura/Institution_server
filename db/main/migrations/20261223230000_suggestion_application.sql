-- migrate:up
-- NAS-PROTO-PODRIJETLO-SRV (blocker of WEB#1383, N-06/N-08; Ductus#2071): an
-- accepted teacher's suggestion bound to the revision of the work that really
-- holds it. The decision "accepted" alone proves nothing: the student may
-- never publish the text, or publish it with more changes. So:
--
--   1. In the transaction of the acceptance (collaboration.decide_suggestion,
--      20261220190000) the edge applies the stored suggestion to the live
--      state and records here what the application is: the hash of the state
--      before, the hash of the exact JCS bytes after, the document and the
--      range of the inserted text in the node (UTF-16 units, as the change of
--      the accept answer). record_suggestion_application refuses a suggestion
--      not accepted in this very transaction, a base that is not the live
--      state and a second record (the primary key), so a rolled back accept
--      leaves nothing and a retry adds nothing.
--   2. When the student's evidence is stored (app.commit_evidence_segment) the
--      edge asks bind_suggestion_application in the same transaction to bind
--      the record to the revision just committed. It binds only when that
--      revision is the head of the work, came with a v4 segment, its own hash
--      is the recorded result and the hash of the revision before it is the
--      recorded base: the canonical hashes the commit itself verified, read
--      from evidence.document_revision, never from the caller. One record per
--      revision, once (a partial unique index); anything else binds nothing.
--   3. suggestion_origin_ranges answers the bound ranges of exactly one
--      revision, to the student owner and the teachers of the work (C-23,
--      collaboration.actor_role); everybody else, another institution and an
--      unknown work are ZD404.
--
-- The kind of origin "teacher's suggestion" exists only here, written by the
-- server from the stored suggestion: the student's ranges of origin
-- (app.work_origin_segments_record, 20261218100000) keep their closed list of
-- kinds, which has no such kind, so no student write can claim it (pgTAP 352).
-- A text edited after the binding, or published together with the student's
-- own changes, binds nothing yet: that is the follow-up of #1383.
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA collaboration TO ductus_identity;
GRANT CREATE ON SCHEMA app TO ductus_evidence;

-- The one way from a binding to the evidence schema: the canonical hashes of
-- a revision and of the one before it, whether it is the head of the work and
-- whether a v4 segment brought it. Owned by the evidence role, executable only
-- by the identity role (as collaboration.document_scope).
SET LOCAL ROLE ductus_evidence;
CREATE FUNCTION app.suggestion_revision_hashes(
  p_document_id text, p_revision bigint,
  OUT base_hash text, OUT result_hash text, OUT is_head boolean, OUT is_v4 boolean
)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT b.content_hash, r.content_hash, d.current_revision = r.revision,
         -- The head receipt of the work's package is the one of its newest
         -- revision: one row through the package's document index and two
         -- primary keys, whatever the length of the history.
         EXISTS (
           SELECT 1 FROM evidence.package p
             JOIN evidence.receipt c ON c.id = p.head_receipt_id
              AND c.evidence_package_id = p.id AND c.institution_id = p.institution_id
             JOIN evidence.segment s ON s.id = c.segment_id
              AND s.evidence_package_id = c.evidence_package_id
              AND s.institution_id = c.institution_id
            WHERE p.document_id = r.document_id AND p.institution_id = r.institution_id
              AND (c.receipt_payload::jsonb->>'documentId') = r.document_id
              AND (c.receipt_payload::jsonb->>'revision') = r.revision::text
              AND s.descriptor->>'evidenceSchema' = 'ductus-evidence-segment-v4')
    FROM evidence.document_revision r
    JOIN evidence.document_revision b ON b.document_id = r.document_id
     AND b.institution_id = r.institution_id AND b.revision = r.revision - 1
    JOIN evidence.document d ON d.id = r.document_id AND d.institution_id = r.institution_id
   WHERE r.document_id = p_document_id AND r.revision = p_revision AND p_revision >= 1
$$;
REVOKE ALL ON FUNCTION app.suggestion_revision_hashes(text, bigint) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.suggestion_revision_hashes(text, bigint) TO ductus_identity;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
SET LOCAL ROLE ductus_identity;

-- One application per suggestion. No foreign key, as revision_send: the
-- suggestion has no key with its institution, and record_suggestion_application
-- writes only for a suggestion it has just read; document and institution are
-- copied from it, and the retention delete removes both.
CREATE TABLE collaboration.suggestion_application (
  suggestion_id uuid PRIMARY KEY,
  institution_id uuid NOT NULL,
  document_id text NOT NULL CHECK (length(document_id) BETWEEN 1 AND 256),
  base_hash text NOT NULL CHECK (base_hash ~ '^[0-9a-f]{64}$'),
  result_hash text NOT NULL CHECK (result_hash ~ '^[0-9a-f]{64}$'),
  node_id text NOT NULL CHECK (length(node_id) BETWEEN 1 AND 64),
  -- The inserted text in the node of the result, UTF-16 units (an empty
  -- range is a removal).
  range_start integer NOT NULL CHECK (range_start >= 0),
  range_end integer NOT NULL CHECK (range_end BETWEEN range_start AND 2097152),
  recorded_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  revision bigint CHECK (revision BETWEEN 1 AND 9007199254740991),
  bound_at timestamptz,
  CHECK ((revision IS NULL) = (bound_at IS NULL)),
  CHECK (base_hash <> result_hash)
);
-- A revision holds at most one bound application.
CREATE UNIQUE INDEX suggestion_application_revision
  ON collaboration.suggestion_application (document_id, institution_id, revision)
  WHERE revision IS NOT NULL;
CREATE INDEX suggestion_application_unbound
  ON collaboration.suggestion_application (document_id, institution_id, base_hash, result_hash)
  WHERE revision IS NULL;

-- Forced RLS with only the owner's policy: no runtime role has any privilege
-- on the table; the web role reaches it through the three RPCs alone.
ALTER TABLE collaboration.suggestion_application ENABLE ROW LEVEL SECURITY;
ALTER TABLE collaboration.suggestion_application FORCE ROW LEVEL SECURITY;
CREATE POLICY suggestion_application_owner ON collaboration.suggestion_application
  TO ductus_identity USING (true) WITH CHECK (true);

-- The student owner's edge records how the suggestion it has just accepted
-- applies to the live state. Order: session, the suggestion in the caller's
-- institution and the relation, input, accepted in this transaction, the
-- live state, write (once).
CREATE FUNCTION collaboration.record_suggestion_application(
  p_suggestion_id uuid, p_base_hash text, p_result_hash text,
  p_node_id text, p_start integer, p_end integer
) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  actor record;
  v_row record;
  v_role text;
BEGIN
  SELECT * INTO actor FROM institution.require_actor();
  SELECT s.id, s.institution_id, s.assignment_id, s.owner_id, s.document_id, s.anchor,
         s.state, s.decided_at
    INTO v_row
    FROM collaboration.suggestion s
   WHERE s.id = p_suggestion_id AND s.institution_id = actor.institution_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;
  v_role := collaboration.actor_role(v_row.institution_id, v_row.assignment_id, v_row.owner_id);
  IF v_role IS NULL THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;
  IF v_role <> 'student' THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  IF coalesce(p_base_hash !~ '^[0-9a-f]{64}$', true)
     OR coalesce(p_result_hash !~ '^[0-9a-f]{64}$', true)
     OR p_base_hash = p_result_hash
     OR p_node_id IS DISTINCT FROM v_row.anchor->>'nodeId'
     OR p_start IS NULL OR p_end IS NULL OR p_start < 0 OR p_end < p_start OR p_end > 2097152 THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  -- Accepted by decide_suggestion in this very transaction (decided_at is
  -- that statement's time, never before the transaction began).
  IF v_row.state <> 'accepted' OR v_row.decided_at < pg_catalog.transaction_timestamp() THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = 'ZD409';
  END IF;
  IF (SELECT l.content_hash FROM collaboration.live_state l
       WHERE l.document_id = v_row.document_id AND l.institution_id = v_row.institution_id)
     IS DISTINCT FROM p_base_hash THEN
    RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
  END IF;
  INSERT INTO collaboration.suggestion_application
    (suggestion_id, institution_id, document_id, base_hash, result_hash, node_id, range_start, range_end)
  VALUES (v_row.id, v_row.institution_id, v_row.document_id, p_base_hash, p_result_hash,
          p_node_id, p_start, p_end)
  ON CONFLICT (suggestion_id) DO NOTHING;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = 'ZD409';
  END IF;
END
$$;

-- The student's evidence commit binds the application its revision holds.
-- Never raises: it answers how many applications it bound (0 or 1), and any
-- error inside is caught by the block below, whose implicit subtransaction
-- rolls back only the binding, so the commit it runs in is never refused for
-- it (withActor allows no SAVEPOINT of the caller's own). Only the student
-- owner of the work binds.
CREATE FUNCTION collaboration.bind_suggestion_application(p_document_id text, p_revision bigint)
RETURNS integer
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  actor record;
  scope record;
  v_rev record;
  v_id uuid;
BEGIN
  SELECT * INTO actor FROM institution.require_actor();
  IF p_document_id IS NULL OR p_revision IS NULL OR p_revision < 1 THEN
    RETURN 0;
  END IF;
  BEGIN
  SELECT * INTO scope FROM collaboration.document_scope(p_document_id);
  IF scope.institution_id IS DISTINCT FROM actor.institution_id
     OR collaboration.actor_role(scope.institution_id, scope.assignment_id, scope.principal_id)
        IS DISTINCT FROM 'student' THEN
    RETURN 0;
  END IF;
  SELECT * INTO v_rev FROM app.suggestion_revision_hashes(p_document_id, p_revision);
  IF v_rev.result_hash IS NULL OR NOT v_rev.is_head OR NOT v_rev.is_v4 THEN
    RETURN 0;
  END IF;
  -- Two commits of the same work wait for each other here.
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('collaboration.suggestion_application:' || scope.institution_id::text || ':' || p_document_id, 0));
  IF EXISTS (SELECT 1 FROM collaboration.suggestion_application a
              WHERE a.document_id = p_document_id AND a.institution_id = scope.institution_id
                AND a.revision = p_revision) THEN
    RETURN 0;
  END IF;
  -- The latest accepted application whose recorded hashes are exactly the
  -- canonical hashes of the revision and of the one before it.
  SELECT a.suggestion_id INTO v_id
    FROM collaboration.suggestion_application a
    JOIN collaboration.suggestion s ON s.id = a.suggestion_id AND s.institution_id = a.institution_id
   WHERE a.document_id = p_document_id AND a.institution_id = scope.institution_id
     AND a.revision IS NULL AND s.state = 'accepted'
     AND a.base_hash = v_rev.base_hash AND a.result_hash = v_rev.result_hash
   ORDER BY a.recorded_at DESC, a.suggestion_id
   LIMIT 1
   FOR UPDATE OF a;
  IF v_id IS NULL THEN
    RETURN 0;
  END IF;
  UPDATE collaboration.suggestion_application a
     SET revision = p_revision, bound_at = statement_timestamp()
   WHERE a.suggestion_id = v_id;
  RETURN 1;
  EXCEPTION WHEN OTHERS THEN
    RETURN 0;
  END;
END
$$;

-- The bound ranges of one revision, the same rows for the student owner and
-- every teacher of the work. The hashes are checked again against the
-- evidence, so a range is answered only for the exact revision that holds it.
CREATE FUNCTION collaboration.suggestion_origin_ranges(p_document_id text, p_revision bigint)
RETURNS TABLE (suggestion_id uuid, node_id text, range_start integer, range_end integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  actor record;
  scope record;
  v_rev record;
BEGIN
  SELECT * INTO actor FROM institution.require_actor();
  SELECT * INTO scope FROM collaboration.document_scope(p_document_id);
  IF collaboration.actor_role(scope.institution_id, scope.assignment_id, scope.principal_id) IS NULL THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;
  IF p_revision IS NULL OR p_revision < 0 OR p_revision > 9007199254740991 THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  SELECT * INTO v_rev FROM app.suggestion_revision_hashes(p_document_id, p_revision);
  RETURN QUERY
    SELECT a.suggestion_id, a.node_id, a.range_start, a.range_end
      FROM collaboration.suggestion_application a
      JOIN collaboration.suggestion s ON s.id = a.suggestion_id AND s.institution_id = a.institution_id
     WHERE a.document_id = p_document_id AND a.institution_id = scope.institution_id
       AND a.revision = p_revision AND s.state = 'accepted'
       AND a.result_hash = v_rev.result_hash AND a.base_hash = v_rev.base_hash
     ORDER BY a.node_id, a.range_start, a.suggestion_id;
END
$$;

REVOKE ALL ON FUNCTION
  collaboration.record_suggestion_application(uuid, text, text, text, integer, integer),
  collaboration.bind_suggestion_application(text, bigint),
  collaboration.suggestion_origin_ranges(text, bigint)
FROM PUBLIC;
GRANT EXECUTE ON FUNCTION
  collaboration.record_suggestion_application(uuid, text, text, text, integer, integer),
  collaboration.bind_suggestion_application(text, bigint),
  collaboration.suggestion_origin_ranges(text, bigint)
TO ductus_app;

-- As 20261220190000, and the applications of the document first: the
-- retention delete of a work removes them with its suggestions.
CREATE OR REPLACE FUNCTION collaboration.delete_revision_requests(p_document_id text, p_institution_id uuid) RETURNS void
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
  DELETE FROM collaboration.suggestion_application a
   WHERE a.document_id = p_document_id AND a.institution_id = p_institution_id;
  DELETE FROM collaboration.suggestion g
   WHERE g.document_id = p_document_id AND g.institution_id = p_institution_id;
  DELETE FROM collaboration.revision_send s
   WHERE s.document_id = p_document_id AND s.institution_id = p_institution_id;
  -- No foreign key of the application cascades (033), so the children go first.
  DELETE FROM collaboration.revision_response s
   USING collaboration.revision_request r
   WHERE s.request_id = r.id AND s.institution_id = r.institution_id
     AND r.document_id = p_document_id AND r.institution_id = p_institution_id;
  DELETE FROM collaboration.revision_request_version v
   USING collaboration.revision_request r
   WHERE v.request_id = r.id AND v.institution_id = r.institution_id
     AND r.document_id = p_document_id AND r.institution_id = p_institution_id;
  DELETE FROM collaboration.revision_request r
   WHERE r.document_id = p_document_id AND r.institution_id = p_institution_id;
$$;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA collaboration FROM ductus_identity;
REVOKE CREATE ON SCHEMA app FROM ductus_evidence;

-- migrate:down
-- Local only; staging and production only go forward (docs/BACKEND.md §6).
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA collaboration TO ductus_identity;
SET LOCAL ROLE ductus_identity;
-- The delete of 20261220190000, verbatim.
CREATE OR REPLACE FUNCTION collaboration.delete_revision_requests(p_document_id text, p_institution_id uuid) RETURNS void
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
  DELETE FROM collaboration.suggestion g
   WHERE g.document_id = p_document_id AND g.institution_id = p_institution_id;
  DELETE FROM collaboration.revision_send s
   WHERE s.document_id = p_document_id AND s.institution_id = p_institution_id;
  -- No foreign key of the application cascades (033), so the children go first.
  DELETE FROM collaboration.revision_response s
   USING collaboration.revision_request r
   WHERE s.request_id = r.id AND s.institution_id = r.institution_id
     AND r.document_id = p_document_id AND r.institution_id = p_institution_id;
  DELETE FROM collaboration.revision_request_version v
   USING collaboration.revision_request r
   WHERE v.request_id = r.id AND v.institution_id = r.institution_id
     AND r.document_id = p_document_id AND r.institution_id = p_institution_id;
  DELETE FROM collaboration.revision_request r
   WHERE r.document_id = p_document_id AND r.institution_id = p_institution_id;
$$;
DROP FUNCTION collaboration.suggestion_origin_ranges(text, bigint);
DROP FUNCTION collaboration.bind_suggestion_application(text, bigint);
DROP FUNCTION collaboration.record_suggestion_application(uuid, text, text, text, integer, integer);
DROP TABLE collaboration.suggestion_application;
RESET ROLE;
SET LOCAL ROLE ductus_migrator;
SET LOCAL ROLE ductus_evidence;
DROP FUNCTION app.suggestion_revision_hashes(text, bigint);
RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA collaboration FROM ductus_identity;
