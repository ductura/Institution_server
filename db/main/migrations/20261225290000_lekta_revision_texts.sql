-- migrate:up
-- PODRIJETLO-LEKTA-PROVJERA-BEFORE-SRV (critical: evidence): the server checks
-- the Lekta changes the student records with the ranges of a revision
-- (20261224500000_lekta_edit.sql) against the saved text instead of taking the
-- client's word: the range must stand in a block of the revision, and the
-- replaced text must be the text of the revision before at that place, or a
-- change recorded with the revision before (server/domain/document/
-- lekta-check.ts). For that the HTTP layer reads, in the same transaction as
-- the record, the saved text of the revision and of the one before it:
--
--   app.work_lekta_revision_texts  the owner of the work reads the checkpoint
--                                  bodies (evidence.document_checkpoint) of
--                                  p_revision and p_revision - 1, each only
--                                  when its bytes still hash to the
--                                  revision's hash
--
-- Only the owner, as the writer of the ranges (app.origin_work_access with
-- owner only): a teacher, another student, another institution's work and an
-- unknown one are ZD403, no session ZD401, a revision that is not a whole
-- number up to 2^53-1 ZD422. Nothing is written; the text never leaves the
-- server in an answer of the route.
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA app TO ductus_identity, ductus_evidence;

SET LOCAL ROLE ductus_evidence;

-- Evidence-owned worker, called only by the identity-owned RPC below after it
-- has checked that the actor owns the work.
CREATE FUNCTION app.lekta_revision_texts_of(p_document_id text, p_revision bigint)
RETURNS TABLE (revision bigint, body text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT c.revision, c.body
    FROM app.current_actor() a
    JOIN evidence.document_checkpoint c
      ON c.institution_id = a.institution_id AND c.document_id = p_document_id
   WHERE c.revision IN (p_revision, p_revision - 1)
     AND pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(c.body, 'UTF8')), 'hex') = c.content_hash
   ORDER BY c.revision DESC
$$;
REVOKE ALL ON FUNCTION app.lekta_revision_texts_of(text, bigint) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.lekta_revision_texts_of(text, bigint) TO ductus_identity;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
SET LOCAL ROLE ductus_identity;

CREATE FUNCTION app.work_lekta_revision_texts(p_document_id text, p_revision bigint)
RETURNS TABLE (revision bigint, body text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_access record;
BEGIN
  PERFORM institution.require_actor();
  IF p_revision IS NULL OR p_revision NOT BETWEEN 0 AND 9007199254740991 THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  SELECT * INTO v_access FROM app.origin_work_access(p_document_id, true);
  RETURN QUERY SELECT * FROM app.lekta_revision_texts_of(p_document_id, p_revision);
END
$$;
REVOKE ALL ON FUNCTION app.work_lekta_revision_texts(text, bigint) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.work_lekta_revision_texts(text, bigint) TO ductus_app;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_identity, ductus_evidence;

-- migrate:down
-- Local only; staging and production only go forward (docs/BACKEND.md §6).
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA app TO ductus_identity, ductus_evidence;
SET LOCAL ROLE ductus_identity;
DROP FUNCTION app.work_lekta_revision_texts(text, bigint);
RESET ROLE;
SET LOCAL ROLE ductus_migrator;
SET LOCAL ROLE ductus_evidence;
DROP FUNCTION app.lekta_revision_texts_of(text, bigint);
RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_identity, ductus_evidence;
