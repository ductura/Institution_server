-- migrate:up
-- RITAM-ROK-SRV, part A (Ductus#2077, owner decision D-338 of 24. 12. 2026.): the
-- rhythm of typing is kept with the work and is deleted together with it. The rule
-- of 30 days after the submission (20261220510000) no longer holds.
--
--   * A burst has no date of deletion of its own: the column delete_after goes, with
--     every date already written, and with everything that set or read one (the three
--     triggers of a submission, a withdrawal and a return, the helpers and the
--     retention job app.input_rhythm_purge). No burst is deleted here. The scheduler
--     never ran that job outside a dry run.
--   * When the last document of a work is deleted, its bursts go in the same
--     transaction (evidence.delete_rhythm_with_the_work). Nothing deletes a document
--     yet; this holds from the first thing that does. evidence.project has one row per
--     assignment and student, which is the key of a burst.
--   * A burst and that deletion take the row of the project before they look, so a
--     burst written meanwhile is not left behind: either the deletion sees it, or the
--     burst finds no document and answers false, as while the recording is off.
--   * A burst is recorded for as long as the work exists, also more than 30 days after
--     the submission.
--
-- Unchanged: who switches the recording, app.input_rhythm_delete (its own step, once the
-- web has no button for it), the reads and every record of the work and its submission.
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA app, evidence TO ductus_evidence;
SET LOCAL ROLE ductus_identity;
-- squawk-ignore ban-drop-function
DROP FUNCTION app.input_rhythm_purge();
RESET ROLE;
SET LOCAL ROLE ductus_migrator;
SET LOCAL ROLE ductus_evidence;

-- 1. The burst: recorded while the work has a document.
CREATE OR REPLACE FUNCTION app.input_rhythm_add(p_assignment_id uuid, p_student_id uuid, p_gaps integer[])
RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_institution uuid;
  v_project text;
  v_gaps integer[];
  v_n integer := cardinality(p_gaps);
BEGIN
  SELECT a.institution_id INTO v_institution FROM app.current_actor() a;
  IF v_institution IS NULL THEN RETURN false; END IF;
  IF NOT app.input_rhythm_assignment_on(p_assignment_id) THEN
    RETURN false;
  END IF;
  SELECT p.id INTO v_project FROM evidence.project p
   WHERE p.institution_id = v_institution AND p.assignment_id = p_assignment_id AND p.principal_id = p_student_id
     FOR KEY SHARE;
  -- A statement of its own, so that it reads what the lock waited for.
  IF NOT EXISTS (SELECT 1 FROM evidence.document d
                  WHERE d.project_id = v_project AND d.institution_id = v_institution) THEN
    RETURN false;
  END IF;
  IF v_n > 130 THEN
    SELECT array_agg(p_gaps[1 + (i * v_n) / 130] ORDER BY i) INTO v_gaps FROM generate_series(0, 129) i;
  ELSE
    v_gaps := p_gaps;
  END IF;
  INSERT INTO evidence.input_rhythm (institution_id, assignment_id, student_id, gaps_ms)
  VALUES (v_institution, p_assignment_id, p_student_id, v_gaps);
  RETURN true;
END
$$;

-- 2. The dates and all that set them.
DROP TRIGGER evidence_submission_sets_rhythm_due ON evidence.submission;
DROP TRIGGER evidence_submission_withdrawal_sets_rhythm_due ON evidence.submission_withdrawal;
DROP TRIGGER evidence_submission_return_sets_rhythm_due ON evidence.submission_return;
-- squawk-ignore ban-drop-function
DROP FUNCTION evidence.input_rhythm_due_on_submission();
-- squawk-ignore ban-drop-function
DROP FUNCTION evidence.input_rhythm_due_on_uncount();
-- squawk-ignore ban-drop-function
DROP FUNCTION evidence.input_rhythm_shorten_due();
-- squawk-ignore ban-drop-function
DROP FUNCTION evidence.input_rhythm_due(uuid, uuid, uuid);
-- squawk-ignore ban-drop-function
DROP FUNCTION evidence.input_rhythm_lock(uuid, uuid, uuid);
-- squawk-ignore ban-drop-function
DROP FUNCTION app.input_rhythm_purge_due();
-- squawk-ignore ban-drop-function
DROP FUNCTION app.input_rhythm_retention_days();
-- No server code names the column; its index goes with it.
-- squawk-ignore ban-drop-column
ALTER TABLE evidence.input_rhythm DROP COLUMN delete_after;

-- 3. The work goes, its rhythm goes. SECURITY DEFINER, so that it holds whichever role
-- deletes the document.
CREATE FUNCTION evidence.delete_rhythm_with_the_work() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  PERFORM 1 FROM evidence.project p
   WHERE p.id = OLD.project_id AND p.institution_id = OLD.institution_id FOR UPDATE;
  DELETE FROM evidence.input_rhythm r USING evidence.project p
   WHERE p.id = OLD.project_id AND p.institution_id = OLD.institution_id
     AND r.institution_id = p.institution_id AND r.assignment_id = p.assignment_id
     AND r.student_id = p.principal_id
     AND NOT EXISTS (SELECT 1 FROM evidence.document d
                      WHERE d.project_id = p.id AND d.institution_id = p.institution_id);
  RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION evidence.delete_rhythm_with_the_work() FROM PUBLIC;
CREATE TRIGGER evidence_document_takes_its_rhythm AFTER DELETE ON evidence.document
  FOR EACH ROW EXECUTE FUNCTION evidence.delete_rhythm_with_the_work();

-- 4. The daily check of the triggers (20261221660000) expects the new one, not the old three.
DO $$
DECLARE
  v_def text := pg_catalog.pg_get_functiondef('evidence.owner_separation_problems()'::regprocedure);
  v record;
BEGIN
  FOR v IN SELECT * FROM (VALUES
    ('      (''submission'', ''evidence_submission_sets_rhythm_due'', ''evidence.input_rhythm_due_on_submission'', 5),' || E'\n', ''),
    ('      (''submission_return'', ''evidence_submission_return_sets_rhythm_due'', ''evidence.input_rhythm_due_on_uncount'', 5),' || E'\n', ''),
    ('      (''submission_withdrawal'', ''evidence_submission_withdrawal_sets_rhythm_due'', ''evidence.input_rhythm_due_on_uncount'', 5),' || E'\n', ''),
    ('      (''erasure'', ''erasure_append_only'',',
     '      (''document'', ''evidence_document_takes_its_rhythm'', ''evidence.delete_rhythm_with_the_work'', 9),' || E'\n'
     || '      (''erasure'', ''erasure_append_only'',')
  ) AS t (old, new)
  LOOP
    IF (pg_catalog.length(v_def) - pg_catalog.length(pg_catalog.replace(v_def, v.old, '')))
       <> pg_catalog.length(v.old) THEN
      RAISE EXCEPTION 'RITAM-ROK-SRV: owner_separation_problems does not contain the expected text once: %', v.old;
    END IF;
    v_def := pg_catalog.replace(v_def, v.old, v.new);
  END LOOP;
  EXECUTE v_def;
END
$$;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app, evidence FROM ductus_evidence;
RESET ROLE;

-- migrate:down
-- Local only; staging and production only go forward (Ductus docs/BACKEND.md §6). The dates
-- that were removed do not come back: each burst gets the date the earlier rule gives it now.
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA app, evidence TO ductus_evidence;
GRANT CREATE ON SCHEMA app TO ductus_identity;
SET LOCAL ROLE ductus_evidence;
DROP TRIGGER evidence_document_takes_its_rhythm ON evidence.document;
DROP FUNCTION evidence.delete_rhythm_with_the_work();
ALTER TABLE evidence.input_rhythm ADD COLUMN delete_after timestamptz;
CREATE INDEX input_rhythm_due_idx ON evidence.input_rhythm (delete_after);
CREATE OR REPLACE FUNCTION app.input_rhythm_retention_days()
 RETURNS integer
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO ''
AS $$ SELECT 30 $$;
REVOKE ALL ON FUNCTION app.input_rhythm_retention_days() FROM PUBLIC;
CREATE OR REPLACE FUNCTION evidence.input_rhythm_due(p_institution_id uuid, p_assignment_id uuid, p_student_id uuid)
 RETURNS timestamp with time zone
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $$
  SELECT s.requested_at + make_interval(days => app.input_rhythm_retention_days())
    FROM evidence.submission s
   WHERE s.institution_id = p_institution_id AND s.assignment_id = p_assignment_id
     AND s.principal_id = p_student_id AND NOT evidence.submission_withdrawn(s.id)
   ORDER BY s.requested_at DESC, s.recorded_at DESC
   LIMIT 1
$$;
REVOKE ALL ON FUNCTION evidence.input_rhythm_due(uuid,uuid,uuid) FROM PUBLIC;
CREATE OR REPLACE FUNCTION evidence.input_rhythm_lock(p_institution_id uuid, p_assignment_id uuid, p_student_id uuid)
 RETURNS void
 LANGUAGE sql
 SET search_path TO ''
AS $$
  SELECT pg_advisory_xact_lock(hashtextextended(
    'evidence.input_rhythm:' || p_institution_id::text || ':' || p_assignment_id::text || ':' || p_student_id::text, 0))
$$;
REVOKE ALL ON FUNCTION evidence.input_rhythm_lock(uuid,uuid,uuid) FROM PUBLIC;
CREATE OR REPLACE FUNCTION evidence.input_rhythm_due_on_submission()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO ''
AS $$
DECLARE
  v_due timestamptz := NEW.requested_at + make_interval(days => app.input_rhythm_retention_days());
BEGIN
  PERFORM evidence.input_rhythm_lock(NEW.institution_id, NEW.assignment_id, NEW.principal_id);
  UPDATE evidence.input_rhythm r SET delete_after = v_due
   WHERE r.institution_id = NEW.institution_id AND r.assignment_id = NEW.assignment_id
     AND r.student_id = NEW.principal_id AND (r.delete_after IS NULL OR r.delete_after > v_due);
  RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION evidence.input_rhythm_due_on_submission() FROM PUBLIC;
CREATE OR REPLACE FUNCTION evidence.input_rhythm_due_on_uncount()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO ''
AS $$
DECLARE
  v_old timestamptz;
BEGIN
  SELECT s.requested_at + make_interval(days => app.input_rhythm_retention_days()) INTO v_old
    FROM evidence.submission s WHERE s.id = NEW.submission_id;
  PERFORM evidence.input_rhythm_lock(NEW.institution_id, NEW.assignment_id, NEW.principal_id);
  UPDATE evidence.input_rhythm r
     SET delete_after = evidence.input_rhythm_due(NEW.institution_id, NEW.assignment_id, NEW.principal_id)
   WHERE r.institution_id = NEW.institution_id AND r.assignment_id = NEW.assignment_id
     AND r.student_id = NEW.principal_id AND r.delete_after = v_old AND r.delete_after > now();
  RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION evidence.input_rhythm_due_on_uncount() FROM PUBLIC;
CREATE OR REPLACE FUNCTION app.input_rhythm_purge_due()
 RETURNS integer
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO ''
AS $$
  WITH d AS (DELETE FROM evidence.input_rhythm WHERE delete_after <= now() RETURNING 1)
  SELECT count(*)::integer FROM d
$$;
REVOKE ALL ON FUNCTION app.input_rhythm_purge_due() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.input_rhythm_purge_due() TO ductus_identity;
CREATE OR REPLACE FUNCTION evidence.input_rhythm_shorten_due()
 RETURNS integer
 LANGUAGE sql
 SET search_path TO ''
AS $$
  WITH u AS (
    UPDATE evidence.input_rhythm r
       SET delete_after = d.due
      FROM (
        SELECT x.id, least(
                 x.delete_after,
                 (SELECT min(s.requested_at) FROM evidence.submission s
                   WHERE s.institution_id = x.institution_id AND s.assignment_id = x.assignment_id
                     AND s.principal_id = x.student_id AND s.recorded_at >= x.recorded_at)
                   + make_interval(days => app.input_rhythm_retention_days()),
                 evidence.input_rhythm_due(x.institution_id, x.assignment_id, x.student_id)) AS due
          FROM evidence.input_rhythm x) d
     WHERE d.id = r.id AND d.due IS DISTINCT FROM r.delete_after
    RETURNING 1)
  SELECT count(*)::integer FROM u
$$;
REVOKE ALL ON FUNCTION evidence.input_rhythm_shorten_due() FROM PUBLIC;
SELECT evidence.input_rhythm_shorten_due();
CREATE OR REPLACE FUNCTION app.input_rhythm_add(p_assignment_id uuid, p_student_id uuid, p_gaps integer[])
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $$
DECLARE
  v_institution uuid;
  v_gaps integer[];
  v_n integer := cardinality(p_gaps);
  v_due timestamptz;
BEGIN
  SELECT a.institution_id INTO v_institution FROM app.current_actor() a;
  IF v_institution IS NULL THEN RETURN false; END IF;
  IF NOT app.input_rhythm_assignment_on(p_assignment_id) THEN
    RETURN false;
  END IF;
  PERFORM evidence.input_rhythm_lock(v_institution, p_assignment_id, p_student_id);
  v_due := evidence.input_rhythm_due(v_institution, p_assignment_id, p_student_id);
  -- More than 30 days after the live submission: it would be due at once.
  IF v_due IS NOT NULL AND v_due <= now() THEN
    RETURN false;
  END IF;
  IF v_n > 130 THEN
    SELECT array_agg(p_gaps[1 + (i * v_n) / 130] ORDER BY i) INTO v_gaps FROM generate_series(0, 129) i;
  ELSE
    v_gaps := p_gaps;
  END IF;
  INSERT INTO evidence.input_rhythm (institution_id, assignment_id, student_id, gaps_ms, delete_after)
  VALUES (v_institution, p_assignment_id, p_student_id, v_gaps, v_due);
  RETURN true;
END
$$;
CREATE TRIGGER evidence_submission_sets_rhythm_due AFTER INSERT ON evidence.submission
  FOR EACH ROW EXECUTE FUNCTION evidence.input_rhythm_due_on_submission();
CREATE TRIGGER evidence_submission_withdrawal_sets_rhythm_due AFTER INSERT ON evidence.submission_withdrawal
  FOR EACH ROW EXECUTE FUNCTION evidence.input_rhythm_due_on_uncount();
CREATE TRIGGER evidence_submission_return_sets_rhythm_due AFTER INSERT ON evidence.submission_return
  FOR EACH ROW EXECUTE FUNCTION evidence.input_rhythm_due_on_uncount();
DO $$
DECLARE
  v_def text := pg_catalog.pg_get_functiondef('evidence.owner_separation_problems()'::regprocedure);
BEGIN
  v_def := pg_catalog.replace(v_def,
    '      (''document'', ''evidence_document_takes_its_rhythm'', ''evidence.delete_rhythm_with_the_work'', 9),' || E'\n', '');
  EXECUTE pg_catalog.replace(v_def,
    '      (''erasure'', ''erasure_append_only'',',
    '      (''submission'', ''evidence_submission_sets_rhythm_due'', ''evidence.input_rhythm_due_on_submission'', 5),' || E'\n'
    || '      (''submission_return'', ''evidence_submission_return_sets_rhythm_due'', ''evidence.input_rhythm_due_on_uncount'', 5),' || E'\n'
    || '      (''submission_withdrawal'', ''evidence_submission_withdrawal_sets_rhythm_due'', ''evidence.input_rhythm_due_on_uncount'', 5),' || E'\n'
    || '      (''erasure'', ''erasure_append_only'',');
END
$$;
RESET ROLE;
SET LOCAL ROLE ductus_migrator;
SET LOCAL ROLE ductus_identity;
CREATE OR REPLACE FUNCTION app.input_rhythm_purge()
 RETURNS integer
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO ''
AS $$ SELECT app.input_rhythm_purge_due() $$;
REVOKE ALL ON FUNCTION app.input_rhythm_purge() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.input_rhythm_purge() TO ductus_retention;
RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_identity;
REVOKE CREATE ON SCHEMA app, evidence FROM ductus_evidence;
RESET ROLE;
