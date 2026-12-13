-- migrate:up
-- NF-ORIG-SEDMA-VRSTA (Ductus#2071, after F4; ORIG-VRSTA-SRV, Daniel 9 Dec 2026): the kind
-- unknown_input (text whose source was not confirmed as typing, a paste, an import or the
-- assistant) becomes a kind of origin change of its own, counted in the composition and compared
-- with a threshold of its own. Until now only ranges (evidence.origin_segment, 20261221810000)
-- carried it, and the composition and the thresholds never counted it.
--
--   evidence.origin_change              the kind unknown_input next to the six; it is never
--                                       explained (only pasted_unknown becomes pasted_known).
--   institution.origin_threshold and    the kind unknown_input next to the six.
--   audit.origin_threshold_event
--   app.work_origin_record              accepts unknown_input; pasted_known stays refused.
--   app.origin_threshold_put / _clear   accept unknown_input.
--   app.origin_composition_of           (v1, six kinds) counts unknown_input as pasted_unknown, so
--                                       a client that knows six kinds reads an unexplained paste and
--                                       never typing, as the ranges do; the six shares still sum to
--                                       the basis of all the changes recorded in the work.
--   app.origin_thresholds_read          (v1) lists only the six kinds; app.work_origin_threshold_status
--                                       (v1) is unchanged: it joins the six kinds of the composition,
--                                       so a threshold of unknown_input never appears in it and
--                                       pasted_unknown is compared with the share of v1.
--   app.origin_composition_v2_of        new: the seven kinds, unknown_input last, each on its own.
--   app.work_origin_composition_v2      new: the reader of the seven, the access of the six.
--   app.origin_thresholds_read_v2       new: the thresholds of the seven kinds.
--   app.work_origin_threshold_status_v2 new: the comparison with the shares of the seven.
--
-- No new right and no new reader: the access is app.origin_work_access (owner and readers read,
-- only the owner writes) and app.origin_threshold_admin, as in 20261213100300 and 20261213100400;
-- each new function has the owner, the grant and the SECURITY DEFINER with an empty search_path
-- of its first version. Nothing is summed across kinds into a share of the assistant (D-260), and
-- nothing here says who wrote the text. Every recorded row stays valid and reads as before.
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA app TO ductus_identity, ductus_evidence;

SET LOCAL ROLE ductus_evidence;

-- squawk-ignore ban-drop-constraint
ALTER TABLE evidence.origin_change DROP CONSTRAINT origin_change_kind_check;
ALTER TABLE evidence.origin_change ADD CONSTRAINT origin_change_kind_check
  CHECK (kind IN ('typed', 'assistant_inserted', 'assistant_match', 'imported_file', 'pasted_known',
                  'pasted_unknown', 'unknown_input')) NOT VALID;
-- squawk-ignore constraint-missing-not-valid
ALTER TABLE evidence.origin_change VALIDATE CONSTRAINT origin_change_kind_check;

CREATE OR REPLACE FUNCTION app.origin_composition_of(p_assignment_id uuid, p_student_id uuid)
RETURNS TABLE (kind text, percent numeric, characters bigint, changes bigint)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  WITH k (kind, ord) AS (
    VALUES ('typed', 1), ('assistant_inserted', 2), ('assistant_match', 3),
           ('imported_file', 4), ('pasted_known', 5), ('pasted_unknown', 6)),
  s AS (
    SELECT CASE WHEN c.kind = 'unknown_input' THEN 'pasted_unknown' ELSE c.kind END AS kind,
           sum(c.characters)::numeric AS chars, count(*) AS n
      FROM app.current_actor() a
      JOIN evidence.origin_change c
        ON c.institution_id = a.institution_id AND c.assignment_id = p_assignment_id AND c.student_id = p_student_id
     GROUP BY 1),
  t AS (SELECT coalesce(sum(chars), 0) AS total FROM s)
  SELECT k.kind, CASE WHEN t.total = 0 THEN 0 ELSE round(100 * coalesce(s.chars, 0) / t.total, 1) END,
         coalesce(s.chars, 0)::bigint, coalesce(s.n, 0)::bigint
    FROM k CROSS JOIN t LEFT JOIN s ON s.kind = k.kind
   ORDER BY k.ord
$$;

CREATE FUNCTION app.origin_composition_v2_of(p_assignment_id uuid, p_student_id uuid)
RETURNS TABLE (kind text, percent numeric, characters bigint, changes bigint)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  WITH k (kind, ord) AS (
    VALUES ('typed', 1), ('assistant_inserted', 2), ('assistant_match', 3),
           ('imported_file', 4), ('pasted_known', 5), ('pasted_unknown', 6), ('unknown_input', 7)),
  s AS (
    SELECT c.kind, sum(c.characters)::numeric AS chars, count(*) AS n
      FROM app.current_actor() a
      JOIN evidence.origin_change c
        ON c.institution_id = a.institution_id AND c.assignment_id = p_assignment_id AND c.student_id = p_student_id
     GROUP BY c.kind),
  t AS (SELECT coalesce(sum(chars), 0) AS total FROM s)
  SELECT k.kind, CASE WHEN t.total = 0 THEN 0 ELSE round(100 * coalesce(s.chars, 0) / t.total, 1) END,
         coalesce(s.chars, 0)::bigint, coalesce(s.n, 0)::bigint
    FROM k CROSS JOIN t LEFT JOIN s ON s.kind = k.kind
   ORDER BY k.ord
$$;
REVOKE ALL ON FUNCTION app.origin_composition_v2_of(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.origin_composition_v2_of(uuid, uuid) TO ductus_identity;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
SET LOCAL ROLE ductus_identity;

-- squawk-ignore ban-drop-constraint
ALTER TABLE institution.origin_threshold DROP CONSTRAINT origin_threshold_kind_check;
ALTER TABLE institution.origin_threshold ADD CONSTRAINT origin_threshold_kind_check
  CHECK (kind IN ('typed', 'assistant_inserted', 'assistant_match', 'imported_file', 'pasted_known',
                  'pasted_unknown', 'unknown_input')) NOT VALID;
-- squawk-ignore constraint-missing-not-valid
ALTER TABLE institution.origin_threshold VALIDATE CONSTRAINT origin_threshold_kind_check;
-- squawk-ignore ban-drop-constraint
ALTER TABLE audit.origin_threshold_event DROP CONSTRAINT origin_threshold_event_kind_check;
ALTER TABLE audit.origin_threshold_event ADD CONSTRAINT origin_threshold_event_kind_check
  CHECK (kind IN ('typed', 'assistant_inserted', 'assistant_match', 'imported_file', 'pasted_known',
                  'pasted_unknown', 'unknown_input')) NOT VALID;
-- squawk-ignore constraint-missing-not-valid
ALTER TABLE audit.origin_threshold_event VALIDATE CONSTRAINT origin_threshold_event_kind_check;

CREATE OR REPLACE FUNCTION app.work_origin_record(p_document_id text, p_kind text, p_characters integer)
RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_access record;
BEGIN
  PERFORM institution.require_actor();
  IF p_kind IS NULL OR p_kind NOT IN ('typed', 'assistant_inserted', 'assistant_match', 'imported_file',
                                      'pasted_known', 'pasted_unknown', 'unknown_input')
     OR p_characters IS NULL OR p_characters NOT BETWEEN 1 AND 10000000 THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  -- A paste is recorded as unknown; it becomes known only by the explanation.
  IF p_kind = 'pasted_known' THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  SELECT * INTO v_access FROM app.origin_work_access(p_document_id, true);
  RETURN app.origin_change_add(v_access.assignment_id, v_access.student_id, p_kind, p_characters);
END
$$;

CREATE FUNCTION app.work_origin_composition_v2(p_document_id text)
RETURNS TABLE (kind text, percent numeric, characters bigint, changes bigint)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_access record;
BEGIN
  PERFORM institution.require_actor();
  SELECT * INTO v_access FROM app.origin_work_access(p_document_id, false);
  RETURN QUERY SELECT * FROM app.origin_composition_v2_of(v_access.assignment_id, v_access.student_id);
END
$$;
REVOKE ALL ON FUNCTION app.work_origin_composition_v2(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.work_origin_composition_v2(text) TO ductus_app;

-- v1 lists the six kinds only; a threshold of unknown_input is read through v2.
CREATE OR REPLACE FUNCTION app.origin_thresholds_read()
RETURNS TABLE (kind text, threshold_percent numeric, strictness text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_institution uuid;
BEGIN
  v_institution := app.origin_threshold_admin();
  RETURN QUERY
    SELECT t.kind, t.threshold_percent, t.strictness
      FROM institution.origin_threshold t
     WHERE t.institution_id = v_institution AND t.kind <> 'unknown_input'
     ORDER BY array_position(ARRAY['typed', 'assistant_inserted', 'assistant_match',
                                   'imported_file', 'pasted_known', 'pasted_unknown'], t.kind);
END
$$;

CREATE FUNCTION app.origin_thresholds_read_v2()
RETURNS TABLE (kind text, threshold_percent numeric, strictness text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_institution uuid;
BEGIN
  v_institution := app.origin_threshold_admin();
  RETURN QUERY
    SELECT t.kind, t.threshold_percent, t.strictness
      FROM institution.origin_threshold t
     WHERE t.institution_id = v_institution
     ORDER BY array_position(ARRAY['typed', 'assistant_inserted', 'assistant_match', 'imported_file',
                                   'pasted_known', 'pasted_unknown', 'unknown_input'], t.kind);
END
$$;
REVOKE ALL ON FUNCTION app.origin_thresholds_read_v2() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.origin_thresholds_read_v2() TO ductus_app;

CREATE OR REPLACE FUNCTION app.origin_threshold_put(p_kind text, p_percent numeric, p_strictness text)
RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_institution uuid;
  v_user uuid;
  v_percent numeric(4, 1);
  v_written boolean;
BEGIN
  v_institution := app.origin_threshold_admin();
  SELECT a.user_id INTO v_user FROM app.current_actor() a;
  IF p_kind IS NULL OR p_kind NOT IN ('typed', 'assistant_inserted', 'assistant_match', 'imported_file',
                                       'pasted_known', 'pasted_unknown', 'unknown_input')
     OR p_percent IS NULL OR p_percent < 0 OR p_percent > 100
     OR p_strictness IS NULL OR p_strictness NOT IN ('hard', 'soft') THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  v_percent := round(p_percent, 1);
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
    'origin_threshold:' || v_institution::text, 0));
  WITH written AS (
    INSERT INTO institution.origin_threshold AS t (institution_id, kind, threshold_percent, strictness, updated_by)
    VALUES (v_institution, p_kind, v_percent, p_strictness, v_user)
    ON CONFLICT (institution_id, kind) DO UPDATE
      SET threshold_percent = EXCLUDED.threshold_percent, strictness = EXCLUDED.strictness,
          updated_by = EXCLUDED.updated_by, updated_at = now()
      WHERE (t.threshold_percent, t.strictness) IS DISTINCT FROM (EXCLUDED.threshold_percent, EXCLUDED.strictness)
    RETURNING t.kind, t.threshold_percent, t.strictness),
  trail AS (
    INSERT INTO audit.origin_threshold_event (institution_id, kind, action, threshold_percent, strictness, actor_id)
    SELECT v_institution, w.kind, 'set', w.threshold_percent, w.strictness, v_user FROM written w
    RETURNING 1)
  SELECT EXISTS (SELECT 1 FROM trail) INTO v_written;
  RETURN v_written;
END
$$;

CREATE OR REPLACE FUNCTION app.origin_threshold_clear(p_kind text)
RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_institution uuid;
  v_user uuid;
  v_cleared boolean;
BEGIN
  v_institution := app.origin_threshold_admin();
  SELECT a.user_id INTO v_user FROM app.current_actor() a;
  IF p_kind IS NULL OR p_kind NOT IN ('typed', 'assistant_inserted', 'assistant_match', 'imported_file',
                                       'pasted_known', 'pasted_unknown', 'unknown_input') THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
    'origin_threshold:' || v_institution::text, 0));
  WITH gone AS (
    DELETE FROM institution.origin_threshold t
     WHERE t.institution_id = v_institution AND t.kind = p_kind
    RETURNING t.kind),
  trail AS (
    INSERT INTO audit.origin_threshold_event (institution_id, kind, action, threshold_percent, strictness, actor_id)
    SELECT v_institution, g.kind, 'cleared', NULL, NULL, v_user FROM gone g
    RETURNING 1)
  SELECT EXISTS (SELECT 1 FROM trail) INTO v_cleared;
  RETURN v_cleared;
END
$$;

-- The share measured is the one of the seven kinds the state is decided from (one decimal);
-- above the threshold is strictly greater, so a share equal to it is in line.
CREATE FUNCTION app.work_origin_threshold_status_v2(p_document_id text)
RETURNS TABLE (kind text, status text, measured_percent numeric, threshold_percent numeric)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_institution uuid;
  v_access record;
BEGIN
  SELECT r.institution_id INTO v_institution FROM institution.require_actor() r;
  SELECT * INTO v_access FROM app.origin_work_access(p_document_id, false);
  RETURN QUERY
    SELECT t.kind,
           CASE WHEN c.percent <= t.threshold_percent THEN 'in_line'
                WHEN t.strictness = 'hard' THEN 'exceeded'
                ELSE 'for_review' END,
           c.percent,
           t.threshold_percent::numeric
      FROM institution.origin_threshold t
      JOIN app.origin_composition_v2_of(v_access.assignment_id, v_access.student_id) c ON c.kind = t.kind
     WHERE t.institution_id = v_institution
     ORDER BY array_position(ARRAY['typed', 'assistant_inserted', 'assistant_match', 'imported_file',
                                   'pasted_known', 'pasted_unknown', 'unknown_input'], t.kind);
END
$$;
REVOKE ALL ON FUNCTION app.work_origin_threshold_status_v2(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.work_origin_threshold_status_v2(text) TO ductus_app;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_identity, ductus_evidence;

-- migrate:down
-- Local only; staging and production only go forward (docs/BACKEND.md §6). Back to the six kinds
-- of 20261221760000; a row of kind unknown_input must be removed by hand first, or the checks fail.
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA app TO ductus_identity, ductus_evidence;

SET LOCAL ROLE ductus_identity;
DROP FUNCTION app.work_origin_threshold_status_v2(text);
DROP FUNCTION app.origin_thresholds_read_v2();
DROP FUNCTION app.work_origin_composition_v2(text);

CREATE OR REPLACE FUNCTION app.origin_thresholds_read()
RETURNS TABLE (kind text, threshold_percent numeric, strictness text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_institution uuid;
BEGIN
  v_institution := app.origin_threshold_admin();
  RETURN QUERY
    SELECT t.kind, t.threshold_percent, t.strictness
      FROM institution.origin_threshold t
     WHERE t.institution_id = v_institution
     ORDER BY array_position(ARRAY['typed', 'assistant_inserted', 'assistant_match',
                                   'imported_file', 'pasted_known', 'pasted_unknown'], t.kind);
END
$$;

CREATE OR REPLACE FUNCTION app.origin_threshold_put(p_kind text, p_percent numeric, p_strictness text)
RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_institution uuid;
  v_user uuid;
  v_percent numeric(4, 1);
  v_written boolean;
BEGIN
  v_institution := app.origin_threshold_admin();
  SELECT a.user_id INTO v_user FROM app.current_actor() a;
  IF p_kind IS NULL OR p_kind NOT IN ('typed', 'assistant_inserted', 'assistant_match',
                                       'imported_file', 'pasted_known', 'pasted_unknown')
     OR p_percent IS NULL OR p_percent < 0 OR p_percent > 100
     OR p_strictness IS NULL OR p_strictness NOT IN ('hard', 'soft') THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  v_percent := round(p_percent, 1);
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
    'origin_threshold:' || v_institution::text, 0));
  WITH written AS (
    INSERT INTO institution.origin_threshold AS t (institution_id, kind, threshold_percent, strictness, updated_by)
    VALUES (v_institution, p_kind, v_percent, p_strictness, v_user)
    ON CONFLICT (institution_id, kind) DO UPDATE
      SET threshold_percent = EXCLUDED.threshold_percent, strictness = EXCLUDED.strictness,
          updated_by = EXCLUDED.updated_by, updated_at = now()
      WHERE (t.threshold_percent, t.strictness) IS DISTINCT FROM (EXCLUDED.threshold_percent, EXCLUDED.strictness)
    RETURNING t.kind, t.threshold_percent, t.strictness),
  trail AS (
    INSERT INTO audit.origin_threshold_event (institution_id, kind, action, threshold_percent, strictness, actor_id)
    SELECT v_institution, w.kind, 'set', w.threshold_percent, w.strictness, v_user FROM written w
    RETURNING 1)
  SELECT EXISTS (SELECT 1 FROM trail) INTO v_written;
  RETURN v_written;
END
$$;

CREATE OR REPLACE FUNCTION app.origin_threshold_clear(p_kind text)
RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_institution uuid;
  v_user uuid;
  v_cleared boolean;
BEGIN
  v_institution := app.origin_threshold_admin();
  SELECT a.user_id INTO v_user FROM app.current_actor() a;
  IF p_kind IS NULL OR p_kind NOT IN ('typed', 'assistant_inserted', 'assistant_match',
                                       'imported_file', 'pasted_known', 'pasted_unknown') THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
    'origin_threshold:' || v_institution::text, 0));
  WITH gone AS (
    DELETE FROM institution.origin_threshold t
     WHERE t.institution_id = v_institution AND t.kind = p_kind
    RETURNING t.kind),
  trail AS (
    INSERT INTO audit.origin_threshold_event (institution_id, kind, action, threshold_percent, strictness, actor_id)
    SELECT v_institution, g.kind, 'cleared', NULL, NULL, v_user FROM gone g
    RETURNING 1)
  SELECT EXISTS (SELECT 1 FROM trail) INTO v_cleared;
  RETURN v_cleared;
END
$$;

CREATE OR REPLACE FUNCTION app.work_origin_record(p_document_id text, p_kind text, p_characters integer)
RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_access record;
BEGIN
  PERFORM institution.require_actor();
  IF p_kind IS NULL OR p_kind NOT IN ('typed', 'assistant_inserted', 'assistant_match', 'imported_file',
                                      'pasted_known', 'pasted_unknown')
     OR p_characters IS NULL OR p_characters NOT BETWEEN 1 AND 10000000 THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  IF p_kind = 'pasted_known' THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  SELECT * INTO v_access FROM app.origin_work_access(p_document_id, true);
  RETURN app.origin_change_add(v_access.assignment_id, v_access.student_id, p_kind, p_characters);
END
$$;

-- squawk-ignore ban-drop-constraint
ALTER TABLE audit.origin_threshold_event DROP CONSTRAINT origin_threshold_event_kind_check;
ALTER TABLE audit.origin_threshold_event ADD CONSTRAINT origin_threshold_event_kind_check
  CHECK (kind IN ('typed', 'assistant_inserted', 'assistant_match', 'imported_file', 'pasted_known',
                  'pasted_unknown'));
-- squawk-ignore ban-drop-constraint
ALTER TABLE institution.origin_threshold DROP CONSTRAINT origin_threshold_kind_check;
ALTER TABLE institution.origin_threshold ADD CONSTRAINT origin_threshold_kind_check
  CHECK (kind IN ('typed', 'assistant_inserted', 'assistant_match', 'imported_file', 'pasted_known',
                  'pasted_unknown'));

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
SET LOCAL ROLE ductus_evidence;
DROP FUNCTION app.origin_composition_v2_of(uuid, uuid);

CREATE OR REPLACE FUNCTION app.origin_composition_of(p_assignment_id uuid, p_student_id uuid)
RETURNS TABLE (kind text, percent numeric, characters bigint, changes bigint)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  WITH k (kind, ord) AS (
    VALUES ('typed', 1), ('assistant_inserted', 2), ('assistant_match', 3),
           ('imported_file', 4), ('pasted_known', 5), ('pasted_unknown', 6)),
  s AS (
    SELECT c.kind, sum(c.characters)::numeric AS chars, count(*) AS n
      FROM app.current_actor() a
      JOIN evidence.origin_change c
        ON c.institution_id = a.institution_id AND c.assignment_id = p_assignment_id AND c.student_id = p_student_id
     GROUP BY c.kind),
  t AS (SELECT coalesce(sum(chars), 0) AS total FROM s)
  SELECT k.kind, CASE WHEN t.total = 0 THEN 0 ELSE round(100 * coalesce(s.chars, 0) / t.total, 1) END,
         coalesce(s.chars, 0)::bigint, coalesce(s.n, 0)::bigint
    FROM k CROSS JOIN t LEFT JOIN s ON s.kind = k.kind
   ORDER BY k.ord
$$;

-- squawk-ignore ban-drop-constraint
ALTER TABLE evidence.origin_change DROP CONSTRAINT origin_change_kind_check;
ALTER TABLE evidence.origin_change ADD CONSTRAINT origin_change_kind_check
  CHECK (kind IN ('typed', 'assistant_inserted', 'assistant_match', 'imported_file', 'pasted_known',
                  'pasted_unknown'));

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_identity, ductus_evidence;
