-- SRV-OFFLINE-OZNAKA (srv-offline-oznaka; orchestrator decision 13. 12. 2026,
-- Daniel "ti odluči", question c.7670335051 point 2): the "offline" mark of
-- PRODUCT §5 rule 10 (C-15) is derived by the server alone; the web client
-- never sends it. The segment format, its descriptor and the v2 receipt do not
-- change (owner decision 11. 10., #87 c.6108404647 point 2), and neither does
-- any commit function, table, row, byte or signature of the record.
--
-- At the evidence commit the server already keeps both times the mark needs:
-- evidence.segment.accepted_at is its own clock at the receipt, and the
-- descriptor's observedEndedAt the whole minute (D-24) in which the segment
-- was recorded. The view evidence.segment_arrival derives from them one
-- column, received_offline: true when the segment was accepted more than five
-- minutes after that minute (the same value as RECEIVED_OFFLINE_THRESHOLD_MS in
-- server/domain/evidence/received-offline.ts). The rule is written in the view
-- itself, not in a function: the web role executes no evidence-schema
-- function (040-evidence-schema.sql). The delay itself is not
-- exposed or stored: the mark is a yes or no about transport, never a
-- duration, a speed, a pause or an assessment of the student (PRODUCT §5
-- rule 4).
--
-- The view is security_invoker, so a reader sees exactly the segments the RLS
-- of evidence.segment lets them see (ductus_app: its own institution and
-- principal); it adds no reader and no right. Only ductus_app may select it,
-- as it may select evidence.segment.
-- migrate:up

SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA evidence TO ductus_evidence;

SET LOCAL ROLE ductus_evidence;

CREATE VIEW evidence.segment_arrival
WITH (security_invoker = true, security_barrier = true)
AS
SELECT
  s.id AS segment_id,
  s.evidence_package_id,
  s.institution_id,
  s.document_id,
  s.principal_id,
  s.sequence_from,
  s.sequence_to,
  s.accepted_at,
  -- Five minutes, as RECEIVED_OFFLINE_THRESHOLD_MS: an online segment closes
  -- within 30 s and is retried at most 30 s apart, so with the recording time
  -- in whole minutes it arrives within two. Above the threshold only; a device
  -- clock ahead of the server (a negative delay) and a missing time never
  -- mark a segment.
  COALESCE(
    s.accepted_at - (s.descriptor->>'observedEndedAt')::timestamptz > interval '5 minutes',
    false
  ) AS received_offline
FROM evidence.segment s;

REVOKE ALL ON evidence.segment_arrival FROM PUBLIC;
GRANT SELECT ON evidence.segment_arrival TO ductus_app;

SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA evidence FROM ductus_evidence;

-- migrate:down

SET LOCAL ROLE ductus_evidence;
DROP VIEW evidence.segment_arrival;
