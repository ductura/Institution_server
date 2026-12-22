// The exercise rubric port by the reference of a work: SQL gets the work's own id,
// never the label from the request. The published assessment is covered over a real
// database in tests/db/shown-work-teacher.integration.test.ts; an exercise never
// hides its names, so its port is covered here. All values are invented.
import { describe, expect, it } from "vitest";

import type { WithActor } from "../index.ts";

import { withRefs } from "../../../test-support/work-ref/index.ts";
import { createExerciseRubricPublication } from "./publication.ts";

const LABEL = "00000000-0000-4000-8000-00000000a001";
const WORK = "izmisljena-vjezba";
const PUBLISHED = {
  version: 0,
  levels: [],
  feedback: "Izmišljena povratna informacija.",
  published: new Date("2026-12-10T09:15:00.123Z"),
};

function over(rows: readonly object[]) {
  const calls: { sql: string; values: readonly unknown[] }[] = [];
  const withActor = (async (_token, run) =>
    run({
      query: async (sql: string, values: readonly unknown[] = []) => {
        calls.push({ sql, values });
        return { rows, rowCount: rows.length };
      },
    } as never)) as WithActor;
  return {
    port: createExerciseRubricPublication(withRefs(withActor, { [LABEL]: WORK })),
    calls,
  };
}

describe("createExerciseRubricPublication", () => {
  it("reads the definition of the work the label names", async () => {
    const { port, calls } = over([{ version: 0, criteria: [] }]);
    expect(await port.definition("t", LABEL)).toEqual({
      kind: "ok",
      value: { version: 0, criteria: [] },
    });
    expect(calls.map(({ values }) => values)).toEqual([[WORK]]);
  });

  it("reads the publication of the work the label names", async () => {
    const { port, calls } = over([]);
    expect(await port.read("t", LABEL)).toEqual({ kind: "ok", value: { publication: null } });
    expect(calls.map(({ values }) => values)).toEqual([[WORK]]);
  });

  it("publishes on the work the label names", async () => {
    const { port, calls } = over([PUBLISHED]);
    const input = { rubricVersion: 0, selectedLevels: [], feedback: PUBLISHED.feedback };
    expect((await port.publish("t", LABEL, input)).kind).toBe("ok");
    expect(calls.map(({ values }) => values)).toEqual([[WORK, 0, "[]", PUBLISHED.feedback]]);
  });
});
