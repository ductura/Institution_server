// ED-POB-75-SRV: the list-aware v5 preview must also preserve the words between
// lists. Swapping two paragraphs or moving a note leaves the block types unchanged.
import { expect, it } from "vitest";

import { merlinHr } from "../../locales/index.ts";
import { IMPORT_READ_LIMITS } from "../../server/contracts/index.ts";
import { validateDocumentV5, verifyVersionedDocumentSnapshot } from "../../server/domain/index.ts";
import { A4_PAGE, renderWorkDocx } from "../../server/downloads/export/index.ts";
import { prepareDocxImportV4 } from "../../server/import/docx/index.ts";

const run = (text: string, ...marks: string[]) => ({ type: "text", text, marks });
const paragraph = (...children: unknown[]) => ({ type: "paragraph", children });
const heading = (text: string) => ({ type: "heading", level: 1, children: [run(text)] });
const item = (text: string) => ({
  type: "orderedItem",
  listStyle: "decimalParen",
  children: [run(text)],
});

it("keeps text, note positions and list boundaries in a mixed Word import saved as v5", async () => {
  const title = "Mjerenja uz potok";
  const note = { type: "footnote", text: "Prvo očitanje." };
  const first = item("Uzorak A");
  const second = item("Uzorak B");
  const middle = paragraph(run("Duljina: ", "bold"), run("četiri metra."));
  const last = paragraph(run("Kraj mjerenja."));
  const checked = validateDocumentV5({
    schemaVersion: 5,
    sources: [],
    nodes: [
      heading(title),
      paragraph(run("Voda"), { ...note, content: [run(note.text, "italic")] }, run(" je bistra.")),
      paragraph(run("Površina: 3 m"), run("2", "sup"), run(".")),
      first,
      second,
      middle,
      last,
    ].map((block, i) => ({ ...block, id: `00000000-0000-4000-8000-00000000000${i + 1}` })),
  });
  if (!checked.ok) throw new Error(JSON.stringify(checked.errors));
  const file = renderWorkDocx({
    body: JSON.stringify(checked.doc),
    revision: 1,
    savedAt: "2026-12-27T10:00:00.000Z",
    labels: merlinHr.exportLabels,
    pageSetup: A4_PAGE,
    citations: { kind: "styled", style: "apa" },
  });
  if (file.status !== "rendered") throw new Error(file.status);
  const result = prepareDocxImportV4({
    bytes: file.bytes,
    documentId: "izmisljeni-rad",
    fileName: "Rad.docx",
    limits: IMPORT_READ_LIMITS,
    withLists: true,
  });
  if (!result.ok) throw new Error(result.code);
  expect(result.preview.omitted).toEqual([]);
  const saved = await verifyVersionedDocumentSnapshot(
    Buffer.from(result.preview.contentCanonical, "utf8"),
  );
  if (!saved.ok || saved.document.schemaVersion !== 5) throw new Error("expected a v5 snapshot");

  // Import assigns new block IDs and marks all text as imported.
  const nodes = saved.document.nodes.map(({ id: _id, ...block }) => {
    if (!("children" in block)) return block;
    return {
      ...block,
      children: block.children.map((child) => {
        if (child.type !== "text") return child;
        expect(child.marks).toContain("imported");
        return { ...child, marks: child.marks.filter((mark) => mark !== "imported") };
      }),
    };
  });
  // Closed list of changes for this work: cover and page break become paragraphs,
  // heading number becomes text and footnote formatting is lost. The cover keeps its
  // centring as the alignment of its paragraphs.
  expect(nodes).toEqual([
    ...Array.from({ length: 11 }, (_, i) => ({
      ...(i === 4 ? paragraph(run(title)) : paragraph()),
      align: "center",
    })),
    paragraph(run(" ")),
    heading("1 " + title),
    paragraph(run("Voda"), note, run(" je bistra.")),
    paragraph(run("Površina: 3 m"), run("2", "sup"), run(".")),
    first,
    second,
    middle,
    last,
  ]);
});
