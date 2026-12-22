-- migrate:up
-- open_addendum_proposals (ARH-D3, D-301): the platform's lawyer decides on
-- a proposed addendum, but no function lists the open proposals of all
-- institutions or gives the text of one that is not yet in force. This one
-- does both, and changes nothing. It takes the caller only to mark the
-- proposals that are the caller's own, which someone else must decide: the
-- server admits only an application administrator or an operator, resolved in
-- the main database before the call, as for legal.decide_institution_addendum.
DO $$
BEGIN
  IF current_user <> 'ductus_legal_migrator' OR current_database() <> 'ductus_legal' THEN
    RAISE EXCEPTION 'legal migrations run only as ductus_legal_migrator in ductus_legal (current: % in %)',
      current_user, current_database();
  END IF;
END
$$;

-- Every proposal still waiting for its decision, the oldest first. The
-- author's account is left out, as in legal.institution_addendum_versions;
-- own_proposal says only whether it is the caller's. Without a caller it is
-- NULL, never false. At most p_limit of them: the server asks for one more
-- than it answers with, so it knows whether there are others.
CREATE FUNCTION legal.open_institution_addendum_proposals(p_caller uuid, p_limit integer)
  RETURNS TABLE (id bigint, institution_id uuid, language text, version integer, content text,
                 content_sha256 bytea, proposed_at timestamptz, effective_at timestamptz,
                 own_proposal boolean)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
  SELECT a.id, a.institution_id, a.language, a.version, a.content, a.content_sha256, a.proposed_at, a.effective_at,
         a.proposed_by = p_caller
  FROM legal.institution_addendum a WHERE a.status = 'proposed'
  ORDER BY a.proposed_at, a.id
  LIMIT p_limit
$$;

REVOKE ALL ON FUNCTION legal.open_institution_addendum_proposals(uuid, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION legal.open_institution_addendum_proposals(uuid, integer) TO ductus_legal_app;

-- migrate:down
DROP FUNCTION legal.open_institution_addendum_proposals(uuid, integer);
