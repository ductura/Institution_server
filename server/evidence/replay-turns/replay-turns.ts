import type { AsyncEvidenceStepReplayerV2, EvidenceStepReplayerV2 } from "../../domain/index.ts";

/**
 * How long a replay may work before other requests get a turn. The replay
 * itself awaits only finished promises where the replayer hashes
 * synchronously, and those never let another request in.
 */
export const REPLAY_TURN_MS = 20;

/** The clock of a turn and the pause that ends it (tests pass their own). */
export type ReplayPace = { now: () => number; pause: () => Promise<void> };

const DEFAULT_PACE: ReplayPace = {
  now: () => performance.now(),
  pause: () => new Promise((resolve) => setImmediate(resolve)),
};

/**
 * The replayer in turns: `before` runs before every event and every part of
 * one (`applyInParts`: each step and each hash), and a throw from it stops
 * the replay there; after `REPLAY_TURN_MS` of work the other requests get a
 * turn. The result is the replayer's own.
 */
export function replayInTurns<TDocument>(
  replayer: EvidenceStepReplayerV2<TDocument> | AsyncEvidenceStepReplayerV2<TDocument>,
  before: () => void = () => undefined,
  pace: ReplayPace = DEFAULT_PACE,
): AsyncEvidenceStepReplayerV2<TDocument> {
  let turnFrom: number | null = null;
  const next = async () => {
    before();
    turnFrom ??= pace.now();
    if (pace.now() - turnFrom < REPLAY_TURN_MS) return;
    await pace.pause();
    turnFrom = pace.now();
  };
  return {
    transactionFormat: replayer.transactionFormat,
    load: (canonical) => replayer.load(canonical),
    async apply(document, event) {
      await next();
      if (!replayer.applyInParts) return replayer.apply(document, event);
      const run = replayer.applyInParts(document, event);
      for (;;) {
        const part = run.next();
        if (part.done) return part.value;
        await next();
      }
    },
    toCanonical: (document) => replayer.toCanonical(document),
    ...(replayer.digest && { digest: replayer.digest }),
  };
}

/** A bound of a replay: a limit in milliseconds and the clock it is read on (tests pass their own). */
export type ReplayBudget = { limitMs: number; now: () => number };

/**
 * `replayInTurns`, stopped before an event or a part of one once its own work
 * has spent the budget; the time other requests take in a pause is not
 * counted. The first event always starts. The stop is a throw, which the
 * replay reports as a refused event; `exceeded` tells the caller it was the
 * budget, never a verdict on the record.
 */
export function replayWithinBudget<TDocument>(
  replayer: EvidenceStepReplayerV2<TDocument>,
  budget: ReplayBudget,
  pace: ReplayPace = DEFAULT_PACE,
): { replayer: AsyncEvidenceStepReplayerV2<TDocument>; exceeded: () => boolean } {
  let startedAt: number | null = null;
  let exceeded = false;
  const before = () => {
    const now = budget.now();
    startedAt ??= now;
    if (exceeded || now - startedAt > budget.limitMs) {
      exceeded = true;
      throw new Error("replay_budget_exceeded");
    }
  };
  const pause = async () => {
    const from = budget.now();
    await pace.pause();
    startedAt = (startedAt ?? from) + (budget.now() - from);
  };
  return {
    replayer: replayInTurns(replayer, before, { now: pace.now, pause }),
    exceeded: () => exceeded,
  };
}
