-- migrate:up
-- SRV-PREDANO-8 srv-predano-uzivo-nast1 (Ductus#2074; LAB-EDITOR c.7667436658
-- item 4, NAST-1, approved by the orchestrator 13. 12. 2026): the teacher's
-- side of the consultation minutes in the live view of a work. The record,
-- its additions and tasks (20261121103000, 20261216130000, 20261223420000) and
-- the student's answer (20261221450000) are unchanged; this adds the two
-- things the teacher editor package (V2.1, "Zapisnik") still kept in the
-- browser:
--
--   (a) the teacher's confirmation ("Spremi i potvrdi"): a teacher of the
--       work confirms a record once. The confirmation keeps a copy of the
--       record as it stood at that moment (day, time, revision, topic,
--       agreement, additions, tasks with kind and deadline), so the
--       confirmed minutes never change, also when an addition or a task is
--       made later or a racing one commits after it;
--   (b) the download ("Preuzmi"): the confirmed copy with the confirmation
--       minute and the owning student's answer, for the file the server
--       hands out.
--
--   collaboration.consultation_teacher_confirmation   one row per record, only added
--   collaboration.confirm_consultation_record          a teacher of the work confirms
--   collaboration.list_consultation_teacher_confirmations  which records are confirmed
--   collaboration.consultation_minutes                 the confirmed copy for the file
--
-- Access is the relation to the work (collaboration.consultation_relation,
-- decided on every call, C-23), and only its teacher side: the student who
-- owns the work, another student, a teacher of another course and another
-- institution get the answer for a missing record (ZD403). The copy never
-- holds a private note, a draft, a comment or a name: only what the shared
-- record already shows to both sides. Nothing here writes the document, a
-- revision, a segment, a receipt or a hash, and a confirmation is never
-- changed or removed, as the record it confirms. Errors carry no input:
-- ZD401 no session, ZD403 not allowed or not there (also: no confirmation
-- yet, for the copy), ZD409 already confirmed, ZD422 a copy too large.
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA collaboration TO ductus_identity;
SET LOCAL ROLE ductus_identity;

-- No foreign key to evidence: the record holds the scope of the work.
CREATE TABLE collaboration.consultation_teacher_confirmation (
  record_id uuid PRIMARY KEY,
  institution_id uuid NOT NULL,
  -- The copy of the record at the confirmation, built by the function below.
  minutes jsonb NOT NULL CHECK (
    jsonb_typeof(minutes) = 'object' AND octet_length(minutes::text) <= 4194304
  ),
  author_id uuid NOT NULL,
  -- clock_timestamp, as the record and the addition.
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  FOREIGN KEY (record_id, institution_id) REFERENCES collaboration.consultation_record (id, institution_id),
  FOREIGN KEY (author_id, institution_id) REFERENCES identity.user_account (id, institution_id)
);

-- Forced RLS with only the owner's policy, as the record tables: the web role
-- has no privilege on the table and goes through the functions below alone.
ALTER TABLE collaboration.consultation_teacher_confirmation ENABLE ROW LEVEL SECURITY;
ALTER TABLE collaboration.consultation_teacher_confirmation FORCE ROW LEVEL SECURITY;
CREATE POLICY consultation_teacher_confirmation_owner ON collaboration.consultation_teacher_confirmation
  TO ductus_identity USING (true) WITH CHECK (true);
CREATE TRIGGER consultation_teacher_confirmation_append_only
  BEFORE UPDATE OR DELETE ON collaboration.consultation_teacher_confirmation
  FOR EACH ROW EXECUTE FUNCTION collaboration.refuse_consultation_change();
CREATE TRIGGER consultation_teacher_confirmation_no_truncate
  BEFORE TRUNCATE ON collaboration.consultation_teacher_confirmation
  FOR EACH STATEMENT EXECUTE FUNCTION collaboration.refuse_consultation_change();

-- The whole UTC minute of a time as the contract's text (D-24).
CREATE FUNCTION collaboration.consultation_minute_text(p_at timestamptz) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = ''
AS $$
  SELECT pg_catalog.to_char(pg_catalog.date_trunc('minute', p_at, 'UTC') AT TIME ZONE 'UTC',
                            'YYYY-MM-DD"T"HH24:MI":00.000Z"')
$$;
REVOKE ALL ON FUNCTION collaboration.consultation_minute_text(timestamptz) FROM PUBLIC;

-- A teacher of the work confirms a record of the same work, once. The copy
-- is built in one statement, so it is one consistent state of the record; an
-- addition or a task that commits later stays out of it and the copy is never
-- changed. One row: the minute of the confirmation and how many additions
-- and tasks the copy holds.
CREATE FUNCTION collaboration.confirm_consultation_record(p_document_id text, p_record_id uuid)
RETURNS TABLE (confirmed_minute timestamptz, addition_count integer, task_count integer)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  rel record;
  rec record;
  v_minutes jsonb;
  v_at timestamptz;
BEGIN
  SELECT * INTO rel FROM collaboration.consultation_relation(p_document_id);
  IF rel.role <> 'teacher' OR p_record_id IS NULL THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  SELECT r.id, r.held_on, r.held_at, r.revision, r.topic, r.agreement INTO rec
    FROM collaboration.consultation_record r
   WHERE r.id = p_record_id AND r.document_id = p_document_id AND r.institution_id = rel.institution_id
     FOR SHARE;
  IF rec.id IS NULL THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  IF EXISTS (SELECT 1 FROM collaboration.consultation_teacher_confirmation c
              WHERE c.record_id = p_record_id AND c.institution_id = rel.institution_id) THEN
    RAISE EXCEPTION 'already confirmed' USING ERRCODE = 'ZD409';
  END IF;
  v_minutes := jsonb_build_object(
    'heldOn', pg_catalog.to_char(rec.held_on, 'YYYY-MM-DD'),
    'heldAt', CASE WHEN rec.held_at IS NULL THEN NULL
                   ELSE to_jsonb(collaboration.consultation_minute_text(rec.held_at)) END,
    'revision', rec.revision,
    'topic', rec.topic,
    'agreement', rec.agreement,
    'additions', coalesce((
      SELECT jsonb_agg(jsonb_build_object(
               'text', a.body,
               'createdAt', collaboration.consultation_minute_text(a.created_at))
             ORDER BY a.created_at, a.id)
        FROM collaboration.consultation_addition a
       WHERE a.record_id = p_record_id AND a.institution_id = rel.institution_id), '[]'::jsonb),
    'tasks', coalesce((
      SELECT jsonb_agg(jsonb_build_object(
               'text', t.body,
               'kind', d.kind,
               'dueOn', pg_catalog.to_char(d.due_on, 'YYYY-MM-DD'))
             ORDER BY t.position)
        FROM collaboration.consultation_task t
        LEFT JOIN collaboration.consultation_task_detail d
          ON d.task_id = t.id AND d.institution_id = t.institution_id
       WHERE t.record_id = p_record_id AND t.institution_id = rel.institution_id), '[]'::jsonb)
  );
  -- Checked before the table constraint, whose error would quote the row.
  IF octet_length(v_minutes::text) > 4194304 THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  BEGIN
    INSERT INTO collaboration.consultation_teacher_confirmation (record_id, institution_id, minutes, author_id)
    VALUES (p_record_id, rel.institution_id, v_minutes, rel.user_id)
    RETURNING created_at INTO v_at;
  EXCEPTION WHEN unique_violation THEN
    -- A second teacher confirming at the same moment: the primary key decides.
    RAISE EXCEPTION 'already confirmed' USING ERRCODE = 'ZD409';
  END;
  RETURN QUERY SELECT pg_catalog.date_trunc('minute', v_at, 'UTC'),
                      jsonb_array_length(v_minutes -> 'additions'),
                      jsonb_array_length(v_minutes -> 'tasks');
END
$$;

-- The confirmed records of the work, oldest meeting first, for its teachers:
-- the minute of each confirmation and the size of its copy. No author id.
CREATE FUNCTION collaboration.list_consultation_teacher_confirmations(p_document_id text)
RETURNS TABLE (record_id uuid, confirmed_minute timestamptz, addition_count integer, task_count integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  rel record;
BEGIN
  SELECT * INTO rel FROM collaboration.consultation_relation(p_document_id);
  IF rel.role <> 'teacher' THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  RETURN QUERY
    SELECT c.record_id, pg_catalog.date_trunc('minute', c.created_at, 'UTC'),
           jsonb_array_length(c.minutes -> 'additions'), jsonb_array_length(c.minutes -> 'tasks')
      FROM collaboration.consultation_teacher_confirmation c
      JOIN collaboration.consultation_record r ON r.id = c.record_id AND r.institution_id = c.institution_id
     WHERE r.document_id = p_document_id AND r.institution_id = rel.institution_id
     ORDER BY r.held_on, r.created_at, r.id;
END
$$;

-- The confirmed copy of one record of the work for the download, for a
-- teacher of the work: the copy, the minute it was confirmed and the owning
-- student's answer as it stands (null while there is none; an answer is
-- itself never changed). A record that is not confirmed yet is ZD403, the
-- answer for one that is not there.
CREATE FUNCTION collaboration.consultation_minutes(p_document_id text, p_record_id uuid)
RETURNS TABLE (minutes jsonb, confirmed_minute timestamptz, answer_state text,
               answer_objection text, answered_minute timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  rel record;
BEGIN
  SELECT * INTO rel FROM collaboration.consultation_relation(p_document_id);
  IF rel.role <> 'teacher' OR p_record_id IS NULL THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  RETURN QUERY
    SELECT c.minutes, pg_catalog.date_trunc('minute', c.created_at, 'UTC'),
           s.state, s.objection, pg_catalog.date_trunc('minute', s.created_at, 'UTC')
      FROM collaboration.consultation_teacher_confirmation c
      JOIN collaboration.consultation_record r ON r.id = c.record_id AND r.institution_id = c.institution_id
      LEFT JOIN collaboration.consultation_confirmation s
        ON s.record_id = c.record_id AND s.institution_id = c.institution_id
     WHERE c.record_id = p_record_id AND r.document_id = p_document_id
       AND r.institution_id = rel.institution_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
END
$$;

REVOKE ALL ON FUNCTION
  collaboration.confirm_consultation_record(text, uuid),
  collaboration.list_consultation_teacher_confirmations(text),
  collaboration.consultation_minutes(text, uuid)
FROM PUBLIC;
GRANT EXECUTE ON FUNCTION
  collaboration.confirm_consultation_record(text, uuid),
  collaboration.list_consultation_teacher_confirmations(text),
  collaboration.consultation_minutes(text, uuid)
TO ductus_app;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA collaboration FROM ductus_identity;
RESET ROLE;
SET LOCAL ROLE ductus_migrator;

-- migrate:down
-- Local only; staging and production only go forward (docs/BACKEND.md §6).
-- Confirmations written since this migration are lost.
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA collaboration TO ductus_identity;
SET LOCAL ROLE ductus_identity;
DROP FUNCTION collaboration.consultation_minutes(text, uuid);
DROP FUNCTION collaboration.list_consultation_teacher_confirmations(text);
DROP FUNCTION collaboration.confirm_consultation_record(text, uuid);
DROP FUNCTION collaboration.consultation_minute_text(timestamptz);
DROP TABLE collaboration.consultation_teacher_confirmation;
RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA collaboration FROM ductus_identity;
RESET ROLE;
SET LOCAL ROLE ductus_migrator;
