-- migrate:up
-- Local drafts must survive session rotation. This secret is independent of
-- the public journal scope, the session cookie and the evidence signing keys.
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA app TO ductus_identity;
SET LOCAL ROLE ductus_identity;

-- No table rewrite. Initialize only the authenticated row, once. A concurrent
-- first read waits for the winner, then sees its value at READ COMMITTED.
ALTER TABLE identity.user_account ADD COLUMN IF NOT EXISTS journal_key bytea;

CREATE FUNCTION app.my_journal_key() RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  owner_id uuid;
  faculty_id uuid;
  secret bytea;
BEGIN
  SELECT a.user_id, a.institution_id INTO owner_id, faculty_id FROM app.current_actor() a;
  IF owner_id IS NULL THEN RETURN NULL; END IF;
  SELECT journal_key INTO secret FROM identity.user_account
    WHERE id = owner_id AND institution_id = faculty_id;
  IF secret IS NULL THEN
    UPDATE identity.user_account
       SET journal_key = pg_catalog.sha256(pg_catalog.uuid_send(pg_catalog.gen_random_uuid()) ||
                                           pg_catalog.uuid_send(pg_catalog.gen_random_uuid()))
     WHERE id = owner_id AND institution_id = faculty_id AND journal_key IS NULL;
    SELECT journal_key INTO secret FROM identity.user_account
      WHERE id = owner_id AND institution_id = faculty_id;
  END IF;
  RETURN pg_catalog.encode(secret, 'hex');
END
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
