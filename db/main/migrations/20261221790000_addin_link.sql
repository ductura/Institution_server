-- migrate:up
-- PROC-DODATAK-SRV (Ductus#2064, Ustav v1.13 C-14 „Rad pisan izvan Ducture”,
-- C-45, N-1): the reception of the add-in for Word and the extension for
-- LibreOffice. A student links ONE document of a work (the work is the
-- assignment and its student) with the add-in through a short-lived pairing
-- code; the add-in then sends snapshots of that document (its whole text, at
-- intervals and on save) and the fact of a paste with its length, never its
-- content. Never keys, other documents, other programs, the screen or the
-- camera: the tables have no place for them and the RPCs take nothing else.
-- Everything here is labelled with its source (addin_word, addin_libreoffice)
-- and is a class of its own: nothing is written to the origin changes, the
-- segments or the revisions of the editor, so nothing that came from the add-in
-- reads as writing in Ductura (C-45).
--
--   institution.addin_link    one link of a work: the SHA-256 of the pairing
--                             code and its expiry, then, once paired, the
--                             SHA-256 of the link token and the source. At most
--                             one live (not revoked) link per work. Only the
--                             transitions pending -> paired and live -> revoked
--                             exist; nothing is deleted.
--   institution.addin_record  what the add-in sent: a snapshot (trigger
--                             interval or save, the whole text, its length in
--                             code points) or a paste (its length only).
--                             Append-only.
--
-- Neither the code nor the token is stored, only their SHA-256 (hex), made by
-- the server. Only through the RPCs: the tables belong to the identity role
-- with forced RLS and no privilege for any other role.
--
-- Who may: the student of the work, from the relation (a student of the
-- assignment's course or the student of its mentorship), never from the role
-- (C-23). The student creates a code, reads the link and every record, reads a
-- record with its text and revokes the link. The add-in has no session: the
-- code pairs it once, the token is its only proof, and the token reaches only
-- the one linked work. A student who is no longer in the relation can neither
-- pair nor send. Nobody else reads these records here (a teacher view is not
-- part of this step).
--
-- Errors carry no input: ZD401 no session (student RPCs) or no live link of
-- the token (add-in RPCs); ZD403 not the student of the work (one answer for an
-- unknown, foreign or malformed assignment); ZD404 no live link to revoke, an
-- unknown record, or a code that is unknown, expired, used or revoked (one
-- answer); ZD409 a paired live link exists; ZD422 invalid input; ZD429 a second
-- snapshot of one link within ten seconds.
--
--   app.addin_link_create   the student starts a link: a new pending code
--   app.addin_link_current  the live link of the work (no row when none)
--   app.addin_link_revoke   the student disconnects the live link
--   app.addin_records       what the add-in sent for the work, newest first
--   app.addin_record_read   one record with its text
--   app.addin_pair          the add-in pairs with a code (no session)
--   app.addin_record_add    the add-in sends a snapshot or a paste (no session)
--
-- Only with invented data until the legal opinion and the DPIA (Ustav v1.13):
-- server/server.ts mounts the routes only in local, CI and staging builds.
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA institution, app TO ductus_identity;
SET LOCAL ROLE ductus_identity;

CREATE TABLE institution.addin_link (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  institution_id uuid NOT NULL,
  assignment_id uuid NOT NULL,
  student_id uuid NOT NULL,
  code_hash text NOT NULL CHECK (code_hash ~ '^[0-9a-f]{64}$'),
  code_expires_at timestamptz NOT NULL,
  token_hash text UNIQUE CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  source text CHECK (source IN ('addin_word', 'addin_libreoffice')),
  created_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  paired_at timestamptz,
  revoked_at timestamptz,
  UNIQUE (id, institution_id),
  CHECK (code_expires_at > created_at),
  CHECK ((token_hash IS NULL) = (paired_at IS NULL) AND (source IS NULL) = (paired_at IS NULL)),
  FOREIGN KEY (assignment_id, institution_id) REFERENCES institution.assignment (id, institution_id),
  FOREIGN KEY (student_id, institution_id) REFERENCES identity.user_account (id, institution_id)
);
-- One live link per work.
CREATE UNIQUE INDEX addin_link_live_idx ON institution.addin_link (institution_id, assignment_id, student_id)
  WHERE revoked_at IS NULL;
-- A pending code names one link.
CREATE UNIQUE INDEX addin_link_code_idx ON institution.addin_link (code_hash)
  WHERE paired_at IS NULL AND revoked_at IS NULL;
CREATE INDEX addin_link_work_idx ON institution.addin_link (assignment_id, institution_id);
CREATE INDEX addin_link_student_idx ON institution.addin_link (student_id, institution_id);

CREATE TABLE institution.addin_record (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  seq bigint GENERATED ALWAYS AS IDENTITY UNIQUE,
  institution_id uuid NOT NULL,
  link_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('snapshot', 'paste')),
  trigger text CHECK (trigger IN ('interval', 'save')),
  body text CHECK (char_length(body) <= 1000000),
  characters integer NOT NULL CHECK (characters BETWEEN 0 AND 10000000),
  received_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  CHECK ((kind = 'snapshot') = (body IS NOT NULL) AND (kind = 'snapshot') = (trigger IS NOT NULL)),
  CHECK (kind <> 'paste' OR characters >= 1),
  CHECK (body IS NULL OR char_length(body) = characters),
  FOREIGN KEY (link_id, institution_id) REFERENCES institution.addin_link (id, institution_id)
);
CREATE INDEX addin_record_link_idx ON institution.addin_record (link_id, institution_id, seq);

-- A link changes only pending -> paired (once) and live -> revoked (once); a
-- record never changes. Nothing is deleted or truncated, for the owner too.
CREATE FUNCTION institution.addin_link_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'UPDATE'
     AND NEW.id = OLD.id AND NEW.institution_id = OLD.institution_id
     AND NEW.assignment_id = OLD.assignment_id AND NEW.student_id = OLD.student_id
     AND NEW.code_hash = OLD.code_hash AND NEW.code_expires_at = OLD.code_expires_at
     AND NEW.created_at = OLD.created_at AND OLD.revoked_at IS NULL
     AND (
       -- paired: the token, the source and the time, once
       (OLD.paired_at IS NULL AND NEW.paired_at IS NOT NULL AND NEW.revoked_at IS NULL)
       -- revoked: only the time of revocation
       OR (NEW.revoked_at IS NOT NULL AND NEW.paired_at IS NOT DISTINCT FROM OLD.paired_at
           AND NEW.token_hash IS NOT DISTINCT FROM OLD.token_hash
           AND NEW.source IS NOT DISTINCT FROM OLD.source)
     ) THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
END
$$;
CREATE FUNCTION institution.addin_record_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = ''
AS $$
BEGIN
  RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
END
$$;
CREATE TRIGGER addin_link_guard BEFORE UPDATE OR DELETE ON institution.addin_link
  FOR EACH ROW EXECUTE FUNCTION institution.addin_link_guard();
CREATE TRIGGER addin_link_no_truncate BEFORE TRUNCATE ON institution.addin_link
  FOR EACH STATEMENT EXECUTE FUNCTION institution.addin_record_guard();
CREATE TRIGGER addin_record_append_only BEFORE UPDATE OR DELETE ON institution.addin_record
  FOR EACH ROW EXECUTE FUNCTION institution.addin_record_guard();
CREATE TRIGGER addin_record_no_truncate BEFORE TRUNCATE ON institution.addin_record
  FOR EACH STATEMENT EXECUTE FUNCTION institution.addin_record_guard();

ALTER TABLE institution.addin_link ENABLE ROW LEVEL SECURITY;
ALTER TABLE institution.addin_link FORCE ROW LEVEL SECURITY;
CREATE POLICY addin_link_owner ON institution.addin_link TO ductus_identity USING (true) WITH CHECK (true);
REVOKE ALL ON institution.addin_link FROM PUBLIC, ductus_app;
ALTER TABLE institution.addin_record ENABLE ROW LEVEL SECURITY;
ALTER TABLE institution.addin_record FORCE ROW LEVEL SECURITY;
CREATE POLICY addin_record_owner ON institution.addin_record TO ductus_identity USING (true) WITH CHECK (true);
REVOKE ALL ON institution.addin_record FROM PUBLIC, ductus_app;

-- Is p_student the student of a work of p_assignment: a student of the
-- assignment's course, or the student of its mentorship (as
-- app.origin_work_access, 20261213100300), within the assignment's own
-- institution. Needs no session, so the add-in RPCs check the relation as it is
-- now. It takes no institution from its caller (pgTAP 033 U1).
CREATE FUNCTION institution.addin_is_student(p_assignment_id uuid, p_student_id uuid)
RETURNS boolean
LANGUAGE sql STABLE SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1 FROM institution.assignment s
     WHERE s.id = p_assignment_id
       AND (EXISTS (SELECT 1 FROM institution.course_member m
                     WHERE m.course_id = s.course_id AND m.institution_id = s.institution_id
                       AND m.user_id = p_student_id AND m.role = 'student')
            OR EXISTS (SELECT 1 FROM institution.mentorship t
                        WHERE t.id = s.mentorship_id AND t.institution_id = s.institution_id
                          AND t.student_id = p_student_id)))
$$;

-- The caller of a student RPC: the session's account, which must be the
-- student of the work. ZD401 no session, ZD403 anything else.
CREATE FUNCTION institution.addin_work_actor(p_assignment_id uuid, OUT user_id uuid, OUT institution_id uuid)
LANGUAGE plpgsql STABLE SET search_path = ''
AS $$
BEGIN
  SELECT r.user_id, r.institution_id INTO user_id, institution_id FROM institution.require_actor() r;
  IF p_assignment_id IS NULL
     OR NOT EXISTS (SELECT 1 FROM institution.assignment s
                     WHERE s.id = p_assignment_id AND s.institution_id = addin_work_actor.institution_id)
     OR NOT institution.addin_is_student(p_assignment_id, user_id) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
END
$$;

-- The state of a link as the contract names it.
CREATE FUNCTION institution.addin_link_state(p_link institution.addin_link) RETURNS text
LANGUAGE sql STABLE SET search_path = ''
AS $$
  SELECT CASE
    WHEN p_link.revoked_at IS NOT NULL THEN 'revoked'
    WHEN p_link.paired_at IS NOT NULL THEN 'paired'
    WHEN p_link.code_expires_at <= pg_catalog.statement_timestamp() THEN 'expired'
    ELSE 'pending'
  END
$$;

-- The student starts a link of the work: a new code (its SHA-256, hex, made by
-- the server) valid for ten minutes. A pending or expired code of the work is
-- revoked and replaced; a paired live link is ZD409 (the student disconnects it
-- first). Answers the new link.
CREATE FUNCTION app.addin_link_create(p_assignment_id uuid, p_code_hash text)
RETURNS TABLE (link_id uuid, state text, source text, code_expires_at timestamptz, created_at timestamptz,
               paired_at timestamptz, revoked_at timestamptz)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_actor record;
  v_live institution.addin_link;
  v_new institution.addin_link;
BEGIN
  SELECT * INTO v_actor FROM institution.addin_work_actor(p_assignment_id);
  IF p_code_hash IS NULL OR p_code_hash !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  SELECT * INTO v_live FROM institution.addin_link l
   WHERE l.institution_id = v_actor.institution_id AND l.assignment_id = p_assignment_id
     AND l.student_id = v_actor.user_id AND l.revoked_at IS NULL
     FOR UPDATE;
  IF v_live.id IS NOT NULL THEN
    IF v_live.paired_at IS NOT NULL THEN
      RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
    END IF;
    UPDATE institution.addin_link l SET revoked_at = pg_catalog.statement_timestamp() WHERE l.id = v_live.id;
  END IF;
  INSERT INTO institution.addin_link (institution_id, assignment_id, student_id, code_hash, code_expires_at)
  VALUES (v_actor.institution_id, p_assignment_id, v_actor.user_id, p_code_hash,
          pg_catalog.statement_timestamp() + interval '10 minutes')
  RETURNING * INTO v_new;
  RETURN QUERY SELECT v_new.id, institution.addin_link_state(v_new), v_new.source, v_new.code_expires_at,
                      v_new.created_at, v_new.paired_at, v_new.revoked_at;
END
$$;

-- The live link of the work, no row when there is none.
CREATE FUNCTION app.addin_link_current(p_assignment_id uuid)
RETURNS TABLE (link_id uuid, state text, source text, code_expires_at timestamptz, created_at timestamptz,
               paired_at timestamptz, revoked_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_actor record;
BEGIN
  SELECT * INTO v_actor FROM institution.addin_work_actor(p_assignment_id);
  RETURN QUERY
    SELECT l.id, institution.addin_link_state(l), l.source, l.code_expires_at, l.created_at, l.paired_at,
           l.revoked_at
      FROM institution.addin_link l
     WHERE l.institution_id = v_actor.institution_id AND l.assignment_id = p_assignment_id
       AND l.student_id = v_actor.user_id AND l.revoked_at IS NULL;
END
$$;

-- The student disconnects the live link (pending or paired): the token stops
-- at once. ZD404 when there is no live link. Answers the revoked link.
CREATE FUNCTION app.addin_link_revoke(p_assignment_id uuid)
RETURNS TABLE (link_id uuid, state text, source text, code_expires_at timestamptz, created_at timestamptz,
               paired_at timestamptz, revoked_at timestamptz)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_actor record;
  v_link institution.addin_link;
BEGIN
  SELECT * INTO v_actor FROM institution.addin_work_actor(p_assignment_id);
  UPDATE institution.addin_link l SET revoked_at = pg_catalog.statement_timestamp()
   WHERE l.institution_id = v_actor.institution_id AND l.assignment_id = p_assignment_id
     AND l.student_id = v_actor.user_id AND l.revoked_at IS NULL
  RETURNING * INTO v_link;
  IF v_link.id IS NULL THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;
  RETURN QUERY SELECT v_link.id, institution.addin_link_state(v_link), v_link.source, v_link.code_expires_at,
                      v_link.created_at, v_link.paired_at, v_link.revoked_at;
END
$$;

-- What the add-in sent for the work, over every link of it, newest first, at
-- most p_limit (1 to 500); total is the count of all of them. No text.
CREATE FUNCTION app.addin_records(p_assignment_id uuid, p_limit integer)
RETURNS TABLE (record_id uuid, link_id uuid, kind text, trigger text, characters integer, source text,
               received_at timestamptz, total bigint)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_actor record;
BEGIN
  SELECT * INTO v_actor FROM institution.addin_work_actor(p_assignment_id);
  IF p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 500 THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  RETURN QUERY
    SELECT r.id, r.link_id, r.kind, r.trigger, r.characters, l.source, r.received_at,
           count(*) OVER ()
      FROM institution.addin_record r
      JOIN institution.addin_link l ON l.id = r.link_id AND l.institution_id = r.institution_id
     WHERE l.institution_id = v_actor.institution_id AND l.assignment_id = p_assignment_id
       AND l.student_id = v_actor.user_id
     ORDER BY r.seq DESC
     LIMIT p_limit;
END
$$;

-- One record of the work with its text (null for a paste). ZD404 for a record
-- of another work, also another student's, and for an unknown one.
CREATE FUNCTION app.addin_record_read(p_assignment_id uuid, p_record_id uuid)
RETURNS TABLE (record_id uuid, link_id uuid, kind text, trigger text, characters integer, source text,
               received_at timestamptz, body text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_actor record;
  v_found boolean := false;
BEGIN
  SELECT * INTO v_actor FROM institution.addin_work_actor(p_assignment_id);
  FOR record_id, link_id, kind, trigger, characters, source, received_at, body IN
    SELECT r.id, r.link_id, r.kind, r.trigger, r.characters, l.source, r.received_at, r.body
      FROM institution.addin_record r
      JOIN institution.addin_link l ON l.id = r.link_id AND l.institution_id = r.institution_id
     WHERE r.id = p_record_id AND l.institution_id = v_actor.institution_id
       AND l.assignment_id = p_assignment_id AND l.student_id = v_actor.user_id
  LOOP
    v_found := true;
    RETURN NEXT;
  END LOOP;
  IF NOT v_found THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;
END
$$;

-- The add-in pairs: the code (its SHA-256) of a pending link that has not
-- expired, of a student still in the relation, becomes the token (its SHA-256)
-- and the source. The code works once. Any other code is ZD404, one answer.
CREATE FUNCTION app.addin_pair(p_code_hash text, p_token_hash text, p_source text)
RETURNS TABLE (link_id uuid, source text, assignment_id uuid)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_link institution.addin_link;
BEGIN
  IF p_code_hash IS NULL OR p_code_hash !~ '^[0-9a-f]{64}$'
     OR p_token_hash IS NULL OR p_token_hash !~ '^[0-9a-f]{64}$'
     OR p_source IS NULL OR p_source NOT IN ('addin_word', 'addin_libreoffice') THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  SELECT * INTO v_link FROM institution.addin_link l
   WHERE l.code_hash = p_code_hash AND l.paired_at IS NULL AND l.revoked_at IS NULL
     FOR UPDATE;
  IF v_link.id IS NULL OR v_link.code_expires_at <= pg_catalog.statement_timestamp()
     OR NOT institution.addin_is_student(v_link.assignment_id, v_link.student_id) THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;
  UPDATE institution.addin_link l
     SET token_hash = p_token_hash, source = p_source, paired_at = pg_catalog.statement_timestamp()
   WHERE l.id = v_link.id;
  RETURN QUERY SELECT v_link.id, p_source, v_link.assignment_id;
END
$$;

-- The add-in sends one record over the link of its token: a snapshot (trigger
-- and the whole text; its length is counted here) or a paste (its length). A
-- token of no live paired link, or of a student no longer in the relation, is
-- ZD401. A snapshot within ten seconds of the link's last one is ZD429.
CREATE FUNCTION app.addin_record_add(p_token_hash text, p_kind text, p_trigger text, p_body text,
                                     p_characters integer)
RETURNS TABLE (record_id uuid, source text, received_at timestamptz)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_link institution.addin_link;
  v_record institution.addin_record;
  v_characters integer;
BEGIN
  IF p_token_hash IS NULL OR p_token_hash !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'not authenticated' USING ERRCODE = 'ZD401';
  END IF;
  -- The lock orders a record against a revocation of the same link.
  SELECT * INTO v_link FROM institution.addin_link l
   WHERE l.token_hash = p_token_hash AND l.revoked_at IS NULL AND l.paired_at IS NOT NULL
     FOR UPDATE;
  IF v_link.id IS NULL
     OR NOT institution.addin_is_student(v_link.assignment_id, v_link.student_id) THEN
    RAISE EXCEPTION 'not authenticated' USING ERRCODE = 'ZD401';
  END IF;
  IF p_kind = 'snapshot' THEN
    IF p_trigger IS NULL OR p_trigger NOT IN ('interval', 'save') OR p_body IS NULL OR p_characters IS NOT NULL
       OR char_length(p_body) > 1000000 THEN
      RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
    END IF;
    IF EXISTS (SELECT 1 FROM institution.addin_record r
                WHERE r.link_id = v_link.id AND r.institution_id = v_link.institution_id
                  AND r.kind = 'snapshot'
                  AND r.received_at > pg_catalog.statement_timestamp() - interval '10 seconds') THEN
      RAISE EXCEPTION 'too many requests' USING ERRCODE = 'ZD429';
    END IF;
    v_characters := char_length(p_body);
  ELSIF p_kind = 'paste' THEN
    IF p_trigger IS NOT NULL OR p_body IS NOT NULL OR p_characters IS NULL
       OR p_characters NOT BETWEEN 1 AND 10000000 THEN
      RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
    END IF;
    v_characters := p_characters;
  ELSE
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  INSERT INTO institution.addin_record (institution_id, link_id, kind, trigger, body, characters)
  VALUES (v_link.institution_id, v_link.id, p_kind, p_trigger, p_body, v_characters)
  RETURNING * INTO v_record;
  RETURN QUERY SELECT v_record.id, v_link.source, v_record.received_at;
END
$$;

REVOKE ALL ON FUNCTION
  institution.addin_link_guard(),
  institution.addin_record_guard(),
  institution.addin_is_student(uuid, uuid),
  institution.addin_work_actor(uuid),
  institution.addin_link_state(institution.addin_link),
  app.addin_link_create(uuid, text),
  app.addin_link_current(uuid),
  app.addin_link_revoke(uuid),
  app.addin_records(uuid, integer),
  app.addin_record_read(uuid, uuid),
  app.addin_pair(text, text, text),
  app.addin_record_add(text, text, text, text, integer)
FROM PUBLIC;
GRANT EXECUTE ON FUNCTION
  app.addin_link_create(uuid, text),
  app.addin_link_current(uuid),
  app.addin_link_revoke(uuid),
  app.addin_records(uuid, integer),
  app.addin_record_read(uuid, uuid),
  app.addin_pair(text, text, text),
  app.addin_record_add(text, text, text, text, integer)
TO ductus_app;

SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA institution, app FROM ductus_identity;

-- migrate:down
-- Local only; staging and production only go forward (docs/BACKEND.md §6).
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA institution, app TO ductus_identity;
SET LOCAL ROLE ductus_identity;
DROP FUNCTION app.addin_record_add(text, text, text, text, integer);
DROP FUNCTION app.addin_pair(text, text, text);
DROP FUNCTION app.addin_record_read(uuid, uuid);
DROP FUNCTION app.addin_records(uuid, integer);
DROP FUNCTION app.addin_link_revoke(uuid);
DROP FUNCTION app.addin_link_current(uuid);
DROP FUNCTION app.addin_link_create(uuid, text);
DROP FUNCTION institution.addin_link_state(institution.addin_link);
DROP FUNCTION institution.addin_work_actor(uuid);
DROP FUNCTION institution.addin_is_student(uuid, uuid);
DROP TABLE institution.addin_record;
DROP TABLE institution.addin_link;
DROP FUNCTION institution.addin_record_guard();
DROP FUNCTION institution.addin_link_guard();
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA institution, app FROM ductus_identity;
