-- IP-17, step E1b: the nightly check reads a chain in parts. A part is a run of
-- consecutive segments that starts at a stored copy of the document, so the
-- time and memory of one step do not grow with the length of the work.
--
-- evidence.chain_part_check remembers which parts the worker has checked. A
-- row is a reminder, never evidence:
-- * it counts only while it agrees with the chain, was written by the current
--   version of the check and names no key that has been revoked since;
-- * rows are append-only: no update, delete or truncate. The newest row of a
--   start decides, so a part that later fails stops being a checked one;
-- * where a part lies, how many segments it has and what they weigh is what
--   the database finds, not what the worker says.
--
-- The worker of the package's own evidence domain works through three RPCs.
-- Nobody reads the table directly (D-71, D-74, D-102), and the institution
-- comes from the package, never from a parameter. The copy a part starts from
-- is the existing evidence.reconstruction_checkpoint.
-- migrate:up

SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA evidence, app TO ductus_evidence;

SET LOCAL ROLE ductus_evidence;

CREATE TABLE evidence.chain_part_check (
  evidence_package_id text NOT NULL,
  institution_id uuid NOT NULL,
  document_id text NOT NULL,
  principal_id uuid NOT NULL,
  -- Segments before the part, and segments up to its end.
  from_position bigint NOT NULL CHECK (from_position BETWEEN 0 AND 9007199254740991),
  to_position bigint NOT NULL CHECK (to_position BETWEEN 1 AND 9007199254740991),
  first_sequence_from bigint NOT NULL,
  last_sequence_from bigint NOT NULL,
  -- The segment before the part; none before the first.
  previous_segment_hash text CHECK (previous_segment_hash ~ '^[0-9a-f]{64}$'),
  first_segment_hash text NOT NULL CHECK (first_segment_hash ~ '^[0-9a-f]{64}$'),
  last_segment_hash text NOT NULL CHECK (last_segment_hash ~ '^[0-9a-f]{64}$'),
  payload_bytes bigint NOT NULL CHECK (payload_bytes >= 0),
  outcome text NOT NULL CHECK (outcome IN ('verified', 'broken')),
  last_receipt_hash text CHECK (last_receipt_hash ~ '^[0-9a-f]{64}$'),
  document_hash text CHECK (document_hash ~ '^[0-9a-f]{64}$'),
  key_ids text[] NOT NULL CHECK (cardinality(key_ids) <= 1000 AND array_position(key_ids, NULL) IS NULL),
  check_version integer NOT NULL CHECK (check_version >= 1),
  checked_at timestamptz NOT NULL,
  PRIMARY KEY (evidence_package_id, institution_id, from_position, checked_at),
  FOREIGN KEY (evidence_package_id, institution_id, document_id, principal_id)
    REFERENCES evidence.package (id, institution_id, document_id, principal_id),
  FOREIGN KEY (evidence_package_id, institution_id, first_sequence_from)
    REFERENCES evidence.segment (evidence_package_id, institution_id, sequence_from),
  FOREIGN KEY (evidence_package_id, institution_id, last_sequence_from)
    REFERENCES evidence.segment (evidence_package_id, institution_id, sequence_from),
  CHECK (to_position > from_position AND last_sequence_from >= first_sequence_from),
  CHECK ((from_position = 0) = (previous_segment_hash IS NULL)),
  CHECK (outcome = 'broken'
         OR (last_receipt_hash IS NOT NULL AND document_hash IS NOT NULL AND cardinality(key_ids) >= 1))
);

-- The time is the database's.
CREATE FUNCTION evidence.seal_chain_part_check() RETURNS trigger
LANGUAGE plpgsql SET search_path = ''
AS $$
BEGIN
  NEW.checked_at := pg_catalog.clock_timestamp();
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION evidence.seal_chain_part_check() FROM PUBLIC;
CREATE TRIGGER chain_part_check_seal BEFORE INSERT ON evidence.chain_part_check
  FOR EACH ROW EXECUTE FUNCTION evidence.seal_chain_part_check();
CREATE TRIGGER chain_part_check_immutable BEFORE UPDATE OR DELETE ON evidence.chain_part_check
  FOR EACH ROW EXECUTE FUNCTION evidence.reject_append_only_change();
CREATE TRIGGER chain_part_check_no_truncate BEFORE TRUNCATE ON evidence.chain_part_check
  FOR EACH STATEMENT EXECUTE FUNCTION evidence.reject_append_only_change();

ALTER TABLE evidence.chain_part_check ENABLE ROW LEVEL SECURITY;
ALTER TABLE evidence.chain_part_check FORCE ROW LEVEL SECURITY;
CREATE POLICY evidence_chain_part_check_owner ON evidence.chain_part_check
  TO ductus_evidence USING (true) WITH CHECK (true);

-- Every work with a chain, by id after p_after. The checked parts are walked
-- from the first segment: the newest row of a start decides, and the walk ends
-- where a row is missing, failed, disagrees with the chain or names a key that
-- is not in force. What lies beyond is not checked:
-- * tail_position, tail_sequence, tail_since: where the unchecked rest starts
--   (the sequence of the segment before it, none for the first) and since when
--   it waits; tail_since is null when the whole chain is checked;
-- * again_*: the part that was checked longest ago, joined with the checked
--   parts after it while they fit into one part, and the time of that check.
CREATE FUNCTION app.worker_packages_next_chain_part(
  p_evidence_domain_id uuid, p_check_version integer, p_max_segments integer, p_max_bytes bigint,
  p_after text, p_limit integer)
RETURNS TABLE (evidence_package_id text, tail_position bigint, tail_sequence bigint, tail_since timestamptz,
               again_position bigint, again_sequence bigint, again_segments integer, again_since timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  IF p_evidence_domain_id IS NULL
     OR p_check_version IS NULL OR p_check_version < 1
     OR p_max_segments IS NULL OR p_max_segments NOT BETWEEN 1 AND 10000
     OR p_max_bytes IS NULL OR p_max_bytes NOT BETWEEN 1 AND 1073741824
     OR p_after IS NULL OR pg_catalog.length(p_after) > 128
     OR p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 500 THEN
    RAISE EXCEPTION 'invalid worker request' USING ERRCODE = '22023';
  END IF;

  RETURN QUERY
  WITH RECURSIVE page AS MATERIALIZED (
    SELECT k.id, k.institution_id, k.head_segment_hash, k.created_at
      FROM evidence.package k
     WHERE k.evidence_domain_id = p_evidence_domain_id AND k.head_segment_hash IS NOT NULL
       AND k.id COLLATE "C" > p_after COLLATE "C"
     ORDER BY k.id COLLATE "C"
     LIMIT p_limit
  ), walk AS (
    SELECT p.id, p.institution_id, 0 AS step, 0::bigint AS from_position, NULL::bigint AS from_sequence,
           0::bigint AS to_position, NULL::bigint AS to_sequence, NULL::text AS to_hash,
           0::bigint AS bytes, NULL::timestamptz AS checked_at
      FROM page p
    UNION ALL
    SELECT w.id, w.institution_id, w.step + 1, w.to_position, w.to_sequence,
           c.to_position, c.last_sequence_from, c.last_segment_hash, c.payload_bytes, c.checked_at
      FROM walk w
      CROSS JOIN LATERAL (
        SELECT x.* FROM evidence.chain_part_check x
         WHERE x.evidence_package_id = w.id AND x.institution_id = w.institution_id
           AND x.from_position = w.to_position AND x.check_version = p_check_version
         ORDER BY x.checked_at DESC
         LIMIT 1) c
     WHERE c.outcome = 'verified'
       AND c.previous_segment_hash IS NOT DISTINCT FROM w.to_hash
       AND EXISTS (
         SELECT 1 FROM evidence.segment g
          WHERE g.evidence_package_id = c.evidence_package_id AND g.institution_id = c.institution_id
            AND g.sequence_from = c.first_sequence_from AND g.segment_hash = c.first_segment_hash)
       AND EXISTS (
         SELECT 1 FROM evidence.segment g
          WHERE g.evidence_package_id = c.evidence_package_id AND g.institution_id = c.institution_id
            AND g.sequence_from = c.last_sequence_from AND g.segment_hash = c.last_segment_hash)
       AND NOT EXISTS (
         SELECT 1 FROM pg_catalog.unnest(c.key_ids) AS used (key_id)
          WHERE NOT EXISTS (
            SELECT 1 FROM evidence.signing_key s
             WHERE s.key_id = used.key_id AND s.evidence_domain_id = p_evidence_domain_id
               AND s.revoked_at IS NULL))
  )
  SELECT p.id, e.to_position, e.to_sequence,
         CASE WHEN e.to_hash IS DISTINCT FROM p.head_segment_hash THEN coalesce(n.accepted_at, p.created_at) END,
         a.from_position, a.from_sequence, j.segments, a.checked_at
    FROM page p
    CROSS JOIN LATERAL (
      SELECT w.to_position, w.to_sequence, w.to_hash FROM walk w
       WHERE w.id = p.id AND w.institution_id = p.institution_id
       ORDER BY w.step DESC LIMIT 1) e
    -- The first segment that is not checked: its age is how long the rest waits.
    LEFT JOIN LATERAL (
      SELECT g.accepted_at FROM evidence.segment g
       WHERE g.evidence_package_id = p.id AND g.institution_id = p.institution_id
         AND g.sequence_from > coalesce(e.to_sequence, -1)
       ORDER BY g.sequence_from LIMIT 1) n ON true
    LEFT JOIN LATERAL (
      SELECT w.step, w.from_position, w.from_sequence, w.checked_at FROM walk w
       WHERE w.id = p.id AND w.institution_id = p.institution_id AND w.step > 0
       ORDER BY w.checked_at, w.step LIMIT 1) a ON true
    LEFT JOIN LATERAL (
      SELECT pg_catalog.max(f.to_position - a.from_position)::integer AS segments
        FROM (SELECT w.step, w.to_position, pg_catalog.sum(w.bytes) OVER (ORDER BY w.step) AS bytes
                FROM walk w
               WHERE w.id = p.id AND w.institution_id = p.institution_id AND w.step >= a.step) f
       WHERE f.step = a.step
          OR (f.to_position - a.from_position <= p_max_segments AND f.bytes <= p_max_bytes)) j ON true
   ORDER BY p.id COLLATE "C";
END
$$;
REVOKE ALL ON FUNCTION app.worker_packages_next_chain_part(uuid, integer, integer, bigint, text, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.worker_packages_next_chain_part(uuid, integer, integer, bigint, text, integer)
  TO ductus_worker;

-- One part of the chain in chain order: the segment before it (position
-- p_from_position, named by its sequence; none for the first part) and then at
-- most p_max_segments segments of at most p_max_bytes together. A segment
-- larger than that is a part of its own. Only the first row carries documents:
-- the empty work the chain starts from and the copy the part starts from.
-- `is_last` marks the chain's last segment. No row when the package is unknown,
-- of another domain or has no such segment.
CREATE FUNCTION app.worker_package_chain_part(
  p_evidence_domain_id uuid, p_evidence_package_id text, p_from_position bigint, p_from_sequence bigint,
  p_max_segments integer, p_max_bytes bigint)
RETURNS TABLE (chain_position bigint, sequence_from bigint, institution_id uuid, segment_hash text,
               payload_bytes bigint, is_last boolean, head_segment_hash text, receipt_payload text,
               receipt_signature jsonb, initial_document text, start_document text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  IF p_evidence_domain_id IS NULL
     OR p_evidence_package_id IS NULL OR p_evidence_package_id !~ '^[a-z0-9][a-z0-9_-]{0,127}$'
     OR p_from_position IS NULL OR p_from_position NOT BETWEEN 0 AND 9007199254740991
     OR (p_from_position = 0) <> (p_from_sequence IS NULL)
     OR p_max_segments IS NULL OR p_max_segments NOT BETWEEN 1 AND 10000
     OR p_max_bytes IS NULL OR p_max_bytes NOT BETWEEN 1 AND 1073741824 THEN
    RAISE EXCEPTION 'invalid worker request' USING ERRCODE = '22023';
  END IF;

  RETURN QUERY
  WITH work AS MATERIALIZED (
    SELECT k.id, k.institution_id, k.document_id, k.head_segment_hash
      FROM evidence.package k
     WHERE k.id = p_evidence_package_id AND k.evidence_domain_id = p_evidence_domain_id
       AND (p_from_sequence IS NULL OR EXISTS (
         SELECT 1 FROM evidence.segment g
          WHERE g.evidence_package_id = k.id AND g.institution_id = k.institution_id
            AND g.sequence_from = p_from_sequence))
  ), ahead AS MATERIALIZED (
    -- One more than asked, so the last row knows whether another follows.
    SELECT g.id, g.sequence_from, g.segment_hash, g.payload_bytes::bigint AS bytes
      FROM work w
      JOIN evidence.segment g ON g.evidence_package_id = w.id AND g.institution_id = w.institution_id
     WHERE g.sequence_from > coalesce(p_from_sequence, -1)
     ORDER BY g.sequence_from
     LIMIT p_max_segments + 1
  ), sized AS (
    SELECT a.*, pg_catalog.row_number() OVER o AS place, pg_catalog.sum(a.bytes) OVER o AS total,
           pg_catalog.lead(a.id) OVER o IS NULL AS ends
      FROM ahead a WINDOW o AS (ORDER BY a.sequence_from)
  ), part AS (
    SELECT g.id, g.sequence_from, g.segment_hash, g.payload_bytes::bigint AS bytes, 0::bigint AS place,
           NOT EXISTS (SELECT 1 FROM ahead) AS ends
      FROM work w
      JOIN evidence.segment g ON g.evidence_package_id = w.id AND g.institution_id = w.institution_id
       AND g.sequence_from = p_from_sequence
    UNION ALL
    SELECT s.id, s.sequence_from, s.segment_hash, s.bytes, s.place, s.ends
      FROM sized s
     WHERE s.place <= p_max_segments AND (s.place = 1 OR s.total <= p_max_bytes)
  ), opening AS (
    SELECT pg_catalog.min(q.place) AS place FROM part q
  )
  SELECT p_from_position + q.place, q.sequence_from, w.institution_id, q.segment_hash, q.bytes, q.ends,
         w.head_segment_hash, r.receipt_payload, r.signature, i.body, c.body
    FROM work w
    CROSS JOIN part q
    CROSS JOIN opening o
    LEFT JOIN LATERAL (
      SELECT x.receipt_payload, x.signature FROM evidence.receipt x
       WHERE x.segment_id = q.id AND x.evidence_package_id = w.id
         AND x.institution_id = w.institution_id AND x.status = 'signed'
       ORDER BY x.created_at, x.id LIMIT 1) r ON true
    LEFT JOIN evidence.document_checkpoint i
      ON q.place = o.place AND i.document_id = w.document_id AND i.institution_id = w.institution_id
     AND i.revision = 0
     AND pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(i.body, 'UTF8')), 'hex') = i.content_hash
    LEFT JOIN evidence.reconstruction_checkpoint c
      ON q.place = o.place AND c.evidence_package_id = w.id AND c.institution_id = w.institution_id
     AND c.revision = p_from_position
   ORDER BY q.place;
END
$$;
REVOKE ALL ON FUNCTION app.worker_package_chain_part(uuid, text, bigint, bigint, integer, bigint) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.worker_package_chain_part(uuid, text, bigint, bigint, integer, bigint)
  TO ductus_worker;

-- Outcomes: recorded (a new row); exists (a failed part whose start already
-- does not count as checked needs no row); not_found (no package of this
-- domain, or no part of its chain between these segments: one answer).
CREATE FUNCTION app.worker_record_chain_part(
  p_evidence_domain_id uuid, p_evidence_package_id text, p_check_version integer, p_outcome text,
  p_from_position bigint, p_from_sequence bigint, p_to_position bigint, p_last_sequence bigint,
  p_last_segment_hash text, p_last_receipt_hash text, p_document_hash text, p_key_ids text[])
RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_package record;
  v_previous text;
  v_part record;
  v_last text;
BEGIN
  IF p_evidence_domain_id IS NULL
     OR p_evidence_package_id IS NULL OR p_evidence_package_id !~ '^[a-z0-9][a-z0-9_-]{0,127}$'
     OR p_check_version IS NULL OR p_check_version < 1
     OR p_outcome IS NULL OR p_outcome NOT IN ('verified', 'broken')
     OR p_from_position IS NULL OR p_from_position NOT BETWEEN 0 AND 9007199254740991
     OR (p_from_position = 0) <> (p_from_sequence IS NULL)
     OR p_to_position IS NULL OR p_to_position - p_from_position NOT BETWEEN 1 AND 10000
     OR p_last_sequence IS NULL
     OR p_last_segment_hash IS NULL OR p_last_segment_hash !~ '^[0-9a-f]{64}$'
     OR p_key_ids IS NULL OR pg_catalog.cardinality(p_key_ids) > 1000
     OR pg_catalog.array_position(p_key_ids, NULL) IS NOT NULL
     OR (p_outcome = 'verified' AND (
          p_last_receipt_hash IS NULL OR p_last_receipt_hash !~ '^[0-9a-f]{64}$'
          OR p_document_hash IS NULL OR p_document_hash !~ '^[0-9a-f]{64}$'
          OR pg_catalog.cardinality(p_key_ids) = 0))
     OR (p_outcome = 'broken' AND (p_last_receipt_hash IS NOT NULL OR p_document_hash IS NOT NULL
          OR pg_catalog.cardinality(p_key_ids) > 0)) THEN
    RAISE EXCEPTION 'invalid worker request' USING ERRCODE = '22023';
  END IF;

  SELECT p.id, p.institution_id, p.document_id, p.principal_id INTO v_package
    FROM evidence.package p
   WHERE p.id = p_evidence_package_id AND p.evidence_domain_id = p_evidence_domain_id;
  IF NOT FOUND THEN RETURN 'not_found'; END IF;

  -- A later part must follow one that was checked, which is what proves its
  -- position without counting the chain from the start.
  IF p_from_position > 0 THEN
    SELECT g.segment_hash INTO v_previous FROM evidence.segment g
     WHERE g.evidence_package_id = v_package.id AND g.institution_id = v_package.institution_id
       AND g.sequence_from = p_from_sequence;
    IF NOT EXISTS (
      SELECT 1 FROM evidence.chain_part_check c
       WHERE c.evidence_package_id = v_package.id AND c.institution_id = v_package.institution_id
         AND c.outcome = 'verified' AND c.to_position = p_from_position
         AND c.last_sequence_from = p_from_sequence AND c.last_segment_hash = v_previous) THEN
      RETURN 'not_found';
    END IF;
  END IF;

  SELECT pg_catalog.count(*) AS segments, pg_catalog.min(g.sequence_from) AS first_sequence,
         pg_catalog.sum(g.payload_bytes)::bigint AS bytes INTO v_part
    FROM (SELECT x.sequence_from, x.payload_bytes FROM evidence.segment x
           WHERE x.evidence_package_id = v_package.id AND x.institution_id = v_package.institution_id
             AND x.sequence_from > coalesce(p_from_sequence, -1) AND x.sequence_from <= p_last_sequence
           ORDER BY x.sequence_from LIMIT 10001) g;
  SELECT g.segment_hash INTO v_last FROM evidence.segment g
   WHERE g.evidence_package_id = v_package.id AND g.institution_id = v_package.institution_id
     AND g.sequence_from = p_last_sequence;
  IF v_part.segments <> p_to_position - p_from_position OR v_last IS DISTINCT FROM p_last_segment_hash THEN
    RETURN 'not_found';
  END IF;

  IF p_outcome = 'broken' AND coalesce((
    SELECT c.outcome FROM evidence.chain_part_check c
     WHERE c.evidence_package_id = v_package.id AND c.institution_id = v_package.institution_id
       AND c.from_position = p_from_position AND c.check_version = p_check_version
     ORDER BY c.checked_at DESC LIMIT 1), 'broken') = 'broken' THEN
    RETURN 'exists';
  END IF;

  INSERT INTO evidence.chain_part_check (
    evidence_package_id, institution_id, document_id, principal_id, from_position, to_position,
    first_sequence_from, last_sequence_from, previous_segment_hash, first_segment_hash, last_segment_hash,
    payload_bytes, outcome, last_receipt_hash, document_hash, key_ids, check_version
  )
  SELECT v_package.id, v_package.institution_id, v_package.document_id, v_package.principal_id,
         p_from_position, p_to_position, v_part.first_sequence, p_last_sequence, v_previous, g.segment_hash,
         v_last, v_part.bytes, p_outcome, p_last_receipt_hash, p_document_hash, p_key_ids, p_check_version
    FROM evidence.segment g
   WHERE g.evidence_package_id = v_package.id AND g.institution_id = v_package.institution_id
     AND g.sequence_from = v_part.first_sequence;
  RETURN 'recorded';
END
$$;
REVOKE ALL ON FUNCTION app.worker_record_chain_part(
  uuid, text, integer, text, bigint, bigint, bigint, bigint, text, text, text, text[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.worker_record_chain_part(
  uuid, text, integer, text, bigint, bigint, bigint, bigint, text, text, text, text[]) TO ductus_worker;

-- The new table joins the two lists that name every table and guard.
DO $$
DECLARE
  v_def text := pg_catalog.pg_get_functiondef('evidence.owner_separation_problems()'::regprocedure);
  v_old text := E'      (''chain_check'', ''chain_check_no_truncate'', ''evidence.reject_append_only_change'', 34),\n';
  v_new text :=
    E'      (''chain_part_check'', ''chain_part_check_immutable'', ''evidence.reject_append_only_change'', 27),\n'
    '      (''chain_part_check'', ''chain_part_check_no_truncate'', ''evidence.reject_append_only_change'', 34),\n'
    '      (''chain_part_check'', ''chain_part_check_seal'', ''evidence.seal_chain_part_check'', 7),\n';
BEGIN
  IF (length(v_def) - length(replace(v_def, v_old, ''))) <> length(v_old) THEN
    RAISE EXCEPTION 'owner_separation_problems does not contain the expected text once: %', v_old;
  END IF;
  EXECUTE replace(v_def, v_old, v_old || v_new);
END
$$;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
-- Only for the replacement below; revoked at the end.
GRANT CREATE ON SCHEMA app TO ductus_identity;
SET LOCAL ROLE ductus_identity;
DO $$
DECLARE
  v_def text := pg_catalog.pg_get_functiondef('app.institution_exit_sources()'::regprocedure);
  v_old text := E'    (''evidence.assistant_match_setting'', 10, ''{}''::text[]),\n';
  v_new text := E'    (''evidence.chain_part_check'', 14, ''{}''::text[]),\n';
BEGIN
  IF (length(v_def) - length(replace(v_def, v_old, ''))) <> length(v_old) THEN
    RAISE EXCEPTION 'institution_exit_sources does not contain the expected text once: %', v_old;
  END IF;
  EXECUTE replace(v_def, v_old, v_old || v_new);
END
$$;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_identity;
REVOKE CREATE ON SCHEMA evidence, app FROM ductus_evidence;

-- migrate:down
-- Local only; staging and production only go forward (Ductus docs/BACKEND.md §6).

SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA evidence, app TO ductus_evidence;
GRANT CREATE ON SCHEMA app TO ductus_identity;

SET LOCAL ROLE ductus_identity;
DO $$
BEGIN
  EXECUTE replace(
    pg_catalog.pg_get_functiondef('app.institution_exit_sources()'::regprocedure),
    E'    (''evidence.chain_part_check'', 14, ''{}''::text[]),\n', '');
END
$$;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
SET LOCAL ROLE ductus_evidence;
DO $$
BEGIN
  EXECUTE replace(
    pg_catalog.pg_get_functiondef('evidence.owner_separation_problems()'::regprocedure),
    E'      (''chain_part_check'', ''chain_part_check_immutable'', ''evidence.reject_append_only_change'', 27),\n'
    '      (''chain_part_check'', ''chain_part_check_no_truncate'', ''evidence.reject_append_only_change'', 34),\n'
    '      (''chain_part_check'', ''chain_part_check_seal'', ''evidence.seal_chain_part_check'', 7),\n', '');
END
$$;
DROP FUNCTION app.worker_record_chain_part(
  uuid, text, integer, text, bigint, bigint, bigint, bigint, text, text, text, text[]);
DROP FUNCTION app.worker_package_chain_part(uuid, text, bigint, bigint, integer, bigint);
DROP FUNCTION app.worker_packages_next_chain_part(uuid, integer, integer, bigint, text, integer);
DROP TABLE evidence.chain_part_check;
DROP FUNCTION evidence.seal_chain_part_check();

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_identity;
REVOKE CREATE ON SCHEMA evidence, app FROM ductus_evidence;
