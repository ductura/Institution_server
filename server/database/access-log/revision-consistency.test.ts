import { expect, it } from "vitest";

import { compareWorkRecords } from "./revision-consistency.ts";

const work = { institutionId: "i", documentId: "d", assignmentId: "a" };
const opening = { ...work, ownerId: "holder" };
const request = { ...work, revision: 1, contentHash: "a".repeat(64) };
const head = { ...work, principalId: "holder", revision: 2, contentHash: "b".repeat(64) };
const records = {
  head,
  revisions: [{ ...request, revision: 0, contentHash: "0".repeat(64) }, request, head],
  requests: [request],
};
const complete = { kind: "complete", records } as const;

it("links the work and verifies the exact requested version without inferring which revision was read", () => {
  expect(compareWorkRecords(opening, complete)).toEqual({
    scope: "same_work",
    openedRevision: "unprovable",
    references: "matched",
  });
  expect(compareWorkRecords(null, complete)).toEqual({
    scope: "unprovable",
    openedRevision: "unprovable",
    references: "matched",
  });
});

it.each([
  { ownerId: "previous" },
  { assignmentId: "prior" },
  { documentId: "other" },
  { institutionId: "other" },
])("does not judge historical access from current scope %o", (patch) => {
  expect(compareWorkRecords({ ...opening, ...patch }, complete)).toEqual({
    scope: "unprovable",
    openedRevision: "unprovable",
    references: "matched",
  });
});

it.each(["partial", "erased", "unavailable"] as const)("leaves %s history undetermined", (kind) => {
  expect(compareWorkRecords(opening, { kind })).toEqual({
    scope: "unprovable",
    openedRevision: "unprovable",
    references: "unprovable",
  });
});

it("never substitutes a record from another institution even if the revision and hash match", () => {
  const revisions = [{ ...request, institutionId: "other" }, head];
  expect(
    compareWorkRecords(opening, { kind: "complete", records: { ...records, revisions } })
      .references,
  ).toBe("unprovable");
});

it.each([
  { revisions: records.revisions.slice(1, 2) },
  { requests: [records.revisions[0]!] },
  { requests: [{ ...request, revision: 1.5 }] },
  { revisions: [records.revisions[0]!, head] },
  { revisions: [...records.revisions, request] },
  { requests: [{ ...request, contentHash: head.contentHash }] },
  { head: { ...head, contentHash: request.contentHash } },
])("reports a system fault only on conflicting explicit references %#", (patch) => {
  expect(
    compareWorkRecords(opening, { kind: "complete", records: { ...records, ...patch } }),
  ).toEqual({
    scope: "same_work",
    openedRevision: "unprovable",
    references: "system_fault",
  });
});

it("accepts a work with revision zero and no submission or opening", () => {
  const initial = { ...head, revision: 0 };
  expect(
    compareWorkRecords(null, {
      kind: "complete",
      records: {
        head: initial,
        revisions: [initial],
        requests: [],
      },
    }),
  ).toEqual({ scope: "unprovable", openedRevision: "unprovable", references: "matched" });
});
