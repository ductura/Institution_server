-- ED-POB-10.a (docs/contracts/editing-place-v1.md): where a student last edited a work, so that writing
-- goes on at the same place on another device. One row per person and work: the block and the offset in
-- it, never a word of the text. Each current author of the work (in a team's shared document every
-- member) has an own row, and no function gives it to anyone else, not even to another member.
--
--   collaboration.editing_place           forced RLS, only the owner's policy
--   collaboration.get_editing_place       ductus_app: the caller's own place, or no row
--   collaboration.set_editing_place       ductus_app: keep it, or forget it (both NULL); the last write wins
--   collaboration.delete_editing_places   ductus_retention: the work's rows
--   collaboration.purge_orphan_work_data  the sweep, with this table
--
-- Errors carry no input: ZD401 no session; ZD403 not a student of the work or no such work (one answer,
-- C-23); ZD422 invalid input.
-- migrate:up
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA collaboration TO ductus_identity;
SET LOCAL ROLE ductus_identity;

CREATE TABLE collaboration.editing_place (
  institution_id uuid NOT NULL,
  document_id text NOT NULL CHECK (length(document_id) BETWEEN 1 AND 256),
  owner_id uuid NOT NULL,
  assignment_id uuid NOT NULL,
  block text NOT NULL CHECK (block ~ '^[a-zA-Z0-9_-]{1,64}$'),
  block_offset integer NOT NULL CHECK (block_offset BETWEEN 0 AND 1000000),
  saved_at timestamptz NOT NULL,
  PRIMARY KEY (document_id, institution_id, owner_id),
  FOREIGN KEY (assignment_id, institution_id) REFERENCES institution.assignment (id, institution_id),
  FOREIGN KEY (owner_id, institution_id) REFERENCES identity.user_account (id, institution_id)
);
CREATE INDEX editing_place_owner_idx ON collaboration.editing_place (owner_id, institution_id);
ALTER TABLE collaboration.editing_place ENABLE ROW LEVEL SECURITY;
ALTER TABLE collaboration.editing_place FORCE ROW LEVEL SECURITY;
CREATE POLICY editing_place_owner ON collaboration.editing_place
  TO ductus_identity USING (true) WITH CHECK (true);
REVOKE ALL ON collaboration.editing_place FROM PUBLIC, ductus_app;

CREATE FUNCTION collaboration.get_editing_place(p_document_id text)
RETURNS TABLE (block text, block_offset integer, saved_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER ROWS 1 SET search_path = ''
AS $$
DECLARE
  actor record;
  scope record;
BEGIN
  SELECT * INTO actor FROM institution.require_actor();
  SELECT * INTO scope FROM collaboration.document_scope(p_document_id);
  IF collaboration.actor_role(scope.institution_id, scope.assignment_id, scope.principal_id) IS DISTINCT FROM 'student' THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  RETURN QUERY
    SELECT e.block, e.block_offset, e.saved_at
      FROM collaboration.editing_place e
     WHERE e.document_id = p_document_id AND e.institution_id = scope.institution_id
       AND e.owner_id = actor.user_id;
END
$$;

-- The time of the kept place, or NULL when it is forgotten.
CREATE FUNCTION collaboration.set_editing_place(p_document_id text, p_block text, p_offset integer)
RETURNS timestamptz
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  actor record;
  scope record;
  v_saved timestamptz;
BEGIN
  SELECT * INTO actor FROM institution.require_actor();
  SELECT * INTO scope FROM collaboration.document_scope(p_document_id);
  IF collaboration.actor_role(scope.institution_id, scope.assignment_id, scope.principal_id) IS DISTINCT FROM 'student' THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  IF p_block IS NULL AND p_offset IS NULL THEN
    DELETE FROM collaboration.editing_place e
     WHERE e.document_id = p_document_id AND e.institution_id = scope.institution_id
       AND e.owner_id = actor.user_id;
    RETURN NULL;
  END IF;
  IF coalesce(p_block !~ '^[a-zA-Z0-9_-]{1,64}$', true) OR coalesce(p_offset NOT BETWEEN 0 AND 1000000, true) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  INSERT INTO collaboration.editing_place AS e
    (institution_id, document_id, owner_id, assignment_id, block, block_offset, saved_at)
  VALUES (scope.institution_id, p_document_id, actor.user_id, scope.assignment_id, p_block, p_offset, statement_timestamp())
  ON CONFLICT (document_id, institution_id, owner_id) DO UPDATE
    SET assignment_id = EXCLUDED.assignment_id, block = EXCLUDED.block, block_offset = EXCLUDED.block_offset,
        saved_at = EXCLUDED.saved_at
  RETURNING e.saved_at INTO v_saved;
  RETURN v_saved;
END
$$;

CREATE FUNCTION collaboration.delete_editing_places(p_document_id text, p_institution_id uuid) RETURNS void
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
  DELETE FROM collaboration.editing_place e
   WHERE e.document_id = p_document_id AND e.institution_id = p_institution_id
$$;
REVOKE ALL ON FUNCTION
  collaboration.get_editing_place(text),
  collaboration.set_editing_place(text, text, integer),
  collaboration.delete_editing_places(text, uuid)
FROM PUBLIC;
GRANT EXECUTE ON FUNCTION
  collaboration.get_editing_place(text),
  collaboration.set_editing_place(text, text, integer)
TO ductus_app;
GRANT EXECUTE ON FUNCTION collaboration.delete_editing_places(text, uuid) TO ductus_retention;

-- The sweep: the places go with their work and wait for the same legal holds. The live body is changed
-- next to each place of version_note, and each place must be there exactly once.
DO $do$
DECLARE
  v_def text := pg_catalog.pg_get_functiondef('collaboration.purge_orphan_work_data()'::regprocedure);
  v_step record;
BEGIN
  FOR v_step IN SELECT * FROM (VALUES
    ($old$UNION SELECT vn.document_id, vn.institution_id FROM collaboration.version_note vn$old$,
     $new$UNION SELECT ep.document_id, ep.institution_id FROM collaboration.editing_place ep
            $new$),
    ($old$UNION SELECT vn.owner_id FROM collaboration.version_note vn$old$,
     $new$UNION SELECT ep.owner_id FROM collaboration.editing_place ep
               WHERE ep.document_id = w.document_id AND ep.institution_id = w.institution_id
              $new$),
    ($old$UNION SELECT vn.assignment_id FROM collaboration.version_note vn$old$,
     $new$UNION SELECT ep.assignment_id FROM collaboration.editing_place ep
               WHERE ep.document_id = w.document_id AND ep.institution_id = w.institution_id
              $new$),
    ($old$+ (SELECT count(*) FROM collaboration.version_note vn$old$,
     $new$+ (SELECT count(*) FROM collaboration.editing_place ep
          WHERE ep.document_id = w.document_id AND ep.institution_id = w.institution_id)
      $new$),
    ($old$UNION SELECT vn.assignment_id, vn.owner_id FROM collaboration.version_note vn$old$,
     $new$UNION SELECT ep.assignment_id, ep.owner_id FROM collaboration.editing_place ep
               WHERE ep.document_id = w.document_id AND ep.institution_id = w.institution_id
              $new$),
    ($old$PERFORM collaboration.delete_version_notes(w.document_id, w.institution_id);$old$,
     $new$PERFORM collaboration.delete_editing_places(w.document_id, w.institution_id);
    $new$)
  ) AS step(place, added) LOOP
    IF (pg_catalog.length(v_def) - pg_catalog.length(pg_catalog.replace(v_def, v_step.place, '')))
       / pg_catalog.length(v_step.place) <> 1 THEN
      RAISE EXCEPTION 'ED-POB-10: the sweep does not contain the expected text once: %', v_step.place;
    END IF;
    v_def := pg_catalog.replace(v_def, v_step.place, v_step.added || v_step.place);
  END LOOP;
  EXECUTE v_def;
END
$do$;
RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA collaboration FROM ductus_identity;
RESET ROLE;

-- migrate:down
-- Forward only: a way down would have to delete the students' places.
DO $$ BEGIN RAISE EXCEPTION '20270102120000 is forward only'; END $$;
