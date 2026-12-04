-- migrate:up
-- SRV-ROK-PRIJEDLOZI (Ductus#2063; owner decision of 4. 12.): exam terms are
-- collected automatically and a person confirms them with one click. A tool
-- outside the server reads the faculty's public calendar and writes a
-- ductura-local-calendar-proposal/1 document (Ductus#2063 c.7396684518); a
-- confirmed, unrevoked administrator of the institution loads the terms of the
-- own faculty from it as proposals. The server never fetches anything: the
-- source link, the SHA-256 of the fetched source, the time of the fetch and the
-- tool's label are what the tool says, kept beside each proposal.
--
-- A proposal is never a term. It becomes one only when the administrator
-- confirms it, through institution.add_faculty_exam_term_v2 (the same checks,
-- role, lock, limit and trail as a term entered by hand: the term row keeps
-- who added it and when). A standing term of the same day and name with the
-- same end, kind, granularity and period is the same term: the confirmation
-- links it and writes no term. Any other standing term of that day and name is
-- ZD409: a proposal never rewrites, withdraws or hides a confirmed term.
--
-- A written window names its period by the period's day and name. It is
-- confirmed only under a standing v2 period of that day and name (the period
-- is confirmed first, or was entered by hand); otherwise ZD409.
--
-- Loading again is idempotent: a term whose latest proposal (pending,
-- confirmed or rejected) has the same content (the v2 fields, the source and
-- its SHA-256) adds nothing, so a rejected proposal stays rejected and a
-- confirmed one is not proposed again until the source changes. A changed term
-- supersedes the pending proposal of its day and name. A proposal changes only
-- once, from pending to confirmed, rejected or superseded, with who decided it
-- and when; it is never deleted, so the table is its own trail.
--
-- Errors carry no input: ZD401 no session, ZD403 not an administrator, ZD404
-- no such proposal (unknown or another institution's), ZD409 a proposal that is
-- no longer pending, a different standing term, a window without its standing
-- period, 1000 pending proposals or 500 standing terms, ZD422 invalid input.
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA institution TO ductus_identity;
SET LOCAL ROLE ductus_identity;

-- The label of the tool that wrote the proposal, e.g. "alat-rok-skupljac/1".
CREATE FUNCTION institution.is_exam_term_tool(p_tool text) RETURNS boolean
LANGUAGE sql IMMUTABLE STRICT SET search_path = ''
AS $$
  SELECT p_tool ~ '^[A-Za-z0-9][A-Za-z0-9._/@+-]{0,63}$'
$$;

CREATE TABLE institution.faculty_exam_term_proposal (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  institution_id uuid NOT NULL REFERENCES identity.institution (id),
  name text NOT NULL CHECK (institution.is_exam_term_name(name)),
  starts_on date NOT NULL CHECK (starts_on BETWEEN DATE '2000-01-01' AND DATE '2099-12-31'),
  ends_on date NOT NULL CHECK (ends_on BETWEEN DATE '2000-01-01' AND DATE '2099-12-31'),
  kind text NOT NULL CHECK (kind IN ('regular', 'preterm', 'extraordinary')),
  granularity text NOT NULL CHECK (granularity IN ('period', 'written_window')),
  parent_name text CHECK (institution.is_exam_term_name(parent_name)),
  parent_starts_on date,
  scope_note text CHECK (institution.is_exam_term_note(scope_note)),
  source_url text NOT NULL CHECK (institution.is_exam_term_source(source_url)),
  source_sha256 text NOT NULL CHECK (source_sha256 ~ '^[0-9a-f]{64}$'),
  fetched_at timestamptz NOT NULL CHECK (fetched_at >= TIMESTAMPTZ '2000-01-01 00:00:00+00'),
  tool text NOT NULL CHECK (institution.is_exam_term_tool(tool)),
  loaded_by uuid NOT NULL,
  loaded_at timestamptz NOT NULL DEFAULT now(),
  -- The order of loads: taken at the insert, under the institution's load
  -- lock, so it follows the serialized order (loaded_at is the start of the
  -- transaction and ties within one).
  load_seq bigint GENERATED ALWAYS AS IDENTITY,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'confirmed', 'rejected', 'superseded')),
  decided_by uuid,
  decided_at timestamptz,
  -- The term a confirmation answered, written only by
  -- confirm_faculty_exam_term_proposal with a standing term of the same
  -- institution. No foreign key: the terms table refuses TRUNCATE with its own
  -- error (ZD403), which a reference to it would replace.
  term_id uuid,
  FOREIGN KEY (loaded_by, institution_id) REFERENCES identity.user_account (id, institution_id),
  FOREIGN KEY (decided_by, institution_id) REFERENCES identity.user_account (id, institution_id),
  CHECK (ends_on >= starts_on),
  CHECK ((parent_name IS NULL) = (granularity = 'period')),
  CHECK ((parent_name IS NULL) = (parent_starts_on IS NULL)),
  CHECK ((decided_by IS NULL) = (decided_at IS NULL)),
  CHECK ((status = 'pending') = (decided_at IS NULL)),
  CHECK ((status = 'confirmed') = (term_id IS NOT NULL))
);
-- One pending proposal per day and name.
CREATE UNIQUE INDEX faculty_exam_term_proposal_pending_idx
  ON institution.faculty_exam_term_proposal (institution_id, starts_on, name) WHERE status = 'pending';
CREATE INDEX faculty_exam_term_proposal_day_idx
  ON institution.faculty_exam_term_proposal (institution_id, starts_on, name, load_seq);
CREATE INDEX faculty_exam_term_proposal_loaded_by_idx ON institution.faculty_exam_term_proposal (loaded_by);
CREATE INDEX faculty_exam_term_proposal_decided_by_idx ON institution.faculty_exam_term_proposal (decided_by);

-- Only the decision changes a row, once, and nothing else of it.
CREATE FUNCTION institution.guard_exam_term_proposal_change() RETURNS trigger
LANGUAGE plpgsql SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'UPDATE'
     AND OLD.status = 'pending' AND NEW.status <> 'pending'
     AND NEW.id = OLD.id AND NEW.institution_id = OLD.institution_id AND NEW.name = OLD.name
     AND NEW.starts_on = OLD.starts_on AND NEW.ends_on = OLD.ends_on AND NEW.kind = OLD.kind
     AND NEW.granularity = OLD.granularity
     AND NEW.parent_name IS NOT DISTINCT FROM OLD.parent_name
     AND NEW.parent_starts_on IS NOT DISTINCT FROM OLD.parent_starts_on
     AND NEW.scope_note IS NOT DISTINCT FROM OLD.scope_note
     AND NEW.source_url = OLD.source_url AND NEW.source_sha256 = OLD.source_sha256
     AND NEW.fetched_at = OLD.fetched_at AND NEW.tool = OLD.tool
     AND NEW.loaded_by = OLD.loaded_by AND NEW.loaded_at = OLD.loaded_at
     AND NEW.load_seq = OLD.load_seq THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'exam term proposal is immutable' USING ERRCODE = 'ZD403';
END
$$;
CREATE TRIGGER faculty_exam_term_proposal_immutable BEFORE UPDATE OR DELETE ON institution.faculty_exam_term_proposal
  FOR EACH ROW EXECUTE FUNCTION institution.guard_exam_term_proposal_change();
CREATE TRIGGER faculty_exam_term_proposal_no_truncate BEFORE TRUNCATE ON institution.faculty_exam_term_proposal
  FOR EACH STATEMENT EXECUTE FUNCTION institution.guard_exam_term_proposal_change();

ALTER TABLE institution.faculty_exam_term_proposal ENABLE ROW LEVEL SECURITY;
ALTER TABLE institution.faculty_exam_term_proposal FORCE ROW LEVEL SECURITY;
CREATE POLICY faculty_exam_term_proposal_owner ON institution.faculty_exam_term_proposal TO ductus_identity
  USING (true) WITH CHECK (true);

-- The terms of a load as rows; a day or an instant that does not parse throws
-- (the caller turns it into ZD422). Missing keys are nulls.
CREATE FUNCTION institution.exam_term_proposal_rows(p_terms jsonb)
RETURNS TABLE (name text, starts_on date, ends_on date, kind text, granularity text, parent_name text,
               parent_starts_on date, scope_note text, source_url text, source_sha256 text,
               fetched_at timestamptz)
LANGUAGE sql STABLE STRICT SET search_path = ''
AS $$
  SELECT r.name, r."startsOn"::date, r."endsOn"::date, r.kind, r.granularity, r."parentName",
         r."parentStartsOn"::date, r."scopeNote", r."sourceUrl", r."sourceSha256", r."fetchedAt"::timestamptz
    FROM pg_catalog.jsonb_to_recordset(p_terms) AS r(
      name text, "startsOn" text, "endsOn" text, kind text, granularity text, "parentName" text,
      "parentStartsOn" text, "scopeNote" text, "sourceUrl" text, "sourceSha256" text, "fetchedAt" text)
$$;

-- Loads the proposals of one document for the own institution: 1 to 200
-- terms as a JSON array of objects with the keys name, startsOn, endsOn,
-- kind, granularity, parentName, parentStartsOn, scopeNote, sourceUrl,
-- sourceSha256 and fetchedAt; one tool label for all. All or nothing: any
-- invalid term, two terms of the same day and name, a window without its
-- period in the same document or outside its days is ZD422.
CREATE FUNCTION institution.load_faculty_exam_term_proposals(p_tool text, p_terms jsonb)
RETURNS TABLE (added integer, unchanged integer, superseded integer)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  actor record;
  v_term record;
  v_latest institution.faculty_exam_term_proposal;
  v_added integer := 0;
  v_unchanged integer := 0;
  v_superseded integer := 0;
BEGIN
  SELECT * INTO actor FROM institution.require_exam_term_admin();
  IF p_tool IS NULL OR NOT institution.is_exam_term_tool(p_tool)
     OR p_terms IS NULL OR pg_catalog.jsonb_typeof(p_terms) <> 'array'
     OR pg_catalog.jsonb_array_length(p_terms) NOT BETWEEN 1 AND 200
     OR EXISTS (SELECT 1 FROM pg_catalog.jsonb_array_elements(p_terms) e(value)
                 WHERE pg_catalog.jsonb_typeof(e.value) <> 'object') THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;

  BEGIN
    IF EXISTS (
      SELECT 1 FROM institution.exam_term_proposal_rows(p_terms) t
       WHERE t.name IS NULL OR t.starts_on IS NULL OR t.ends_on IS NULL OR t.kind IS NULL
          OR t.granularity IS NULL OR t.source_url IS NULL OR t.source_sha256 IS NULL OR t.fetched_at IS NULL
          OR NOT institution.is_exam_term_name(t.name)
          OR t.starts_on NOT BETWEEN DATE '2000-01-01' AND DATE '2099-12-31'
          OR t.ends_on NOT BETWEEN DATE '2000-01-01' AND DATE '2099-12-31'
          OR t.ends_on < t.starts_on
          OR t.kind NOT IN ('regular', 'preterm', 'extraordinary')
          OR t.granularity NOT IN ('period', 'written_window')
          OR (t.parent_name IS NULL) <> (t.granularity = 'period')
          OR (t.parent_name IS NULL) <> (t.parent_starts_on IS NULL)
          OR (t.parent_name IS NOT NULL AND NOT institution.is_exam_term_name(t.parent_name))
          OR (t.scope_note IS NOT NULL AND NOT institution.is_exam_term_note(t.scope_note))
          OR NOT institution.is_exam_term_source(t.source_url)
          OR t.source_sha256 !~ '^[0-9a-f]{64}$'
          OR t.fetched_at < TIMESTAMPTZ '2000-01-01 00:00:00+00'
          OR t.fetched_at > pg_catalog.now() + interval '5 minutes'
    ) OR EXISTS (
      SELECT 1 FROM institution.exam_term_proposal_rows(p_terms) t
       GROUP BY t.starts_on, t.name HAVING count(*) > 1
    ) OR EXISTS (
      SELECT 1 FROM institution.exam_term_proposal_rows(p_terms) w
       WHERE w.granularity = 'written_window' AND NOT EXISTS (
         SELECT 1 FROM institution.exam_term_proposal_rows(p_terms) p
          WHERE p.granularity = 'period' AND p.starts_on = w.parent_starts_on AND p.name = w.parent_name
            AND p.starts_on <= w.starts_on AND p.ends_on >= w.ends_on)
    ) THEN
      RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
    END IF;
  EXCEPTION WHEN invalid_datetime_format OR datetime_field_overflow OR invalid_text_representation
            OR invalid_parameter_value OR invalid_time_zone_displacement_value OR untranslatable_character
            OR character_not_in_repertoire THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END;

  -- Loads of one institution run one at a time.
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
    'faculty_exam_term_proposal:' || actor.institution_id::text, 0));
  FOR v_term IN SELECT * FROM institution.exam_term_proposal_rows(p_terms) t ORDER BY t.starts_on, t.name LOOP
    SELECT * INTO v_latest FROM institution.faculty_exam_term_proposal p
     WHERE p.institution_id = actor.institution_id AND p.starts_on = v_term.starts_on
       AND p.name = v_term.name AND p.status <> 'superseded'
     ORDER BY p.load_seq DESC LIMIT 1;
    IF FOUND AND v_latest.ends_on = v_term.ends_on AND v_latest.kind = v_term.kind
       AND v_latest.granularity = v_term.granularity
       AND v_latest.parent_name IS NOT DISTINCT FROM v_term.parent_name
       AND v_latest.parent_starts_on IS NOT DISTINCT FROM v_term.parent_starts_on
       AND v_latest.scope_note IS NOT DISTINCT FROM v_term.scope_note
       AND v_latest.source_url = v_term.source_url AND v_latest.source_sha256 = v_term.source_sha256 THEN
      v_unchanged := v_unchanged + 1;
      CONTINUE;
    END IF;
    UPDATE institution.faculty_exam_term_proposal p
       SET status = 'superseded', decided_by = actor.user_id, decided_at = pg_catalog.now()
     WHERE p.institution_id = actor.institution_id AND p.starts_on = v_term.starts_on
       AND p.name = v_term.name AND p.status = 'pending';
    IF FOUND THEN
      v_superseded := v_superseded + 1;
    END IF;
    INSERT INTO institution.faculty_exam_term_proposal
      (institution_id, name, starts_on, ends_on, kind, granularity, parent_name, parent_starts_on,
       scope_note, source_url, source_sha256, fetched_at, tool, loaded_by)
    VALUES (actor.institution_id, v_term.name, v_term.starts_on, v_term.ends_on, v_term.kind,
            v_term.granularity, v_term.parent_name, v_term.parent_starts_on, v_term.scope_note,
            v_term.source_url, v_term.source_sha256, v_term.fetched_at, p_tool, actor.user_id);
    v_added := v_added + 1;
  END LOOP;
  IF (SELECT count(*) FROM institution.faculty_exam_term_proposal p
       WHERE p.institution_id = actor.institution_id AND p.status = 'pending') > 1000 THEN
    RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
  END IF;
  RETURN QUERY SELECT v_added, v_unchanged, v_superseded;
END
$$;

-- The pending proposals of the own institution for its administrator, by day,
-- then periods before windows, then name, then id.
CREATE FUNCTION institution.faculty_exam_term_proposals()
RETURNS TABLE (id uuid, name text, starts_on date, ends_on date, kind text, granularity text,
               parent_name text, parent_starts_on date, scope_note text, source_url text,
               source_sha256 text, fetched_at timestamptz, tool text, loaded_at timestamptz)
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
    SELECT p.id, p.name, p.starts_on, p.ends_on, p.kind, p.granularity, p.parent_name,
           p.parent_starts_on, p.scope_note, p.source_url, p.source_sha256, p.fetched_at, p.tool,
           p.loaded_at
      FROM institution.faculty_exam_term_proposal p
     WHERE p.institution_id = actor.institution_id AND p.status = 'pending'
     ORDER BY p.starts_on, p.granularity = 'written_window', p.name, p.id;
END
$$;

-- Confirms a pending proposal of the own institution and returns the id of its
-- term: a new one through add_faculty_exam_term_v2, or the standing term of the
-- same day, name, end, kind, granularity and period. A confirmed proposal
-- answers its term again (a retry).
CREATE FUNCTION institution.confirm_faculty_exam_term_proposal(p_proposal_id uuid) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  actor record;
  v_proposal institution.faculty_exam_term_proposal;
  v_existing institution.faculty_exam_term;
  v_parent_id uuid;
  v_term_id uuid;
BEGIN
  SELECT * INTO actor FROM institution.require_exam_term_admin();
  SELECT * INTO v_proposal FROM institution.faculty_exam_term_proposal p
   WHERE p.id = p_proposal_id AND p.institution_id = actor.institution_id
   FOR UPDATE OF p;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;
  IF v_proposal.status = 'confirmed' THEN
    RETURN v_proposal.term_id;
  END IF;
  IF v_proposal.status <> 'pending' THEN
    RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
  END IF;

  -- The same lock as add_faculty_exam_term_v2: the checks below and its insert
  -- see the same standing terms.
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
    'faculty_exam_term:' || actor.institution_id::text, 0));
  -- A window needs its standing period, and lies inside the period's days as
  -- they stand: a period entered or confirmed with an earlier end than the
  -- document's is a conflict, never the ZD422 of guard_exam_term_parent.
  -- The period row is locked FOR SHARE, as guard_exam_term_parent locks it: a
  -- withdrawal that is under way (withdraw_faculty_exam_term takes no advisory
  -- lock) is waited for, and the row it leaves withdrawn no longer matches, so
  -- the answer is this ZD409, never the trigger's ZD404 after the fact.
  IF v_proposal.granularity = 'written_window' THEN
    SELECT t.id INTO v_parent_id FROM institution.faculty_exam_term t
     WHERE t.institution_id = actor.institution_id AND t.withdrawn_at IS NULL
       AND t.starts_on = v_proposal.parent_starts_on AND t.name = v_proposal.parent_name
       AND t.parent_id IS NULL AND t.ends_on IS NOT NULL
       AND t.starts_on <= v_proposal.starts_on AND t.ends_on >= v_proposal.ends_on
     FOR SHARE OF t;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
    END IF;
  END IF;
  SELECT * INTO v_existing FROM institution.faculty_exam_term t
   WHERE t.institution_id = actor.institution_id AND t.withdrawn_at IS NULL
     AND t.starts_on = v_proposal.starts_on AND t.name = v_proposal.name;
  IF FOUND THEN
    IF v_existing.ends_on IS DISTINCT FROM v_proposal.ends_on OR v_existing.kind IS DISTINCT FROM v_proposal.kind
       OR v_existing.granularity <> v_proposal.granularity
       OR v_existing.parent_id IS DISTINCT FROM v_parent_id THEN
      RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
    END IF;
    v_term_id := v_existing.id;
  ELSE
    v_term_id := institution.add_faculty_exam_term_v2(
      v_proposal.name, v_proposal.starts_on, v_proposal.ends_on, v_proposal.kind,
      v_proposal.granularity, v_parent_id, v_proposal.scope_note, v_proposal.source_url);
  END IF;

  UPDATE institution.faculty_exam_term_proposal p
     SET status = 'confirmed', decided_by = actor.user_id, decided_at = pg_catalog.now(), term_id = v_term_id
   WHERE p.id = v_proposal.id;
  RETURN v_term_id;
END
$$;

-- Rejects a pending proposal of the own institution; a rejected one again is a
-- retry. A confirmed or superseded one is ZD409.
CREATE FUNCTION institution.reject_faculty_exam_term_proposal(p_proposal_id uuid) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  actor record;
  v_status text;
BEGIN
  SELECT * INTO actor FROM institution.require_exam_term_admin();
  SELECT p.status INTO v_status FROM institution.faculty_exam_term_proposal p
   WHERE p.id = p_proposal_id AND p.institution_id = actor.institution_id
   FOR UPDATE OF p;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;
  IF v_status = 'rejected' THEN
    RETURN;
  END IF;
  IF v_status <> 'pending' THEN
    RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
  END IF;
  UPDATE institution.faculty_exam_term_proposal p
     SET status = 'rejected', decided_by = actor.user_id, decided_at = pg_catalog.now()
   WHERE p.id = p_proposal_id;
END
$$;

REVOKE ALL ON FUNCTION institution.is_exam_term_tool(text), institution.guard_exam_term_proposal_change(),
  institution.exam_term_proposal_rows(jsonb),
  institution.load_faculty_exam_term_proposals(text, jsonb), institution.faculty_exam_term_proposals(),
  institution.confirm_faculty_exam_term_proposal(uuid), institution.reject_faculty_exam_term_proposal(uuid)
  FROM PUBLIC;
GRANT EXECUTE ON FUNCTION institution.load_faculty_exam_term_proposals(text, jsonb),
  institution.faculty_exam_term_proposals(), institution.confirm_faculty_exam_term_proposal(uuid),
  institution.reject_faculty_exam_term_proposal(uuid)
  TO ductus_app;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA institution FROM ductus_identity;

-- migrate:down
-- Local only: staging and production migrate forward (docs/BACKEND.md 6).
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA institution TO ductus_identity;
SET LOCAL ROLE ductus_identity;

DROP FUNCTION institution.reject_faculty_exam_term_proposal(uuid);
DROP FUNCTION institution.confirm_faculty_exam_term_proposal(uuid);
DROP FUNCTION institution.faculty_exam_term_proposals();
DROP FUNCTION institution.load_faculty_exam_term_proposals(text, jsonb);
DROP FUNCTION institution.exam_term_proposal_rows(jsonb);
DROP TABLE institution.faculty_exam_term_proposal;
DROP FUNCTION institution.guard_exam_term_proposal_change();
DROP FUNCTION institution.is_exam_term_tool(text);

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA institution FROM ductus_identity;
