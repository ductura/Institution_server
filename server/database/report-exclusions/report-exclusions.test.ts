// IZVJ-UKLONI-IZVOR-SRV: the port of the exclusions from the report over a fake
// withActor. Refusals are outcomes, a row of an unexpected shape is
// unavailable, a write is read back in the same transaction, and a written row
// that does not come back is unavailable, never an invented answer. All values
// are invented.
import { describe, expect, it } from "vitest";

import { withRefs } from "../../../test-support/work-ref/index.ts";
import type { ActorTransaction, WithActor } from "../index.ts";

import { createReportExclusions } from "./index.ts";

const TOKEN = "izmisljeni-token-nastavnika-00000000000001";
const DOC = "izmisljeni-rad-0001";
const ID = "00000000-0000-4000-8000-0000000000e1";
const BLOCK = "1b0c2d3e-4f50-4a61-8b72-0c1d2e3f4a51";
const ROW = {
  id: ID,
  target: "origin_segment",
  revision: "3",
  blockId: BLOCK,
  startAt: 0,
  endAt: 40,
  segmentRef: null,
  messageId: null,
  reason: "quotation",
  reasonText: "Citirani dio.",
  excludedByName: null,
  excludedByRole: "seminar_teacher",
  excludedAt: "2026-12-19T09:00:00Z",
  restoreText: null,
  restoredByName: null,
  restoredByRole: null,
  restoredAt: null,
};
const INPUT = {
  target: { kind: "origin_segment", revision: 3, blockId: BLOCK, start: 0, end: 40 },
  reason: "quotation",
  text: "Citirani dio.",
} as const;

function port(answer: (sql: string) => unknown) {
  const seen: string[] = [];
  const withActor = (async (_token, fn) => {
    const tx: ActorTransaction = {
      async query(text) {
        seen.push(text);
        const rows = answer(text);
        if (rows instanceof Error) throw rows;
        return { rows: rows as never[], rowCount: 0 };
      },
    };
    return fn(tx);
  }) as WithActor;
  return { port: createReportExclusions(withRefs(withActor)), seen };
}
const sqlError = (code: string) => Object.assign(new Error("izmisljena greska"), { code });

describe("list", () => {
  it("reads the record with the reader role and a null name", async () => {
    const { port: exclusions } = port(() => [ROW]);
    expect(await exclusions.list(TOKEN, DOC)).toEqual({
      status: "ok",
      exclusions: [
        {
          exclusionId: ID,
          target: INPUT.target,
          reason: "quotation",
          text: "Citirani dio.",
          excludedBy: { name: null, role: "seminar_teacher" },
          excludedAt: "2026-12-19T09:00:00.000Z",
          restoration: null,
        },
      ],
    });
  });

  it("maps every refusal to an outcome", async () => {
    for (const [code, status] of [
      ["ZD401", "unauthenticated"],
      ["ZD403", "not_found"],
      ["ZD422", "invalid"],
      ["ZD409", "conflict"],
      ["42501", "unavailable"],
    ] as const) {
      expect(await port(() => sqlError(code)).port.list(TOKEN, DOC)).toEqual({ status });
    }
  });

  it("is unavailable for a row of an unexpected shape", async () => {
    for (const bad of [
      { ...ROW, id: "nije-uuid" },
      { ...ROW, target: "source" },
      { ...ROW, reason: "plagiarism" },
      { ...ROW, reasonText: "" },
      { ...ROW, excludedByRole: "student" },
      { ...ROW, excludedByName: "" },
      { ...ROW, endAt: 0 },
      { ...ROW, revision: "-1" },
      { ...ROW, excludedAt: "nije datum" },
      { ...ROW, restoredAt: "2026-12-19T10:00:00Z", restoreText: null, restoredByRole: "teacher" },
      { ...ROW, target: "assistant_match", messageId: "nije-uuid", segmentRef: "blok-1" },
    ]) {
      expect(await port(() => [bad]).port.list(TOKEN, DOC), JSON.stringify(bad)).toEqual({
        status: "unavailable",
      });
    }
  });
});

describe("exclude and restore", () => {
  it("reads the written exclusion back in the same transaction", async () => {
    const { port: exclusions, seen } = port((sql) =>
      sql.includes("exclude_from_report") ? [{ id: ID }] : [ROW],
    );
    expect(await exclusions.exclude(TOKEN, DOC, INPUT)).toMatchObject({
      status: "ok",
      exclusion: { exclusionId: ID, restoration: null },
    });
    expect(seen).toHaveLength(2);
    expect(seen[1]).toContain("app.report_exclusions(");
  });

  it("is unavailable when the written row does not come back", async () => {
    const { port: exclusions } = port((sql) =>
      sql.includes("exclude_from_report") ? [{ id: ID }] : [],
    );
    expect(await exclusions.exclude(TOKEN, DOC, INPUT)).toEqual({ status: "unavailable" });
  });

  it("restores and returns the restoration; a refusal is an outcome", async () => {
    const restored = {
      ...ROW,
      restoreText: "Vraćam.",
      restoredByName: "Vesna Nastavnica",
      restoredByRole: "teacher",
      restoredAt: "2026-12-19T10:00:00Z",
    };
    const { port: exclusions } = port((sql) =>
      sql.includes("restore_to_report") ? [{ restoredAt: "2026-12-19T10:00:00Z" }] : [restored],
    );
    expect(await exclusions.restore(TOKEN, DOC, ID, "Vraćam.")).toMatchObject({
      status: "ok",
      exclusion: {
        restoration: {
          text: "Vraćam.",
          restoredBy: { name: "Vesna Nastavnica", role: "teacher" },
          restoredAt: "2026-12-19T10:00:00.000Z",
        },
      },
    });
    expect(await port(() => sqlError("ZD409")).port.restore(TOKEN, DOC, ID, "Vraćam.")).toEqual({
      status: "conflict",
    });
  });
});
