import { expect, it, vi } from "vitest";

import { createUnknownPrintVersionsCount } from "../../database/index.ts";

import { createPrintVersionCheckWorker } from "./index.ts";

const NOW = new Date("2027-01-10T05:30:00.000Z");

function worker(answer: () => object[]) {
  const query = vi.fn(async (_sql: string, _values: unknown[]) => ({ rows: answer() }));
  const log = vi.fn();
  const check = createPrintVersionCheckWorker({
    countUnknown: createUnknownPrintVersionsCount({ query } as never),
    log,
    now: () => NOW,
  });
  const events = () => log.mock.calls.map(([level, event]) => `${level} ${event}`);
  return { check, query, log, events };
}

it("reports the submissions without a known version of the seven days before midnight", async () => {
  const { check, query, log } = worker(() => [{ count: 1 }]);
  await check.runPass();
  expect(query.mock.calls).toEqual([
    [
      expect.stringContaining("app.worker_unknown_print_versions("),
      ["2027-01-03T00:00:00.000Z", "2027-01-10T00:00:00.000Z"],
    ],
  ]);
  expect(log.mock.calls[0]).toEqual([
    "error",
    "worker.print_version_check.alarm",
    { count: 1, days: 7 },
  ]);
});

it("raises no alarm without one, and asks once a day", async () => {
  const { check, query, events } = worker(() => [{ count: 0 }]);
  await check.runPass();
  await check.runPass();
  expect(query).toHaveBeenCalledTimes(1);
  expect(events()).toEqual(["info worker.print_version_check.run"]);
});

it.each([
  ["no row", () => []],
  ["no number", () => [{ count: null }]],
  [
    "a failing read",
    () => {
      throw new Error("secret detail");
    },
  ],
])("counts %s as a failed night and tries again", async (_name, answer) => {
  const { check, query, log, events } = worker(answer);
  await check.runPass();
  await check.runPass();
  expect(query).toHaveBeenCalledTimes(2);
  expect(events()).toEqual(Array(2).fill("warn worker.print_version_check.failed"));
  expect(JSON.stringify(log.mock.calls)).not.toContain("secret detail");
});
