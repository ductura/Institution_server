-- migrate:up

-- ARH-D2 (D-299), after 20261226380000: the trash and the deletion request
-- are for a work of the caller alone.
--
--   a team's document  evidence.document.principal_id is the member who opened
--                      it first, not its only author. Until there is a rule for
--                      teams, no document of evidence.team_document is trashed,
--                      restored, asked to be deleted or decided about; it reads
--                      as one that does not exist (C-23).
--   a submitted draft  a draft in the trash that is then submitted, or becomes
--                      a team's document, leaves the trash in the same
--                      transaction, so it does not stay marked for deletion.
--
-- Locks: the document, then its trash row or its deletion request, in every
-- path; a link to a team and a submission request hold the document FOR KEY
-- SHARE, so each of them and these calls wait for one another. No new table, no
-- new RPC; the grants of the replaced functions stay. Nothing is erased here.

SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA app TO ductus_evidence;
GRANT CREATE ON SCHEMA evidence TO ductus_evidence;
SET LOCAL ROLE ductus_evidence;

-- The trash row of a document that was just submitted or linked to a team is
-- closed as a restore. The actor is the owner of the draft: a live row exists
-- only for a document that is not yet a team's, and only its owner submits or
-- links that one. The key-share lock is the one the foreign key takes anyway:
-- it waits for a trash_draft in progress, whose row the UPDATE then sees.
-- greatest(): now() is the start of the transaction, which can precede the
-- trashing it waited for.
CREATE FUNCTION evidence.close_draft_trash() RETURNS trigger
LANGUAGE plpgsql SET search_path = ''
AS $$
DECLARE
  v_principal uuid;
BEGIN
  PERFORM 1 FROM evidence.document d
   WHERE d.id = NEW.document_id AND d.institution_id = NEW.institution_id
     FOR KEY SHARE;
  UPDATE evidence.draft_trash t SET restored_at = greatest(now(), t.trashed_at)
   WHERE t.document_id = NEW.document_id AND t.institution_id = NEW.institution_id AND t.restored_at IS NULL
  RETURNING t.principal_id INTO v_principal;
  IF FOUND THEN
    INSERT INTO evidence.work_deletion_event (institution_id, document_id, actor_id, kind)
    VALUES (NEW.institution_id, NEW.document_id, v_principal, 'draft_restored');
  END IF;
  RETURN NULL;
END
$$;
CREATE TRIGGER close_draft_trash AFTER INSERT ON evidence.submission_request
  FOR EACH ROW EXECUTE FUNCTION evidence.close_draft_trash();
CREATE TRIGGER close_draft_trash AFTER INSERT ON evidence.team_document
  FOR EACH ROW EXECUTE FUNCTION evidence.close_draft_trash();

-- The rows from before this migration, closed the same way.
WITH closed AS (
  UPDATE evidence.draft_trash t SET restored_at = greatest(now(), t.trashed_at)
   WHERE t.restored_at IS NULL
     AND (EXISTS (SELECT 1 FROM evidence.submission_request r
                   WHERE r.document_id = t.document_id AND r.institution_id = t.institution_id)
          OR EXISTS (SELECT 1 FROM evidence.team_document m
                      WHERE m.document_id = t.document_id AND m.institution_id = t.institution_id))
  RETURNING t.institution_id, t.document_id, t.principal_id
)
INSERT INTO evidence.work_deletion_event (institution_id, document_id, actor_id, kind)
SELECT c.institution_id, c.document_id, c.principal_id, 'draft_restored' FROM closed c;

-- As in 20261226380000; a team's document reads as not_found.
CREATE OR REPLACE FUNCTION app.trash_draft(p_document_id text)
RETURNS TABLE (outcome text, purge_after timestamptz)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_actor record;
  v_purge timestamptz;
BEGIN
  SELECT * INTO v_actor FROM app.current_actor();
  IF v_actor.user_id IS NULL OR v_actor.institution_id IS NULL THEN
    RETURN QUERY SELECT 'unauthenticated'::text, NULL::timestamptz; RETURN;
  END IF;
  -- The lock orders this against a submission request of the same document.
  PERFORM 1 FROM evidence.document d
   WHERE d.id = p_document_id AND d.institution_id = v_actor.institution_id
     AND d.principal_id = v_actor.user_id
     FOR UPDATE;
  IF NOT FOUND OR EXISTS (SELECT 1 FROM evidence.team_document m
                           WHERE m.document_id = p_document_id AND m.institution_id = v_actor.institution_id) THEN
    RETURN QUERY SELECT 'not_found'::text, NULL::timestamptz; RETURN;
  END IF;
  IF EXISTS (SELECT 1 FROM evidence.submission_request r
              WHERE r.document_id = p_document_id AND r.institution_id = v_actor.institution_id) THEN
    RETURN QUERY SELECT 'submitted'::text, NULL::timestamptz; RETURN;
  END IF;
  SELECT t.purge_after INTO v_purge FROM evidence.draft_trash t
   WHERE t.document_id = p_document_id AND t.restored_at IS NULL;
  IF FOUND THEN
    RETURN QUERY SELECT 'already_trashed'::text, v_purge; RETURN;
  END IF;
  INSERT INTO evidence.draft_trash (institution_id, document_id, principal_id, purge_after)
  VALUES (v_actor.institution_id, p_document_id, v_actor.user_id, now() + interval '30 days')
  RETURNING draft_trash.purge_after INTO v_purge;
  INSERT INTO evidence.work_deletion_event (institution_id, document_id, actor_id, kind)
  VALUES (v_actor.institution_id, p_document_id, v_actor.user_id, 'draft_trashed');
  RETURN QUERY SELECT 'trashed'::text, v_purge;
END
$$;

-- As in 20261226380000; a team's document reads as not_found.
CREATE OR REPLACE FUNCTION app.restore_draft(p_document_id text)
RETURNS TABLE (outcome text)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_actor record;
  v_trash record;
BEGIN
  SELECT * INTO v_actor FROM app.current_actor();
  IF v_actor.user_id IS NULL OR v_actor.institution_id IS NULL THEN
    RETURN QUERY SELECT 'unauthenticated'::text; RETURN;
  END IF;
  -- The document before the trash row, as evidence.close_draft_trash takes them.
  PERFORM 1 FROM evidence.document d
   WHERE d.id = p_document_id AND d.institution_id = v_actor.institution_id
     AND d.principal_id = v_actor.user_id
     FOR UPDATE;
  IF NOT FOUND OR EXISTS (SELECT 1 FROM evidence.team_document m
                           WHERE m.document_id = p_document_id AND m.institution_id = v_actor.institution_id) THEN
    RETURN QUERY SELECT 'not_found'::text; RETURN;
  END IF;
  SELECT t.id, t.purge_after INTO v_trash FROM evidence.draft_trash t
   WHERE t.document_id = p_document_id AND t.restored_at IS NULL
     FOR UPDATE;
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'not_trashed'::text; RETURN;
  END IF;
  IF now() >= v_trash.purge_after THEN
    RETURN QUERY SELECT 'expired'::text; RETURN;
  END IF;
  UPDATE evidence.draft_trash t SET restored_at = greatest(now(), t.trashed_at) WHERE t.id = v_trash.id;
  INSERT INTO evidence.work_deletion_event (institution_id, document_id, actor_id, kind)
  VALUES (v_actor.institution_id, p_document_id, v_actor.user_id, 'draft_restored');
  RETURN QUERY SELECT 'restored'::text;
END
$$;

-- As in 20261226380000, without a team's document.
CREATE OR REPLACE FUNCTION app.trashed_drafts()
RETURNS TABLE (document_id text, trashed_at timestamptz, purge_after timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT t.document_id, t.trashed_at, t.purge_after
    FROM app.current_actor() a
    JOIN evidence.draft_trash t
      ON t.institution_id = a.institution_id AND t.principal_id = a.user_id AND t.restored_at IS NULL
   WHERE NOT EXISTS (SELECT 1 FROM evidence.team_document m
                      WHERE m.document_id = t.document_id AND m.institution_id = t.institution_id)
   ORDER BY t.trashed_at DESC, t.document_id
$$;

-- As in 20261226380000; a team's document reads as not_found.
CREATE OR REPLACE FUNCTION app.request_work_deletion(p_document_id text, p_reason text)
RETURNS TABLE (outcome text, request_id uuid)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_actor record;
  v_open record;
  v_id uuid;
BEGIN
  SELECT * INTO v_actor FROM app.current_actor();
  IF v_actor.user_id IS NULL OR v_actor.institution_id IS NULL THEN
    RETURN QUERY SELECT 'unauthenticated'::text, NULL::uuid; RETURN;
  END IF;
  IF p_reason IS NULL OR char_length(p_reason) NOT BETWEEN 1 AND 1000 OR p_reason !~ '[^[:space:]]' THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  PERFORM 1 FROM evidence.document d
   WHERE d.id = p_document_id AND d.institution_id = v_actor.institution_id
     AND d.principal_id = v_actor.user_id
     FOR UPDATE;
  IF NOT FOUND OR EXISTS (SELECT 1 FROM evidence.team_document m
                           WHERE m.document_id = p_document_id AND m.institution_id = v_actor.institution_id) THEN
    RETURN QUERY SELECT 'not_found'::text, NULL::uuid; RETURN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM evidence.submission s
                   JOIN evidence.submission_request r
                     ON r.id = s.submission_request_id AND r.institution_id = s.institution_id
                  WHERE r.document_id = p_document_id AND r.institution_id = v_actor.institution_id) THEN
    RETURN QUERY SELECT 'not_submitted'::text, NULL::uuid; RETURN;
  END IF;
  SELECT q.id, q.state INTO v_open FROM evidence.work_deletion_request q
   WHERE q.document_id = p_document_id AND q.state <> 'rejected';
  IF FOUND THEN
    RETURN QUERY SELECT ('already_' || v_open.state)::text, v_open.id; RETURN;
  END IF;
  INSERT INTO evidence.work_deletion_request (institution_id, document_id, requester_id, reason)
  VALUES (v_actor.institution_id, p_document_id, v_actor.user_id, p_reason)
  RETURNING id INTO v_id;
  INSERT INTO evidence.work_deletion_event (institution_id, document_id, actor_id, kind, request_id)
  VALUES (v_actor.institution_id, p_document_id, v_actor.user_id, 'deletion_requested', v_id);
  RETURN QUERY SELECT 'requested'::text, v_id;
END
$$;

-- As in 20261226380000, without a pending request over a team's document:
-- nobody can decide it any more. A decided one stays the requester's history.
CREATE OR REPLACE FUNCTION app.my_work_deletion_requests()
RETURNS TABLE (id uuid, document_id text, reason text, state text, created_at timestamptz, decided_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT q.id, q.document_id, q.reason, q.state, q.created_at, q.decided_at
    FROM app.current_actor() a
    JOIN evidence.work_deletion_request q
      ON q.institution_id = a.institution_id AND q.requester_id = a.user_id
   WHERE q.state <> 'pending'
      OR NOT EXISTS (SELECT 1 FROM evidence.team_document m
                      WHERE m.document_id = q.document_id AND m.institution_id = q.institution_id)
   ORDER BY q.created_at DESC, q.id
$$;

-- As in 20261226380000; a request over a team's document reads as not_found,
-- for the approval and for the rejection, and is not in the pending list.
-- The document is locked before the team is looked up, so a link that another
-- transaction has not committed yet is waited for and then seen.
CREATE OR REPLACE FUNCTION app.work_deletion_decide(p_request_id uuid, p_approve boolean)
RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_actor record;
  v_request record;
  v_state text := CASE WHEN p_approve THEN 'approved' ELSE 'rejected' END;
BEGIN
  SELECT * INTO v_actor FROM app.current_actor();
  PERFORM 1 FROM evidence.document d
   WHERE d.institution_id = v_actor.institution_id
     AND d.id = (SELECT q.document_id FROM evidence.work_deletion_request q
                  WHERE q.id = p_request_id AND q.institution_id = v_actor.institution_id)
     FOR UPDATE;
  SELECT q.id, q.document_id, q.state INTO v_request FROM evidence.work_deletion_request q
   WHERE q.id = p_request_id AND q.institution_id = v_actor.institution_id
     FOR UPDATE;
  IF NOT FOUND OR EXISTS (SELECT 1 FROM evidence.team_document m
                           WHERE m.document_id = v_request.document_id
                             AND m.institution_id = v_actor.institution_id) THEN
    RETURN 'not_found';
  END IF;
  IF v_request.state <> 'pending' THEN
    RETURN 'already_decided';
  END IF;
  UPDATE evidence.work_deletion_request q
     SET state = v_state, decided_by = v_actor.user_id, decided_at = now()
   WHERE q.id = v_request.id;
  INSERT INTO evidence.work_deletion_event (institution_id, document_id, actor_id, kind, request_id)
  VALUES (v_actor.institution_id, v_request.document_id, v_actor.user_id, 'deletion_' || v_state, v_request.id);
  RETURN v_state;
END
$$;

CREATE OR REPLACE FUNCTION app.work_deletion_pending_of()
RETURNS TABLE (id uuid, document_id text, requester_id uuid, reason text, created_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT q.id, q.document_id, q.requester_id, q.reason, q.created_at
    FROM app.current_actor() a
    JOIN evidence.work_deletion_request q
      ON q.institution_id = a.institution_id AND q.state = 'pending'
   WHERE NOT EXISTS (SELECT 1 FROM evidence.team_document m
                      WHERE m.document_id = q.document_id AND m.institution_id = q.institution_id)
   ORDER BY q.created_at, q.id
$$;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_evidence;
REVOKE CREATE ON SCHEMA evidence FROM ductus_evidence;

-- migrate:down
-- Local only; staging and production only go forward (docs/BACKEND.md §6).
-- The trash rows closed above stay closed.
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA app TO ductus_evidence;
SET LOCAL ROLE ductus_evidence;
DROP TRIGGER close_draft_trash ON evidence.team_document;
DROP TRIGGER close_draft_trash ON evidence.submission_request;
DROP FUNCTION evidence.close_draft_trash();

CREATE OR REPLACE FUNCTION app.trash_draft(p_document_id text)
RETURNS TABLE (outcome text, purge_after timestamptz)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_actor record;
  v_purge timestamptz;
BEGIN
  SELECT * INTO v_actor FROM app.current_actor();
  IF v_actor.user_id IS NULL OR v_actor.institution_id IS NULL THEN
    RETURN QUERY SELECT 'unauthenticated'::text, NULL::timestamptz; RETURN;
  END IF;
  -- The lock orders this against a submission request of the same document.
  PERFORM 1 FROM evidence.document d
   WHERE d.id = p_document_id AND d.institution_id = v_actor.institution_id
     AND d.principal_id = v_actor.user_id
     FOR UPDATE;
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'not_found'::text, NULL::timestamptz; RETURN;
  END IF;
  IF EXISTS (SELECT 1 FROM evidence.submission_request r
              WHERE r.document_id = p_document_id AND r.institution_id = v_actor.institution_id) THEN
    RETURN QUERY SELECT 'submitted'::text, NULL::timestamptz; RETURN;
  END IF;
  SELECT t.purge_after INTO v_purge FROM evidence.draft_trash t
   WHERE t.document_id = p_document_id AND t.restored_at IS NULL;
  IF FOUND THEN
    RETURN QUERY SELECT 'already_trashed'::text, v_purge; RETURN;
  END IF;
  INSERT INTO evidence.draft_trash (institution_id, document_id, principal_id, purge_after)
  VALUES (v_actor.institution_id, p_document_id, v_actor.user_id, now() + interval '30 days')
  RETURNING draft_trash.purge_after INTO v_purge;
  INSERT INTO evidence.work_deletion_event (institution_id, document_id, actor_id, kind)
  VALUES (v_actor.institution_id, p_document_id, v_actor.user_id, 'draft_trashed');
  RETURN QUERY SELECT 'trashed'::text, v_purge;
END
$$;

CREATE OR REPLACE FUNCTION app.restore_draft(p_document_id text)
RETURNS TABLE (outcome text)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_actor record;
  v_trash record;
BEGIN
  SELECT * INTO v_actor FROM app.current_actor();
  IF v_actor.user_id IS NULL OR v_actor.institution_id IS NULL THEN
    RETURN QUERY SELECT 'unauthenticated'::text; RETURN;
  END IF;
  PERFORM 1 FROM evidence.document d
   WHERE d.id = p_document_id AND d.institution_id = v_actor.institution_id
     AND d.principal_id = v_actor.user_id;
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'not_found'::text; RETURN;
  END IF;
  SELECT t.id, t.purge_after INTO v_trash FROM evidence.draft_trash t
   WHERE t.document_id = p_document_id AND t.restored_at IS NULL
     FOR UPDATE;
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'not_trashed'::text; RETURN;
  END IF;
  IF now() >= v_trash.purge_after THEN
    RETURN QUERY SELECT 'expired'::text; RETURN;
  END IF;
  UPDATE evidence.draft_trash t SET restored_at = now() WHERE t.id = v_trash.id;
  INSERT INTO evidence.work_deletion_event (institution_id, document_id, actor_id, kind)
  VALUES (v_actor.institution_id, p_document_id, v_actor.user_id, 'draft_restored');
  RETURN QUERY SELECT 'restored'::text;
END
$$;

CREATE OR REPLACE FUNCTION app.trashed_drafts()
RETURNS TABLE (document_id text, trashed_at timestamptz, purge_after timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT t.document_id, t.trashed_at, t.purge_after
    FROM app.current_actor() a
    JOIN evidence.draft_trash t
      ON t.institution_id = a.institution_id AND t.principal_id = a.user_id AND t.restored_at IS NULL
   ORDER BY t.trashed_at DESC, t.document_id
$$;

CREATE OR REPLACE FUNCTION app.request_work_deletion(p_document_id text, p_reason text)
RETURNS TABLE (outcome text, request_id uuid)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_actor record;
  v_open record;
  v_id uuid;
BEGIN
  SELECT * INTO v_actor FROM app.current_actor();
  IF v_actor.user_id IS NULL OR v_actor.institution_id IS NULL THEN
    RETURN QUERY SELECT 'unauthenticated'::text, NULL::uuid; RETURN;
  END IF;
  IF p_reason IS NULL OR char_length(p_reason) NOT BETWEEN 1 AND 1000 OR p_reason !~ '[^[:space:]]' THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  PERFORM 1 FROM evidence.document d
   WHERE d.id = p_document_id AND d.institution_id = v_actor.institution_id
     AND d.principal_id = v_actor.user_id
     FOR UPDATE;
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'not_found'::text, NULL::uuid; RETURN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM evidence.submission s
                   JOIN evidence.submission_request r
                     ON r.id = s.submission_request_id AND r.institution_id = s.institution_id
                  WHERE r.document_id = p_document_id AND r.institution_id = v_actor.institution_id) THEN
    RETURN QUERY SELECT 'not_submitted'::text, NULL::uuid; RETURN;
  END IF;
  SELECT q.id, q.state INTO v_open FROM evidence.work_deletion_request q
   WHERE q.document_id = p_document_id AND q.state <> 'rejected';
  IF FOUND THEN
    RETURN QUERY SELECT ('already_' || v_open.state)::text, v_open.id; RETURN;
  END IF;
  INSERT INTO evidence.work_deletion_request (institution_id, document_id, requester_id, reason)
  VALUES (v_actor.institution_id, p_document_id, v_actor.user_id, p_reason)
  RETURNING id INTO v_id;
  INSERT INTO evidence.work_deletion_event (institution_id, document_id, actor_id, kind, request_id)
  VALUES (v_actor.institution_id, p_document_id, v_actor.user_id, 'deletion_requested', v_id);
  RETURN QUERY SELECT 'requested'::text, v_id;
END
$$;

CREATE OR REPLACE FUNCTION app.my_work_deletion_requests()
RETURNS TABLE (id uuid, document_id text, reason text, state text, created_at timestamptz, decided_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT q.id, q.document_id, q.reason, q.state, q.created_at, q.decided_at
    FROM app.current_actor() a
    JOIN evidence.work_deletion_request q
      ON q.institution_id = a.institution_id AND q.requester_id = a.user_id
   ORDER BY q.created_at DESC, q.id
$$;

CREATE OR REPLACE FUNCTION app.work_deletion_decide(p_request_id uuid, p_approve boolean)
RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_actor record;
  v_request record;
  v_state text := CASE WHEN p_approve THEN 'approved' ELSE 'rejected' END;
BEGIN
  SELECT * INTO v_actor FROM app.current_actor();
  SELECT q.id, q.document_id, q.state INTO v_request FROM evidence.work_deletion_request q
   WHERE q.id = p_request_id AND q.institution_id = v_actor.institution_id
     FOR UPDATE;
  IF NOT FOUND THEN
    RETURN 'not_found';
  END IF;
  IF v_request.state <> 'pending' THEN
    RETURN 'already_decided';
  END IF;
  UPDATE evidence.work_deletion_request q
     SET state = v_state, decided_by = v_actor.user_id, decided_at = now()
   WHERE q.id = v_request.id;
  INSERT INTO evidence.work_deletion_event (institution_id, document_id, actor_id, kind, request_id)
  VALUES (v_actor.institution_id, v_request.document_id, v_actor.user_id, 'deletion_' || v_state, v_request.id);
  RETURN v_state;
END
$$;

CREATE OR REPLACE FUNCTION app.work_deletion_pending_of()
RETURNS TABLE (id uuid, document_id text, requester_id uuid, reason text, created_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT q.id, q.document_id, q.requester_id, q.reason, q.created_at
    FROM app.current_actor() a
    JOIN evidence.work_deletion_request q
      ON q.institution_id = a.institution_id AND q.state = 'pending'
   ORDER BY q.created_at, q.id
$$;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_evidence;
RESET ROLE;
