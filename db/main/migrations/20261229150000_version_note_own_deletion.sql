-- migrate:up
-- ED-POB-54-SRV (docs/contracts/version-note-v1.md): whoever wrote a version
-- note may delete it also after leaving the team or the course. The export of
-- one's own data already gives her the note, its work and its version.
--
--   collaboration.set_version_note        ductus_app: write, change or delete one
--
-- Only the function's body changes; its owner and rights stay.
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA collaboration TO ductus_identity;
SET LOCAL ROLE ductus_identity;

-- As in 20261229120000, and: who no longer holds the work deletes only the note
-- she wrote herself (owner_id), and nothing else of the work. No such row, a
-- note someone else wrote and an unknown work are one ZD403 (C-23), so the
-- answer says nothing about other people's notes; a repeated request gets it
-- too. The deletion makes the checks of the sweep first; the notes of a deleted
-- work are left to the sweep.
CREATE OR REPLACE FUNCTION collaboration.set_version_note(p_document_id text, p_revision bigint, p_note text)
RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  actor record;
  scope record;
BEGIN
  SELECT * INTO actor FROM institution.require_actor();
  SELECT * INTO scope FROM collaboration.document_scope(p_document_id);
  IF collaboration.actor_role(scope.institution_id, scope.assignment_id, scope.principal_id) IS DISTINCT FROM 'student'
     OR scope.principal_id IS DISTINCT FROM actor.user_id THEN
    IF p_note IS NULL
       AND NOT app.is_on_legal_hold('work', p_document_id)
       AND NOT app.is_on_legal_hold('student', actor.user_id::text)
       AND NOT app.is_on_legal_hold('student', scope.principal_id::text)
       AND NOT app.is_on_legal_hold('assignment', scope.assignment_id::text) THEN
      DELETE FROM collaboration.version_note n
       WHERE n.document_id = p_document_id AND n.institution_id = scope.institution_id AND n.revision = p_revision
         AND n.owner_id = actor.user_id AND n.institution_id = actor.institution_id;
      IF FOUND THEN
        RETURN false;
      END IF;
    END IF;
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  IF p_note IS NULL THEN
    DELETE FROM collaboration.version_note n
     WHERE n.document_id = p_document_id AND n.institution_id = scope.institution_id AND n.revision = p_revision;
    RETURN false;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM app.work_version_point_rows(p_document_id, ARRAY[p_revision])) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  IF NOT collaboration.is_version_note(p_note) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  INSERT INTO collaboration.version_note
    (institution_id, document_id, revision, assignment_id, owner_id, note)
  VALUES (scope.institution_id, p_document_id, p_revision, scope.assignment_id, actor.user_id, p_note)
  ON CONFLICT (document_id, institution_id, revision) DO UPDATE
    SET note = EXCLUDED.note, owner_id = EXCLUDED.owner_id, assignment_id = EXCLUDED.assignment_id;
  RETURN true;
END
$$;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA collaboration FROM ductus_identity;

-- migrate:down
-- Forward only: the way back is a new migration.
DO $$ BEGIN RAISE EXCEPTION '20261229150000 is forward only'; END $$;
