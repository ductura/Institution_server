// ED-PAPIR-WORD-SRV: the DOCX and ODT routes take the page of the faculty's rules from the
// format reader, after the text: the same bytes as before without rules, the faculty's margins
// and body text with them (and so another snapshot fingerprint), no format read when the text
// is refused, and a format read that throws is 503. Every value is invented.
import { afterEach, describe, expect, it, vi } from "vitest";

import type {
  FacultyFormat,
  WorkExportFormat,
  WorkExportFormatReader,
  WorkExportReader,
} from "../../database/index.ts";
import { createDatabases, createLayers, startServer, type Running } from "../index.ts";
import { createWorkExportRoute } from "./index.ts";
import { createWorkExportOdtRoute } from "./odt.ts";

const TOKEN = "E".repeat(43);
const COOKIE = `__Host-ductus_session=${TOKEN}`;
const DOCUMENT = "00000000-0000-4000-8000-0000000000d1";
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
const FORMAT: FacultyFormat = {
  profileId: "demo-profil",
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
      ruleId: "demo-profil--margins",
      label: "Margine",
      category: "format",
      value: { top: 2.5, right: 2, bottom: 2.5, left: 3.5 },
      status: "verified",
    },
  ],
};

const formatOf = (faculty: FacultyFormat | null, printVersion = 1): WorkExportFormat => ({
  faculty,
  citationStyle: "fpzg",
  workCitationStyle: { id: null, family: null, confirmed: false },
  printVersion,
  fields: { title: "Demo", mentor: null },
});

const found: WorkExportReader = async () => ({
  status: "found",
  revision: 3,
  kind: "saved",
  body: BODY,
  savedAt: "2026-11-27T22:41:00.000Z",
});

let running: Running | undefined;
afterEach(async () => {
  await running?.close();
  running = undefined;
});

async function serve(
  read: WorkExportReader,
  format: WorkExportFormatReader = async () => async () => formatOf(null),
) {
  running = await startServer({
    host: "127.0.0.1",
    port: 0,
    databases: createDatabases(),
    layers: createLayers({ expectedOrigin: "https://ductura.example.invalid" }),
    routes: [createWorkExportRoute(read, format), createWorkExportOdtRoute(read, format)],
  });
  return (format: "docx" | "odt") =>
    fetch(
      `http://127.0.0.1:${running!.port}/api/v1/works/${DOCUMENT}/${format === "docx" ? "export?format=docx" : "export/odt"}`,
      { headers: { cookie: COOKIE } },
    );
}

/** The text of one stored entry of a ZIP written by writeZip. */
function entry(zip: Buffer, wanted: string): string {
  let at = 0;
  while (zip.readUInt32LE(at) === 0x04034b50) {
    const size = zip.readUInt32LE(at + 22);
    const nameLen = zip.readUInt16LE(at + 26);
    const name = zip.subarray(at + 30, at + 30 + nameLen).toString();
    if (name === wanted)
      return zip.subarray(at + 30 + nameLen, at + 30 + nameLen + size).toString();
    at += 30 + nameLen + size;
  }
  throw new Error(`no ${wanted}`);
}

describe.each([
  ["docx", "word/styles.xml", "w:docDefaults"],
  ["odt", "styles.xml", "style:default-style"],
] as const)("the %s route", (kind, styles, defaults) => {
  it("asks for the version and gives the plain page without the faculty's rules", async () => {
    const before = await (await serve(found))(kind);
    const beforeBytes = Buffer.from(await before.arrayBuffer());
    await running?.close();
    running = undefined;
    const format = vi.fn<WorkExportFormatReader>(async () => async () => formatOf(null));
    const after = await (await serve(found, format))(kind);
    expect(after.status).toBe(200);
    expect(Buffer.from(await after.arrayBuffer()).equals(beforeBytes)).toBe(true);
    expect(after.headers.get("x-export-snapshot-sha256")).toBe(
      before.headers.get("x-export-snapshot-sha256"),
    );
    expect(format).toHaveBeenCalledWith(TOKEN, DOCUMENT, null);
    expect(entry(beforeBytes, styles)).not.toContain(defaults);
  });

  it("writes the faculty's page, and the fingerprint follows it", async () => {
    const plain = await (await serve(found))(kind);
    await running?.close();
    running = undefined;
    const shaped = await (await serve(found, async () => async () => formatOf(FORMAT)))(kind);
    expect(shaped.status).toBe(200);
    const bytes = Buffer.from(await shaped.arrayBuffer());
    expect(entry(bytes, styles)).toContain(defaults);
    if (kind === "docx") expect(entry(bytes, "word/footer1.xml")).toContain('w:instr="PAGE"');
    expect(shaped.headers.get("x-export-snapshot-sha256")).not.toBe(
      plain.headers.get("x-export-snapshot-sha256"),
    );
  });

  it("takes the rule of justified text only under version 2, and changes nothing under 1", async () => {
    const [margins] = FORMAT.rules;
    const justify = { ...margins!, ruleId: "demo-profil--justify", value: true };
    const withRule: FacultyFormat = { ...FORMAT, rules: [...FORMAT.rules, justify] };
    const bytesOf = async (faculty: FacultyFormat, printVersion: number) => {
      const format = async () => async () => formatOf(faculty, printVersion);
      const answer = await (await serve(found, format))(kind);
      expect(answer.status).toBe(200);
      const sha = answer.headers.get("x-export-snapshot-sha256");
      const bytes = Buffer.from(await answer.arrayBuffer());
      await running?.close();
      running = undefined;
      return { sha, bytes };
    };
    const before = await bytesOf(FORMAT, 1);
    expect(await bytesOf(withRule, 1)).toEqual(before);
    expect(await bytesOf(FORMAT, 2)).toEqual(before);
    const { sha, bytes } = await bytesOf(withRule, 2);
    expect(sha).not.toBe(before.sha);
    const [file, mark] =
      kind === "docx"
        ? ["word/document.xml", '<w:jc w:val="both"/>']
        : ["content.xml", 'fo:text-align="justify"'];
    expect(entry(bytes, file)).toContain(mark);
    expect(entry(before.bytes, file)).not.toContain(mark);
  });

  it("does not read the format when the text is refused", async () => {
    const rules = vi.fn(async () => formatOf(FORMAT));
    const answer = await (
      await serve(
        async () => ({ status: "not_found" }),
        async () => rules,
      )
    )(kind);
    expect(answer.status).toBe(404);
    expect(rules).not.toHaveBeenCalled();
  });

  it("answers 503 when the format read throws, with nothing of the work", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const answer = await (
      await serve(found, async () => async () => {
        throw new Error("invented private detail");
      })
    )(kind);
    expect(answer.status).toBe(503);
    expect(await answer.text()).not.toContain("invented private detail");
    spy.mockRestore();
  });
});
