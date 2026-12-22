-- migrate:up
-- addendum_two_person (ARH-D3, D-301): the one who proposes an addendum and
-- the one who decides it are two people. An account that is both an
-- institution's administrator and the platform's lawyer could approve its own
-- proposal; the decision now refuses its author, approval and rejection
-- alike, whichever kind of decider they are, and the proposal stays open for
-- someone else. An unknown or decided proposal is refused as before. Two
-- accounts of one person are not recognised as one.
DO $$
BEGIN
  IF current_user <> 'ductus_legal_migrator' OR current_database() <> 'ductus_legal' THEN
    RAISE EXCEPTION 'legal migrations run only as ductus_legal_migrator in ductus_legal (current: % in %)',
      current_user, current_database();
  END IF;
END
$$;

CREATE OR REPLACE FUNCTION legal.decide_institution_addendum(
  p_id bigint, p_actor uuid, p_actor_kind text, p_approve boolean
) RETURNS TABLE (institution_id uuid, language text, version integer, status text, in_force_at timestamptz)
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  now_at constant timestamptz := pg_catalog.clock_timestamp();
BEGIN
  IF p_id IS NULL OR p_actor IS NULL OR p_actor_kind IS NULL OR p_approve IS NULL THEN
    RAISE EXCEPTION 'every argument is required' USING ERRCODE = '22004';
  END IF;
  -- proposed_by never changes (the guard trigger), so this needs no lock.
  IF EXISTS (
    SELECT FROM legal.institution_addendum a
    WHERE a.id = p_id AND a.status = 'proposed' AND a.proposed_by = p_actor
  ) THEN
    RAISE EXCEPTION 'the author of institution addendum proposal % cannot decide it', p_id
      USING ERRCODE = 'ZD403';
  END IF;
  RETURN QUERY
    UPDATE legal.institution_addendum AS a SET
      status = CASE WHEN p_approve THEN 'approved' ELSE 'rejected' END,
      decided_by = p_actor, decided_by_kind = p_actor_kind, decided_at = now_at,
      in_force_at = CASE WHEN p_approve THEN GREATEST(a.effective_at, now_at) END
    WHERE a.id = p_id AND a.status = 'proposed'
    RETURNING a.institution_id, a.language, a.version, a.status, a.in_force_at;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'no open institution addendum proposal %', p_id USING ERRCODE = 'P0002';
  END IF;
END
$$;

-- migrate:down
CREATE OR REPLACE FUNCTION legal.decide_institution_addendum(
  p_id bigint, p_actor uuid, p_actor_kind text, p_approve boolean
) RETURNS TABLE (institution_id uuid, language text, version integer, status text, in_force_at timestamptz)
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  now_at constant timestamptz := pg_catalog.clock_timestamp();
BEGIN
  IF p_id IS NULL OR p_actor IS NULL OR p_actor_kind IS NULL OR p_approve IS NULL THEN
    RAISE EXCEPTION 'every argument is required' USING ERRCODE = '22004';
  END IF;
  RETURN QUERY
    UPDATE legal.institution_addendum AS a SET
      status = CASE WHEN p_approve THEN 'approved' ELSE 'rejected' END,
      decided_by = p_actor, decided_by_kind = p_actor_kind, decided_at = now_at,
      in_force_at = CASE WHEN p_approve THEN GREATEST(a.effective_at, now_at) END
    WHERE a.id = p_id AND a.status = 'proposed'
    RETURNING a.institution_id, a.language, a.version, a.status, a.in_force_at;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'no open institution addendum proposal %', p_id USING ERRCODE = 'P0002';
  END IF;
END
$$;
