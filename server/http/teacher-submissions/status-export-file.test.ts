import { inflateRawSync } from "node:zlib";

import { describe, expect, it } from "vitest";

import { messagesEn, messagesHr } from "../../../locales/index.ts";
import type { StatusExportRow } from "../../database/index.ts";

import { csvCell, minuteText, statusCsv, statusTable, statusXlsx } from "./status-export-file.ts";

const LABELS = messagesHr.statusExport;

function row(over: Partial<StatusExportRow>): StatusExportRow {
  return {
    assignmentTitle: null,
    studentId: "00000000-0000-4000-8000-000000000b01",
    givenName: "Ana",
    familyName: "Anić",
    workState: "not_started",
    submittedMinute: null,
    afterDeadline: null,
    extendedDueAt: null,
    revisionCount: 0,
    ...over,
  };
}

/** The text of one stored or deflated entry of the ZIP. */
function zipEntry(bytes: Uint8Array, name: string): string {
  const buf = Buffer.from(bytes);
  let at = 0;
  while (buf.readUInt32LE(at) === 0x04034b50) {
    const method = buf.readUInt16LE(at + 8);
    const size = buf.readUInt32LE(at + 18);
    const nameLength = buf.readUInt16LE(at + 26);
    const extra = buf.readUInt16LE(at + 28);
    const entry = buf.subarray(at + 30, at + 30 + nameLength).toString("utf8");
    const start = at + 30 + nameLength + extra;
    const data = buf.subarray(start, start + size);
    if (entry === name) return (method === 8 ? inflateRawSync(data) : data).toString("utf8");
    at = start + size;
  }
  throw new Error(`no ${name}`);
}

describe("order", () => {
  it("keeps the order of the database and never sorts by a time or a count", () => {
    const rows = [
      row({
        familyName: "Šimić",
        workState: "submitted",
        submittedMinute: "2026-12-10T10:00:00.000Z",
        afterDeadline: false,
      }),
      row({
        familyName: "Tomić",
        workState: "submitted",
        submittedMinute: "2026-12-09T10:00:00.000Z",
        afterDeadline: true,
        revisionCount: 9,
      }),
    ];
    expect(
      statusTable(rows, LABELS, false)
        .slice(1)
        .map((cells) => cells[0]),
    ).toEqual(["Šimić", "Tomić"]);
  });
});

describe("table", () => {
  it("has the columns of the task and nothing about origin, AI, gaps or rhythm", () => {
    expect(statusTable([], LABELS, false)).toEqual([
      [
        "Prezime",
        "Ime",
        "Stanje rada",
        "Vrijeme predaje",
        "Prije ili nakon roka",
        "Produljeni rok",
        "Broj dorada",
      ],
    ]);
    expect(statusTable([], LABELS, true)[0]?.[0]).toBe("Zadatak");
    expect(statusTable([], messagesEn.statusExport, false)[0]?.[0]).toBe("Family name");
  });

  it("writes the state in words, the minute in UTC and the deadline side", () => {
    const table = statusTable(
      [
        row({
          workState: "submitted",
          submittedMinute: "2026-12-01T10:15:00.000Z",
          afterDeadline: true,
          extendedDueAt: "2026-12-05T23:59:00.000Z",
          revisionCount: 2,
        }),
        row({ familyName: "Babić", workState: "in_progress" }),
        row({
          familyName: "Cvitan",
          workState: "submitted",
          submittedMinute: "2026-12-01T09:00:00.000Z",
          afterDeadline: false,
        }),
      ],
      LABELS,
      false,
    );
    expect(table.slice(1)).toEqual([
      ["Anić", "Ana", "Predano", "2026-12-01 10:15 UTC", "nakon roka", "2026-12-05 23:59 UTC", 2],
      ["Babić", "Ana", "U izradi", "", "", "", 0],
      ["Cvitan", "Ana", "Predano", "2026-12-01 09:00 UTC", "prije roka", "", 0],
    ]);
    expect(minuteText(null)).toBe("");
  });

  it("an unknown name is an empty cell", () => {
    expect(statusTable([row({ familyName: null, givenName: null })], LABELS, true)[1]).toEqual([
      "",
      "",
      "",
      "Nije započeto",
      "",
      "",
      "",
      0,
    ]);
  });
});

describe("CSV", () => {
  it("starts with the byte order mark, uses ; and CRLF", () => {
    const text = new TextDecoder("utf-8", { ignoreBOM: true }).decode(
      statusCsv([
        ["a", "b"],
        ['Čiča; "x"', 3],
      ]),
    );
    expect(text).toBe('﻿a;b\r\n"Čiča; ""x""";3\r\n');
  });

  it.each(["=SUM(A1)", "+385", "-1", "@cmd", "\tx", "\rx"])(
    "guards %j against a formula",
    (value) => {
      expect(csvCell(value).replace(/^"/u, "")[0]).toBe("'");
    },
  );

  it("guards a name that starts with a formula sign", () => {
    const bytes = statusCsv(
      statusTable([row({ familyName: '=HYPERLINK("x")', givenName: "@a" })], LABELS, false),
    );
    const text = new TextDecoder().decode(bytes);
    expect(text).toContain('"\'=HYPERLINK(""x"")";\'@a;');
  });

  it("leaves other text as it is", () => {
    expect(csvCell("Ana")).toBe("Ana");
    expect(csvCell(0)).toBe("0");
  });
});

describe("XLSX", () => {
  it("is a workbook of inline strings and numbers, without a formula", () => {
    const table = statusTable(
      [row({ familyName: "=1+1", givenName: "<b>&", revisionCount: 4 })],
      LABELS,
      false,
    );
    const bytes = statusXlsx(table, LABELS.sheet);
    expect(Buffer.from(bytes).subarray(0, 2).toString()).toBe("PK");
    const sheet = zipEntry(bytes, "xl/worksheets/sheet1.xml");
    expect(sheet).not.toContain("<f>");
    expect(sheet).toContain(
      '<c r="A2" t="inlineStr"><is><t xml:space="preserve">=1+1</t></is></c>',
    );
    expect(sheet).toContain("&lt;b&gt;&amp;");
    expect(sheet).toContain('<c r="G2"><v>4</v></c>');
    expect(sheet).toContain('<dimension ref="A1:G2"/>');
    expect(zipEntry(bytes, "xl/workbook.xml")).toContain('name="Stanje predaja"');
  });

  it("gives the same bytes for the same rows", () => {
    const table = statusTable([row({})], LABELS, true);
    expect(statusXlsx(table, "x")).toEqual(statusXlsx(table, "x"));
  });

  it("replaces a character XML cannot carry", () => {
    const sheet = zipEntry(statusXlsx([["a\u0001b"]], "x"), "xl/worksheets/sheet1.xml");
    expect(sheet).toContain("a�b");
  });
});
