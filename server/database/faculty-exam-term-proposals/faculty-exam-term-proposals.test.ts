// The shape checks of the exam term proposal port (SRV-ROK-PRIJEDLOZI): what
// never reaches the database, and a listed row outside its shape is a throw.
// All values are invented.
import { describe, expect, it, vi } from "vitest";

import type { WithActor } from "../index.ts";

import {
  createFacultyExamTermProposals,
  examTermProposalOf,
  isExamTermProposalInput,
  type ExamTermProposalInput,
} from "./index.ts";

const TERM: ExamTermProposalInput = {
  name: "Zimski ispitni rok – pisani dio, 1. termin",
  startsOn: "2027-02-01",
  endsOn: "2027-02-05",
  kind: "regular",
  granularity: "written_window",
  parent: { name: "Zimski ispitni rok", startsOn: "2027-02-01" },
  scopeNote: null,
  sourceUrl: "https://fakultet.example.invalid/ispitni-rokovi",
  sourceSha256: "9e".repeat(32),
  fetchedAt: "2026-12-01T08:00:00.000Z",
};
/** A row as the database answers it, with its snake_case column names. */
const ROW: Record<string, unknown> = Object.fromEntries([
  ["proposal_id", "5a1e0c00-7b2d-4c3e-8f40-0000000e7501"],
  ["name", TERM.name],
  ["starts_on", TERM.startsOn],
  ["ends_on", TERM.endsOn],
  ["kind", TERM.kind],
  ["granularity", TERM.granularity],
  ["parent_name", "Zimski ispitni rok"],
  ["parent_starts_on", "2027-02-01"],
  ["scope_note", null],
  ["source_url", TERM.sourceUrl],
  ["source_sha256", TERM.sourceSha256],
  ["fetched_at", TERM.fetchedAt],
  ["tool", "alat-rok-skupljac/1"],
  ["loaded_at", "2026-12-01T09:00:00.000Z"],
]);
const withRow = (key: string, value: unknown) => ({ ...ROW, [key]: value });

describe("one term of a load", () => {
  it("accepts a window under its period and a period without one", () => {
    expect(isExamTermProposalInput(TERM)).toBe(true);
    expect(isExamTermProposalInput({ ...TERM, granularity: "period", parent: null })).toBe(true);
  });

  it.each<[string, Partial<ExamTermProposalInput>]>([
    ["a window without a period", { parent: null }],
    ["a period with a parent", { granularity: "period" }],
    ["a reversed interval", { endsOn: "2027-01-31" }],
    ["a day that does not exist", { endsOn: "2027-02-30" }],
    ["an upper-case hash", { sourceSha256: "9E".repeat(32) }],
    ["a short hash", { sourceSha256: "9e".repeat(31) }],
    ["a fetch time that is not an instant", { fetchedAt: "2026-12-01T25:00:00.000Z" }],
    ["a source over http", { sourceUrl: "http://fakultet.example.invalid/x" }],
    ["an empty note", { scopeNote: "" }],
  ])("refuses %s", (_what, change) => {
    expect(isExamTermProposalInput({ ...TERM, ...change })).toBe(false);
  });
});

describe("a listed row", () => {
  it("reads the period of a window and throws on a row outside its shape", () => {
    expect(examTermProposalOf(ROW)).toEqual({
      ...TERM,
      proposalId: ROW["proposal_id"],
      tool: ROW["tool"],
      loadedAt: ROW["loaded_at"],
    });
    expect(() => examTermProposalOf(withRow("parent_starts_on", null))).toThrow();
    expect(() => examTermProposalOf(withRow("tool", "alat rok"))).toThrow();
    expect(() => examTermProposalOf(withRow("proposal_id", "x"))).toThrow();
  });
});

describe("the store", () => {
  it("refuses invalid input without the database", async () => {
    const withActor = vi.fn() as unknown as WithActor;
    const store = createFacultyExamTermProposals(withActor);
    expect(await store.load("t", "alat rok", [TERM])).toEqual({ status: "invalid" });
    expect(await store.load("t", "alat/1", [])).toEqual({ status: "invalid" });
    expect(await store.load("t", "alat/1", Array(201).fill(TERM))).toEqual({ status: "invalid" });
    expect(withActor).not.toHaveBeenCalled();
  });

  it("asks the database about a malformed id as the nil UUID, so the role is checked first", async () => {
    const args: unknown[] = [];
    const withActor = (async (_token, run) =>
      run({
        query: async (_sql: string, values?: readonly unknown[]) => {
          args.push(values?.[0]);
          throw Object.assign(new Error("forbidden"), { code: "ZD403" });
        },
      } as never)) as WithActor;
    const store = createFacultyExamTermProposals(withActor);
    expect(await store.confirm("t", "ne-postoji")).toEqual({ status: "forbidden" });
    expect(await store.reject("t", "ne-postoji")).toEqual({ status: "forbidden" });
    const id = "0b5c1e2a-7d4f-4a3b-9c8d-1e2f3a4b5c6d";
    await store.confirm("t", id);
    expect(args).toEqual([
      "00000000-0000-0000-0000-000000000000",
      "00000000-0000-0000-0000-000000000000",
      id,
    ]);
  });
});
