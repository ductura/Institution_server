-- migrate:up
-- POST-SRV-MOJI-PODACI (Daniel 12. 12. 2026., settings and sounds): the
-- download of "my data" for every role (GDPR art. 15 and 20). The signed-in
-- person asks for it (profile.my-data-exports.post) and downloads it once
-- through a one-time link (profile.my-data-export.get), as the student data
-- export (20261210100000, 20261223400000) does: the server makes the token,
-- hands it to the person in the answer of the request only, and this table
-- keeps only its SHA-256 while the link is open.
--
-- Unlike the export of works, nothing here waits for a worker: every part of
-- the package is a few rows of the main database, so the request is ready at
-- once and the package is read when the link is used, in the same transaction
-- that uses it. Nothing is stored beside the row: no file, no copy of the data.
--
-- The package holds only the person's own data, read for the person of the
-- export row, never for a parameter:
--   profile          the name, the institution, the roles in force, the
--                    interface language and when the account was made
--   settings         the person's own personal settings (level personal)
--   settingsHistory  every change of those settings from settings.change; a
--                    change the person did not make (a higher bound removed
--                    a value) says so, never who made it
--   notifications    the kind and the times of each own notification, never
--                    its target or another person's identifier
--   messages         the messages the person wrote (PORUKE-SRV): the
--                    conversation, its kind, the time and the text; never a
--                    message of another member, a member or a group title
-- It does not hold the works (NF-S-IZVOZ-SVE-SRV) nor the registry office's
-- export (SRV-1307).
--
-- Limits: one open export per person (the link not yet used and not expired)
-- and at most 3 requests within 24 hours. A link past its 24 hours expires on
-- the person's next request, or is refused (ZD410) when used.
--
--   app.my_data_export             the requests; forced RLS with only the
--                                  owner's policy, no privilege for any other role
--   app.request_my_data_export     ductus_app: the person asks
--   app.consume_my_data_export     ductus_app: the one-time link and the package
--   app.my_data_export_contents    private: the package of one person
--
-- Errors carry no input: ZD401 no session, ZD409 an open export, ZD410 the
-- link is unknown, used or expired, ZD422 invalid input, ZD429 the daily limit.
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA app TO ductus_identity;
GRANT CREATE ON SCHEMA settings TO ductus_identity;
SET LOCAL ROLE ductus_identity;

-- The token is never stored: token_hash is its SHA-256, kept only while the
-- link is open and cleared when it is used or expires. Each state fixes which
-- columns are set.
CREATE TABLE app.my_data_export (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  institution_id uuid NOT NULL,
  user_id uuid NOT NULL,
  status text NOT NULL DEFAULT 'ready' CHECK (status IN ('ready', 'downloaded', 'expired')),
  requested_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  token_hash bytea CHECK (octet_length(token_hash) = 32),
  downloaded_at timestamptz,
  expired_at timestamptz,
  CHECK (expires_at = requested_at + interval '24 hours'),
  CHECK ((status = 'ready') = (token_hash IS NOT NULL)),
  CHECK ((status = 'downloaded') = (downloaded_at IS NOT NULL)),
  CHECK ((status = 'expired') = (expired_at IS NOT NULL)),
  FOREIGN KEY (user_id, institution_id) REFERENCES identity.user_account (id, institution_id)
);
CREATE UNIQUE INDEX my_data_export_token_idx ON app.my_data_export (token_hash) WHERE token_hash IS NOT NULL;
-- One open export per person at a time.
CREATE UNIQUE INDEX my_data_export_open_idx ON app.my_data_export (user_id, institution_id) WHERE status = 'ready';
-- The daily count and the foreign key.
CREATE INDEX my_data_export_user_idx ON app.my_data_export (user_id, institution_id, requested_at);

-- Only forward: ready -> downloaded | expired. Nothing else changes, and the
-- token hash may only be cleared.
CREATE FUNCTION app.my_data_export_forward_only() RETURNS trigger
LANGUAGE plpgsql SET search_path = ''
AS $$
BEGIN
  IF OLD.status <> 'ready' OR NEW.status NOT IN ('downloaded', 'expired') OR NEW.token_hash IS NOT NULL
     OR (NEW.id, NEW.institution_id, NEW.user_id, NEW.requested_at, NEW.expires_at)
        IS DISTINCT FROM (OLD.id, OLD.institution_id, OLD.user_id, OLD.requested_at, OLD.expires_at)
  THEN
    RAISE EXCEPTION 'append-only row' USING ERRCODE = 'ZD403';
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION app.my_data_export_forward_only() FROM PUBLIC;

CREATE TRIGGER my_data_export_forward_only BEFORE UPDATE ON app.my_data_export
  FOR EACH ROW EXECUTE FUNCTION app.my_data_export_forward_only();
-- A statement trigger, so a DELETE fails even when RLS or its WHERE leaves no row.
CREATE TRIGGER my_data_export_no_delete BEFORE DELETE ON app.my_data_export
  FOR EACH STATEMENT EXECUTE FUNCTION app.refuse_student_data_export_removal();
CREATE TRIGGER my_data_export_no_truncate BEFORE TRUNCATE ON app.my_data_export
  FOR EACH STATEMENT EXECUTE FUNCTION app.refuse_student_data_export_removal();

ALTER TABLE app.my_data_export ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.my_data_export FORCE ROW LEVEL SECURITY;
CREATE POLICY my_data_export_owner ON app.my_data_export TO ductus_identity USING (true) WITH CHECK (true);

-- The history of the personal settings is read by person; settings.change had
-- only the index by key. The table is small and only this migration runs on
-- it, so the index is built at once.
-- squawk-ignore require-concurrent-index-creation
CREATE INDEX change_personal_user ON settings.change (user_id, changed_at) WHERE level = 'personal';

-- The person of the session asks for their data, with the SHA-256 of the
-- link's token the server made. One open export at a time (ZD409) and at most
-- 3 requests within 24 hours (ZD429). The institution and the person come
-- from the session only. Returns the export and when its link expires.
CREATE FUNCTION app.request_my_data_export(p_token_hash bytea)
RETURNS TABLE (export_id uuid, expires_at timestamptz)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_user uuid;
  v_institution uuid;
  v_at timestamptz := pg_catalog.now();
  v_id uuid;
BEGIN
  SELECT a.user_id, a.institution_id INTO v_user, v_institution FROM institution.require_actor() a;
  IF p_token_hash IS NULL OR pg_catalog.octet_length(p_token_hash) <> 32 THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  -- A link past its 24 hours no longer holds the open slot.
  UPDATE app.my_data_export e SET status = 'expired', expired_at = v_at, token_hash = NULL
   WHERE e.user_id = v_user AND e.institution_id = v_institution AND e.status = 'ready' AND e.expires_at <= v_at;
  IF EXISTS (SELECT 1 FROM app.my_data_export e
              WHERE e.user_id = v_user AND e.institution_id = v_institution AND e.status = 'ready') THEN
    RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
  END IF;
  IF (SELECT count(*) FROM app.my_data_export e
       WHERE e.user_id = v_user AND e.institution_id = v_institution
         AND e.requested_at > v_at - interval '24 hours') >= 3 THEN
    RAISE EXCEPTION 'too many' USING ERRCODE = 'ZD429';
  END IF;
  INSERT INTO app.my_data_export (institution_id, user_id, requested_at, expires_at, token_hash)
  VALUES (v_institution, v_user, v_at, v_at + interval '24 hours', p_token_hash)
  ON CONFLICT (user_id, institution_id) WHERE status = 'ready' DO NOTHING
  RETURNING id INTO v_id;
  IF v_id IS NULL THEN
    -- A concurrent request of the same person won the open slot.
    RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
  END IF;
  RETURN QUERY SELECT v_id, v_at + interval '24 hours';
END
$$;

-- The package of one person, as one JSON object. A private step of the link;
-- no grant, so it is reached only through app.consume_my_data_export, which
-- takes the person from the export row.
CREATE FUNCTION app.my_data_export_contents(p_export uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT pg_catalog.jsonb_build_object(
    'profile', (
      SELECT pg_catalog.jsonb_build_object(
        'givenName', n.given_name,
        'familyName', n.family_name,
        'institution', pg_catalog.jsonb_build_object('slug', i.slug, 'displayName', s.display_name),
        'roles', (
          SELECT coalesce(pg_catalog.jsonb_agg(r.role ORDER BY r.role), '[]'::jsonb) FROM (
            SELECT CASE ir.role WHEN 'admin' THEN 'institution_admin' ELSE ir.role END AS role
              FROM institution.institution_role ir
             WHERE ir.user_id = e.user_id AND ir.institution_id = e.institution_id AND institution.role_in_force(ir)
            UNION
            SELECT 'network_engineer' FROM identity.network_engineer_appointment ne
             WHERE ne.user_id = e.user_id AND ne.institution_id = e.institution_id
               AND ne.revoked_at IS NULL AND ne.appointed_at <= pg_catalog.now()
            UNION
            SELECT 'student' FROM institution.course_member m
             WHERE m.user_id = e.user_id AND m.institution_id = e.institution_id
               AND m.role = 'student' AND m.member_to IS NULL) r),
        'interfaceLocale', p.interface_locale,
        'accountCreatedAt', u.created_at)
        FROM identity.user_account u
        JOIN identity.institution i ON i.id = u.institution_id
        LEFT JOIN institution.institution_settings s ON s.institution_id = u.institution_id
        LEFT JOIN identity.person_name n ON n.user_id = u.id AND n.institution_id = u.institution_id
        LEFT JOIN identity.user_preference p ON p.user_id = u.id AND p.institution_id = u.institution_id
       WHERE u.id = e.user_id AND u.institution_id = e.institution_id),
    'settings', (
      SELECT coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'key', v.key, 'value', v.value, 'updatedAt', v.updated_at) ORDER BY v.key), '[]'::jsonb)
        FROM settings.value v
       WHERE v.level = 'personal' AND v.user_id = e.user_id AND v.institution_id = e.institution_id),
    'settingsHistory', (
      SELECT coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'key', c.key, 'oldValue', c.old_value, 'newValue', c.new_value, 'byBound', c.cause = 'bound',
               'changedByMe', c.changed_by = e.user_id, 'changedAt', c.changed_at)
             ORDER BY c.changed_at, c.id), '[]'::jsonb)
        FROM settings.change c
       WHERE c.level = 'personal' AND c.user_id = e.user_id AND c.institution_id = e.institution_id),
    'notifications', (
      SELECT coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'kind', o.kind, 'createdAt', o.created_at, 'readAt', o.read_at, 'archivedAt', o.archived_at)
             ORDER BY o.created_at, o.id), '[]'::jsonb)
        FROM institution.notification o
       WHERE o.recipient_id = e.user_id AND o.institution_id = e.institution_id),
    'messages', (
      SELECT coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'conversationId', m.conversation_id, 'conversationKind', c.kind, 'sentAt', m.created_at,
               'body', m.body)
             ORDER BY m.created_at, m.id), '[]'::jsonb)
        FROM institution.conversation_message m
        JOIN institution.conversation c ON c.id = m.conversation_id AND c.institution_id = m.institution_id
       WHERE m.sender_id = e.user_id AND m.institution_id = e.institution_id))
    FROM app.my_data_export e
   WHERE e.id = p_export
$$;

-- The one-time link: the SHA-256 of the token lets an open export through
-- exactly once, until 24 hours after it was asked for. An unknown, used or
-- expired link is ZD410; the link alone carries the right, as a download link
-- does, so no session is asked for. Returns the package of the export's
-- person, read in the same transaction that uses the link.
CREATE FUNCTION app.consume_my_data_export(p_token_hash bytea)
RETURNS TABLE (export_id uuid, requested_at timestamptz, contents jsonb)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_row app.my_data_export;
BEGIN
  IF p_token_hash IS NULL OR pg_catalog.octet_length(p_token_hash) <> 32 THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  SELECT * INTO v_row FROM app.my_data_export e
   WHERE e.token_hash = p_token_hash AND e.status = 'ready'
   FOR UPDATE;
  IF NOT FOUND OR v_row.expires_at <= pg_catalog.now() THEN
    RAISE EXCEPTION 'gone' USING ERRCODE = 'ZD410';
  END IF;
  UPDATE app.my_data_export e SET status = 'downloaded', downloaded_at = pg_catalog.now(), token_hash = NULL
   WHERE e.id = v_row.id;
  RETURN QUERY SELECT v_row.id, v_row.requested_at, app.my_data_export_contents(v_row.id);
END
$$;

REVOKE ALL ON FUNCTION app.request_my_data_export(bytea), app.my_data_export_contents(uuid),
  app.consume_my_data_export(bytea) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.request_my_data_export(bytea), app.consume_my_data_export(bytea) TO ductus_app;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_identity;
REVOKE CREATE ON SCHEMA settings FROM ductus_identity;

-- migrate:down
-- Local only; staging and production only go forward (docs/BACKEND.md §6).
SET LOCAL ROLE ductus_migrator;
SET LOCAL ROLE ductus_identity;
DROP FUNCTION app.consume_my_data_export(bytea);
DROP FUNCTION app.my_data_export_contents(uuid);
DROP FUNCTION app.request_my_data_export(bytea);
-- squawk-ignore require-concurrent-index-deletion
DROP INDEX settings.change_personal_user;
DROP TABLE app.my_data_export;
DROP FUNCTION app.my_data_export_forward_only();
RESET ROLE;
