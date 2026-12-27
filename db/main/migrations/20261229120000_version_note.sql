-- migrate:up
-- ED-POB-54-SRV (docs/contracts/version-note-v1.md): a short plain-text note the
-- student keeps with a named version of her work (evidence.revision_point,
-- 20261221430000). One note per named version. She writes, changes and deletes
-- it; whoever reads the names of the work as its author (in a team's shared
-- document every current member) reads it; no teacher, mentor, administrator or
-- operator does. It is about the work, never part of it: no segment, revision,
-- receipt, hash, submission, summary or export of the work carries it, so it
-- stays writable after submission. The export of one's own data holds the notes
-- the person wrote (S-4 of docs/contracts/student-studio-v1.md).
--
--   collaboration.version_note            forced RLS, only the owner's policy
--   collaboration.is_version_note         the rule of the text
--   collaboration.list_version_notes      ductus_app: a page of the notes
--   collaboration.set_version_note        ductus_app: write, change or delete one
--   collaboration.delete_version_notes    ductus_retention: the work's rows
--   collaboration.purge_orphan_work_data  the sweep, with this table
--   app.my_data_export_contents           the export of one's own data, with the notes
--
-- Errors carry no input: ZD401 no session; ZD403 not the student of the work, no
-- such work or no such named version (one answer, C-23); ZD422 invalid input.
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA collaboration TO ductus_identity;
SET LOCAL ROLE ductus_identity;

-- 1 to 500 characters, NFC, no control character but the line feed, no bidi
-- control and no space (Unicode included) at either end: the rule of a name
-- (app.record_revision_point), with line breaks.
CREATE FUNCTION collaboration.is_version_note(p_note text) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = ''
AS $$
  SELECT p_note IS NOT NULL AND char_length(p_note) BETWEEN 1 AND 500 AND p_note IS NFC NORMALIZED
     AND p_note !~ E'[\u0001-\u0009\u000B-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069]'
     AND p_note !~ E'^[\u000A \u00A0\u1680\u2000-\u200A\u2028\u2029\u202F\u205F\u3000\uFEFF]|[\u000A \u00A0\u1680\u2000-\u200A\u2028\u2029\u202F\u205F\u3000\uFEFF]$'
$$;
REVOKE ALL ON FUNCTION collaboration.is_version_note(text) FROM PUBLIC;

CREATE TABLE collaboration.version_note (
  institution_id uuid NOT NULL,
  document_id text NOT NULL CHECK (length(document_id) BETWEEN 1 AND 256),
  revision bigint NOT NULL CHECK (revision BETWEEN 1 AND 9007199254740991),
  assignment_id uuid NOT NULL,
  -- The student who wrote the note last.
  owner_id uuid NOT NULL,
  note text NOT NULL CHECK (collaboration.is_version_note(note)),
  PRIMARY KEY (document_id, institution_id, revision),
  FOREIGN KEY (assignment_id, institution_id) REFERENCES institution.assignment (id, institution_id),
  FOREIGN KEY (owner_id, institution_id) REFERENCES identity.user_account (id, institution_id)
);
CREATE INDEX version_note_owner_idx ON collaboration.version_note (owner_id, institution_id);

ALTER TABLE collaboration.version_note ENABLE ROW LEVEL SECURITY;
ALTER TABLE collaboration.version_note FORCE ROW LEVEL SECURITY;
CREATE POLICY version_note_owner ON collaboration.version_note
  TO ductus_identity USING (true) WITH CHECK (true);

-- The newest notes first, before p_before when given. Only a version whose name
-- the versions list shows today (app.work_version_point_rows, cut at the
-- submitted revision) shows its note. The caller asks for one row more than a
-- page to know whether there is another.
CREATE FUNCTION collaboration.list_version_notes(p_document_id text, p_before bigint, p_limit integer)
RETURNS TABLE (revision bigint, note text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  scope record;
BEGIN
  PERFORM institution.require_actor();
  SELECT * INTO scope FROM collaboration.document_scope(p_document_id);
  IF collaboration.actor_role(scope.institution_id, scope.assignment_id, scope.principal_id) IS DISTINCT FROM 'student' THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  IF p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 201 OR p_before < 1 THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  RETURN QUERY
    SELECT n.revision, n.note
      FROM collaboration.version_note n
      JOIN app.work_version_point_rows(p_document_id, ARRAY(
             SELECT v.revision FROM collaboration.version_note v
              WHERE v.document_id = p_document_id AND v.institution_id = scope.institution_id
                AND (p_before IS NULL OR v.revision < p_before))) p ON p.revision = n.revision
     WHERE n.document_id = p_document_id AND n.institution_id = scope.institution_id
     ORDER BY n.revision DESC
     LIMIT p_limit;
END
$$;

-- Writes the note of one named version, or deletes it (p_note NULL); the last
-- write stays. Who may is who may name the work's versions: its student who
-- holds the document. A note is written only where the versions list shows a
-- name; deleting asks for no name, so a note past the submitted revision can go
-- too. True when the version has a note afterwards.
CREATE FUNCTION collaboration.set_version_note(p_document_id text, p_revision bigint, p_note text)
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

CREATE FUNCTION collaboration.delete_version_notes(p_document_id text, p_institution_id uuid) RETURNS void
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
  DELETE FROM collaboration.version_note n
   WHERE n.document_id = p_document_id AND n.institution_id = p_institution_id
$$;

REVOKE ALL ON FUNCTION
  collaboration.list_version_notes(text, bigint, integer),
  collaboration.set_version_note(text, bigint, text),
  collaboration.delete_version_notes(text, uuid)
FROM PUBLIC;
GRANT EXECUTE ON FUNCTION
  collaboration.list_version_notes(text, bigint, integer),
  collaboration.set_version_note(text, bigint, text)
TO ductus_app;
GRANT EXECUTE ON FUNCTION collaboration.delete_version_notes(text, uuid) TO ductus_retention;

-- The sweep: the notes go with their work and wait for the same legal holds.
-- The live body is changed next to each place of student_studio, and each
-- place must be there exactly once.
DO $do$
DECLARE
  v_def text := pg_catalog.pg_get_functiondef('collaboration.purge_orphan_work_data()'::regprocedure);
  v_step record;
BEGIN
  FOR v_step IN SELECT * FROM (VALUES
    ($old$UNION SELECT ss.document_id, ss.institution_id FROM collaboration.student_studio ss$old$,
     $new$UNION SELECT vn.document_id, vn.institution_id FROM collaboration.version_note vn
            $new$),
    ($old$UNION SELECT ss.owner_id FROM collaboration.student_studio ss$old$,
     $new$UNION SELECT vn.owner_id FROM collaboration.version_note vn
               WHERE vn.document_id = w.document_id AND vn.institution_id = w.institution_id
              $new$),
    ($old$UNION SELECT ss.assignment_id FROM collaboration.student_studio ss$old$,
     $new$UNION SELECT vn.assignment_id FROM collaboration.version_note vn
               WHERE vn.document_id = w.document_id AND vn.institution_id = w.institution_id
              $new$),
    ($old$+ (SELECT count(*) FROM collaboration.student_studio ss$old$,
     $new$+ (SELECT count(*) FROM collaboration.version_note vn
          WHERE vn.document_id = w.document_id AND vn.institution_id = w.institution_id)
      $new$),
    ($old$UNION SELECT ss.assignment_id, ss.owner_id FROM collaboration.student_studio ss$old$,
     $new$UNION SELECT vn.assignment_id, vn.owner_id FROM collaboration.version_note vn
               WHERE vn.document_id = w.document_id AND vn.institution_id = w.institution_id
              $new$),
    ($old$PERFORM collaboration.delete_student_studio(w.document_id, w.institution_id);$old$,
     $new$PERFORM collaboration.delete_version_notes(w.document_id, w.institution_id);
    $new$)
  ) AS step(place, added) LOOP
    IF (pg_catalog.length(v_def) - pg_catalog.length(pg_catalog.replace(v_def, v_step.place, '')))
       / pg_catalog.length(v_step.place) <> 1 THEN
      RAISE EXCEPTION 'ED-POB-54: the sweep does not contain the expected text once: %', v_step.place;
    END IF;
    v_def := pg_catalog.replace(v_def, v_step.place, v_step.added || v_step.place);
  END LOOP;
  EXECUTE v_def;
END
$do$;

-- The export of one's own data (20261227378000), with the notes the person
-- wrote, also those past the submitted revision. What others wrote is theirs.
RESET ROLE;
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA app TO ductus_identity;
SET LOCAL ROLE ductus_identity;

CREATE OR REPLACE FUNCTION app.my_data_export_contents(p_export uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  SELECT pg_catalog.jsonb_build_object(
    'profile', (
      SELECT pg_catalog.jsonb_build_object(
        'givenName', n.given_name,
        'familyName', n.family_name,
        'institution', pg_catalog.jsonb_build_object('slug', i.slug, 'displayName', s.display_name),
        'roles', (
          SELECT coalesce(pg_catalog.jsonb_agg(r.role ORDER BY r.role), '[]'::jsonb) FROM (
            SELECT CASE ir.role WHEN 'admin' THEN 'institution_admin' ELSE ir.role END AS role
              FROM institution.institution_role ir
             WHERE ir.user_id = e.user_id AND ir.institution_id = e.institution_id AND institution.role_in_force(ir)
            UNION
            SELECT 'network_engineer' FROM identity.network_engineer_appointment ne
             WHERE ne.user_id = e.user_id AND ne.institution_id = e.institution_id
               AND ne.revoked_at IS NULL AND ne.appointed_at <= pg_catalog.now()
            UNION
            SELECT 'student' FROM institution.course_member m
             WHERE m.user_id = e.user_id AND m.institution_id = e.institution_id
               AND m.role = 'student' AND m.member_to IS NULL) r),
        'interfaceLocale', p.interface_locale,
        'accountCreatedAt', u.created_at)
        FROM identity.user_account u
        JOIN identity.institution i ON i.id = u.institution_id
        LEFT JOIN institution.institution_settings s ON s.institution_id = u.institution_id
        LEFT JOIN identity.person_name n ON n.user_id = u.id AND n.institution_id = u.institution_id
        LEFT JOIN identity.user_preference p ON p.user_id = u.id AND p.institution_id = u.institution_id
       WHERE u.id = e.user_id AND u.institution_id = e.institution_id),
    'settings', (
      SELECT coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'key', v.key, 'value', v.value, 'updatedAt', v.updated_at) ORDER BY v.key), '[]'::jsonb)
        FROM settings.value v
       WHERE v.level = 'personal' AND v.user_id = e.user_id AND v.institution_id = e.institution_id),
    'settingsHistory', (
      SELECT coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'key', c.key, 'oldValue', c.old_value, 'newValue', c.new_value, 'byBound', c.cause = 'bound',
               'changedByMe', c.changed_by = e.user_id, 'changedAt', c.changed_at)
             ORDER BY c.changed_at, c.id), '[]'::jsonb)
        FROM settings.change c
       WHERE c.level = 'personal' AND c.user_id = e.user_id AND c.institution_id = e.institution_id),
    'notifications', (
      SELECT coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'kind', o.kind, 'createdAt', o.created_at, 'readAt', o.read_at, 'archivedAt', o.archived_at)
             ORDER BY o.created_at, o.id), '[]'::jsonb)
        FROM institution.notification o
       WHERE o.recipient_id = e.user_id AND o.institution_id = e.institution_id),
    'messages', (
      SELECT coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'conversationId', m.conversation_id, 'conversationKind', c.kind, 'sentAt', m.created_at,
               'body', m.body)
             ORDER BY m.created_at, m.id), '[]'::jsonb)
        FROM institution.conversation_message m
        JOIN institution.conversation c ON c.id = m.conversation_id AND c.institution_id = m.institution_id
       WHERE m.sender_id = e.user_id AND m.institution_id = e.institution_id),
    'studioNotebooks', (
      SELECT coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'documentId', s.document_id, 'assignmentId', s.assignment_id, 'revision', s.revision,
               'state', s.state)
             ORDER BY s.document_id), '[]'::jsonb)
        FROM collaboration.student_studio s
       WHERE s.owner_id = e.user_id AND s.institution_id = e.institution_id),
    'workMessages', (
      SELECT coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'documentId', w.document_id, 'assignmentId', w.assignment_id, 'sentAt', w.created_at,
               'body', w.body)
             ORDER BY w.created_at, w.id), '[]'::jsonb)
        FROM collaboration.work_message w
       WHERE w.author_id = e.user_id AND w.institution_id = e.institution_id),
    'versionNotes', (
      SELECT coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'documentId', vn.document_id, 'assignmentId', vn.assignment_id, 'revision', vn.revision,
               'note', vn.note)
             ORDER BY vn.document_id, vn.revision), '[]'::jsonb)
        FROM collaboration.version_note vn
       WHERE vn.owner_id = e.user_id AND vn.institution_id = e.institution_id))
    FROM app.my_data_export e
   WHERE e.id = p_export
$function$;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app, collaboration FROM ductus_identity;

-- migrate:down
-- Forward only: a way down would have to delete the students' notes.
DO $$ BEGIN RAISE EXCEPTION '20261229120000 is forward only'; END $$;
