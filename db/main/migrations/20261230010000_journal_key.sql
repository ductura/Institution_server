-- migrate:up
-- Local drafts must survive session rotation. This secret is independent of
-- the public journal scope, the session cookie and the evidence signing keys.
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA app TO ductus_identity;
SET LOCAL ROLE ductus_identity;

ALTER TABLE identity.user_account ADD COLUMN IF NOT EXISTS journal_key bytea
  NOT NULL DEFAULT pg_catalog.sha256(pg_catalog.uuid_send(pg_catalog.gen_random_uuid()) ||
                                    pg_catalog.uuid_send(pg_catalog.gen_random_uuid()));

CREATE FUNCTION app.my_journal_key() RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT pg_catalog.encode(u.journal_key, 'hex')
  FROM app.current_actor() a
  JOIN identity.user_account u ON u.id = a.user_id AND u.institution_id = a.institution_id
$$;
REVOKE ALL ON FUNCTION app.my_journal_key() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.my_journal_key() TO ductus_app;
RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_identity;

-- migrate:down
-- Keep the column. Destroying the keys would strand existing local drafts.
SET LOCAL ROLE ductus_identity;
DROP FUNCTION app.my_journal_key();
