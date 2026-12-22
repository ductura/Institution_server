-- migrate:up
-- ARH-SRV-1: who reads the messages about a work of a team's shared document,
-- and conversations about a work.
--  * The messages of the time in which the holder of the document was in the
--    team are the correspondence of that holder. Once the holder leaves, they
--    are read by the holder and by the teachers who still have a relation to the
--    work. They stay so after the holder comes back.
--  * Every other message is the team's and is read by its members of the moment.
--  * The holder who left reads the correspondence, but does not write in it.
--  * Notifications and the marks of what was seen follow the same measure.
--  * A conversation about a work is open to a member while the member has a
--    relation to that work, the same one its opening asks for.
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA institution, collaboration TO ductus_identity;
SET LOCAL ROLE ductus_identity;

-- The student side of reading one message about the work of p_owner_id. The
-- teachers of the work are measured by collaboration.actor_role.
CREATE FUNCTION collaboration.student_reads_work_message(
  p_user_id uuid, p_institution_id uuid, p_assignment_id uuid, p_owner_id uuid, p_at timestamptz)
RETURNS boolean
LANGUAGE sql STABLE
SET search_path TO ''
AS $function$
  SELECT coalesce(institution.work_relation(p_user_id, p_assignment_id) = 'student', false)
     AND coalesce((
       SELECT CASE
           WHEN p_user_id = p_owner_id AND o.own_time THEN true
           WHEN m.team_id IS DISTINCT FROM d.team_id THEN false
           WHEN NOT o.own_time THEN true
           ELSE app.shared_document_team_of(p_assignment_id, p_owner_id) IS NOT DISTINCT FROM d.team_id
                AND NOT EXISTS (
                  SELECT 1 FROM institution.work_team_member_event e
                   WHERE e.assignment_id = p_assignment_id AND e.team_id = d.team_id
                     AND e.student_id = p_owner_id AND e.action = 'leave'
                     AND e.at > greatest(p_at, d.shared_at))
         END
         FROM collaboration.team_document_works(p_institution_id, p_assignment_id) d
        CROSS JOIN LATERAL (SELECT app.shared_document_team_of(p_assignment_id, p_user_id) AS team_id) m
        CROSS JOIN LATERAL (
          SELECT p_at < d.shared_at OR coalesce((
            SELECT e.action = 'join' FROM institution.work_team_member_event e
             WHERE e.assignment_id = p_assignment_id AND e.team_id = d.team_id
               AND e.student_id = p_owner_id AND e.at <= p_at
             ORDER BY e.seq DESC LIMIT 1), false) AS own_time) o
        WHERE d.holder_id = p_owner_id
     ), p_user_id = p_owner_id)
$function$;
REVOKE ALL ON FUNCTION collaboration.student_reads_work_message(uuid, uuid, uuid, uuid, timestamptz) FROM PUBLIC;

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
  RETURN QUERY
    SELECT m.id, m.sender_role, m.body, m.created_at
      FROM collaboration.work_message m
     WHERE m.document_id = p_document_id AND m.institution_id = scope.institution_id
       AND (v_role = 'teacher'
            OR collaboration.student_reads_work_message(actor.user_id, m.institution_id, m.assignment_id,
                                                        m.owner_id, m.created_at))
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
  INSERT INTO collaboration.work_item_seen (institution_id, document_id, item_kind, item_id, viewer_id)
  SELECT DISTINCT scope.institution_id, p_document_id, i.kind, i.id, actor.user_id
    FROM unnest(p_kinds, p_ids) AS i (kind, id)
   WHERE collaboration.work_item_author(scope.institution_id, p_document_id, i.kind, i.id)
         IS DISTINCT FROM actor.user_id
     AND collaboration.work_item_author(scope.institution_id, p_document_id, i.kind, i.id) IS NOT NULL
     AND (i.kind <> 'message' OR v_role = 'teacher' OR EXISTS (
       SELECT 1 FROM collaboration.work_message m
        WHERE m.id = i.id AND m.institution_id = scope.institution_id AND m.document_id = p_document_id
          AND collaboration.student_reads_work_message(actor.user_id, m.institution_id, m.assignment_id,
                                                       m.owner_id, m.created_at)))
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

CREATE OR REPLACE FUNCTION institution.notify_work_message()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
BEGIN
  IF NEW.sender_role = 'teacher' THEN
    INSERT INTO institution.notification (institution_id, recipient_id, kind, event_key, target_id)
    SELECT NEW.institution_id, NEW.owner_id, 'message_posted', 'message_posted:' || NEW.id, NEW.assignment_id
    WHERE collaboration.student_reads_work_message(NEW.owner_id, NEW.institution_id, NEW.assignment_id,
                                                   NEW.owner_id, NEW.created_at)
    ON CONFLICT (recipient_id, event_key) DO NOTHING;
  ELSE
    INSERT INTO institution.notification (institution_id, recipient_id, kind, event_key, target_id)
    SELECT NEW.institution_id, w.user_id, 'message_posted', 'message_posted:' || NEW.id, NEW.assignment_id
    FROM institution.work_teachers(NEW.assignment_id, NEW.owner_id, NEW.author_id) w
    ON CONFLICT (recipient_id, event_key) DO NOTHING;
  END IF;
  RETURN NEW;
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
  SELECT n.id, n.kind, n.target_id, r.document_id, r.slot_id, n.created_at, n.read_at
  FROM institution.notification n
  CROSS JOIN LATERAL (
    SELECT m.document_id, NULL::uuid AS slot_id
      FROM collaboration.work_message m
     WHERE n.kind = 'message_posted'
       AND m.id = substring(n.event_key FROM length('message_posted:') + 1)::uuid
       AND m.institution_id = n.institution_id AND m.assignment_id = n.target_id
       AND CASE WHEN n.recipient_id = m.owner_id
             THEN collaboration.student_reads_work_message(n.recipient_id, m.institution_id, m.assignment_id,
                                                           m.owner_id, m.created_at)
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

CREATE OR REPLACE FUNCTION institution.is_conversation_member(p_user_id uuid, p_conversation_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
  SELECT EXISTS (
    SELECT 1 FROM institution.conversation_member m
      JOIN institution.conversation c ON c.id = m.conversation_id
     WHERE m.conversation_id = p_conversation_id AND m.user_id = p_user_id
       AND (c.context_work_id IS NULL OR EXISTS (
         SELECT 1 FROM collaboration.document_scope(c.context_work_id) s
          WHERE s.institution_id = c.institution_id
            AND institution.conversation_context_member(p_user_id, NULL, s.assignment_id, s.principal_id))))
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
       AND institution.is_conversation_member(v_user, c.id)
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
   WHERE p_before IS NULL OR (x.activity, x.id) < (v_cursor_at, p_before)
   ORDER BY x.activity DESC, x.id DESC LIMIT 51;
END
$function$;

CREATE OR REPLACE FUNCTION institution.write_conversation_message(p_user_id uuid, p_conversation_id uuid, p_body text)
 RETURNS uuid
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
DECLARE
  v_row institution.conversation_message;
  v_institution uuid;
BEGIN
  SELECT m.institution_id INTO STRICT v_institution FROM institution.conversation_member m
   WHERE m.conversation_id = p_conversation_id AND m.user_id = p_user_id;
  IF NOT coalesce(institution.is_announcement_text(p_body), false) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('institution.conversation_sender:' || p_user_id, 0));
  IF (SELECT count(*) FROM institution.conversation_message m
       WHERE m.sender_id = p_user_id AND m.created_at > clock_timestamp() - interval '1 minute') >= 20
     OR (SELECT count(*) FROM institution.conversation_message m
          WHERE m.sender_id = p_user_id AND m.created_at > clock_timestamp() - interval '24 hours') >= 500 THEN
    RAISE EXCEPTION 'too many requests' USING ERRCODE = 'ZD429';
  END IF;
  -- The conversation's order (see 20261223330000): its time is taken only once every earlier write
  -- of the conversation has committed and no member is taking a read mark.
  PERFORM pg_advisory_xact_lock(hashtextextended('institution.conversation:' || p_conversation_id, 0));
  INSERT INTO institution.conversation_message (institution_id, conversation_id, sender_id, body)
  VALUES (v_institution, p_conversation_id, p_user_id, p_body)
  RETURNING * INTO v_row;
  -- The author has read their own message.
  INSERT INTO institution.conversation_read (conversation_id, user_id, institution_id, read_up_to)
  VALUES (p_conversation_id, p_user_id, v_institution, v_row.created_at)
  ON CONFLICT (conversation_id, user_id)
  DO UPDATE SET read_up_to = greatest(institution.conversation_read.read_up_to, EXCLUDED.read_up_to);
  -- POST-SRV-ODSUTNOST: the note of every other member away at the message's time, at most once a
  -- day per member and conversation (under the conversation's lock, so the first writer of the
  -- day shows it and the rest find it).
  INSERT INTO institution.conversation_away_notice
    (conversation_id, institution_id, away_user_id, message_id, notice_day, note, ends_at, created_at)
  SELECT p_conversation_id, v_institution, m.user_id, v_row.id,
         (v_row.created_at AT TIME ZONE 'Europe/Zagreb')::date, w.note, w.ends_at, v_row.created_at
    FROM institution.conversation_member m
    JOIN identity.user_away w ON w.user_id = m.user_id AND w.institution_id = m.institution_id
   WHERE m.conversation_id = p_conversation_id AND m.institution_id = v_institution
     AND m.user_id <> p_user_id
     AND institution.is_conversation_member(m.user_id, p_conversation_id)
     AND w.starts_at <= v_row.created_at AND w.ends_at > v_row.created_at
  ON CONFLICT (conversation_id, away_user_id, notice_day) DO NOTHING;
  BEGIN
    INSERT INTO institution.notification (institution_id, recipient_id, kind, event_key, target_id)
    SELECT v_institution, m.user_id, 'conversation_message', 'conversation_message:' || v_row.id,
           p_conversation_id
      FROM institution.conversation_member m
     WHERE m.conversation_id = p_conversation_id AND m.institution_id = v_institution
       AND m.user_id <> p_user_id
       AND institution.is_conversation_member(m.user_id, p_conversation_id)
       -- A member who muted the conversation is not told while the mute holds.
       AND NOT EXISTS (SELECT 1 FROM institution.conversation_member_setting s
                        WHERE s.conversation_id = p_conversation_id AND s.user_id = m.user_id
                          AND s.muted_until > v_row.created_at)
    ON CONFLICT (recipient_id, event_key) DO NOTHING;
  EXCEPTION WHEN OTHERS THEN
    -- No input in the message: the message stands without the notice.
    RAISE WARNING 'conversation_message notification not written';
  END;
  RETURN v_row.id;
END
$function$;

CREATE OR REPLACE FUNCTION institution.my_conversation_away(p_conversation_ids uuid[])
 RETURNS TABLE(conversation_id uuid, user_id uuid)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_user uuid;
  v_institution uuid;
BEGIN
  SELECT r.user_id, r.institution_id INTO v_user, v_institution FROM institution.require_actor() r;
  IF p_conversation_ids IS NULL OR array_position(p_conversation_ids, NULL) IS NOT NULL
     OR cardinality(p_conversation_ids) > 100 THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  RETURN QUERY
  SELECT other.conversation_id, other.user_id
    FROM institution.conversation_member me
    JOIN institution.conversation_member other
      ON other.conversation_id = me.conversation_id AND other.institution_id = me.institution_id
    JOIN identity.user_away w ON w.user_id = other.user_id AND w.institution_id = other.institution_id
   WHERE me.user_id = v_user AND me.institution_id = v_institution
     AND me.conversation_id = ANY (p_conversation_ids)
     AND other.user_id <> v_user
     AND institution.is_conversation_member(v_user, me.conversation_id)
     AND institution.is_conversation_member(other.user_id, me.conversation_id)
     AND w.starts_at <= statement_timestamp() AND w.ends_at > statement_timestamp()
   ORDER BY other.conversation_id, other.user_id;
END
$function$;

CREATE OR REPLACE FUNCTION institution.my_conversation_contexts(p_conversation_ids uuid[])
 RETURNS TABLE(conversation_id uuid, course_id uuid, work_id text)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_user uuid;
  v_institution uuid;
BEGIN
  SELECT r.user_id, r.institution_id INTO v_user, v_institution FROM institution.require_actor() r;
  IF p_conversation_ids IS NULL OR array_position(p_conversation_ids, NULL) IS NOT NULL
     OR cardinality(p_conversation_ids) > 100 THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  RETURN QUERY
  SELECT c.id, c.context_course_id, c.context_work_id
    FROM institution.conversation c
    JOIN institution.conversation_member m
      ON m.conversation_id = c.id AND m.institution_id = c.institution_id
   WHERE m.user_id = v_user AND c.institution_id = v_institution
     AND c.id = ANY (p_conversation_ids)
     AND (c.context_course_id IS NOT NULL OR c.context_work_id IS NOT NULL)
     AND institution.is_conversation_member(v_user, c.id)
   ORDER BY c.id;
END
$function$;

SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA institution, collaboration FROM ductus_identity;

-- migrate:down
DO $$ BEGIN
  RAISE EXCEPTION 'ARH-SRV-1 former_holder_correspondence does not go down; recreate the local database';
END $$;
