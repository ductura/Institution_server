// NF-N-IZVOZ-SRV: the file of the teacher's export of submission states, CSV
// or XLSX, from the rows the database checked (server/database/teacher-
// submissions/status-export.ts), in the order the database gives them: the
// family name, the given name (Croatian collation, hr-x-icu), the student and,
// in a course, the order the assignments were made; the same rows give the
// same bytes. No column and no order follows origin,
// AI, gaps, time or rhythm of writing (PRODUCT §5.2-5.4); JMBAG is no column
// because the institution returns none.
//
// CSV: RFC 4180 with CRLF, a UTF-8 byte order mark and ";" between cells (a
// Croatian spreadsheet reads "," as the decimal mark); a cell a spreadsheet
// would read as a formula (= + - @, a tab or a carriage return first) gets a
// leading apostrophe and is never evaluated. XLSX: one worksheet of inline
// strings and whole numbers, no formula, no macro, no clock, written by the
// deterministic ZIP of the export (server/downloads).
import type { StatusExportRow } from "../../database/index.ts";
import { writeZip } from "../../downloads/index.ts";

export const XLSX_CONTENT_TYPE =
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
export const CSV_CONTENT_TYPE = "text/csv; charset=utf-8";

/** The words of the file; the caller takes them from locales (statusExport). */
export type StatusExportLabels = {
  readonly header: {
    readonly assignment: string;
    readonly familyName: string;
    readonly givenName: string;
    readonly state: string;
    readonly submittedAt: string;
    readonly deadline: string;
    readonly extendedDue: string;
    readonly revisions: string;
  };
  readonly state: {
    readonly notStarted: string;
    readonly inProgress: string;
    readonly submitted: string;
  };
  readonly beforeDeadline: string;
  readonly afterDeadline: string;
  readonly sheet: string;
};

type Cell = string | number;

/** "2026-12-10 09:41 UTC" from an ISO instant. */
export function minuteText(iso: string | null): string {
  if (iso === null) return "";
  return `${iso.slice(0, 10)} ${iso.slice(11, 16)} UTC`;
}

function stateText(row: StatusExportRow, labels: StatusExportLabels): string {
  switch (row.workState) {
    case "not_started":
      return labels.state.notStarted;
    case "in_progress":
      return labels.state.inProgress;
    case "submitted":
      return labels.state.submitted;
  }
}

/** The header and the cells of every row, in the order of the file. */
export function statusTable(
  rows: readonly StatusExportRow[],
  labels: StatusExportLabels,
  course: boolean,
): Cell[][] {
  const h = labels.header;
  const header: Cell[] = [
    h.familyName,
    h.givenName,
    h.state,
    h.submittedAt,
    h.deadline,
    h.extendedDue,
    h.revisions,
  ];
  const table: Cell[][] = [course ? [h.assignment, ...header] : header];
  for (const row of rows) {
    const deadline =
      row.afterDeadline === null
        ? ""
        : row.afterDeadline
          ? labels.afterDeadline
          : labels.beforeDeadline;
    const cells: Cell[] = [
      row.familyName ?? "",
      row.givenName ?? "",
      stateText(row, labels),
      minuteText(row.submittedMinute),
      deadline,
      minuteText(row.extendedDueAt),
      row.revisionCount,
    ];
    table.push(course ? [row.assignmentTitle ?? "", ...cells] : cells);
  }
  return table;
}

/** One CSV cell: formula-like text gets an apostrophe, then RFC 4180 quoting. */
export function csvCell(value: Cell): string {
  let text = typeof value === "number" ? String(value) : value;
  if (/^[=+\-@\t\r]/u.test(text)) text = `'${text}`;
  return /[";\r\n]/u.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

export function statusCsv(table: readonly (readonly Cell[])[]): Uint8Array {
  const lines = table.map((row) => row.map(csvCell).join(";"));
  return new TextEncoder().encode(`﻿${lines.join("\r\n")}\r\n`);
}

/** A character XML 1.0 cannot carry is U+FFFD; markup characters are escaped. */
function xmlText(text: string): string {
  return text
    .replace(
      /[\u0000-\u0008\u000b\u000c\u000e-\u001f￾￿]|[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/gu,
      "�",
    )
    .replace(/_(?=[xX][0-9A-Fa-f]{4}_)/gu, "_x005F_")
    .replace(/&/gu, "&amp;")
    .replace(/</gu, "&lt;")
    .replace(/>/gu, "&gt;")
    .replace(/"/gu, "&quot;");
}

/** The table has at most eight columns, so one letter names each. */
const COLUMNS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";

function columnName(index: number): string {
  const name = COLUMNS[index];
  if (name === undefined) throw new Error("too many columns");
  return name;
}

const XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const MAIN = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const PKG = "http://schemas.openxmlformats.org/package/2006/relationships";

export function statusXlsx(table: readonly (readonly Cell[])[], sheetName: string): Uint8Array {
  const width = Math.max(1, ...table.map((row) => row.length));
  let rows = "";
  table.forEach((row, r) => {
    const cells = row
      .map((value, c) => {
        const ref = `${columnName(c)}${r + 1}`;
        return typeof value === "number"
          ? `<c r="${ref}"><v>${value}</v></c>`
          : `<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${xmlText(value)}</t></is></c>`;
      })
      .join("");
    rows += `<row r="${r + 1}">${cells}</row>`;
  });
  const dimension = `A1:${columnName(width - 1)}${Math.max(1, table.length)}`;
  const sheet = `${XML}<worksheet xmlns="${MAIN}"><dimension ref="${dimension}"/><sheetViews><sheetView workbookViewId="0"/></sheetViews><sheetFormatPr defaultRowHeight="15"/><sheetData>${rows}</sheetData></worksheet>`;
  const parts: { name: string; xml: string }[] = [
    {
      name: "[Content_Types].xml",
      xml: `${XML}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>`,
    },
    {
      name: "_rels/.rels",
      xml: `${XML}<Relationships xmlns="${PKG}"><Relationship Id="rId1" Type="${REL}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    },
    {
      name: "xl/workbook.xml",
      xml: `${XML}<workbook xmlns="${MAIN}" xmlns:r="${REL}"><bookViews><workbookView/></bookViews><sheets><sheet name="${xmlText(sheetName.slice(0, 31))}" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    },
    {
      name: "xl/_rels/workbook.xml.rels",
      xml: `${XML}<Relationships xmlns="${PKG}"><Relationship Id="rId1" Type="${REL}/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="${REL}/styles" Target="styles.xml"/></Relationships>`,
    },
    { name: "xl/worksheets/sheet1.xml", xml: sheet },
    {
      name: "xl/styles.xml",
      xml: `${XML}<styleSheet xmlns="${MAIN}"><fonts count="1"><font><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`,
    },
  ];
  const encoder = new TextEncoder();
  return writeZip(parts.map(({ name, xml }) => ({ name, data: encoder.encode(xml) })));
}
