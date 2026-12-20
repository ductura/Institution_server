-- migrate:up
-- GLASOVNI-KOMENTAR-SRV (Ductus#2074, N-04; D-240): a teacher's spoken comment
-- on a paragraph of a student's work, of at most two minutes. Like a written
-- comment (D-266) it is its own record next to the work: nothing here writes
-- the document, a revision, a segment, a receipt or a hash. The audio is kept
-- in the main database, which is the EU storage of the product, so no storage
-- provider is chosen here (Q-10) and no new data flow leaves the server.
--
--   collaboration.voice_comment          the recordings; forced RLS, owner policy only
--   collaboration.create_voice_comment   a teacher of the assignment records one
--   collaboration.list_voice_comments    the recordings of one work, without the audio
--   collaboration.voice_comment_audio    the audio of one recording
--   collaboration.delete_voice_comment   the teacher who recorded it removes it
--   collaboration.delete_voice_comments  retention only: every recording of a document
--                                        goes with the document (and the retention
--                                        sweep below finds orphans)
--
-- Access comes from the relation, never from the role alone (C-23): the teacher
-- of the assignment writes, the teachers of the assignment and the student who
-- owns the work read, decided on every call by collaboration.actor_role, so a
-- teacher removed from the course loses it at once. No other person, and no
-- other institution, reads it. Institution and author come from the session.
-- There is no transcript: no EU provider without extra cost is chosen, so the
-- recording is the whole comment. No AI percentage and no detector. Errors
-- carry no input: ZD401 no session, ZD403 no relation (one answer for every
-- refusal, also for a work or a recording that does not exist), ZD422 invalid
-- input or the bound of 200 recordings of one work reached.
-- Only for demo data with invented people: for real students it stays off until
-- the DPIA (D-240); see docs/contracts/voice-comment-v1.md.
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA collaboration TO ductus_identity;
SET LOCAL ROLE ductus_identity;

CREATE TABLE collaboration.voice_comment (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  institution_id uuid NOT NULL,
  document_id text NOT NULL CHECK (length(document_id) BETWEEN 1 AND 256),
  assignment_id uuid NOT NULL,
  owner_id uuid NOT NULL,
  author_id uuid NOT NULL,
  anchor jsonb NOT NULL CHECK (collaboration.is_text_anchor(anchor)),
  audio bytea NOT NULL CHECK (octet_length(audio) BETWEEN 16 AND 2097152),
  media_type text NOT NULL CHECK (media_type IN ('audio/webm', 'audio/ogg', 'audio/mp4')),
  duration_ms integer NOT NULL CHECK (duration_ms BETWEEN 1 AND 120000),
  sha256 bytea NOT NULL CHECK (octet_length(sha256) = 32),
  created_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  CHECK (sha256 = sha256(audio)),
  -- The container signature: WebM 1A 45 DF A3, Ogg "OggS", MP4 "ftyp" at byte 5.
  CHECK ((media_type = 'audio/webm' AND substring(audio FROM 1 FOR 4) = '\x1a45dfa3'::bytea)
         OR (media_type = 'audio/ogg' AND substring(audio FROM 1 FOR 4) = '\x4f676753'::bytea)
         OR (media_type = 'audio/mp4' AND substring(audio FROM 5 FOR 4) = '\x66747970'::bytea)),
  FOREIGN KEY (assignment_id, institution_id) REFERENCES institution.assignment (id, institution_id),
  FOREIGN KEY (owner_id, institution_id) REFERENCES identity.user_account (id, institution_id),
  FOREIGN KEY (author_id, institution_id) REFERENCES identity.user_account (id, institution_id)
);
CREATE INDEX voice_comment_document_idx ON collaboration.voice_comment (document_id, institution_id, created_at);

ALTER TABLE collaboration.voice_comment ENABLE ROW LEVEL SECURITY;
ALTER TABLE collaboration.voice_comment FORCE ROW LEVEL SECURITY;
CREATE POLICY voice_comment_owner ON collaboration.voice_comment TO ductus_identity USING (true) WITH CHECK (true);
REVOKE ALL ON collaboration.voice_comment FROM PUBLIC, ductus_app;

-- A teacher of the assignment records a comment on a paragraph.
CREATE FUNCTION collaboration.create_voice_comment(
  p_document_id text, p_anchor jsonb, p_audio bytea, p_media_type text, p_duration_ms integer)
RETURNS TABLE (voice_comment_id uuid, created_at timestamptz)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
#variable_conflict use_column
DECLARE
  actor record;
  scope record;
BEGIN
  SELECT * INTO actor FROM institution.require_actor();
  SELECT * INTO scope FROM collaboration.document_scope(p_document_id);
  IF collaboration.actor_role(scope.institution_id, scope.assignment_id, scope.principal_id) IS DISTINCT FROM 'teacher' THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  -- Checked before the table constraints, whose errors would quote the row.
  IF NOT coalesce(collaboration.is_text_anchor(p_anchor), false)
     OR p_audio IS NULL OR p_media_type IS NULL OR p_duration_ms IS NULL THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  -- One writer per work at a time, so the bound holds.
  PERFORM pg_advisory_xact_lock(hashtextextended('voice_comment:' || p_document_id, 0));
  IF (SELECT count(*) >= 200 FROM collaboration.voice_comment v
       WHERE v.document_id = p_document_id AND v.institution_id = scope.institution_id) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  BEGIN
    RETURN QUERY
      INSERT INTO collaboration.voice_comment AS v
        (institution_id, document_id, assignment_id, owner_id, author_id, anchor, audio,
         media_type, duration_ms, sha256)
      VALUES (scope.institution_id, p_document_id, scope.assignment_id, scope.principal_id,
              actor.user_id, p_anchor, p_audio, p_media_type, p_duration_ms,
              pg_catalog.sha256(p_audio))
      RETURNING v.id, v.created_at;
  EXCEPTION
    WHEN check_violation OR not_null_violation THEN
      RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END;
END
$$;

-- The recordings of one work, oldest first, without the audio. The time is
-- the 5-minute window of writing (P-03), never the exact instant.
CREATE FUNCTION collaboration.list_voice_comments(p_document_id text)
RETURNS TABLE (voice_comment_id uuid, anchor jsonb, media_type text, duration_ms integer,
               bytes integer, sha256 text, is_own boolean, created_window timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
#variable_conflict use_column
DECLARE
  actor record;
  scope record;
BEGIN
  SELECT * INTO actor FROM institution.require_actor();
  SELECT * INTO scope FROM collaboration.document_scope(p_document_id);
  IF collaboration.actor_role(scope.institution_id, scope.assignment_id, scope.principal_id) IS NULL THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  RETURN QUERY
    SELECT v.id, v.anchor, v.media_type, v.duration_ms, pg_catalog.octet_length(v.audio),
           pg_catalog.encode(v.sha256, 'hex'), v.author_id = actor.user_id,
           date_bin('5 minutes', v.created_at, timestamptz '2000-01-01 00:00:00+00')
      FROM collaboration.voice_comment v
     WHERE v.document_id = p_document_id AND v.institution_id = scope.institution_id
     ORDER BY v.created_at, v.id;
END
$$;

-- The audio of one recording of this work, for the same readers. No row for a
-- recording of another work, so a guessed id reads as missing.
CREATE FUNCTION collaboration.voice_comment_audio(p_document_id text, p_voice_comment_id uuid)
RETURNS TABLE (media_type text, audio bytea, sha256 text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
#variable_conflict use_column
DECLARE
  scope record;
BEGIN
  PERFORM 1 FROM institution.require_actor();
  SELECT * INTO scope FROM collaboration.document_scope(p_document_id);
  IF collaboration.actor_role(scope.institution_id, scope.assignment_id, scope.principal_id) IS NULL THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  RETURN QUERY
    SELECT v.media_type, v.audio, pg_catalog.encode(v.sha256, 'hex')
      FROM collaboration.voice_comment v
     WHERE v.id = p_voice_comment_id AND v.document_id = p_document_id
       AND v.institution_id = scope.institution_id;
END
$$;

-- The teacher who recorded it removes it, while still a teacher of the
-- assignment; true when there was one. Anyone else gets the one refusal.
CREATE FUNCTION collaboration.delete_voice_comment(p_voice_comment_id uuid) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  actor record;
  v record;
  v_removed integer;
BEGIN
  SELECT * INTO actor FROM institution.require_actor();
  SELECT x.author_id, x.institution_id, x.assignment_id, x.owner_id INTO v
    FROM collaboration.voice_comment x
   WHERE x.id = p_voice_comment_id AND x.institution_id = actor.institution_id;
  IF v.author_id IS DISTINCT FROM actor.user_id
     OR collaboration.actor_role(v.institution_id, v.assignment_id, v.owner_id) IS DISTINCT FROM 'teacher' THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  DELETE FROM collaboration.voice_comment x WHERE x.id = p_voice_comment_id;
  GET DIAGNOSTICS v_removed = ROW_COUNT;
  RETURN v_removed > 0;
END
$$;

-- For the retention role only: called in the same transaction as deleting a
-- document under its retention rule or on a student's withdrawal (D-12), as
-- delete_work_messages, so the recordings go when the work goes. No rows:
-- nothing happens. Takes and returns no audio.
CREATE FUNCTION collaboration.delete_voice_comments(p_document_id text, p_institution_id uuid) RETURNS void
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
  DELETE FROM collaboration.voice_comment v WHERE v.document_id = p_document_id AND v.institution_id = p_institution_id
$$;

REVOKE ALL ON FUNCTION
  collaboration.create_voice_comment(text, jsonb, bytea, text, integer),
  collaboration.list_voice_comments(text),
  collaboration.voice_comment_audio(text, uuid),
  collaboration.delete_voice_comment(uuid),
  collaboration.delete_voice_comments(text, uuid)
FROM PUBLIC;
GRANT EXECUTE ON FUNCTION
  collaboration.create_voice_comment(text, jsonb, bytea, text, integer),
  collaboration.list_voice_comments(text),
  collaboration.voice_comment_audio(text, uuid),
  collaboration.delete_voice_comment(uuid)
TO ductus_app;
GRANT EXECUTE ON FUNCTION collaboration.delete_voice_comments(text, uuid) TO ductus_retention;

-- The retention sweep of 20261226220000, unchanged but for the recordings of a
-- work: found, held under a legal hold like every other kind, counted and
-- removed when the work is gone.
CREATE OR REPLACE FUNCTION collaboration.purge_orphan_work_data() RETURNS bigint
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  w record;
  q record;
  v_rows bigint := 0;
BEGIN
  FOR w IN
    SELECT k.document_id, k.institution_id
      FROM (SELECT n.document_id, n.institution_id FROM collaboration.work_self_note n
            UNION SELECT s.document_id, s.institution_id FROM collaboration.work_item_seen s
            UNION SELECT m.document_id, m.institution_id FROM collaboration.work_message m
            UNION SELECT t.document_id, t.institution_id FROM collaboration.teacher_note t
            UNION SELECT l.document_id, l.institution_id FROM collaboration.live_state l
            UNION SELECT r.document_id, r.institution_id FROM collaboration.revision_request r
            UNION SELECT c.document_id, c.institution_id FROM collaboration.teacher_working_criterion c
            UNION SELECT e.document_id, e.institution_id FROM collaboration.direct_edit_setting e
            UNION SELECT e.document_id, e.institution_id FROM collaboration.teacher_edit e
            UNION SELECT v.document_id, v.institution_id FROM collaboration.work_review v
            UNION SELECT r.document_id, r.institution_id FROM collaboration.work_rubric_level r
            UNION SELECT p.document_id, p.institution_id FROM collaboration.work_plan p
            UNION SELECT pv.document_id, pv.institution_id FROM collaboration.work_plan_version pv
            UNION SELECT r.document_id, r.institution_id FROM collaboration.exercise_rubric_publication r
            UNION SELECT a.document_id, a.institution_id FROM collaboration.assessment_publication a
            UNION SELECT g.document_id, g.institution_id FROM collaboration.work_grade g
            UNION SELECT o.document_id, o.institution_id FROM collaboration.assessment_objection o
            UNION SELECT rp.document_id, rp.institution_id FROM collaboration.teacher_reading_progress rp
            UNION SELECT pn.document_id, pn.institution_id FROM collaboration.teacher_private_note pn
            UNION SELECT dq.document_id, dq.institution_id FROM collaboration.teacher_defence_question dq
            UNION SELECT cd.document_id, cd.institution_id FROM collaboration.work_conclusion_draft cd
            UNION SELECT cp.document_id, cp.institution_id FROM collaboration.work_conclusion_publication cp
            UNION SELECT tn.document_id, tn.institution_id FROM collaboration.teacher_text_note tn
            UNION SELECT ts.document_id, ts.institution_id FROM collaboration.studio_exchange ts
            UNION SELECT ra.document_id, ra.institution_id FROM collaboration.work_rubric_aid ra
            UNION SELECT ts.document_id, ts.institution_id FROM collaboration.teacher_studio ts
            UNION SELECT sa.document_id, sa.institution_id FROM collaboration.studio_assessment sa
            UNION SELECT vr.document_id, vr.institution_id FROM collaboration.teacher_version_reading_progress vr
            UNION SELECT de.document_id, de.institution_id FROM collaboration.work_defence_event de
            UNION SELECT wp.document_id, wp.institution_id FROM collaboration.work_prep_event wp
            UNION SELECT tm.document_id, tm.institution_id FROM collaboration.two_mentor_event tm
            UNION SELECT rn.document_id, rn.institution_id FROM collaboration.reading_note rn
            UNION SELECT wa.document_id, wa.institution_id FROM collaboration.work_agreement wa
            UNION SELECT ss.document_id, ss.institution_id FROM collaboration.student_studio ss
            UNION SELECT vc.document_id, vc.institution_id FROM collaboration.voice_comment vc) k
      LEFT JOIN LATERAL collaboration.document_scope(k.document_id) d ON true
     WHERE d.institution_id IS DISTINCT FROM k.institution_id
     ORDER BY k.institution_id, k.document_id
  LOOP
    -- The document may have appeared since the candidates were read.
    CONTINUE WHEN EXISTS (
      SELECT 1 FROM collaboration.document_scope(w.document_id) d WHERE d.institution_id = w.institution_id);
    -- A work under an open legal hold, on itself, a student or an assignment
    -- of its rows, is neither counted nor removed.
    CONTINUE WHEN app.is_on_legal_hold('work', w.document_id) OR EXISTS (
      SELECT 1
        FROM (SELECT n.owner_id FROM collaboration.work_self_note n
               WHERE n.document_id = w.document_id AND n.institution_id = w.institution_id
              UNION SELECT s.viewer_id FROM collaboration.work_item_seen s
               WHERE s.document_id = w.document_id AND s.institution_id = w.institution_id
              UNION SELECT m.owner_id FROM collaboration.work_message m
               WHERE m.document_id = w.document_id AND m.institution_id = w.institution_id
              UNION SELECT t.owner_id FROM collaboration.teacher_note t
               WHERE t.document_id = w.document_id AND t.institution_id = w.institution_id
              UNION SELECT l.owner_id FROM collaboration.live_state l
               WHERE l.document_id = w.document_id AND l.institution_id = w.institution_id
              UNION SELECT r.owner_id FROM collaboration.revision_request r
               WHERE r.document_id = w.document_id AND r.institution_id = w.institution_id
              UNION SELECT c.owner_id FROM collaboration.teacher_working_criterion c
               WHERE c.document_id = w.document_id AND c.institution_id = w.institution_id
              UNION SELECT e.owner_id FROM collaboration.direct_edit_setting e
               WHERE e.document_id = w.document_id AND e.institution_id = w.institution_id
              UNION SELECT e.owner_id FROM collaboration.teacher_edit e
               WHERE e.document_id = w.document_id AND e.institution_id = w.institution_id
              UNION SELECT v.owner_id FROM collaboration.work_review v
               WHERE v.document_id = w.document_id AND v.institution_id = w.institution_id
              UNION SELECT r.owner_id FROM collaboration.work_rubric_level r
               WHERE r.document_id = w.document_id AND r.institution_id = w.institution_id
              UNION SELECT p.owner_id FROM collaboration.work_plan p
               WHERE p.document_id = w.document_id AND p.institution_id = w.institution_id
              UNION SELECT pv.owner_id FROM collaboration.work_plan_version pv
               WHERE pv.document_id = w.document_id AND pv.institution_id = w.institution_id
              UNION SELECT r.owner_id FROM collaboration.exercise_rubric_publication r
               WHERE r.document_id = w.document_id AND r.institution_id = w.institution_id
              UNION SELECT a.owner_id FROM collaboration.assessment_publication a
               WHERE a.document_id = w.document_id AND a.institution_id = w.institution_id
              UNION SELECT g.owner_id FROM collaboration.work_grade g
               WHERE g.document_id = w.document_id AND g.institution_id = w.institution_id
              UNION SELECT ob.owner_id FROM collaboration.assessment_objection ob
               WHERE ob.document_id = w.document_id AND ob.institution_id = w.institution_id
              UNION SELECT rp.owner_id FROM collaboration.teacher_reading_progress rp
               WHERE rp.document_id = w.document_id AND rp.institution_id = w.institution_id
              UNION SELECT pn.owner_id FROM collaboration.teacher_private_note pn
               WHERE pn.document_id = w.document_id AND pn.institution_id = w.institution_id
              UNION SELECT dq.owner_id FROM collaboration.teacher_defence_question dq
               WHERE dq.document_id = w.document_id AND dq.institution_id = w.institution_id
              UNION SELECT cd.owner_id FROM collaboration.work_conclusion_draft cd
               WHERE cd.document_id = w.document_id AND cd.institution_id = w.institution_id
              UNION SELECT cp.owner_id FROM collaboration.work_conclusion_publication cp
               WHERE cp.document_id = w.document_id AND cp.institution_id = w.institution_id
              UNION SELECT tn.owner_id FROM collaboration.teacher_text_note tn
               WHERE tn.document_id = w.document_id AND tn.institution_id = w.institution_id
              UNION SELECT ts.owner_id FROM collaboration.studio_exchange ts
               WHERE ts.document_id = w.document_id AND ts.institution_id = w.institution_id
              UNION SELECT ra.owner_id FROM collaboration.work_rubric_aid ra
               WHERE ra.document_id = w.document_id AND ra.institution_id = w.institution_id
              UNION SELECT ts.owner_id FROM collaboration.teacher_studio ts
               WHERE ts.document_id = w.document_id AND ts.institution_id = w.institution_id
              UNION SELECT sa.owner_id FROM collaboration.studio_assessment sa
               WHERE sa.document_id = w.document_id AND sa.institution_id = w.institution_id
              UNION SELECT vr.owner_id FROM collaboration.teacher_version_reading_progress vr
               WHERE vr.document_id = w.document_id AND vr.institution_id = w.institution_id
              UNION SELECT de.owner_id FROM collaboration.work_defence_event de
               WHERE de.document_id = w.document_id AND de.institution_id = w.institution_id
              UNION SELECT wp.owner_id FROM collaboration.work_prep_event wp
               WHERE wp.document_id = w.document_id AND wp.institution_id = w.institution_id
              UNION SELECT tm.owner_id FROM collaboration.two_mentor_event tm
               WHERE tm.document_id = w.document_id AND tm.institution_id = w.institution_id
              UNION SELECT rn.owner_id FROM collaboration.reading_note rn
               WHERE rn.document_id = w.document_id AND rn.institution_id = w.institution_id
              UNION SELECT wa.owner_id FROM collaboration.work_agreement wa
               WHERE wa.document_id = w.document_id AND wa.institution_id = w.institution_id
              UNION SELECT ss.owner_id FROM collaboration.student_studio ss
               WHERE ss.document_id = w.document_id AND ss.institution_id = w.institution_id
              UNION SELECT vc.owner_id FROM collaboration.voice_comment vc
               WHERE vc.document_id = w.document_id AND vc.institution_id = w.institution_id) o (student_id)
       WHERE app.is_on_legal_hold('student', o.student_id::text)
    ) OR EXISTS (
      SELECT 1
        FROM (SELECT m.assignment_id FROM collaboration.work_message m
               WHERE m.document_id = w.document_id AND m.institution_id = w.institution_id
              UNION SELECT t.assignment_id FROM collaboration.teacher_note t
               WHERE t.document_id = w.document_id AND t.institution_id = w.institution_id
              UNION SELECT l.assignment_id FROM collaboration.live_state l
               WHERE l.document_id = w.document_id AND l.institution_id = w.institution_id
              UNION SELECT r.assignment_id FROM collaboration.revision_request r
               WHERE r.document_id = w.document_id AND r.institution_id = w.institution_id
              UNION SELECT c.assignment_id FROM collaboration.teacher_working_criterion c
               WHERE c.document_id = w.document_id AND c.institution_id = w.institution_id
              UNION SELECT e.assignment_id FROM collaboration.direct_edit_setting e
               WHERE e.document_id = w.document_id AND e.institution_id = w.institution_id
              UNION SELECT e.assignment_id FROM collaboration.teacher_edit e
               WHERE e.document_id = w.document_id AND e.institution_id = w.institution_id
              UNION SELECT v.assignment_id FROM collaboration.work_review v
               WHERE v.document_id = w.document_id AND v.institution_id = w.institution_id
              UNION SELECT r.assignment_id FROM collaboration.work_rubric_level r
               WHERE r.document_id = w.document_id AND r.institution_id = w.institution_id
              UNION SELECT r.assignment_id FROM collaboration.exercise_rubric_publication r
               WHERE r.document_id = w.document_id AND r.institution_id = w.institution_id
              UNION SELECT p.assignment_id FROM collaboration.assessment_publication p
               WHERE p.document_id = w.document_id AND p.institution_id = w.institution_id
              UNION SELECT g.assignment_id FROM collaboration.work_grade g
               WHERE g.document_id = w.document_id AND g.institution_id = w.institution_id
              UNION SELECT ob.assignment_id FROM collaboration.assessment_objection ob
               WHERE ob.document_id = w.document_id AND ob.institution_id = w.institution_id
              UNION SELECT rp.assignment_id FROM collaboration.teacher_reading_progress rp
               WHERE rp.document_id = w.document_id AND rp.institution_id = w.institution_id
              UNION SELECT pn.assignment_id FROM collaboration.teacher_private_note pn
               WHERE pn.document_id = w.document_id AND pn.institution_id = w.institution_id
              UNION SELECT dq.assignment_id FROM collaboration.teacher_defence_question dq
               WHERE dq.document_id = w.document_id AND dq.institution_id = w.institution_id
              UNION SELECT cd.assignment_id FROM collaboration.work_conclusion_draft cd
               WHERE cd.document_id = w.document_id AND cd.institution_id = w.institution_id
              UNION SELECT cp.assignment_id FROM collaboration.work_conclusion_publication cp
               WHERE cp.document_id = w.document_id AND cp.institution_id = w.institution_id
              UNION SELECT tn.assignment_id FROM collaboration.teacher_text_note tn
               WHERE tn.document_id = w.document_id AND tn.institution_id = w.institution_id
              UNION SELECT ts.assignment_id FROM collaboration.studio_exchange ts
               WHERE ts.document_id = w.document_id AND ts.institution_id = w.institution_id
              UNION SELECT ra.assignment_id FROM collaboration.work_rubric_aid ra
               WHERE ra.document_id = w.document_id AND ra.institution_id = w.institution_id
              UNION SELECT ts.assignment_id FROM collaboration.teacher_studio ts
               WHERE ts.document_id = w.document_id AND ts.institution_id = w.institution_id
              UNION SELECT sa.assignment_id FROM collaboration.studio_assessment sa
               WHERE sa.document_id = w.document_id AND sa.institution_id = w.institution_id
              UNION SELECT vr.assignment_id FROM collaboration.teacher_version_reading_progress vr
               WHERE vr.document_id = w.document_id AND vr.institution_id = w.institution_id
              UNION SELECT de.assignment_id FROM collaboration.work_defence_event de
               WHERE de.document_id = w.document_id AND de.institution_id = w.institution_id
              UNION SELECT wp.assignment_id FROM collaboration.work_prep_event wp
               WHERE wp.document_id = w.document_id AND wp.institution_id = w.institution_id
              UNION SELECT tm.assignment_id FROM collaboration.two_mentor_event tm
               WHERE tm.document_id = w.document_id AND tm.institution_id = w.institution_id
              UNION SELECT rn.assignment_id FROM collaboration.reading_note rn
               WHERE rn.document_id = w.document_id AND rn.institution_id = w.institution_id
              UNION SELECT wa.assignment_id FROM collaboration.work_agreement wa
               WHERE wa.document_id = w.document_id AND wa.institution_id = w.institution_id
              UNION SELECT ss.assignment_id FROM collaboration.student_studio ss
               WHERE ss.document_id = w.document_id AND ss.institution_id = w.institution_id
              UNION SELECT vc.assignment_id FROM collaboration.voice_comment vc
               WHERE vc.document_id = w.document_id AND vc.institution_id = w.institution_id) a (assignment_id)
       WHERE app.is_on_legal_hold('assignment', a.assignment_id::text)
    );
    v_rows := v_rows
      + (SELECT count(*) FROM collaboration.work_self_note n
          WHERE n.document_id = w.document_id AND n.institution_id = w.institution_id)
      + (SELECT count(*) FROM collaboration.work_item_seen s
          WHERE s.document_id = w.document_id AND s.institution_id = w.institution_id)
      + (SELECT count(*) FROM collaboration.work_message m
          WHERE m.document_id = w.document_id AND m.institution_id = w.institution_id)
      + (SELECT count(*) FROM collaboration.teacher_note t
          WHERE t.document_id = w.document_id AND t.institution_id = w.institution_id)
      + (SELECT count(*) FROM collaboration.live_state l
          WHERE l.document_id = w.document_id AND l.institution_id = w.institution_id)
      + (SELECT count(*) FROM collaboration.revision_request r
          WHERE r.document_id = w.document_id AND r.institution_id = w.institution_id)
      + (SELECT count(*) FROM collaboration.revision_request_version rv
           JOIN collaboration.revision_request r ON r.id = rv.request_id AND r.institution_id = rv.institution_id
          WHERE r.document_id = w.document_id AND r.institution_id = w.institution_id)
      + (SELECT count(*) FROM collaboration.revision_response rs
           JOIN collaboration.revision_request r ON r.id = rs.request_id AND r.institution_id = rs.institution_id
          WHERE r.document_id = w.document_id AND r.institution_id = w.institution_id)
      + (SELECT count(*) FROM collaboration.teacher_working_criterion c
          WHERE c.document_id = w.document_id AND c.institution_id = w.institution_id)
      + (SELECT count(*) FROM collaboration.direct_edit_setting e
          WHERE e.document_id = w.document_id AND e.institution_id = w.institution_id)
      + (SELECT count(*) FROM collaboration.direct_edit_setting_change ec
          WHERE ec.document_id = w.document_id AND ec.institution_id = w.institution_id)
      + (SELECT count(*) FROM collaboration.teacher_edit e
          WHERE e.document_id = w.document_id AND e.institution_id = w.institution_id)
      + (SELECT count(*) FROM collaboration.work_review v
          WHERE v.document_id = w.document_id AND v.institution_id = w.institution_id)
      + (SELECT count(*) FROM collaboration.work_rubric_level r
          WHERE r.document_id = w.document_id AND r.institution_id = w.institution_id)
      + (SELECT count(*) FROM collaboration.work_plan p
          WHERE p.document_id = w.document_id AND p.institution_id = w.institution_id)
      + (SELECT count(*) FROM collaboration.work_plan_version pv
          WHERE pv.document_id = w.document_id AND pv.institution_id = w.institution_id)
      + (SELECT count(*) FROM collaboration.exercise_rubric_publication r
          WHERE r.document_id = w.document_id AND r.institution_id = w.institution_id)
      + (SELECT count(*) FROM collaboration.assessment_publication a
          WHERE a.document_id = w.document_id AND a.institution_id = w.institution_id)
      + (SELECT count(*) FROM collaboration.work_grade g
          WHERE g.document_id = w.document_id AND g.institution_id = w.institution_id)
      + (SELECT count(*) FROM collaboration.assessment_objection o
          WHERE o.document_id = w.document_id AND o.institution_id = w.institution_id)
      + (SELECT count(*) FROM collaboration.assessment_objection_answer oa
          WHERE oa.document_id = w.document_id AND oa.institution_id = w.institution_id)
      + (SELECT count(*) FROM collaboration.teacher_reading_progress rp
          WHERE rp.document_id = w.document_id AND rp.institution_id = w.institution_id)
      + (SELECT count(*) FROM collaboration.teacher_private_note pn
          WHERE pn.document_id = w.document_id AND pn.institution_id = w.institution_id)
      + (SELECT count(*) FROM collaboration.teacher_defence_question dq
          WHERE dq.document_id = w.document_id AND dq.institution_id = w.institution_id)
      + (SELECT count(*) FROM collaboration.work_conclusion_draft cd
          WHERE cd.document_id = w.document_id AND cd.institution_id = w.institution_id)
      + (SELECT count(*) FROM collaboration.work_conclusion_publication cp
          WHERE cp.document_id = w.document_id AND cp.institution_id = w.institution_id)
      + (SELECT count(*) FROM collaboration.teacher_text_note tn
          WHERE tn.document_id = w.document_id AND tn.institution_id = w.institution_id)
      + (SELECT count(*) FROM collaboration.studio_exchange ts
          WHERE ts.document_id = w.document_id AND ts.institution_id = w.institution_id)
      + (SELECT count(*) FROM collaboration.work_rubric_aid ra
          WHERE ra.document_id = w.document_id AND ra.institution_id = w.institution_id)
      + (SELECT count(*) FROM collaboration.teacher_studio ts
          WHERE ts.document_id = w.document_id AND ts.institution_id = w.institution_id)
      + (SELECT count(*) FROM collaboration.studio_assessment sa
          WHERE sa.document_id = w.document_id AND sa.institution_id = w.institution_id)
      + (SELECT count(*) FROM collaboration.teacher_version_reading_progress vr
          WHERE vr.document_id = w.document_id AND vr.institution_id = w.institution_id)
      + (SELECT count(*) FROM collaboration.work_defence_event de
          WHERE de.document_id = w.document_id AND de.institution_id = w.institution_id)
      + (SELECT count(*) FROM collaboration.work_prep_event wp
          WHERE wp.document_id = w.document_id AND wp.institution_id = w.institution_id)
      + (SELECT count(*) FROM collaboration.two_mentor_event tm
          WHERE tm.document_id = w.document_id AND tm.institution_id = w.institution_id)
      + (SELECT count(*) FROM collaboration.reading_note rn
          WHERE rn.document_id = w.document_id AND rn.institution_id = w.institution_id)
      + (SELECT count(*) FROM collaboration.work_agreement wa
          WHERE wa.document_id = w.document_id AND wa.institution_id = w.institution_id)
      + (SELECT count(*) FROM collaboration.student_studio ss
          WHERE ss.document_id = w.document_id AND ss.institution_id = w.institution_id)
      + (SELECT count(*) FROM collaboration.voice_comment vc
          WHERE vc.document_id = w.document_id AND vc.institution_id = w.institution_id);
    -- NF-S-PRODULJ-OBAV: the deadline requests of the work go with it (app.delete_deadline_requests,
    -- D-12): those of each student and assignment its rows carry, in its institution, unless that
    -- student still has a work in that assignment (then the requests belong to the live work).
    FOR q IN
      SELECT DISTINCT o.assignment_id, o.student_id
        FROM (
              SELECT m.assignment_id, m.owner_id FROM collaboration.work_message m
               WHERE m.document_id = w.document_id AND m.institution_id = w.institution_id
              UNION SELECT t.assignment_id, t.owner_id FROM collaboration.teacher_note t
               WHERE t.document_id = w.document_id AND t.institution_id = w.institution_id
              UNION SELECT l.assignment_id, l.owner_id FROM collaboration.live_state l
               WHERE l.document_id = w.document_id AND l.institution_id = w.institution_id
              UNION SELECT r.assignment_id, r.owner_id FROM collaboration.revision_request r
               WHERE r.document_id = w.document_id AND r.institution_id = w.institution_id
              UNION SELECT c.assignment_id, c.owner_id FROM collaboration.teacher_working_criterion c
               WHERE c.document_id = w.document_id AND c.institution_id = w.institution_id
              UNION SELECT e.assignment_id, e.owner_id FROM collaboration.direct_edit_setting e
               WHERE e.document_id = w.document_id AND e.institution_id = w.institution_id
              UNION SELECT e.assignment_id, e.owner_id FROM collaboration.teacher_edit e
               WHERE e.document_id = w.document_id AND e.institution_id = w.institution_id
              UNION SELECT v.assignment_id, v.owner_id FROM collaboration.work_review v
               WHERE v.document_id = w.document_id AND v.institution_id = w.institution_id
              UNION SELECT r.assignment_id, r.owner_id FROM collaboration.work_rubric_level r
               WHERE r.document_id = w.document_id AND r.institution_id = w.institution_id
              UNION SELECT r.assignment_id, r.owner_id FROM collaboration.exercise_rubric_publication r
               WHERE r.document_id = w.document_id AND r.institution_id = w.institution_id
              UNION SELECT p.assignment_id, p.owner_id FROM collaboration.assessment_publication p
               WHERE p.document_id = w.document_id AND p.institution_id = w.institution_id
              UNION SELECT g.assignment_id, g.owner_id FROM collaboration.work_grade g
               WHERE g.document_id = w.document_id AND g.institution_id = w.institution_id
              UNION SELECT ob.assignment_id, ob.owner_id FROM collaboration.assessment_objection ob
               WHERE ob.document_id = w.document_id AND ob.institution_id = w.institution_id
              UNION SELECT rp.assignment_id, rp.owner_id FROM collaboration.teacher_reading_progress rp
               WHERE rp.document_id = w.document_id AND rp.institution_id = w.institution_id
              UNION SELECT pn.assignment_id, pn.owner_id FROM collaboration.teacher_private_note pn
               WHERE pn.document_id = w.document_id AND pn.institution_id = w.institution_id
              UNION SELECT dq.assignment_id, dq.owner_id FROM collaboration.teacher_defence_question dq
               WHERE dq.document_id = w.document_id AND dq.institution_id = w.institution_id
              UNION SELECT cd.assignment_id, cd.owner_id FROM collaboration.work_conclusion_draft cd
               WHERE cd.document_id = w.document_id AND cd.institution_id = w.institution_id
              UNION SELECT cp.assignment_id, cp.owner_id FROM collaboration.work_conclusion_publication cp
               WHERE cp.document_id = w.document_id AND cp.institution_id = w.institution_id
              UNION SELECT tn.assignment_id, tn.owner_id FROM collaboration.teacher_text_note tn
               WHERE tn.document_id = w.document_id AND tn.institution_id = w.institution_id
              UNION SELECT ts.assignment_id, ts.owner_id FROM collaboration.studio_exchange ts
               WHERE ts.document_id = w.document_id AND ts.institution_id = w.institution_id
              UNION SELECT ra.assignment_id, ra.owner_id FROM collaboration.work_rubric_aid ra
               WHERE ra.document_id = w.document_id AND ra.institution_id = w.institution_id
              UNION SELECT ts.assignment_id, ts.owner_id FROM collaboration.teacher_studio ts
               WHERE ts.document_id = w.document_id AND ts.institution_id = w.institution_id
              UNION SELECT sa.assignment_id, sa.owner_id FROM collaboration.studio_assessment sa
               WHERE sa.document_id = w.document_id AND sa.institution_id = w.institution_id
              UNION SELECT vr.assignment_id, vr.owner_id FROM collaboration.teacher_version_reading_progress vr
               WHERE vr.document_id = w.document_id AND vr.institution_id = w.institution_id
              UNION SELECT de.assignment_id, de.owner_id FROM collaboration.work_defence_event de
               WHERE de.document_id = w.document_id AND de.institution_id = w.institution_id
              UNION SELECT wp.assignment_id, wp.owner_id FROM collaboration.work_prep_event wp
               WHERE wp.document_id = w.document_id AND wp.institution_id = w.institution_id
              UNION SELECT tm.assignment_id, tm.owner_id FROM collaboration.two_mentor_event tm
               WHERE tm.document_id = w.document_id AND tm.institution_id = w.institution_id
              UNION SELECT rn.assignment_id, rn.owner_id FROM collaboration.reading_note rn
               WHERE rn.document_id = w.document_id AND rn.institution_id = w.institution_id
              UNION SELECT wa.assignment_id, wa.owner_id FROM collaboration.work_agreement wa
               WHERE wa.document_id = w.document_id AND wa.institution_id = w.institution_id
              UNION SELECT ss.assignment_id, ss.owner_id FROM collaboration.student_studio ss
               WHERE ss.document_id = w.document_id AND ss.institution_id = w.institution_id
              UNION SELECT vc.assignment_id, vc.owner_id FROM collaboration.voice_comment vc
               WHERE vc.document_id = w.document_id AND vc.institution_id = w.institution_id) o (assignment_id, student_id)
        JOIN institution.assignment s ON s.id = o.assignment_id AND s.institution_id = w.institution_id
       WHERE NOT app.student_assignment_has_work(o.assignment_id, o.student_id)
    LOOP
      v_rows := v_rows
        + (SELECT count(*) FROM institution.deadline_request dr
            WHERE dr.assignment_id = q.assignment_id AND dr.student_id = q.student_id)
        + (SELECT count(*) FROM audit.deadline_request_event de
            WHERE de.assignment_id = q.assignment_id AND de.student_id = q.student_id);
      PERFORM app.delete_deadline_requests(q.assignment_id, q.student_id);
    END LOOP;
    PERFORM collaboration.delete_work_self_notes(w.document_id, w.institution_id);
    PERFORM collaboration.delete_work_items_seen(w.document_id, w.institution_id);
    PERFORM collaboration.delete_work_messages(w.document_id, w.institution_id);
    PERFORM collaboration.delete_teacher_notes(w.document_id, w.institution_id);
    PERFORM collaboration.delete_live_state(w.document_id, w.institution_id);
    PERFORM collaboration.delete_revision_requests(w.document_id, w.institution_id);
    PERFORM collaboration.delete_working_criteria(w.document_id, w.institution_id);
    PERFORM collaboration.delete_direct_edit(w.document_id, w.institution_id);
    PERFORM collaboration.delete_work_reviews(w.document_id, w.institution_id);
    PERFORM collaboration.delete_work_rubric_levels(w.document_id, w.institution_id);
    PERFORM collaboration.delete_work_plans(w.document_id, w.institution_id);
    PERFORM collaboration.delete_reading_progress(w.document_id, w.institution_id);
    PERFORM collaboration.delete_private_notes(w.document_id, w.institution_id);
    PERFORM collaboration.delete_defence_questions(w.document_id, w.institution_id);
    PERFORM collaboration.delete_text_notes(w.document_id, w.institution_id);
    PERFORM collaboration.delete_studio_exchange(w.document_id, w.institution_id);
    PERFORM collaboration.delete_work_rubric_aid(w.document_id, w.institution_id);
    PERFORM collaboration.delete_teacher_studio(w.document_id, w.institution_id);
    PERFORM collaboration.delete_version_reading_progress(w.document_id, w.institution_id);
    PERFORM collaboration.delete_work_defence(w.document_id, w.institution_id);
    PERFORM collaboration.delete_work_prep(w.document_id, w.institution_id);
    PERFORM collaboration.delete_two_mentors(w.document_id, w.institution_id);
    PERFORM collaboration.delete_reading_notes(w.document_id, w.institution_id);
    PERFORM collaboration.delete_work_agreements(w.document_id, w.institution_id);
    PERFORM collaboration.delete_student_studio(w.document_id, w.institution_id);
    PERFORM collaboration.delete_voice_comments(w.document_id, w.institution_id);
    PERFORM collaboration.delete_studio_assessments(w.document_id, w.institution_id);
    DELETE FROM collaboration.exercise_rubric_publication r
     WHERE r.document_id = w.document_id AND r.institution_id = w.institution_id;
    DELETE FROM collaboration.work_grade g
     WHERE g.document_id = w.document_id AND g.institution_id = w.institution_id;
    -- An answer names its objection and may name a publication; an objection names a
    -- publication: both go before the publications.
    DELETE FROM collaboration.assessment_objection_answer oa
     WHERE oa.document_id = w.document_id AND oa.institution_id = w.institution_id;
    DELETE FROM collaboration.assessment_objection o
     WHERE o.document_id = w.document_id AND o.institution_id = w.institution_id;
    DELETE FROM collaboration.assessment_publication a
     WHERE a.document_id = w.document_id AND a.institution_id = w.institution_id;
    DELETE FROM collaboration.work_conclusion_draft cd
     WHERE cd.document_id = w.document_id AND cd.institution_id = w.institution_id;
    -- A correction names the publication it replaces: the whole chain of the work goes at once.
    DELETE FROM collaboration.work_conclusion_publication cp
     WHERE cp.document_id = w.document_id AND cp.institution_id = w.institution_id;
  END LOOP;
  RETURN v_rows;
END
$$;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA collaboration FROM ductus_identity;

-- migrate:down
-- Forward only, as 20261226220000, whose retention sweep this one replaces: a
-- local database is made again with db:up instead.
DO $$
BEGIN
  RAISE EXCEPTION 'GLASOVNI-KOMENTAR-SRV (20261226250000) does not go down; recreate the local database';
END
$$;
