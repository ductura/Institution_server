-- migrate:up
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA collaboration, audit, app, institution TO ductus_identity;
GRANT CREATE ON SCHEMA app TO ductus_evidence;
GRANT USAGE ON SCHEMA evidence TO ductus_identity;
SET LOCAL ROLE ductus_evidence;
GRANT REFERENCES ON evidence.document_revision TO ductus_identity;
CREATE FUNCTION app.named_review_checkpoint(text, uuid, bigint)
RETURNS TABLE (content_hash text, body text) LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT c.content_hash, c.body FROM evidence.document_checkpoint c
  WHERE (c.document_id,c.institution_id,c.revision) = ($1,$2,$3)
$$;
REVOKE ALL ON FUNCTION app.named_review_checkpoint(text,uuid,bigint) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.named_review_checkpoint(text,uuid,bigint) TO ductus_identity;
SET LOCAL ROLE ductus_identity;

CREATE TABLE collaboration.named_review_share (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  institution_id uuid NOT NULL,
  document_id text NOT NULL,
  revision bigint NOT NULL CHECK (revision > 0),
  teacher_id uuid NOT NULL,
  owner_id uuid NOT NULL CHECK (owner_id <> teacher_id),
  request_key uuid NOT NULL,
  UNIQUE (owner_id, request_key),
  shared_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  revoked_at timestamptz,
  FOREIGN KEY (document_id,institution_id,revision)
    REFERENCES evidence.document_revision (document_id,institution_id,revision)
);
CREATE UNIQUE INDEX named_review_active_recipient
  ON collaboration.named_review_share (document_id,institution_id,teacher_id) WHERE revoked_at IS NULL;
CREATE INDEX named_review_revision ON collaboration.named_review_share (document_id,institution_id,revision);
ALTER TABLE collaboration.named_review_share ENABLE ROW LEVEL SECURITY;
ALTER TABLE collaboration.named_review_share FORCE ROW LEVEL SECURITY;
CREATE POLICY named_review_owner ON collaboration.named_review_share TO ductus_identity USING (true) WITH CHECK (true);
REVOKE ALL ON collaboration.named_review_share FROM PUBLIC, ductus_app;
ALTER TABLE collaboration.suggestion ADD COLUMN named_review_share_id uuid;
ALTER TABLE collaboration.comment_thread ADD COLUMN named_review_share_id uuid;

CREATE FUNCTION collaboration.named_review_recipient(p_institution_id uuid, p_assignment_id uuid,
  p_owner_id uuid, p_teacher_id uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1 FROM institution.assignment s
    JOIN institution.institution_role r ON r.institution_id = s.institution_id AND r.user_id = p_teacher_id
      AND r.role = 'teacher' AND institution.role_in_force(r)
    WHERE s.id = p_assignment_id AND s.institution_id = p_institution_id AND p_owner_id <> p_teacher_id
      AND ((institution.open_course_teacher(p_teacher_id, s.course_id)
              AND institution.user_course_work(p_teacher_id, s.id, p_owner_id))
           OR institution.user_group_work(p_teacher_id, s.id, p_owner_id)
           OR EXISTS (
             SELECT 1 FROM institution.mentorship m
              WHERE m.id = s.mentorship_id AND m.institution_id = s.institution_id AND m.ended_at IS NULL
                AND (m.mentor_id = p_teacher_id OR institution.live_substitute(m.id, p_teacher_id))))
  )
$$;

CREATE FUNCTION collaboration.named_review_owner(p_document_id text)
RETURNS TABLE (institution_id uuid, assignment_id uuid, owner_id uuid)
LANGUAGE plpgsql STABLE SET search_path = ''
AS $$
DECLARE
  actor record;
  scope record;
BEGIN
  SELECT * INTO actor FROM institution.require_actor();
  SELECT * INTO scope FROM collaboration.document_scope(p_document_id);
  IF scope.principal_id IS DISTINCT FROM actor.user_id
      OR collaboration.actor_role(scope.institution_id, scope.assignment_id, scope.principal_id)
          IS DISTINCT FROM 'student'
      OR app.team_document_team(scope.assignment_id, scope.principal_id) IS NOT NULL THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  RETURN QUERY SELECT scope.institution_id, scope.assignment_id, scope.principal_id;
END
$$;
CREATE FUNCTION collaboration.work_revision_share_recipients(text)
RETURNS TABLE (teacher_id uuid, given_name text, family_name text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT DISTINCT n.user_id, n.given_name, n.family_name
  FROM collaboration.named_review_owner($1) s
  JOIN identity.person_name n ON n.institution_id = s.institution_id
  WHERE collaboration.named_review_recipient(s.institution_id, s.assignment_id, s.owner_id, n.user_id)
  ORDER BY n.family_name, n.given_name, n.user_id
$$;
CREATE FUNCTION collaboration.work_revision_shares(text)
RETURNS TABLE (share_id uuid, revision bigint, teacher_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT g.id, g.revision, g.teacher_id
  FROM collaboration.named_review_owner($1) s
  JOIN collaboration.named_review_share g ON g.institution_id = s.institution_id AND g.owner_id = s.owner_id
   WHERE g.document_id = $1 AND g.revoked_at IS NULL ORDER BY g.shared_at, g.id
$$;
CREATE FUNCTION collaboration.share_work_revision(p_document_id text, p_revision bigint, p_teacher_id uuid, p_request_key uuid)
RETURNS TABLE (share_id uuid, revision bigint, teacher_id uuid)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE scope record;
BEGIN
  SELECT * INTO scope FROM collaboration.named_review_owner(p_document_id);
  IF NOT collaboration.named_review_recipient(scope.institution_id, scope.assignment_id, scope.owner_id, p_teacher_id) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  IF p_request_key IS NULL OR p_revision IS NULL OR p_revision <= 0 THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  -- Keep the key for the life of the grant, including after revocation.
  -- Serialize the intent before locking the recipient, even across documents.
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
    'collaboration.review_intent:' || scope.owner_id::text || ':' || p_request_key::text, 0));
  IF EXISTS (SELECT 1 FROM collaboration.named_review_share g
      WHERE g.owner_id = scope.owner_id AND g.request_key = p_request_key
        AND (g.revoked_at IS NOT NULL OR g.document_id <> p_document_id
          OR g.institution_id <> scope.institution_id OR g.teacher_id <> p_teacher_id OR g.revision <> p_revision)) THEN
    RAISE EXCEPTION 'share intent conflict' USING ERRCODE = 'ZD409';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM app.named_review_checkpoint(p_document_id, scope.institution_id, p_revision)) THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
    'collaboration.named_review:' || scope.institution_id::text || ':' || p_document_id || ':' || p_teacher_id::text, 0));
  IF EXISTS (SELECT 1 FROM app.work_reviewed_submission(p_document_id) s WHERE s.revision >= p_revision) THEN
    RAISE EXCEPTION 'revision already covered by submission' USING ERRCODE = 'ZD409';
  END IF;
  -- Recheck after the recipient lock. A superseded or revoked grant stays closed.
  RETURN QUERY SELECT g.id, g.revision, g.teacher_id
    FROM collaboration.named_review_share g
   WHERE g.owner_id = scope.owner_id AND g.request_key = p_request_key
     AND g.revoked_at IS NULL FOR UPDATE;
  IF FOUND THEN RETURN; END IF;
  IF EXISTS (SELECT 1 FROM collaboration.named_review_share g
              WHERE g.owner_id = scope.owner_id AND g.request_key = p_request_key)
     OR EXISTS (SELECT 1 FROM collaboration.named_review_share g
              WHERE g.document_id = p_document_id AND g.institution_id = scope.institution_id
                AND g.teacher_id = p_teacher_id AND g.revision = p_revision AND g.revoked_at IS NULL) THEN
    RAISE EXCEPTION 'share intent conflict' USING ERRCODE = 'ZD409';
  END IF;
  UPDATE collaboration.named_review_share g SET revoked_at = statement_timestamp()
   WHERE g.document_id = p_document_id AND g.institution_id = scope.institution_id
     AND g.teacher_id = p_teacher_id AND g.revoked_at IS NULL;
  PERFORM pg_catalog.pg_advisory_xact_lock_shared(pg_catalog.hashtextextended(
    'work_attachment_publication:' || scope.assignment_id::text, 0));
  RETURN QUERY INSERT INTO collaboration.named_review_share AS g
    (document_id, institution_id, revision, owner_id, teacher_id, request_key, shared_at)
  VALUES (p_document_id, scope.institution_id, p_revision, scope.owner_id, p_teacher_id, p_request_key, pg_catalog.clock_timestamp())
  RETURNING g.id, g.revision, g.teacher_id;
END
$$;

CREATE FUNCTION collaboration.revoke_work_revision_share(p_document_id text, p_share_id uuid)
RETURNS text LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE scope record;
BEGIN
  SELECT * INTO scope FROM collaboration.named_review_owner(p_document_id);
  UPDATE collaboration.named_review_share g SET revoked_at = coalesce(g.revoked_at, statement_timestamp())
   WHERE g.id = p_share_id AND (g.document_id,g.institution_id,g.owner_id)
     = (p_document_id,scope.institution_id,scope.owner_id);
  IF NOT FOUND THEN RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403'; END IF;
  RETURN 'revoked';
END
$$;
CREATE FUNCTION collaboration.named_review_discussion_visible(p_share_id uuid, p_actor_id uuid, p_role text)
RETURNS boolean LANGUAGE sql STABLE SET search_path = ''
AS $$
  SELECT p_share_id IS NULL OR p_role = 'student' OR EXISTS (
    SELECT 1 FROM collaboration.named_review_share g
     WHERE g.id = p_share_id AND g.teacher_id = p_actor_id AND g.revoked_at IS NULL)
$$;
CREATE FUNCTION collaboration.lock_named_review_discussion(p_share_id uuid, p_teacher_id uuid)
RETURNS boolean LANGUAGE plpgsql VOLATILE SET search_path = ''
AS $$
BEGIN
  IF p_share_id IS NULL THEN RETURN true; END IF;
  PERFORM 1 FROM collaboration.named_review_share g
   WHERE g.id = p_share_id AND g.teacher_id = p_teacher_id AND g.revoked_at IS NULL FOR SHARE;
  RETURN FOUND;
END
$$;
REVOKE ALL ON FUNCTION collaboration.named_review_recipient(uuid,uuid,uuid,uuid),
  collaboration.named_review_owner(text), collaboration.named_review_discussion_visible(uuid,uuid,text),
  collaboration.lock_named_review_discussion(uuid,uuid) FROM PUBLIC;

CREATE OR REPLACE FUNCTION collaboration.list_suggestions(p_document_id text)
RETURNS TABLE (
  suggestion_id uuid, anchor jsonb, text text, state text, is_own boolean, base_hash text,
  created_window timestamptz, decided_window timestamptz
)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  actor record;
  scope record;
BEGIN
  SELECT * INTO actor FROM institution.require_actor();
  SELECT * INTO scope FROM collaboration.document_scope(p_document_id);
  IF collaboration.actor_role(scope.institution_id, scope.assignment_id, scope.principal_id) IS NULL THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;
  RETURN QUERY
    SELECT s.id, s.anchor, s.text, s.state, s.author_id = actor.user_id, s.base_hash,
           date_bin('5 minutes', s.created_at, timestamptz '2000-01-01 00:00:00+00'),
           date_bin('5 minutes', s.decided_at, timestamptz '2000-01-01 00:00:00+00')
      FROM collaboration.suggestion s
     WHERE s.document_id = p_document_id AND s.institution_id = scope.institution_id
       AND collaboration.named_review_discussion_visible(s.named_review_share_id, actor.user_id,
         collaboration.actor_role(scope.institution_id,scope.assignment_id,scope.principal_id))
     ORDER BY s.seq;
END
$$;

CREATE OR REPLACE FUNCTION collaboration.list_comments(p_document_id text)
RETURNS TABLE (
  thread_id uuid, comment_id uuid, comment_position integer, author_role text, is_own boolean,
  body text, anchor jsonb, state text, created_window timestamptz, deleted_window timestamptz, revision bigint, kind text,
  confirmed boolean, also jsonb
)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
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
    SELECT t.id, c.id, c.position, c.author_role, c.author_id = actor.user_id, c.body,
           CASE WHEN c.position = 1 THEN t.anchor END, t.state,
           date_bin('5 minutes', c.created_at, timestamptz '2000-01-01 00:00:00+00'),
           date_bin('5 minutes', c.deleted_at, timestamptz '2000-01-01 00:00:00+00'),
           t.revision, c.kind, t.confirmed_at IS NOT NULL,
           CASE WHEN c.position = 1 THEN coalesce(
             (SELECT jsonb_agg(p.anchor ORDER BY p.position) FROM collaboration.comment_thread_place p
               WHERE p.thread_id = t.id AND p.institution_id = t.institution_id), '[]'::jsonb)
             ELSE '[]'::jsonb END
    FROM collaboration.comment_thread t
    JOIN collaboration.comment c ON c.thread_id = t.id AND c.institution_id = t.institution_id
    WHERE t.document_id = p_document_id AND t.institution_id = scope.institution_id
      AND collaboration.named_review_discussion_visible(t.named_review_share_id, actor.user_id,
        collaboration.actor_role(scope.institution_id,scope.assignment_id,scope.principal_id))
      AND c.published_at IS NOT NULL
    ORDER BY t.created_at, t.id, c.position;
END
$$;

CREATE OR REPLACE FUNCTION collaboration.list_comment_drafts(p_document_id text)
RETURNS TABLE (
  thread_id uuid, comment_id uuid, comment_position integer, body text, anchor jsonb, state text, created_window timestamptz, kind text
)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  actor record;
  scope record;
BEGIN
  SELECT * INTO actor FROM institution.require_actor();
  SELECT * INTO scope FROM collaboration.document_scope(p_document_id);
  IF collaboration.actor_role(scope.institution_id, scope.assignment_id, scope.principal_id) IS DISTINCT FROM 'teacher' THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  RETURN QUERY
    SELECT t.id, c.id, c.position, c.body, t.anchor, t.state,
           date_bin('5 minutes', c.created_at, timestamptz '2000-01-01 00:00:00+00'), c.kind
    FROM collaboration.comment_thread t
    JOIN collaboration.comment c ON c.thread_id = t.id AND c.institution_id = t.institution_id
    WHERE t.document_id = p_document_id AND t.institution_id = scope.institution_id
      AND collaboration.named_review_discussion_visible(t.named_review_share_id,actor.user_id,'teacher')
      AND c.published_at IS NULL AND c.author_id = actor.user_id
    ORDER BY t.created_at, t.id, c.position;
END
$$;

CREATE OR REPLACE FUNCTION collaboration.thread_for_actor(p_thread_id uuid, p_lock boolean, OUT thread_id uuid, OUT state text, OUT role text)
LANGUAGE plpgsql VOLATILE SET search_path = ''
AS $$
DECLARE
  actor record;
  t record;
BEGIN
  SELECT * INTO actor FROM institution.require_actor();
  SELECT * INTO t FROM collaboration.comment_thread c WHERE c.id = p_thread_id AND c.institution_id = actor.institution_id;
  role := collaboration.actor_role(t.institution_id, t.assignment_id, t.owner_id);
  IF t.id IS NULL OR role IS NULL OR NOT collaboration.named_review_discussion_visible(t.named_review_share_id,actor.user_id,role)
     OR (role = 'student' AND NOT EXISTS (
           SELECT 1 FROM collaboration.comment x WHERE x.thread_id = t.id AND x.published_at IS NOT NULL)) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  IF p_lock THEN
    SELECT c.state INTO t.state FROM collaboration.comment_thread c WHERE c.id = t.id FOR UPDATE;
  END IF;
  thread_id := t.id;
  state := t.state;
END
$$;

CREATE OR REPLACE FUNCTION collaboration.confirmation_thread(p_thread_id uuid, OUT thread_id uuid, OUT waiting boolean)
LANGUAGE plpgsql VOLATILE SET search_path = ''
AS $$
DECLARE
  actor record;
  t record;
  v_role text;
BEGIN
  SELECT * INTO actor FROM institution.require_actor();
  SELECT * INTO t FROM collaboration.comment_thread c WHERE c.id = p_thread_id AND c.institution_id = actor.institution_id;
  v_role := collaboration.actor_role(t.institution_id, t.assignment_id, t.owner_id);
  IF t.id IS NULL OR v_role IS NULL OR NOT collaboration.named_review_discussion_visible(t.named_review_share_id,actor.user_id,v_role)
     OR (v_role = 'student' AND NOT EXISTS (
           SELECT 1 FROM collaboration.comment x WHERE x.thread_id = t.id AND x.published_at IS NOT NULL)) THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;
  IF v_role <> 'teacher' THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  SELECT c.state, c.confirmed_at INTO t.state, t.confirmed_at
  FROM collaboration.comment_thread c WHERE c.id = t.id FOR UPDATE;
  thread_id := t.id;
  waiting := t.state = 'resolved' AND t.confirmed_at IS NULL AND EXISTS (
    SELECT 1 FROM collaboration.comment x
    WHERE x.thread_id = t.id AND x.position = 1 AND x.author_role = 'teacher'
      AND x.kind = 'must' AND x.published_at IS NOT NULL);
END
$$;

CREATE OR REPLACE FUNCTION app.read_replay_moments(p_document_id text)
RETURNS TABLE (kind text, thread_id uuid, comment_id uuid, attempt integer, revision bigint)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_actor record;
  v_scope record;
  v_role text;
  v_every boolean;
BEGIN
  SELECT * INTO v_actor FROM institution.require_actor();
  SELECT * INTO v_scope FROM collaboration.document_scope(p_document_id);
  v_role := collaboration.actor_role(v_scope.institution_id, v_scope.assignment_id, v_scope.principal_id);
  IF v_scope.institution_id IS NULL OR v_role IS NULL THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  IF v_role = 'teacher' THEN
    PERFORM audit.record_work_opening(v_scope.institution_id, p_document_id, v_scope.assignment_id,
                                      v_scope.principal_id, 'replay');
  END IF;
  RETURN QUERY
    WITH shown AS MATERIALIZED (
      SELECT t.id AS thread, c.id AS comment, t.revision AS written,
             date_bin('5 minutes', c.created_at, timestamptz '2000-01-01 00:00:00+00') AS at,
             row_number() OVER (ORDER BY t.created_at, t.id, c.position) AS place
        FROM collaboration.comment_thread t
        JOIN collaboration.comment c ON c.thread_id = t.id AND c.institution_id = t.institution_id
       WHERE t.document_id = p_document_id AND t.institution_id = v_scope.institution_id
         AND t.named_review_share_id IS NULL
         AND c.published_at IS NOT NULL AND c.deleted_at IS NULL)
    SELECT 'comment'::text, s.thread, s.comment, NULL::integer, r.revision
      FROM shown s
      JOIN app.replay_comment_revisions(p_document_id,
             (SELECT array_agg(w.written ORDER BY w.place) FROM shown w),
             (SELECT array_agg(w.at ORDER BY w.place) FROM shown w)) r ON r.place = s.place
     ORDER BY s.place;
  IF v_role = 'student' AND v_scope.principal_id = v_actor.user_id THEN
    v_every := true;
  ELSIF v_role = 'teacher'
    AND audit.reader_role(v_scope.institution_id, v_scope.assignment_id, v_scope.principal_id) IN ('teacher', 'mentor')
    AND EXISTS (
      SELECT 1 FROM institution.assignment s
       WHERE s.id = v_scope.assignment_id AND s.institution_id = v_scope.institution_id
         AND (EXISTS (SELECT 1 FROM institution.course_member m
                       WHERE m.course_id = s.course_id AND m.institution_id = s.institution_id
                         AND m.user_id = v_scope.principal_id AND m.role = 'student')
              OR EXISTS (SELECT 1 FROM institution.mentorship ms
                          WHERE ms.id = s.mentorship_id AND ms.institution_id = s.institution_id
                            AND ms.student_id = v_scope.principal_id))) THEN
    v_every := false;
  ELSE
    RETURN;
  END IF;
  RETURN QUERY
    SELECT 'statement'::text, NULL::uuid, NULL::uuid, d.attempt, d.revision
      FROM app.replay_declaration_marks(p_document_id, v_every) d
     ORDER BY d.attempt;
END
$$;

CREATE OR REPLACE FUNCTION app.read_replay_comment_states(p_document_id text)
RETURNS TABLE (thread_id uuid, change text, actor_role text, changed_window timestamptz, revision bigint)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_scope record;
  v_role text;
BEGIN
  PERFORM institution.require_actor();
  SELECT * INTO v_scope FROM collaboration.document_scope(p_document_id);
  v_role := collaboration.actor_role(v_scope.institution_id, v_scope.assignment_id, v_scope.principal_id);
  IF v_scope.institution_id IS NULL OR v_role IS NULL THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  IF v_role = 'teacher' THEN
    PERFORM audit.record_work_opening(v_scope.institution_id, p_document_id, v_scope.assignment_id,
                                      v_scope.principal_id, 'replay');
  END IF;
  RETURN QUERY
    WITH thread AS MATERIALIZED (
      SELECT t.id, t.institution_id, t.state, t.revision, t.created_at FROM collaboration.comment_thread t
       WHERE t.document_id = p_document_id AND t.institution_id = v_scope.institution_id
         AND t.named_review_share_id IS NULL
         AND EXISTS (SELECT 1 FROM collaboration.comment c
                      WHERE c.thread_id = t.id AND c.published_at IS NOT NULL AND c.deleted_at IS NULL)),
    shown AS MATERIALIZED (
      SELECT t.id AS thread, s.change, s.actor_role AS role, t.revision AS written,
             date_bin('5 minutes', s.changed_at, timestamptz '2000-01-01 00:00:00+00') AS at,
             row_number() OVER (ORDER BY t.created_at, t.id, s.position) AS place
        FROM thread t JOIN collaboration.comment_thread_state_change s
          ON s.thread_id = t.id AND s.institution_id = t.institution_id),
    -- Resolved before its first recorded change, or with none: a resolution whose time was not kept.
    unrecorded AS (
      SELECT t.id FROM thread t
       WHERE coalesce((SELECT s.change = 'reopened' FROM collaboration.comment_thread_state_change s
                        WHERE s.thread_id = t.id AND s.position = 1), t.state = 'resolved')),
    answer AS (
      SELECT u.id AS thread, 'resolved' AS change, NULL::text AS role, NULL::timestamptz AS at, NULL::bigint AS revision, 0::bigint AS place
        FROM unrecorded u
      UNION ALL
      SELECT s.thread, s.change, s.role, s.at, r.revision, s.place
        FROM shown s
        JOIN app.replay_comment_revisions(p_document_id,
               (SELECT array_agg(w.written ORDER BY w.place) FROM shown w),
               (SELECT array_agg(w.at ORDER BY w.place) FROM shown w)) r ON r.place = s.place)
    SELECT a.thread, a.change, a.role, a.at, a.revision
      FROM answer a JOIN thread t ON t.id = a.thread ORDER BY t.created_at, t.id, a.place;
END
$$;

CREATE OR REPLACE FUNCTION app.read_replay_suggestions(p_document_id text)
RETURNS TABLE (
  segment_hash text, suggestion_id uuid, author_role text, anchor jsonb,
  revision bigint, before_revision bigint
)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_scope record;
  v_role text;
  v_record record;
  v_hashes text[];
  v_head text;
  v_packages integer := 0;
BEGIN
  -- The session first, before the input: no session is ZD401 whatever is asked.
  PERFORM institution.require_actor();
  IF p_document_id IS NULL OR length(p_document_id) NOT BETWEEN 1 AND 256
     OR p_document_id ~ '[[:cntrl:]]' OR p_document_id <> pg_catalog.btrim(p_document_id) THEN
    RETURN;
  END IF;
  SELECT * INTO v_scope FROM collaboration.document_scope(p_document_id);
  v_role := collaboration.actor_role(v_scope.institution_id, v_scope.assignment_id, v_scope.principal_id);
  IF v_scope.institution_id IS NULL OR v_role IS NULL THEN
    RETURN;
  END IF;
  IF v_role = 'teacher' THEN
    PERFORM audit.record_work_opening(v_scope.institution_id, p_document_id, v_scope.assignment_id,
                                      v_scope.principal_id, 'replay');
  END IF;
  FOR v_record IN SELECT r.head_segment_hash, r.segment_hashes FROM app.process_summary_record(p_document_id) r LOOP
    v_packages := v_packages + 1;
    v_hashes := v_record.segment_hashes;
    v_head := v_record.head_segment_hash;
  END LOOP;
  IF v_packages <> 1 OR v_hashes IS NULL
     OR v_head IS DISTINCT FROM v_hashes[pg_catalog.cardinality(v_hashes)] THEN
    RETURN;
  END IF;
  RETURN QUERY
    SELECT m.segment_hash, a.suggestion_id, 'teacher'::text, s.anchor, m.revision, m.revision - 1
      FROM app.replay_segment_revisions(p_document_id, v_hashes) m
      JOIN collaboration.suggestion_application a
        ON a.document_id = p_document_id AND a.institution_id = v_scope.institution_id
       AND a.revision = m.revision
       AND a.base_hash = m.base_hash AND a.result_hash = m.result_hash
      JOIN collaboration.suggestion s
        ON s.id = a.suggestion_id AND s.institution_id = a.institution_id
       AND s.document_id = a.document_id AND s.state = 'accepted'
     WHERE collaboration.named_review_discussion_visible(s.named_review_share_id, app.current_user_id(), v_role)
     ORDER BY m.revision, a.suggestion_id;
END
$$;

CREATE OR REPLACE FUNCTION collaboration.suggestion_origin_ranges(p_document_id text, p_revision bigint)
RETURNS TABLE (suggestion_id uuid, node_id text, range_start integer, range_end integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  actor record;
  scope record;
  v_rev record;
BEGIN
  SELECT * INTO actor FROM institution.require_actor();
  SELECT * INTO scope FROM collaboration.document_scope(p_document_id);
  IF collaboration.actor_role(scope.institution_id, scope.assignment_id, scope.principal_id) IS NULL THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;
  IF p_revision IS NULL OR p_revision < 0 OR p_revision > 9007199254740991 THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  IF NOT app.suggestion_revision_signed(p_document_id, p_revision) THEN
    RETURN;
  END IF;
  SELECT * INTO v_rev FROM app.suggestion_revision_hashes(p_document_id, p_revision);
  RETURN QUERY
    SELECT a.suggestion_id, a.node_id, a.range_start, a.range_end
      FROM collaboration.suggestion_application a
      JOIN collaboration.suggestion s ON s.id = a.suggestion_id AND s.institution_id = a.institution_id
     WHERE a.document_id = p_document_id AND a.institution_id = scope.institution_id
       AND a.revision = p_revision AND s.state = 'accepted'
       AND a.result_hash = v_rev.result_hash AND a.base_hash = v_rev.base_hash
       AND (s.named_review_share_id IS NULL
            OR collaboration.actor_role(scope.institution_id,scope.assignment_id,scope.principal_id) = 'student')
     ORDER BY a.node_id, a.range_start, a.suggestion_id;
END
$$;

CREATE OR REPLACE FUNCTION collaboration.set_comment_thread_criterion(
  p_document_id text, p_thread_id uuid, p_rubric_version integer, p_criterion_id text)
RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  actor record;
  t collaboration.comment_thread%ROWTYPE;
  v_role text;
BEGIN
  SELECT * INTO actor FROM institution.require_actor();
  SELECT * INTO t FROM collaboration.comment_thread c
   WHERE c.id = p_thread_id AND c.institution_id = actor.institution_id AND c.document_id = p_document_id;
  v_role := collaboration.actor_role(t.institution_id, t.assignment_id, t.owner_id);
  -- A thread that is still a draft is seen by its author alone.
  IF t.id IS NULL OR v_role IS NULL OR NOT EXISTS (
       SELECT 1 FROM collaboration.comment x
        WHERE x.thread_id = t.id
          AND (x.published_at IS NOT NULL OR (v_role = 'teacher' AND x.author_id = actor.user_id))) THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;
  IF NOT collaboration.lock_named_review_discussion(t.named_review_share_id, actor.user_id) THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;
  IF v_role <> 'teacher' OR institution.assignment_rubric_role(t.assignment_id) IS DISTINCT FROM 'teacher' THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  IF num_nulls(p_rubric_version, p_criterion_id) = 1
     OR (p_criterion_id IS NOT NULL AND NOT EXISTS (
           SELECT 1 FROM collaboration.rubric_criterion_ids(t.assignment_id) r
            WHERE r.rubric_version = p_rubric_version AND r.criterion_id = p_criterion_id)) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  -- The row is locked, so a thread resolved meanwhile takes no link.
  SELECT * INTO t FROM collaboration.comment_thread c WHERE c.id = p_thread_id FOR UPDATE;
  IF t.id IS NULL OR t.state = 'resolved' OR NOT EXISTS (
       SELECT 1 FROM collaboration.comment x
        WHERE x.thread_id = t.id AND x.position = 1 AND x.author_role = 'teacher') THEN
    RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
  END IF;
  -- The same link again changes nothing.
  IF (t.rubric_version, t.criterion_id) IS DISTINCT FROM (p_rubric_version, p_criterion_id) THEN
    UPDATE collaboration.comment_thread c
       SET rubric_version = p_rubric_version, criterion_id = p_criterion_id, updated_at = now()
     WHERE c.id = t.id;
  END IF;
END
$$;

CREATE OR REPLACE FUNCTION collaboration.add_comment_thread_place(p_document_id text, p_thread_id uuid, p_anchor jsonb) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  actor record;
  t record;
  v_role text;
  v_last integer;
BEGIN
  SELECT * INTO actor FROM institution.require_actor();
  SELECT * INTO t FROM collaboration.comment_thread c
   WHERE c.id = p_thread_id AND c.institution_id = actor.institution_id AND c.document_id = p_document_id;
  v_role := collaboration.actor_role(t.institution_id, t.assignment_id, t.owner_id);
  IF t.id IS NULL OR v_role IS NULL
     OR (v_role = 'student' AND NOT EXISTS (
           SELECT 1 FROM collaboration.comment x WHERE x.thread_id = t.id AND x.published_at IS NOT NULL)) THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;
  IF NOT collaboration.lock_named_review_discussion(t.named_review_share_id, actor.user_id) THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;
  IF v_role <> 'teacher' THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  IF NOT coalesce(collaboration.is_text_anchor(p_anchor), false) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  -- The thread row is locked, so two places added at once get two positions.
  SELECT c.state, c.anchor INTO t.state, t.anchor
  FROM collaboration.comment_thread c WHERE c.id = t.id FOR UPDATE;
  IF t.state = 'resolved' OR t.anchor IS NULL OR t.anchor = p_anchor
     OR NOT EXISTS (
       SELECT 1 FROM collaboration.comment x
       WHERE x.thread_id = t.id AND x.position = 1 AND x.author_role = 'teacher' AND x.published_at IS NOT NULL)
     OR EXISTS (SELECT 1 FROM collaboration.comment_thread_place p WHERE p.thread_id = t.id AND p.anchor = p_anchor) THEN
    RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
  END IF;
  SELECT coalesce(max(p.position), 0) INTO v_last FROM collaboration.comment_thread_place p WHERE p.thread_id = t.id;
  IF v_last >= 20 THEN
    RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
  END IF;
  INSERT INTO collaboration.comment_thread_place (thread_id, institution_id, position, anchor, created_by)
  VALUES (t.id, actor.institution_id, v_last + 1, p_anchor, actor.user_id);
  UPDATE collaboration.comment_thread c SET updated_at = now() WHERE c.id = t.id;
END
$$;

CREATE OR REPLACE FUNCTION collaboration.take_work_request_key(
  p_action text, p_document_id text, p_request_key uuid, p_content jsonb
) RETURNS TABLE (outcome_id uuid, base_hash text)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_actor record;
  v_key record;
BEGIN
  SELECT * INTO v_actor FROM collaboration.work_request_relation(p_action, p_document_id);
  IF p_content IS NULL THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  SELECT * INTO v_key FROM institution.take_request_key(p_action, p_request_key,
    pg_catalog.jsonb_build_object('document', p_document_id, 'content', p_content));
  IF NOT v_key.replayed THEN
    RETURN QUERY SELECT NULL::uuid, NULL::text;
    RETURN;
  END IF;
  SELECT * INTO v_actor FROM collaboration.work_request_relation(p_action, p_document_id);
  IF p_action = 'collaboration.suggestions' THEN
    RETURN QUERY SELECT s.id, s.base_hash FROM collaboration.suggestion s
      WHERE s.id = v_key.outcome_id AND s.document_id = p_document_id AND s.author_id = v_actor.user_id
        AND collaboration.lock_named_review_discussion(s.named_review_share_id, v_actor.user_id);
  ELSE
    RETURN QUERY SELECT t.id, NULL::text FROM collaboration.comment_thread t
      WHERE t.id = v_key.outcome_id AND t.document_id = p_document_id AND t.created_by = v_actor.user_id
        AND collaboration.lock_named_review_discussion(t.named_review_share_id, v_actor.user_id);
  END IF;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
END
$$;

CREATE OR REPLACE FUNCTION collaboration.publish_comments(p_document_id text) RETURNS integer
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  actor record;
  scope record;
  v_count integer;
BEGIN
  SELECT * INTO actor FROM institution.require_actor();
  SELECT * INTO scope FROM collaboration.document_scope(p_document_id);
  IF collaboration.actor_role(scope.institution_id, scope.assignment_id, scope.principal_id) IS DISTINCT FROM 'teacher' THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('comment_draft:' || p_document_id || actor.user_id, 0));
  WITH published AS (
    UPDATE collaboration.comment c SET published_at = statement_timestamp()
     WHERE c.author_id = actor.user_id AND c.published_at IS NULL AND c.institution_id = scope.institution_id
       AND c.thread_id IN (SELECT t.id FROM collaboration.comment_thread t
                            WHERE t.document_id = p_document_id AND t.institution_id = scope.institution_id
                              AND collaboration.lock_named_review_discussion(t.named_review_share_id,actor.user_id))
    RETURNING c.thread_id, c.position
  ), reopened AS (
    UPDATE collaboration.comment_thread t SET state = 'open', updated_at = now()
     WHERE t.state = 'answered' AND t.id IN (SELECT p.thread_id FROM published p WHERE p.position > 1)
    RETURNING t.id
  )
  SELECT count(*) INTO v_count FROM published;
  IF v_count = 0 THEN
    RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
  END IF;
  RETURN v_count;
END
$$;

CREATE OR REPLACE FUNCTION collaboration.read_teacher_live_state(p_document_id text, p_known_hash text)
RETURNS TABLE (outcome text, content_hash text, body text, revision bigint, attempt integer)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  scope record;
  shown record;
  shared record;
  submitted boolean;
BEGIN
  PERFORM institution.require_actor();
  SELECT * INTO scope FROM collaboration.document_scope(p_document_id);
  IF collaboration.actor_role(scope.institution_id, scope.assignment_id, scope.principal_id) IS DISTINCT FROM 'teacher' THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  IF p_known_hash !~ '^[0-9a-f]{64}$' THEN RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422'; END IF;
  SELECT t.* INTO shown FROM app.work_reviewed_document_text(p_document_id) t;
  submitted := FOUND;
  SELECT g.revision,c.content_hash,c.body INTO shared
    FROM collaboration.named_review_share g
    CROSS JOIN LATERAL app.named_review_checkpoint(g.document_id,g.institution_id,g.revision) c
   WHERE g.document_id = p_document_id AND g.institution_id = scope.institution_id
     AND g.owner_id = scope.principal_id AND g.teacher_id = app.current_user_id()
     AND g.revoked_at IS NULL AND (NOT submitted OR g.revision > shown.revision);
  IF FOUND THEN
    PERFORM audit.record_work_opening(scope.institution_id,p_document_id,scope.assignment_id,scope.principal_id,'shared_text');
    RETURN QUERY SELECT 'shared'::text, shared.content_hash,
      CASE WHEN shared.content_hash = p_known_hash THEN NULL::text ELSE shared.body END, shared.revision,NULL::integer;
  ELSIF NOT submitted THEN
    RETURN QUERY SELECT 'empty'::text,NULL::text,NULL::text,NULL::bigint,NULL::integer;
  ELSIF shown.body IS NULL THEN
    RETURN QUERY SELECT 'unavailable'::text,NULL::text,NULL::text,NULL::bigint,NULL::integer;
  ELSE
    PERFORM audit.record_work_opening(scope.institution_id,p_document_id,scope.assignment_id,scope.principal_id,'submitted_text');
    RETURN QUERY SELECT 'submitted'::text, shown.content_hash,
      CASE WHEN shown.content_hash = p_known_hash THEN NULL::text ELSE shown.body END, shown.revision,shown.attempt;
  END IF;
END
$$;

CREATE FUNCTION collaboration.create_shared_suggestion(
  p_document_id text,p_revision bigint,p_anchor jsonb,p_text text,p_base_hash text
) RETURNS uuid LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  actor record;
  scope record;
  shown record;
  share_id uuid;
  result uuid;
BEGIN
  SELECT * INTO actor FROM institution.require_actor();
  SELECT * INTO scope FROM collaboration.document_scope(p_document_id);
  IF collaboration.actor_role(scope.institution_id,scope.assignment_id,scope.principal_id) IS DISTINCT FROM 'teacher' THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  IF NOT coalesce(collaboration.is_text_anchor(p_anchor),false)
     OR NOT coalesce(collaboration.is_suggestion_text(p_text),false)
     OR p_text = p_anchor->>'quote' OR coalesce(p_base_hash !~ '^[0-9a-f]{64}$',true) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  IF app.document_submitted(p_document_id) THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = 'ZD409'; END IF;
  SELECT g.id INTO share_id FROM collaboration.named_review_share g
   WHERE g.document_id = p_document_id AND g.institution_id = scope.institution_id
     AND g.teacher_id = actor.user_id AND g.owner_id = scope.principal_id
     AND g.revision = p_revision AND g.revoked_at IS NULL FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409'; END IF;
  SELECT * INTO shown FROM collaboration.read_teacher_live_state(p_document_id,p_base_hash);
  IF shown.outcome IS DISTINCT FROM 'shared' OR shown.revision IS DISTINCT FROM p_revision
     OR shown.content_hash IS DISTINCT FROM p_base_hash THEN
    RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM collaboration.range_hash_at(p_document_id,scope.institution_id,p_anchor,p_revision) r
                 WHERE r.range_hash IS NOT NULL) THEN
    RAISE EXCEPTION 'invalid anchor' USING ERRCODE = 'ZD422';
  END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('collaboration.suggestion:'||scope.institution_id::text||':'||p_document_id,0));
  IF (SELECT count(*) FROM collaboration.suggestion s
       WHERE s.document_id = p_document_id AND s.institution_id = scope.institution_id)
       >= collaboration.suggestion_max() THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = 'ZD409';
  END IF;
  INSERT INTO collaboration.suggestion (institution_id,assignment_id,owner_id,author_id,document_id,anchor,text,base_hash,named_review_share_id)
  VALUES (scope.institution_id,scope.assignment_id,scope.principal_id,actor.user_id,p_document_id,p_anchor,p_text,p_base_hash,share_id)
  RETURNING id INTO result;
  RETURN result;
END
$$;
CREATE FUNCTION collaboration.create_shared_suggestion_comment(
  p_document_id text,p_body text,p_anchor jsonb,p_revision bigint,p_suggestion text,p_base_hash text,p_kind text
) RETURNS uuid LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  s collaboration.suggestion%ROWTYPE;
  v_suggestion uuid;
  v_thread uuid;
BEGIN
  IF NOT coalesce(collaboration.is_comment_body(p_body),false) OR
     (p_kind IS NOT NULL AND p_kind NOT IN ('must','sugg','q','praise')) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  v_suggestion := collaboration.create_shared_suggestion(p_document_id,p_revision,p_anchor,p_suggestion,p_base_hash);
  SELECT * INTO s FROM collaboration.suggestion WHERE id = v_suggestion;
  INSERT INTO collaboration.comment_thread
    (institution_id,document_id,assignment_id,owner_id,anchor,state,created_by,revision,named_review_share_id)
  VALUES (s.institution_id,s.document_id,s.assignment_id,s.owner_id,s.anchor,'open',s.author_id,p_revision,s.named_review_share_id)
  RETURNING id INTO v_thread;
  INSERT INTO collaboration.comment (thread_id,institution_id,position,author_id,author_role,body,kind)
  VALUES (v_thread,s.institution_id,1,s.author_id,'teacher',p_body,p_kind);
  UPDATE collaboration.suggestion SET thread_id = v_thread WHERE id = v_suggestion;
  RETURN v_thread;
END
$$;
REVOKE ALL ON FUNCTION collaboration.work_revision_share_recipients(text), collaboration.work_revision_shares(text),
  collaboration.share_work_revision(text,bigint,uuid,uuid), collaboration.revoke_work_revision_share(text,uuid),
  collaboration.create_shared_suggestion(text,bigint,jsonb,text,text),
  collaboration.create_shared_suggestion_comment(text,text,jsonb,bigint,text,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION collaboration.work_revision_share_recipients(text), collaboration.work_revision_shares(text),
  collaboration.share_work_revision(text,bigint,uuid,uuid), collaboration.revoke_work_revision_share(text,uuid),
  collaboration.create_shared_suggestion(text,bigint,jsonb,text,text),
  collaboration.create_shared_suggestion_comment(text,text,jsonb,bigint,text,text,text) TO ductus_app;

CREATE OR REPLACE FUNCTION institution.reviewed_work_image(p_assignment uuid,p_principals uuid[],p_image uuid)
RETURNS timestamptz LANGUAGE sql STABLE SET search_path = ''
AS $$
  SELECT greatest(app.submitted_picture_cutoff(p_assignment,p_principals,p_image), (
      SELECT max(s.shared_at) FROM app.current_actor() a
      JOIN collaboration.milestone_version m ON m.institution_id = a.institution_id
      JOIN collaboration.milestone_version_share s ON s.institution_id = m.institution_id AND s.version_id = m.version_id
      WHERE m.assignment_id = p_assignment AND m.owner_id = ANY(p_principals)
        AND collaboration.actor_role(m.institution_id,m.assignment_id,m.owner_id) = 'teacher'
        AND CASE WHEN strpos(m.content,p_image::text) > 0 AND pg_catalog.pg_input_is_valid(m.content,'jsonb')
                 THEN jsonb_path_exists(m.content::jsonb,
                   'strict $.** ? (@.type == "image" && @.attachmentId == $id)',
                   jsonb_build_object('id',p_image::text),true)
                 ELSE false END), (
      SELECT max(g.shared_at) FROM app.current_actor() a
      JOIN collaboration.named_review_share g ON g.institution_id = a.institution_id AND g.teacher_id = a.user_id
      JOIN institution.work_attachment w ON w.id = p_image AND w.institution_id = g.institution_id
        AND w.assignment_id = p_assignment AND w.student_id = g.owner_id
      CROSS JOIN LATERAL collaboration.document_scope(g.document_id) scope
      CROSS JOIN LATERAL app.named_review_checkpoint(g.document_id,g.institution_id,g.revision) c
      WHERE g.revoked_at IS NULL AND g.owner_id = ANY(p_principals)
        AND scope.institution_id = g.institution_id AND scope.assignment_id = p_assignment
        AND scope.principal_id = g.owner_id
        AND collaboration.actor_role(scope.institution_id,scope.assignment_id,scope.principal_id) = 'teacher'
        AND CASE WHEN strpos(c.body,p_image::text) > 0 AND pg_catalog.pg_input_is_valid(c.body,'jsonb')
                 THEN jsonb_path_exists(c.body::jsonb,
                   'strict $.** ? (@.type == "image" && @.attachmentId == $id && @.attachmentSha256 == $hash)',
                   jsonb_build_object('id',p_image::text,'hash',w.sha256),true)
                 ELSE false END))
$$;

-- Preserve the existing class-18 export without exposing internal grant identifiers.
SET LOCAL ROLE ductus_identity;
DO $patch$
DECLARE
  target constant regprocedure := 'app.institution_exit_sources()'::regprocedure;
  definition text := pg_catalog.pg_get_functiondef(target);
  source text;
  original text;
  replacement text;
BEGIN
  FOREACH source IN ARRAY ARRAY['collaboration.comment_thread', 'collaboration.suggestion']
  LOOP
    original := pg_catalog.format('(%L, 18, %L::text[])', source, '{}');
    replacement := pg_catalog.format('(%L, 18, %L::text[])', source, '{named_review_share_id}');
    IF pg_catalog.cardinality(pg_catalog.string_to_array(definition, original)) IS DISTINCT FROM 2 THEN
      RAISE EXCEPTION 'unexpected export definition for %', source;
    END IF;
    definition := pg_catalog.replace(definition, original, replacement);
  END LOOP;
  EXECUTE definition;
END
$patch$;
SET LOCAL ROLE ductus_evidence;
REVOKE REFERENCES ON evidence.document_revision FROM ductus_identity;
SET LOCAL ROLE ductus_migrator;
REVOKE USAGE ON SCHEMA evidence FROM ductus_identity;
REVOKE CREATE ON SCHEMA collaboration, audit, app, institution FROM ductus_identity;
REVOKE CREATE ON SCHEMA app FROM ductus_evidence;

-- The replacement allows one additional surface and preserves all previous
-- values. Validate before committing so the widened definition is checked.
-- Take the exclusive audit-table lock after the other migration work and
-- abort instead of waiting indefinitely behind existing activity.
SET LOCAL ROLE ductus_identity;
SET LOCAL lock_timeout = 10000;
-- squawk-ignore ban-drop-constraint
ALTER TABLE audit.access_log DROP CONSTRAINT access_log_surface_check;
ALTER TABLE audit.access_log ADD CONSTRAINT access_log_surface_check
  CHECK (surface IN ('live_view','process_summary','fast_path','replay','submitted_text','declaration','shared_text')) NOT VALID;
-- squawk-ignore constraint-missing-not-valid
ALTER TABLE audit.access_log VALIDATE CONSTRAINT access_log_surface_check;
SET LOCAL ROLE ductus_migrator;
-- migrate:down
SET LOCAL ROLE ductus_identity;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM collaboration.named_review_share)
     OR EXISTS (SELECT 1 FROM collaboration.suggestion WHERE named_review_share_id IS NOT NULL)
     OR EXISTS (SELECT 1 FROM collaboration.comment_thread WHERE named_review_share_id IS NOT NULL) THEN
    RAISE EXCEPTION 'cannot discard named-review access controls from saved data';
  END IF;
END
$$;
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA collaboration,app,institution TO ductus_identity;
SET LOCAL ROLE ductus_identity;
DO $patch$
DECLARE
  target constant regprocedure := 'app.institution_exit_sources()'::regprocedure;
  definition text := pg_catalog.pg_get_functiondef(target);
  source text;
  original text;
  replacement text;
BEGIN
  FOREACH source IN ARRAY ARRAY['collaboration.comment_thread', 'collaboration.suggestion']
  LOOP
    original := pg_catalog.format('(%L, 18, %L::text[])', source, '{named_review_share_id}');
    replacement := pg_catalog.format('(%L, 18, %L::text[])', source, '{}');
    IF pg_catalog.cardinality(pg_catalog.string_to_array(definition, original)) IS DISTINCT FROM 2 THEN
      RAISE EXCEPTION 'unexpected export definition for %', source;
    END IF;
    definition := pg_catalog.replace(definition, original, replacement);
  END LOOP;
  EXECUTE definition;
END
$patch$;
CREATE OR REPLACE FUNCTION collaboration.list_suggestions(p_document_id text)
RETURNS TABLE (
  suggestion_id uuid, anchor jsonb, text text, state text, is_own boolean, base_hash text,
  created_window timestamptz, decided_window timestamptz
)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  actor record;
  scope record;
BEGIN
  SELECT * INTO actor FROM institution.require_actor();
  SELECT * INTO scope FROM collaboration.document_scope(p_document_id);
  IF collaboration.actor_role(scope.institution_id, scope.assignment_id, scope.principal_id) IS NULL THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;
  RETURN QUERY
    SELECT s.id, s.anchor, s.text, s.state, s.author_id = actor.user_id, s.base_hash,
           date_bin('5 minutes', s.created_at, timestamptz '2000-01-01 00:00:00+00'),
           date_bin('5 minutes', s.decided_at, timestamptz '2000-01-01 00:00:00+00')
      FROM collaboration.suggestion s
     WHERE s.document_id = p_document_id AND s.institution_id = scope.institution_id
     ORDER BY s.seq;
END
$$;

CREATE OR REPLACE FUNCTION collaboration.list_comments(p_document_id text)
RETURNS TABLE (
  thread_id uuid, comment_id uuid, comment_position integer, author_role text, is_own boolean,
  body text, anchor jsonb, state text, created_window timestamptz, deleted_window timestamptz, revision bigint, kind text,
  confirmed boolean, also jsonb
)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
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
    SELECT t.id, c.id, c.position, c.author_role, c.author_id = actor.user_id, c.body,
           CASE WHEN c.position = 1 THEN t.anchor END, t.state,
           date_bin('5 minutes', c.created_at, timestamptz '2000-01-01 00:00:00+00'),
           date_bin('5 minutes', c.deleted_at, timestamptz '2000-01-01 00:00:00+00'),
           t.revision, c.kind, t.confirmed_at IS NOT NULL,
           CASE WHEN c.position = 1 THEN coalesce(
             (SELECT jsonb_agg(p.anchor ORDER BY p.position) FROM collaboration.comment_thread_place p
               WHERE p.thread_id = t.id AND p.institution_id = t.institution_id), '[]'::jsonb)
             ELSE '[]'::jsonb END
    FROM collaboration.comment_thread t
    JOIN collaboration.comment c ON c.thread_id = t.id AND c.institution_id = t.institution_id
    WHERE t.document_id = p_document_id AND t.institution_id = scope.institution_id
      AND c.published_at IS NOT NULL
    ORDER BY t.created_at, t.id, c.position;
END
$$;

CREATE OR REPLACE FUNCTION collaboration.list_comment_drafts(p_document_id text)
RETURNS TABLE (
  thread_id uuid, comment_id uuid, comment_position integer, body text, anchor jsonb, state text, created_window timestamptz, kind text
)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  actor record;
  scope record;
BEGIN
  SELECT * INTO actor FROM institution.require_actor();
  SELECT * INTO scope FROM collaboration.document_scope(p_document_id);
  IF collaboration.actor_role(scope.institution_id, scope.assignment_id, scope.principal_id) IS DISTINCT FROM 'teacher' THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  RETURN QUERY
    SELECT t.id, c.id, c.position, c.body, t.anchor, t.state,
           date_bin('5 minutes', c.created_at, timestamptz '2000-01-01 00:00:00+00'), c.kind
    FROM collaboration.comment_thread t
    JOIN collaboration.comment c ON c.thread_id = t.id AND c.institution_id = t.institution_id
    WHERE t.document_id = p_document_id AND t.institution_id = scope.institution_id
      AND c.published_at IS NULL AND c.author_id = actor.user_id
    ORDER BY t.created_at, t.id, c.position;
END
$$;

CREATE OR REPLACE FUNCTION collaboration.thread_for_actor(p_thread_id uuid, p_lock boolean, OUT thread_id uuid, OUT state text, OUT role text)
LANGUAGE plpgsql VOLATILE SET search_path = ''
AS $$
DECLARE
  actor record;
  t record;
BEGIN
  SELECT * INTO actor FROM institution.require_actor();
  SELECT * INTO t FROM collaboration.comment_thread c WHERE c.id = p_thread_id AND c.institution_id = actor.institution_id;
  role := collaboration.actor_role(t.institution_id, t.assignment_id, t.owner_id);
  IF t.id IS NULL OR role IS NULL
     OR (role = 'student' AND NOT EXISTS (
           SELECT 1 FROM collaboration.comment x WHERE x.thread_id = t.id AND x.published_at IS NOT NULL)) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  IF p_lock THEN
    SELECT c.state INTO t.state FROM collaboration.comment_thread c WHERE c.id = t.id FOR UPDATE;
  END IF;
  thread_id := t.id;
  state := t.state;
END
$$;

CREATE OR REPLACE FUNCTION collaboration.confirmation_thread(p_thread_id uuid, OUT thread_id uuid, OUT waiting boolean)
LANGUAGE plpgsql VOLATILE SET search_path = ''
AS $$
DECLARE
  actor record;
  t record;
  v_role text;
BEGIN
  SELECT * INTO actor FROM institution.require_actor();
  SELECT * INTO t FROM collaboration.comment_thread c WHERE c.id = p_thread_id AND c.institution_id = actor.institution_id;
  v_role := collaboration.actor_role(t.institution_id, t.assignment_id, t.owner_id);
  IF t.id IS NULL OR v_role IS NULL
     OR (v_role = 'student' AND NOT EXISTS (
           SELECT 1 FROM collaboration.comment x WHERE x.thread_id = t.id AND x.published_at IS NOT NULL)) THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;
  IF v_role <> 'teacher' THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  SELECT c.state, c.confirmed_at INTO t.state, t.confirmed_at
  FROM collaboration.comment_thread c WHERE c.id = t.id FOR UPDATE;
  thread_id := t.id;
  waiting := t.state = 'resolved' AND t.confirmed_at IS NULL AND EXISTS (
    SELECT 1 FROM collaboration.comment x
    WHERE x.thread_id = t.id AND x.position = 1 AND x.author_role = 'teacher'
      AND x.kind = 'must' AND x.published_at IS NOT NULL);
END
$$;

CREATE OR REPLACE FUNCTION app.read_replay_moments(p_document_id text)
RETURNS TABLE (kind text, thread_id uuid, comment_id uuid, attempt integer, revision bigint)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_actor record;
  v_scope record;
  v_role text;
  v_every boolean;
BEGIN
  SELECT * INTO v_actor FROM institution.require_actor();
  SELECT * INTO v_scope FROM collaboration.document_scope(p_document_id);
  v_role := collaboration.actor_role(v_scope.institution_id, v_scope.assignment_id, v_scope.principal_id);
  IF v_scope.institution_id IS NULL OR v_role IS NULL THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  IF v_role = 'teacher' THEN
    PERFORM audit.record_work_opening(v_scope.institution_id, p_document_id, v_scope.assignment_id,
                                      v_scope.principal_id, 'replay');
  END IF;
  RETURN QUERY
    WITH shown AS MATERIALIZED (
      SELECT t.id AS thread, c.id AS comment, t.revision AS written,
             date_bin('5 minutes', c.created_at, timestamptz '2000-01-01 00:00:00+00') AS at,
             row_number() OVER (ORDER BY t.created_at, t.id, c.position) AS place
        FROM collaboration.comment_thread t
        JOIN collaboration.comment c ON c.thread_id = t.id AND c.institution_id = t.institution_id
       WHERE t.document_id = p_document_id AND t.institution_id = v_scope.institution_id
         AND c.published_at IS NOT NULL AND c.deleted_at IS NULL)
    SELECT 'comment'::text, s.thread, s.comment, NULL::integer, r.revision
      FROM shown s
      JOIN app.replay_comment_revisions(p_document_id,
             (SELECT array_agg(w.written ORDER BY w.place) FROM shown w),
             (SELECT array_agg(w.at ORDER BY w.place) FROM shown w)) r ON r.place = s.place
     ORDER BY s.place;
  IF v_role = 'student' AND v_scope.principal_id = v_actor.user_id THEN
    v_every := true;
  ELSIF v_role = 'teacher'
    AND audit.reader_role(v_scope.institution_id, v_scope.assignment_id, v_scope.principal_id) IN ('teacher', 'mentor')
    AND EXISTS (
      SELECT 1 FROM institution.assignment s
       WHERE s.id = v_scope.assignment_id AND s.institution_id = v_scope.institution_id
         AND (EXISTS (SELECT 1 FROM institution.course_member m
                       WHERE m.course_id = s.course_id AND m.institution_id = s.institution_id
                         AND m.user_id = v_scope.principal_id AND m.role = 'student')
              OR EXISTS (SELECT 1 FROM institution.mentorship ms
                          WHERE ms.id = s.mentorship_id AND ms.institution_id = s.institution_id
                            AND ms.student_id = v_scope.principal_id))) THEN
    v_every := false;
  ELSE
    RETURN;
  END IF;
  RETURN QUERY
    SELECT 'statement'::text, NULL::uuid, NULL::uuid, d.attempt, d.revision
      FROM app.replay_declaration_marks(p_document_id, v_every) d
     ORDER BY d.attempt;
END
$$;

CREATE OR REPLACE FUNCTION app.read_replay_comment_states(p_document_id text)
RETURNS TABLE (thread_id uuid, change text, actor_role text, changed_window timestamptz, revision bigint)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_scope record;
  v_role text;
BEGIN
  PERFORM institution.require_actor();
  SELECT * INTO v_scope FROM collaboration.document_scope(p_document_id);
  v_role := collaboration.actor_role(v_scope.institution_id, v_scope.assignment_id, v_scope.principal_id);
  IF v_scope.institution_id IS NULL OR v_role IS NULL THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  IF v_role = 'teacher' THEN
    PERFORM audit.record_work_opening(v_scope.institution_id, p_document_id, v_scope.assignment_id,
                                      v_scope.principal_id, 'replay');
  END IF;
  RETURN QUERY
    WITH thread AS MATERIALIZED (
      SELECT t.id, t.institution_id, t.state, t.revision, t.created_at FROM collaboration.comment_thread t
       WHERE t.document_id = p_document_id AND t.institution_id = v_scope.institution_id
         AND EXISTS (SELECT 1 FROM collaboration.comment c
                      WHERE c.thread_id = t.id AND c.published_at IS NOT NULL AND c.deleted_at IS NULL)),
    shown AS MATERIALIZED (
      SELECT t.id AS thread, s.change, s.actor_role AS role, t.revision AS written,
             date_bin('5 minutes', s.changed_at, timestamptz '2000-01-01 00:00:00+00') AS at,
             row_number() OVER (ORDER BY t.created_at, t.id, s.position) AS place
        FROM thread t JOIN collaboration.comment_thread_state_change s
          ON s.thread_id = t.id AND s.institution_id = t.institution_id),
    -- Resolved before its first recorded change, or with none: a resolution whose time was not kept.
    unrecorded AS (
      SELECT t.id FROM thread t
       WHERE coalesce((SELECT s.change = 'reopened' FROM collaboration.comment_thread_state_change s
                        WHERE s.thread_id = t.id AND s.position = 1), t.state = 'resolved')),
    answer AS (
      SELECT u.id AS thread, 'resolved' AS change, NULL::text AS role, NULL::timestamptz AS at, NULL::bigint AS revision, 0::bigint AS place
        FROM unrecorded u
      UNION ALL
      SELECT s.thread, s.change, s.role, s.at, r.revision, s.place
        FROM shown s
        JOIN app.replay_comment_revisions(p_document_id,
               (SELECT array_agg(w.written ORDER BY w.place) FROM shown w),
               (SELECT array_agg(w.at ORDER BY w.place) FROM shown w)) r ON r.place = s.place)
    SELECT a.thread, a.change, a.role, a.at, a.revision
      FROM answer a JOIN thread t ON t.id = a.thread ORDER BY t.created_at, t.id, a.place;
END
$$;

CREATE OR REPLACE FUNCTION app.read_replay_suggestions(p_document_id text)
RETURNS TABLE (
  segment_hash text, suggestion_id uuid, author_role text, anchor jsonb,
  revision bigint, before_revision bigint
)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_scope record;
  v_role text;
  v_record record;
  v_hashes text[];
  v_head text;
  v_packages integer := 0;
BEGIN
  -- The session first, before the input: no session is ZD401 whatever is asked.
  PERFORM institution.require_actor();
  IF p_document_id IS NULL OR length(p_document_id) NOT BETWEEN 1 AND 256
     OR p_document_id ~ '[[:cntrl:]]' OR p_document_id <> pg_catalog.btrim(p_document_id) THEN
    RETURN;
  END IF;
  SELECT * INTO v_scope FROM collaboration.document_scope(p_document_id);
  v_role := collaboration.actor_role(v_scope.institution_id, v_scope.assignment_id, v_scope.principal_id);
  IF v_scope.institution_id IS NULL OR v_role IS NULL THEN
    RETURN;
  END IF;
  IF v_role = 'teacher' THEN
    PERFORM audit.record_work_opening(v_scope.institution_id, p_document_id, v_scope.assignment_id,
                                      v_scope.principal_id, 'replay');
  END IF;
  FOR v_record IN SELECT r.head_segment_hash, r.segment_hashes FROM app.process_summary_record(p_document_id) r LOOP
    v_packages := v_packages + 1;
    v_hashes := v_record.segment_hashes;
    v_head := v_record.head_segment_hash;
  END LOOP;
  IF v_packages <> 1 OR v_hashes IS NULL
     OR v_head IS DISTINCT FROM v_hashes[pg_catalog.cardinality(v_hashes)] THEN
    RETURN;
  END IF;
  RETURN QUERY
    SELECT m.segment_hash, a.suggestion_id, 'teacher'::text, s.anchor, m.revision, m.revision - 1
      FROM app.replay_segment_revisions(p_document_id, v_hashes) m
      JOIN collaboration.suggestion_application a
        ON a.document_id = p_document_id AND a.institution_id = v_scope.institution_id
       AND a.revision = m.revision
       AND a.base_hash = m.base_hash AND a.result_hash = m.result_hash
      JOIN collaboration.suggestion s
        ON s.id = a.suggestion_id AND s.institution_id = a.institution_id
       AND s.document_id = a.document_id AND s.state = 'accepted'
     ORDER BY m.revision, a.suggestion_id;
END
$$;

CREATE OR REPLACE FUNCTION collaboration.suggestion_origin_ranges(p_document_id text, p_revision bigint)
RETURNS TABLE (suggestion_id uuid, node_id text, range_start integer, range_end integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  actor record;
  scope record;
  v_rev record;
BEGIN
  SELECT * INTO actor FROM institution.require_actor();
  SELECT * INTO scope FROM collaboration.document_scope(p_document_id);
  IF collaboration.actor_role(scope.institution_id, scope.assignment_id, scope.principal_id) IS NULL THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;
  IF p_revision IS NULL OR p_revision < 0 OR p_revision > 9007199254740991 THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  IF NOT app.suggestion_revision_signed(p_document_id, p_revision) THEN
    RETURN;
  END IF;
  SELECT * INTO v_rev FROM app.suggestion_revision_hashes(p_document_id, p_revision);
  RETURN QUERY
    SELECT a.suggestion_id, a.node_id, a.range_start, a.range_end
      FROM collaboration.suggestion_application a
      JOIN collaboration.suggestion s ON s.id = a.suggestion_id AND s.institution_id = a.institution_id
     WHERE a.document_id = p_document_id AND a.institution_id = scope.institution_id
       AND a.revision = p_revision AND s.state = 'accepted'
       AND a.result_hash = v_rev.result_hash AND a.base_hash = v_rev.base_hash
     ORDER BY a.node_id, a.range_start, a.suggestion_id;
END
$$;

CREATE OR REPLACE FUNCTION collaboration.set_comment_thread_criterion(
  p_document_id text, p_thread_id uuid, p_rubric_version integer, p_criterion_id text)
RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  actor record;
  t collaboration.comment_thread%ROWTYPE;
  v_role text;
BEGIN
  SELECT * INTO actor FROM institution.require_actor();
  SELECT * INTO t FROM collaboration.comment_thread c
   WHERE c.id = p_thread_id AND c.institution_id = actor.institution_id AND c.document_id = p_document_id;
  v_role := collaboration.actor_role(t.institution_id, t.assignment_id, t.owner_id);
  -- A thread that is still a draft is seen by its author alone.
  IF t.id IS NULL OR v_role IS NULL OR NOT EXISTS (
       SELECT 1 FROM collaboration.comment x
        WHERE x.thread_id = t.id
          AND (x.published_at IS NOT NULL OR (v_role = 'teacher' AND x.author_id = actor.user_id))) THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;
  IF v_role <> 'teacher' OR institution.assignment_rubric_role(t.assignment_id) IS DISTINCT FROM 'teacher' THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  IF num_nulls(p_rubric_version, p_criterion_id) = 1
     OR (p_criterion_id IS NOT NULL AND NOT EXISTS (
           SELECT 1 FROM collaboration.rubric_criterion_ids(t.assignment_id) r
            WHERE r.rubric_version = p_rubric_version AND r.criterion_id = p_criterion_id)) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  -- The row is locked, so a thread resolved meanwhile takes no link.
  SELECT * INTO t FROM collaboration.comment_thread c WHERE c.id = p_thread_id FOR UPDATE;
  IF t.id IS NULL OR t.state = 'resolved' OR NOT EXISTS (
       SELECT 1 FROM collaboration.comment x
        WHERE x.thread_id = t.id AND x.position = 1 AND x.author_role = 'teacher') THEN
    RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
  END IF;
  -- The same link again changes nothing.
  IF (t.rubric_version, t.criterion_id) IS DISTINCT FROM (p_rubric_version, p_criterion_id) THEN
    UPDATE collaboration.comment_thread c
       SET rubric_version = p_rubric_version, criterion_id = p_criterion_id, updated_at = now()
     WHERE c.id = t.id;
  END IF;
END
$$;

CREATE OR REPLACE FUNCTION collaboration.add_comment_thread_place(p_document_id text, p_thread_id uuid, p_anchor jsonb) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  actor record;
  t record;
  v_role text;
  v_last integer;
BEGIN
  SELECT * INTO actor FROM institution.require_actor();
  SELECT * INTO t FROM collaboration.comment_thread c
   WHERE c.id = p_thread_id AND c.institution_id = actor.institution_id AND c.document_id = p_document_id;
  v_role := collaboration.actor_role(t.institution_id, t.assignment_id, t.owner_id);
  IF t.id IS NULL OR v_role IS NULL
     OR (v_role = 'student' AND NOT EXISTS (
           SELECT 1 FROM collaboration.comment x WHERE x.thread_id = t.id AND x.published_at IS NOT NULL)) THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;
  IF v_role <> 'teacher' THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  IF NOT coalesce(collaboration.is_text_anchor(p_anchor), false) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  -- The thread row is locked, so two places added at once get two positions.
  SELECT c.state, c.anchor INTO t.state, t.anchor
  FROM collaboration.comment_thread c WHERE c.id = t.id FOR UPDATE;
  IF t.state = 'resolved' OR t.anchor IS NULL OR t.anchor = p_anchor
     OR NOT EXISTS (
       SELECT 1 FROM collaboration.comment x
       WHERE x.thread_id = t.id AND x.position = 1 AND x.author_role = 'teacher' AND x.published_at IS NOT NULL)
     OR EXISTS (SELECT 1 FROM collaboration.comment_thread_place p WHERE p.thread_id = t.id AND p.anchor = p_anchor) THEN
    RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
  END IF;
  SELECT coalesce(max(p.position), 0) INTO v_last FROM collaboration.comment_thread_place p WHERE p.thread_id = t.id;
  IF v_last >= 20 THEN
    RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
  END IF;
  INSERT INTO collaboration.comment_thread_place (thread_id, institution_id, position, anchor, created_by)
  VALUES (t.id, actor.institution_id, v_last + 1, p_anchor, actor.user_id);
  UPDATE collaboration.comment_thread c SET updated_at = now() WHERE c.id = t.id;
END
$$;

CREATE OR REPLACE FUNCTION collaboration.take_work_request_key(
  p_action text, p_document_id text, p_request_key uuid, p_content jsonb
) RETURNS TABLE (outcome_id uuid, base_hash text)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_actor record;
  v_key record;
BEGIN
  SELECT * INTO v_actor FROM collaboration.work_request_relation(p_action, p_document_id);
  IF p_content IS NULL THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  SELECT * INTO v_key FROM institution.take_request_key(p_action, p_request_key,
    pg_catalog.jsonb_build_object('document', p_document_id, 'content', p_content));
  IF NOT v_key.replayed THEN
    RETURN QUERY SELECT NULL::uuid, NULL::text;
    RETURN;
  END IF;
  SELECT * INTO v_actor FROM collaboration.work_request_relation(p_action, p_document_id);
  IF p_action = 'collaboration.suggestions' THEN
    RETURN QUERY SELECT s.id, s.base_hash FROM collaboration.suggestion s
      WHERE s.id = v_key.outcome_id AND s.document_id = p_document_id AND s.author_id = v_actor.user_id;
  ELSE
    RETURN QUERY SELECT t.id, NULL::text FROM collaboration.comment_thread t
      WHERE t.id = v_key.outcome_id AND t.document_id = p_document_id AND t.created_by = v_actor.user_id;
  END IF;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
END
$$;

CREATE OR REPLACE FUNCTION collaboration.publish_comments(p_document_id text) RETURNS integer
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  actor record;
  scope record;
  v_count integer;
BEGIN
  SELECT * INTO actor FROM institution.require_actor();
  SELECT * INTO scope FROM collaboration.document_scope(p_document_id);
  IF collaboration.actor_role(scope.institution_id, scope.assignment_id, scope.principal_id) IS DISTINCT FROM 'teacher' THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('comment_draft:' || p_document_id || actor.user_id, 0));
  WITH published AS (
    UPDATE collaboration.comment c SET published_at = statement_timestamp()
     WHERE c.author_id = actor.user_id AND c.published_at IS NULL AND c.institution_id = scope.institution_id
       AND c.thread_id IN (SELECT t.id FROM collaboration.comment_thread t
                            WHERE t.document_id = p_document_id AND t.institution_id = scope.institution_id)
    RETURNING c.thread_id, c.position
  ), reopened AS (
    UPDATE collaboration.comment_thread t SET state = 'open', updated_at = now()
     WHERE t.state = 'answered' AND t.id IN (SELECT p.thread_id FROM published p WHERE p.position > 1)
    RETURNING t.id
  )
  SELECT count(*) INTO v_count FROM published;
  IF v_count = 0 THEN
    RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
  END IF;
  RETURN v_count;
END
$$;

CREATE OR REPLACE FUNCTION collaboration.read_teacher_live_state(p_document_id text, p_known_hash text)
RETURNS TABLE (outcome text, content_hash text, body text, revision bigint, attempt integer)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  scope record;
  shown record;
BEGIN
  PERFORM institution.require_actor();
  SELECT * INTO scope FROM collaboration.document_scope(p_document_id);
  IF collaboration.actor_role(scope.institution_id, scope.assignment_id, scope.principal_id)
       IS DISTINCT FROM 'teacher' THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  IF p_known_hash !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  SELECT t.* INTO shown FROM app.work_reviewed_document_text(p_document_id) t;
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'empty'::text, NULL::text, NULL::text, NULL::bigint, NULL::integer;
    RETURN;
  END IF;
  IF shown.body IS NULL THEN
    RETURN QUERY SELECT 'unavailable'::text, NULL::text, NULL::text, NULL::bigint, NULL::integer;
    RETURN;
  END IF;
  PERFORM audit.record_work_opening(scope.institution_id, p_document_id, scope.assignment_id,
                                    scope.principal_id, 'submitted_text');
  RETURN QUERY SELECT 'submitted'::text, shown.content_hash,
    CASE WHEN shown.content_hash = p_known_hash THEN NULL::text ELSE shown.body END,
    shown.revision, shown.attempt;
END
$$;
DROP FUNCTION collaboration.create_shared_suggestion_comment(text,text,jsonb,bigint,text,text,text);
DROP FUNCTION collaboration.create_shared_suggestion(text,bigint,jsonb,text,text);
DROP FUNCTION collaboration.revoke_work_revision_share(text,uuid);
DROP FUNCTION collaboration.share_work_revision(text,bigint,uuid,uuid);
DROP FUNCTION collaboration.work_revision_shares(text);
DROP FUNCTION collaboration.work_revision_share_recipients(text);
DROP FUNCTION collaboration.named_review_discussion_visible(uuid,uuid,text);
DROP FUNCTION collaboration.lock_named_review_discussion(uuid,uuid);
DROP FUNCTION collaboration.named_review_owner(text);
DROP FUNCTION collaboration.named_review_recipient(uuid,uuid,uuid,uuid);
ALTER TABLE collaboration.suggestion DROP COLUMN named_review_share_id;
ALTER TABLE collaboration.comment_thread DROP COLUMN named_review_share_id;
CREATE OR REPLACE FUNCTION institution.reviewed_work_image(p_assignment uuid,p_principals uuid[],p_image uuid)
RETURNS timestamptz LANGUAGE sql STABLE SET search_path = ''
AS $$
  SELECT greatest(app.submitted_picture_cutoff(p_assignment,p_principals,p_image), (
      SELECT max(s.shared_at) FROM app.current_actor() a
      JOIN collaboration.milestone_version m ON m.institution_id = a.institution_id
      JOIN collaboration.milestone_version_share s ON s.institution_id = m.institution_id AND s.version_id = m.version_id
      WHERE m.assignment_id = p_assignment AND m.owner_id = ANY(p_principals)
        AND collaboration.actor_role(m.institution_id,m.assignment_id,m.owner_id) = 'teacher'
        AND CASE WHEN strpos(m.content,p_image::text) > 0 AND pg_catalog.pg_input_is_valid(m.content,'jsonb')
                 THEN jsonb_path_exists(m.content::jsonb,
                   'strict $.** ? (@.type == "image" && @.attachmentId == $id)',
                   jsonb_build_object('id',p_image::text),true)
                 ELSE false END))
$$;
DROP TABLE collaboration.named_review_share;
ALTER TABLE audit.access_log DROP CONSTRAINT access_log_surface_check;
ALTER TABLE audit.access_log ADD CONSTRAINT access_log_surface_check
  CHECK (surface IN ('live_view','process_summary','fast_path','replay','submitted_text','declaration')) NOT VALID;
SET LOCAL ROLE ductus_evidence;
DROP FUNCTION app.named_review_checkpoint(text,uuid,bigint);
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA collaboration,app,institution FROM ductus_identity;
