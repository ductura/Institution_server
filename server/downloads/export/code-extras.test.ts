import { describe, expect, it } from "vitest";
import { merlinHr } from "../../../locales/index.ts";
import { validateDocumentV5 } from "../../domain/index.ts";
import { renderDocx, type ExportCover } from "./docx.ts";
import { buildExportModel, type ExportLabels } from "./model.ts";
import { renderOdt } from "./odt.ts";

const code = (extras: object) => {
  const outcome = validateDocumentV5({
    schemaVersion: 5,
    sources: [],
    nodes: [
      {
        type: "codeBlock",
        id: "11111111-1111-4111-8111-000000000001",
        children: [{ type: "text", text: "a\nb\nc", marks: [] }],
        ...extras,
      },
    ],
  });
  if (!outcome.ok) throw new Error("invalid fixture");
  return outcome.doc;
};

const LABELS: ExportLabels = {
  ...merlinHr.exportLabels,
  codeRoles: { output: "Izlaz", before: "Prije", after: "Poslije" },
};
const COVER: ExportCover = {
  institution: "Izmišljeno sveučilište",
  unit: "Izmišljeni fakultet",
  workType: "Seminarski rad",
  student: "Demo Student",
  mentor: "Demo Mentor",
};
const model = (extras: object) => buildExportModel(code(extras), LABELS, { kind: "legacy" });
const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
const FIELDS = {
  highlightLines: [{ from: 2, to: 2 }],
  origin: { fileName: "zbroj.py", fromLine: 10, toLine: 12 },
  role: "after",
};

describe("export of the further fields of a code block", () => {
  it("names the role and the origin in the caption", () => {
    expect(model(FIELDS).blocks[0]).toMatchObject({
      caption: "Ispis 1. (Poslije; zbroj.py, redci 10–12)",
    });
    expect(model({}).blocks[0]).toMatchObject({ caption: "Ispis 1." });
  });

  it("marks only the highlighted line, without colour", () => {
    const docx = text(renderDocx(model(FIELDS), COVER));
    expect(docx.match(/w:fill="d9d9d9"/gu)).toHaveLength(1);
    expect(text(renderOdt(model(FIELDS), COVER))).toContain('fo:background-color="#d9d9d9"');
    expect(text(renderDocx(model({}), COVER))).not.toContain("d9d9d9");
    expect(text(renderOdt(model({}), COVER))).not.toContain("d9d9d9");
  });
});
