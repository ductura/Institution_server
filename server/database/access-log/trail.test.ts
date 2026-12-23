import { describe, expect, it } from "vitest";

import type { ActorTransaction, WithActor } from "../index.ts";

import { withRefs } from "../../../test-support/work-ref/index.ts";
import { createWorkAccessTrail, WORK_ACCESS_TRAIL_SQL, workAccessTrailRowOf } from "./trail.ts";

// NF-A-TRAG-PRISTUPA-SRV: the reader of the administrator's trail of
// openings and the shape of its answer. Every name, work and course is invented.
const K1 = "00000000-0000-4000-8000-0000000000c1";
const VESNA = "00000000-0000-4000-8000-000000000101";
const ADMIN = "00000000-0000-4000-8000-000000000103";
const FAK_A = "00000000-0000-4000-8000-00000000000a";
const ID = (n: number) => `00000000-0000-4000-8000-0000000e${String(n).padStart(4, "0")}`;

const row = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
  entryId: ID(1),
  openedAt: new Date("2026-12-01T10:05:00.000Z"),
  surface: "replay",
  readerRole: "teacher",
  readerId: VESNA,
  readerGivenName: "Vesna",
  readerFamilyName: "Nastavnić",
  documentId: "doc-ana-z1",
  assignmentTitle: "Izmišljeni esej",
  ownerGivenName: "Ana",
  ownerFamilyName: "Studentić",
  courseId: K1,
  courseName: "Izmišljeni kolegij",
  academicYear: "2026/2027",
  ...overrides,
});

const FILTER = {
  documentId: null,
  personId: null,
  since: null,
  until: null,
  offset: 0,
  limit: 2,
};

const LABEL = "00000000-0000-4000-8000-0000000000f1";

/** `labels` maps the label of a work to its real id, for a caller who is shown labels. */
function stub(
  rows: readonly Record<string, unknown>[] | Error,
  viewer: unknown[] = [],
  labels: Readonly<Record<string, string>> = {},
) {
  const calls: { text: string; values: readonly unknown[] | undefined }[] = [];
  const withActor: WithActor = (_token, run) =>
    run({
      query: async (text: string, values?: readonly unknown[]) => {
        calls.push({ text, values });
        if (text.includes("app.current_actor()")) {
          return { rows: viewer.length > 0 ? viewer : [{ userId: ADMIN, institutionId: FAK_A }] };
        }
        if (rows instanceof Error) throw rows;
        return { rows };
      },
    } as unknown as ActorTransaction);
  return { trail: createWorkAccessTrail(withRefs(withActor, labels)), calls };
}

describe("a row of the trail", () => {
  it("names who opened which work and when", () => {
    expect(workAccessTrailRowOf(row())).toEqual({
      id: ID(1),
      at: "2026-12-01T10:05:00.000Z",
      readerRole: "teacher",
      surface: "replay",
      reader: { id: VESNA, name: { givenName: "Vesna", familyName: "Nastavnić" } },
      work: {
        documentId: "doc-ana-z1",
        assignmentTitle: "Izmišljeni esej",
        owner: { givenName: "Ana", familyName: "Studentić" },
      },
      course: { id: K1, name: "Izmišljeni kolegij", academicYear: "2026/2027" },
    });
  });

  it("keeps a peer reviewer anonymous and refuses a row that names one", () => {
    const peer = { readerRole: "peer_reviewer", readerId: null };
    const unnamed = { readerGivenName: null, readerFamilyName: null };
    expect(workAccessTrailRowOf(row({ ...peer, ...unnamed }))?.reader).toBeNull();
    expect(workAccessTrailRowOf(row(peer))).toBeUndefined();
    expect(workAccessTrailRowOf(row({ ...unnamed, readerRole: "peer_reviewer" }))).toBeUndefined();
  });

  it("reads a role or surface it does not know as unknown, without the reader", () => {
    const entry = workAccessTrailRowOf(row({ readerRole: "dean", surface: "hologram" }));
    expect(entry).toMatchObject({ readerRole: "unknown", surface: "unknown", reader: null });
  });

  it("keeps a reader and an owner without a name, and a work without a title", () => {
    const entry = workAccessTrailRowOf(
      row({
        readerGivenName: null,
        readerFamilyName: null,
        ownerGivenName: null,
        ownerFamilyName: null,
        assignmentTitle: null,
      }),
    );
    expect(entry).toMatchObject({
      reader: { id: VESNA, name: null },
      work: { owner: null, assignmentTitle: null },
    });
  });

  it.each([
    ["half a name", { readerFamilyName: null }],
    ["half an owner", { ownerGivenName: null }],
    ["an opening off the minute", { openedAt: new Date("2026-12-01T10:05:01.000Z") }],
    ["an invalid time", { openedAt: new Date(Number.NaN) }],
    ["a time as text", { openedAt: "2026-12-01T10:05:00.000Z" }],
    ["an uppercase id", { entryId: "00000000-0000-4000-8000-0000000E0001" }],
    ["a staff reader without id", { readerId: null }],
    ["an empty work id", { documentId: "" }],
    ["a course without name", { courseName: "" }],
    ["a broken year", { academicYear: "2026-2027" }],
    ["an empty role", { readerRole: "" }],
  ])("refuses %s", (_, change) => {
    expect(workAccessTrailRowOf(row(change))).toBeUndefined();
  });
});

describe("the read", () => {
  it("asks one row more than a page and says only whether more exist", async () => {
    const { trail, calls } = stub([
      row({ entryId: ID(3) }),
      row({ entryId: ID(2) }),
      row({ entryId: ID(1) }),
    ]);
    const result = await trail.read("A".repeat(43), FILTER);
    expect(result).toMatchObject({
      status: "ok",
      more: true,
      viewer: { userId: ADMIN, institutionId: FAK_A },
    });
    expect(result.status === "ok" && result.entries.map((entry) => entry.id)).toEqual([
      ID(3),
      ID(2),
    ]);
    expect(calls[0]).toEqual({
      text: WORK_ACCESS_TRAIL_SQL,
      values: [null, null, null, null, 3, 0],
    });
    expect(WORK_ACCESS_TRAIL_SQL).not.toMatch(/count|sum\(|total/iu);
  });

  it("is not more on the last page", async () => {
    const { trail } = stub([row()]);
    expect(await trail.read("A".repeat(43), FILTER)).toMatchObject({ status: "ok", more: false });
  });

  it.each([
    ["ZD401", "unauthenticated"],
    ["ZD403", "forbidden"],
    ["ZD404", "not_found"],
    ["ZD422", "invalid"],
    ["57014", "unavailable"],
  ])("turns %s into %s", async (code, status) => {
    const { trail } = stub(Object.assign(new Error(code), { code }));
    expect(await trail.read("A".repeat(43), FILTER)).toEqual({ status });
  });

  it("is unavailable for one broken row, never a shorter page", async () => {
    const { trail } = stub([row(), row({ academicYear: "x" })]);
    expect(await trail.read("A".repeat(43), FILTER)).toEqual({ status: "unavailable" });
  });

  it("is unavailable without the session's account", async () => {
    const { trail } = stub([row()], [{ userId: null, institutionId: null }]);
    expect(await trail.read("A".repeat(43), FILTER)).toEqual({ status: "unavailable" });
  });

  it("writes the shown id of a work without its owner's name, and other works as they are", async () => {
    const { trail } = stub([row(), row({ entryId: ID(2), documentId: "doc-iva-z2" })], [], {
      [LABEL]: "doc-ana-z1",
    });
    const result = await trail.read("A".repeat(43), FILTER);
    expect(result.status === "ok" && result.entries.map((entry) => entry.work)).toEqual([
      { documentId: LABEL, assignmentTitle: "Izmišljeni esej", owner: null },
      {
        documentId: "doc-iva-z2",
        assignmentTitle: "Izmišljeni esej",
        owner: { givenName: "Ana", familyName: "Studentić" },
      },
    ]);
  });

  it("looks for the work that the shown id names", async () => {
    const { trail, calls } = stub([row()], [], { [LABEL]: "doc-ana-z1" });
    await trail.read("A".repeat(43), { ...FILTER, documentId: LABEL });
    expect(calls[0]?.values?.[0]).toBe("doc-ana-z1");
  });

  it.each([
    ["is told the shown id of the work", true, "nobody"],
    ["is not told about the work", false, "doc-ana-z1"],
  ])("the real id from a caller who %s asks for %s", async (_, taught, asked) => {
    const values: unknown[] = [];
    const answer = (sql: string, given: readonly unknown[] = []) => {
      if (sql.includes("resolve_work_ref(")) return [pair("nobody", String(given[0]))];
      if (sql.includes("shown_work_refs(")) return taught ? [pair("doc-ana-z1", LABEL)] : [];
      if (sql === WORK_ACCESS_TRAIL_SQL) values.push(given[0]);
      return sql.includes("app.current_actor()") ? [{ userId: ADMIN, institutionId: FAK_A }] : [];
    };
    const trail = createWorkAccessTrail((_token, run) =>
      run({
        query: async (sql: string, given?: readonly unknown[]) => ({ rows: answer(sql, given) }),
      } as unknown as ActorTransaction),
    );
    await trail.read("A".repeat(43), { ...FILTER, documentId: "doc-ana-z1" });
    expect(values).toEqual([asked]);
  });
});

const pair = (id: string, shownId: string) =>
  Object.fromEntries([
    ["id", id],
    ["shown_id", shownId],
  ]);
