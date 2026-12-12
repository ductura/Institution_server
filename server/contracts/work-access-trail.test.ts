// NF-A-TRAG-PRISTUPA-SRV: the administrator's trail of the openings of works
// (institution.work-access.get): the parts the schema must hold beyond "every
// vector matches its schema". PRODUCT §3, §5 rules 1-4, D-274 MQ10, C-23.
// Every name, work and course is invented.
import { Value } from "@sinclair/typebox/value";
import { describe, expect, it } from "vitest";

import { institutionWorkAccessGet, ROUTES } from "./index.ts";

const BODY = institutionWorkAccessGet.responses[0]!.body!;
const QUERY = institutionWorkAccessGet.request.query!;
const entry = {
  id: "00000000-0000-4000-8000-0000000e0001",
  at: "2026-12-01T10:05:00.000Z",
  readerRole: "teacher",
  surface: "replay",
  reader: {
    id: "00000000-0000-4000-8000-000000000101",
    name: { givenName: "Vesna", familyName: "Nastavnić" },
  },
  work: {
    documentId: "doc-ana-z1",
    assignmentTitle: "Izmišljeni esej",
    owner: { givenName: "Ana", familyName: "Studentić" },
  },
  course: {
    id: "00000000-0000-4000-8000-0000000000c1",
    name: "Izmišljeni kolegij",
    academicYear: "2026/2027",
  },
};
const page = (entries: unknown[], extra: Record<string, unknown> = {}) => ({
  entries,
  page: 1,
  pageSize: 50,
  nextPage: null,
  ...extra,
});

describe("institution.work-access.get", () => {
  it("is the administrator's, read only, and mounted in the contract list", () => {
    expect(ROUTES.filter((route) => route.id === "institution.work-access.get")).toHaveLength(1);
    expect(institutionWorkAccessGet).toMatchObject({
      method: "GET",
      path: "/api/v1/institution/work-access",
      access: "institution_admin",
    });
    expect(institutionWorkAccessGet.errors.map((e) => e.status)).toEqual([401, 403, 404, 422, 503]);
  });

  it("holds who opened which work and when", () => {
    expect(Value.Check(BODY, page([entry]))).toBe(true);
    expect(Value.Check(BODY, page([{ ...entry, readerRole: "peer_reviewer", reader: null }]))).toBe(
      true,
    );
  });

  it.each([
    ["a total", { total: 1 }],
    ["a count of visits", { visits: 1 }],
  ])("has no room for %s", (_, extra) => {
    expect(Value.Check(BODY, page([entry], extra))).toBe(false);
  });

  it.each([
    ["a duration", { duration: 60 }],
    ["the text of the work", { text: "Prvi odlomak." }],
    ["a mark about a person", { suspicion: "high" }],
  ])("an entry has no room for %s", (_, extra) => {
    expect(Value.Check(BODY, page([{ ...entry, ...extra }]))).toBe(false);
  });

  it("refuses an opening off the minute, a next page of 1 and more than 50 rows", () => {
    expect(Value.Check(BODY, page([{ ...entry, at: "2026-12-01T10:05:30.000Z" }]))).toBe(false);
    expect(Value.Check(BODY, page([], { nextPage: 1 }))).toBe(false);
    expect(Value.Check(BODY, page(Array.from({ length: 51 }, () => entry)))).toBe(false);
  });

  it("takes only the five parameters, each in its own shape", () => {
    expect(Value.Check(QUERY, {})).toBe(true);
    expect(
      Value.Check(QUERY, {
        documentId: "doc-ana-z1",
        personId: "00000000-0000-4000-8000-000000000101",
        since: "2026-12-01T00:00:00.000Z",
        until: "2026-12-08T00:00:00.000Z",
        page: "2",
      }),
    ).toBe(true);
    for (const bad of [
      { sort: "reader" },
      { personId: "00000000-0000-4000-8000-0000000000AB" },
      { since: "2026-12-01" },
      { page: "0" },
      { page: "100000" },
      { documentId: "" },
    ]) {
      expect(Value.Check(QUERY, bad)).toBe(false);
    }
  });
});
