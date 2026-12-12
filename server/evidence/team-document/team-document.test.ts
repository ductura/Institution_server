import { describe, expect, it } from "vitest";

import { attributeChain, teamDocumentRecord, type TeamDocumentRow } from "./team-document.ts";

// NF-S-TIM-DOK-SRV-2: the record of a team's shared document. Invented ids and names.
const DOC = "00000000-0000-4000-8000-00000000d301";
const ANA = "00000000-0000-4000-8000-0000000000e1";
const DORA = "00000000-0000-4000-8000-0000000000e2";
const minute = (m: number) => new Date(Date.UTC(2026, 11, 10, 9, m));

const row = (revision: number, author = ANA, overrides: Partial<TeamDocumentRow> = {}) => ({
  documentId: DOC,
  revision: String(revision),
  authorId: author,
  givenName: author === ANA ? "Ana" : "Dora",
  familyName: author === ANA ? "Horvat" : "Babić",
  acceptedMinute: minute(revision),
  ...overrides,
});

describe("teamDocumentRecord", () => {
  it("is none without a row: no member has opened the document", () => {
    expect(teamDocumentRecord([])).toEqual({ state: "none" });
  });

  it("is ready with no change for a document opened without a segment, so its id is there", () => {
    expect(
      teamDocumentRecord([
        {
          documentId: DOC,
          revision: null,
          authorId: null,
          givenName: null,
          familyName: null,
          acceptedMinute: null,
        },
      ]),
    ).toEqual({ state: "ready", documentId: DOC, changes: [], notice: "not_authorship_evidence" });
  });

  it("lists every change in chain order with its author, its minute and the notice", () => {
    expect(teamDocumentRecord([row(2, DORA), row(1), row(3)])).toEqual({
      state: "ready",
      documentId: DOC,
      changes: [
        {
          revision: 1,
          author: { givenName: "Ana", familyName: "Horvat" },
          acceptedAt: "2026-12-10T09:01:00.000Z",
        },
        {
          revision: 2,
          author: { givenName: "Dora", familyName: "Babić" },
          acceptedAt: "2026-12-10T09:02:00.000Z",
        },
        {
          revision: 3,
          author: { givenName: "Ana", familyName: "Horvat" },
          acceptedAt: "2026-12-10T09:03:00.000Z",
        },
      ],
      notice: "not_authorship_evidence",
    });
  });

  it("carries no count, share, rank or comparison of the members", () => {
    const record = teamDocumentRecord([row(1), row(2, DORA)]);
    expect(Object.keys(record).sort()).toEqual(["changes", "documentId", "notice", "state"]);
    if (record.state !== "ready") throw new Error("ready");
    for (const change of record.changes) {
      expect(Object.keys(change).sort()).toEqual(["acceptedAt", "author", "revision"]);
    }
  });

  it.each([
    ["a gap in the chain", [row(1), row(3)]],
    ["a revision twice", [row(1), row(1, DORA)]],
    ["a chain that does not start at 1", [row(2)]],
    ["two documents", [row(1), row(2, DORA, { documentId: "drugi" })]],
    ["an author without a given name", [row(1, ANA, { givenName: null })]],
    ["an author without a family name", [row(1, ANA, { familyName: null })]],
    [
      "a time with seconds",
      [row(1, ANA, { acceptedMinute: new Date(Date.UTC(2026, 11, 10, 9, 1, 5)) })],
    ],
    ["no time", [row(1, ANA, { acceptedMinute: new Date(Number.NaN) })]],
    ["a revision that is no number", [row(1, ANA, { revision: "x" })]],
    [
      "an empty row beside a change",
      [row(1), row(1, ANA, { revision: null, acceptedMinute: null })],
    ],
  ])("throws for %s: the record is never shown as if it were whole", (_why, rows) => {
    expect(() => teamDocumentRecord(rows)).toThrow();
  });
});

describe("attributeChain", () => {
  const chain = [{ revision: 1 }, { revision: 2 }, { revision: 3 }];
  const authors = [
    { revision: 2, authorId: DORA },
    { revision: 1, authorId: ANA },
    { revision: 3, authorId: ANA },
  ];

  it("names the author of every revision of the reconstructed chain, in chain order", () => {
    expect(attributeChain(chain, authors)).toEqual([
      { revision: 1, authorId: ANA },
      { revision: 2, authorId: DORA },
      { revision: 3, authorId: ANA },
    ]);
  });

  it.each([
    ["a revision without an author", chain, authors.slice(1)],
    ["an author of a revision the chain lacks", chain.slice(0, 2), authors],
    ["two authors of one revision", chain, [...authors.slice(1), { revision: 1, authorId: DORA }]],
    ["a chain out of order", [{ revision: 2 }, { revision: 1 }, { revision: 3 }], authors],
  ])("is null for %s: never a guessed author", (_why, segments, names) => {
    expect(attributeChain(segments, names)).toBeNull();
  });
});
