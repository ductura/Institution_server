-- migrate:up
-- D-343 and D-345 (Daniel 24 Dec 2026; attack plan Ductus#2093): a faculty holds no threshold for two
-- kinds of origin. Their share stays in the composition, as before; only the rule goes.
--   unknown_input  text that came in without a key press. A phone keyboard, a dead key and the
--                  device's dictation give it too, so a rule on it would count against the way a
--                  person writes (D-343).
--   typed          a threshold only says that there is too much of something, so it would mark the
--                  student who wrote everything in Ductura (D-345).
--
--   app.origin_threshold_put             either kind is ZD422, after the check of the role.
--   app.origin_thresholds_read, _v2      never list them.
--   app.work_origin_threshold_status_v2  never compares them.
--   app.work_origin_threshold_status     the same, and it compares pasted_unknown with its own share,
--                                        as the second version does. Until now it read the first
--                                        composition, where unknown_input is counted as
--                                        pasted_unknown, so the rule on pasting still counted it.
--   app.origin_threshold_clear           unchanged: an old threshold can still be removed.
--
-- A threshold set before this stays as a row that nothing reads: a DELETE here would leave the trail
-- with "set" and no "cleared", and there is no person to name. So the new check is NOT VALID and must
-- stay so: VALIDATE would fail on such a row. The check of audit.origin_threshold_event keeps the
-- seven kinds, because removing an old threshold still writes "cleared". No right changes.
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA app TO ductus_identity;
SET LOCAL ROLE ductus_identity;

ALTER TABLE institution.origin_threshold ADD CONSTRAINT origin_threshold_kinds_without_one
  CHECK (kind NOT IN ('typed', 'unknown_input')) NOT VALID;

CREATE OR REPLACE FUNCTION app.origin_threshold_put(p_kind text, p_percent numeric, p_strictness text)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_institution uuid;
  v_user uuid;
  v_percent numeric(4, 1);
  v_written boolean;
BEGIN
  v_institution := app.origin_threshold_admin();
  SELECT a.user_id INTO v_user FROM app.current_actor() a;
  IF p_kind IS NULL OR p_kind NOT IN ('assistant_inserted', 'assistant_match', 'imported_file', 'pasted_known', 'pasted_unknown')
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
$function$;

CREATE OR REPLACE FUNCTION app.origin_thresholds_read()
 RETURNS TABLE(kind text, threshold_percent numeric, strictness text)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_institution uuid;
BEGIN
  v_institution := app.origin_threshold_admin();
  RETURN QUERY
    SELECT t.kind, t.threshold_percent, t.strictness
      FROM institution.origin_threshold t
     WHERE t.institution_id = v_institution AND t.kind NOT IN ('typed', 'unknown_input')
     ORDER BY array_position(ARRAY['assistant_inserted', 'assistant_match', 'imported_file',
                                   'pasted_known', 'pasted_unknown'], t.kind);
END
$function$;

CREATE OR REPLACE FUNCTION app.origin_thresholds_read_v2()
 RETURNS TABLE(kind text, threshold_percent numeric, strictness text)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_institution uuid;
BEGIN
  v_institution := app.origin_threshold_admin();
  RETURN QUERY
    SELECT t.kind, t.threshold_percent, t.strictness
      FROM institution.origin_threshold t
     WHERE t.institution_id = v_institution AND t.kind NOT IN ('typed', 'unknown_input')
     ORDER BY array_position(ARRAY['assistant_inserted', 'assistant_match', 'imported_file',
                                   'pasted_known', 'pasted_unknown'], t.kind);
END
$function$;

CREATE OR REPLACE FUNCTION app.work_origin_threshold_status(p_document_id text)
 RETURNS TABLE(kind text, status text, measured_percent numeric, threshold_percent numeric)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
     WHERE t.institution_id = v_institution AND t.kind NOT IN ('typed', 'unknown_input')
     ORDER BY array_position(ARRAY['assistant_inserted', 'assistant_match', 'imported_file',
                                   'pasted_known', 'pasted_unknown'], t.kind);
END
$function$;

CREATE OR REPLACE FUNCTION app.work_origin_threshold_status_v2(p_document_id text)
 RETURNS TABLE(kind text, status text, measured_percent numeric, threshold_percent numeric)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
     WHERE t.institution_id = v_institution AND t.kind NOT IN ('typed', 'unknown_input')
     ORDER BY array_position(ARRAY['assistant_inserted', 'assistant_match', 'imported_file',
                                   'pasted_known', 'pasted_unknown'], t.kind);
END
$function$;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_identity;
RESET ROLE;

-- migrate:down
-- Local only; staging and production only go forward (docs/BACKEND.md §6).
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA app TO ductus_identity;
SET LOCAL ROLE ductus_identity;

-- squawk-ignore ban-drop-constraint
ALTER TABLE institution.origin_threshold DROP CONSTRAINT origin_threshold_kinds_without_one;

CREATE OR REPLACE FUNCTION app.origin_threshold_put(p_kind text, p_percent numeric, p_strictness text)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
$function$;

CREATE OR REPLACE FUNCTION app.origin_thresholds_read()
 RETURNS TABLE(kind text, threshold_percent numeric, strictness text)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
$function$;

CREATE OR REPLACE FUNCTION app.origin_thresholds_read_v2()
 RETURNS TABLE(kind text, threshold_percent numeric, strictness text)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
$function$;

CREATE OR REPLACE FUNCTION app.work_origin_threshold_status(p_document_id text)
 RETURNS TABLE(kind text, status text, measured_percent numeric, threshold_percent numeric)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
      JOIN app.origin_composition_of(v_access.assignment_id, v_access.student_id) c ON c.kind = t.kind
     WHERE t.institution_id = v_institution
     ORDER BY array_position(ARRAY['typed', 'assistant_inserted', 'assistant_match',
                                   'imported_file', 'pasted_known', 'pasted_unknown'], t.kind);
END
$function$;

CREATE OR REPLACE FUNCTION app.work_origin_threshold_status_v2(p_document_id text)
 RETURNS TABLE(kind text, status text, measured_percent numeric, threshold_percent numeric)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
$function$;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_identity;
RESET ROLE;
