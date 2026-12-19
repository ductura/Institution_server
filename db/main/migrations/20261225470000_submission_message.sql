-- migrate:up
-- ED-OGL-6-SRV (Ductus#2074 c.7825274188, LAB-EDITOR BLOK ED-OGL-6): the
-- student's message to the mentor with a submission ("Poruka mentoru"). It is
-- given at the click that asks to submit and recorded with that request, in
-- the same transaction, so the first click binds the message as it binds the
-- revision (P5, P8): a repeated click answers the stored message, never a new
-- one. A withdrawn submission's next attempt is a new request with its own
-- message.
--
-- The rule of the text is the rule of every revision text
-- (collaboration.is_revision_text, 20261106160000): NFC, 1 to 2000 code
-- points (REVISION_TEXT_MAX), a visible character, no control character but
-- newline and tab, no bidi control. The web process normalizes first (NFC,
-- trim, empty is none); the database only accepts what already holds. No
-- message is no row, never an empty one.
--
--   evidence.submission_request_message   the message of one request to
--                                          submit; append only, written only by
--                                          the function below, read by nobody
--                                          else yet
--   evidence.is_submission_message        the text rule, the same body as
--                                          collaboration.is_revision_text (the
--                                          evidence role has no usage on that
--                                          schema; 411-submission-message.sql
--                                          holds the two equal)
--   app.request_submission(text, bigint, text)
--                                          the overload of the click that takes
--                                          the message: the session, the text
--                                          rule ('invalid', nothing written),
--                                          then the two-argument click
--                                          unchanged, and only when that click
--                                          wrote the request, its message; it
--                                          answers the message stored with the
--                                          request it names
--
-- The two-argument app.request_submission is not changed (the earlier majors
-- of the route keep calling it), as app.commit_evidence_segment keeps its
-- shorter overloads. The message is not in the signed receipt (its format,
-- ductus-submission-receipt-v2, is unchanged) and never reaches a log.
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA evidence, app TO ductus_evidence;
SET LOCAL ROLE ductus_evidence;

CREATE FUNCTION evidence.is_submission_message(p_text text) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = ''
AS $$
  SELECT p_text IS NOT NULL AND p_text IS NFC NORMALIZED
    AND char_length(p_text) BETWEEN 1 AND 2000
    AND translate(p_text, E'\n\t', '') !~ '[[:cntrl:]]'
    AND p_text !~ E'[\u202A-\u202E\u2066-\u2069]'
    AND p_text ~ E'[^\u0009-\u000D\u0020\u0085\u00A0\u1680\u2000-\u200D\u2028\u2029\u202F\u205F\u2060\u3000\uFEFF]'
$$;
REVOKE ALL ON FUNCTION evidence.is_submission_message(text) FROM PUBLIC;

CREATE TABLE evidence.submission_request_message (
  request_id uuid PRIMARY KEY,
  institution_id uuid NOT NULL,
  -- The principal of the request (for a team's document its holder).
  principal_id uuid NOT NULL,
  message text NOT NULL CHECK (evidence.is_submission_message(message)),
  FOREIGN KEY (request_id, institution_id, principal_id)
    REFERENCES evidence.submission_request (id, institution_id, principal_id)
);

-- Forced RLS with only the owner's policy: no runtime role has any privilege
-- on the table; written only inside the function below and never changed,
-- also not by the owner.
ALTER TABLE evidence.submission_request_message ENABLE ROW LEVEL SECURITY;
ALTER TABLE evidence.submission_request_message FORCE ROW LEVEL SECURITY;
CREATE POLICY evidence_submission_request_message_owner ON evidence.submission_request_message
  TO ductus_evidence USING (true) WITH CHECK (true);
REVOKE ALL ON evidence.submission_request_message FROM PUBLIC, ductus_app;
CREATE TRIGGER submission_request_message_append_only
  BEFORE UPDATE OR DELETE ON evidence.submission_request_message
  FOR EACH ROW EXECUTE FUNCTION evidence.reject_append_only_change();
CREATE TRIGGER submission_request_message_no_truncate
  BEFORE TRUNCATE ON evidence.submission_request_message
  FOR EACH STATEMENT EXECUTE FUNCTION evidence.reject_append_only_change();

-- The click with the message. Order: the session (as the two-argument
-- click), the text rule, the click itself, then the message of a request this
-- call wrote. The two-argument click holds the document FOR UPDATE until the
-- commit, so a second click of the same work waits for this one and then
-- reads its request and its message. A ZD428 of the declaration trigger
-- propagates as before and nothing is written.
CREATE FUNCTION app.request_submission(p_document_id text, p_revision bigint, p_message text)
RETURNS TABLE (outcome text, submission_request_id uuid, requested_at timestamptz, revision bigint,
               assignment_version integer, message text)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
#variable_conflict use_column
DECLARE
  v_actor record;
  v_click record;
BEGIN
  SELECT * INTO v_actor FROM app.current_actor();
  IF v_actor.user_id IS NULL OR v_actor.institution_id IS NULL THEN
    outcome := 'unauthorized'; RETURN NEXT; RETURN;
  END IF;
  IF p_message IS NOT NULL AND NOT coalesce(evidence.is_submission_message(p_message), false) THEN
    outcome := 'invalid'; RETURN NEXT; RETURN;
  END IF;
  SELECT * INTO v_click FROM app.request_submission(p_document_id, p_revision);
  outcome := v_click.outcome;
  submission_request_id := v_click.submission_request_id;
  requested_at := v_click.requested_at;
  revision := v_click.revision;
  assignment_version := v_click.assignment_version;
  IF v_click.outcome = 'requested' AND p_message IS NOT NULL THEN
    INSERT INTO evidence.submission_request_message (request_id, institution_id, principal_id, message)
    SELECT q.id, q.institution_id, q.principal_id, p_message
      FROM evidence.submission_request q
     WHERE q.id = v_click.submission_request_id AND q.institution_id = v_actor.institution_id;
  END IF;
  IF v_click.outcome IN ('requested', 'existing') THEN
    SELECT m.message INTO message
      FROM evidence.submission_request_message m
     WHERE m.request_id = v_click.submission_request_id AND m.institution_id = v_actor.institution_id;
  END IF;
  RETURN NEXT;
END
$$;
REVOKE ALL ON FUNCTION app.request_submission(text, bigint, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.request_submission(text, bigint, text) TO ductus_app;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA evidence, app FROM ductus_evidence;

-- migrate:down
-- Local only; staging and production only go forward (docs/BACKEND.md §6).
SET LOCAL ROLE ductus_migrator;
SET LOCAL ROLE ductus_evidence;
DROP FUNCTION app.request_submission(text, bigint, text);
DROP TABLE evidence.submission_request_message;
DROP FUNCTION evidence.is_submission_message(text);
