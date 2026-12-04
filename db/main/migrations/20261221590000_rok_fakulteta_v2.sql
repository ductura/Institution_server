-- migrate:up
-- SRV-ROK-V2 (Ductus#2063, owner decision of 4. 12.; specification c.7396688421
-- sections 3 and 5): exam terms v2. A faculty publishes a term as a period of
-- calendar days in Zagreb, both ends included, of a kind (regular, preterm,
-- extraordinary), and the written windows inside a period as its subterms. A
-- v1 term knew only its first day, so on 10. 2. a winter term lasting until
-- 26. 2. was already "passed" for the student.
--
-- One canonical row per term, not a second table: the v1 rows stay as they
-- are and the new columns are null for them (legacy: no end, no kind; nothing
-- invents an end). A v2 row has an end and a kind; a subterm (a written
-- window) names its parent period of the same institution, lies inside it and
-- never has subterms of its own. Rows still never change and are never
-- deleted; a withdrawal of a period withdraws its standing subterms in the
-- same statement, with the same author and time, so the table stays its own
-- trail.
--
-- The v1 functions keep their answers: the administrator's v1 list and the
-- student's nearest term (student-work.works.get) stay start-only. A v1 retry
-- answers the id of a standing term of the same day and name only when that
-- term is a v1 term with the same source; against a v2 term it is ZD409, so an
-- old client never rewrites or hides an end, a kind or a subterm.
--
-- The student reads the v2 view for the day D in Zagreb: a period is current
-- when startsOn <= D <= endsOn and upcoming when D < startsOn; a legacy term is
-- current on its first day and upcoming before it, and never after. The first
-- period is the current one before an upcoming one, then by startsOn, endsOn
-- and id; every other current period is listed too. Subterms never compete
-- with their period: they are listed under it while current or upcoming.
-- Access is the v1 relation (C-23): a student of the institution only.
--
-- Errors carry no input: ZD401 no session, ZD403 not an administrator, ZD404
-- no such term or parent (unknown, another institution's or withdrawn) and a
-- student read by someone who is no student of the institution, ZD409 the same
-- day and name with anything else, or 500 standing terms, ZD422 invalid input.
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA institution TO ductus_identity;
SET LOCAL ROLE ductus_identity;

-- The public note on a term (semester, study): 1 to 500 characters, NFC, the
-- same characters as a name. It is information, never a right to an exam.
CREATE FUNCTION institution.is_exam_term_note(p_note text) RETURNS boolean
LANGUAGE sql IMMUTABLE STRICT SET search_path = ''
AS $$
  SELECT pg_catalog.char_length(p_note) BETWEEN 1 AND 500 AND p_note IS NFC NORMALIZED
     AND p_note !~ E'[\u0001-\u001F\u007F-\u009F‪-‮⁦-⁩]'
     AND p_note !~ E'^[    -     　﻿]'
     AND p_note !~ E'[    -     　﻿]$'
$$;

-- The table is small (at most 500 standing terms an institution, entered by
-- hand) and written only by the definers below, so the scans and locks of the
-- checks, the key and the index are short.
ALTER TABLE institution.faculty_exam_term
  ADD COLUMN ends_on date CHECK (ends_on BETWEEN DATE '2000-01-01' AND DATE '2099-12-31'),
  ADD COLUMN kind text CHECK (kind IN ('regular', 'preterm', 'extraordinary')),
  ADD COLUMN granularity text NOT NULL DEFAULT 'period' CHECK (granularity IN ('period', 'written_window')),
  ADD COLUMN parent_id uuid,
  ADD COLUMN scope_note text CHECK (institution.is_exam_term_note(scope_note)),
  -- squawk-ignore constraint-missing-not-valid, disallowed-unique-constraint
  ADD CONSTRAINT faculty_exam_term_id_institution_key UNIQUE (id, institution_id),
  -- A legacy term has neither an end nor a kind, a v2 term both.
  -- squawk-ignore constraint-missing-not-valid
  ADD CONSTRAINT faculty_exam_term_v2_whole CHECK ((ends_on IS NULL) = (kind IS NULL)),
  -- squawk-ignore constraint-missing-not-valid
  ADD CONSTRAINT faculty_exam_term_ends_after CHECK (ends_on >= starts_on),
  -- A written window is exactly a subterm, and only a v2 term has subterms or is one.
  -- squawk-ignore constraint-missing-not-valid
  ADD CONSTRAINT faculty_exam_term_window_parent CHECK ((parent_id IS NULL) = (granularity = 'period')),
  -- squawk-ignore constraint-missing-not-valid
  ADD CONSTRAINT faculty_exam_term_v2_only CHECK (ends_on IS NOT NULL OR (parent_id IS NULL AND scope_note IS NULL)),
  -- squawk-ignore constraint-missing-not-valid
  ADD CONSTRAINT faculty_exam_term_not_own_parent CHECK (parent_id <> id),
  -- squawk-ignore constraint-missing-not-valid, adding-foreign-key-constraint
  ADD CONSTRAINT faculty_exam_term_parent_fkey FOREIGN KEY (parent_id, institution_id)
    REFERENCES institution.faculty_exam_term (id, institution_id);
-- squawk-ignore require-concurrent-index-creation
CREATE INDEX faculty_exam_term_parent_idx ON institution.faculty_exam_term (parent_id) WHERE parent_id IS NOT NULL;

-- Only the withdrawal changes a row, once, and nothing else of it (the v2
-- columns included).
CREATE OR REPLACE FUNCTION institution.guard_exam_term_change() RETURNS trigger
LANGUAGE plpgsql SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'UPDATE'
     AND OLD.withdrawn_at IS NULL AND NEW.withdrawn_at IS NOT NULL
     AND NEW.id = OLD.id AND NEW.institution_id = OLD.institution_id AND NEW.name = OLD.name
     AND NEW.starts_on = OLD.starts_on AND NEW.source_url = OLD.source_url
     AND NEW.added_by = OLD.added_by AND NEW.added_at = OLD.added_at
     AND NEW.ends_on IS NOT DISTINCT FROM OLD.ends_on AND NEW.kind IS NOT DISTINCT FROM OLD.kind
     AND NEW.granularity = OLD.granularity AND NEW.parent_id IS NOT DISTINCT FROM OLD.parent_id
     AND NEW.scope_note IS NOT DISTINCT FROM OLD.scope_note THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'exam term is immutable' USING ERRCODE = 'ZD403';
END
$$;

-- A subterm's parent: a standing v2 period of the same institution that is no
-- subterm itself, locked FOR SHARE so a withdrawal waits for this insert (and
-- then withdraws the new subterm with it) or, when it committed first, leaves
-- no parent to find. The subterm lies inside the parent's days.
CREATE FUNCTION institution.guard_exam_term_parent() RETURNS trigger
LANGUAGE plpgsql SET search_path = ''
AS $$
DECLARE
  v_parent institution.faculty_exam_term;
BEGIN
  IF NEW.parent_id IS NULL THEN
    RETURN NEW;
  END IF;
  SELECT * INTO v_parent FROM institution.faculty_exam_term p
   WHERE p.id = NEW.parent_id AND p.institution_id = NEW.institution_id AND p.withdrawn_at IS NULL
   FOR SHARE OF p;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;
  IF v_parent.parent_id IS NOT NULL OR v_parent.ends_on IS NULL
     OR NEW.starts_on < v_parent.starts_on OR NEW.ends_on > v_parent.ends_on THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER faculty_exam_term_parent BEFORE INSERT ON institution.faculty_exam_term
  FOR EACH ROW EXECUTE FUNCTION institution.guard_exam_term_parent();

-- v1 add: unchanged, except that a standing v2 term of the same day and name
-- is a conflict even with the same source (the v1 shape would lose its end,
-- kind and subterms).
CREATE OR REPLACE FUNCTION institution.add_faculty_exam_term(p_name text, p_starts_on date, p_source_url text)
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

  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
    'faculty_exam_term:' || actor.institution_id::text, 0));
  SELECT * INTO v_existing FROM institution.faculty_exam_term t
   WHERE t.institution_id = actor.institution_id AND t.withdrawn_at IS NULL
     AND t.starts_on = p_starts_on AND t.name = p_name;
  IF FOUND THEN
    IF v_existing.source_url = p_source_url AND v_existing.ends_on IS NULL THEN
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

-- Withdrawal (v1 and v2 alike): the term and, when it is a period, its
-- standing subterms, with the same author and time. A subterm alone may be
-- withdrawn. An unknown term, another institution's and one already withdrawn
-- are the same ZD404.
CREATE OR REPLACE FUNCTION institution.withdraw_faculty_exam_term(p_term_id uuid) RETURNS void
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
  UPDATE institution.faculty_exam_term t
     SET withdrawn_by = actor.user_id, withdrawn_at = now()
   WHERE t.parent_id = p_term_id AND t.institution_id = actor.institution_id AND t.withdrawn_at IS NULL;
END
$$;

-- The administrator's v2 list: every standing term of the own institution with
-- all it holds (a legacy term with a null end and kind), by day, then name,
-- then id, as the v1 list.
CREATE FUNCTION institution.faculty_exam_terms_v2()
RETURNS TABLE (id uuid, parent_id uuid, name text, starts_on date, ends_on date, kind text,
               granularity text, source_url text, scope_note text, added_at timestamptz)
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
    SELECT t.id, t.parent_id, t.name, t.starts_on, t.ends_on, t.kind, t.granularity, t.source_url,
           t.scope_note, t.added_at
      FROM institution.faculty_exam_term t
     WHERE t.institution_id = actor.institution_id AND t.withdrawn_at IS NULL
     ORDER BY t.starts_on, t.name, t.id;
END
$$;

-- Adds a v2 term and returns its id. The same day and name as a standing term
-- answers that term when everything else is the same too (a retry writes
-- nothing), and is ZD409 otherwise (another end, kind, granularity, parent,
-- note or source, or a v1 term). A parent that is unknown, another
-- institution's or withdrawn is ZD404; one that is a subterm or a legacy term,
-- or days outside the parent's, ZD422 (guard_exam_term_parent).
CREATE FUNCTION institution.add_faculty_exam_term_v2(
  p_name text, p_starts_on date, p_ends_on date, p_kind text, p_granularity text,
  p_parent_id uuid, p_scope_note text, p_source_url text)
RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  actor record;
  v_existing institution.faculty_exam_term;
  v_id uuid;
BEGIN
  SELECT * INTO actor FROM institution.require_exam_term_admin();
  IF p_name IS NULL OR p_starts_on IS NULL OR p_ends_on IS NULL OR p_kind IS NULL
     OR p_granularity IS NULL OR p_source_url IS NULL
     OR NOT institution.is_exam_term_name(p_name)
     OR NOT institution.is_exam_term_source(p_source_url)
     OR (p_scope_note IS NOT NULL AND NOT institution.is_exam_term_note(p_scope_note))
     OR p_starts_on NOT BETWEEN DATE '2000-01-01' AND DATE '2099-12-31'
     OR p_ends_on NOT BETWEEN DATE '2000-01-01' AND DATE '2099-12-31'
     OR p_ends_on < p_starts_on
     OR p_kind NOT IN ('regular', 'preterm', 'extraordinary')
     OR p_granularity NOT IN ('period', 'written_window')
     OR (p_parent_id IS NULL) <> (p_granularity = 'period') THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
    'faculty_exam_term:' || actor.institution_id::text, 0));
  SELECT * INTO v_existing FROM institution.faculty_exam_term t
   WHERE t.institution_id = actor.institution_id AND t.withdrawn_at IS NULL
     AND t.starts_on = p_starts_on AND t.name = p_name;
  IF FOUND THEN
    IF v_existing.ends_on = p_ends_on AND v_existing.kind = p_kind
       AND v_existing.granularity = p_granularity
       AND v_existing.parent_id IS NOT DISTINCT FROM p_parent_id
       AND v_existing.scope_note IS NOT DISTINCT FROM p_scope_note
       AND v_existing.source_url = p_source_url THEN
      RETURN v_existing.id;
    END IF;
    RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
  END IF;
  IF (SELECT count(*) FROM institution.faculty_exam_term t
       WHERE t.institution_id = actor.institution_id AND t.withdrawn_at IS NULL) >= 500 THEN
    RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
  END IF;

  INSERT INTO institution.faculty_exam_term
    (institution_id, name, starts_on, ends_on, kind, granularity, parent_id, scope_note, source_url, added_by)
  VALUES (actor.institution_id, p_name, p_starts_on, p_ends_on, p_kind, p_granularity, p_parent_id,
          p_scope_note, p_source_url, actor.user_id)
  RETURNING id INTO v_id;
  RETURN v_id;
END
$$;

-- The calendar day of an instant in Zagreb (CET and CEST alike).
CREATE FUNCTION institution.zagreb_day(p_at timestamptz) RETURNS date
LANGUAGE sql STABLE STRICT SET search_path = ''
AS $$
  SELECT (p_at AT TIME ZONE 'Europe/Zagreb')::date
$$;

-- The v2 view of the standing terms of the session's institution
-- (app.current_actor; never an institution as input, 033) on day p_day: the
-- first period (rank 1) and every other current period, then the current and
-- upcoming subterms of those periods (ranked under their parent). Ended terms,
-- a legacy term after its first day and withdrawn terms never appear. No
-- relation check and no grant to the web process: only the definer below
-- calls it, after the check, with today in Zagreb.
CREATE FUNCTION institution.exam_terms_on(p_day date)
RETURNS TABLE (term_id uuid, parent_id uuid, name text, starts_on date, ends_on date, kind text,
               granularity text, source_url text, scope_note text, state text, rank_no integer)
LANGUAGE sql STABLE SET search_path = ''
AS $$
  WITH standing AS (
    SELECT t.id, t.parent_id, t.name, t.starts_on, t.ends_on, t.kind, t.granularity, t.source_url,
           t.scope_note,
           CASE WHEN t.starts_on > p_day THEN 'upcoming'
                WHEN t.ends_on IS NULL AND t.starts_on = p_day THEN 'current'
                WHEN t.ends_on >= p_day THEN 'current' END AS state
      FROM institution.faculty_exam_term t
     WHERE t.institution_id = (SELECT a.institution_id FROM app.current_actor() a) AND t.withdrawn_at IS NULL
  ), period AS (
    SELECT s.*, (row_number() OVER (ORDER BY s.state = 'upcoming', s.starts_on, s.ends_on NULLS LAST, s.id))::integer AS rank_no
      FROM standing s
     WHERE s.parent_id IS NULL AND s.state IS NOT NULL
  ), shown AS (
    SELECT p.* FROM period p WHERE p.rank_no = 1 OR p.state = 'current'
  )
  SELECT v.id, v.parent_id, v.name, v.starts_on, v.ends_on, v.kind, v.granularity, v.source_url,
         v.scope_note, v.state, v.rank_no
    FROM (
      SELECT s.* FROM shown s
      UNION ALL
      SELECT c.*, (row_number() OVER (PARTITION BY c.parent_id ORDER BY c.starts_on, c.ends_on, c.id))::integer
        FROM standing c
       WHERE c.state IS NOT NULL AND c.parent_id IN (SELECT s.id FROM shown s)
    ) v
   ORDER BY v.parent_id IS NOT NULL, v.rank_no, v.parent_id
$$;

-- The student's v2 read for today in Zagreb. Anyone who is no student of the
-- institution (C-23: an open student membership of one of its courses or the
-- student of an open mentorship with an assignment) is ZD404.
CREATE FUNCTION institution.student_faculty_exam_terms_v2()
RETURNS TABLE (term_id uuid, parent_id uuid, name text, starts_on date, ends_on date, kind text,
               granularity text, source_url text, scope_note text, state text, rank_no integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  actor record;
BEGIN
  SELECT * INTO actor FROM institution.require_actor();
  IF NOT institution.actor_reads_faculty_rules_as_student() THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;
  RETURN QUERY
    SELECT * FROM institution.exam_terms_on(institution.zagreb_day(pg_catalog.now()));
END
$$;

REVOKE ALL ON FUNCTION institution.is_exam_term_note(text), institution.guard_exam_term_parent(),
  institution.faculty_exam_terms_v2(), institution.add_faculty_exam_term_v2(text, date, date, text, text, uuid, text, text),
  institution.zagreb_day(timestamptz), institution.exam_terms_on(date),
  institution.student_faculty_exam_terms_v2()
  FROM PUBLIC;
GRANT EXECUTE ON FUNCTION institution.faculty_exam_terms_v2(),
  institution.add_faculty_exam_term_v2(text, date, date, text, text, uuid, text, text),
  institution.student_faculty_exam_terms_v2()
  TO ductus_app;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA institution FROM ductus_identity;

-- migrate:down
-- Local only: staging and production migrate forward (docs/BACKEND.md 6).
-- Refuses while a v2 term exists (withdrawn ones included): dropping the
-- columns would lose its end, kind and subterms without a trace. Withdraw is
-- not enough; such a database migrates forward only.
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA institution TO ductus_identity;
SET LOCAL ROLE ductus_identity;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM institution.faculty_exam_term t WHERE t.ends_on IS NOT NULL) THEN
    RAISE EXCEPTION 'v2 exam terms exist; rok_fakulteta_v2 is not rolled back' USING ERRCODE = 'ZD409';
  END IF;
END
$$;

DROP FUNCTION institution.student_faculty_exam_terms_v2();
DROP FUNCTION institution.exam_terms_on(date);
DROP FUNCTION institution.zagreb_day(timestamptz);
DROP FUNCTION institution.add_faculty_exam_term_v2(text, date, date, text, text, uuid, text, text);
DROP FUNCTION institution.faculty_exam_terms_v2();
DROP TRIGGER faculty_exam_term_parent ON institution.faculty_exam_term;
DROP FUNCTION institution.guard_exam_term_parent();

CREATE OR REPLACE FUNCTION institution.withdraw_faculty_exam_term(p_term_id uuid) RETURNS void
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

CREATE OR REPLACE FUNCTION institution.add_faculty_exam_term(p_name text, p_starts_on date, p_source_url text)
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

CREATE OR REPLACE FUNCTION institution.guard_exam_term_change() RETURNS trigger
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

DROP INDEX institution.faculty_exam_term_parent_idx;
ALTER TABLE institution.faculty_exam_term
  DROP CONSTRAINT faculty_exam_term_parent_fkey,
  DROP CONSTRAINT faculty_exam_term_not_own_parent,
  DROP CONSTRAINT faculty_exam_term_v2_only,
  DROP CONSTRAINT faculty_exam_term_window_parent,
  DROP CONSTRAINT faculty_exam_term_ends_after,
  DROP CONSTRAINT faculty_exam_term_v2_whole,
  DROP CONSTRAINT faculty_exam_term_id_institution_key,
  DROP COLUMN scope_note,
  DROP COLUMN parent_id,
  DROP COLUMN granularity,
  DROP COLUMN kind,
  DROP COLUMN ends_on;
DROP FUNCTION institution.is_exam_term_note(text);

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA institution FROM ductus_identity;
