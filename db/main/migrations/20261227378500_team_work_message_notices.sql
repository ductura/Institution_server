-- migrate:up
-- ARH-SRV-1: who is told of a message about a work of a team's shared document,
-- and who writes one. The student side is written by the holder; anyone else
-- there is refused with ZD403. A teacher's message is announced to the holder
-- while they are in the team, and to its members once they are not. A notice is
-- listed only while its reader may read the message.
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA institution, collaboration TO ductus_identity;
SET LOCAL ROLE ductus_identity;

CREATE OR REPLACE FUNCTION collaboration.create_work_message(p_document_id text, p_body text)
 RETURNS TABLE(message_id uuid, sender_role text, created_at timestamp with time zone)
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
  IF v_role IS NULL OR v_role NOT IN ('student', 'teacher') THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  -- The student side of a work's messages is written by its holder.
  IF v_role = 'student' AND actor.user_id IS DISTINCT FROM scope.principal_id THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  -- Checked before the table constraints, whose errors would quote the row.
  IF NOT coalesce(collaboration.is_comment_body(p_body), false) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  -- One writer per work at a time, so the bound holds.
  PERFORM pg_advisory_xact_lock(hashtextextended('work_message:' || p_document_id, 0));
  IF (SELECT count(*) >= 1000 FROM collaboration.work_message m
       WHERE m.document_id = p_document_id AND m.institution_id = scope.institution_id) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  RETURN QUERY
    INSERT INTO collaboration.work_message AS m
      (institution_id, document_id, assignment_id, owner_id, author_id, sender_role, body)
    VALUES (scope.institution_id, p_document_id, scope.assignment_id, scope.principal_id,
            actor.user_id, v_role, p_body)
    RETURNING m.id, m.sender_role, m.created_at;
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
    SELECT NEW.institution_id, r.user_id, 'message_posted', 'message_posted:' || NEW.id, NEW.assignment_id
    FROM (
      SELECT NEW.owner_id AS user_id
      UNION
      -- The holder is told for the team; without them in it, its members are.
      SELECT m.student_id
        FROM collaboration.team_document_works(NEW.institution_id, NEW.assignment_id) d
        JOIN institution.work_team_members_now(NEW.assignment_id) m ON m.team_id = d.team_id
       WHERE d.holder_id = NEW.owner_id
         AND app.shared_document_team_of(NEW.assignment_id, NEW.owner_id) IS DISTINCT FROM d.team_id
    ) r
    WHERE collaboration.student_reads_work_message(r.user_id, NEW.institution_id, NEW.assignment_id,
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
       AND CASE WHEN m.sender_role = 'teacher'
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

SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA institution, collaboration FROM ductus_identity;

-- migrate:down
DO $$ BEGIN
  RAISE EXCEPTION 'ARH-SRV-1 team_work_message_notices does not go down; recreate the local database';
END $$;
