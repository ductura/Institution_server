-- migrate:up
-- ARH-D3 (D-301, owner decision 21. 12. 2026., plan ARHITEKTURA-ULOGA): the
-- addendum an institution adds to the general legal texts. An institution's
-- administrator PROPOSES a version; it is in force only once the platform's
-- lawyer approves it, that is an application administrator or an operator.
-- A rejection and an approval both stay on the row: who, in which role, when.
--
-- One row is one proposed version of the addendum of one institution in one
-- language: the full text and its SHA-256. A version is never removed, and
-- its text, language, author and dates never change; the only change a row
-- ever takes is its one decision, from `proposed` to `approved` or
-- `rejected`, made through legal.decide_institution_addendum.
--
-- The institution lives in the main database, so institution_id has no
-- foreign key across databases (the logs database names accounts and
-- institutions the same way). The server resolves the caller in the main
-- database first: the administrator and the institution from the session,
-- the decider's kind from identity.app_admin_actor() or the operator session;
-- these functions take those values and check their form. The app holds no
-- right on the table: it runs only the four functions below (SECURITY
-- DEFINER, owned by the migrator).
DO $$
BEGIN
  IF current_user <> 'ductus_legal_migrator' OR current_database() <> 'ductus_legal' THEN
    RAISE EXCEPTION 'legal migrations run only as ductus_legal_migrator in ductus_legal (current: % in %)',
      current_user, current_database();
  END IF;
END
$$;

CREATE TABLE legal.institution_addendum (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  institution_id uuid NOT NULL,
  language text NOT NULL CONSTRAINT institution_addendum_language CHECK (language IN ('hr', 'en')),
  -- Counted per institution and language over every proposal, rejected ones
  -- included, so a number is never given twice.
  version integer NOT NULL CONSTRAINT institution_addendum_version CHECK (version BETWEEN 1 AND 1000000),
  content text NOT NULL CONSTRAINT institution_addendum_content CHECK (
    pg_catalog.char_length(content) BETWEEN 1 AND 100000 AND content OPERATOR(pg_catalog.~) '[^[:space:]]'
  ),
  content_sha256 bytea NOT NULL,
  CONSTRAINT institution_addendum_digest CHECK (
    content_sha256 = pg_catalog.sha256(pg_catalog.convert_to(content, 'UTF8'))
  ),
  -- The date the administrator asks for; the version is in force from the
  -- later of this and its approval (in_force_at), never retroactively.
  effective_at timestamptz NOT NULL,
  proposed_by uuid NOT NULL,
  proposed_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  status text NOT NULL DEFAULT 'proposed' CONSTRAINT institution_addendum_status CHECK (
    status IN ('proposed', 'approved', 'rejected')
  ),
  decided_by uuid,
  decided_by_kind text CONSTRAINT institution_addendum_decider_kind CHECK (
    decided_by_kind IN ('app_admin', 'operator')
  ),
  decided_at timestamptz,
  in_force_at timestamptz,
  CONSTRAINT institution_addendum_decision CHECK (
    CASE status
      WHEN 'proposed' THEN num_nulls(decided_by, decided_by_kind, decided_at, in_force_at) = 4
      WHEN 'approved' THEN num_nulls(decided_by, decided_by_kind, decided_at, in_force_at) = 0
        AND in_force_at = GREATEST(effective_at, decided_at)
      ELSE num_nulls(decided_by, decided_by_kind, decided_at) = 0 AND in_force_at IS NULL
    END
  ),
  CONSTRAINT institution_addendum_finite CHECK (
    pg_catalog.isfinite(effective_at) AND pg_catalog.isfinite(proposed_at)
    AND (decided_at IS NULL OR pg_catalog.isfinite(decided_at))
  ),
  CONSTRAINT institution_addendum_once UNIQUE (institution_id, language, version)
);

-- At most one open proposal per institution and language.
CREATE UNIQUE INDEX institution_addendum_one_open ON legal.institution_addendum (institution_id, language)
  WHERE status = 'proposed';

-- Every role, a superuser and session_replication_role = replica included:
-- no DELETE or TRUNCATE, and an UPDATE only as the one decision.
CREATE FUNCTION legal.institution_addendum_guard() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND OLD.status = 'proposed' AND NEW.status IN ('approved', 'rejected')
     AND (NEW.id, NEW.institution_id, NEW.language, NEW.version, NEW.content, NEW.content_sha256,
          NEW.effective_at, NEW.proposed_by, NEW.proposed_at)
       IS NOT DISTINCT FROM
         (OLD.id, OLD.institution_id, OLD.language, OLD.version, OLD.content, OLD.content_sha256,
          OLD.effective_at, OLD.proposed_by, OLD.proposed_at) THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'an institution addendum version changes only by its one decision: % refused', TG_OP
    USING ERRCODE = '55000';
END
$$;
REVOKE ALL ON FUNCTION legal.institution_addendum_guard() FROM PUBLIC;

CREATE TRIGGER institution_addendum_guard_row BEFORE UPDATE OR DELETE ON legal.institution_addendum
  FOR EACH ROW EXECUTE FUNCTION legal.institution_addendum_guard();
CREATE TRIGGER institution_addendum_guard_truncate BEFORE TRUNCATE ON legal.institution_addendum
  FOR EACH STATEMENT EXECUTE FUNCTION legal.institution_addendum_guard();
ALTER TABLE legal.institution_addendum ENABLE ALWAYS TRIGGER institution_addendum_guard_row;
ALTER TABLE legal.institution_addendum ENABLE ALWAYS TRIGGER institution_addendum_guard_truncate;

-- Only the owner, and so only the functions below, reach rows.
ALTER TABLE legal.institution_addendum ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY institution_addendum_owner_read ON legal.institution_addendum
  FOR SELECT TO ductus_legal_migrator USING (true);
CREATE POLICY institution_addendum_owner_insert ON legal.institution_addendum
  FOR INSERT TO ductus_legal_migrator WITH CHECK (status = 'proposed');
CREATE POLICY institution_addendum_owner_decide ON legal.institution_addendum
  FOR UPDATE TO ductus_legal_migrator USING (status = 'proposed') WITH CHECK (status <> 'proposed');

REVOKE ALL ON legal.institution_addendum FROM PUBLIC;
REVOKE DELETE, TRUNCATE ON legal.institution_addendum FROM ductus_legal_migrator;

-- The administrator of p_institution proposes a version. 23505: an open
-- proposal of that language already waits for a decision.
CREATE FUNCTION legal.propose_institution_addendum(
  p_institution uuid, p_actor uuid, p_language text, p_content text, p_effective_at timestamptz
) RETURNS TABLE (id bigint, version integer, content_sha256 bytea)
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  next_version integer;
BEGIN
  IF p_institution IS NULL OR p_actor IS NULL OR p_language IS NULL OR p_content IS NULL
     OR p_effective_at IS NULL THEN
    RAISE EXCEPTION 'every argument is required' USING ERRCODE = '22004';
  END IF;
  -- Serialises the version count of one institution and language.
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('legal.institution_addendum:' || p_institution::text || ':' || p_language, 0)
  );
  SELECT COALESCE(max(a.version), 0) + 1 INTO next_version FROM legal.institution_addendum a
  WHERE a.institution_id = p_institution AND a.language = p_language;
  RETURN QUERY
    INSERT INTO legal.institution_addendum AS a
      (institution_id, language, version, content, content_sha256, effective_at, proposed_by)
    VALUES (p_institution, p_language, next_version, p_content,
            pg_catalog.sha256(pg_catalog.convert_to(p_content, 'UTF8')), p_effective_at, p_actor)
    RETURNING a.id, a.version, a.content_sha256;
END
$$;

-- The platform's lawyer decides an open proposal. P0002: no open proposal
-- with that id (unknown or already decided).
CREATE FUNCTION legal.decide_institution_addendum(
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

-- The version in force of one institution and language, or no row.
CREATE FUNCTION legal.current_institution_addendum(p_institution uuid, p_language text)
  RETURNS TABLE (version integer, content text, content_sha256 bytea, in_force_at timestamptz)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
  SELECT a.version, a.content, a.content_sha256, a.in_force_at FROM legal.institution_addendum a
  WHERE a.institution_id = p_institution AND a.language = p_language
    AND a.status = 'approved' AND a.in_force_at <= pg_catalog.clock_timestamp()
  ORDER BY a.in_force_at DESC, a.version DESC
  LIMIT 1
$$;

-- Every version of one institution, for its administrator: no text, only
-- the digest, the state and its decision (the decider's account is left out).
CREATE FUNCTION legal.institution_addendum_versions(p_institution uuid)
  RETURNS TABLE (id bigint, language text, version integer, content_sha256 bytea, effective_at timestamptz,
                 proposed_at timestamptz, status text, decided_by_kind text, decided_at timestamptz,
                 in_force_at timestamptz)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
  SELECT a.id, a.language, a.version, a.content_sha256, a.effective_at, a.proposed_at, a.status,
         a.decided_by_kind, a.decided_at, a.in_force_at
  FROM legal.institution_addendum a WHERE a.institution_id = p_institution
  ORDER BY a.language, a.version
$$;

REVOKE ALL ON FUNCTION legal.propose_institution_addendum(uuid, uuid, text, text, timestamptz) FROM PUBLIC;
REVOKE ALL ON FUNCTION legal.decide_institution_addendum(bigint, uuid, text, boolean) FROM PUBLIC;
REVOKE ALL ON FUNCTION legal.current_institution_addendum(uuid, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION legal.institution_addendum_versions(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION legal.propose_institution_addendum(uuid, uuid, text, text, timestamptz) TO ductus_legal_app;
GRANT EXECUTE ON FUNCTION legal.decide_institution_addendum(bigint, uuid, text, boolean) TO ductus_legal_app;
GRANT EXECUTE ON FUNCTION legal.current_institution_addendum(uuid, text) TO ductus_legal_app;
GRANT EXECUTE ON FUNCTION legal.institution_addendum_versions(uuid) TO ductus_legal_app;

-- migrate:down
DROP FUNCTION legal.institution_addendum_versions(uuid);
DROP FUNCTION legal.current_institution_addendum(uuid, text);
DROP FUNCTION legal.decide_institution_addendum(bigint, uuid, text, boolean);
DROP FUNCTION legal.propose_institution_addendum(uuid, uuid, text, text, timestamptz);
DROP TABLE legal.institution_addendum;
DROP FUNCTION legal.institution_addendum_guard();
