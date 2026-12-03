-- migrate:up
-- SRV-ED-ZAPISNIK-POTVRDA (ED-CIJELI, item 9, D17; Ductus#2063): the other
-- side of a consultation record confirms it or objects to it. The teacher of
-- the work writes a record (SRV-MENTOR-1); the student who owns the work
-- answers it once, with "confirmed" or with "objected" and the text of the
-- objection. Additive: the record, its additions and the three functions of
-- 20261121103000 and 20261220640000 are unchanged.
--
--   collaboration.consultation_confirmation       one answer per record, only added
--   collaboration.answer_consultation_record      the student answers a record
--   collaboration.list_consultation_confirmations the answers of a work's records
--
-- Access is that of the records (collaboration.actor_role, decided on every
-- call). Reading: the teacher of the work and the owning student, the same
-- rows for both. Answering: the owning student only, and never a record they
-- wrote themselves; the teacher, the teacher of another course, another
-- student and another institution get the answer for a missing record
-- (ZD403, C-23). An answer is never changed or removed: a second answer to
-- the same record is ZD409, also under a race (the primary key decides).
-- Errors carry no input: ZD401 no session, ZD403 not allowed or not there,
-- ZD409 already answered, ZD422 invalid input.
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA collaboration TO ductus_identity;
SET LOCAL ROLE ductus_identity;

-- No foreign key to evidence: the record holds the scope of the work.
CREATE TABLE collaboration.consultation_confirmation (
  record_id uuid PRIMARY KEY,
  institution_id uuid NOT NULL,
  state text NOT NULL CHECK (state IN ('confirmed', 'objected')),
  objection text,
  author_id uuid NOT NULL,
  -- clock_timestamp, as the record and the addition.
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT consultation_confirmation_objection CHECK (
    (state = 'confirmed' AND objection IS NULL)
    OR (state = 'objected' AND collaboration.is_consultation_text(objection, 1, 2000))
  ),
  FOREIGN KEY (record_id, institution_id) REFERENCES collaboration.consultation_record (id, institution_id),
  FOREIGN KEY (author_id, institution_id) REFERENCES identity.user_account (id, institution_id)
);

-- Forced RLS with only the owner's policy, as the record tables: the web role
-- has no privilege on the table and goes through the functions below alone.
ALTER TABLE collaboration.consultation_confirmation ENABLE ROW LEVEL SECURITY;
ALTER TABLE collaboration.consultation_confirmation FORCE ROW LEVEL SECURITY;
CREATE POLICY consultation_confirmation_owner ON collaboration.consultation_confirmation
  TO ductus_identity USING (true) WITH CHECK (true);

-- The answers to the records of a work, one row per answered record, for the
-- teacher and the owning student alike. No author id and no exact time: the
-- answer is the owning student's, its time a whole UTC minute (D-24).
CREATE FUNCTION collaboration.list_consultation_confirmations(p_document_id text)
RETURNS TABLE (record_id uuid, state text, objection text, answered_minute timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  actor record;
  scope record;
BEGIN
  SELECT * INTO actor FROM institution.require_actor();
  IF p_document_id IS NULL OR length(p_document_id) NOT BETWEEN 1 AND 256 THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  SELECT * INTO scope FROM collaboration.document_scope(p_document_id);
  IF scope.institution_id IS NULL
     OR collaboration.actor_role(scope.institution_id, scope.assignment_id, scope.principal_id) IS NULL THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  RETURN QUERY
    SELECT c.record_id, c.state, c.objection, pg_catalog.date_trunc('minute', c.created_at, 'UTC')
      FROM collaboration.consultation_confirmation c
      JOIN collaboration.consultation_record r
        ON r.id = c.record_id AND r.institution_id = c.institution_id
     WHERE r.document_id = p_document_id AND r.institution_id = scope.institution_id
     ORDER BY r.held_on, r.created_at, r.id;
END
$$;

-- The owning student answers one record of the work: 'confirmed' with no
-- text, or 'objected' with the text of the objection. One row: the whole
-- minute of the answer.
CREATE FUNCTION collaboration.answer_consultation_record(
  p_document_id text, p_record_id uuid, p_state text, p_objection text
) RETURNS TABLE (answered_minute timestamptz)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  actor record;
  scope record;
  r record;
  v_at timestamptz;
BEGIN
  SELECT * INTO actor FROM institution.require_actor();
  IF p_document_id IS NULL OR length(p_document_id) NOT BETWEEN 1 AND 256 THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  SELECT * INTO scope FROM collaboration.document_scope(p_document_id);
  -- Only the other side of the meeting: the student who owns the work.
  IF scope.institution_id IS NULL
     OR collaboration.actor_role(scope.institution_id, scope.assignment_id, scope.principal_id)
          IS DISTINCT FROM 'student' THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  -- A record of another work, or one the student wrote (before SRV-MENTOR-1),
  -- reads as a missing one.
  SELECT c.id, c.institution_id INTO r FROM collaboration.consultation_record c
   WHERE c.id = p_record_id AND c.document_id = p_document_id AND c.institution_id = scope.institution_id
     AND c.created_by IS DISTINCT FROM actor.user_id;
  IF r.id IS NULL THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  -- Checked before the table constraints, whose errors would quote the row.
  IF p_state IS NULL OR p_state NOT IN ('confirmed', 'objected')
     OR (p_state = 'confirmed' AND p_objection IS NOT NULL)
     OR (p_state = 'objected' AND NOT coalesce(collaboration.is_consultation_text(p_objection, 1, 2000), false)) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  INSERT INTO collaboration.consultation_confirmation (record_id, institution_id, state, objection, author_id)
  VALUES (r.id, r.institution_id, p_state, p_objection, actor.user_id)
  ON CONFLICT (record_id) DO NOTHING
  RETURNING pg_catalog.date_trunc('minute', consultation_confirmation.created_at, 'UTC') INTO v_at;
  IF v_at IS NULL THEN
    RAISE EXCEPTION 'already answered' USING ERRCODE = 'ZD409';
  END IF;
  RETURN QUERY SELECT v_at;
END
$$;

REVOKE ALL ON FUNCTION
  collaboration.list_consultation_confirmations(text),
  collaboration.answer_consultation_record(text, uuid, text, text)
FROM PUBLIC;
GRANT EXECUTE ON FUNCTION
  collaboration.list_consultation_confirmations(text),
  collaboration.answer_consultation_record(text, uuid, text, text)
TO ductus_app;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA collaboration FROM ductus_identity;
RESET ROLE;
SET LOCAL ROLE ductus_migrator;

-- migrate:down
-- Local only; staging and production only go forward (docs/BACKEND.md §6).
-- The answers given since this migration are lost with the table.
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA collaboration TO ductus_identity;
SET LOCAL ROLE ductus_identity;
DROP FUNCTION collaboration.answer_consultation_record(text, uuid, text, text);
DROP FUNCTION collaboration.list_consultation_confirmations(text);
DROP TABLE collaboration.consultation_confirmation;
RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA collaboration FROM ductus_identity;
RESET ROLE;
SET LOCAL ROLE ductus_migrator;
