// SIG-OPERATER-TRAG: the audit trail of the operator paths and of the settings
// of institution, network security and system, over server/log createOperatorAudit. A route
// hands it the session token, its response and the action; the trail reads
// who acts from the session before the action (app.current_actor()), runs the
// action only when its admin.action record passes the catalog, and then
// writes exactly one record with the outcome. The record carries the request
// id a later problem answer sends; a success answer stays without the header.
// A route that cannot know the account kind before the action (the settings
// levels: only the database knows the caller's role) passes `recordWhen`: the
// record is written only when the result proves the kind it names, so a record
// never claims an account kind the actor does not hold.
import type { ActorReader } from "../database/index.ts";
import {
  createLogWriter,
  createOperatorAudit,
  type LogActor,
  type LogWriter,
} from "../log/index.ts";

import { requestIdQuiet } from "./request-id.ts";
import type { Route } from "./router.ts";

type Response = Parameters<Route["handle"]>[1];

/** Why the trail did not run the action: no session (401) or no record possible (503). */
export type TrailRefusal = { readonly refused: 401 | 503 };

export type OperatorTrail = <T>(
  token: string,
  response: Response,
  who: {
    readonly accountKind: LogActor;
    readonly action: string;
    /**
     * When given, the record is written only when it returns true for the
     * result: the result proves the actor holds `accountKind`. A thrown action
     * then proves nothing and leaves no record.
     */
    readonly recordWhen?: (result: T) => boolean;
  },
  run: () => Promise<T>,
  succeeded: (result: T) => boolean,
) => Promise<{ readonly ran: T } | TrailRefusal>;

export type OperatorTrailOptions = {
  readonly actors: ActorReader;
  readonly write: LogWriter;
  /** For tests: the clock of the record. */
  readonly now?: () => Date;
};

export function createOperatorTrail(options: OperatorTrailOptions): OperatorTrail {
  const now = options.now ?? (() => new Date());
  return async (token, response, who, run, succeeded) => {
    // An error of the read is the route's: it answers 503 as for any fault.
    const actor = await options.actors.currentActor(token);
    if (actor.userId === null) return { refused: 401 };
    // Every account has an institution; without one no record can be made.
    if (actor.institutionId === null) return { refused: 503 };
    let ran = false;
    let value: Awaited<ReturnType<typeof run>> | undefined;
    // Without recordWhen every attempt is recorded; with it only a proven one.
    let keep = who.recordWhen === undefined;
    const audited = createOperatorAudit({
      write: async (record) =>
        keep ? options.write(record) : { ok: true as const, value: record as never },
      now,
    });
    const result = await audited(
      {
        requestId: requestIdQuiet(response),
        accountKind: who.accountKind,
        institutionId: actor.institutionId,
        userId: actor.userId,
      },
      who.action,
      async () => {
        value = await run();
        ran = true;
        if (who.recordWhen !== undefined) keep = who.recordWhen(value);
        return succeeded(value)
          ? { ok: true as const, value }
          : { ok: false as const, error: { code: "ACTION_REFUSED", messageKey: "" } };
      },
    );
    // A refusal of the record runs nothing: the action never happened.
    if (!ran && !result.ok) return { refused: 503 };
    return { ran: value as never };
  };
}

/**
 * The trail server/server.ts mounts: the session's actor from main, the
 * records to the logs database where it is set. Without it the records go
 * nowhere, as traffic does (server.ts, logsConfigured), but the catalog still
 * checks each one before its action, so a record it refuses stops the action
 * the same everywhere.
 */
export function operatorTrailFor(
  main: { readonly actorReader: ActorReader },
  log: LogWriter | undefined,
): OperatorTrail {
  const write = log ?? createLogWriter({ routes: new Set(), store: { append: () => undefined } });
  return createOperatorTrail({ actors: main.actorReader, write });
}
