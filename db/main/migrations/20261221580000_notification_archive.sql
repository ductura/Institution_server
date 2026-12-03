-- migrate:up
-- SRV-OBAV-ARHIVA (Ductus#2063, Daniel 3. 12. „da”): the archive, the snooze (until a time) and the
-- muted kinds of notifications are kept per account on the server, so they follow the account on
-- every device. Until now the bell kept them in the browser's localStorage (WEB#1453).
--
-- Expand only: two nullable columns on the store, one new table and one new audit table. A row that
-- exists stays as it is: not archived, not snoozed; an account without a row mutes nothing.
--
--   institution.notification.archived_at    when the recipient put it in the archive; null: not
--   institution.notification.snoozed_until  until when the recipient put it away; null: not
--   institution.notification_muted_kinds    the kinds an account does not want shown, one row per
--                   account; the kinds are a set kept in the order of notification_kind_order()
--   audit.notification_state_event          every change of the three above, with who and when;
--                   append-only, written in the same call as the change it records
--   institution.archive_notification(),     the recipient archives, snoozes or restores one of
--     snooze_notification(),                their own notifications; a repeat that changes
--     restore_notification()                nothing writes nothing (and keeps the first time)
--   institution.notification_states()       the state of the caller's own notifications by id;
--                   an id that is not the caller's own is left out
--   institution.muted_notification_kinds(), the account reads and replaces its own muted kinds
--     set_muted_notification_kinds()
--
-- Who may comes from the relation, never the role (C-23): only the recipient of a notification
-- archives, snoozes, restores or reads its state; an account only reads and sets its own muted
-- kinds. A notification of somebody else, an unknown one, a null id and a 'mentorship_opened'
-- notice (its list gives no archive or snooze) all get the same ZD403,
-- which the API answers with the same 404. The store stays identifiers only (D1): no text, no
-- label. Snoozing is a view of the account's own inbox: it hides nothing from anybody else, sends
-- nothing and never blocks writing or submitting.
--
-- Errors carry no input: ZD401 no session, ZD403 not the caller's own, ZD422 invalid input.
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA institution, audit TO ductus_identity;

SET LOCAL ROLE ductus_identity;

-- Nullable, without a default: no rewrite, and every existing notification is in the inbox.
ALTER TABLE institution.notification ADD COLUMN archived_at timestamptz, ADD COLUMN snoozed_until timestamptz;

-- The kinds of notifications, in a fixed order; muted kinds are kept in this order.
CREATE FUNCTION institution.notification_kind_order() RETURNS text[]
LANGUAGE sql IMMUTABLE SET search_path = ''
AS $$
  SELECT ARRAY['comment_posted', 'assignment_version', 'submission_recorded', 'course_handover',
               'deadline_reminder', 'returned_for_revision', 'mentorship_opened',
               'message_posted', 'slot_requested', 'slot_proposed', 'questionnaire_opened']
$$;
REVOKE ALL ON FUNCTION institution.notification_kind_order() FROM PUBLIC;

-- Known kinds, each once, in the order above; '{}' is none. Null, a null element and a second
-- dimension are not.
CREATE FUNCTION institution.is_notification_kinds(p_kinds text[]) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = ''
AS $$
  SELECT p_kinds IS NOT NULL
     AND coalesce(array_ndims(p_kinds), 1) = 1
     AND p_kinds = ARRAY(SELECT k.kind FROM unnest(institution.notification_kind_order()) WITH ORDINALITY k(kind, n)
                          WHERE k.kind = ANY (p_kinds) ORDER BY k.n)
$$;
REVOKE ALL ON FUNCTION institution.is_notification_kinds(text[]) FROM PUBLIC;

CREATE TABLE institution.notification_muted_kinds (
  user_id uuid PRIMARY KEY,
  institution_id uuid NOT NULL,
  kinds text[] NOT NULL CHECK (institution.is_notification_kinds(kinds)),
  updated_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  FOREIGN KEY (user_id, institution_id) REFERENCES identity.user_account (id, institution_id)
);
CREATE INDEX notification_muted_kinds_institution_idx
  ON institution.notification_muted_kinds (institution_id, user_id);
ALTER TABLE institution.notification_muted_kinds ENABLE ROW LEVEL SECURITY;
ALTER TABLE institution.notification_muted_kinds FORCE ROW LEVEL SECURITY;
-- As the store: only the owner role reaches the rows; the web process only through the functions
-- below, each of which reads and writes the caller's own row and nothing else.
CREATE POLICY notification_muted_kinds_owner ON institution.notification_muted_kinds TO ductus_identity
  USING (true) WITH CHECK (true);

-- Every change of the archive, the snooze and the muted kinds, append-only.
--   archive  notification_id; snoozed_until and kinds null
--   snooze   notification_id and snoozed_until
--   restore  notification_id: out of the archive and no longer snoozed
--   mute     kinds: the account's whole set after the change
CREATE TABLE audit.notification_state_event (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  institution_id uuid NOT NULL REFERENCES identity.institution (id),
  actor_id uuid NOT NULL,
  action text NOT NULL CHECK (action IN ('archive', 'snooze', 'restore', 'mute')),
  -- No foreign key: the trail is append-only and outlives a notification that is removed.
  notification_id uuid,
  snoozed_until timestamptz,
  kinds text[] CHECK (kinds IS NULL OR institution.is_notification_kinds(kinds)),
  occurred_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  CHECK ((action = 'snooze') = (snoozed_until IS NOT NULL)),
  CHECK ((action = 'mute') = (kinds IS NOT NULL)),
  CHECK ((action = 'mute') = (notification_id IS NULL)),
  FOREIGN KEY (actor_id, institution_id) REFERENCES identity.user_account (id, institution_id)
);
CREATE INDEX notification_state_event_actor_idx
  ON audit.notification_state_event (actor_id, institution_id, occurred_at);
CREATE INDEX notification_state_event_notification_idx
  ON audit.notification_state_event (notification_id) WHERE notification_id IS NOT NULL;
CREATE TRIGGER notification_state_event_append_only BEFORE UPDATE OR DELETE
  ON audit.notification_state_event FOR EACH ROW EXECUTE FUNCTION audit.reject_change();
CREATE TRIGGER notification_state_event_no_truncate BEFORE TRUNCATE
  ON audit.notification_state_event FOR EACH STATEMENT EXECUTE FUNCTION audit.reject_change();
ALTER TABLE audit.notification_state_event ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit.notification_state_event FORCE ROW LEVEL SECURITY;
CREATE POLICY notification_state_event_owner ON audit.notification_state_event TO ductus_identity
  USING (true) WITH CHECK (true);

-- The caller's own notification, locked for the change; ZD403 for anything else. No access check
-- of its own beyond the recipient: only the three functions below call it, with the session's user.
-- A 'mentorship_opened' notice is left out (ZD403 like an unknown one): its own list
-- (notifications.mentorship-opened.list.get) gives no archive and no snooze, so a state saved for
-- it could never be read back on another device.
-- The recipient fixes the institution (its foreign key to identity.user_account), so no institution
-- is passed in (U1: an institution is never an input).
CREATE FUNCTION institution.own_notification_for_update(p_user uuid, p_id uuid)
RETURNS TABLE (archived_at timestamptz, snoozed_until timestamptz)
LANGUAGE plpgsql VOLATILE SET search_path = ''
AS $$
BEGIN
  RETURN QUERY
  SELECT n.archived_at, n.snoozed_until FROM institution.notification n
   WHERE n.id = p_id AND n.recipient_id = p_user AND n.kind <> 'mentorship_opened'
     FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
END
$$;
REVOKE ALL ON FUNCTION institution.own_notification_for_update(uuid, uuid) FROM PUBLIC;

-- The recipient puts their own notification in the archive. Archived already: nothing changes and
-- the first time stays.
CREATE FUNCTION institution.archive_notification(p_id uuid) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_user uuid;
  v_institution uuid;
  v_archived timestamptz;
BEGIN
  SELECT r.user_id, r.institution_id INTO v_user, v_institution FROM institution.require_actor() r;
  SELECT s.archived_at INTO v_archived FROM institution.own_notification_for_update(v_user, p_id) s;
  IF v_archived IS NULL THEN
    UPDATE institution.notification n SET archived_at = statement_timestamp()
     WHERE n.id = p_id AND n.recipient_id = v_user AND n.institution_id = v_institution;
    INSERT INTO audit.notification_state_event (institution_id, actor_id, action, notification_id)
    VALUES (v_institution, v_user, 'archive', p_id);
  END IF;
END
$$;

-- The recipient puts their own notification away until p_until: later than now and at most 30 days
-- ahead (the bell offers the next morning). The same time again writes nothing; another replaces it.
CREATE FUNCTION institution.snooze_notification(p_id uuid, p_until timestamptz) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_user uuid;
  v_institution uuid;
  v_until timestamptz;
BEGIN
  SELECT r.user_id, r.institution_id INTO v_user, v_institution FROM institution.require_actor() r;
  IF p_until IS NULL OR p_until <= statement_timestamp() OR p_until > statement_timestamp() + interval '30 days' THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  SELECT s.snoozed_until INTO v_until FROM institution.own_notification_for_update(v_user, p_id) s;
  IF v_until IS DISTINCT FROM p_until THEN
    UPDATE institution.notification n SET snoozed_until = p_until
     WHERE n.id = p_id AND n.recipient_id = v_user AND n.institution_id = v_institution;
    INSERT INTO audit.notification_state_event (institution_id, actor_id, action, notification_id, snoozed_until)
    VALUES (v_institution, v_user, 'snooze', p_id, p_until);
  END IF;
END
$$;

-- The recipient takes their own notification back into the inbox: out of the archive and no longer
-- snoozed. Neither already: nothing changes.
CREATE FUNCTION institution.restore_notification(p_id uuid) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_user uuid;
  v_institution uuid;
  v_archived timestamptz;
  v_until timestamptz;
BEGIN
  SELECT r.user_id, r.institution_id INTO v_user, v_institution FROM institution.require_actor() r;
  SELECT s.archived_at, s.snoozed_until INTO v_archived, v_until
    FROM institution.own_notification_for_update(v_user, p_id) s;
  IF v_archived IS NOT NULL OR v_until IS NOT NULL THEN
    UPDATE institution.notification n SET archived_at = NULL, snoozed_until = NULL
     WHERE n.id = p_id AND n.recipient_id = v_user AND n.institution_id = v_institution;
    INSERT INTO audit.notification_state_event (institution_id, actor_id, action, notification_id)
    VALUES (v_institution, v_user, 'restore', p_id);
  END IF;
END
$$;

-- The archive and the snooze of the caller's own notifications among p_ids; an id that is not the
-- caller's own is left out. A snooze that has passed reads as none. At most 64 ids (a page and more).
CREATE FUNCTION institution.notification_states(p_ids uuid[])
RETURNS TABLE (id uuid, archived_at timestamptz, snoozed_until timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_user uuid;
  v_institution uuid;
BEGIN
  SELECT r.user_id, r.institution_id INTO v_user, v_institution FROM institution.require_actor() r;
  IF p_ids IS NULL OR coalesce(cardinality(p_ids), 0) > 64 THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  RETURN QUERY
  SELECT n.id, n.archived_at,
         CASE WHEN n.snoozed_until > statement_timestamp() THEN n.snoozed_until END
    FROM institution.notification n
   WHERE n.id = ANY (p_ids) AND n.recipient_id = v_user AND n.institution_id = v_institution;
END
$$;

-- The caller's own muted kinds; '{}' when the account never muted any.
CREATE FUNCTION institution.muted_notification_kinds() RETURNS text[]
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_user uuid;
  v_institution uuid;
  v_kinds text[];
BEGIN
  SELECT r.user_id, r.institution_id INTO v_user, v_institution FROM institution.require_actor() r;
  SELECT m.kinds INTO v_kinds FROM institution.notification_muted_kinds m
   WHERE m.user_id = v_user AND m.institution_id = v_institution;
  RETURN coalesce(v_kinds, '{}');
END
$$;

-- The account replaces its own muted kinds with p_kinds (any order, each once; kept in the fixed
-- order) and gets them back. The set in force again writes nothing.
CREATE FUNCTION institution.set_muted_notification_kinds(p_kinds text[]) RETURNS text[]
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_user uuid;
  v_institution uuid;
  v_kinds text[];
  v_current text[];
BEGIN
  SELECT r.user_id, r.institution_id INTO v_user, v_institution FROM institution.require_actor() r;
  IF p_kinds IS NULL OR coalesce(array_ndims(p_kinds), 1) <> 1 OR array_position(p_kinds, NULL) IS NOT NULL THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  v_kinds := ARRAY(SELECT k.kind FROM unnest(institution.notification_kind_order()) WITH ORDINALITY k(kind, n)
                    WHERE k.kind = ANY (p_kinds) ORDER BY k.n);
  -- An unknown kind or one named twice leaves a shorter canonical list.
  IF cardinality(v_kinds) <> cardinality(p_kinds) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  -- One account changes its own set; the lock keeps two tabs from both writing the same change.
  PERFORM pg_advisory_xact_lock(hashtextextended('institution.notification_muted_kinds:' || v_user, 0));
  SELECT m.kinds INTO v_current FROM institution.notification_muted_kinds m
   WHERE m.user_id = v_user AND m.institution_id = v_institution;
  IF coalesce(v_current, '{}') IS DISTINCT FROM v_kinds THEN
    INSERT INTO institution.notification_muted_kinds AS m (user_id, institution_id, kinds)
    VALUES (v_user, v_institution, v_kinds)
    ON CONFLICT (user_id) DO UPDATE SET kinds = EXCLUDED.kinds, updated_at = statement_timestamp()
      WHERE m.institution_id = EXCLUDED.institution_id;
    INSERT INTO audit.notification_state_event (institution_id, actor_id, action, kinds)
    VALUES (v_institution, v_user, 'mute', v_kinds);
  END IF;
  RETURN v_kinds;
END
$$;

REVOKE ALL ON FUNCTION institution.archive_notification(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION institution.snooze_notification(uuid, timestamptz) FROM PUBLIC;
REVOKE ALL ON FUNCTION institution.restore_notification(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION institution.notification_states(uuid[]) FROM PUBLIC;
REVOKE ALL ON FUNCTION institution.muted_notification_kinds() FROM PUBLIC;
REVOKE ALL ON FUNCTION institution.set_muted_notification_kinds(text[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION institution.archive_notification(uuid) TO ductus_app;
GRANT EXECUTE ON FUNCTION institution.snooze_notification(uuid, timestamptz) TO ductus_app;
GRANT EXECUTE ON FUNCTION institution.restore_notification(uuid) TO ductus_app;
GRANT EXECUTE ON FUNCTION institution.notification_states(uuid[]) TO ductus_app;
GRANT EXECUTE ON FUNCTION institution.muted_notification_kinds() TO ductus_app;
GRANT EXECUTE ON FUNCTION institution.set_muted_notification_kinds(text[]) TO ductus_app;

SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA institution, audit FROM ductus_identity;

-- migrate:down
-- Local only: staging and production migrate forward (docs/BACKEND.md 6).
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA institution, audit TO ductus_identity;
SET LOCAL ROLE ductus_identity;
DROP FUNCTION institution.set_muted_notification_kinds(text[]);
DROP FUNCTION institution.muted_notification_kinds();
DROP FUNCTION institution.notification_states(uuid[]);
DROP FUNCTION institution.restore_notification(uuid);
DROP FUNCTION institution.snooze_notification(uuid, timestamptz);
DROP FUNCTION institution.archive_notification(uuid);
DROP FUNCTION institution.own_notification_for_update(uuid, uuid);
DROP TABLE audit.notification_state_event;
DROP TABLE institution.notification_muted_kinds;
DROP FUNCTION institution.is_notification_kinds(text[]);
DROP FUNCTION institution.notification_kind_order();
ALTER TABLE institution.notification DROP COLUMN snoozed_until, DROP COLUMN archived_at;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA institution, audit FROM ductus_identity;
