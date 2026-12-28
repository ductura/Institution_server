// SRV-DNEVNIK-NOCNA-PROVJERA: the operators' side of the nightly check. Each
// break is one log line at level error (the alarm, as worker.chain_check.alarm
// of EVID-ULOGE-BAZE); a finished slot is one line with its counts, at level
// error when anything broke or stayed unverified, at warn when segments wait
// for the signer. Fields are the day, closed codes, the place of
// the break and the opaque package id: never a segment, a text, a person or
// a key. A day with segments still waiting for the signer is a warning: they
// are checked by the slot of the day their receipts are signed.
import type { LogEvent } from "../../log/index.ts";

import type { NightlyChainAlarm, NightlyChainCheckSummary } from "./job.ts";
import type { NightlyPartAlarm, NightlyPartSummary } from "./part-pass.ts";

export const NIGHTLY_CHAIN_ALARM_EVENT = "evidence.nightly_chain_check.alarm";
export const NIGHTLY_CHAIN_PASS_EVENT = "evidence.nightly_chain_check.pass";

const alarmLine =
  (log: LogEvent) =>
  (event: NightlyPartAlarm): void =>
    log("error", NIGHTLY_CHAIN_ALARM_EVENT, {
      day: event.day,
      evidencePackageId: event.evidencePackageId,
      problem: event.problem,
      segment: event.at?.segment ?? null,
      sequence: event.at?.sequence ?? null,
      detail: event.at?.detail ?? null,
    });

/** The alarm and report sinks of the job over a log. */
export function nightlyChainCheckLogSinks(log: LogEvent): {
  alarm: (event: NightlyChainAlarm) => void;
  report: (summary: NightlyChainCheckSummary) => void;
} {
  return {
    alarm: alarmLine(log),
    report: (summary) =>
      log(
        summary.broken + summary.unverified > 0
          ? "error"
          : summary.pendingSegments > 0
            ? "warn"
            : "info",
        NIGHTLY_CHAIN_PASS_EVENT,
        {
          day: summary.day,
          checked: summary.checked,
          broken: summary.broken,
          gone: summary.gone,
          unverified: summary.unverified,
          pendingSegments: summary.pendingSegments,
        },
      ),
  };
}

/**
 * The same two lines for the check by parts. Parts the night did not get to
 * are a warning; the longest wait over seven days has its own alarm.
 */
export function nightlyPartCheckLogSinks(log: LogEvent): {
  alarm: (event: NightlyPartAlarm) => void;
  report: (summary: NightlyPartSummary) => void;
} {
  return {
    alarm: alarmLine(log),
    report: (summary) =>
      log(
        summary.broken + summary.unverified > 0
          ? "error"
          : summary.pendingSegments + summary.waitingParts > 0
            ? "warn"
            : "info",
        NIGHTLY_CHAIN_PASS_EVENT,
        {
          day: summary.day,
          checked: summary.checked,
          checkedSegments: summary.checkedSegments,
          repeatedSegments: summary.repeatedSegments,
          broken: summary.broken,
          gone: summary.gone,
          unverified: summary.unverified,
          pendingSegments: summary.pendingSegments,
          waitingParts: summary.waitingParts,
          oldestWaitingMs: summary.oldestWaitingMs,
        },
      ),
  };
}
