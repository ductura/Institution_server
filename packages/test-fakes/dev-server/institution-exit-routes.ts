// PRAVO-IZVOZ-USTANOVA (M10.6-P02) in the dev fake: the exit of an
// institution. The fake has no operator list, so an institution administrator
// stands in for the operator (as in ops-routes.ts), and no data to export: a
// run ends ready at once with an invented manifest hash. Exits live in
// memory. All values are invented.
import { randomUUID } from "node:crypto";

import type { Operations } from "../../contracts/index.ts";

import { isOperatorAccount } from "./state.ts";
import type { Handlers } from "./server.ts";

/** The one invented institution of the fake (as in ops-routes.ts). */
const FAKE_INSTITUTION = "00000000-0000-4000-8000-5e5500000001";
/** An invented SHA-256 of a manifest; the fake writes no package. */
const FAKE_MANIFEST_SHA256 = "5e".repeat(32);

type Exit = Operations["ops.institution-exits.post"]["success"]["body"]["exit"];

export const INSTITUTION_EXIT_HANDLERS: Handlers = {
  "ops.institution-exits.get": ({ state, account, header, query }) => {
    const site = header("sec-fetch-site");
    if (site !== undefined && site !== "same-origin") return { error: "forbidden" };
    if (account === null) return { error: "unauthenticated" };
    if (!isOperatorAccount(account)) return { error: "forbidden" };
    if (Object.keys(query).length > 0) return { error: "invalid_input" };
    const exits = [...state.institutionExits]
      .reverse()
      .slice(0, 100)
      .map((exit) => ({ ...exit }));
    return {
      status: 200,
      headers: { "cache-control": "no-store" },
      body: { exits, truncated: state.institutionExits.length > 100 },
    };
  },
  "ops.institution-exits.post": ({ state, account, body, now }) => {
    if (account === null) return { error: "unauthenticated" };
    if (!isOperatorAccount(account)) return { error: "forbidden" };
    if (body.institutionId !== FAKE_INSTITUTION) return { error: "not_found" };
    const open = state.institutionExits.some(
      (exit) =>
        exit.institutionId === body.institutionId &&
        (exit.state === "requested" || exit.state === "running"),
    );
    if (open) return { error: "conflict" };
    const exit: Exit = {
      exitId: randomUUID(),
      institutionId: body.institutionId,
      writtenRequestRef: body.writtenRequestRef,
      recipientLabel: body.recipientLabel,
      state: "requested",
      requestedBy: account.id,
      requestedAt: now.toISOString(),
      startedAt: null,
      finishedAt: null,
      manifestSha256: null,
      failureCode: null,
    };
    state.institutionExits.push(exit);
    return { status: 200, headers: { "cache-control": "no-store" }, body: { exit: { ...exit } } };
  },
  "ops.institution-exit-runs.post": ({ state, account, body, now }) => {
    if (account === null) return { error: "unauthenticated" };
    if (!isOperatorAccount(account)) return { error: "forbidden" };
    const at = state.institutionExits.findIndex((exit) => exit.exitId === body.exitId);
    if (at < 0) return { error: "not_found" };
    const exit = state.institutionExits[at]!;
    if (exit.state !== "requested" && exit.state !== "failed") return { error: "conflict" };
    const running: Exit = {
      ...exit,
      state: "running",
      startedAt: now.toISOString(),
      finishedAt: null,
      failureCode: null,
    };
    // The job of the fake: nothing to read, the exit is ready at once.
    state.institutionExits[at] = {
      ...running,
      state: "ready",
      finishedAt: now.toISOString(),
      manifestSha256: FAKE_MANIFEST_SHA256,
    };
    return { status: 202, headers: { "cache-control": "no-store" }, body: { exit: running } };
  },
};
