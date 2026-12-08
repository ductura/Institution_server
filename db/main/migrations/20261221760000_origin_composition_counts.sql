-- migrate:up
-- NF-NAS-6-SRV (Ductus#2064; Daniel 8 Dec 2026, "Zadrži ih s osnovicom", which changes D-127 for
-- the teacher's view of a work, and his decision that the student and the teacher both see X and Y):
--
--   app.origin_composition_of        besides the share per kind, the characters of the changes of
--                                    that kind and their number. The share is computed from exactly
--                                    these characters, so round(100 * characters / the sum of all
--                                    characters, 1) is always the share answered. The basis is all
--                                    the changes recorded in the work (evidence.origin_change), not
--                                    the text of a revision.
--   app.work_origin_composition      answers the same two columns, after kind and percent.
--   app.work_origin_threshold_status besides the state, the share measured (the same value the state
--                                    is decided from) and the threshold of the faculty, so that the
--                                    state always follows from the two numbers.
--
-- No new right and no new reader: the access (app.origin_work_access), the predicate, the order, the
-- owners and the grants are those of 20261213100300 and 20261213100400. The answer is still the
-- same for the student who owns the work and for its readers. Nothing is summed across kinds into
-- a share of the assistant (D-260), and nothing here says who wrote the text.
--
-- A new result column changes the return type, which CREATE OR REPLACE cannot do, so each function
-- is dropped and created again (as 20261221740000 did) with the same body, owner, LANGUAGE,
-- volatility, SECURITY DEFINER with an empty search_path and grant, and the new columns last.
-- The two plpgsql readers call app.origin_composition_of by name at run time, so they hold no
-- dependency on it; all three are replaced in this one transaction.
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA app TO ductus_identity, ductus_evidence;

SET LOCAL ROLE ductus_evidence;
-- squawk-ignore ban-drop-function
DROP FUNCTION app.origin_composition_of(uuid, uuid);
CREATE FUNCTION app.origin_composition_of(p_assignment_id uuid, p_student_id uuid)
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
REVOKE ALL ON FUNCTION app.origin_composition_of(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.origin_composition_of(uuid, uuid) TO ductus_identity;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
SET LOCAL ROLE ductus_identity;

-- squawk-ignore ban-drop-function
DROP FUNCTION app.work_origin_composition(text);
CREATE FUNCTION app.work_origin_composition(p_document_id text)
RETURNS TABLE (kind text, percent numeric, characters bigint, changes bigint)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_access record;
BEGIN
  PERFORM institution.require_actor();
  SELECT * INTO v_access FROM app.origin_work_access(p_document_id, false);
  RETURN QUERY SELECT * FROM app.origin_composition_of(v_access.assignment_id, v_access.student_id);
END
$$;
REVOKE ALL ON FUNCTION app.work_origin_composition(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.work_origin_composition(text) TO ductus_app;

-- The share measured is the one the state is decided from (one decimal); above the threshold is
-- strictly greater, so a share equal to it is in line.
-- squawk-ignore ban-drop-function
DROP FUNCTION app.work_origin_threshold_status(text);
CREATE FUNCTION app.work_origin_threshold_status(p_document_id text)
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
      JOIN app.origin_composition_of(v_access.assignment_id, v_access.student_id) c ON c.kind = t.kind
     WHERE t.institution_id = v_institution
     ORDER BY array_position(ARRAY['typed', 'assistant_inserted', 'assistant_match',
                                   'imported_file', 'pasted_known', 'pasted_unknown'], t.kind);
END
$$;
REVOKE ALL ON FUNCTION app.work_origin_threshold_status(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.work_origin_threshold_status(text) TO ductus_app;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_identity, ductus_evidence;

-- migrate:down
-- Local only; staging and production only go forward (docs/BACKEND.md §6).
-- Back to the functions of 20261213100300 and 20261213100400, without the new columns.
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA app TO ductus_identity, ductus_evidence;

SET LOCAL ROLE ductus_evidence;
-- squawk-ignore ban-drop-function
DROP FUNCTION app.origin_composition_of(uuid, uuid);
CREATE FUNCTION app.origin_composition_of(p_assignment_id uuid, p_student_id uuid)
RETURNS TABLE (kind text, percent numeric)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  WITH k (kind, ord) AS (
    VALUES ('typed', 1), ('assistant_inserted', 2), ('assistant_match', 3),
           ('imported_file', 4), ('pasted_known', 5), ('pasted_unknown', 6)),
  s AS (
    SELECT c.kind, sum(c.characters)::numeric AS chars
      FROM app.current_actor() a
      JOIN evidence.origin_change c
        ON c.institution_id = a.institution_id AND c.assignment_id = p_assignment_id AND c.student_id = p_student_id
     GROUP BY c.kind),
  t AS (SELECT coalesce(sum(chars), 0) AS total FROM s)
  SELECT k.kind, CASE WHEN t.total = 0 THEN 0 ELSE round(100 * coalesce(s.chars, 0) / t.total, 1) END
    FROM k CROSS JOIN t LEFT JOIN s ON s.kind = k.kind
   ORDER BY k.ord
$$;
REVOKE ALL ON FUNCTION app.origin_composition_of(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.origin_composition_of(uuid, uuid) TO ductus_identity;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
SET LOCAL ROLE ductus_identity;

-- squawk-ignore ban-drop-function
DROP FUNCTION app.work_origin_composition(text);
CREATE FUNCTION app.work_origin_composition(p_document_id text)
RETURNS TABLE (kind text, percent numeric)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_access record;
BEGIN
  PERFORM institution.require_actor();
  SELECT * INTO v_access FROM app.origin_work_access(p_document_id, false);
  RETURN QUERY SELECT * FROM app.origin_composition_of(v_access.assignment_id, v_access.student_id);
END
$$;
REVOKE ALL ON FUNCTION app.work_origin_composition(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.work_origin_composition(text) TO ductus_app;

-- squawk-ignore ban-drop-function
DROP FUNCTION app.work_origin_threshold_status(text);
CREATE FUNCTION app.work_origin_threshold_status(p_document_id text)
RETURNS TABLE (kind text, status text)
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
                ELSE 'for_review' END
      FROM institution.origin_threshold t
      JOIN app.origin_composition_of(v_access.assignment_id, v_access.student_id) c ON c.kind = t.kind
     WHERE t.institution_id = v_institution
     ORDER BY array_position(ARRAY['typed', 'assistant_inserted', 'assistant_match',
                                   'imported_file', 'pasted_known', 'pasted_unknown'], t.kind);
END
$$;
REVOKE ALL ON FUNCTION app.work_origin_threshold_status(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.work_origin_threshold_status(text) TO ductus_app;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_identity, ductus_evidence;
