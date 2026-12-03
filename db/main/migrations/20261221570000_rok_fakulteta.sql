-- migrate:up
-- SRV-ED-ROK-FAKULTETA (split from SRV-ED-ROKOVI, 3. 12.; owner decision of
-- 3. 12.): the faculty's due date is an exam term ("ispitni rok") the faculty
-- publishes on its own web pages. Until now nothing held one (the faculty rule
-- versions have no date), so the editor showed "Rokovi fakulteta nisu
-- dostupni".
--
-- A confirmed, unrevoked administrator of the institution enters the terms of
-- the own institution by hand: a day, a name and the link to the faculty's
-- page the term is taken from (the source the student is shown). Nothing is
-- fetched from that page here; the server never opens the link.
--
-- A term is never changed and never deleted. A wrong one is withdrawn: the row
-- keeps who added it and when, and who withdrew it and when, so the table is
-- its own trail. Only the two definer functions below write it; ductus_app has
-- no privilege on the table at all.
--
-- A student reads only the nearest term of the own institution that has not
-- passed (the day in Zagreb), and only while a student of it: an open student
-- membership of one of its courses or the student of an open mentorship with
-- an assignment (institution.actor_reads_faculty_rules_as_student, the same
-- relation that opens the faculty rules to a student; C-23).
--
-- Errors carry no input: ZD401 no session, ZD403 not an administrator,
-- ZD404 no such term (unknown, another institution's or already withdrawn),
-- ZD409 another term of the same day and name with another source, or the
-- institution already holds 500 terms, ZD422 invalid input.
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA institution TO ductus_identity;
SET LOCAL ROLE ductus_identity;

-- The name as the table and the server accept it: 1 to 120 characters, NFC,
-- no control character (C0, DEL, C1), no bidi control or isolate, and no space
-- at either end, Unicode spaces as JavaScript trims them.
CREATE FUNCTION institution.is_exam_term_name(p_name text) RETURNS boolean
LANGUAGE sql IMMUTABLE STRICT SET search_path = ''
AS $$
  SELECT pg_catalog.char_length(p_name) BETWEEN 1 AND 120 AND p_name IS NFC NORMALIZED
     AND p_name !~ E'[\u0001-\u001F\u007F-\u009F‪-‮⁦-⁩]'
     AND p_name !~ E'^[    -     　﻿]'
     AND p_name !~ E'[    -     　﻿]$'
$$;

-- The source: an https link of printable ASCII only (an international domain
-- in its punycode form), at most 2048 characters, without user or password.
CREATE FUNCTION institution.is_exam_term_source(p_url text) RETURNS boolean
LANGUAGE sql IMMUTABLE STRICT SET search_path = ''
AS $$
  SELECT pg_catalog.char_length(p_url) <= 2048
     AND p_url ~ '^https://[A-Za-z0-9.-]+(:[0-9]{1,5})?([/?#][!-~]*)?$'
$$;

CREATE TABLE institution.faculty_exam_term (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  institution_id uuid NOT NULL REFERENCES identity.institution (id),
  name text NOT NULL CHECK (institution.is_exam_term_name(name)),
  starts_on date NOT NULL CHECK (starts_on BETWEEN DATE '2000-01-01' AND DATE '2099-12-31'),
  source_url text NOT NULL CHECK (institution.is_exam_term_source(source_url)),
  added_by uuid NOT NULL,
  added_at timestamptz NOT NULL DEFAULT now(),
  withdrawn_by uuid,
  withdrawn_at timestamptz,
  FOREIGN KEY (added_by, institution_id) REFERENCES identity.user_account (id, institution_id),
  FOREIGN KEY (withdrawn_by, institution_id) REFERENCES identity.user_account (id, institution_id),
  CHECK ((withdrawn_by IS NULL) = (withdrawn_at IS NULL))
);
-- One standing term per day and name; a withdrawn one may be entered again.
CREATE UNIQUE INDEX faculty_exam_term_standing_idx ON institution.faculty_exam_term (institution_id, starts_on, name)
  WHERE withdrawn_at IS NULL;
CREATE INDEX faculty_exam_term_added_by_idx ON institution.faculty_exam_term (added_by);
CREATE INDEX faculty_exam_term_withdrawn_by_idx ON institution.faculty_exam_term (withdrawn_by);

-- Only the withdrawal changes a row, once, and nothing else of it.
CREATE FUNCTION institution.guard_exam_term_change() RETURNS trigger
LANGUAGE plpgsql SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'UPDATE'
     AND OLD.withdrawn_at IS NULL AND NEW.withdrawn_at IS NOT NULL
     AND NEW.id = OLD.id AND NEW.institution_id = OLD.institution_id AND NEW.name = OLD.name
     AND NEW.starts_on = OLD.starts_on AND NEW.source_url = OLD.source_url
     AND NEW.added_by = OLD.added_by AND NEW.added_at = OLD.added_at THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'exam term is immutable' USING ERRCODE = 'ZD403';
END
$$;
CREATE TRIGGER faculty_exam_term_immutable BEFORE UPDATE OR DELETE ON institution.faculty_exam_term
  FOR EACH ROW EXECUTE FUNCTION institution.guard_exam_term_change();
CREATE TRIGGER faculty_exam_term_no_truncate BEFORE TRUNCATE ON institution.faculty_exam_term
  FOR EACH STATEMENT EXECUTE FUNCTION institution.guard_exam_term_change();

ALTER TABLE institution.faculty_exam_term ENABLE ROW LEVEL SECURITY;
ALTER TABLE institution.faculty_exam_term FORCE ROW LEVEL SECURITY;
CREATE POLICY faculty_exam_term_owner ON institution.faculty_exam_term TO ductus_identity
  USING (true) WITH CHECK (true);

-- The caller as a confirmed, unrevoked administrator, the role row FOR SHARE:
-- a revocation waits for this transaction, and one that committed first
-- leaves no row to find.
CREATE FUNCTION institution.require_exam_term_admin(OUT user_id uuid, OUT institution_id uuid)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  SELECT a.user_id, a.institution_id INTO user_id, institution_id FROM institution.require_actor() a;
  PERFORM 1 FROM institution.institution_role r
   WHERE r.institution_id = require_exam_term_admin.institution_id
     AND r.user_id = require_exam_term_admin.user_id AND r.role = 'admin'
     AND r.confirmed_at IS NOT NULL AND r.revoked_at IS NULL
   FOR SHARE OF r;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
END
$$;

-- The administrator's list: the standing terms of the own institution, by day,
-- then name, then id.
CREATE FUNCTION institution.faculty_exam_terms()
RETURNS TABLE (id uuid, name text, starts_on date, source_url text, added_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  actor record;
BEGIN
  SELECT * INTO actor FROM institution.require_actor();
  IF NOT institution.actor_has_role('admin') THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  RETURN QUERY
    SELECT t.id, t.name, t.starts_on, t.source_url, t.added_at
      FROM institution.faculty_exam_term t
     WHERE t.institution_id = actor.institution_id AND t.withdrawn_at IS NULL
     ORDER BY t.starts_on, t.name, t.id;
END
$$;

-- Adds a term and returns its id. The same day, name and source as a standing
-- term returns that term (a retry after a lost answer writes nothing); the same
-- day and name with another source is ZD409.
CREATE FUNCTION institution.add_faculty_exam_term(p_name text, p_starts_on date, p_source_url text)
RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  actor record;
  v_existing institution.faculty_exam_term;
  v_id uuid;
BEGIN
  SELECT * INTO actor FROM institution.require_exam_term_admin();
  IF p_name IS NULL OR p_starts_on IS NULL OR p_source_url IS NULL
     OR NOT institution.is_exam_term_name(p_name)
     OR NOT institution.is_exam_term_source(p_source_url)
     OR p_starts_on NOT BETWEEN DATE '2000-01-01' AND DATE '2099-12-31' THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;

  -- Additions of one institution run one at a time.
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
    'faculty_exam_term:' || actor.institution_id::text, 0));
  SELECT * INTO v_existing FROM institution.faculty_exam_term t
   WHERE t.institution_id = actor.institution_id AND t.withdrawn_at IS NULL
     AND t.starts_on = p_starts_on AND t.name = p_name;
  IF FOUND THEN
    IF v_existing.source_url = p_source_url THEN
      RETURN v_existing.id;
    END IF;
    RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
  END IF;
  IF (SELECT count(*) FROM institution.faculty_exam_term t
       WHERE t.institution_id = actor.institution_id AND t.withdrawn_at IS NULL) >= 500 THEN
    RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
  END IF;

  INSERT INTO institution.faculty_exam_term (institution_id, name, starts_on, source_url, added_by)
  VALUES (actor.institution_id, p_name, p_starts_on, p_source_url, actor.user_id)
  RETURNING id INTO v_id;
  RETURN v_id;
END
$$;

-- Withdraws a standing term of the own institution. An unknown term, another
-- institution's and one already withdrawn are the same ZD404.
CREATE FUNCTION institution.withdraw_faculty_exam_term(p_term_id uuid) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  actor record;
BEGIN
  SELECT * INTO actor FROM institution.require_exam_term_admin();
  UPDATE institution.faculty_exam_term t
     SET withdrawn_by = actor.user_id, withdrawn_at = now()
   WHERE t.id = p_term_id AND t.institution_id = actor.institution_id AND t.withdrawn_at IS NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;
END
$$;

-- The student's read: the nearest standing term of the own institution that
-- has not passed (the day in Zagreb), or no row. Nothing for anyone who is not
-- a student of the institution.
CREATE FUNCTION institution.student_nearest_faculty_exam_term()
RETURNS TABLE (name text, starts_on date, source_url text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT t.name, t.starts_on, t.source_url
    FROM app.current_actor() a
    JOIN institution.faculty_exam_term t ON t.institution_id = a.institution_id
   WHERE (SELECT institution.actor_reads_faculty_rules_as_student())
     AND t.withdrawn_at IS NULL
     AND t.starts_on >= (pg_catalog.now() AT TIME ZONE 'Europe/Zagreb')::date
   ORDER BY t.starts_on, t.name, t.id
   LIMIT 1
$$;

REVOKE ALL ON FUNCTION institution.is_exam_term_name(text), institution.is_exam_term_source(text),
  institution.guard_exam_term_change(), institution.require_exam_term_admin(),
  institution.faculty_exam_terms(), institution.add_faculty_exam_term(text, date, text),
  institution.withdraw_faculty_exam_term(uuid), institution.student_nearest_faculty_exam_term()
  FROM PUBLIC;
GRANT EXECUTE ON FUNCTION institution.faculty_exam_terms(), institution.add_faculty_exam_term(text, date, text),
  institution.withdraw_faculty_exam_term(uuid), institution.student_nearest_faculty_exam_term()
  TO ductus_app;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA institution FROM ductus_identity;

-- migrate:down
-- Local only: staging and production migrate forward (docs/BACKEND.md 6).
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA institution TO ductus_identity;
SET LOCAL ROLE ductus_identity;

DROP FUNCTION institution.student_nearest_faculty_exam_term();
DROP FUNCTION institution.withdraw_faculty_exam_term(uuid);
DROP FUNCTION institution.add_faculty_exam_term(text, date, text);
DROP FUNCTION institution.faculty_exam_terms();
DROP FUNCTION institution.require_exam_term_admin();
DROP TABLE institution.faculty_exam_term;
DROP FUNCTION institution.guard_exam_term_change();
DROP FUNCTION institution.is_exam_term_source(text);
DROP FUNCTION institution.is_exam_term_name(text);

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA institution FROM ductus_identity;
