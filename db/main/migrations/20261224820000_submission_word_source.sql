-- migrate:up
-- IDE-F3-SRV-PREDAJA-BLOK (Daniel 17. 12. 2026, Ductus#2074 c.7807481355):
-- what the word range of the third major of the submission
-- (submission.submit-third.post) counts, read before anything is requested.
-- The work's own student reads it through RLS already; a current member of
-- the team whose shared document it is (NF-S-TIM-DOK-SRV-3) submits it in
-- the holder's name, but the rows of evidence.document belong to the holder.
-- This read is the one door for both, decided exactly as the submission
-- decides who acts for the work:
--
--   app.read_submission_word_source(p_document_id, p_revision)
--     the assignment, the kind of the work and the text of its checkpoint at
--     that revision, only while p_revision is the current one, and only for
--     a caller who acts for the work's principal now: the work's own student
--     (app.team_submission_principal_of_document), and for a team's document
--     a current member of its team, the holder after leaving not
--     (app.team_submission_acts_for). Everyone else, a missing document, a
--     revision that is not the current one and an input out of shape get no
--     row, the same answer, so nothing says that a document exists. Without
--     a session no row either: the submission then answers 401 itself.
--
-- No identity, institution or time is taken from the caller (A1, F1, U1):
-- they come from the session. A teacher's read is not here (nothing goes to
-- audit.access_log): only the person who acts for the work reads it, as the
-- owner's app.read_replay_checkpoints does. The text leaves only to the
-- server, which keeps nothing but its word count.
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA app TO ductus_evidence;
SET LOCAL ROLE ductus_evidence;

CREATE FUNCTION app.read_submission_word_source(p_document_id text, p_revision bigint)
RETURNS TABLE (assignment_id uuid, document_kind text, body text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_actor record;
  v_principal uuid;
BEGIN
  SELECT * INTO v_actor FROM app.current_actor();
  IF v_actor.user_id IS NULL OR v_actor.institution_id IS NULL THEN
    RETURN;
  END IF;
  IF p_document_id IS NULL OR length(p_document_id) NOT BETWEEN 1 AND 256
     OR p_document_id ~ '[[:cntrl:]]' OR p_document_id <> pg_catalog.btrim(p_document_id)
     OR p_revision IS NULL OR p_revision < 1 OR p_revision > 9007199254740991 THEN
    RETURN;
  END IF;
  v_principal := app.team_submission_principal_of_document(p_document_id, v_actor.user_id);
  RETURN QUERY
  SELECT p.assignment_id, d.document_kind,
         (SELECT c.body FROM evidence.document_checkpoint c
           WHERE c.document_id = d.id AND c.institution_id = d.institution_id
             AND c.content_hash = d.current_content_hash
           ORDER BY c.revision DESC LIMIT 1)
    FROM evidence.document d
    JOIN evidence.project p
      ON p.id = d.project_id AND p.institution_id = d.institution_id AND p.principal_id = d.principal_id
   WHERE d.id = p_document_id
     AND d.institution_id = v_actor.institution_id
     AND d.principal_id = v_principal
     AND d.current_revision = p_revision
     AND app.team_submission_acts_for(p.assignment_id, d.principal_id, v_actor.user_id);
END
$$;
REVOKE ALL ON FUNCTION app.read_submission_word_source(text, bigint) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.read_submission_word_source(text, bigint) TO ductus_app;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_evidence;

-- migrate:down
-- Local only: staging and production migrate forward (docs/BACKEND.md 6).
SET LOCAL ROLE ductus_migrator;
SET LOCAL ROLE ductus_evidence;
DROP FUNCTION app.read_submission_word_source(text, bigint);
RESET ROLE;
