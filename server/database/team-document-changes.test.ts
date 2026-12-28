// IP-6 (attack plan Ductus#2103): the rows of app.team_document_changes_since
// are checked before they leave server/database. A list with a gap, with two
// states of the document or with a change nobody is named for is unavailable,
// never a shorter list. Every identifier, hash and name below is invented.
import { describe, expect, it } from "vitest";

import { withRefs } from "../../test-support/work-ref/index.ts";
import { sessionTeamDocumentChanges, teamDocumentChangesResult } from "./team-document-changes.ts";
import type { ActorTransaction, WithActor } from "./with-actor.ts";

const TOKEN = "izmisljeni-token-tima-00000000000000000001";
const INSTITUTION = "11111111-1111-4111-8111-111111111111";
const DOC = "dokument-izmisljeni-tim-1";
const hash = (revision: number) => revision.toString(16).padStart(64, "0");

type Row = Record<string, unknown>;

const HEAD = {
  outcome: "found",
  institutionId: INSTITUTION,
  evidencePackageId: "paket-izmisljeni-1",
  headRevision: "5",
  headSegmentHash: hash(5),
  baseSegmentHash: hash(2),
};
const rowOf = (revision: number): Row => ({
  ...HEAD,
  revision: String(revision),
  segmentHash: hash(revision),
  payloadBytes: 100 + revision,
  givenName: revision % 2 === 1 ? "Ana" : "Ivo",
  familyName: "Izmišljeno",
});
const ROWS = [rowOf(3), rowOf(4), rowOf(5)];
const ASKED = { documentId: DOC, fromRevision: 2, limit: 256 };
const EMPTY: Row = {
  ...HEAD,
  baseSegmentHash: hash(5),
  revision: null,
  segmentHash: null,
  payloadBytes: null,
  givenName: null,
  familyName: null,
};
const MALFORMED = { status: "unavailable", reason: "changes_malformed" };

/** The rows with `patch` on the row at `index`. */
const patched = (index: number, patch: Row) =>
  ROWS.map((row, at) => (at === index ? { ...row, ...patch } : row));

/** The database answers snake_case keys; the rows here are written in camelCase (naming-convention). */
const stored = (rows: readonly Row[]): Row[] =>
  rows.map((row) =>
    Object.fromEntries(
      Object.entries(row).map(([key, value]) => [
        key.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`),
        value,
      ]),
    ),
  );
const resultOf = (rows: readonly Row[], asked: typeof ASKED) =>
  teamDocumentChangesResult(stored(rows), asked);

describe("teamDocumentChangesResult", () => {
  it("names the change, its size and its sender, in the order of the record", () => {
    expect(resultOf(ROWS, ASKED)).toEqual({
      status: "found",
      institutionId: INSTITUTION,
      evidencePackageId: "paket-izmisljeni-1",
      documentId: DOC,
      headRevision: 5,
      headSegmentHash: hash(5),
      baseSegmentHash: hash(2),
      changes: [
        {
          revision: 3,
          segmentHash: hash(3),
          payloadBytes: 103,
          author: { givenName: "Ana", familyName: "Izmišljeno" },
        },
        {
          revision: 4,
          segmentHash: hash(4),
          payloadBytes: 104,
          author: { givenName: "Ivo", familyName: "Izmišljeno" },
        },
        {
          revision: 5,
          segmentHash: hash(5),
          payloadBytes: 105,
          author: { givenName: "Ana", familyName: "Izmišljeno" },
        },
      ],
    });
  });

  it("is an empty list at the head, and for a document without a change", () => {
    expect(resultOf([EMPTY], { ...ASKED, fromRevision: 5 })).toMatchObject({
      status: "found",
      headRevision: 5,
      baseSegmentHash: hash(5),
      changes: [],
    });
    const none = { ...EMPTY, headRevision: 0, headSegmentHash: null, baseSegmentHash: null };
    expect(resultOf([none], { ...ASKED, fromRevision: 0 })).toMatchObject({
      status: "found",
      headRevision: 0,
      headSegmentHash: null,
      changes: [],
    });
  });

  it("holds exactly the limit when the record has more", () => {
    const asked = { ...ASKED, limit: 2 };
    expect(resultOf(ROWS.slice(0, 2), asked)).toMatchObject({ headRevision: 5 });
    expect(resultOf(ROWS, asked)).toEqual(MALFORMED);
    expect(resultOf(ROWS.slice(0, 1), asked)).toEqual(MALFORMED);
  });

  it("keeps the outcomes without a list apart", () => {
    expect(resultOf([{ outcome: "not_found" }], ASKED)).toEqual({
      status: "not_found",
    });
    expect(resultOf([{ outcome: "ahead" }], ASKED)).toEqual({ status: "ahead" });
    expect(resultOf([{ outcome: "unavailable" }], ASKED)).toEqual({
      status: "unavailable",
      reason: "changes_unavailable",
    });
  });

  it.each<[string, Row[]]>([
    ["no row", []],
    ["two rows without a list", [{ outcome: "not_found" }, { outcome: "not_found" }]],
    ["an unknown outcome", [{ outcome: "teacher" }]],
    ["a change that is missing", [rowOf(3), rowOf(5)]],
    ["a change given twice", [rowOf(3), rowOf(3), rowOf(4)]],
    ["the changes in another order", [rowOf(4), rowOf(3), rowOf(5)]],
    ["a change without a name", patched(1, { givenName: null })],
    ["a change with an empty name", patched(1, { familyName: "" })],
    ["a change without a size", patched(1, { payloadBytes: null })],
    ["a change of no bytes", patched(1, { payloadBytes: 0 })],
    ["an uppercase hash", patched(1, { segmentHash: "A".repeat(64) })],
    ["another head in one row", patched(1, { headRevision: "6" })],
    ["another predecessor in one row", patched(1, { baseSegmentHash: hash(1) })],
    ["another institution in one row", patched(1, { institutionId: DOC })],
    ["a last change that is not the head", patched(2, { segmentHash: hash(9) })],
    ["a package id with a slash", ROWS.map((row) => ({ ...row, evidencePackageId: "../p" }))],
    ["an institution that is no UUID", ROWS.map((row) => ({ ...row, institutionId: "u-1" }))],
    ["a head before the revision", [{ ...EMPTY, headRevision: "1" }]],
    ["no head segment", ROWS.map((row) => ({ ...row, headSegmentHash: null }))],
    ["no predecessor", ROWS.map((row) => ({ ...row, baseSegmentHash: null }))],
    ["an empty list before the head", [{ ...EMPTY, baseSegmentHash: hash(2) }]],
  ])("%s is unavailable, never a shorter list", (_, rows) => {
    expect(resultOf(rows, ASKED)).toEqual(MALFORMED);
  });

  it("refuses a predecessor of the beginning and another mark at the head", () => {
    expect(resultOf([1, 2, 3, 4, 5].map(rowOf), { ...ASKED, fromRevision: 0 })).toEqual(MALFORMED);
    expect(
      resultOf([{ ...EMPTY, baseSegmentHash: hash(4) }], {
        ...ASKED,
        fromRevision: 5,
      }),
    ).toEqual(MALFORMED);
  });
});

function readerWith(answer: () => Row[] | Error) {
  const seen: { text: string; values: readonly unknown[] | undefined; token: unknown }[] = [];
  const withActor = (async (token, fn) => {
    const tx: ActorTransaction = {
      async query(text, values) {
        seen.push({ text, values, token });
        const rows = answer();
        if (rows instanceof Error) throw rows;
        return { rows: stored(rows) as never[], rowCount: rows.length };
      },
    };
    return fn(tx);
  }) as WithActor;
  return { reader: sessionTeamDocumentChanges(withRefs(withActor), TOKEN), seen };
}

describe("sessionTeamDocumentChanges", () => {
  it("asks once, with the session and only what was asked for", async () => {
    const { reader, seen } = readerWith(() => ROWS);
    expect(await reader.readChanges(DOC, 2, 256)).toMatchObject({ status: "found" });
    expect(seen).toEqual([
      {
        text: expect.stringContaining("app.team_document_changes_since($1, $2::bigint"),
        values: [DOC, 2, 256],
        token: TOKEN,
      },
    ]);
  });

  it("answers a session that is not open apart, and rethrows any other fault", async () => {
    const closed = Object.assign(new Error("izmisljena greska"), { code: "ZD401" });
    expect(await readerWith(() => closed).reader.readChanges(DOC, 2, 256)).toEqual({
      status: "unauthenticated",
    });
    const fault = new Error("izmisljeni kvar");
    await expect(readerWith(() => fault).reader.readChanges(DOC, 2, 256)).rejects.toBe(fault);
  });
});
