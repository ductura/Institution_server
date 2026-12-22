-- migrate:up
-- ARH-D2 (plan ARHITEKTURA-ULOGA, D-299), database part: a student moves a
-- draft of their own to the trash and can restore it for 30 days; for a
-- submitted work the student files a deletion request, which the admin of the
-- work's institution approves or rejects. Every step leaves a row in a trail
-- that names who, what, when and which request, never the content.
--
--   evidence.draft_trash            one row per move to the trash; the only
--                                   change is restored_at, set once
--   evidence.work_deletion_request  the requests; the only change is the one
--                                   decision (pending to approved or rejected)
--   evidence.work_deletion_event    the trail; append-only
--
-- A draft is a document of the caller (evidence.document.principal_id) for
-- which no submission was ever requested; a submitted work is one with a
-- recorded evidence.submission. The relation is the ownership of the document
-- (C-23): nobody else trashes, restores or requests, the teacher and the
-- admin included, and a document that is not the caller's reads as not_found.
-- Only the admin (institution.institution_role 'admin', in force) of the
-- request's institution decides; the institution always comes from the
-- session. The app admin and the network engineer have no path here.
--
-- What this does not do (D-30 retention is PRIJEDLOG, Q-16): it never removes
-- a document, a revision or a submission. purge_after only records when the
-- draft may go; an approved request only records the decision. The purge and
-- the execution after retention are a later step.
--
-- The web role reaches the tables only through the RPCs below. The student's
-- functions belong to the evidence role; the decision is checked by functions
-- of the identity role, which call two evidence helpers granted only to it
-- (the split of 20261210140000_event_dispute.sql).
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA app TO ductus_identity, ductus_evidence;
GRANT CREATE ON SCHEMA evidence TO ductus_evidence;
GRANT USAGE ON SCHEMA identity TO ductus_evidence;
SET LOCAL ROLE ductus_identity;
GRANT REFERENCES ON identity.user_account TO ductus_evidence;
RESET ROLE;
SET LOCAL ROLE ductus_migrator;

SET LOCAL ROLE ductus_evidence;

CREATE TABLE evidence.draft_trash (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  institution_id uuid NOT NULL,
  document_id text NOT NULL,
  principal_id uuid NOT NULL,
  trashed_at timestamptz NOT NULL DEFAULT now(),
  purge_after timestamptz NOT NULL,
  restored_at timestamptz,
  CHECK (purge_after > trashed_at),
  CHECK (restored_at IS NULL OR restored_at >= trashed_at),
  FOREIGN KEY (document_id, institution_id, principal_id)
    REFERENCES evidence.document (id, institution_id, principal_id)
);
-- At most one live trash row per document.
CREATE UNIQUE INDEX draft_trash_live_key ON evidence.draft_trash (document_id) WHERE restored_at IS NULL;
CREATE INDEX draft_trash_owner_idx ON evidence.draft_trash (institution_id, principal_id, trashed_at);

CREATE TABLE evidence.work_deletion_request (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  institution_id uuid NOT NULL,
  document_id text NOT NULL,
  requester_id uuid NOT NULL,
  reason text NOT NULL CHECK (char_length(reason) BETWEEN 1 AND 1000 AND reason ~ '[^[:space:]]'),
  state text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending', 'approved', 'rejected')),
  created_at timestamptz NOT NULL DEFAULT now(),
  decided_by uuid,
  decided_at timestamptz,
  CHECK ((state = 'pending') = (decided_by IS NULL) AND (decided_by IS NULL) = (decided_at IS NULL)),
  UNIQUE (id, institution_id),
  FOREIGN KEY (document_id, institution_id, requester_id)
    REFERENCES evidence.document (id, institution_id, principal_id),
  FOREIGN KEY (decided_by, institution_id) REFERENCES identity.user_account (id, institution_id)
);
-- One open or approved request per document; a rejected one leaves room.
CREATE UNIQUE INDEX work_deletion_request_open_key
  ON evidence.work_deletion_request (document_id) WHERE state <> 'rejected';
CREATE INDEX work_deletion_request_pending_idx
  ON evidence.work_deletion_request (institution_id, created_at) WHERE state = 'pending';

CREATE TABLE evidence.work_deletion_event (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  institution_id uuid NOT NULL,
  document_id text NOT NULL,
  actor_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('draft_trashed', 'draft_restored', 'deletion_requested',
                                     'deletion_approved', 'deletion_rejected')),
  request_id uuid,
  occurred_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((request_id IS NULL) = (kind IN ('draft_trashed', 'draft_restored'))),
  FOREIGN KEY (document_id, institution_id) REFERENCES evidence.document (id, institution_id),
  FOREIGN KEY (actor_id, institution_id) REFERENCES identity.user_account (id, institution_id),
  FOREIGN KEY (request_id, institution_id) REFERENCES evidence.work_deletion_request (id, institution_id)
);
CREATE INDEX work_deletion_event_document_idx ON evidence.work_deletion_event (institution_id, document_id, occurred_at);

-- The one change of a trash row: restored_at, once; everything else stays.
CREATE FUNCTION evidence.draft_trash_restore_only() RETURNS trigger
LANGUAGE plpgsql SET search_path = ''
AS $$
BEGIN
  IF OLD.restored_at IS NULL AND NEW.restored_at IS NOT NULL
     AND (NEW.id, NEW.institution_id, NEW.document_id, NEW.principal_id, NEW.trashed_at, NEW.purge_after)
         IS NOT DISTINCT FROM (OLD.id, OLD.institution_id, OLD.document_id, OLD.principal_id, OLD.trashed_at, OLD.purge_after) THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'append-only row' USING ERRCODE = 'ZD403';
END
$$;
-- The one change of a request: its decision, once.
CREATE FUNCTION evidence.work_deletion_request_decide_only() RETURNS trigger
LANGUAGE plpgsql SET search_path = ''
AS $$
BEGIN
  IF OLD.state = 'pending' AND NEW.state IN ('approved', 'rejected')
     AND (NEW.id, NEW.institution_id, NEW.document_id, NEW.requester_id, NEW.reason, NEW.created_at)
         IS NOT DISTINCT FROM (OLD.id, OLD.institution_id, OLD.document_id, OLD.requester_id, OLD.reason, OLD.created_at) THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'append-only row' USING ERRCODE = 'ZD403';
END
$$;
CREATE TRIGGER draft_trash_restore_only BEFORE UPDATE ON evidence.draft_trash
  FOR EACH ROW EXECUTE FUNCTION evidence.draft_trash_restore_only();
CREATE TRIGGER work_deletion_request_decide_only BEFORE UPDATE ON evidence.work_deletion_request
  FOR EACH ROW EXECUTE FUNCTION evidence.work_deletion_request_decide_only();
CREATE TRIGGER work_deletion_event_append_only BEFORE UPDATE ON evidence.work_deletion_event
  FOR EACH ROW EXECUTE FUNCTION evidence.reject_append_only_change();
CREATE TRIGGER draft_trash_no_delete BEFORE DELETE ON evidence.draft_trash
  FOR EACH ROW EXECUTE FUNCTION evidence.reject_append_only_change();
CREATE TRIGGER work_deletion_request_no_delete BEFORE DELETE ON evidence.work_deletion_request
  FOR EACH ROW EXECUTE FUNCTION evidence.reject_append_only_change();
CREATE TRIGGER work_deletion_event_no_delete BEFORE DELETE ON evidence.work_deletion_event
  FOR EACH ROW EXECUTE FUNCTION evidence.reject_append_only_change();
CREATE TRIGGER draft_trash_no_truncate BEFORE TRUNCATE ON evidence.draft_trash
  FOR EACH STATEMENT EXECUTE FUNCTION evidence.reject_append_only_change();
CREATE TRIGGER work_deletion_request_no_truncate BEFORE TRUNCATE ON evidence.work_deletion_request
  FOR EACH STATEMENT EXECUTE FUNCTION evidence.reject_append_only_change();
CREATE TRIGGER work_deletion_event_no_truncate BEFORE TRUNCATE ON evidence.work_deletion_event
  FOR EACH STATEMENT EXECUTE FUNCTION evidence.reject_append_only_change();

ALTER TABLE evidence.draft_trash ENABLE ROW LEVEL SECURITY;
ALTER TABLE evidence.draft_trash FORCE ROW LEVEL SECURITY;
CREATE POLICY draft_trash_owner ON evidence.draft_trash TO ductus_evidence USING (true) WITH CHECK (true);
ALTER TABLE evidence.work_deletion_request ENABLE ROW LEVEL SECURITY;
ALTER TABLE evidence.work_deletion_request FORCE ROW LEVEL SECURITY;
CREATE POLICY work_deletion_request_owner ON evidence.work_deletion_request TO ductus_evidence USING (true) WITH CHECK (true);
ALTER TABLE evidence.work_deletion_event ENABLE ROW LEVEL SECURITY;
ALTER TABLE evidence.work_deletion_event FORCE ROW LEVEL SECURITY;
CREATE POLICY work_deletion_event_owner ON evidence.work_deletion_event TO ductus_evidence USING (true) WITH CHECK (true);

-- The caller moves a draft of their own to the trash for 30 days.
CREATE FUNCTION app.trash_draft(p_document_id text)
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
REVOKE ALL ON FUNCTION app.trash_draft(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.trash_draft(text) TO ductus_app;

-- The caller restores a draft of their own from the trash before purge_after.
CREATE FUNCTION app.restore_draft(p_document_id text)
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
REVOKE ALL ON FUNCTION app.restore_draft(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.restore_draft(text) TO ductus_app;

-- The caller's drafts in the trash, the expired ones included, newest first.
CREATE FUNCTION app.trashed_drafts()
RETURNS TABLE (document_id text, trashed_at timestamptz, purge_after timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT t.document_id, t.trashed_at, t.purge_after
    FROM app.current_actor() a
    JOIN evidence.draft_trash t
      ON t.institution_id = a.institution_id AND t.principal_id = a.user_id AND t.restored_at IS NULL
   ORDER BY t.trashed_at DESC, t.document_id
$$;
REVOKE ALL ON FUNCTION app.trashed_drafts() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.trashed_drafts() TO ductus_app;

-- The caller asks for a submitted work of their own to be deleted. The
-- reason is 1 to 1000 characters with one that is not blank; else ZD422,
-- before anything about the document is read.
CREATE FUNCTION app.request_work_deletion(p_document_id text, p_reason text)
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
REVOKE ALL ON FUNCTION app.request_work_deletion(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.request_work_deletion(text, text) TO ductus_app;

-- The caller's own requests, newest first.
CREATE FUNCTION app.my_work_deletion_requests()
RETURNS TABLE (id uuid, document_id text, reason text, state text, created_at timestamptz, decided_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT q.id, q.document_id, q.reason, q.state, q.created_at, q.decided_at
    FROM app.current_actor() a
    JOIN evidence.work_deletion_request q
      ON q.institution_id = a.institution_id AND q.requester_id = a.user_id
   ORDER BY q.created_at DESC, q.id
$$;
REVOKE ALL ON FUNCTION app.my_work_deletion_requests() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.my_work_deletion_requests() TO ductus_app;

-- The decision and the pending list. Neither checks access: only the identity
-- functions below call them, after their check of the admin role. Both keep
-- to the session's institution, so a request of another reads as not_found.
CREATE FUNCTION app.work_deletion_decide(p_request_id uuid, p_approve boolean)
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
REVOKE ALL ON FUNCTION app.work_deletion_decide(uuid, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.work_deletion_decide(uuid, boolean) TO ductus_identity;

CREATE FUNCTION app.work_deletion_pending_of()
RETURNS TABLE (id uuid, document_id text, requester_id uuid, reason text, created_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT q.id, q.document_id, q.requester_id, q.reason, q.created_at
    FROM app.current_actor() a
    JOIN evidence.work_deletion_request q
      ON q.institution_id = a.institution_id AND q.state = 'pending'
   ORDER BY q.created_at, q.id
$$;
REVOKE ALL ON FUNCTION app.work_deletion_pending_of() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.work_deletion_pending_of() TO ductus_identity;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
SET LOCAL ROLE ductus_identity;

-- The admin of the caller's institution, the role in force; else ZD403.
CREATE FUNCTION app.approve_work_deletion(p_request_id uuid)
RETURNS TABLE (outcome text)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_user uuid;
  v_institution uuid;
BEGIN
  SELECT r.user_id, r.institution_id INTO v_user, v_institution FROM institution.require_actor() r;
  PERFORM 1 FROM institution.institution_role r
   WHERE r.institution_id = v_institution AND r.user_id = v_user AND r.role = 'admin'
     AND institution.role_in_force(r);
  IF NOT FOUND THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  RETURN QUERY SELECT app.work_deletion_decide(p_request_id, true);
END
$$;
REVOKE ALL ON FUNCTION app.approve_work_deletion(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.approve_work_deletion(uuid) TO ductus_app;

CREATE FUNCTION app.reject_work_deletion(p_request_id uuid)
RETURNS TABLE (outcome text)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_user uuid;
  v_institution uuid;
BEGIN
  SELECT r.user_id, r.institution_id INTO v_user, v_institution FROM institution.require_actor() r;
  PERFORM 1 FROM institution.institution_role r
   WHERE r.institution_id = v_institution AND r.user_id = v_user AND r.role = 'admin'
     AND institution.role_in_force(r);
  IF NOT FOUND THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  RETURN QUERY SELECT app.work_deletion_decide(p_request_id, false);
END
$$;
REVOKE ALL ON FUNCTION app.reject_work_deletion(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.reject_work_deletion(uuid) TO ductus_app;

CREATE FUNCTION app.pending_work_deletions()
RETURNS TABLE (id uuid, document_id text, requester_id uuid, reason text, created_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_user uuid;
  v_institution uuid;
BEGIN
  SELECT r.user_id, r.institution_id INTO v_user, v_institution FROM institution.require_actor() r;
  PERFORM 1 FROM institution.institution_role r
   WHERE r.institution_id = v_institution AND r.user_id = v_user AND r.role = 'admin'
     AND institution.role_in_force(r);
  IF NOT FOUND THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  RETURN QUERY SELECT * FROM app.work_deletion_pending_of();
END
$$;
REVOKE ALL ON FUNCTION app.pending_work_deletions() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.pending_work_deletions() TO ductus_app;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
SET LOCAL ROLE ductus_identity;
REVOKE REFERENCES ON identity.user_account FROM ductus_evidence;
RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_identity, ductus_evidence;
REVOKE CREATE ON SCHEMA evidence FROM ductus_evidence;
REVOKE USAGE ON SCHEMA identity FROM ductus_evidence;

-- migrate:down
-- Local only; staging and production only go forward (docs/BACKEND.md §6).
SET LOCAL ROLE ductus_migrator;
SET LOCAL ROLE ductus_identity;
DROP FUNCTION app.pending_work_deletions();
DROP FUNCTION app.reject_work_deletion(uuid);
DROP FUNCTION app.approve_work_deletion(uuid);
RESET ROLE;
SET LOCAL ROLE ductus_migrator;
SET LOCAL ROLE ductus_evidence;
DROP FUNCTION app.work_deletion_pending_of();
DROP FUNCTION app.work_deletion_decide(uuid, boolean);
DROP FUNCTION app.my_work_deletion_requests();
DROP FUNCTION app.request_work_deletion(text, text);
DROP FUNCTION app.trashed_drafts();
DROP FUNCTION app.restore_draft(text);
DROP FUNCTION app.trash_draft(text);
DROP TABLE evidence.work_deletion_event;
DROP TABLE evidence.work_deletion_request;
DROP TABLE evidence.draft_trash;
DROP FUNCTION evidence.work_deletion_request_decide_only();
DROP FUNCTION evidence.draft_trash_restore_only();
RESET ROLE;
