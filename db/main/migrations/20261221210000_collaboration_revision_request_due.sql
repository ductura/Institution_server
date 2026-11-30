-- migrate:up
-- SRV-8D dorada-zahtjev-rok (val 8; Daniel's C-8 "Rok dorade: Da" and the
-- orchestrator's addendum of 29 Nov 2026, decision SRV-8D "Da, otvori
-- zadatak"): a revision request carries its own optional due date. The due
-- date the teacher writes when returning a whole work
-- (evidence.submission_return.revision_due_at, 20261213100600) is unchanged;
-- this one belongs to one request on one range of the work.
--
--   collaboration.revision_request.due_at   null (no due date) or a whole UTC
--                                           minute (D-24). Set once, when the
--                                           request is created; respond,
--                                           accept, reopen, rereview and
--                                           withdraw never change it.
--   collaboration.create_revision_request(text, jsonb, text, bigint, timestamptz)
--       the four-argument create (20261106220000) unchanged in what it checks
--       and writes, then the due date: a due date that is not a whole minute,
--       is not after now() or is outside the column's range is ZD422, and the
--       whole call rolls back. Errors keep the order of the four-argument
--       create (ZD401, ZD403, ZD422), the due date checked last.
--   collaboration.list_revision_requests_due(text)
--       every row of list_revision_requests (the same access decision: the
--       student owner and a teacher of the work, everybody else ZD403) with
--       the due date of its request. One statement, so one snapshot.
--
-- The four-argument create and list_revision_requests are not changed. No new
-- table and no new policy: revision_request keeps forced RLS with only its
-- owner's policy (pgTAP 110), and no runtime role has a privilege on it.
-- Nothing here writes the document, a revision, a segment, a receipt or a hash.
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA collaboration TO ductus_identity;
SET LOCAL ROLE ductus_identity;

ALTER TABLE collaboration.revision_request
  ADD COLUMN due_at timestamptz
    CHECK (due_at >= '0001-01-01T00:00:00Z' AND due_at < '10000-01-01T00:00:00Z'
           AND date_bin('1 minute', due_at, timestamptz '2000-01-01 00:00:00+00') = due_at);

CREATE FUNCTION collaboration.create_revision_request(
  p_document_id text, p_anchor jsonb, p_instruction text, p_requested_revision bigint, p_due_at timestamptz
)
RETURNS TABLE (request_id uuid, row_seq bigint, version integer, state text, due_at timestamptz)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_row record;
BEGIN
  -- Session, scope, role, lock, submitted, input and the write, as before.
  SELECT c.request_id, c.row_seq, c.version, c.state INTO v_row
    FROM collaboration.create_revision_request(p_document_id, p_anchor, p_instruction, p_requested_revision) c;
  IF p_due_at IS NOT NULL THEN
    -- Checked before the table constraint, whose error would quote the row.
    -- A raise here undoes the request written above.
    IF p_due_at < '0001-01-01T00:00:00Z' OR p_due_at >= '10000-01-01T00:00:00Z'
       OR date_bin('1 minute', p_due_at, timestamptz '2000-01-01 00:00:00+00') <> p_due_at
       OR p_due_at <= now() THEN
      RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
    END IF;
    UPDATE collaboration.revision_request r SET due_at = p_due_at WHERE r.id = v_row.request_id;
  END IF;
  RETURN QUERY SELECT v_row.request_id::uuid, v_row.row_seq::bigint, v_row.version::integer,
                      v_row.state::text, p_due_at;
END
$$;

CREATE FUNCTION collaboration.list_revision_requests_due(p_document_id text)
RETURNS TABLE (
  request_id uuid, request_state text, request_version integer, request_row_seq bigint, anchor jsonb,
  version integer, instruction text, requested_revision bigint, opened_is_own boolean, opened_window timestamptz,
  response_kind text, response_explanation text, response_revision bigint, response_is_own boolean,
  response_window timestamptz, closed_as text, closed_is_own boolean, closed_window timestamptz,
  accepted_revision bigint, accepted_range_hash text, due_at timestamptz
)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  -- The access decision and the order are list_revision_requests'; the join
  -- only adds the due date of each row's request (the request id is unique).
  SELECT l.request_id, l.request_state, l.request_version, l.request_row_seq, l.anchor,
         l.version, l.instruction, l.requested_revision, l.opened_is_own, l.opened_window,
         l.response_kind, l.response_explanation, l.response_revision, l.response_is_own,
         l.response_window, l.closed_as, l.closed_is_own, l.closed_window,
         l.accepted_revision, l.accepted_range_hash, r.due_at
    FROM collaboration.list_revision_requests(p_document_id) WITH ORDINALITY AS l
    JOIN collaboration.revision_request r ON r.id = l.request_id
   ORDER BY l.ordinality
$$;

REVOKE ALL ON FUNCTION
  collaboration.create_revision_request(text, jsonb, text, bigint, timestamptz),
  collaboration.list_revision_requests_due(text)
FROM PUBLIC;
GRANT EXECUTE ON FUNCTION
  collaboration.create_revision_request(text, jsonb, text, bigint, timestamptz),
  collaboration.list_revision_requests_due(text)
TO ductus_app;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA collaboration FROM ductus_identity;

-- migrate:down
-- Local only; staging and production only go forward (docs/BACKEND.md §6).
SET LOCAL ROLE ductus_identity;
DROP FUNCTION collaboration.list_revision_requests_due(text);
DROP FUNCTION collaboration.create_revision_request(text, jsonb, text, bigint, timestamptz);
ALTER TABLE collaboration.revision_request DROP COLUMN due_at;
RESET ROLE;
