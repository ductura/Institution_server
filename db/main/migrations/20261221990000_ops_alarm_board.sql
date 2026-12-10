-- migrate:up
-- NF-O-ALARMI-SRV (Ductus#2064; orchestrator 6. 12. 2026.): the operator's
-- board of alarms and incidents over identity.ops_alarm (20261114100000).
--
--   identity.ops_incident  one incident: opened by the operator, with a state,
--                       a time and possibly a public message for the
--                       institutions (all of them, or one). Its state moves
--                       until "resolved", then it is closed for good; nothing
--                       is deleted or truncated, for the owner too.
--   audit.ops_journal   the operator's journal, append-only (audit.reject_change):
--                       one row per acknowledged alarm, per opened incident
--                       and per update of an incident, with the operator's
--                       account, the state, the note and the public message
--                       as they were written.
--
--   app.operator_ops_alarms(limit)            the alarms, open first, then the
--                       closed ones, newest first, each with its acknowledgment.
--   app.operator_ops_alarm_acknowledge(alarm) the operator acknowledges an
--                       alarm; an acknowledged one stays as it was (changed false).
--   app.operator_ops_incident_open(...)       opens an incident. Its audience
--                       (p_audience) is the institution the public message is
--                       for, chosen by the operator, never the caller's own
--                       scope (U1 holds: the caller's institution is never an
--                       input; the operator acts above every institution).
--   app.operator_ops_incident_update(...)     a new state, note and public
--                       message of an incident that is not resolved.
--   app.operator_ops_incidents(limit)         the incidents, newest first.
--   app.operator_ops_journal(limit)           the journal, newest first.
--   app.my_ops_notices()                      the public messages for the
--                       caller's institution: those for every institution and
--                       those for its own, never another's, and never a note.
--
-- Alarms stay what ops_alarm holds: a kind of the system (availability,
-- copies, errors) and its times, never a person's behaviour (PRODUCT §5).
-- The incident names no person, work or submission either: an institution at
-- most, and the operator only by internal id in the journal. The texts are the
-- operator's own words about the platform; the notes never leave the
-- operator's routes. Nothing here reads the content of a work (PRODUCT §3).
--
-- Operator: an account with a row in identity.platform_operator in force,
-- identity.infrastructure_operator() (20261221910000), behind steps 3 and 8 of
-- the pipeline. The institution of a notice reader is its session's
-- (app.current_actor), never an input.
--
-- Errors carry no input: ZD401 no session, ZD403 not an operator, ZD404 no
-- alarm, incident or institution of that id, ZD409 the incident is resolved,
-- ZD422 invalid input.
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA identity, audit, app TO ductus_identity;
SET LOCAL ROLE ductus_identity;

-- No foreign keys: an incident must never block the deletion of an
-- institution or an alarm. The RPCs only write ids that exist.
CREATE TABLE identity.ops_incident (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- NULL: the incident concerns every institution.
  institution_id uuid,
  alarm_id uuid,
  state text NOT NULL CHECK (state IN ('investigating', 'identified', 'monitoring', 'resolved')),
  public_message text CHECK (
    pg_catalog.char_length(public_message) BETWEEN 1 AND 500
    AND public_message !~ '[\x01-\x09\x0b-\x1f\x7f]'
    AND public_message = pg_catalog.btrim(public_message)),
  opened_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  resolved_at timestamptz,
  CHECK (updated_at >= opened_at),
  CHECK ((state = 'resolved') = (resolved_at IS NOT NULL)),
  CHECK (resolved_at IS NULL OR resolved_at = updated_at)
);
CREATE INDEX ops_incident_time_idx ON identity.ops_incident (opened_at DESC, id);
CREATE INDEX ops_incident_institution_idx ON identity.ops_incident (institution_id, updated_at DESC);

-- An incident moves while it is not resolved; its id, institution, alarm and
-- opening never change, and nothing is deleted or truncated.
CREATE FUNCTION identity.ops_incident_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'UPDATE'
     AND NEW.id = OLD.id
     AND NEW.institution_id IS NOT DISTINCT FROM OLD.institution_id
     AND NEW.alarm_id IS NOT DISTINCT FROM OLD.alarm_id
     AND NEW.opened_at = OLD.opened_at
     AND OLD.resolved_at IS NULL
     AND NEW.updated_at >= OLD.updated_at THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
END
$$;
CREATE TRIGGER ops_incident_guard BEFORE UPDATE OR DELETE ON identity.ops_incident
  FOR EACH ROW EXECUTE FUNCTION identity.ops_incident_guard();
CREATE TRIGGER ops_incident_no_truncate BEFORE TRUNCATE ON identity.ops_incident
  FOR EACH STATEMENT EXECUTE FUNCTION identity.ops_incident_guard();

ALTER TABLE identity.ops_incident ENABLE ROW LEVEL SECURITY;
ALTER TABLE identity.ops_incident FORCE ROW LEVEL SECURITY;
CREATE POLICY ops_incident_owner ON identity.ops_incident
  TO ductus_identity USING (true) WITH CHECK (true);
REVOKE ALL ON identity.ops_incident FROM PUBLIC, ductus_app;

-- operator_id has no foreign key: the operator's account may belong to any
-- institution, and a journal row must never block a deletion.
CREATE TABLE audit.ops_journal (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind text NOT NULL CHECK (kind IN ('alarm_acknowledged', 'incident_opened', 'incident_updated')),
  alarm_id uuid,
  incident_id uuid,
  state text CHECK (state IN ('investigating', 'identified', 'monitoring', 'resolved')),
  note text CHECK (
    pg_catalog.char_length(note) BETWEEN 1 AND 2000
    AND note !~ '[\x01-\x09\x0b-\x1f\x7f]'
    AND note = pg_catalog.btrim(note)),
  public_message text CHECK (
    pg_catalog.char_length(public_message) BETWEEN 1 AND 500
    AND public_message !~ '[\x01-\x09\x0b-\x1f\x7f]'
    AND public_message = pg_catalog.btrim(public_message)),
  operator_id uuid NOT NULL,
  occurred_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  -- An acknowledgment names its alarm and nothing else; an incident row names
  -- its incident, its state and its note.
  CHECK (CASE kind
           WHEN 'alarm_acknowledged' THEN alarm_id IS NOT NULL AND incident_id IS NULL
             AND state IS NULL AND note IS NULL AND public_message IS NULL
           ELSE incident_id IS NOT NULL AND state IS NOT NULL AND note IS NOT NULL
         END)
);
-- One acknowledgment per alarm.
CREATE UNIQUE INDEX ops_journal_alarm_acknowledged
  ON audit.ops_journal (alarm_id) WHERE kind = 'alarm_acknowledged';
CREATE INDEX ops_journal_time_idx ON audit.ops_journal (occurred_at DESC, id);
CREATE TRIGGER ops_journal_append_only
  BEFORE UPDATE OR DELETE ON audit.ops_journal
  FOR EACH ROW EXECUTE FUNCTION audit.reject_change();
CREATE TRIGGER ops_journal_no_truncate
  BEFORE TRUNCATE ON audit.ops_journal
  FOR EACH STATEMENT EXECUTE FUNCTION audit.reject_change();

ALTER TABLE audit.ops_journal ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit.ops_journal FORCE ROW LEVEL SECURITY;
CREATE POLICY ops_journal_owner ON audit.ops_journal
  TO ductus_identity USING (true) WITH CHECK (true);
REVOKE ALL ON audit.ops_journal FROM PUBLIC, ductus_app;

-- A text of the operator: NULL, or trimmed, 1 to p_max characters, no control
-- character but the line feed. Anything else is ZD422.
CREATE FUNCTION identity.ops_text_valid(p_text text, p_max integer) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = ''
AS $$
  SELECT p_text IS NULL
      OR (pg_catalog.char_length(p_text) BETWEEN 1 AND p_max
          AND p_text !~ '[\x01-\x09\x0b-\x1f\x7f]'
          AND p_text = pg_catalog.btrim(p_text))
$$;

-- p_limit 1 to 1001, so a caller can ask one more than it shows and know more exist.
CREATE FUNCTION app.operator_ops_alarms(p_limit integer)
RETURNS TABLE (alarm_id uuid, kind text, category text, first_raised_at timestamptz,
               last_raised_at timestamptz, raise_count integer, resolved_at timestamptz,
               acknowledged_at timestamptz, acknowledged_by uuid)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  PERFORM identity.infrastructure_operator();
  IF p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 1001 THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  RETURN QUERY
  SELECT a.id, a.kind, a.category,
         pg_catalog.date_trunc('milliseconds', a.first_raised_at),
         pg_catalog.date_trunc('milliseconds', a.last_raised_at),
         a.raise_count,
         pg_catalog.date_trunc('milliseconds', a.resolved_at),
         pg_catalog.date_trunc('milliseconds', j.occurred_at),
         j.operator_id
    FROM identity.ops_alarm a
    LEFT JOIN audit.ops_journal j ON j.kind = 'alarm_acknowledged' AND j.alarm_id = a.id
   ORDER BY (a.resolved_at IS NULL) DESC, a.last_raised_at DESC, a.id
   LIMIT p_limit;
END
$$;

CREATE FUNCTION app.operator_ops_alarm_acknowledge(p_alarm_id uuid)
RETURNS TABLE (alarm_id uuid, acknowledged_at timestamptz, acknowledged_by uuid,
               changed boolean, operator_id uuid)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
#variable_conflict use_column
DECLARE
  v_operator uuid;
  v_row audit.ops_journal;
BEGIN
  v_operator := identity.infrastructure_operator();
  IF p_alarm_id IS NULL THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM identity.ops_alarm a WHERE a.id = p_alarm_id) THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;
  -- Two parallel acknowledgments give one journal row: the second finds it.
  INSERT INTO audit.ops_journal (kind, alarm_id, operator_id)
  VALUES ('alarm_acknowledged', p_alarm_id, v_operator)
  ON CONFLICT (alarm_id) WHERE kind = 'alarm_acknowledged' DO NOTHING
  RETURNING * INTO v_row;
  IF v_row.id IS NOT NULL THEN
    RETURN QUERY SELECT p_alarm_id, pg_catalog.date_trunc('milliseconds', v_row.occurred_at),
                        v_operator, true, v_operator;
    RETURN;
  END IF;
  RETURN QUERY
  SELECT p_alarm_id, pg_catalog.date_trunc('milliseconds', j.occurred_at), j.operator_id, false, v_operator
    FROM audit.ops_journal j
   WHERE j.kind = 'alarm_acknowledged' AND j.alarm_id = p_alarm_id;
END
$$;

CREATE FUNCTION app.operator_ops_incident_open(p_audience uuid, p_alarm_id uuid,
                                               p_state text, p_note text, p_public_message text)
RETURNS TABLE (incident_id uuid, institution_id uuid, alarm_id uuid, state text,
               public_message text, opened_at timestamptz, updated_at timestamptz,
               resolved_at timestamptz, operator_id uuid)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_operator uuid;
  v_incident identity.ops_incident;
  v_now timestamptz := pg_catalog.clock_timestamp();
BEGIN
  v_operator := identity.infrastructure_operator();
  -- An incident opens unresolved and always with a note.
  IF p_state IS NULL OR p_state NOT IN ('investigating', 'identified', 'monitoring')
     OR p_note IS NULL OR NOT identity.ops_text_valid(p_note, 2000)
     OR NOT identity.ops_text_valid(p_public_message, 500) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  IF p_audience IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM identity.institution i WHERE i.id = p_audience) THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;
  IF p_alarm_id IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM identity.ops_alarm a WHERE a.id = p_alarm_id) THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;
  INSERT INTO identity.ops_incident (institution_id, alarm_id, state, public_message, opened_at, updated_at)
  VALUES (p_audience, p_alarm_id, p_state, p_public_message, v_now, v_now)
  RETURNING * INTO v_incident;
  INSERT INTO audit.ops_journal (kind, incident_id, state, note, public_message, operator_id, occurred_at)
  VALUES ('incident_opened', v_incident.id, p_state, p_note, p_public_message, v_operator,
          v_incident.opened_at);
  RETURN QUERY SELECT v_incident.id, v_incident.institution_id, v_incident.alarm_id, v_incident.state,
                      v_incident.public_message,
                      pg_catalog.date_trunc('milliseconds', v_incident.opened_at),
                      pg_catalog.date_trunc('milliseconds', v_incident.updated_at),
                      NULL::timestamptz, v_operator;
END
$$;

CREATE FUNCTION app.operator_ops_incident_update(p_incident_id uuid, p_state text, p_note text,
                                                 p_public_message text)
RETURNS TABLE (incident_id uuid, institution_id uuid, alarm_id uuid, state text,
               public_message text, opened_at timestamptz, updated_at timestamptz,
               resolved_at timestamptz, operator_id uuid)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_operator uuid;
  v_incident identity.ops_incident;
  v_now timestamptz;
BEGIN
  v_operator := identity.infrastructure_operator();
  IF p_incident_id IS NULL
     OR p_state IS NULL OR p_state NOT IN ('investigating', 'identified', 'monitoring', 'resolved')
     OR p_note IS NULL OR NOT identity.ops_text_valid(p_note, 2000)
     OR NOT identity.ops_text_valid(p_public_message, 500) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  -- The row lock serialises updates of one incident.
  SELECT * INTO v_incident FROM identity.ops_incident i WHERE i.id = p_incident_id FOR UPDATE;
  IF v_incident.id IS NULL THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;
  IF v_incident.resolved_at IS NOT NULL THEN
    RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
  END IF;
  v_now := greatest(pg_catalog.clock_timestamp(), v_incident.updated_at);
  UPDATE identity.ops_incident i
     SET state = p_state,
         public_message = p_public_message,
         updated_at = v_now,
         resolved_at = CASE WHEN p_state = 'resolved' THEN v_now END
   WHERE i.id = p_incident_id
  RETURNING * INTO v_incident;
  INSERT INTO audit.ops_journal (kind, incident_id, state, note, public_message, operator_id, occurred_at)
  VALUES ('incident_updated', v_incident.id, p_state, p_note, p_public_message, v_operator, v_now);
  RETURN QUERY SELECT v_incident.id, v_incident.institution_id, v_incident.alarm_id, v_incident.state,
                      v_incident.public_message,
                      pg_catalog.date_trunc('milliseconds', v_incident.opened_at),
                      pg_catalog.date_trunc('milliseconds', v_incident.updated_at),
                      pg_catalog.date_trunc('milliseconds', v_incident.resolved_at), v_operator;
END
$$;

CREATE FUNCTION app.operator_ops_incidents(p_limit integer)
RETURNS TABLE (incident_id uuid, institution_id uuid, alarm_id uuid, state text,
               public_message text, opened_at timestamptz, updated_at timestamptz,
               resolved_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  PERFORM identity.infrastructure_operator();
  IF p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 1001 THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  RETURN QUERY
  SELECT i.id, i.institution_id, i.alarm_id, i.state, i.public_message,
         pg_catalog.date_trunc('milliseconds', i.opened_at),
         pg_catalog.date_trunc('milliseconds', i.updated_at),
         pg_catalog.date_trunc('milliseconds', i.resolved_at)
    FROM identity.ops_incident i
   ORDER BY i.opened_at DESC, i.id
   LIMIT p_limit;
END
$$;

CREATE FUNCTION app.operator_ops_journal(p_limit integer)
RETURNS TABLE (entry_id uuid, kind text, alarm_id uuid, incident_id uuid, state text, note text,
               public_message text, operator_id uuid, occurred_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  PERFORM identity.infrastructure_operator();
  IF p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 1001 THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  RETURN QUERY
  SELECT j.id, j.kind, j.alarm_id, j.incident_id, j.state, j.note, j.public_message, j.operator_id,
         pg_catalog.date_trunc('milliseconds', j.occurred_at)
    FROM audit.ops_journal j
   ORDER BY j.occurred_at DESC, j.id
   LIMIT p_limit;
END
$$;

-- The public messages for the caller's institution: incidents with a message
-- that are not resolved or were resolved within the last 7 days, for every
-- institution or for the caller's own, newest first, at most 50. Never a
-- note, an alarm or the operator. ZD401 without a session.
CREATE FUNCTION app.my_ops_notices()
RETURNS TABLE (incident_id uuid, everyone boolean, state text, public_message text,
               opened_at timestamptz, updated_at timestamptz, resolved_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_user uuid;
  v_institution uuid;
BEGIN
  SELECT a.user_id, a.institution_id INTO v_user, v_institution FROM app.current_actor() a;
  IF v_user IS NULL OR v_institution IS NULL THEN
    RAISE EXCEPTION 'not authenticated' USING ERRCODE = 'ZD401';
  END IF;
  RETURN QUERY
  SELECT i.id, i.institution_id IS NULL, i.state, i.public_message,
         pg_catalog.date_trunc('milliseconds', i.opened_at),
         pg_catalog.date_trunc('milliseconds', i.updated_at),
         pg_catalog.date_trunc('milliseconds', i.resolved_at)
    FROM identity.ops_incident i
   WHERE i.public_message IS NOT NULL
     AND (i.institution_id IS NULL OR i.institution_id = v_institution)
     AND (i.resolved_at IS NULL OR i.resolved_at > pg_catalog.now() - interval '7 days')
   ORDER BY i.updated_at DESC, i.id
   LIMIT 50;
END
$$;

REVOKE ALL ON FUNCTION
  identity.ops_incident_guard(),
  identity.ops_text_valid(text, integer),
  app.operator_ops_alarms(integer),
  app.operator_ops_alarm_acknowledge(uuid),
  app.operator_ops_incident_open(uuid, uuid, text, text, text),
  app.operator_ops_incident_update(uuid, text, text, text),
  app.operator_ops_incidents(integer),
  app.operator_ops_journal(integer),
  app.my_ops_notices()
FROM PUBLIC;
GRANT EXECUTE ON FUNCTION
  app.operator_ops_alarms(integer),
  app.operator_ops_alarm_acknowledge(uuid),
  app.operator_ops_incident_open(uuid, uuid, text, text, text),
  app.operator_ops_incident_update(uuid, text, text, text),
  app.operator_ops_incidents(integer),
  app.operator_ops_journal(integer),
  app.my_ops_notices()
TO ductus_app;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA identity, audit, app FROM ductus_identity;

-- migrate:down
-- Local only; staging and production only go forward (docs/BACKEND.md §6).
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA identity, audit, app TO ductus_identity;
SET LOCAL ROLE ductus_identity;
DROP FUNCTION app.my_ops_notices();
DROP FUNCTION app.operator_ops_journal(integer);
DROP FUNCTION app.operator_ops_incidents(integer);
DROP FUNCTION app.operator_ops_incident_update(uuid, text, text, text);
DROP FUNCTION app.operator_ops_incident_open(uuid, uuid, text, text, text);
DROP FUNCTION app.operator_ops_alarm_acknowledge(uuid);
DROP FUNCTION app.operator_ops_alarms(integer);
DROP FUNCTION identity.ops_text_valid(text, integer);
DROP TABLE audit.ops_journal;
DROP TABLE identity.ops_incident;
DROP FUNCTION identity.ops_incident_guard();
RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA identity, audit, app FROM ductus_identity;
