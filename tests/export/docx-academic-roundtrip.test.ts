// TEH-53: follow one invented work through the actual Word file and the
// formula-aware import preview. No external converter or saved binary.
import { expect, it } from "vitest";

import { merlinHr } from "../../locales/index.ts";
import { IMPORT_READ_LIMITS } from "../../server/contracts/index.ts";
import {
  validateVersionedDocument,
  verifyVersionedDocumentSnapshot,
} from "../../server/domain/index.ts";
import { A4_PAGE, renderWorkDocx } from "../../server/downloads/export/index.ts";
import { prepareDocxImportV4 } from "../../server/import/docx/index.ts";

const text = (value: string) => ({ type: "text", text: value, marks: [] });
const paragraph = (...children: unknown[]) => ({ type: "paragraph", children });

it.each([4, 5])(
  "preserves the academic content and its order through Word from v%i",
  async (version) => {
    const title = "Mjerenje površine";
    const note = { type: "footnote", text: "Stranice su izražene u metrima." };
    const table = {
      type: "table",
      rows: [
        ["Uzorak", "Površina"],
        ["A", "4"],
        ["Kraj mjerenja", ""],
      ],
      merges: [{ column: 0, columnSpan: 2, row: 2, rowSpan: 1 }],
      header: true,
      stripes: false,
      landscape: false,
    };
    const checked = validateVersionedDocument({
      schemaVersion: version,
      sources: [],
      nodes: [
        { type: "heading", level: 1, children: [text(title)] },
        paragraph(text("Stranica"), note, text(" iznosi dva metra.")),
        paragraph(text("Površina je "), { type: "inlineFormula", tex: "x^{2}" }, text(".")),
        table,
        paragraph(text("Mjerenje je završeno.")),
      ].map((node, i) => ({ ...node, id: `00000000-0000-4000-8000-00000000000${i + 1}` })),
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
      documentId: "ogledno-mjerenje",
      fileName: "Mjerenje.docx",
      limits: IMPORT_READ_LIMITS,
      withLists: true,
    });
    if (!result.ok) throw new Error(result.code);
    const { preview } = result;
    const saved = await verifyVersionedDocumentSnapshot(
      Buffer.from(preview.contentCanonical, "utf8"),
    );
    if (!saved.ok || saved.document.schemaVersion !== 5) throw new Error("expected a v5 snapshot");
    expect(saved.sha256).toBe(preview.manifest.contentSha256);
    // Word can generate one numbering field for this table. Its omission
    // is not required, and no other omissions are expected.
    expect([[], [{ omittedKind: "field", count: 1 }]]).toContainEqual(preview.omitted);

    // Ignore the generated cover, spacing and automatic table number. Check
    // the actual anchors of both atoms, not just counts or concatenated text.
    const nodes = saved.document.nodes;
    const start = nodes.findIndex((node) => node.type === "heading");
    expect(start).toBeGreaterThanOrEqual(0);
    const body = nodes.slice(start).filter((node) => {
      if (node.type !== "paragraph") return true;
      return node.children.some(
        (child) => child.type !== "text" || !/^(?:\s*|Tablica 1\.)$/u.test(child.text),
      );
    });
    const imported = (value: string | RegExp) => ({
      type: "text",
      text: typeof value === "string" ? value : expect.stringMatching(value),
      marks: expect.arrayContaining(["imported"]),
    });
    expect(body).toMatchObject([
      { type: "heading", level: 1, children: [imported(/^(?:1 )?Mjerenje površine$/u)] },
      paragraph(imported("Stranica"), note, imported(" iznosi dva metra.")),
      paragraph(
        imported("Površina je "),
        {
          type: "inlineFormula",
          tex: expect.stringMatching(/^(?:x|\{x\})\^\{2\}$/u),
        },
        imported("."),
      ),
      table,
      paragraph(imported("Mjerenje je završeno.")),
    ]);
  },
);
