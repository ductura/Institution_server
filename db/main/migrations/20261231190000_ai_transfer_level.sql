-- migrate:up
-- R-9: the level of AI help that applied when assistant text was transferred
-- into a work, and the transfers the replay of a work names.
--
--   assistant.ai_transfer.level_key, level_name_hr
--                                written with the transfer, by the database
--   app.read_work_ai_transfers   the student of the work or its teacher reads
--                                the transfers named by the record the replay
--                                shows that caller
--
-- The level is that of the narrower of the course and the assignment version
-- in force, as assistant.policy_allows decides what is allowed: the course's
-- level while the assignment keeps the course's policy, else the level whose
-- key is the assignment's policy (a level of the template; also a mentored
-- work, which has no course). As in institution.course_ai_level, the stored
-- level comes before the template's. The name is copied, because a level may be
-- renamed later. No level of that key and policy leaves both columns NULL.
--
-- A transfer recorded before this migration keeps NULL: its level is unknown
-- and is never derived from today's settings. The signed record
-- (record_text, record_sha256) does not carry the level and does not change.
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA assistant TO ductus_identity;
GRANT CREATE ON SCHEMA app TO ductus_evidence, ductus_identity;
SET LOCAL ROLE ductus_identity;

ALTER TABLE assistant.ai_transfer ADD COLUMN level_key text
  CHECK (level_key ~ '^[a-z][a-z0-9_-]{0,39}$');
ALTER TABLE assistant.ai_transfer ADD COLUMN level_name_hr text
  CHECK ((level_name_hr IS NULL) = (level_key IS NULL)
         AND length(level_name_hr) <= 80 AND institution.is_plain_label(level_name_hr));

-- Every way of writing a transfer gets the level here; a given one is replaced.
CREATE FUNCTION assistant.ai_transfer_level() RETURNS trigger
LANGUAGE plpgsql SET search_path = ''
AS $$
BEGIN
  NEW.level_key := NULL;
  NEW.level_name_hr := NULL;
  SELECT x.key, x.name_hr INTO NEW.level_key, NEW.level_name_hr
    FROM assistant.conversation k
    JOIN institution.assignment a ON a.id = k.assignment_id AND a.institution_id = k.institution_id
    JOIN institution.assignment_version v ON v.assignment_id = a.id AND v.version_no = a.current_version
    LEFT JOIN institution.course c ON c.id = a.course_id AND c.institution_id = a.institution_id
   CROSS JOIN LATERAL (
     SELECT CASE WHEN institution.ai_policy_rank(c.ai_policy) <= institution.ai_policy_rank(v.ai_policy)
                 THEN c.ai_policy ELSE v.ai_policy END AS policy) e
   CROSS JOIN LATERAL (
     SELECT CASE WHEN e.policy = c.ai_policy THEN coalesce(c.ai_level_key, e.policy) ELSE e.policy END AS key) w
    JOIN LATERAL (
     SELECT l.key, l.name_hr, l.ai_policy, 1 AS n FROM institution.ai_level l
      WHERE l.institution_id = NEW.institution_id AND l.key = w.key
     UNION ALL
     SELECT t.key, t.name_hr, t.ai_policy, 2 FROM institution.ai_level_template() t WHERE t.key = w.key
     ORDER BY n LIMIT 1) x ON x.ai_policy = e.policy
   WHERE k.id = NEW.conversation_id AND k.institution_id = NEW.institution_id;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION assistant.ai_transfer_level() FROM PUBLIC;
CREATE TRIGGER ai_transfer_level BEFORE INSERT ON assistant.ai_transfer
  FOR EACH ROW EXECUTE FUNCTION assistant.ai_transfer_level();

-- The transfers the given segments of this document name.
SET LOCAL ROLE ductus_evidence;
CREATE FUNCTION app.replay_transfer_ids(p_document_id text, p_segment_hashes text[])
RETURNS TABLE (transfer_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT l.ai_transfer_id
    FROM app.current_actor() a
    JOIN evidence.package p ON p.institution_id = a.institution_id
    JOIN evidence.segment s ON s.evidence_package_id = p.id AND s.institution_id = p.institution_id
    JOIN evidence.segment_ai_transfer l
      ON l.segment_id = s.id AND l.evidence_package_id = s.evidence_package_id AND l.institution_id = s.institution_id
   WHERE p.document_id = p_document_id
     AND (s.segment_hash IN (SELECT h.segment_hash FROM pg_catalog.unnest(p_segment_hashes) AS h (segment_hash))) IS TRUE
$$;
REVOKE ALL ON FUNCTION app.replay_transfer_ids(text, text[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.replay_transfer_ids(text, text[]) TO ductus_identity;

-- The relation is that of the replay (collaboration.actor_role), so a former
-- member of a team, an admin and a teacher of another course are refused, and
-- the record ends where that caller's replay ends. No rows means that this
-- record names no transfer; every refusal is ZD403, never an empty answer.
SET LOCAL ROLE ductus_identity;
CREATE FUNCTION app.read_work_ai_transfers(p_document_id text)
RETURNS TABLE (ai_transfer_id uuid, transferred_at timestamptz, level_key text, level_name_hr text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_actor record;
  v_scope record;
BEGIN
  SELECT * INTO v_actor FROM institution.require_actor();
  SELECT * INTO v_scope FROM collaboration.document_scope(p_document_id);
  IF v_scope.institution_id IS DISTINCT FROM v_actor.institution_id
     OR collaboration.actor_role(v_scope.institution_id, v_scope.assignment_id, v_scope.principal_id) IS NULL THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  RETURN QUERY
    SELECT t.transfer_id, t.transferred_at, t.level_key, t.level_name_hr
      FROM app.process_summary_record(p_document_id) r
     CROSS JOIN LATERAL app.replay_transfer_ids(p_document_id, r.segment_hashes) i
      JOIN assistant.ai_transfer t
        ON t.transfer_id = i.transfer_id AND t.document_id = p_document_id
       AND t.institution_id = v_scope.institution_id
     ORDER BY t.transferred_at, t.transfer_id;
END
$$;
REVOKE ALL ON FUNCTION app.read_work_ai_transfers(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.read_work_ai_transfers(text) TO ductus_app;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_evidence, ductus_identity;
REVOKE CREATE ON SCHEMA assistant FROM ductus_identity;

-- migrate:down
-- Local only; staging and production only go forward (docs/BACKEND.md §6).
SET LOCAL ROLE ductus_identity;
DROP FUNCTION app.read_work_ai_transfers(text);
SET LOCAL ROLE ductus_evidence;
DROP FUNCTION app.replay_transfer_ids(text, text[]);
SET LOCAL ROLE ductus_identity;
DROP TRIGGER ai_transfer_level ON assistant.ai_transfer;
DROP FUNCTION assistant.ai_transfer_level();
ALTER TABLE assistant.ai_transfer DROP COLUMN level_name_hr;
ALTER TABLE assistant.ai_transfer DROP COLUMN level_key;
RESET ROLE;
