// Tells the operator that the files of a submitted text could not be made
// (the roster then carries a notice in their place, ./index.ts): one JSON line
// at the error level with the closed reason, the request id and the route's
// contract id. Never the student, the assignment, the document or the message
// of an error.
import type { NotMadeReason, NotMadeReport } from "../../downloads/index.ts";

export type WorkFileNotMadeRecord = {
  readonly level: "error";
  readonly event: "work_file_not_made";
  readonly reason: NotMadeReason;
  readonly requestId: string;
  readonly route: string;
};

/** The report of one request; it never throws. */
export function notMadeReporter(requestId: string, route: string): NotMadeReport {
  return (reason) => {
    const record: WorkFileNotMadeRecord = {
      level: "error",
      event: "work_file_not_made",
      reason,
      requestId,
      route,
    };
    try {
      console.error(JSON.stringify(record));
    } catch {
      // A broken stderr must not take the roster down.
    }
  };
}
