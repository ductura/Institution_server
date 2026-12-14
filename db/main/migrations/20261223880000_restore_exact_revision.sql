-- A restore is attached to the exact committed revision named by the verified
-- receipt. The optional target does not establish authority: the server checks
-- the same owner, institution and committed content hash as the source, plus
-- a signed receipt for that exact target. The legacy two-argument entry keeps
-- its existing behavior for older clients.
-- migrate:up
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA app TO ductus_evidence, ductus_identity;
SET LOCAL ROLE ductus_evidence;

CREATE FUNCTION app.revision_restore_record(p_document_id text, p_from_revision bigint, p_revision bigint,
                                            OUT o_outcome text, OUT o_revision bigint)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v_actor record;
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
      AND target.content_hash = source.content_hash
      AND receipt.status = 'signed'
      AND receipt.receipt_payload::jsonb->>'documentId' = target.document_id
      AND receipt.receipt_payload::jsonb->>'revision' = target.revision::text
  ) THEN
    o_outcome := 'no_matching_revision';
    RETURN;
  END IF;
  INSERT INTO evidence.revision_restore (document_id, institution_id, revision, restored_from_revision, principal_id)
  VALUES (p_document_id, v_actor.institution_id, p_revision, p_from_revision, v_actor.user_id)
  ON CONFLICT (document_id, institution_id, revision) DO NOTHING;
  IF FOUND THEN
    o_outcome := 'recorded';
    o_revision := p_revision;
    RETURN;
  END IF;
  SELECT x.revision INTO o_revision FROM evidence.revision_restore x
   WHERE x.document_id = p_document_id AND x.institution_id = v_actor.institution_id
     AND x.revision = p_revision AND x.restored_from_revision = p_from_revision AND x.principal_id = v_actor.user_id;
  o_outcome := CASE WHEN o_revision IS NULL THEN 'no_matching_revision' ELSE 'already_recorded' END;
END
$$;
REVOKE ALL ON FUNCTION app.revision_restore_record(text, bigint, bigint) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.revision_restore_record(text, bigint, bigint) TO ductus_identity;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
SET LOCAL ROLE ductus_identity;
CREATE FUNCTION app.record_revision_restore(p_document_id text, p_from_revision bigint, p_revision bigint)
RETURNS TABLE (outcome text, revision bigint)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v_scope record;
BEGIN
  PERFORM institution.require_actor();
  IF p_from_revision IS NULL OR p_from_revision NOT BETWEEN 1 AND 9007199254740990
     OR p_revision IS NULL OR p_revision NOT BETWEEN 2 AND 9007199254740991 OR p_revision <= p_from_revision THEN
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
  RETURN QUERY SELECT r.o_outcome, r.o_revision FROM app.revision_restore_record(p_document_id, p_from_revision, p_revision) r;
END
$$;
REVOKE ALL ON FUNCTION app.record_revision_restore(text, bigint, bigint) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.record_revision_restore(text, bigint, bigint) TO ductus_app;
RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_evidence, ductus_identity;

-- migrate:down
SET LOCAL ROLE ductus_identity;
DROP FUNCTION app.record_revision_restore(text, bigint, bigint);
RESET ROLE;
SET LOCAL ROLE ductus_evidence;
DROP FUNCTION app.revision_restore_record(text, bigint, bigint);
RESET ROLE;
