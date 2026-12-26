-- migrate:up
-- STE-KOD-2-SRV: the hierarchy of the codebook. A code may stand under another code
-- of the same codebook (parent_id; NULL = at the top). A person has one codebook, so
-- "the same project" is the same owner in the same institution, and the foreign key
-- holds both. The place in the codebook (ord) stays one list, the owner's, and does
-- not change when a code goes under another.
--
--   app.set_qual_code_parent  puts a code of the caller under another of the caller's
--                             codes, or at the top (NULL). ZD404 for a code that is
--                             not the caller's; ZD422 for a parent that is not in the
--                             caller's codebook (another's and an unknown one alike),
--                             is the code itself or stands under it (a loop)
--   app.qual_codes            also gives parent_id
--   app.delete_qual_code      the codes under a deleted one go up one level
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA institution, app TO ductus_identity;

SET LOCAL ROLE ductus_identity;

ALTER TABLE institution.qual_code
  ADD COLUMN parent_id uuid,
  -- The column is new and empty, so there is nothing to check; a codebook holds at most 200 rows.
  -- squawk-ignore constraint-missing-not-valid
  ADD CONSTRAINT qual_code_parent_not_self CHECK (parent_id <> id),
  -- squawk-ignore adding-foreign-key-constraint, constraint-missing-not-valid
  ADD CONSTRAINT qual_code_parent_fkey FOREIGN KEY (parent_id, owner_id, institution_id)
    REFERENCES institution.qual_code (id, owner_id, institution_id);
-- The same transaction as the column; the table is small.
-- squawk-ignore require-concurrent-index-creation
CREATE INDEX qual_code_parent_idx ON institution.qual_code (parent_id, owner_id, institution_id);

CREATE FUNCTION app.set_qual_code_parent(p_id uuid, p_parent_id uuid)
RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_ctx record;
BEGIN
  SELECT * INTO v_ctx FROM institution.qual_code_context(p_id);
  -- One change of the codebook at a time, so two moves cannot close a loop together.
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('qual_code:' || v_ctx.o_user_id, 0));
  -- A delete at the same time may have finished while this waited for the lock.
  PERFORM institution.qual_code_context(p_id);
  IF p_parent_id IS NOT NULL AND (
       NOT EXISTS (
         SELECT 1 FROM institution.qual_code c
          WHERE c.id = p_parent_id AND c.owner_id = v_ctx.o_user_id AND c.institution_id = v_ctx.o_institution_id)
       -- The parent and everything above it: the code itself must not be there.
       OR EXISTS (
         WITH RECURSIVE above (id, parent_id) AS (
           SELECT c.id, c.parent_id FROM institution.qual_code c WHERE c.id = p_parent_id
           UNION
           SELECT c.id, c.parent_id FROM institution.qual_code c JOIN above a ON c.id = a.parent_id
         )
         SELECT 1 FROM above a WHERE a.id = p_id)) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  UPDATE institution.qual_code SET parent_id = p_parent_id
   WHERE id = p_id AND parent_id IS DISTINCT FROM p_parent_id;
END
$$;

-- The columns of the answer change, so it is dropped and made again in this transaction
-- (the callers read the columns by name).
-- squawk-ignore ban-drop-function
DROP FUNCTION app.qual_codes();
-- The caller's codebook in its own order (ord), never by use, with the code each one stands under.
CREATE FUNCTION app.qual_codes()
RETURNS TABLE (id uuid, name text, description text, ord integer, segment_count integer, parent_id uuid)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_actor record;
BEGIN
  SELECT * INTO v_actor FROM institution.require_actor();
  RETURN QUERY
  SELECT c.id, c.name, c.description, c.ord,
         (SELECT count(*)::integer FROM institution.qual_segment s WHERE s.code_id = c.id),
         c.parent_id
    FROM institution.qual_code c
   WHERE c.owner_id = v_actor.user_id AND c.institution_id = v_actor.institution_id
   ORDER BY c.ord;
END
$$;

CREATE OR REPLACE FUNCTION app.delete_qual_code(p_id uuid, p_confirm boolean)
RETURNS integer
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_ctx record;
  v_removed integer;
BEGIN
  SELECT * INTO v_ctx FROM institution.qual_code_context(p_id);
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('qual_code:' || v_ctx.o_user_id, 0));
  PERFORM institution.qual_code_context(p_id);
  PERFORM 1 FROM institution.qual_code c WHERE c.id = p_id FOR UPDATE;
  SELECT count(*)::integer INTO v_removed FROM institution.qual_segment s WHERE s.code_id = p_id;
  IF v_removed > 0 AND p_confirm IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'confirm_required' USING ERRCODE = 'ZD409';
  END IF;
  DELETE FROM institution.qual_segment WHERE code_id = p_id;
  -- The codes under it go up one level, to the parent of the deleted one.
  UPDATE institution.qual_code c SET parent_id = d.parent_id
    FROM institution.qual_code d
   WHERE d.id = p_id AND c.parent_id = p_id AND c.owner_id = v_ctx.o_user_id;
  DELETE FROM institution.qual_code WHERE id = p_id;
  PERFORM institution.qual_renumber_codes(v_ctx.o_user_id);
  RETURN v_removed;
END
$$;

REVOKE ALL ON FUNCTION app.set_qual_code_parent(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.set_qual_code_parent(uuid, uuid) TO ductus_app;
REVOKE ALL ON FUNCTION app.qual_codes() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.qual_codes() TO ductus_app;

SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA institution, app FROM ductus_identity;

-- migrate:down
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA institution, app TO ductus_identity;
SET LOCAL ROLE ductus_identity;
DROP FUNCTION app.set_qual_code_parent(uuid, uuid);
DROP FUNCTION app.qual_codes();
CREATE FUNCTION app.qual_codes()
RETURNS TABLE (id uuid, name text, description text, ord integer, segment_count integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_actor record;
BEGIN
  SELECT * INTO v_actor FROM institution.require_actor();
  RETURN QUERY
  SELECT c.id, c.name, c.description, c.ord,
         (SELECT count(*)::integer FROM institution.qual_segment s WHERE s.code_id = c.id)
    FROM institution.qual_code c
   WHERE c.owner_id = v_actor.user_id AND c.institution_id = v_actor.institution_id
   ORDER BY c.ord;
END
$$;

CREATE OR REPLACE FUNCTION app.delete_qual_code(p_id uuid, p_confirm boolean)
RETURNS integer
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_ctx record;
  v_removed integer;
BEGIN
  SELECT * INTO v_ctx FROM institution.qual_code_context(p_id);
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('qual_code:' || v_ctx.o_user_id, 0));
  PERFORM institution.qual_code_context(p_id);
  PERFORM 1 FROM institution.qual_code c WHERE c.id = p_id FOR UPDATE;
  SELECT count(*)::integer INTO v_removed FROM institution.qual_segment s WHERE s.code_id = p_id;
  IF v_removed > 0 AND p_confirm IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'confirm_required' USING ERRCODE = 'ZD409';
  END IF;
  DELETE FROM institution.qual_segment WHERE code_id = p_id;
  DELETE FROM institution.qual_code WHERE id = p_id;
  PERFORM institution.qual_renumber_codes(v_ctx.o_user_id);
  RETURN v_removed;
END
$$;

REVOKE ALL ON FUNCTION app.qual_codes() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.qual_codes() TO ductus_app;

ALTER TABLE institution.qual_code DROP COLUMN parent_id;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA institution, app FROM ductus_identity;
