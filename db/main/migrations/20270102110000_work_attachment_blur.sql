-- migrate:up
-- ED-POB-142-SRV: a picture its author has marked as blurred. The browser makes the blurred copy and
-- uploads it as any other attachment; this table ties that copy to the picture it replaces. Nothing here
-- or anywhere else checks that the copy is blurred: it is a statement of the author, and is shown as one.
--
--   institution.work_attachment_blur   one row per copy, never changed or removed. original_id is null when
--                                      the author says that the original was never uploaded
--   institution.add_attachment_blur    the author of the work ties two own attachments
--   institution.my_attachment_blurs    the author's own list; whether a submitted version holds the original
--   institution.attachment_served      THE RULE: which attachment a reader who is not the author gets
--   institution.work_attachments,
--   institution.read_work_attachment   as before, through that rule, and say whether it is such a copy
--   app.submitted_picture              whether a submission still in force holds the picture
--
-- The rule: a reader who asks for an original gets its newest copy, unless a submission in force that was
-- recorded before the first copy holds the original. Such a submission is never changed, so what it holds
-- stays readable to those who may read it; the copy counts for everything submitted after it. The same goes
-- for an earlier copy of the same original, until the next one. Every reading of the bytes (the text, an earlier
-- version, the replay, an export) goes through these two functions, so the rule is in one place.
--
-- An original is never itself a copy with an original, so there is one step from a copy to its original.
-- ZD401 no session, ZD403 no relation or not an own attachment (one answer), ZD422 a pair that cannot be.
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA institution, app TO ductus_identity;
GRANT CREATE ON SCHEMA app TO ductus_evidence;
SET LOCAL ROLE ductus_evidence;

-- No access check: only the functions of institution below call it, with the works the caller may read.
-- Only submissions recorded before p_before count. strpos() first, so that only a text that names the attachment is parsed.
CREATE FUNCTION app.submitted_picture(p_assignment_id uuid, p_principals uuid[], p_attachment_id uuid, p_before timestamptz) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1
      FROM app.current_actor() a
      JOIN evidence.submission s ON s.institution_id = a.institution_id
      JOIN evidence.submission_request q ON q.id = s.submission_request_id AND q.institution_id = s.institution_id
      JOIN evidence.document_checkpoint c
        ON c.document_id = q.document_id AND c.institution_id = q.institution_id
       AND c.revision = q.revision AND c.content_hash = q.content_hash
     WHERE s.assignment_id = p_assignment_id AND s.principal_id = ANY (p_principals)
       AND s.recorded_at < p_before
       AND NOT EXISTS (SELECT 1 FROM evidence.submission_withdrawal w
                        WHERE w.submission_id = s.id AND w.institution_id = s.institution_id)
       AND CASE WHEN pg_catalog.strpos(c.body, p_attachment_id::text) = 0 THEN false
                WHEN NOT pg_catalog.pg_input_is_valid(c.body, 'jsonb') THEN false
                ELSE pg_catalog.jsonb_path_exists(c.body::jsonb,
                       'strict $.** ? (@.type == "image" && @.attachmentId == $id)',
                       pg_catalog.jsonb_build_object('id', p_attachment_id::text), true) END)
$$;
REVOKE ALL ON FUNCTION app.submitted_picture(uuid, uuid[], uuid, timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.submitted_picture(uuid, uuid[], uuid, timestamptz) TO ductus_identity;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
SET LOCAL ROLE ductus_identity;

-- The key a blur row refers to, so that both pictures stay in its institution. id alone is already unique.
-- squawk-ignore constraint-missing-not-valid, disallowed-unique-constraint
ALTER TABLE institution.work_attachment ADD CONSTRAINT work_attachment_id_institution_key UNIQUE (id, institution_id);

CREATE TABLE institution.work_attachment_blur (
  position bigint GENERATED ALWAYS AS IDENTITY UNIQUE,
  copy_id uuid PRIMARY KEY,
  original_id uuid,
  institution_id uuid NOT NULL REFERENCES identity.institution (id),
  created_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  CONSTRAINT work_attachment_blur_two_files CHECK (original_id <> copy_id),
  FOREIGN KEY (copy_id, institution_id) REFERENCES institution.work_attachment (id, institution_id),
  FOREIGN KEY (original_id, institution_id) REFERENCES institution.work_attachment (id, institution_id)
);
CREATE INDEX work_attachment_blur_original_idx ON institution.work_attachment_blur (original_id, position);
ALTER TABLE institution.work_attachment_blur ENABLE ROW LEVEL SECURITY;
ALTER TABLE institution.work_attachment_blur FORCE ROW LEVEL SECURITY;
CREATE POLICY work_attachment_blur_owner ON institution.work_attachment_blur
  TO ductus_identity USING (true) WITH CHECK (true);
CREATE TRIGGER work_attachment_blur_immutable BEFORE UPDATE OR DELETE ON institution.work_attachment_blur
  FOR EACH ROW EXECUTE FUNCTION institution.refuse_work_attachment_change();
CREATE TRIGGER work_attachment_blur_no_truncate BEFORE TRUNCATE ON institution.work_attachment_blur
  FOR EACH STATEMENT EXECUTE FUNCTION institution.refuse_work_attachment_change();

-- The attachment a reader who is not its author gets in place of p_id. p_works: the works of the assignment
-- the reader may read for this student (institution.actor_student_works). since: when p_id was first
-- replaced, so the first copy of an original and, for a copy, the one after it.
CREATE FUNCTION institution.attachment_served(p_assignment_id uuid, p_works uuid[], p_id uuid) RETURNS uuid
LANGUAGE sql STABLE SET search_path = ''
AS $$
  SELECT CASE WHEN n.since IS NULL OR app.submitted_picture(p_assignment_id, p_works, p_id, n.since) THEN p_id
              ELSE n.newest END
    FROM (SELECT (array_agg(b.created_at ORDER BY b.position))[1] AS since,
                 (array_agg(b.copy_id ORDER BY b.position DESC))[1] AS newest
            FROM (SELECT 1) AS one
            LEFT JOIN institution.work_attachment_blur x ON x.copy_id = p_id
            JOIN institution.work_attachment_blur b
              ON b.original_id = coalesce(x.original_id, p_id) AND b.position > coalesce(x.position, 0)) n
$$;
REVOKE ALL ON FUNCTION institution.attachment_served(uuid, uuid[], uuid) FROM PUBLIC;

CREATE FUNCTION institution.add_attachment_blur(p_assignment_id uuid, p_copy_id uuid, p_original_id uuid)
RETURNS TABLE (copy_id uuid, original_id uuid, created boolean)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
#variable_conflict use_column
DECLARE
  v_user uuid;
  v_institution uuid;
  v_known institution.work_attachment_blur;
BEGIN
  SELECT r.user_id, r.institution_id INTO v_user, v_institution FROM institution.require_actor() r;
  IF p_copy_id IS NULL OR p_copy_id = p_original_id THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  IF institution.work_source_access(p_assignment_id, v_user) IS DISTINCT FROM 'student'
     OR EXISTS (SELECT 1 FROM unnest(ARRAY[p_copy_id, p_original_id]) AS k(id)
                 WHERE k.id IS NOT NULL
                   AND NOT EXISTS (SELECT 1 FROM institution.work_attachment w
                                    WHERE w.id = k.id AND w.institution_id = v_institution
                                      AND w.assignment_id = p_assignment_id AND w.student_id = v_user)) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  -- One writer per work at a time, as in add_work_attachment, so the checks below hold.
  PERFORM pg_advisory_xact_lock(hashtextextended('work_attachment:' || p_assignment_id || ':' || v_user, 0));
  SELECT * INTO v_known FROM institution.work_attachment_blur b WHERE b.copy_id = p_copy_id;
  IF FOUND THEN
    IF v_known.original_id IS DISTINCT FROM p_original_id THEN
      RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
    END IF;
    RETURN QUERY SELECT p_copy_id, p_original_id, false;
    RETURN;
  END IF;
  IF EXISTS (SELECT 1 FROM institution.work_attachment w
              WHERE w.id IN (p_copy_id, p_original_id) AND w.media_type NOT IN ('image/png', 'image/jpeg'))
     OR EXISTS (SELECT 1 FROM institution.work_attachment_blur b WHERE b.original_id = p_copy_id)
     OR EXISTS (SELECT 1 FROM institution.work_attachment_blur b
                 WHERE b.copy_id = p_original_id AND b.original_id IS NOT NULL) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  INSERT INTO institution.work_attachment_blur (copy_id, original_id, institution_id) VALUES (p_copy_id, p_original_id, v_institution);
  RETURN QUERY SELECT p_copy_id, p_original_id, true;
END
$$;

-- The author's own rows, oldest first. The works: the own one and a shared one the author is or was in.
CREATE FUNCTION institution.my_attachment_blurs(p_assignment_id uuid)
RETURNS TABLE (copy_id uuid, original_id uuid, original_in_submission boolean, created_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_user uuid;
  v_institution uuid;
  v_works uuid[];
BEGIN
  SELECT r.user_id, r.institution_id INTO v_user, v_institution FROM institution.require_actor() r;
  IF institution.work_source_access(p_assignment_id, v_user) IS DISTINCT FROM 'student' THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  SELECT array_agg(d.holder_id) INTO v_works
    FROM collaboration.team_document_works(v_institution, p_assignment_id) d
   WHERE EXISTS (SELECT 1 FROM institution.work_team_member_event e
                  WHERE e.assignment_id = p_assignment_id AND e.student_id = v_user
                    AND e.institution_id = v_institution AND e.team_id = d.team_id);
  v_works := array_append(v_works, v_user);
  RETURN QUERY
    SELECT b.copy_id, b.original_id,
           b.original_id IS NOT NULL AND app.submitted_picture(p_assignment_id, v_works, b.original_id,
             (SELECT min(f.created_at) FROM institution.work_attachment_blur f WHERE f.original_id = b.original_id)),
           b.created_at
      FROM institution.work_attachment_blur b
      JOIN institution.work_attachment w ON w.id = b.copy_id
     WHERE w.institution_id = v_institution AND w.assignment_id = p_assignment_id AND w.student_id = v_user
     ORDER BY b.position;
END
$$;

-- As before (20261120233000, 20261227300000), with the rule and the column blurred. Under the id and the
-- SHA-256 the text names, a reader gets the size and the place of the file they are served.
-- squawk-ignore ban-drop-function
DROP FUNCTION institution.work_attachments(uuid, uuid);
CREATE FUNCTION institution.work_attachments(p_assignment_id uuid, p_student_id uuid DEFAULT NULL)
RETURNS TABLE (id uuid, media_type text, byte_size integer, sha256 text, pixel_width integer, pixel_height integer,
               storage_ref text, created_at timestamptz, blurred boolean)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_user uuid;
  v_institution uuid;
  v_student uuid;
  v_needed text;
  v_works uuid[];
BEGIN
  SELECT r.user_id, r.institution_id INTO v_user, v_institution FROM institution.require_actor() r;
  v_student := coalesce(p_student_id, v_user);
  v_needed := CASE WHEN v_student = v_user THEN 'student' ELSE 'reader' END;
  IF institution.work_source_access(p_assignment_id, v_student) IS DISTINCT FROM v_needed THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  IF v_needed = 'reader' THEN
    v_works := institution.actor_student_works(p_assignment_id, v_student);
  END IF;
  RETURN QUERY
    SELECT w.id, f.media_type, f.byte_size, w.sha256, f.pixel_width, f.pixel_height, f.storage_ref, w.created_at,
           EXISTS (SELECT 1 FROM institution.work_attachment_blur b WHERE b.copy_id = f.id)
      FROM institution.work_attachment w
      JOIN institution.work_attachment f
        ON f.id = CASE WHEN v_needed = 'student' THEN w.id
                       ELSE institution.attachment_served(p_assignment_id, v_works, w.id) END
     WHERE w.institution_id = v_institution AND w.assignment_id = p_assignment_id AND w.student_id = v_student
       AND (v_needed = 'student'
            OR institution.actor_reads_student_row(p_assignment_id, v_student, w.created_at, w.created_at, v_works))
     ORDER BY w.created_at, w.id;
END
$$;

-- Here everything but the id is of the file served, so its bytes can be checked against the row.
-- squawk-ignore ban-drop-function
DROP FUNCTION institution.read_work_attachment(uuid);
CREATE FUNCTION institution.read_work_attachment(p_attachment_id uuid)
RETURNS TABLE (id uuid, assignment_id uuid, student_id uuid, media_type text, byte_size integer, sha256 text,
               pixel_width integer, pixel_height integer, storage_ref text, created_at timestamptz, blurred boolean)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_user uuid;
  v_institution uuid;
  v_row institution.work_attachment;
  v_needed text;
BEGIN
  SELECT r.user_id, r.institution_id INTO v_user, v_institution FROM institution.require_actor() r;
  SELECT * INTO v_row FROM institution.work_attachment w
   WHERE w.id = p_attachment_id AND w.institution_id = v_institution;
  v_needed := CASE WHEN v_row.student_id = v_user THEN 'student' ELSE 'reader' END;
  IF v_row.id IS NULL
     OR institution.work_source_access(v_row.assignment_id, v_row.student_id) IS DISTINCT FROM v_needed
     OR (v_needed <> 'student' AND NOT institution.actor_reads_student_row(v_row.assignment_id, v_row.student_id, v_row.created_at, v_row.created_at)) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  IF v_needed <> 'student' THEN
    SELECT * INTO STRICT v_row FROM institution.work_attachment w
     WHERE w.id = institution.attachment_served(v_row.assignment_id,
                    institution.actor_student_works(v_row.assignment_id, v_row.student_id), v_row.id);
  END IF;
  RETURN QUERY SELECT p_attachment_id, v_row.assignment_id, v_row.student_id, v_row.media_type, v_row.byte_size,
                      v_row.sha256, v_row.pixel_width, v_row.pixel_height, v_row.storage_ref, v_row.created_at,
                      EXISTS (SELECT 1 FROM institution.work_attachment_blur b WHERE b.copy_id = v_row.id);
END
$$;

REVOKE ALL ON FUNCTION institution.add_attachment_blur(uuid, uuid, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION institution.my_attachment_blurs(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION institution.work_attachments(uuid, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION institution.read_work_attachment(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION institution.add_attachment_blur(uuid, uuid, uuid) TO ductus_app;
GRANT EXECUTE ON FUNCTION institution.my_attachment_blurs(uuid) TO ductus_app;
GRANT EXECUTE ON FUNCTION institution.work_attachments(uuid, uuid) TO ductus_app;
GRANT EXECUTE ON FUNCTION institution.read_work_attachment(uuid) TO ductus_app;

-- The rows leave with the institution, as the attachments do.
DO $$
DECLARE
  v_def text := pg_catalog.pg_get_functiondef('app.institution_exit_sources()'::regprocedure);
  v_line text := '    (''institution.work_attachment'', 11, ''{}''::text[]),' || E'\n';
BEGIN
  IF pg_catalog.length(v_def) - pg_catalog.length(pg_catalog.replace(v_def, v_line, '')) <> pg_catalog.length(v_line) THEN
    RAISE EXCEPTION 'ED-POB-142: institution_exit_sources does not contain the expected line once: %', v_line;
  END IF;
  EXECUTE pg_catalog.replace(v_def, v_line,
    v_line || '    (''institution.work_attachment_blur'', 11, ''{}''::text[]),' || E'\n');
END
$$;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA institution, app FROM ductus_identity;
REVOKE CREATE ON SCHEMA app FROM ductus_evidence;
RESET ROLE;

-- migrate:down
-- Local only; staging and production only go forward (docs/BACKEND.md §6).
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA institution, app TO ductus_identity;
SET LOCAL ROLE ductus_identity;
DO $$
BEGIN
  EXECUTE pg_catalog.replace(pg_catalog.pg_get_functiondef('app.institution_exit_sources()'::regprocedure),
    '    (''institution.work_attachment_blur'', 11, ''{}''::text[]),' || E'\n', '');
END
$$;
DROP FUNCTION institution.read_work_attachment(uuid);
DROP FUNCTION institution.work_attachments(uuid, uuid);
DROP FUNCTION institution.my_attachment_blurs(uuid);
DROP FUNCTION institution.add_attachment_blur(uuid, uuid, uuid);
DROP FUNCTION institution.attachment_served(uuid, uuid[], uuid);
DROP TABLE institution.work_attachment_blur;
ALTER TABLE institution.work_attachment DROP CONSTRAINT work_attachment_id_institution_key;
CREATE FUNCTION institution.work_attachments(p_assignment_id uuid, p_student_id uuid DEFAULT NULL::uuid)
 RETURNS TABLE(id uuid, media_type text, byte_size integer, sha256 text, pixel_width integer, pixel_height integer, storage_ref text, created_at timestamp with time zone)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_user uuid;
  v_institution uuid;
  v_student uuid;
  v_needed text;
BEGIN
  SELECT r.user_id, r.institution_id INTO v_user, v_institution FROM institution.require_actor() r;
  v_student := coalesce(p_student_id, v_user);
  v_needed := CASE WHEN v_student = v_user THEN 'student' ELSE 'reader' END;
  IF institution.work_source_access(p_assignment_id, v_student) IS DISTINCT FROM v_needed THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  RETURN QUERY
    SELECT w.id, w.media_type, w.byte_size, w.sha256, w.pixel_width, w.pixel_height, w.storage_ref, w.created_at
      FROM institution.work_attachment w
     WHERE w.institution_id = v_institution AND w.assignment_id = p_assignment_id AND w.student_id = v_student
       AND (v_needed = 'student' OR institution.actor_reads_student_row(p_assignment_id, v_student, w.created_at, w.created_at,
             (SELECT institution.actor_student_works(p_assignment_id, v_student))))
     ORDER BY w.created_at, w.id;
END
$function$
;
CREATE FUNCTION institution.read_work_attachment(p_attachment_id uuid)
 RETURNS TABLE(id uuid, assignment_id uuid, student_id uuid, media_type text, byte_size integer, sha256 text, pixel_width integer, pixel_height integer, storage_ref text, created_at timestamp with time zone)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_user uuid;
  v_institution uuid;
  v_row institution.work_attachment;
  v_needed text;
BEGIN
  SELECT r.user_id, r.institution_id INTO v_user, v_institution FROM institution.require_actor() r;
  SELECT * INTO v_row FROM institution.work_attachment w
   WHERE w.id = p_attachment_id AND w.institution_id = v_institution;
  v_needed := CASE WHEN v_row.student_id = v_user THEN 'student' ELSE 'reader' END;
  IF v_row.id IS NULL
     OR institution.work_source_access(v_row.assignment_id, v_row.student_id) IS DISTINCT FROM v_needed
     OR (v_needed <> 'student' AND NOT institution.actor_reads_student_row(v_row.assignment_id, v_row.student_id, v_row.created_at, v_row.created_at)) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  RETURN QUERY SELECT v_row.id, v_row.assignment_id, v_row.student_id, v_row.media_type, v_row.byte_size,
                      v_row.sha256, v_row.pixel_width, v_row.pixel_height, v_row.storage_ref, v_row.created_at;
END
$function$
;
REVOKE ALL ON FUNCTION institution.work_attachments(uuid, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION institution.read_work_attachment(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION institution.work_attachments(uuid, uuid) TO ductus_app;
GRANT EXECUTE ON FUNCTION institution.read_work_attachment(uuid) TO ductus_app;
RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA institution, app FROM ductus_identity;
SET LOCAL ROLE ductus_evidence;
DROP FUNCTION app.submitted_picture(uuid, uuid[], uuid, timestamptz);
RESET ROLE;
