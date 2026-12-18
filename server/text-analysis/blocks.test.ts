// RAZ-4-ULOGE-SRV: the blocks the sentence roles read are the teacher's view:
// document order, marks dropped, a citation in its FPZG in-text form.
// Every text, name and id is invented.
import { describe, expect, it } from "vitest";

import type { VersionedDocument } from "../domain/index.ts";

import { workTextBlocks } from "./index.ts";

const id = (n: number) => `00000000-0000-4000-8000-${n.toString().padStart(12, "0")}`;
const SOURCE = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

describe("workTextBlocks", () => {
  it("gives a v1 document's blocks in order, with headings marked", () => {
    const document = {
      schemaVersion: 1,
      nodes: [
        {
          type: "heading",
          id: id(1),
          level: 2,
          children: [{ type: "text", text: "Uvod", marks: [] }],
        },
        {
          type: "paragraph",
          id: id(2),
          children: [
            { type: "text", text: "Cilj je ", marks: [] },
            { type: "text", text: "opisati", marks: ["bold"] },
            { type: "text", text: " navike.", marks: [] },
          ],
        },
      ],
    } as unknown as VersionedDocument;
    expect(workTextBlocks(document)).toStrictEqual([
      { kind: "heading", text: "Uvod" },
      { kind: "paragraph", text: "Cilj je opisati navike." },
    ]);
  });

  it("shows a v3 citation in its FPZG in-text form, so a sentence keeps its source", () => {
    const document = {
      schemaVersion: 3,
      sources: [
        {
          id: SOURCE,
          type: "book",
          authors: [{ kind: "person", family: "Izmišljena", given: "Ana" }],
          year: 2019,
          title: "Izmišljeni izvor",
          place: "Zagreb",
          publisher: "Izmišljena naklada",
        },
      ],
      nodes: [
        {
          type: "paragraph",
          id: id(1),
          children: [
            { type: "text", text: "Čitanje raste ", marks: [] },
            { type: "citation", sourceId: SOURCE, locator: "14" },
            { type: "text", text: ".", marks: [] },
          ],
        },
      ],
    } as unknown as VersionedDocument;
    expect(workTextBlocks(document)).toStrictEqual([
      { kind: "paragraph", text: "Čitanje raste (Izmišljena, 2019: 14)." },
    ]);
  });
});
