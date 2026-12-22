-- migrate:up
-- ARH-SRV-1: the reads of 20261227377000 and 20261227378500, measured once per
-- work instead of once per message. The rule is the same; it is written once, as
-- the times whose messages a student reads. Conversations are measured in the
-- order of the answer.
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA institution, collaboration TO ductus_identity;
SET LOCAL ROLE ductus_identity;

-- The times whose messages about the work of p_owner_id the student p_user_id
-- reads: everything for the owner of a work without a shared document, nothing
-- without a relation to the work. "own" are the times of the holder: before the
-- document was shared, and while the holder was in the team. An event of the
-- holder holds from its time until the first of the events written after it.
CREATE FUNCTION collaboration.student_work_message_times(
  p_user_id uuid, p_institution_id uuid, p_assignment_id uuid, p_owner_id uuid)
RETURNS tstzmultirange
LANGUAGE sql STABLE
SET search_path TO ''
AS $function$
  SELECT CASE
      WHEN institution.work_relation(p_user_id, p_assignment_id) IS DISTINCT FROM 'student' THEN '{}'::tstzmultirange
      ELSE coalesce((
        SELECT CASE WHEN m.in_team THEN '{(,)}'::tstzmultirange - o.own ELSE '{}'::tstzmultirange END
             + CASE
                 WHEN p_user_id = p_owner_id THEN o.own
                 WHEN m.in_team AND app.shared_document_team_of(p_assignment_id, p_owner_id) IS NOT DISTINCT FROM d.team_id
                   -- The holder is back: what was closed when they last left stays closed.
                   THEN CASE WHEN h.last_left > d.shared_at THEN o.own * tstzmultirange(tstzrange(h.last_left, NULL))
                             ELSE o.own END
                 ELSE '{}'::tstzmultirange
               END
          FROM collaboration.team_document_works(p_institution_id, p_assignment_id) d
         CROSS JOIN LATERAL (
           SELECT app.shared_document_team_of(p_assignment_id, p_user_id) IS NOT DISTINCT FROM d.team_id AS in_team) m
         CROSS JOIN LATERAL (
           SELECT range_agg(tstzrange(e.at, e.until)) FILTER (WHERE e.action = 'join' AND (e.until IS NULL OR e.at < e.until)) AS joined,
                  max(e.at) FILTER (WHERE e.action = 'leave') AS last_left
             FROM (SELECT v.action, v.at,
                          min(v.at) OVER (ORDER BY v.seq ROWS BETWEEN 1 FOLLOWING AND UNBOUNDED FOLLOWING) AS until
                     FROM institution.work_team_member_event v
                    WHERE v.assignment_id = p_assignment_id AND v.team_id = d.team_id AND v.student_id = p_owner_id) e) h
         CROSS JOIN LATERAL (
           SELECT tstzmultirange(tstzrange(NULL, d.shared_at)) + coalesce(h.joined, '{}'::tstzmultirange) AS own) o
         WHERE d.holder_id = p_owner_id
      ), CASE WHEN p_user_id = p_owner_id THEN '{(,)}'::tstzmultirange ELSE '{}'::tstzmultirange END)
    END
$function$;
REVOKE ALL ON FUNCTION collaboration.student_work_message_times(uuid, uuid, uuid, uuid) FROM PUBLIC;

CREATE OR REPLACE FUNCTION collaboration.student_reads_work_message(
  p_user_id uuid, p_institution_id uuid, p_assignment_id uuid, p_owner_id uuid, p_at timestamptz)
RETURNS boolean
LANGUAGE sql STABLE
SET search_path TO ''
AS $function$
  SELECT coalesce(p_at <@ collaboration.student_work_message_times(p_user_id, p_institution_id, p_assignment_id, p_owner_id), false)
$function$;

CREATE OR REPLACE FUNCTION collaboration.list_work_messages(p_document_id text)
 RETURNS TABLE(message_id uuid, sender_role text, body text, created_at timestamp with time zone)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  actor record;
  scope record;
  v_role text;
  v_times tstzmultirange;
BEGIN
  SELECT * INTO actor FROM institution.require_actor();
  SELECT * INTO scope FROM collaboration.document_scope(p_document_id);
  v_role := collaboration.actor_role(scope.institution_id, scope.assignment_id, scope.principal_id);
  -- The holder of a team's document who left the team still reads their own
  -- correspondence.
  IF v_role IS NULL AND scope.principal_id = actor.user_id
     AND institution.actor_assignment_role(scope.assignment_id) = 'student' THEN
    v_role := 'student';
  END IF;
  IF v_role IS NULL OR v_role NOT IN ('student', 'teacher') THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  IF v_role = 'student' THEN
    v_times := collaboration.student_work_message_times(actor.user_id, scope.institution_id, scope.assignment_id,
                                                        scope.principal_id);
  END IF;
  RETURN QUERY
    SELECT m.id, m.sender_role, m.body, m.created_at
      FROM collaboration.work_message m
     WHERE m.document_id = p_document_id AND m.institution_id = scope.institution_id
       AND (v_role = 'teacher' OR m.created_at <@ v_times)
     ORDER BY m.seq;
END
$function$;

CREATE OR REPLACE FUNCTION collaboration.mark_work_items_seen(p_document_id text, p_kinds text[], p_ids uuid[])
 RETURNS TABLE(item_kind text, item_id uuid, first_seen_at timestamp with time zone)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
#variable_conflict use_column
DECLARE
  actor record;
  scope record;
  v_role text;
  v_times tstzmultirange;
BEGIN
  SELECT * INTO actor FROM institution.require_actor();
  SELECT * INTO scope FROM collaboration.document_scope(p_document_id);
  v_role := collaboration.actor_role(scope.institution_id, scope.assignment_id, scope.principal_id);
  -- The holder who left the team marks only messages, the one thing of the work
  -- they still read.
  IF v_role IS NULL AND scope.principal_id = actor.user_id
     AND institution.actor_assignment_role(scope.assignment_id) = 'student'
     AND 'message' = ALL (p_kinds) THEN
    v_role := 'student';
  END IF;
  IF scope.institution_id IS NULL OR coalesce(v_role, '') NOT IN ('student', 'teacher') THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  IF p_kinds IS NULL OR p_ids IS NULL
     OR coalesce(array_ndims(p_kinds), 1) <> 1 OR coalesce(array_ndims(p_ids), 1) <> 1
     OR cardinality(p_kinds) <> cardinality(p_ids) OR cardinality(p_kinds) NOT BETWEEN 1 AND 200
     OR array_position(p_ids, NULL) IS NOT NULL
     OR EXISTS (SELECT 1 FROM unnest(p_kinds) k
                 WHERE k IS NULL OR k NOT IN ('comment', 'revision_request', 'milestone_revision', 'message')) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  IF v_role = 'student' AND 'message' = ANY (p_kinds) THEN
    v_times := collaboration.student_work_message_times(actor.user_id, scope.institution_id, scope.assignment_id,
                                                        scope.principal_id);
  END IF;
  INSERT INTO collaboration.work_item_seen (institution_id, document_id, item_kind, item_id, viewer_id)
  SELECT DISTINCT scope.institution_id, p_document_id, i.kind, i.id, actor.user_id
    FROM unnest(p_kinds, p_ids) AS i (kind, id)
   WHERE collaboration.work_item_author(scope.institution_id, p_document_id, i.kind, i.id)
         IS DISTINCT FROM actor.user_id
     AND collaboration.work_item_author(scope.institution_id, p_document_id, i.kind, i.id) IS NOT NULL
     AND (i.kind <> 'message' OR v_role = 'teacher' OR EXISTS (
       SELECT 1 FROM collaboration.work_message m
        WHERE m.id = i.id AND m.institution_id = scope.institution_id AND m.document_id = p_document_id
          AND m.created_at <@ v_times))
  ON CONFLICT (item_kind, item_id, viewer_id) DO NOTHING;
  RETURN QUERY
    SELECT s.item_kind, s.item_id, s.first_seen_at
      FROM collaboration.work_item_seen s
     WHERE s.institution_id = scope.institution_id AND s.document_id = p_document_id
       AND s.viewer_id = actor.user_id
       AND (s.item_kind, s.item_id) IN (SELECT * FROM unnest(p_kinds, p_ids))
     ORDER BY s.first_seen_at, s.item_kind, s.item_id;
END
$function$;

CREATE OR REPLACE FUNCTION institution.list_message_slot_notifications(p_before uuid)
 RETURNS TABLE(id uuid, kind text, target_id uuid, document_id text, slot_id uuid, created_at timestamp with time zone, read_at timestamp with time zone)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  actor record;
  cursor_at timestamptz;
BEGIN
  SELECT * INTO actor FROM institution.require_actor();
  IF p_before IS NOT NULL THEN
    SELECT n.created_at INTO cursor_at FROM institution.notification n
    WHERE n.id = p_before AND n.recipient_id = actor.user_id AND n.institution_id = actor.institution_id
      AND n.kind IN ('message_posted', 'slot_requested', 'slot_proposed');
    IF NOT FOUND THEN RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403'; END IF;
  END IF;
  RETURN QUERY
  -- The works of the teachers' messages the actor was told about, each measured once.
  WITH work AS MATERIALIZED (
    SELECT w.assignment_id, w.owner_id,
           collaboration.student_work_message_times(actor.user_id, actor.institution_id, w.assignment_id, w.owner_id) AS times
      FROM (SELECT DISTINCT m.assignment_id, m.owner_id
              FROM institution.notification n
              JOIN collaboration.work_message m
                ON m.id = substring(n.event_key FROM length('message_posted:') + 1)::uuid
               AND m.institution_id = n.institution_id AND m.assignment_id = n.target_id
             WHERE n.recipient_id = actor.user_id AND n.institution_id = actor.institution_id
               AND n.kind = 'message_posted' AND m.sender_role = 'teacher') w
  )
  SELECT n.id, n.kind, n.target_id, r.document_id, r.slot_id, n.created_at, n.read_at
  FROM institution.notification n
  CROSS JOIN LATERAL (
    SELECT m.document_id, NULL::uuid AS slot_id
      FROM collaboration.work_message m
     WHERE n.kind = 'message_posted'
       AND m.id = substring(n.event_key FROM length('message_posted:') + 1)::uuid
       AND m.institution_id = n.institution_id AND m.assignment_id = n.target_id
       AND CASE WHEN m.sender_role = 'teacher'
             THEN m.created_at <@ (SELECT w.times FROM work w
                                    WHERE w.assignment_id = m.assignment_id AND w.owner_id = m.owner_id)
             ELSE institution.work_relation(n.recipient_id, m.assignment_id) = 'teacher'
                  AND institution.actor_student_work(m.assignment_id, m.owner_id) END
    UNION ALL
    SELECT s.document_id, s.id
      FROM institution.consultation_slot s
     WHERE n.kind IN ('slot_requested', 'slot_proposed')
       AND s.id = substring(n.event_key FROM length(n.kind) + 2)::uuid
       AND s.institution_id = n.institution_id AND s.assignment_id = n.target_id
       AND institution.work_relation(n.recipient_id, s.assignment_id)
           = CASE n.kind WHEN 'slot_proposed' THEN 'student' ELSE 'teacher' END
       AND (n.kind = 'slot_requested') = (n.recipient_id <> s.student_id)
       AND (n.kind = 'slot_proposed' OR institution.actor_student_work(s.assignment_id, s.student_id))
  ) r
  WHERE n.recipient_id = actor.user_id AND n.institution_id = actor.institution_id
    AND n.kind IN ('message_posted', 'slot_requested', 'slot_proposed')
    AND (p_before IS NULL OR (n.created_at, n.id) < (cursor_at, p_before))
  ORDER BY n.created_at DESC, n.id DESC LIMIT 51;
END
$function$;

CREATE OR REPLACE FUNCTION institution.my_conversations(p_before uuid)
 RETURNS TABLE(id uuid, kind text, title text, created_by uuid, created_at timestamp with time zone, member_ids uuid[], last_message_id uuid, last_sender_id uuid, last_body text, last_at timestamp with time zone, unread_count integer)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_user uuid;
  v_institution uuid;
  v_cursor_at timestamptz;
BEGIN
  SELECT r.user_id, r.institution_id INTO v_user, v_institution FROM institution.require_actor() r;
  IF p_before IS NOT NULL THEN
    IF NOT institution.is_conversation_member(v_user, p_before) THEN
      RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
    END IF;
    SELECT coalesce((SELECT max(m.created_at) FROM institution.conversation_message m
                      WHERE m.conversation_id = c.id), c.created_at)
      INTO v_cursor_at FROM institution.conversation c WHERE c.id = p_before;
  END IF;
  RETURN QUERY
  WITH mine AS (
    SELECT c.*, l.id AS l_id, l.sender_id AS l_sender, l.body AS l_body, l.created_at AS l_at,
           coalesce(l.created_at, c.created_at) AS activity
      FROM institution.conversation_member me
      JOIN institution.conversation c ON c.id = me.conversation_id AND c.institution_id = me.institution_id
      LEFT JOIN LATERAL (
        SELECT m.id, m.sender_id, m.body, m.created_at FROM institution.conversation_message m
         WHERE m.conversation_id = c.id ORDER BY m.created_at DESC, m.id DESC LIMIT 1) l ON true
     WHERE me.user_id = v_user AND me.institution_id = v_institution
       AND (p_before IS NULL OR (coalesce(l.created_at, c.created_at), c.id) < (v_cursor_at, p_before))
     -- In the order of the answer, so that no more conversations are measured
     -- than the answer needs.
     ORDER BY activity DESC, c.id DESC OFFSET 0
  )
  SELECT x.id, x.kind, x.title, x.created_by, x.created_at,
         (SELECT array_agg(mm.user_id ORDER BY mm.user_id) FROM institution.conversation_member mm
           WHERE mm.conversation_id = x.id),
         x.l_id, x.l_sender, x.l_body, x.l_at,
         (SELECT count(*)::int FROM institution.conversation_message m
           WHERE m.conversation_id = x.id AND m.sender_id <> v_user
             AND m.created_at > coalesce((SELECT r.read_up_to FROM institution.conversation_read r
                                           WHERE r.conversation_id = x.id AND r.user_id = v_user),
                                         '-infinity'::timestamptz))
    FROM mine x
   WHERE institution.is_conversation_member(v_user, x.id)
   ORDER BY x.activity DESC, x.id DESC LIMIT 51;
END
$function$;

SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA institution, collaboration FROM ductus_identity;

-- migrate:down
DO $$ BEGIN
  RAISE EXCEPTION 'ARH-SRV-1 work_message_reads_once does not go down; recreate the local database';
END $$;
