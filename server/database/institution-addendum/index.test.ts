// The open proposals of every institution (ARH-D3) as the store reads them
// from the legal database's RPC, over a fake query: the shape, the limit,
// a malformed row told apart from the rest and the refusal of a failed query; the
// same for the stored versions of one institution, and what the institutions
// are called (main database). All values and texts are invented.
import { describe, expect, it } from "vitest";

import { createAddendumInstitutionLabels, createInstitutionAddendumStore } from "./index.ts";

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
  createInstitutionAddendumStore(async () => ({ rows })).openProposals(CALLER, 2);

describe("openProposals", () => {
  it("maps each row and gives the caller, but no institution", async () => {
    const calls: [string, unknown[]][] = [];
    const store = createInstitutionAddendumStore(async (text, values) => {
      calls.push([text, values]);
      return { rows: [ROW] };
    });
    expect(await store.openProposals(CALLER, 2)).toEqual({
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
      unreadable: [],
      truncated: false,
      skipped: 0,
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]![0]).toContain(
      "legal.open_institution_addendum_proposals($1::uuid, $2::integer)",
    );
    expect(calls[0]![1]).toEqual([CALLER, 3]);
  });

  it("no open proposal is an empty list", async () => {
    expect(await read([])).toEqual({
      status: "ok",
      proposals: [],
      unreadable: [],
      truncated: false,
      skipped: 0,
    });
  });

  it.each([
    ["institution_id", null],
    ["institution_id", "nije-uuid"],
    ["language", "de"],
    ["version", 0],
    ["content", null],
    ["content_sha256", Buffer.alloc(31)],
    ["proposed_at", new Date(Number.NaN)],
    ["effective_at", null],
    ["effective_at", new Date("+010000-01-01T00:00:00.000Z")],
    ["own_proposal", null],
  ])("a malformed %s is unreadable, with its id, and the rest stays", async (column, value) => {
    expect(await read([{ ...ROW, id: "40", [column]: value }, ROW])).toMatchObject({
      status: "ok",
      proposals: [{ id: "41" }],
      unreadable: [
        {
          id: "40",
          institutionId: column === "institution_id" ? null : INSTITUTION,
          ownProposal: column === "own_proposal" ? null : true,
        },
      ],
      truncated: false,
      skipped: 0,
    });
  });

  it("a row without a usable id is only counted, the rest stays", async () => {
    expect(await read([{ ...ROW, id: "0" }, ROW])).toMatchObject({
      status: "ok",
      proposals: [{ id: "41" }],
      unreadable: [],
      skipped: 1,
    });
  });

  it("answers the limit and says there are more, by the one row read past it", async () => {
    const rows = ["41", "42", "43"].map((id) => ({ ...ROW, id }));
    expect(await read(rows.slice(0, 2))).toMatchObject({ truncated: false });
    expect(await read(rows)).toMatchObject({
      proposals: [{ id: "41" }, { id: "42" }],
      truncated: true,
      skipped: 0,
    });
  });

  it("a failed query is unavailable", async () => {
    const store = createInstitutionAddendumStore(() => Promise.reject(new Error("izmisljena")));
    expect(await store.openProposals(CALLER, 2)).toEqual({ status: "unavailable" });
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

describe("read", () => {
  it("leaves out and counts a stored version outside its class, the rest stays", async () => {
    const version = Object.fromEntries([
      ...["id", "language", "version", "content_sha256", "proposed_at", "effective_at"].map(
        (key) => [key, ROW[key]] as const,
      ),
      ["status", "proposed"],
      ["decided_by_kind", null],
      ["decided_at", null],
      ["in_force_at", null],
    ]);
    const far = {
      ...version,
      ...Object.fromEntries([["effective_at", new Date(253402300800000)]]),
    };
    const store = createInstitutionAddendumStore(async (text) => ({
      rows: text.includes("institution_addendum_versions") ? [far, version] : [],
    }));
    expect(await store.read(INSTITUTION)).toMatchObject({
      status: "ok",
      current: { hr: null, en: null },
      versions: [{ id: "41", effectiveAt: "2027-01-01T00:00:00.000Z" }],
      skipped: 1,
    });
  });
});

describe("createAddendumInstitutionLabels", () => {
  const OTHER = "00000000-0000-4000-8000-00000000d3a4";
  const TOKEN = "token-za-probu";
  const labels = (answer: () => Promise<Record<string, unknown>[]>) => {
    const calls: unknown[][] = [];
    const withActor = async (token: string, run: (tx: unknown) => Promise<unknown>) =>
      run({
        query: async (text: string, values: unknown[]) => {
          calls.push([token, text, values]);
          return { rows: await answer() };
        },
      });
    return { calls, reader: createAddendumInstitutionLabels(withActor as never) };
  };

  it("asks once per institution, as the caller, and keeps a missing name", async () => {
    const { calls, reader } = labels(async () => [
      { institutionId: INSTITUTION, slug: "fakultet-a", name: "Fakultet A" },
      { institutionId: OTHER, slug: "fakultet-b", name: null },
    ]);
    expect(await reader(TOKEN, [INSTITUTION, OTHER, INSTITUTION])).toEqual({
      status: "ok",
      labels: new Map([
        [INSTITUTION, { slug: "fakultet-a", name: "Fakultet A" }],
        [OTHER, { slug: "fakultet-b", name: null }],
      ]),
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]![0]).toBe(TOKEN);
    expect(calls[0]![1]).toContain("app.addendum_institution_labels($1::uuid[])");
    expect(calls[0]![2]).toEqual([[INSTITUTION, OTHER]]);
  });

  it("asks nothing for no institution", async () => {
    const { calls, reader } = labels(async () => []);
    expect(await reader(TOKEN, [])).toEqual({ status: "ok", labels: new Map() });
    expect(calls).toEqual([]);
  });

  it("maps the refusals and throws any other error", async () => {
    const failing = (code: string) =>
      labels(() => Promise.reject(Object.assign(new Error("izmisljena"), { code }))).reader(TOKEN, [
        INSTITUTION,
      ]);
    expect(await failing("ZD401")).toEqual({ status: "unauthenticated" });
    expect(await failing("ZD403")).toEqual({ status: "forbidden" });
    await expect(failing("57014")).rejects.toThrow("izmisljena");
  });

  it.each([
    ["institutionId", OTHER],
    ["slug", "Fakultet A"],
    ["name", ""],
    ["name", "a".repeat(201)],
    ["name", 1],
  ])("throws on a malformed %s", async (column, value) => {
    const row = { institutionId: INSTITUTION, slug: "fakultet-a", name: "Fakultet A" };
    const { reader } = labels(async () => [{ ...row, [column]: value }]);
    await expect(reader(TOKEN, [INSTITUTION])).rejects.toThrow("outside its class");
  });
});
