-- IP-6 (docs/contracts/work-team-v1.md, "Dohvat promjena"): the accepted changes of a team's shared
-- document after the revision a device already has, with the author of each, for its present members.
--
--   app.team_document_changes_since   the only entry: the session, the input, the names
--   app.team_document_changes_page    membership, the submission's cut, the chain and the page; not
--                                     callable by the server
--
-- Both are STABLE, and so is all they call: membership, the cut, the head, the list and the authors
-- come from the one snapshot of the calling statement.
-- migrate:up
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA app TO ductus_evidence, ductus_identity;
SET LOCAL ROLE ductus_evidence;

CREATE FUNCTION app.team_document_changes_page(p_document_id text, p_user_id uuid, p_from_revision bigint, p_limit integer)
 RETURNS TABLE(outcome text, institution_id uuid, evidence_package_id text, head_revision bigint, head_segment_hash text,
               base_segment_hash text, revision bigint, segment_hash text, payload_bytes integer, author_id uuid)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $$
DECLARE
  v_institution uuid;
  v_head bigint;
  v_head_hash text;
  v_package text;
  v_packages bigint;
  v_submitted bigint;
  v_segment text;
  v_first_shared bigint;
  v_from_sequence bigint := 0;
  v_to_sequence bigint := 0;
  v_base_hash text;
  v_whole boolean;
  v_hashes text[];
  v_bytes integer[];
  v_authors uuid[];
BEGIN
  -- The rule by which a member works on the shared document (collaboration.actor_role): in its team now,
  -- a student of the course, teams on. No teacher's relation reads here, nor does a holder whose
  -- assignment has teams off. A work with no row in evidence.team_document is its owner's own.
  SELECT t.institution_id, d.current_revision INTO v_institution, v_head
    FROM evidence.team_document t
    JOIN evidence.document d ON d.id = t.document_id AND d.institution_id = t.institution_id
   WHERE t.document_id = p_document_id
     AND app.shared_document_team_of(t.assignment_id, p_user_id) = app.team_document_team(t.assignment_id, t.holder_id);
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'not_found'::text, NULL::uuid, NULL::text, NULL::bigint, NULL::text, NULL::text, NULL::bigint, NULL::text, NULL::integer, NULL::uuid;
    RETURN;
  END IF;

  SELECT pg_catalog.count(*), pg_catalog.min(p.id), pg_catalog.min(p.head_segment_hash)
    INTO v_packages, v_package, v_head_hash
    FROM evidence.package p
   WHERE p.document_id = p_document_id AND p.institution_id = v_institution;
  IF v_packages <> 1 OR (v_head = 0) <> (v_head_hash IS NULL) THEN
    RETURN QUERY SELECT 'unavailable'::text, v_institution, NULL::text, NULL::bigint, NULL::text, NULL::text, NULL::bigint, NULL::text, NULL::integer, NULL::uuid;
    RETURN;
  END IF;

  -- A submission that stands ends the record where the replay ends it (app.process_summary_record): at
  -- the last change whose receipt names the submitted revision. A withdrawn one ends nothing. A shared
  -- change is found by the revision of its author's row and only its own receipt is read; all receipts
  -- of the record are searched only for a change from before the sharing, which has no such row.
  SELECT pg_catalog.min(s.revision) INTO v_submitted
    FROM evidence.submission s
    JOIN evidence.submission_request r ON r.id = s.submission_request_id AND r.institution_id = s.institution_id
   WHERE r.document_id = p_document_id AND r.institution_id = v_institution
     AND NOT evidence.submission_withdrawn(s.id);
  IF v_submitted <> v_head THEN
    v_head := v_submitted;
    SELECT s.id, s.segment_hash INTO v_segment, v_head_hash
      FROM evidence.segment_author a
      JOIN evidence.segment s ON s.id = a.segment_id AND s.evidence_package_id = a.evidence_package_id
                             AND s.institution_id = a.institution_id
     WHERE a.document_id = p_document_id AND a.institution_id = v_institution AND a.revision = v_submitted
       AND a.evidence_package_id = v_package;
    -- Asked on its own, so that no plan opens the receipt of every change to find this one.
    PERFORM FROM evidence.receipt r
     WHERE r.segment_id = v_segment AND r.evidence_package_id = v_package AND r.institution_id = v_institution
       AND pg_catalog.jsonb_typeof(r.receipt_payload::jsonb -> 'revision') = 'number'
       AND (r.receipt_payload::jsonb ->> 'revision')::numeric = v_submitted;
    IF NOT FOUND THEN
      SELECT s.segment_hash INTO v_head_hash
        FROM evidence.segment s
        JOIN evidence.receipt r ON r.segment_id = s.id AND r.evidence_package_id = s.evidence_package_id
                               AND r.institution_id = s.institution_id
       WHERE s.evidence_package_id = v_package AND s.institution_id = v_institution
         AND pg_catalog.jsonb_typeof(r.receipt_payload::jsonb -> 'revision') = 'number'
         AND (r.receipt_payload::jsonb ->> 'revision')::numeric = v_submitted
       ORDER BY s.sequence_from DESC LIMIT 1;
    END IF;
    IF NOT FOUND THEN
      RETURN QUERY SELECT 'unavailable'::text, v_institution, NULL::text, NULL::bigint, NULL::text, NULL::text, NULL::bigint, NULL::text, NULL::integer, NULL::uuid;
      RETURN;
    END IF;
  END IF;
  IF p_from_revision >= v_head THEN
    RETURN QUERY SELECT CASE WHEN p_from_revision = v_head THEN 'found' ELSE 'ahead' END, v_institution, v_package, v_head, v_head_hash,
                        CASE WHEN p_from_revision = v_head THEN v_head_hash END,
                        NULL::bigint, NULL::text, NULL::integer, NULL::uuid;
    RETURN;
  END IF;

  -- One accepted commit is one segment and one revision. From the first shared revision on, each has
  -- its author's row; those before it are the holder's. The rule is that revision and not a time:
  -- the start of the sharing may carry an earlier time than a commit it waited for.
  SELECT pg_catalog.min(a.revision) INTO v_first_shared
    FROM evidence.segment_author a
   WHERE a.document_id = p_document_id AND a.institution_id = v_institution;

  -- The change of the revision the device has. Counting from the start is needed only before the
  -- sharing began, a part that no longer grows.
  IF p_from_revision > 0 THEN
    IF p_from_revision >= v_first_shared THEN
      SELECT s.sequence_from, s.sequence_to, s.segment_hash INTO v_from_sequence, v_to_sequence, v_base_hash
        FROM evidence.segment_author a
        JOIN evidence.segment s ON s.id = a.segment_id AND s.evidence_package_id = a.evidence_package_id
                               AND s.institution_id = a.institution_id
       WHERE a.document_id = p_document_id AND a.institution_id = v_institution AND a.revision = p_from_revision
         AND a.evidence_package_id = v_package;
    ELSE
      SELECT s.sequence_from, s.sequence_to, s.segment_hash INTO v_from_sequence, v_to_sequence, v_base_hash
        FROM evidence.segment s
       WHERE s.evidence_package_id = v_package AND s.institution_id = v_institution
       ORDER BY s.sequence_from OFFSET p_from_revision - 1 LIMIT 1;
    END IF;
  END IF;

  IF p_from_revision = 0 OR v_base_hash IS NOT NULL THEN
    SELECT pg_catalog.count(*) = least(p_limit, v_head - p_from_revision)
             AND pg_catalog.bool_and(
               c.document_id = p_document_id
               AND c.sequence_from = c.sequence_before + 1
               AND c.predecessor IS NOT DISTINCT FROM c.hash_before
               AND CASE WHEN c.at_revision >= v_first_shared THEN c.author_revision IS NOT DISTINCT FROM c.at_revision
                        ELSE c.author_revision IS NULL END
               AND (c.at_revision < v_head OR c.segment_hash = v_head_hash)),
           pg_catalog.array_agg(c.segment_hash ORDER BY c.at_revision),
           pg_catalog.array_agg(c.payload_bytes ORDER BY c.at_revision),
           pg_catalog.array_agg(coalesce(c.author_id, c.principal_id) ORDER BY c.at_revision)
      INTO v_whole, v_hashes, v_bytes, v_authors
      FROM (
        SELECT s.document_id, s.principal_id, s.segment_hash, s.payload_bytes, s.sequence_from,
               s.descriptor ->> 'predecessorSegmentHash' AS predecessor,
               a.author_id, a.revision AS author_revision,
               p_from_revision + pg_catalog.row_number() OVER w AS at_revision,
               coalesce(pg_catalog.lag(s.sequence_to) OVER w, v_to_sequence) AS sequence_before,
               coalesce(pg_catalog.lag(s.segment_hash) OVER w, v_base_hash) AS hash_before
          FROM (
            SELECT g.* FROM evidence.segment g
             WHERE g.evidence_package_id = v_package AND g.institution_id = v_institution
               AND g.sequence_from > v_from_sequence
             ORDER BY g.sequence_from LIMIT least(p_limit, v_head - p_from_revision)) s
          LEFT JOIN evidence.segment_author a ON a.segment_id = s.id AND a.evidence_package_id = s.evidence_package_id
                                             AND a.institution_id = s.institution_id
        WINDOW w AS (ORDER BY s.sequence_from)) c;
  END IF;
  -- A record that does not add up is answered as a whole or not at all.
  IF v_whole IS NOT TRUE THEN
    RETURN QUERY SELECT 'unavailable'::text, v_institution, NULL::text, NULL::bigint, NULL::text, NULL::text, NULL::bigint, NULL::text, NULL::integer, NULL::uuid;
    RETURN;
  END IF;
  RETURN QUERY
    SELECT 'found'::text, v_institution, v_package, v_head, v_head_hash, v_base_hash, p_from_revision + u.n, u.segment_hash, u.payload_bytes, u.author_id
      FROM ROWS FROM (pg_catalog.unnest(v_hashes), pg_catalog.unnest(v_bytes), pg_catalog.unnest(v_authors))
             WITH ORDINALITY AS u (segment_hash, payload_bytes, author_id, n)
     ORDER BY u.n;
END
$$;
REVOKE ALL ON FUNCTION app.team_document_changes_page(text, uuid, bigint, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.team_document_changes_page(text, uuid, bigint, integer) TO ductus_identity;

RESET ROLE;
SET LOCAL ROLE ductus_identity;

-- ZD401 without an open session, before anything about the input; ZD422 for a revision or a limit that
-- is none. 'not_found' is one answer for everyone who may not read, also for a revision that is not there.
-- One row when there is nothing after the revision: its revision is null.
CREATE FUNCTION app.team_document_changes_since(p_document_id text, p_from_revision bigint, p_limit integer)
 RETURNS TABLE(outcome text, institution_id uuid, evidence_package_id text, head_revision bigint, head_segment_hash text,
               base_segment_hash text, revision bigint, segment_hash text, payload_bytes integer,
               author_id uuid, given_name text, family_name text)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $$
DECLARE
  v_user uuid;
  v_institution uuid;
BEGIN
  SELECT r.user_id, r.institution_id INTO v_user, v_institution FROM institution.require_actor() r;
  IF p_from_revision IS NULL OR p_from_revision NOT BETWEEN 0 AND 9007199254740991
     OR p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 256 THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  -- An id that cannot be one is answered as one that is not there.
  RETURN QUERY
    SELECT c.outcome, CASE WHEN c.outcome = 'found' THEN c.institution_id END, c.evidence_package_id, c.head_revision, c.head_segment_hash,
           c.base_segment_hash, c.revision, c.segment_hash, c.payload_bytes, c.author_id, n.given_name, n.family_name
      FROM app.team_document_changes_page(p_document_id, v_user, p_from_revision, p_limit) c
      LEFT JOIN identity.person_name n ON n.user_id = c.author_id AND n.institution_id = v_institution
     WHERE c.outcome = 'not_found' OR c.institution_id = v_institution
     ORDER BY c.revision;
  -- The team is in another institution than the session.
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'not_found'::text, NULL::uuid, NULL::text, NULL::bigint, NULL::text, NULL::text, NULL::bigint, NULL::text,
                        NULL::integer, NULL::uuid, NULL::text, NULL::text;
  END IF;
END
$$;
REVOKE ALL ON FUNCTION app.team_document_changes_since(text, bigint, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.team_document_changes_since(text, bigint, integer) TO ductus_app;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_evidence, ductus_identity;
RESET ROLE;

-- migrate:down
-- Local only: staging and production migrate forward (docs/BACKEND.md 6).
SET LOCAL ROLE ductus_migrator;
SET LOCAL ROLE ductus_identity;
DROP FUNCTION app.team_document_changes_since(text, bigint, integer);
RESET ROLE;
SET LOCAL ROLE ductus_migrator;
SET LOCAL ROLE ductus_evidence;
DROP FUNCTION app.team_document_changes_page(text, uuid, bigint, integer);
RESET ROLE;
