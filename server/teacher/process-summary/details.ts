import type { Operations } from "../../contracts/generated/index.ts";
import { pasteAndDeletionCounts, type EvidenceSegment } from "../../domain/index.ts";

const MINUTE_MS = 60_000;
export type ProcessSummaryV1 = Operations["projection.process-summary.post"]["success"]["body"];

type Span = { from: number; to: number };

const MAX_ACTIVE_PAUSE_MS = 5 * MINUTE_MS;

// A session can span a 30-minute pause. Only the time metric has a shorter
// threshold. Sort a copy by observation time, preserving evidence order.
function idlePauses(segments: readonly EvidenceSegment[]): Span[] {
  const spans = segments
    .map((segment) => ({
      from: Date.parse(segment.observedStartedAt),
      to: Date.parse(segment.observedEndedAt),
    }))
    .sort((a, b) => a.from - b.from);
  const pauses: Span[] = [];
  let end: number | undefined;
  for (const span of spans) {
    if (end !== undefined && span.from - end > MAX_ACTIVE_PAUSE_MS) {
      pauses.push({ from: end, to: span.from });
    }
    end = end === undefined ? span.to : Math.max(end, span.to);
  }
  return pauses;
}

// Count the union of session intervals outside all exclusions. A delayed
// segment can overlap another session and an idle pause can cross a gap.
function activeMinutes(summary: ProcessSummaryV1, segments: readonly EvidenceSegment[]): number {
  const edges: { at: number; sessions: number; exclusions: number }[] = [];
  for (const { from, to } of summary.sessions.items) {
    edges.push(
      { at: Date.parse(from), sessions: 1, exclusions: 0 },
      { at: Date.parse(to), sessions: -1, exclusions: 0 },
    );
  }
  const exclude = (from: number, to: number) => {
    if (from < to)
      edges.push({ at: from, sessions: 0, exclusions: 1 }, { at: to, sessions: 0, exclusions: -1 });
  };
  for (const gap of summary.gaps.items) {
    exclude(Date.parse(gap.previousEndedAt), Date.parse(gap.nextStartedAt));
  }
  for (const pause of idlePauses(segments)) exclude(pause.from, pause.to);

  let previous = 0;
  let sessions = 0;
  let exclusions = 0;
  let duration = 0;
  for (const edge of edges.sort((a, b) => a.at - b.at)) {
    if (sessions > 0 && exclusions === 0) duration += edge.at - previous;
    sessions += edge.sessions;
    exclusions += edge.exclusions;
    previous = edge.at;
  }
  return duration / MINUTE_MS;
}

export function processSummaryDetails(
  summary: ProcessSummaryV1,
  segments: readonly EvidenceSegment[],
) {
  return {
    summary,
    activeEditingMinutes: activeMinutes(summary, segments),
    keyEvents: segments.flatMap((segment) =>
      segment.events.flatMap(({ source }) =>
        source === "import" || source === "ai-transfer"
          ? [{ kind: source, at: { from: segment.observedStartedAt, to: segment.observedEndedAt } }]
          : [],
      ),
    ),
    ...pasteAndDeletionCounts(segments),
  };
}
