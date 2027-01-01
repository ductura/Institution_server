import { createHash } from "node:crypto";

import { describe, expect, it, vi } from "vitest";

import { merlinHr } from "../../../../locales/index.ts";
import { freezeExportSnapshot, type FacultyFormat } from "../../../domain/index.ts";
import { A4_PAGE, renderWorkDocx, renderWorkDocxWithImages, type ExportLabels } from "../index.ts";
import { createSnapshotPdf, freezePdfSource } from "./index.ts";

const LABELS: ExportLabels = {
  listing: "Listing",
  codeRoles: { output: "Izlaz", before: "Prije", after: "Poslije" },
  codeLines: "redci",
  table: "Table",
  image: "Figure",
  source: "Source:",
  imageUnavailable: "Image unavailable.",
  license: "License:",
  music: { abc: "Notni zapis (ABC)", musicxml: "Notni zapis (MusicXML)" },
  citations: merlinHr.exportLabels.citations,
  literature: merlinHr.exportLabels.literature,
  boxes: {
    definition: "",
    theorem: "",
    lemma: "",
    corollary: "",
    example: "",
    remark: "",
    proof: "",
  },
};
const SNAPSHOT = freezeExportSnapshot({
  document: { schemaVersion: 4, nodes: [], sources: [] },
  versionId: "demo-revision",
  kind: "saved",
  pageSetup: A4_PAGE,
  cover: { institution: "Demo", unit: "", workType: "", student: "", mentor: "" },
  expiresAt: "2026-11-22T00:00:00Z",
  citations: { kind: "legacy" },
});
const PLAIN = Buffer.from("%PDF-1.7\n%%EOF");
const CANDIDATE = Buffer.from(
  "%PDF-1.7\n<pdfaid:part>2</pdfaid:part><pdfaid:conformance>B</pdfaid:conformance>\n%%EOF",
);
const REPORT =
  '<report><jobs><job><validationReport jobEndStatus="normal" profileName="PDF/A-2U validation profile" isCompliant="true"><details failedRules="0"/></validationReport></job></jobs></report>';
const sha = (value: Buffer | string) => createHash("sha256").update(value).digest("hex");
const converter = () =>
  vi.fn(async (_docx: Buffer, mode: string) => (mode === "plain" ? PLAIN : CANDIDATE));

describe("PDF/A labelling is bound to the exact PDF and its report", () => {
  it("returns the verified archive bytes and both SHA-256 values", async () => {
    const convert = converter();
    const result = await createSnapshotPdf(SNAPSHOT, LABELS, convert, async (pdf) => ({
      outputSha256: sha(pdf),
      xml: REPORT,
    }));
    expect(result).toMatchObject({
      format: "pdfa-2u",
      outputSha256: sha(result.pdf),
      reportHash: sha(REPORT),
    });
    expect(result.pdf.toString()).toContain("<pdfaid:conformance>U</pdfaid:conformance>");
    expect(convert.mock.calls.map(([, mode]) => mode)).toEqual(["archive"]);
    expect(convert.mock.calls[0]![0].subarray(0, 2).toString()).toBe("PK");
  });

  it.each([
    ["not compliant", REPORT.replace('isCompliant="true"', 'isCompliant="false"'), false],
    ["wrong profile", REPORT.replace("PDF/A-2U", "PDF/A-2B"), false],
    ["duplicate report", REPORT + REPORT, false],
    ["malformed report", REPORT.replace("</validationReport>", ""), false],
    ["comment", `<!--${REPORT}-->`, false],
    ["failed rule", REPORT.replace('failedRules="0"', 'failedRules="1"'), false],
    ["wrong bytes", REPORT, true],
  ])("renders ordinary PDF for %s", async (_name, xml, wrongHash) => {
    const convert = converter();
    const result = await createSnapshotPdf(SNAPSHOT, LABELS, convert, async (pdf) => ({
      outputSha256: sha(wrongHash ? PLAIN : pdf),
      xml,
    }));
    expect(result).toMatchObject({
      pdf: PLAIN,
      format: "pdf",
      outputSha256: sha(PLAIN),
      reportHash: null,
    });
    expect(convert.mock.calls.map(([, mode]) => mode)).toEqual(["archive", "plain"]);
    expect(convert.mock.calls[0]![0]).toBe(convert.mock.calls[1]![0]);
  });

  it("converts directly to plain PDF when the verifier is absent", async () => {
    const convert = converter();
    expect(await createSnapshotPdf(SNAPSHOT, LABELS, convert)).toMatchObject({
      format: "pdf",
      reportHash: null,
    });
    expect(convert.mock.calls.map(([, mode]) => mode)).toEqual(["plain"]);
  });
});

describe("freezePdfSource without a hash (the text comes straight from the database)", () => {
  const COVER = { institution: "Demo", unit: "", workType: "", student: "", mentor: "" };
  const base = {
    kind: "submitted",
    cover: COVER,
    expiresAt: "2026-11-22T00:00:00Z",
    citations: { kind: "legacy" },
  } as const;
  const BODY = JSON.stringify({
    schemaVersion: 4,
    sources: [],
    nodes: [
      {
        type: "paragraph",
        id: "00000000-0000-4000-8000-000000000002",
        children: [{ type: "text", text: "Izmišljeni odlomak.", marks: [] }],
      },
    ],
  });

  it("freezes a readable document with the hash of its bytes as version", async () => {
    const snapshot = await freezePdfSource({ ...base, body: BODY });
    expect(snapshot).not.toBeNull();
    expect(snapshot?.versionId).toBe(sha(BODY));
  });

  // IZVOZ-PORAVNANJE-SRV: the PDF follows the version of our printing of its submission.
  it("justifies the text by the faculty's rule only under version 2", async () => {
    const id = "demo-profil--justify";
    const faculty: FacultyFormat = {
      profileId: "demo-profil",
      packageVersion: "1",
      font: null,
      size: null,
      spacing: null,
      citationStyle: null,
      titlePageTemplateId: null,
      declarationId: null,
      tableLines: "grid",
      tableWhole: null,
      rules: [{ ruleId: id, label: id, category: "format", value: true, status: "verified" }],
    };
    const under = (printVersion?: number) =>
      freezePdfSource({
        ...base,
        body: BODY,
        faculty,
        ...(printVersion === undefined ? {} : { printVersion }),
      });
    const first = await under(1);
    expect(first?.pageSetup).not.toHaveProperty("justified");
    expect(first).toEqual(await under());
    expect((await under(2))?.pageSetup).toEqual({ ...first?.pageSetup, justified: true });
  });

  it("freezes the print layout without changing the saved revision and returns the very bytes converted", async () => {
    const original = await freezePdfSource({ ...base, body: BODY });
    const owner = await freezePdfSource({ ...base, body: BODY, faculty: null });
    if (!original || !owner) throw new Error("Missing snapshot");
    expect(original.pageSetup).toEqual(A4_PAGE);
    expect(owner.pageSetup.layout?.numberStart).toBe("body");
    expect(owner.sha256).not.toBe(original.sha256);
    expect(owner.versionId).toBe(original.versionId);
    const convert = converter();
    const result = await createSnapshotPdf(owner, LABELS, convert);
    expect(result.docx).toBe(convert.mock.calls[0]![0]);
    expect(result.docx.toString("utf8")).toContain("word/footer1.xml");
  });

  it("is null for text that is not JSON and for JSON that is not a document", async () => {
    expect(await freezePdfSource({ ...base, body: "not json" })).toBeNull();
    expect(await freezePdfSource({ ...base, body: '{"schemaVersion":4,"nodes":"x"}' })).toBeNull();
    expect(await freezePdfSource({ ...base, body: "[]" })).toBeNull();
  });
});

describe("v5 PDF and DOCX share a validated revision and the same page", () => {
  const faculty = {
    profileId: "demo",
    packageVersion: "1",
    font: "Arial",
    size: 11,
    spacing: 1.5,
    citationStyle: null,
    titlePageTemplateId: null,
    declarationId: null,
    tableLines: "grid" as const,
    tableWhole: null,
    rules: [
      {
        ruleId: "demo--margins",
        label: "Margine",
        category: "format",
        status: "verified" as const,
        value: { top: 2, right: 2, bottom: 3, left: 3.5 },
      },
    ],
  };
  const doc = {
    nodes: [
      {
        align: "center",
        children: [{ marks: ["strike"], text: "Po\u00adkusni A\u2011B odlomak", type: "text" }],
        id: "00000000-0000-4000-8000-000000000001",
        indent: 5,
        type: "paragraph",
      },
      {
        children: [{ marks: [], text: "Deveta razina", type: "text" }],
        id: "00000000-0000-4000-8000-000000000002",
        level: 8,
        type: "orderedItem",
      },
    ],
    schemaVersion: 5,
    sources: [],
  };
  const body = JSON.stringify(doc);
  const input = {
    body,
    faculty,
    cover: { institution: "", unit: "", workType: "", student: "", mentor: "" },
    expiresAt: "2026-12-20T12:00:00Z",
    citations: { kind: "legacy" as const },
    kind: "saved" as const,
  };

  it("preserves v5 in both readers and converts the exact standalone Word bytes", async () => {
    const saved = await freezePdfSource(input);
    const live = await freezePdfSource({ ...input, hash: sha(body), kind: "submitted" });
    if (!saved || !live) throw new Error("Missing v5 snapshot");
    expect(saved.document).toEqual(doc);
    expect(live.document).toEqual(doc);
    expect(live.versionId).toBe(sha(body));
    expect(live.kind).toBe("submitted");
    expect(live.pageSetup).toEqual(saved.pageSetup);
    expect(live.pageSetup.text).toEqual({ font: "Arial", halfPoints: 22, line: 360 });
    expect(live.pageSetup.margins).toEqual({ left: 1984, right: 1134, top: 1134, bottom: 1701 });
    const direct = renderWorkDocx({
      body,
      revision: 1,
      savedAt: "2026-12-19T12:00:00Z",
      citations: { kind: "legacy" },
      labels: LABELS,
      pageSetup: saved.pageSetup,
    });
    if (direct.status !== "rendered") throw new Error("Missing Word output");
    const convert = converter();
    const result = await createSnapshotPdf(live, LABELS, convert);
    expect(convert).toHaveBeenCalledWith(Buffer.from(direct.bytes), "plain");
    expect(result.docx).toEqual(Buffer.from(direct.bytes));
    expect(result.docx.toString("utf8")).toContain("<w:strike");
    expect(result.docx.toString("utf8")).toContain("<w:softHyphen/>");
    expect(result.docx.toString("utf8")).toContain("<w:noBreakHyphen/>");
    expect(result.docx.toString("utf8")).toContain("Deveta razina");
    expect(result.docx.toString("utf8")).toContain("word/numbering.xml");
    expect(result.docx.toString("utf8")).toContain("word/footer1.xml");
    expect(result.outputSha256).toBe(sha(PLAIN));
  });

  it.each(["present", "missing", "corrupt"])(
    "passes the same DOCX to both conversions when an image is %s",
    async (state) => {
      const png = Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
        "base64",
      );
      const id = "00000000-0000-4000-8000-000000000050";
      const image = {
        align: "center",
        attachmentId: id,
        attachmentSha256: sha(png),
        id: "00000000-0000-4000-8000-000000000003",
        landscape: false,
        type: "image",
        widthPercent: 50,
      };
      const withPhoto = JSON.stringify({ ...doc, nodes: [...doc.nodes, image] });
      const snapshot = await freezePdfSource({ ...input, body: withPhoto, hash: sha(withPhoto) });
      if (!snapshot) throw new Error("Missing snapshot");
      const bytes = Buffer.from(png);
      if (state === "corrupt") bytes[bytes.length - 1] = 0;
      const load = vi.fn(async () => new Map(state === "missing" ? [] : [[id, { bytes }]]));
      const direct = await renderWorkDocxWithImages(
        {
          body: withPhoto,
          revision: 1,
          savedAt: "2026-12-19T12:00:00Z",
          citations: { kind: "legacy" },
          labels: LABELS,
          pageSetup: snapshot.pageSetup,
        },
        load,
      );
      if (direct.status !== "rendered") throw new Error("Missing DOCX");
      load.mockClear();
      const convert = converter();
      const result = await createSnapshotPdf(
        snapshot,
        LABELS,
        convert,
        async () => {
          throw new Error("No archive verification");
        },
        load,
      );
      expect(load).toHaveBeenCalledExactlyOnceWith([{ id, sha256: sha(png) }]);
      expect(result.docx).toEqual(Buffer.from(direct.bytes));
      expect(convert.mock.calls).toEqual([
        [result.docx, "archive"],
        [result.docx, "plain"],
      ]);
      expect(result.docx.includes(png)).toBe(state === "present");
      expect(result.docx.includes(LABELS.imageUnavailable)).toBe(state !== "present");
    },
  );

  it("never downgrades unsupported v5 values or accepts a stale hash", async () => {
    expect(await freezePdfSource({ ...input, hash: sha("other") })).toBeNull();
    const pretty = JSON.stringify(doc, null, 2);
    expect(await freezePdfSource({ ...input, body: pretty, hash: sha(pretty) })).toBeNull();
    for (const invalid of [
      body.replace('"indent":5', '"indent":6'),
      body.replace('"level":8', '"level":9'),
      body.replace('"schemaVersion":5', '"schemaVersion":4'),
    ]) {
      expect(await freezePdfSource({ ...input, body: invalid })).toBeNull();
      expect(await freezePdfSource({ ...input, body: invalid, hash: sha(invalid) })).toBeNull();
    }
  });
});
