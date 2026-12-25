// The nightly check of the writing record by parts (IP-17). A work of any
// length is checked in parts of bounded size, each from the canonical document
// the part before it ended with, so a night holds one part in memory and an
// interruption repeats at most one part. What was verified is kept by the
// database as a reminder of what need not be read again tonight; it is no
// evidence, and it lapses when it no longer fits the chain, when a key is
// revoked or when the version of the check changes.
//
// A night does two things. It checks what no part covers yet, the work that
// waited longest first and one part of each work in turn, so a long work never
// holds up the others. And it reads a share of the parts verified earlier again
// from the storage, so every work is read whole at least once in seven days.
//
// The outcomes stay apart. `broken` is a verdict about the record: an alarm
// and a record of its own. What could not be read, or has no document to start
// from, is `unreadable`: the work stays unverified with a closed reason, is
// never counted as checked and never called broken. Parts the night did not
// get to are counted as waiting, with the age of the oldest, and a part that
// waits over seven days is an alarm (`overdue`).
//
// All the state of the check is in the database, so only the newest slot
// works: a slot whose day is over closes at once, and a restart goes on from
// the last recorded part.
import {
  verifyEvidenceChainPart,
  type ChainBreak,
  type ChainPartSource,
  type ChainPartStart,
  type ChainStepReplayers,
} from "../chain-verify/index.ts";
import { DAY_MS } from "../daily-root/index.ts";
import { createReceiptRunVerifier } from "../receipt-run/index.ts";

import {
  isCount,
  isReceiptMismatch,
  KEEP_PROGRESS_MS,
  MAX_NIGHTLY_CHAIN_CHECK_WORKS,
  NIGHTLY_CHAIN_CHECK_EVERY_MS,
  NIGHTLY_CHAIN_CHECK_JOB,
  NIGHTLY_CHAIN_CHECK_PAGE,
  NIGHTLY_UNREADABLE_REASONS,
  NightlyChainCheckError,
  nightlyCheckDay,
  NO_READINGS,
  PACKAGE_ID,
  READINGS_OF,
  safely,
  type NightlyChainAlarm,
  type NightlyChainCheckJob,
  type NightlyReadings,
  type NightlyReceiptMismatch,
  type NightlyUnreadableReason,
  type RegisterNightlyJob,
} from "./job.ts";

/** Every work is read whole at least once in this many days. */
export const NIGHTLY_REREAD_DAYS = 7;
/** A verified part is read again after this long, a day before it is due. */
const REREAD_AFTER_MS = (NIGHTLY_REREAD_DAYS - 1) * DAY_MS;
/** A part that waits longer than this is an alarm. */
export const NIGHTLY_OVERDUE_MS = NIGHTLY_REREAD_DAYS * DAY_MS;

/** Why a part stayed unverified: the reasons of a whole chain and those of a part alone. */
export type NightlyPartUnreadableReason =
  | NightlyUnreadableReason
  /** No document is saved where the part starts. */
  | "start_unavailable"
  /** The saved document is not the one the segment before the part ends with. */
  | "start_document_invalid"
  /** The part was checked, but the database did not keep the outcome. */
  | "not_recorded";

const PART_REASONS: ReadonlySet<string> = new Set<NightlyPartUnreadableReason>([
  ...NIGHTLY_UNREADABLE_REASONS,
  "start_unavailable",
  "start_document_invalid",
  "not_recorded",
]);
const NOT_RECORDED_READINGS = 3;

const isPartReason = (reason: string): reason is NightlyPartUnreadableReason =>
  PART_REASONS.has(reason);

/** Where a part starts: how many segments come before it and the first event of the last of them. */
export type NightlyPartFrom = {
  readonly position: number;
  /** Null at the start of the chain only. */
  readonly sequence: number | null;
};

/** What is next for one work. */
export type NightlyNextPart = {
  readonly evidencePackageId: string;
  /** Where the verified parts end; `since` is how long the rest waits, null when none does. */
  readonly tail: NightlyPartFrom & { readonly since: Date | null };
  /** The verified part read longest ago, or null. */
  readonly again: (NightlyPartFrom & { readonly segments: number; readonly since: Date }) | null;
};

/** Works in the order of their id after `after`, at most `limit`; throws when it cannot list. */
export type NightlyNextPartsReader = (
  after: string | null,
  limit: number,
) => Promise<readonly NightlyNextPart[]>;

/** The last segment of a part, as the record of the part names it. */
export type NightlyPartEnd = {
  readonly position: number;
  readonly sequence: number;
  readonly segmentHash: string;
};

/** The confirmed segments of one part and what the check needs with them. */
export type NightlyPart = Pick<ChainPartSource, "segments" | "endSegmentHash" | "keys"> & {
  /** One receipt per segment, as parsed JSON. */
  readonly receipts: readonly unknown[];
  /** Null for the part at the start of the chain only. */
  readonly start: ChainPartStart | null;
  /** The starting document of the chain; read for its first part only. */
  readonly initialDocument: Extract<
    Awaited<ReturnType<ChainPartSource["initialDocument"]>>,
    { ok: true }
  >["value"];
  /** The last confirmed segment, or null when the part has none. */
  readonly last: NightlyPartEnd | null;
  /** Whether nothing comes after the part. */
  readonly reachesEnd: boolean;
  /** Segments of the part still waiting for the signer: counted, not checked. */
  readonly pendingSegments: number;
  readonly receiptMismatch?: NightlyReceiptMismatch | null;
};

export type NightlyPartRead =
  | { readonly status: "found"; readonly part: NightlyPart }
  | { readonly status: "not_found" }
  | { readonly status: "unavailable"; readonly reason: string };

/** `atMost` is how many segments a repeated part holds; null asks for the largest part. */
export type NightlyPartReader = (
  evidencePackageId: string,
  from: NightlyPartFrom,
  atMost: number | null,
  signal: AbortSignal,
) => Promise<NightlyPartRead>;

/** The outcome of one part; without a proof the part is broken. */
export type NightlyPartRecord = {
  readonly evidencePackageId: string;
  readonly from: NightlyPartFrom;
  readonly to: NightlyPartEnd;
  readonly proof: {
    readonly receiptHash: string;
    readonly documentHash: string;
    readonly keyIds: readonly string[];
  } | null;
};

export type NightlyPartAlarm = Omit<NightlyChainAlarm, "problem"> & {
  /** `overdue`: the part that waits longest waits over seven days; `at.segment` is its first segment. */
  readonly problem: NightlyChainAlarm["problem"] | "overdue";
};

/** What one night found: counts only. */
export type NightlyPartSummary = {
  readonly day: string;
  /** Parts checked, intact or broken. */
  readonly checked: number;
  /** Segments in them. */
  readonly checkedSegments: number;
  /** Of those, segments read again from parts verified earlier. */
  readonly repeatedSegments: number;
  /** Works with a break, one alarm each. */
  readonly broken: number;
  readonly gone: number;
  /** Works with a part that could not be read, one alarm each; never called valid. */
  readonly unverified: number;
  readonly pendingSegments: number;
  /** Parts the night did not get to; a work not begun counts one, so there may be more. */
  readonly waitingParts: number;
  /** How long the oldest of them and of the unverified ones waits; null when none does. */
  readonly oldestWaitingMs: number | null;
};

export type NightlyPartCheckDeps = {
  readonly evidenceDomainId: string;
  readonly replayers: ChainStepReplayers;
  readonly listNext: NightlyNextPartsReader;
  readonly readPart: NightlyPartReader;
  /** Keeps the outcome of a part; anything but `recorded` or `exists` is a failure. */
  readonly recordPart: (record: NightlyPartRecord) => Promise<string>;
  /** Keeps the document the next part starts from; `mismatch` when another one is kept. */
  readonly saveStart: (
    evidencePackageId: string,
    position: number,
    segmentHash: string,
    document: string,
  ) => Promise<string>;
  readonly alarm: (event: NightlyPartAlarm) => void;
  readonly report?: (summary: NightlyPartSummary) => void;
  readonly now?: () => number;
  /** Works listed at once; tests use a small one. */
  readonly pageSize?: number;
};

type Item = {
  readonly id: string;
  readonly from: NightlyPartFrom;
  /** Segments of a repeated part; null for one not verified yet. */
  readonly again: number | null;
  readonly since: number;
};

type Unread = { readonly item: Item; readonly reason: NightlyPartUnreadableReason };

/** One slot across its runs, in memory: what the database does not keep. */
export type NightlyPartProgress = {
  /** Works done with for the slot: broken, gone or given up. */
  readonly closed: Set<string>;
  /** Works whose rest waits for the signer; their verified parts are still read again. */
  readonly pending: Set<string>;
  readonly readings: Map<string, NightlyReadings>;
  /** Works the last run could not read and the next one tries again. */
  readonly unread: Map<string, Unread>;
  checked: number;
  checkedSegments: number;
  repeatedSegments: number;
  broken: number;
  gone: number;
  unverified: number;
  pendingSegments: number;
  /** Since when the oldest given-up part waits. */
  oldestGivenUp: number;
};

export const newNightlyPartProgress = (): NightlyPartProgress => ({
  closed: new Set(),
  pending: new Set(),
  readings: new Map(),
  unread: new Map(),
  checked: 0,
  checkedSegments: 0,
  repeatedSegments: 0,
  broken: 0,
  gone: 0,
  unverified: 0,
  pendingSegments: 0,
  oldestGivenUp: Infinity,
});

const isTime = (value: unknown): value is Date =>
  value instanceof Date && Number.isFinite(value.getTime());

const isFrom = (from: NightlyPartFrom): boolean =>
  isCount(from.position) && (from.position === 0 ? from.sequence === null : isCount(from.sequence));

function isNextPart(work: NightlyNextPart): boolean {
  const { tail, again } = work;
  return (
    PACKAGE_ID.test(work.evidencePackageId) &&
    isFrom(tail) &&
    (tail.since === null || isTime(tail.since)) &&
    (again === null ||
      (isFrom(again) && isCount(again.segments) && again.segments > 0 && isTime(again.since)))
  );
}

/** A part that fits what was asked for: one receipt per segment, and an end where they end. */
function isPart(part: NightlyPart, item: Item): boolean {
  const count = part.segments.length;
  return (
    part.receipts.length === count &&
    (part.start === null) === (item.from.position === 0) &&
    (part.start === null || part.start.position === item.from.position) &&
    (part.last === null) === (count === 0) &&
    (part.last === null ||
      (part.last.position === item.from.position + count && isCount(part.last.sequence))) &&
    // A part of nothing that is not the end would be asked for forever.
    (count > 0 || part.reachesEnd || part.pendingSegments > 0) &&
    // What was verified once has its receipts: a repeated part is whole or not this part.
    (item.again === null || (count === item.again && part.pendingSegments === 0)) &&
    isCount(part.pendingSegments) &&
    isReceiptMismatch(part.receiptMismatch)
  );
}

const bySince = (a: Item, b: Item): number => a.since - b.since || (a.id < b.id ? -1 : 1);

/** One run of the slot: goes on until nothing is due or the slot's day is over. */
export async function runNightlyPartCheck(
  deps: NightlyPartCheckDeps,
  slot: Date,
  signal: AbortSignal,
  progress: NightlyPartProgress = newNightlyPartProgress(),
): Promise<NightlyPartSummary> {
  const checkedDay = nightlyCheckDay(slot);
  if (checkedDay === null) throw new NightlyChainCheckError("day_invalid");
  const day = checkedDay;
  const now = deps.now ?? Date.now;
  const pageSize = deps.pageSize ?? NIGHTLY_CHAIN_CHECK_PAGE;
  const slotStart = slot.getTime();
  const isOver = () => now() - slotStart >= DAY_MS;
  const runStart = now();
  const verifyReceipt = createReceiptRunVerifier();
  /** What the last run left unread is tried again; `unread` fills up anew. */
  const leftUnread = new Map(progress.unread);

  const raise = (
    evidencePackageId: string,
    problem: NightlyPartAlarm["problem"],
    at: ChainBreak | null,
  ) => safely(deps.alarm, { day, evidencePackageId, problem, at });

  const giveUp = ({ item, reason }: Unread) => {
    progress.unread.delete(item.id);
    progress.closed.add(item.id);
    progress.unverified += 1;
    progress.oldestGivenUp = Math.min(progress.oldestGivenUp, item.since);
    raise(item.id, "unreadable", {
      segment: item.from.position + 1,
      sequence: null,
      detail: reason,
    });
  };

  const list = async (after: string | null, limit: number): Promise<readonly NightlyNextPart[]> => {
    let page: readonly NightlyNextPart[];
    try {
      page = await deps.listNext(after, limit);
    } catch {
      throw new NightlyChainCheckError("works_unavailable");
    }
    if (page.length > limit || !page.every(isNextPart)) {
      throw new NightlyChainCheckError("works_malformed");
    }
    return page;
  };

  const listAll = async (): Promise<NightlyNextPart[]> => {
    const works = new Map<string, NightlyNextPart>();
    let after: string | null = null;
    for (;;) {
      if (signal.aborted) throw new NightlyChainCheckError("aborted");
      const page = await list(after, pageSize);
      for (const work of page) {
        if (works.has(work.evidencePackageId)) throw new NightlyChainCheckError("works_malformed");
        works.set(work.evidencePackageId, work);
      }
      if (works.size > MAX_NIGHTLY_CHAIN_CHECK_WORKS) {
        throw new NightlyChainCheckError("too_many_works");
      }
      if (page.length < pageSize) return [...works.values()];
      after = page[page.length - 1]!.evidencePackageId;
    }
  };

  /** Counts one failed reading; the work is tried again by a later run or given up. */
  const failed = async (item: Item, reason: NightlyPartUnreadableReason): Promise<void> => {
    // A database that does not answer is no work's own: listing one work shows whether it does.
    if (reason === "database_source_failed" || reason === "not_recorded") await list(null, 1);
    const before = progress.readings.get(item.id) ?? NO_READINGS;
    const outage = reason === "storage_not_answering";
    const readings = {
      outage: before.outage + (outage ? 1 : 0),
      own: before.own + (outage ? 0 : 1),
    };
    progress.readings.set(item.id, readings);
    const allowed =
      reason === "not_recorded"
        ? NOT_RECORDED_READINGS
        : (READINGS_OF.get(reason as NightlyUnreadableReason) ?? 1);
    if ((outage ? readings.outage : readings.own) >= allowed) giveUp({ item, reason });
    else progress.unread.set(item.id, { item, reason });
  };

  const read = async (item: Item): Promise<NightlyPart | null> => {
    let answer: NightlyPartRead;
    try {
      answer = await deps.readPart(item.id, item.from, item.again, signal);
    } catch {
      if (signal.aborted) throw new NightlyChainCheckError("aborted");
      await failed(item, "read_failed");
      return null;
    }
    if (answer.status === "not_found") {
      progress.gone += 1;
      progress.closed.add(item.id);
      return null;
    }
    if (answer.status === "unavailable") {
      const { reason } = answer;
      if (signal.aborted || reason === "aborted") throw new NightlyChainCheckError("aborted");
      if (reason === "keys_unavailable") throw new NightlyChainCheckError("keys_unavailable");
      await failed(item, isPartReason(reason) ? reason : "read_failed");
      return null;
    }
    if (!isPart(answer.part, item)) {
      await failed(item, "malformed");
      return null;
    }
    return answer.part;
  };

  /** The break of the part, a part to keep, or null when the saved document does not fit. */
  const verify = async (item: Item, part: NightlyPart) => {
    const mismatch = part.receiptMismatch ?? null;
    if (mismatch !== null) {
      return {
        problem: "receipt_segment_mismatch" as const,
        at: { segment: mismatch.segment, sequence: null, detail: mismatch.detail },
      };
    }
    try {
      const result = await verifyEvidenceChainPart(
        {
          start: part.start,
          segments: part.segments,
          endSegmentHash: part.endSegmentHash,
          receiptCount: part.receipts.length,
          receipt: async (index) => ({ ok: true, value: part.receipts[index] }),
          initialDocument: async () => ({ ok: true, value: part.initialDocument }),
          keys: part.keys,
          expected: { evidencePackageId: item.id, evidenceDomainId: deps.evidenceDomainId },
        },
        deps.replayers,
        verifyReceipt,
      );
      if (result.ok) return result;
      const { problem, at } = result;
      return problem === "start_document_invalid" ? null : { problem, at };
    } catch {
      return { problem: "check_threw" as const, at: null };
    }
  };

  const keep = async (write: () => Promise<string>): Promise<string> => {
    try {
      return await write();
    } catch {
      return "unavailable";
    }
  };
  const isKept = (outcome: string) => outcome === "recorded" || outcome === "exists";

  /** Checks one part; the part after it when the work has more, or null. */
  const checkPart = async (item: Item): Promise<Item | null> => {
    const part = await read(item);
    if (part === null) return null;
    const { last } = part;
    if (last === null && part.pendingSegments > 0) {
      progress.pending.add(item.id);
      progress.pendingSegments += part.pendingSegments;
      return null;
    }
    const outcome = await verify(item, part);
    if (outcome === null) {
      await failed(item, "start_document_invalid");
      return null;
    }
    const count = () => {
      progress.checked += 1;
      progress.checkedSegments += part.segments.length;
      if (item.again !== null) progress.repeatedSegments += part.segments.length;
    };
    const record = { evidencePackageId: item.id, from: item.from };
    if ("problem" in outcome) {
      count();
      progress.broken += 1;
      progress.closed.add(item.id);
      raise(item.id, outcome.problem, outcome.at);
      // The alarm stands whatever happens to the record: unrecorded, the part is checked again tomorrow.
      if (last !== null && outcome.problem !== "check_threw") {
        await keep(() => deps.recordPart({ ...record, to: last, proof: null }));
      }
      return null;
    }
    if (last !== null) {
      // The document first: a recorded part without it would leave the next one nothing to start from.
      const saved = await keep(() =>
        deps.saveStart(item.id, last.position, last.segmentHash, outcome.document),
      );
      if (!isKept(saved)) {
        await failed(item, saved === "mismatch" ? "start_document_invalid" : "not_recorded");
        return null;
      }
      const kept = await keep(() =>
        deps.recordPart({
          ...record,
          to: last,
          proof: {
            receiptHash: outcome.lastReceiptDigest!,
            documentHash: outcome.summary.finalDocumentSha256,
            // Every key once: the summary names one per receipt, however long the part.
            keyIds: [...new Set(outcome.summary.receiptKeyIds)],
          },
        }),
      );
      if (!isKept(kept)) {
        await failed(item, "not_recorded");
        return null;
      }
    }
    count();
    if (item.again !== null) return null;
    if (part.pendingSegments > 0) {
      progress.pending.add(item.id);
      progress.pendingSegments += part.pendingSegments;
      return null;
    }
    if (part.reachesEnd || last === null) return null;
    return { ...item, from: { position: last.position, sequence: last.sequence } };
  };

  const isSkipped = (id: string) => progress.closed.has(id) || progress.unread.has(id);

  let queue: Item[] = [];
  let share: number | null = null;
  progress.unread.clear();
  try {
    for (;;) {
      const works = await listAll();
      if (share === null) {
        // A sixth of what is verified, so a week's worth of nights covers it with one to spare.
        const covered = works.reduce((sum, { tail }) => sum + tail.position, 0);
        share = Math.ceil(covered / (NIGHTLY_REREAD_DAYS - 1));
        const listed = new Set(works.map((work) => work.evidencePackageId));
        for (const id of leftUnread.keys()) {
          if (listed.has(id)) continue;
          leftUnread.delete(id);
          progress.gone += 1;
          progress.closed.add(id);
        }
      }
      const due: Item[] = [];
      const early: Item[] = [];
      for (const { evidencePackageId: id, tail, again } of works) {
        if (isSkipped(id)) continue;
        const waits = tail.since?.getTime() ?? Infinity;
        if (waits < runStart && !progress.pending.has(id)) {
          due.push({ id, from: tail, again: null, since: waits });
        }
        if (again === null) continue;
        const since = again.since.getTime();
        const item = { id, from: again, again: again.segments, since };
        if (since <= slotStart - REREAD_AFTER_MS) due.push(item);
        else if (since < slotStart) early.push(item);
      }
      queue = due.sort(bySince);
      early.sort(bySince);
      let repeated = false;
      while (queue.length > 0 || (early.length > 0 && progress.repeatedSegments < share)) {
        if (signal.aborted) throw new NightlyChainCheckError("aborted");
        if (isOver()) break;
        const item = queue.shift() ?? early.shift()!;
        if (isSkipped(item.id)) continue;
        const next = await checkPart(item);
        if (item.again !== null) repeated = true;
        if (next !== null) queue.push(next);
      }
      // Only a part read again can have another one behind it that the list has not named yet.
      if (!repeated || isOver()) break;
    }
  } catch (error) {
    // The run ended early: what an earlier run left unread still waits.
    for (const [id, unread] of leftUnread) {
      if (!isSkipped(id)) progress.unread.set(id, unread);
    }
    throw error;
  }

  const over = isOver();
  if (over) {
    for (const [id, unread] of leftUnread) if (!isSkipped(id)) progress.unread.set(id, unread);
    for (const unread of [...progress.unread.values()]) giveUp(unread);
  } else if (progress.unread.size > 0) {
    throw new NightlyChainCheckError("chain_unavailable");
  }

  const waiting = queue.filter((item) => !progress.closed.has(item.id));
  const oldest = waiting.reduce<Item | null>(
    (first, item) => (first === null || item.since < first.since ? item : first),
    null,
  );
  const oldestSince = Math.min(oldest?.since ?? Infinity, progress.oldestGivenUp);
  // A given-up work has an alarm of its own; the oldest that waits for its turn gets this one.
  if (oldest !== null && now() - oldest.since > NIGHTLY_OVERDUE_MS) {
    raise(oldest.id, "overdue", {
      segment: oldest.from.position + 1,
      sequence: null,
      detail: null,
    });
  }
  const summary: NightlyPartSummary = Object.freeze({
    day,
    checked: progress.checked,
    checkedSegments: progress.checkedSegments,
    repeatedSegments: progress.repeatedSegments,
    broken: progress.broken,
    gone: progress.gone,
    unverified: progress.unverified,
    pendingSegments: progress.pendingSegments,
    waitingParts: waiting.length,
    oldestWaitingMs: oldestSince === Infinity ? null : Math.max(0, now() - oldestSince),
  });
  safely(deps.report, summary);
  return summary;
}

/**
 * The job definition, under the name and the period of the check of whole
 * works. The result is the number of parts checked.
 */
export function nightlyPartCheckJob(deps: NightlyPartCheckDeps): NightlyChainCheckJob {
  const open = new Map<number, NightlyPartProgress>();
  const now = deps.now ?? Date.now;
  const check = async (slot: Date, signal: AbortSignal) => {
    const time = slot.getTime();
    for (const other of open.keys()) if (other < time - KEEP_PROGRESS_MS) open.delete(other);
    // The next slot does all that a slot already over would do. One this process has begun
    // still closes with its report, so what it could not read is raised.
    if (now() - time >= DAY_MS && !open.has(time)) return 0;
    const progress = open.get(time) ?? newNightlyPartProgress();
    open.set(time, progress);
    const { checked } = await runNightlyPartCheck(deps, slot, signal, progress);
    open.delete(time);
    return checked;
  };
  return Object.freeze({
    name: NIGHTLY_CHAIN_CHECK_JOB,
    mode: "dry-run",
    everyMs: NIGHTLY_CHAIN_CHECK_EVERY_MS,
    candidates: check,
    execute: check,
  });
}

/** Registers the check by parts with the schedule. */
export function registerNightlyPartCheck(
  register: RegisterNightlyJob,
  deps: NightlyPartCheckDeps,
): void {
  register(nightlyPartCheckJob(deps));
}
