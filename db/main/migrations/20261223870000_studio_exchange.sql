-- migrate:up
-- Reflections stay private until the owner explicitly shares them. Student,
-- audio and mentor views have different readers. Neither a work grant for
-- reading nor a committee seat makes someone a participant in a pair.
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA collaboration TO ductus_identity;
SET LOCAL ROLE ductus_identity;

CREATE TABLE collaboration.studio_exchange (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  institution_id uuid NOT NULL,
  document_id text NOT NULL CHECK (length(document_id) BETWEEN 1 AND 256),
  assignment_id uuid NOT NULL,
  owner_id uuid NOT NULL,
  author_id uuid NOT NULL,
  partner_id uuid,
  lane text NOT NULL CHECK (lane IN ('audio','portfolio','private','mentors')),
  revision bigint NOT NULL DEFAULT 1 CHECK (revision BETWEEN 1 AND 9007199254740991),
  payload jsonb NOT NULL CHECK (jsonb_typeof(payload) = 'object'),
  created_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  CHECK ((lane IN ('portfolio','private')) = (author_id = owner_id)),
  CHECK ((lane = 'mentors') = (partner_id IS NOT NULL)),
  CHECK (partner_id NOT IN (author_id, owner_id)),
  FOREIGN KEY (assignment_id, institution_id) REFERENCES institution.assignment (id, institution_id),
  FOREIGN KEY (owner_id, institution_id) REFERENCES identity.user_account (id, institution_id),
  FOREIGN KEY (author_id, institution_id) REFERENCES identity.user_account (id, institution_id),
  FOREIGN KEY (partner_id, institution_id) REFERENCES identity.user_account (id, institution_id)
);
CREATE INDEX studio_exchange_document ON collaboration.studio_exchange (document_id, institution_id, lane);
ALTER TABLE collaboration.studio_exchange ENABLE ROW LEVEL SECURITY;
ALTER TABLE collaboration.studio_exchange FORCE ROW LEVEL SECURITY;
CREATE POLICY studio_exchange_owner ON collaboration.studio_exchange
  TO ductus_identity USING (true) WITH CHECK (true);

-- Derive the relation afresh on both reads and writes. The deliberate
-- student exchange is personal, even if a document belongs to a team.
CREATE FUNCTION collaboration.studio_participants(
  p_document_id text, p_lane text,
  OUT institution_id uuid, OUT assignment_id uuid, OUT owner_id uuid,
  OUT actor_id uuid, OUT is_teacher boolean, OUT teachers uuid[]
) LANGUAGE plpgsql STABLE SET search_path = ''
AS $$
DECLARE
  v_role text;
BEGIN
  SELECT a.user_id INTO actor_id FROM institution.require_actor() a;
  SELECT d.institution_id, d.assignment_id, d.principal_id INTO institution_id, assignment_id, owner_id
    FROM collaboration.document_scope(p_document_id) d;
  v_role := collaboration.actor_role(institution_id, assignment_id, owner_id);
  is_teacher := v_role = 'teacher';
  IF v_role IS NULL OR (is_teacher AND (actor_id = owner_id OR p_lane = 'private'))
     OR (NOT is_teacher AND (actor_id <> owner_id OR p_lane = 'mentors')) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  IF p_lane IS NULL OR p_lane NOT IN ('audio','portfolio','private','mentors') THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  IF p_lane = 'mentors' THEN
    teachers := ARRAY(SELECT t.user_id FROM institution.work_teachers(assignment_id, owner_id, owner_id) t);
    IF NOT actor_id = ANY(teachers) THEN
      RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
    END IF;
  END IF;
END
$$;
REVOKE ALL ON FUNCTION collaboration.studio_participants(text, text) FROM PUBLIC;

CREATE FUNCTION collaboration.get_studio_exchange(p_document_id text, p_lane text)
RETURNS text LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  s record;
  v_result text;
BEGIN
  SELECT * INTO s FROM collaboration.studio_participants(p_document_id, p_lane);
  WITH others AS (
    SELECT t.id, coalesce(nullif(btrim(concat_ws(' ', n.given_name, n.family_name)), ''), 'Nastavnik') AS name
      FROM unnest(s.teachers) t(id)
      LEFT JOIN identity.person_name n ON n.user_id = t.id AND n.institution_id = s.institution_id
     WHERE t.id <> s.actor_id
  ), visible AS (
    SELECT e.id, e.created_at, e.payload
      || jsonb_build_object('id', e.id, 'revision', e.revision, 'lane', e.lane)
      || CASE e.lane
           WHEN 'audio' THEN jsonb_build_object('own', e.author_id = s.actor_id)
           WHEN 'mentors' THEN jsonb_build_object('side', CASE WHEN e.author_id = s.actor_id THEN 'lead' ELSE 'second' END,
                                                   'otherName', o.name)
           ELSE '{}'::jsonb END AS item
      FROM collaboration.studio_exchange e
      LEFT JOIN others o ON o.id = CASE WHEN e.author_id = s.actor_id THEN e.partner_id ELSE e.author_id END
     WHERE e.document_id = p_document_id AND e.institution_id = s.institution_id AND e.lane = p_lane
       AND e.assignment_id = s.assignment_id AND e.owner_id = s.owner_id
       AND CASE e.lane
             WHEN 'audio' THEN s.actor_id IN (e.author_id, e.owner_id)
             WHEN 'portfolio' THEN s.is_teacher OR s.actor_id = e.owner_id
             WHEN 'private' THEN s.actor_id = e.owner_id
             WHEN 'mentors' THEN s.actor_id IN (e.author_id, e.partner_id) AND o.id IS NOT NULL
           END
  )
  SELECT jsonb_build_object(
    'items', coalesce((SELECT jsonb_agg(item ORDER BY created_at DESC, id) FROM visible), '[]'::jsonb),
    'candidates', coalesce((SELECT jsonb_agg(to_jsonb(o) ORDER BY o.name, o.id) FROM others o), '[]'::jsonb)
  )::text INTO v_result;
  RETURN v_result;
END
$$;

CREATE FUNCTION collaboration.write_studio_exchange(p_document_id text, p_lane text, p_command text)
RETURNS void LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  s record;
  cmd jsonb;
  op text;
  required_fields text[];
  field text;
  v_partner uuid;
  v_id uuid;
  v_item collaboration.studio_exchange%ROWTYPE;
  v_side text;
  v_target text;
  v_payload jsonb;
  v_clip text;
BEGIN
  SELECT * INTO s FROM collaboration.studio_participants(p_document_id, p_lane);
  IF p_command IS NULL OR octet_length(p_command) > 460000 OR p_command IS NOT JSON OBJECT WITH UNIQUE KEYS THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  cmd := p_command::jsonb;
  op := cmd->>'op';
  IF cmd->>'lane' IS DISTINCT FROM p_lane OR op IS NULL THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  IF (p_lane = 'audio' AND NOT s.is_teacher)
     OR (p_lane = 'portfolio' AND s.is_teacher <> (op = 'feedback')) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  required_fields := CASE
    WHEN p_lane = 'audio' AND op = 'create' THEN ARRAY['nodeId','quote','note','audio']
    WHEN p_lane IN ('portfolio','private') AND op = 'create' THEN ARRAY['period','skill','text']
    WHEN p_lane = 'mentors' AND op = 'create' THEN ARRAY['nodeId','quote','topic','lead','otherId']
    WHEN p_lane IN ('audio','portfolio','private') AND op = 'revoke' THEN ARRAY['id']
    WHEN p_lane = 'private' AND op = 'share' THEN ARRAY['id']
    WHEN p_lane = 'portfolio' AND op = 'withdraw' THEN ARRAY['id']
    WHEN p_lane = 'mentors' AND op = 'approve' THEN ARRAY['id']
    WHEN (p_lane = 'portfolio' AND op = 'feedback') OR
         (p_lane = 'mentors' AND op IN ('second','propose','return')) THEN ARRAY['id','text']
  END;
  IF required_fields IS NULL OR (cmd - 'op' - 'lane' - required_fields) <>
      (CASE WHEN op = 'create' THEN '{}'::jsonb ELSE jsonb_build_object('revision', cmd->'revision') END) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  FOREACH field IN ARRAY required_fields LOOP
    IF jsonb_typeof(cmd->field) IS DISTINCT FROM 'string'
       OR (field <> 'note' AND cmd->>field !~ '[^[:space:]]')
       OR length(cmd->>field) > (CASE field WHEN 'nodeId' THEN 256 WHEN 'skill' THEN 120 WHEN 'period' THEN 120
                                            WHEN 'audio' THEN 413360 ELSE 1800 END) THEN
      RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
    END IF;
  END LOOP;
  IF op = 'create' THEN
    v_payload := cmd - 'op' - 'lane' - 'otherId';
    IF p_lane = 'audio' THEN
      v_clip := cmd->>'audio';
      IF v_clip !~* '^data:audio/(mpeg|mp4|aac|ogg|webm|wav|x-wav|x-m4a|m4a|mp3|flac);base64,[A-Za-z0-9+/]+={0,2}$'
         OR octet_length(decode(split_part(v_clip, ',', 2), 'base64')) NOT BETWEEN 8 AND 310000 THEN
        RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
      END IF;
    ELSIF p_lane = 'portfolio' THEN
      v_payload := v_payload || jsonb_build_object('feedback', '');
    ELSIF p_lane = 'mentors' THEN
      v_partner := (cmd->>'otherId')::uuid;
      IF v_partner = s.actor_id OR NOT v_partner = ANY(s.teachers) THEN
        RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
      END IF;
      v_payload := v_payload || jsonb_build_object('second','','proposal','','objection','','final','','proposedBy','',
                                                   'history','[]'::jsonb);
    END IF;
  END IF;
  -- The same destination lock protects creates and transfers from exceeding
  -- the feed limit. Transfers retain the entry ID and advance its revision.
  v_target := CASE op WHEN 'share' THEN 'portfolio' WHEN 'withdraw' THEN 'private' ELSE p_lane END;
  IF op = 'create' OR v_target <> p_lane THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('studio_exchange:' || v_target || ':' || p_document_id, 0));
    IF (SELECT count(*) FROM collaboration.studio_exchange e
         WHERE e.institution_id = s.institution_id AND e.document_id = p_document_id AND e.lane = v_target)
       >= (CASE WHEN v_target = 'audio' THEN 5 ELSE 100 END) THEN
      RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
    END IF;
  END IF;
  IF op = 'create' THEN
    INSERT INTO collaboration.studio_exchange
      (institution_id, document_id, assignment_id, owner_id, author_id, partner_id, lane, payload)
    VALUES (s.institution_id, p_document_id, s.assignment_id, s.owner_id, s.actor_id, v_partner, p_lane, v_payload);
    RETURN;
  END IF;
  IF jsonb_typeof(cmd->'revision') IS DISTINCT FROM 'number' OR cmd->>'revision' !~ '^[1-9][0-9]{0,15}$' THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  v_id := (cmd->>'id')::uuid;
  SELECT e.* INTO v_item FROM collaboration.studio_exchange e
   WHERE e.id = v_id AND e.institution_id = s.institution_id AND e.document_id = p_document_id
     AND e.assignment_id = s.assignment_id AND e.owner_id = s.owner_id AND e.lane = p_lane
     AND (e.lane = 'portfolio' OR (e.lane IN ('audio','private') AND e.author_id = s.actor_id)
          OR (e.lane = 'mentors' AND s.actor_id IN (e.author_id,e.partner_id)
              AND e.author_id = ANY(s.teachers) AND e.partner_id = ANY(s.teachers)))
   FOR UPDATE;
  IF NOT FOUND OR v_item.revision <> (cmd->>'revision')::bigint THEN
    RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
  END IF;
  IF op = 'revoke' THEN
    DELETE FROM collaboration.studio_exchange WHERE id = v_id;
    RETURN;
  END IF;
  v_payload := v_item.payload;
  v_side := CASE WHEN v_item.author_id = s.actor_id THEN 'lead' ELSE 'second' END;
  IF op = 'share' THEN
    v_payload := v_payload || jsonb_build_object('feedback','');
  ELSIF op = 'withdraw' THEN
    v_payload := v_payload - 'feedback';
  ELSIF op = 'feedback' THEN
    v_payload := v_payload || jsonb_build_object('feedback', cmd->>'text');
  ELSIF op = 'second' AND v_side = 'second' AND v_payload->>'second' = '' THEN
    v_payload := v_payload || jsonb_build_object('second', cmd->>'text');
  ELSIF op = 'propose' AND v_payload->>'second' <> '' AND v_payload->>'proposal' = '' AND v_payload->>'final' = '' THEN
    v_payload := v_payload || jsonb_build_object('proposal', cmd->>'text', 'proposedBy', v_side);
  ELSIF op IN ('approve','return') AND v_payload->>'proposal' <> '' AND v_payload->>'final' = ''
        AND v_payload->>'proposedBy' <> v_side THEN
    IF op = 'approve' THEN
      v_payload := v_payload || jsonb_build_object('final',v_payload->>'proposal');
    ELSE
      IF jsonb_array_length(v_payload->'history') >= 50 THEN
        RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
      END IF;
      v_payload := v_payload || jsonb_build_object(
        'proposal','','proposedBy','','objection',cmd->>'text',
        'history', (v_payload->'history') || jsonb_build_object(
          'proposal', v_payload->>'proposal', 'proposedBy', v_payload->>'proposedBy', 'objection', cmd->>'text'
        ));
    END IF;
  ELSE
    RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
  END IF;
  UPDATE collaboration.studio_exchange SET lane = v_target, payload = v_payload, revision = revision + 1 WHERE id = v_id;
EXCEPTION WHEN data_exception THEN
  RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
END
$$;

CREATE FUNCTION collaboration.delete_studio_exchange(p_document_id text, p_institution_id uuid) RETURNS void
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
  DELETE FROM collaboration.studio_exchange s
   WHERE s.document_id = p_document_id AND s.institution_id = p_institution_id
$$;
REVOKE ALL ON FUNCTION
  collaboration.get_studio_exchange(text, text),
  collaboration.write_studio_exchange(text, text, text),
  collaboration.delete_studio_exchange(text, uuid)
FROM PUBLIC;
GRANT EXECUTE ON FUNCTION
  collaboration.get_studio_exchange(text, text),
  collaboration.write_studio_exchange(text, text, text)
TO ductus_app;
GRANT EXECUTE ON FUNCTION collaboration.delete_studio_exchange(text, uuid) TO ductus_retention;

-- Extend the complete sweep from 20261223820000 with deliberately shared Studio rows, including
-- legal holds on the work, student and assignment, and deadline requests.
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
            UNION SELECT ts.document_id, ts.institution_id FROM collaboration.teacher_studio ts) k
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
              UNION SELECT ts.owner_id FROM collaboration.teacher_studio ts
               WHERE ts.document_id = w.document_id AND ts.institution_id = w.institution_id) o (student_id)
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
              UNION SELECT ts.assignment_id FROM collaboration.teacher_studio ts
               WHERE ts.document_id = w.document_id AND ts.institution_id = w.institution_id) a (assignment_id)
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
      + (SELECT count(*) FROM collaboration.teacher_studio ts
          WHERE ts.document_id = w.document_id AND ts.institution_id = w.institution_id);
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
              UNION SELECT ts.assignment_id, ts.owner_id FROM collaboration.teacher_studio ts
               WHERE ts.document_id = w.document_id AND ts.institution_id = w.institution_id) o (assignment_id, student_id)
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
    PERFORM collaboration.delete_teacher_studio(w.document_id, w.institution_id);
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
-- Forward only as in 20261223820000, whose sweep this migration extends.
DO $$
BEGIN
  RAISE EXCEPTION 'studio_exchange (20261223870000) does not go down; recreate the local database';
END
$$;
