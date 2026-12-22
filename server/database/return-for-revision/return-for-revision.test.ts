// The return of one work: SQL gets the work the reference names, and a missing
// session is "unauthorized" whether the reference or the RPC finds it out. The
// database itself is covered over PostgreSQL. All values are invented.
import { describe, expect, it } from "vitest";

import { withRefs } from "../../../test-support/work-ref/index.ts";
import type { WithActor } from "../index.ts";

import { createReturnForRevision } from "./index.ts";

const LABEL = "00000000-0000-4000-8000-00000000a001";
const WORK = "izmisljeni-rad";
const failing = (error: unknown) =>
  createReturnForRevision((async () => {
    throw error;
  }) as WithActor).returnWork("t", LABEL, "Izmišljeno.", undefined);

describe("createReturnForRevision", () => {
  it.each([undefined, "00000000-0000-4000-8000-00000000a002"])(
    "returns the work the label names (expected submission %s)",
    async (expected) => {
      const sent: unknown[] = [];
      const withActor = (async (_token, run) =>
        run({
          query: async (_sql: string, values: readonly unknown[] = []) => {
            sent.push(values[0]);
            return { rows: [{ outcome: "not_submitted" }], rowCount: 1 };
          },
        } as never)) as WithActor;
      const port = createReturnForRevision(withRefs(withActor, { [LABEL]: WORK }));
      expect(await port.returnWork("t", LABEL, "Izmišljeno.", undefined, expected)).toEqual({
        status: "not_submitted",
      });
      expect(sent).toEqual([WORK]);
    },
  );

  it("a missing session is unauthorized; any other error is passed on", async () => {
    await expect(failing(Object.assign(new Error("x"), { code: "ZD401" }))).resolves.toEqual({
      status: "unauthorized",
    });
    const other = Object.assign(new Error("x"), { code: "55P03" });
    await expect(failing(other)).rejects.toBe(other);
  });
});
