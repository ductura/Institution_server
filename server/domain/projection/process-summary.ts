import { isSha256Hex } from "../declaration/shape.ts";
import { isClientInterruption, type ClientInterruption } from "../evidence/interruption.ts";
import {
  verifyCanonicalEvidencePayloadV2,
  verifyEvidenceChainV2,
  type EvidenceChainFailureV2,
  type EvidenceChainHeadV2,
} from "../forensics/evidence-chain-v2.ts";
import {
  EVIDENCE_TRANSACTION_FORMATS,
  type EvidenceSegment,
  type EvidenceSourceV4,
} from "../forensics/evidence-segment-v2.ts";
import { eventTexts } from "./step-text.ts";

/**
 * Process summary, core of B-13 (PRODUCT §7, rule 5 of §5, D-80 point 6).
 *
 * One pure function builds the summary for everyone who may see it. Its input
 * is the stored evidence of one package and the faculty thresholds, nothing
 * about who asks: there is no parameter that could make two answers differ,
 * so two callers with the same evidence get the same bytes.
 *
 * The summary is built only from what the server accepted, after the chain is
 * verified against the recorded head. A chain that does not verify gives no
 * summary at all, never a partial one.
 *
 * Not computed, on purpose (PRODUCT §5 rules 2 and 4, §7 "Zabranjeno"): no
 * total of pasted text, no share of the work, no speed, no pause lengths, no
 * ordering by size. Lists follow the order of the chain. The view of a work
 * adds the largest single paste and a count of deletions
 * (`pasteAndDeletionCounts`, owner decision 4. 12., PRIKAZ-RADA-SRV-POLJA),
 * outside this summary, and the raw words added and deleted per session
 * (`countSessionWords`, D-317, PRIKAZ-RADA-SRV-RIJECI-SESIJE), also outside it;
 * any rate or share from them is the client's, never computed here.
 */

export const PROCESS_SUMMARY_FORMAT_V1 = "ductus-process-summary-v1" as const;

/** D-44: every item says what kind of evidence it is. */
export const EVIDENCE_KINDS = ["observed", "imported", "declared"] as const;
export type EvidenceKind = (typeof EVIDENCE_KINDS)[number];

/**
 * Sources shown as a paste (P-02). Only `paste`: a `drop` can be a move of
 * the writer's own text inside the document, and `unattributed` is never a
 * paste (#384, owner question 3 is open; changing this list is the only edit).
 */
export const PASTE_SOURCES: readonly EvidenceSourceV4[] = ["paste"];

/**
 * Step formats whose steps this projection reads: the text formats of a
 * ProseMirror document (SRV-V14-PROJEKCIJE-FORMAT). Counting characters reads
 * `replace` slices only, so a segment of a spreadsheet or slides work would
 * give a quiet zero instead of a count. Such a segment is refused with the
 * existing `invalid_segment`, never summarised; a summary by format is a new
 * contract, not an edit here.
 */
const TEXT_TRANSACTION_FORMATS: ReadonlySet<unknown> = new Set(EVIDENCE_TRANSACTION_FORMATS);

/** Faculty thresholds (P-01, P-02); configuration, never literals (PRODUCT §5 rule 12). */
export type ProcessSummaryThresholds = {
  /** P-01: a pause longer than this many minutes ends a session. */
  sessionBreakAboveMinutes: number;
  /** P-02: a paste with more characters than this is listed on its own. */
  pasteListedAboveCharacters: number;
};

export type ProcessSummaryInput = {
  /** Stored segments of one package, in chain order, as accepted. */
  payloads: readonly (string | Uint8Array)[];
  /** The head the server recorded for the package, `null` when empty. */
  head: EvidenceChainHeadV2 | null;
  thresholds: ProcessSummaryThresholds;
  /**
   * The segments whose commit carried the client's statement that earlier
   * steps were not received, with what it said interrupted it (R-143) if it
   * did. One the record does not hold is ignored: the reader may know of a
   * segment past the listed head. Left out is none.
   */
  stepsNotReceived?: readonly StepsNotReceivedMark[];
};

/** One such segment by its hash. */
export type StepsNotReceivedMark = { segmentHash: string; interruption?: ClientInterruption };

/** Two whole minutes in UTC, as the segment carries them (D-24). */
export type MinuteSpan = { from: string; to: string };

export type ProcessSummaryV1 = {
  summaryFormat: typeof PROCESS_SUMMARY_FORMAT_V1;
  sessions: {
    evidenceKind: "observed";
    breakAboveMinutes: number;
    count: number;
    items: MinuteSpan[];
  };
  pastes: {
    evidenceKind: "observed";
    listedAboveCharacters: number;
    listed: { at: MinuteSpan; characters: number; origin: "not_observed" }[];
    smallerCount: number;
  };
  gaps: {
    evidenceKind: "observed";
    items: { previousEndedAt: string; nextStartedAt: string }[];
  };
  /**
   * Where the client stated that earlier steps were not received, in the
   * order of the chain: the last minute recorded before (none before the
   * first segment) and the first after, and what the client said interrupted
   * it, if it did. Declared, not observed; no number of steps, nothing of the
   * writer. No key when there is none.
   */
  stepsNotReceived?: {
    evidenceKind: "declared";
    items: { previousEndedAt?: string; nextStartedAt: string; interruption?: ClientInterruption }[];
  };
  recordState: "complete" | "has_gaps";
};

export type ProcessSummaryResult =
  { ok: true; summary: ProcessSummaryV1 } | { ok: false; reason: EvidenceChainFailureV2 };

const INPUT_KEYS = new Set(["payloads", "head", "thresholds"]);
const INPUT_KEYS_STATED = new Set([...INPUT_KEYS, "stepsNotReceived"]);
const THRESHOLD_KEYS = new Set(["sessionBreakAboveMinutes", "pasteListedAboveCharacters"]);
const MINUTE_MS = 60_000;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function hasExactKeys(value: Record<string, unknown>, keys: ReadonlySet<string>): boolean {
  const own = Object.keys(value);
  return own.length === keys.size && own.every((key) => keys.has(key));
}

function isMark(value: unknown): value is StepsNotReceivedMark {
  return (
    isPlainObject(value) &&
    isSha256Hex(value.segmentHash) &&
    (value.interruption === undefined || isClientInterruption(value.interruption))
  );
}

/**
 * An unknown input field is a caller bug and throws: a field that names who
 * asks, or a switch for raw data, must not be silently accepted.
 */
function assertInput(input: unknown): asserts input is ProcessSummaryInput {
  const keys = isPlainObject(input) && "stepsNotReceived" in input ? INPUT_KEYS_STATED : INPUT_KEYS;
  if (!isPlainObject(input) || !hasExactKeys(input, keys)) {
    throw new Error(
      "process-summary: input must have exactly payloads, head and thresholds, and may have stepsNotReceived",
    );
  }
  const stated = input.stepsNotReceived;
  if ("stepsNotReceived" in input && !(Array.isArray(stated) && stated.every(isMark))) {
    throw new Error("process-summary: stepsNotReceived must name segment hashes");
  }
  if (!Array.isArray(input.payloads)) {
    throw new Error("process-summary: payloads must be an array");
  }
  const thresholds = input.thresholds;
  if (
    !isPlainObject(thresholds) ||
    !hasExactKeys(thresholds, THRESHOLD_KEYS) ||
    !Number.isSafeInteger(thresholds.sessionBreakAboveMinutes) ||
    Number(thresholds.sessionBreakAboveMinutes) < 1 ||
    !Number.isSafeInteger(thresholds.pasteListedAboveCharacters) ||
    Number(thresholds.pasteListedAboveCharacters) < 0
  ) {
    throw new Error("process-summary: invalid thresholds");
  }
}

/**
 * PRIKAZ-RADA-SRV-POLJA (owner decision 4. 12.): the two figures of the
 * view of a work, from the same verified segments as the summary.
 * `largestPasteCharacters` is the largest single paste (`PASTE_SOURCES`) in
 * code points, whatever the listing threshold, 0 when there is none.
 * `deletionCount` is the number of recorded events, of any source, with at
 * least one step that removes text; typing over a selection is one deletion,
 * and writing in a table cell or a footnote is none (step-text.ts). The
 * segments are the whole chain, from its start.
 * Both count recorded actions only, never time or rhythm (PRODUCT §5 rule 4).
 */
export function pasteAndDeletionCounts(segments: readonly EvidenceSegment[]): {
  largestPasteCharacters: number;
  deletionCount: number;
} {
  let largestPasteCharacters = 0;
  let deletionCount = 0;
  const texts = eventTexts(segments);
  for (const [index, segment] of segments.entries()) {
    for (const [at, event] of segment.events.entries()) {
      const { insertedCharacters, removesText } = texts[index]![at]!;
      if (PASTE_SOURCES.includes(event.source)) {
        largestPasteCharacters = Math.max(largestPasteCharacters, insertedCharacters);
      }
      if (removesText) deletionCount += 1;
    }
  }
  return { largestPasteCharacters, deletionCount };
}

function span(segment: EvidenceSegment): MinuteSpan {
  return { from: segment.observedStartedAt, to: segment.observedEndedAt };
}

/**
 * Sessions by P-01 from the minutes of the segments, never from the client's
 * `sessionId`. A segment joins the current session when the distance between
 * their spans is at most the threshold; a pause of exactly the threshold does
 * not end a session (PRODUCT §7: "prekida duljeg od praga"). Spans are only
 * widened, so a clock that moves back cannot make a negative duration, and
 * overlapping segments of two tabs are one session, not two.
 */
function sessionsOf(segments: readonly EvidenceSegment[], breakAboveMinutes: number): MinuteSpan[] {
  const breakMs = breakAboveMinutes * MINUTE_MS;
  const sessions: { start: number; end: number }[] = [];
  for (const segment of segments) {
    const start = Date.parse(segment.observedStartedAt);
    const end = Date.parse(segment.observedEndedAt);
    const current = sessions.at(-1);
    const distance = current ? Math.max(0, start - current.end, current.start - end) : Infinity;
    if (current && distance <= breakMs) {
      current.start = Math.min(current.start, start);
      current.end = Math.max(current.end, end);
    } else {
      sessions.push({ start, end });
    }
  }
  return sessions.map(({ start, end }) => ({
    from: new Date(start).toISOString(),
    to: new Date(end).toISOString(),
  }));
}

/**
 * Builds the process summary of one package. Deterministic: the same input
 * gives the same output, and nothing outside the input is read.
 */
export async function projectProcessSummary(
  input: ProcessSummaryInput,
): Promise<ProcessSummaryResult> {
  assertInput(input);
  const { sessionBreakAboveMinutes, pasteListedAboveCharacters } = input.thresholds;
  // Own copies, so the bytes that are verified are the bytes that are read.
  const payloads = input.payloads.map((payload) =>
    payload instanceof Uint8Array ? new Uint8Array(payload) : payload,
  );

  const chain = await verifyEvidenceChainV2(payloads, input.head);
  if (!chain.ok) return { ok: false, reason: chain.reason };

  const stated = new Map(input.stepsNotReceived?.map((mark) => [mark.segmentHash, mark]));
  const statedItems: NonNullable<ProcessSummaryV1["stepsNotReceived"]>["items"] = [];
  const segments: EvidenceSegment[] = [];
  for (const payload of payloads) {
    const verified = await verifyCanonicalEvidencePayloadV2(payload);
    if (!verified.ok) throw new Error("process-summary: verified payload no longer verifies");
    const mark = stated.get(verified.sha256);
    if (mark !== undefined) {
      const previous = segments.at(-1);
      statedItems.push({
        ...(previous === undefined ? {} : { previousEndedAt: previous.observedEndedAt }),
        nextStartedAt: verified.segment.observedStartedAt,
        ...(mark.interruption === undefined ? {} : { interruption: mark.interruption }),
      });
    }
    segments.push(verified.segment);
  }
  // Every segment, not only the first: one segment of another format makes
  // the whole package unreadable here, never a partial summary.
  if (
    segments.some(
      (segment) => !TEXT_TRANSACTION_FORMATS.has(segment.captureContext.transactionFormat),
    )
  ) {
    return { ok: false, reason: "invalid_segment" };
  }

  const listed: ProcessSummaryV1["pastes"]["listed"] = [];
  let smallerCount = 0;
  const texts = eventTexts(segments);
  for (const [index, segment] of segments.entries()) {
    for (const [at, event] of segment.events.entries()) {
      if (!PASTE_SOURCES.includes(event.source)) continue;
      // Unicode code points: not bytes and not UTF-16 units. Block boundaries are not characters.
      const characters = texts[index]![at]!.insertedCharacters;
      if (characters > pasteListedAboveCharacters) {
        listed.push({ at: span(segment), characters, origin: "not_observed" });
      } else {
        smallerCount += 1;
      }
    }
  }

  const gapItems = chain.discontinuities.map(({ index }) => ({
    previousEndedAt: segments[index - 1]!.observedEndedAt,
    nextStartedAt: segments[index]!.observedStartedAt,
  }));

  const sessionItems = sessionsOf(segments, sessionBreakAboveMinutes);
  return {
    ok: true,
    summary: {
      summaryFormat: PROCESS_SUMMARY_FORMAT_V1,
      sessions: {
        evidenceKind: "observed",
        breakAboveMinutes: sessionBreakAboveMinutes,
        count: sessionItems.length,
        items: sessionItems,
      },
      pastes: {
        evidenceKind: "observed",
        listedAboveCharacters: pasteListedAboveCharacters,
        listed,
        smallerCount,
      },
      gaps: { evidenceKind: "observed", items: gapItems },
      ...(statedItems.length === 0
        ? {}
        : { stepsNotReceived: { evidenceKind: "declared" as const, items: statedItems } }),
      recordState: gapItems.length === 0 && statedItems.length === 0 ? "complete" : "has_gaps",
    },
  };
}
