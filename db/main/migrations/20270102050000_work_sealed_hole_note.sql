-- IDE-R1: the student's own note at a hole in the work (a place still without a source) reaches the
-- student's other device. The note is sealed on the device under the key of the "Poruka sebi"
-- (collaboration.self_note_key, docs/contracts/self-note-sealed-v1.md), so nobody but the student reads it.
--
--   collaboration.work_sealed_hole_note         one sealed note, under an id the device makes
--   collaboration.list_work_sealed_hole_notes   every note of the work
--   collaboration.put_work_sealed_hole_note     writes one; the last write wins; at most 100 a work
--   collaboration.delete_work_sealed_hole_note  removes one; false when there was none
--
-- Errors: ZD401 no session, ZD403 anyone but the work's student and an unknown work, ZD409 a key the
-- student does not hold now, ZD422 lengths and the hundred-and-first note. Who left the course still
-- reads and removes the own notes, as with the note to self, and no longer writes.
--
-- The notes go with the key (delete_self_note_key) and with the work (delete_work_self_notes and
-- purge_orphan_work_data); those functions are changed in place because other changes add to them too.
-- migrate:up
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA collaboration TO ductus_identity;
SET LOCAL ROLE ductus_identity;

CREATE TABLE collaboration.work_sealed_hole_note (
  institution_id uuid NOT NULL,
  document_id text NOT NULL CHECK (length(document_id) BETWEEN 1 AND 256),
  note_id uuid NOT NULL,
  owner_id uuid NOT NULL,
  note_key_id uuid NOT NULL,
  note_iv bytea NOT NULL CHECK (octet_length(note_iv) = 12),
  -- 4096 padded bytes and the 16 of the GCM tag: the length says nothing of the note.
  note_ct bytea NOT NULL CHECK (octet_length(note_ct) = 4112),
  updated_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  PRIMARY KEY (document_id, institution_id, note_id),
  FOREIGN KEY (owner_id, institution_id) REFERENCES identity.user_account (id, institution_id),
  CONSTRAINT work_sealed_hole_note_key_fkey FOREIGN KEY (note_key_id, owner_id, institution_id)
    REFERENCES collaboration.self_note_key (key_id, owner_id, institution_id)
);
CREATE INDEX work_sealed_hole_note_owner_idx
  ON collaboration.work_sealed_hole_note (owner_id, institution_id, note_key_id);
ALTER TABLE collaboration.work_sealed_hole_note ENABLE ROW LEVEL SECURITY;
ALTER TABLE collaboration.work_sealed_hole_note FORCE ROW LEVEL SECURITY;
CREATE POLICY work_sealed_hole_note_owner ON collaboration.work_sealed_hole_note
  TO ductus_identity USING (true) WITH CHECK (true);
REVOKE ALL ON collaboration.work_sealed_hole_note FROM PUBLIC, ductus_app;

DO $patch$
DECLARE
  v record;
  v_def text;
BEGIN
  FOR v IN SELECT * FROM (VALUES
    (1, 'collaboration.delete_self_note_key()', $t$  DELETE FROM collaboration.work_self_note n
   WHERE n.owner_id = actor.user_id AND n.institution_id = actor.institution_id AND n.reading_place IS NULL;$t$,
     $t$  DELETE FROM collaboration.work_sealed_hole_note h
   WHERE h.owner_id = actor.user_id AND h.institution_id = actor.institution_id;
  DELETE FROM collaboration.work_self_note n
   WHERE n.owner_id = actor.user_id AND n.institution_id = actor.institution_id AND n.reading_place IS NULL;$t$),
    (2, 'collaboration.delete_work_self_notes(text, uuid)', $t$  DELETE FROM collaboration.work_self_note n WHERE$t$,
     $t$  DELETE FROM collaboration.work_sealed_hole_note h WHERE h.document_id = p_document_id AND h.institution_id = p_institution_id;
  DELETE FROM collaboration.work_self_note n WHERE$t$),
    (3, 'collaboration.self_note_owner_scope(text)', $t$          AND n.owner_id = actor.user_id) THEN$t$,
     $t$          AND n.owner_id = actor.user_id
       UNION ALL
       SELECT 1 FROM collaboration.work_sealed_hole_note h
        WHERE h.document_id = p_document_id AND h.institution_id = actor.institution_id
          AND h.owner_id = actor.user_id) THEN$t$),
    (4, 'collaboration.purge_orphan_work_data()', $t$            UNION SELECT vc.document_id, vc.institution_id FROM collaboration.voice_comment vc) k$t$,
     $t$            UNION SELECT vc.document_id, vc.institution_id FROM collaboration.voice_comment vc
            UNION SELECT hn.document_id, hn.institution_id FROM collaboration.work_sealed_hole_note hn) k$t$),
    (5, 'collaboration.purge_orphan_work_data()', $t$        FROM (SELECT n.owner_id FROM collaboration.work_self_note n
$t$,
     $t$        FROM (SELECT hn.owner_id FROM collaboration.work_sealed_hole_note hn
               WHERE hn.document_id = w.document_id AND hn.institution_id = w.institution_id
              UNION SELECT n.owner_id FROM collaboration.work_self_note n
$t$),
    (6, 'collaboration.purge_orphan_work_data()', $t$      + (SELECT count(*) FROM collaboration.work_self_note n
$t$,
     $t$      + (SELECT count(*) FROM collaboration.work_sealed_hole_note hn
          WHERE hn.document_id = w.document_id AND hn.institution_id = w.institution_id)
      + (SELECT count(*) FROM collaboration.work_self_note n
$t$)
  ) AS t (n, signature, old, new) ORDER BY t.n ASC
  LOOP
    v_def := pg_catalog.pg_get_functiondef(v.signature::regprocedure);
    IF pg_catalog.length(v_def) - pg_catalog.length(pg_catalog.replace(v_def, v.old, '')) <> pg_catalog.length(v.old) THEN
      RAISE EXCEPTION 'IDE-R1: % does not contain the expected text once: %', v.signature, v.old;
    END IF;
    EXECUTE pg_catalog.replace(v_def, v.old, v.new);
  END LOOP;
END
$patch$;

CREATE FUNCTION collaboration.list_work_sealed_hole_notes(p_document_id text)
RETURNS TABLE (note_id uuid, note_key_id uuid, note_iv bytea, note_ct bytea, updated_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER ROWS 100 SET search_path = ''
AS $$
DECLARE
  v_institution uuid;
BEGIN
  v_institution := collaboration.self_note_owner_scope(p_document_id);
  RETURN QUERY
    SELECT h.note_id, h.note_key_id, h.note_iv, h.note_ct, h.updated_at
      FROM collaboration.work_sealed_hole_note h
     WHERE h.document_id = p_document_id AND h.institution_id = v_institution
     ORDER BY h.note_id;
END
$$;
REVOKE ALL ON FUNCTION collaboration.list_work_sealed_hole_notes(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION collaboration.list_work_sealed_hole_notes(text) TO ductus_app;

CREATE FUNCTION collaboration.put_work_sealed_hole_note(p_document_id text, p_note_id uuid, p_key_id uuid, p_iv bytea, p_ct bytea)
RETURNS TABLE (note_id uuid, note_key_id uuid, note_iv bytea, note_ct bytea, updated_at timestamptz)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER ROWS 1 SET search_path = ''
AS $$
DECLARE
  v_scope record;
BEGIN
  SELECT * INTO v_scope FROM collaboration.self_note_scope(p_document_id);
  IF p_note_id IS NULL OR p_key_id IS NULL OR coalesce(octet_length(p_iv) <> 12, true)
     OR coalesce(octet_length(p_ct) <> 4112, true) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  -- FOR SHARE: a concurrent delete_self_note_key waits for this write.
  PERFORM 1 FROM collaboration.self_note_key k
    WHERE k.owner_id = v_scope.owner_id AND k.institution_id = v_scope.institution_id AND k.key_id = p_key_id
    FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
  END IF;
  -- Two devices at once: the count below sees the other's note.
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('hole-notes:' || v_scope.institution_id::text || ':' || p_document_id, 0));
  IF (SELECT count(*) FROM collaboration.work_sealed_hole_note h
       WHERE h.document_id = p_document_id AND h.institution_id = v_scope.institution_id
         AND h.note_id <> p_note_id) >= 100 THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  RETURN QUERY
    INSERT INTO collaboration.work_sealed_hole_note AS h
      (institution_id, document_id, note_id, owner_id, note_key_id, note_iv, note_ct, updated_at)
    VALUES (v_scope.institution_id, p_document_id, p_note_id, v_scope.owner_id, p_key_id, p_iv, p_ct, statement_timestamp())
    ON CONFLICT ON CONSTRAINT work_sealed_hole_note_pkey DO UPDATE
      SET note_key_id = EXCLUDED.note_key_id, note_iv = EXCLUDED.note_iv, note_ct = EXCLUDED.note_ct,
          updated_at = EXCLUDED.updated_at
    RETURNING h.note_id, h.note_key_id, h.note_iv, h.note_ct, h.updated_at;
END
$$;
REVOKE ALL ON FUNCTION collaboration.put_work_sealed_hole_note(text, uuid, uuid, bytea, bytea) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION collaboration.put_work_sealed_hole_note(text, uuid, uuid, bytea, bytea) TO ductus_app;

CREATE FUNCTION collaboration.delete_work_sealed_hole_note(p_document_id text, p_note_id uuid)
RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_institution uuid;
BEGIN
  v_institution := collaboration.self_note_owner_scope(p_document_id);
  DELETE FROM collaboration.work_sealed_hole_note h
   WHERE h.document_id = p_document_id AND h.institution_id = v_institution AND h.note_id = p_note_id;
  RETURN FOUND;
END
$$;
REVOKE ALL ON FUNCTION collaboration.delete_work_sealed_hole_note(text, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION collaboration.delete_work_sealed_hole_note(text, uuid) TO ductus_app;
RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA collaboration FROM ductus_identity;
RESET ROLE;

-- migrate:down
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA collaboration TO ductus_identity;
SET LOCAL ROLE ductus_identity;
DROP FUNCTION collaboration.delete_work_sealed_hole_note(text, uuid);
DROP FUNCTION collaboration.put_work_sealed_hole_note(text, uuid, uuid, bytea, bytea);
DROP FUNCTION collaboration.list_work_sealed_hole_notes(text);
DO $patch$
DECLARE
  v record;
  v_def text;
BEGIN
  FOR v IN SELECT * FROM (VALUES
    (1, 'collaboration.delete_self_note_key()', $t$  DELETE FROM collaboration.work_sealed_hole_note h
   WHERE h.owner_id = actor.user_id AND h.institution_id = actor.institution_id;
  DELETE FROM collaboration.work_self_note n
   WHERE n.owner_id = actor.user_id AND n.institution_id = actor.institution_id AND n.reading_place IS NULL;$t$,
     $t$  DELETE FROM collaboration.work_self_note n
   WHERE n.owner_id = actor.user_id AND n.institution_id = actor.institution_id AND n.reading_place IS NULL;$t$),
    (2, 'collaboration.delete_work_self_notes(text, uuid)', $t$  DELETE FROM collaboration.work_sealed_hole_note h WHERE h.document_id = p_document_id AND h.institution_id = p_institution_id;
  DELETE FROM collaboration.work_self_note n WHERE$t$,
     $t$  DELETE FROM collaboration.work_self_note n WHERE$t$),
    (3, 'collaboration.self_note_owner_scope(text)', $t$          AND n.owner_id = actor.user_id
       UNION ALL
       SELECT 1 FROM collaboration.work_sealed_hole_note h
        WHERE h.document_id = p_document_id AND h.institution_id = actor.institution_id
          AND h.owner_id = actor.user_id) THEN$t$,
     $t$          AND n.owner_id = actor.user_id) THEN$t$),
    (4, 'collaboration.purge_orphan_work_data()', $t$            UNION SELECT vc.document_id, vc.institution_id FROM collaboration.voice_comment vc
            UNION SELECT hn.document_id, hn.institution_id FROM collaboration.work_sealed_hole_note hn) k$t$,
     $t$            UNION SELECT vc.document_id, vc.institution_id FROM collaboration.voice_comment vc) k$t$),
    (5, 'collaboration.purge_orphan_work_data()', $t$        FROM (SELECT hn.owner_id FROM collaboration.work_sealed_hole_note hn
               WHERE hn.document_id = w.document_id AND hn.institution_id = w.institution_id
              UNION SELECT n.owner_id FROM collaboration.work_self_note n
$t$,
     $t$        FROM (SELECT n.owner_id FROM collaboration.work_self_note n
$t$),
    (6, 'collaboration.purge_orphan_work_data()', $t$      + (SELECT count(*) FROM collaboration.work_sealed_hole_note hn
          WHERE hn.document_id = w.document_id AND hn.institution_id = w.institution_id)
      + (SELECT count(*) FROM collaboration.work_self_note n
$t$,
     $t$      + (SELECT count(*) FROM collaboration.work_self_note n
$t$)
  ) AS t (n, signature, old, new) ORDER BY t.n DESC
  LOOP
    v_def := pg_catalog.pg_get_functiondef(v.signature::regprocedure);
    IF pg_catalog.length(v_def) - pg_catalog.length(pg_catalog.replace(v_def, v.old, '')) <> pg_catalog.length(v.old) THEN
      RAISE EXCEPTION 'IDE-R1: % does not contain the expected text once: %', v.signature, v.old;
    END IF;
    EXECUTE pg_catalog.replace(v_def, v.old, v.new);
  END LOOP;
END
$patch$;
DROP TABLE collaboration.work_sealed_hole_note;
RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA collaboration FROM ductus_identity;
RESET ROLE;
