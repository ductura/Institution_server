// ARH-S9a: the notifications of returned work for a token nobody has, over the real
// createWithActor. The sign-in is checked inside institution.list_revision_notifications;
// joined with the returns, which the row security leaves empty for such a caller, a
// nested loop from the returns never ran the function and answered an empty list
// instead of "not signed in". The planner chooses by the statistics, so every join
// method is forced here.
import { randomBytes } from "node:crypto";

import pg from "pg";
import { afterAll, describe, expect, it } from "vitest";

import { createNotifications, createWithActor } from "../../server/database/index.ts";
import type { WithActor } from "../../server/database/index.ts";

import { requireLoopbackDatabaseUrl } from "./loopback-database-url.ts";

requireLoopbackDatabaseUrl(
  process.env.APP_DATABASE_URL ?? "",
  "The returned work test runs only against a loopback database (APP_DATABASE_URL).",
);
const app = new pg.Pool({ connectionString: process.env.APP_DATABASE_URL, max: 2 });
const withActor = createWithActor(app);
const METHODS = ["enable_nestloop", "enable_hashjoin", "enable_mergejoin"] as const;

/** The real withActor, with one join method left to the planner in the same transaction. */
const withOnly =
  (method: (typeof METHODS)[number]): WithActor =>
  (token, action) =>
    withActor(token, async (tx) => {
      for (const other of METHODS)
        await tx.query("SELECT set_config($1, $2, true)", [other, other === method ? "on" : "off"]);
      return action(tx);
    });

afterAll(() => app.end());

describe("the notifications of returned work without a session", () => {
  it.each(METHODS)("are refused under %s alone", async (method) => {
    const store = createNotifications(withOnly(method));
    await expect(
      store.listReturnedForRevision(randomBytes(32).toString("base64url"), null),
    ).rejects.toMatchObject({ code: "ZD401" });
  });
});
