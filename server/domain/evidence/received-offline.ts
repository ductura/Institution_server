// SRV-OFFLINE-OZNAKA (orchestrator decision 13. 12. 2026, Daniel "ti odluči",
// question c.7670335051 point 2): the "offline" mark of PRODUCT §5 rule 10
// (C-15, "an offline record stays marked offline after the sync") is derived
// by the server alone. The web client never sends it, and the segment format,
// its descriptor and the v2 receipt stay byte for byte what they are (owner
// decision 11. 10., #87 c.6108404647 point 2).
//
// A segment counts as received later (offline) when the server accepted it
// more than RECEIVED_OFFLINE_THRESHOLD_MS after the minute in which it was
// recorded: `acceptedAt` is the server's clock at the evidence commit,
// `observedEndedAt` the whole minute the descriptor carries (D-24). An online
// segment closes within 30 s and is retried at most 30 s apart, so with both
// times rounded to the minute it arrives within two minutes; five minutes
// leaves room for a slow drain and marks only a segment that waited for the
// connection.
//
// The mark says when the server received the record, nothing about the
// student: no delay, duration, speed or pause is exposed or kept (PRODUCT §5
// rule 4), only this yes or no. The descriptor time comes from the student's
// device, so a device clock behind by more than the threshold marks an online
// segment, and one ahead never marks it; the mark is a fact of transport, not
// an assessment. The same rule, with the same threshold, is the column
// `received_offline` of the view evidence.segment_arrival
// (db/main/migrations/20261223760000_segment_received_offline.sql).

/** Five minutes, in milliseconds; the view evidence.segment_arrival uses the same. */
export const RECEIVED_OFFLINE_THRESHOLD_MS = 5 * 60_000;

/**
 * Whether a segment recorded in the minute `observedEndedAt` and accepted by
 * the server at `acceptedAt` was received later, above the threshold. Both are
 * ISO 8601 times; an unreadable one fails closed to `false` (no mark is
 * invented).
 */
export function isReceivedOffline(observedEndedAt: string, acceptedAt: string): boolean {
  const recorded = Date.parse(observedEndedAt);
  const accepted = Date.parse(acceptedAt);
  if (!Number.isFinite(recorded) || !Number.isFinite(accepted)) return false;
  return accepted - recorded > RECEIVED_OFFLINE_THRESHOLD_MS;
}
