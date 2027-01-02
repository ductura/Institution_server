import type { Operations } from "../../contracts/generated/index.ts";
import {
  pasteAndDeletionCounts,
  replaySessionRanges,
  type EvidenceSegment,
} from "../../domain/index.ts";

const MINUTE_MS = 60_000;
export type ProcessSummaryV1 = Operations["projection.process-summary.post"]["success"]["body"];

type Span = { from: number; to: number };

const MAX_ACTIVE_PAUSE_MS = 5 * MINUTE_MS;

// A session can span a 30-minute pause. Only the time metric has a shorter
// threshold. Sort a copy by observation time, preserving evidence order.
function activeSpans(segments: readonly EvidenceSegment[], pauseMs = MAX_ACTIVE_PAUSE_MS) {
  const spans = segments
    .map((segment, index) => ({
      from: Date.parse(segment.observedStartedAt),
      to: Date.parse(segment.observedEndedAt),
      firstIndex: index,
      lastIndex: index,
    }))
    .sort((a, b) => a.from - b.from);
  const runs: typeof spans = [];
  for (const span of spans) {
    const last = runs.at(-1);
    if (!last || span.from - last.to > pauseMs) runs.push(span);
    else {
      last.to = Math.max(last.to, span.to);
      last.firstIndex = Math.min(last.firstIndex, span.firstIndex);
      last.lastIndex = Math.max(last.lastIndex, span.lastIndex);
    }
  }
  return runs;
}

type Part = { firstIndex: number; lastIndex: number; activeMinutes: number };

// PL-3R03. Never change the D-239 openings. Split their cards only if
// chronological groups correspond exactly to contiguous chain ranges.
export function replayActivity(segments: readonly EvidenceSegment[], breakAboveMinutes: number) {
  const breakMs = breakAboveMinutes * MINUTE_MS;
  const sessions = replaySessionRanges(segments);
  const ambiguous = new Set<number>();
  const spans: (Span & { index: number })[] = [];
  const cards = sessions.map(({ firstIndex, lastIndex }, index) => {
    const parts: Part[] = [];
    let end = -Infinity;
    let activeMinutes = 0;
    const opening = segments.slice(firstIndex, lastIndex + 1);
    for (const run of activeSpans(opening, Math.min(MAX_ACTIVE_PAUSE_MS, breakMs))) {
      if (run.from < run.to) spans.push({ from: run.from, to: run.to, index });
      const minutes = (run.to - run.from) / MINUTE_MS;
      activeMinutes += minutes;
      const previous = parts.at(-1);
      const first = firstIndex + run.firstIndex;
      const last = firstIndex + run.lastIndex;
      if (!previous || run.from - end > breakMs) {
        parts.push({ firstIndex: first, lastIndex: last, activeMinutes: minutes });
      } else {
        previous.firstIndex = Math.min(previous.firstIndex, first);
        previous.lastIndex = Math.max(previous.lastIndex, last);
        previous.activeMinutes += minutes;
      }
      end = run.to;
    }
    // A delayed observation may bridge a pause, or fall back into a
    // previous card. In the latter case no split preserves chain order.
    let next = firstIndex;
    for (const part of parts) {
      if (part.firstIndex !== next) ambiguous.add(index);
      next = part.lastIndex + 1;
    }
    return { firstIndex, lastIndex, activeMinutes, ...(parts.length > 1 ? { parts } : {}) };
  });
  // A positive overlap between openings has no unique attribution. Keep
  // both ranges, but withhold their durations instead of counting twice.
  let furthest: (typeof spans)[number] | undefined;
  for (const span of spans.sort((a, b) => a.from - b.from)) {
    if (furthest && span.from < furthest.to) {
      ambiguous.add(furthest.index);
      ambiguous.add(span.index);
    }
    if (!furthest || span.to > furthest.to) furthest = span;
  }
  return cards.map((card, index) => (ambiguous.has(index) ? sessions[index]! : card));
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
  const runs = activeSpans(segments);
  for (let i = 1; i < runs.length; i++) exclude(runs[i - 1]!.to, runs[i]!.from);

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
