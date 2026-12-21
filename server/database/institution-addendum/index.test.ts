// The open proposals of every institution (ARH-D3) as the store reads them
// from the legal database's RPC, over a fake query: the shape, the refusal of
// a malformed row and of a failed query. All values and texts are invented.
import { describe, expect, it } from "vitest";

import { createInstitutionAddendumStore } from "./index.ts";

const INSTITUTION = "00000000-0000-4000-8000-00000000d3a1";
const CALLER = "00000000-0000-4000-8000-00000000d3a2";
const CONTENT = "Dodatak uvjetima za probu.";
// The database answers snake_case keys; built from pairs (naming-convention).
const ROW: Record<string, unknown> = Object.fromEntries([
  ["id", "41"],
  ["institution_id", INSTITUTION],
  ["language", "hr"],
  ["version", 2],
  ["content", CONTENT],
  ["content_sha256", Buffer.alloc(32, 0xab)],
  ["proposed_at", new Date("2026-12-01T09:00:00.000Z")],
  ["effective_at", new Date("2027-01-01T00:00:00.000Z")],
  ["own_proposal", true],
]);

const read = (rows: Record<string, unknown>[]) =>
  createInstitutionAddendumStore(async () => ({ rows })).openProposals(CALLER);

describe("openProposals", () => {
  it("maps each row and gives the caller, but no institution", async () => {
    const calls: [string, unknown[]][] = [];
    const store = createInstitutionAddendumStore(async (text, values) => {
      calls.push([text, values]);
      return { rows: [ROW] };
    });
    expect(await store.openProposals(CALLER)).toEqual({
      status: "ok",
      proposals: [
        {
          id: "41",
          institutionId: INSTITUTION,
          language: "hr",
          version: 2,
          content: CONTENT,
          contentSha256: "ab".repeat(32),
          proposedAt: "2026-12-01T09:00:00.000Z",
          effectiveAt: "2027-01-01T00:00:00.000Z",
          ownProposal: true,
        },
      ],
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]![0]).toContain("legal.open_institution_addendum_proposals($1::uuid)");
    expect(calls[0]![1]).toEqual([CALLER]);
  });

  it("no open proposal is an empty list", async () => {
    expect(await read([])).toEqual({ status: "ok", proposals: [] });
  });

  it.each([
    ["id", "0"],
    ["institution_id", null],
    ["language", "de"],
    ["version", 0],
    ["content", null],
    ["content_sha256", Buffer.alloc(31)],
    ["proposed_at", new Date(Number.NaN)],
    ["effective_at", null],
    ["own_proposal", null],
  ])("a malformed %s makes the whole answer unavailable", async (column, value) => {
    expect(await read([ROW, { ...ROW, [column]: value }])).toEqual({ status: "unavailable" });
  });

  it("a failed query is unavailable", async () => {
    const store = createInstitutionAddendumStore(() => Promise.reject(new Error("izmisljena")));
    expect(await store.openProposals(CALLER)).toEqual({ status: "unavailable" });
  });
});

describe("decide", () => {
  const decide = (error: Error) =>
    createInstitutionAddendumStore(() => Promise.reject(error)).decide(
      "41",
      CALLER,
      "operator",
      true,
    );

  it("the author's own proposal is its own refusal, not an outage or a missing one", async () => {
    const own = Object.assign(new Error("izmisljena"), { code: "ZD403" });
    expect(await decide(own)).toEqual({ status: "own_proposal" });
    const missing = Object.assign(new Error("izmisljena"), { code: "P0002" });
    expect(await decide(missing)).toEqual({ status: "not_found" });
  });
});
