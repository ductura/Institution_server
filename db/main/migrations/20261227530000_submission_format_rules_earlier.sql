-- migrate:up
-- LEKTA-PRAVILA-PRI-PREDAJI (DAN-1671; attack plan Ductus#2082, 7): the
-- submissions from before 20261227520000 get their record once, so a later
-- choice of the student or a later setting changes them no more than others.
-- Their release is 272ea0f90c42, the only one served until then. The profile is
-- the one at requested_at:
--   history  known: settings.change keeps every value of lekta.profile, and a
--            choice last written before the click is the choice of the click
--   found    not known: the choice was overwritten after the click, or the
--            setting has no history from then. What stands now is recorded,
--            and marked as found, never as known.
-- This differs from the retention period (Ductus#2084), which fills nothing:
-- there "not determined" can be shown, here every export needs one page.
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA app TO ductus_identity;
SET LOCAL ROLE ductus_identity;

-- For this migration only. The setting as in settings.institution_citation_style.
CREATE FUNCTION app.earlier_work_rules(p_institution_id uuid, p_assignment_id uuid, p_principal_id uuid, p_at timestamptz)
RETURNS TABLE (profile_id text, source text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  WITH history AS (
    SELECT h.id, h.old_value, h.new_value, h.changed_at
      FROM settings.change h
     WHERE h.level = 'institution' AND h.institution_id = p_institution_id AND h.key = 'lekta.profile'
  ), stored AS (
    SELECT v.value, v.updated_at
      FROM settings.value v
     WHERE v.level = 'institution' AND v.institution_id = p_institution_id AND v.key = 'lekta.profile'
  ), setting AS (
    SELECT CASE
             WHEN EXISTS (SELECT 1 FROM history h WHERE h.changed_at <= p_at) THEN
               (SELECT h.new_value FROM history h WHERE h.changed_at <= p_at ORDER BY h.id DESC LIMIT 1)
             WHEN EXISTS (SELECT 1 FROM history) THEN (SELECT h.old_value FROM history h ORDER BY h.id LIMIT 1)
             ELSE (SELECT s.value FROM stored s)
           END AS value,
           EXISTS (SELECT 1 FROM history)
             OR NOT EXISTS (SELECT 1 FROM stored s WHERE s.updated_at > p_at) AS known
  )
  SELECT CASE coalesce(c.mode, 'unit')
           WHEN 'other' THEN c.profile_id
           WHEN 'unit' THEN CASE WHEN jsonb_typeof(s.value) = 'string' THEN s.value #>> '{}' END
         END,
         CASE WHEN coalesce(c.updated_at <= p_at, true) AND (coalesce(c.mode, 'unit') <> 'unit' OR s.known)
              THEN 'history' ELSE 'found' END
    FROM setting s
    LEFT JOIN institution.work_rules_choice c
      ON c.institution_id = p_institution_id AND c.assignment_id = p_assignment_id AND c.student_id = p_principal_id
$$;
REVOKE ALL ON FUNCTION app.earlier_work_rules(uuid, uuid, uuid, timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.earlier_work_rules(uuid, uuid, uuid, timestamptz) TO ductus_evidence;

SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_identity;
SET LOCAL ROLE ductus_evidence;

-- Requests are immutable; the trigger that says so is off for this one update,
-- which fills only the columns 20261227520000 added.
ALTER TABLE evidence.submission_request DISABLE TRIGGER evidence_submission_request_immutable;
UPDATE evidence.submission_request r
   SET lekta_release = '272ea0f90c42', rules_profile_id = e.profile_id, rules_source = e.source
  FROM evidence.submission_request o
 CROSS JOIN LATERAL app.earlier_work_rules(o.institution_id, o.assignment_id, o.principal_id, o.requested_at) e
 WHERE o.id = r.id AND r.rules_source IS NULL;
ALTER TABLE evidence.submission_request ENABLE TRIGGER evidence_submission_request_immutable;
ALTER TABLE evidence.submission_request VALIDATE CONSTRAINT submission_request_lekta_release;
ALTER TABLE evidence.submission_request VALIDATE CONSTRAINT submission_request_rules_source;

SET LOCAL ROLE ductus_migrator;
SET LOCAL ROLE ductus_identity;
-- Created above, in this migration; nothing else ever calls it.
-- squawk-ignore ban-drop-function
DROP FUNCTION app.earlier_work_rules(uuid, uuid, uuid, timestamptz);
SET LOCAL ROLE ductus_migrator;

-- migrate:down
-- Local only; staging and production only go forward (docs/BACKEND.md §6). The
-- records go with their columns in 20261227520000.
SELECT 1;
