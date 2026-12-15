-- migrate:up
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA app, evidence TO ductus_evidence;
SET LOCAL ROLE ductus_evidence;
CREATE TABLE evidence.submission_acceptance (
  submission_id uuid PRIMARY KEY,
  institution_id uuid NOT NULL,
  principal_id uuid NOT NULL,
  assignment_id uuid NOT NULL,
  accepted_by uuid NOT NULL,
  accepted_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  FOREIGN KEY (submission_id, institution_id, principal_id, assignment_id)
    REFERENCES evidence.submission (id, institution_id, principal_id, assignment_id)
);
ALTER TABLE evidence.submission_acceptance ENABLE ROW LEVEL SECURITY;
ALTER TABLE evidence.submission_acceptance FORCE ROW LEVEL SECURITY;
CREATE POLICY acceptance_owner ON evidence.submission_acceptance
  TO ductus_evidence USING (true) WITH CHECK (true);

CREATE TRIGGER evidence_submission_acceptance_immutable BEFORE UPDATE OR DELETE ON evidence.submission_acceptance
  FOR EACH ROW EXECUTE FUNCTION evidence.reject_append_only_change();
CREATE TRIGGER evidence_submission_acceptance_no_truncate BEFORE TRUNCATE ON evidence.submission_acceptance
  FOR EACH STATEMENT EXECUTE FUNCTION evidence.reject_append_only_change();

-- NULL expected id reads only. A new attempt, even at the same revision, starts undecided.
CREATE FUNCTION app.submission_acceptance(p_doc text, p_expected uuid)
RETURNS TABLE (submission_id uuid, revision bigint, accepted_at timestamptz)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  actor record;
  req evidence.submission_request%ROWTYPE;
  ctx record;
  sid uuid;
BEGIN
  SELECT * INTO actor FROM app.current_actor();
  IF actor.user_id IS NULL OR actor.institution_id IS NULL THEN RAISE SQLSTATE 'ZD401'; END IF;
  SELECT q.* INTO req FROM evidence.submission_request q
    WHERE q.document_id = p_doc AND q.institution_id = actor.institution_id
    ORDER BY q.attempt DESC LIMIT 1;
  IF NOT FOUND THEN RAISE SQLSTATE 'ZD404'; END IF;
  SELECT * INTO ctx FROM app.work_return_context(req.assignment_id, req.principal_id);
  IF ctx.relation IS NULL OR ctx.student_is_student IS NOT TRUE THEN RAISE SQLSTATE 'ZD404'; END IF;
  IF p_expected IS NOT NULL THEN
    IF ctx.relation <> 'teacher' OR req.principal_id = actor.user_id THEN RAISE SQLSTATE 'ZD403'; END IF;
    PERFORM 1 FROM evidence.package k WHERE k.document_id = p_doc AND k.institution_id = req.institution_id
      ORDER BY k.id FOR UPDATE;
    PERFORM 1 FROM evidence.document d WHERE d.id = p_doc AND d.institution_id = req.institution_id FOR UPDATE;
  END IF;
  SELECT s.id INTO sid FROM evidence.submission s
    WHERE s.submission_request_id = req.id AND s.institution_id = req.institution_id
      AND NOT evidence.submission_withdrawn(s.id)
      AND NOT EXISTS (SELECT 1 FROM evidence.submission_request q WHERE q.document_id = p_doc
        AND q.institution_id = req.institution_id AND q.attempt > req.attempt);
  IF p_expected IS NOT NULL THEN
    IF sid IS DISTINCT FROM p_expected THEN RAISE SQLSTATE 'ZD409'; END IF;
    INSERT INTO evidence.submission_acceptance
      (submission_id, institution_id, principal_id, assignment_id, accepted_by)
      VALUES (sid, req.institution_id, req.principal_id, req.assignment_id, actor.user_id)
      ON CONFLICT DO NOTHING;
  END IF;
  IF sid IS NULL THEN RAISE SQLSTATE 'ZD404'; END IF;
  RETURN QUERY SELECT sid, req.revision, (SELECT a.accepted_at FROM evidence.submission_acceptance a
    WHERE a.submission_id = sid);
END
$$;
REVOKE ALL ON FUNCTION app.submission_acceptance(text,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.submission_acceptance(text,uuid) TO ductus_app;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app, evidence FROM ductus_evidence;
-- migrate:down
DO $$ BEGIN RAISE EXCEPTION 'Forward only. Recreate the local database.'; END $$;
