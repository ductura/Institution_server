-- migrate:up
-- D-342. The assignment keeps its notice across revisions. No rollout here:
-- later changing the INSERT default must not change any existing assignment.
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA institution TO ductus_identity;
SET LOCAL ROLE ductus_identity;

-- squawk-ignore adding-not-nullable-field
ALTER TABLE institution.assignment ADD COLUMN notice_template_version integer NOT NULL DEFAULT 2;
ALTER TABLE institution.assignment ADD CONSTRAINT assignment_notice_template_check
  CHECK (notice_template_version IN (2, 4)) NOT VALID;
ALTER TABLE institution.assignment VALIDATE CONSTRAINT assignment_notice_template_check;
CREATE TRIGGER assignment_notice_immutable BEFORE UPDATE OF notice_template_version ON institution.assignment
  FOR EACH ROW WHEN (OLD.notice_template_version IS DISTINCT FROM NEW.notice_template_version)
  EXECUTE FUNCTION institution.refuse_assignment_setup_change();

-- Same RPC and grants as 20261221700000. Check the boundary under the lock
-- which already serialises acknowledgment and a change of team mode. Earlier
-- templates keep their existing conflict and idempotency behaviour.
CREATE OR REPLACE FUNCTION institution.acknowledge_notice(
  p_assignment_id uuid, p_version_no integer, p_template_version integer
) RETURNS timestamptz
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  actor record;
  v_current integer;
  v_template integer;
  v_fingerprint text;
  stored record;
BEGIN
  SELECT * INTO actor FROM institution.require_actor();
  IF institution.actor_assignment_role(p_assignment_id) IS DISTINCT FROM 'student' THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  IF p_template_version IS NULL OR p_template_version < 1 THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  SELECT a.current_version, a.notice_template_version INTO v_current, v_template
    FROM institution.assignment a WHERE a.id = p_assignment_id FOR SHARE;
  IF v_current IS DISTINCT FROM p_version_no
     OR (v_template = 4) IS DISTINCT FROM (p_template_version = 4) THEN
    RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
  END IF;
  SELECT institution.notice_fingerprint(p_template_version, v.title, v.instructions, v.work_type, v.opens_at,
           v.due_at, v.ai_policy, v.ai_purposes, v.evidence_profile, v.word_min, v.word_max,
           v.ai_purpose_reasons)
    INTO v_fingerprint
    FROM institution.assignment_version v
   WHERE v.assignment_id = p_assignment_id AND v.version_no = v_current;
  INSERT INTO institution.notice_acknowledgment
    (assignment_id, version_no, student_id, institution_id, notice_template_version, notice_fingerprint)
  VALUES (p_assignment_id, v_current, actor.user_id, actor.institution_id, p_template_version, v_fingerprint)
  ON CONFLICT (assignment_id, version_no, student_id) DO NOTHING;
  SELECT n.acknowledged_at, n.notice_template_version, n.notice_fingerprint INTO stored
    FROM institution.notice_acknowledgment n
   WHERE n.assignment_id = p_assignment_id AND n.version_no = v_current AND n.student_id = actor.user_id;
  IF stored.notice_template_version IS DISTINCT FROM p_template_version
     OR stored.notice_fingerprint IS DISTINCT FROM v_fingerprint THEN
    RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
  END IF;
  RETURN stored.acknowledged_at;
END
$$;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA institution FROM ductus_identity;

-- migrate:down
-- Local only. Never remove the binding of an assignment created under v4.
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA institution TO ductus_identity;
SET LOCAL ROLE ductus_identity;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM institution.assignment WHERE notice_template_version = 4) THEN
    RAISE EXCEPTION 'a version 4 assignment exists';
  END IF;
END
$$;
CREATE OR REPLACE FUNCTION institution.acknowledge_notice(
  p_assignment_id uuid, p_version_no integer, p_template_version integer
) RETURNS timestamptz
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  actor record;
  v_current integer;
  v_fingerprint text;
  stored record;
BEGIN
  SELECT * INTO actor FROM institution.require_actor();
  IF institution.actor_assignment_role(p_assignment_id) IS DISTINCT FROM 'student' THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  IF p_template_version IS NULL OR p_template_version < 1 THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  SELECT a.current_version INTO v_current FROM institution.assignment a WHERE a.id = p_assignment_id FOR SHARE;
  IF v_current IS DISTINCT FROM p_version_no THEN
    RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
  END IF;
  SELECT institution.notice_fingerprint(p_template_version, v.title, v.instructions, v.work_type, v.opens_at,
           v.due_at, v.ai_policy, v.ai_purposes, v.evidence_profile, v.word_min, v.word_max,
           v.ai_purpose_reasons)
    INTO v_fingerprint
    FROM institution.assignment_version v
   WHERE v.assignment_id = p_assignment_id AND v.version_no = v_current;
  INSERT INTO institution.notice_acknowledgment
    (assignment_id, version_no, student_id, institution_id, notice_template_version, notice_fingerprint)
  VALUES (p_assignment_id, v_current, actor.user_id, actor.institution_id, p_template_version, v_fingerprint)
  ON CONFLICT (assignment_id, version_no, student_id) DO NOTHING;
  SELECT n.acknowledged_at, n.notice_template_version, n.notice_fingerprint INTO stored
    FROM institution.notice_acknowledgment n
   WHERE n.assignment_id = p_assignment_id AND n.version_no = v_current AND n.student_id = actor.user_id;
  IF stored.notice_template_version IS DISTINCT FROM p_template_version
     OR stored.notice_fingerprint IS DISTINCT FROM v_fingerprint THEN
    RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
  END IF;
  RETURN stored.acknowledged_at;
END
$$;

DROP TRIGGER assignment_notice_immutable ON institution.assignment;
ALTER TABLE institution.assignment DROP COLUMN notice_template_version;
RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA institution FROM ductus_identity;
