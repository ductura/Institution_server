// Drawings of a work on the dev fake server (PRILOG-CRTEZ-VERZIJE-SRV):
// versioned DWG, DXF, SVG, PDF or PNG files of an own work, each version with
// who, when, a summary and an optional display image. The real rules are in
// server/domain/drawing-attachments and server/http/drawing-attachments; the
// fake keeps one small in-memory list per state and uses the real format
// detection, file name and text checks. It does not check PNG dimensions.
import { createHash } from "node:crypto";

import {
  DRAWING_DISPLAY_MAX_BYTES,
  DRAWING_MAX_BYTES,
  DRAWING_MAX_DRAWINGS,
  DRAWING_MAX_VERSIONS,
  DRAWING_MEDIA_TYPES,
  DRAWING_TEXT_LIMITS,
  type DrawingFormat,
  drawingFileNameFits,
  drawingFormatOf,
  drawingText,
  isDrawingDisplayFormat,
} from "../../../server/domain/index.ts";

import type { Handlers } from "./server.ts";
import { readerOf, type State, type Work } from "./state.ts";

type File = { format: DrawingFormat; bytes: Buffer; sha256: string };
type Version = {
  version: number;
  fileName: string;
  file: File;
  display: File | null;
  summary: string;
  recordedBy: string;
  recordedAt: string;
};
type Row = {
  id: string;
  documentId: string;
  title: string;
  createdAt: string;
  versions: Version[];
};
type Upload = {
  fileName: string;
  contentBase64: string;
  displayContentBase64: string | null;
  summary: string;
};

// Keyed by the works array: a reset of the fake replaces it, and the rows go too.
const ROWS = new WeakMap<object, Row[]>();
const rowsOf = (state: State): Row[] => {
  const rows = ROWS.get(state.works) ?? [];
  ROWS.set(state.works, rows);
  return rows;
};

const idOf = (n: number): string => `00000000-0000-4000-8000-d${String(n).padStart(11, "0")}`;
const sha = (data: Buffer): string => createHash("sha256").update(data).digest("hex");
const OK = { status: 200, headers: { "cache-control": "no-store" } } as const;

const headOf = (row: Row) => ({ drawingId: row.id, title: row.title, createdAt: row.createdAt });
const versionOf = (v: Version) => ({
  version: v.version,
  fileName: v.fileName,
  format: v.file.format,
  mediaType: DRAWING_MEDIA_TYPES[v.file.format],
  byteSize: v.file.bytes.length,
  sha256: v.file.sha256,
  display:
    v.display === null
      ? null
      : {
          format: v.display.format,
          mediaType: DRAWING_MEDIA_TYPES[v.display.format],
          byteSize: v.display.bytes.length,
          sha256: v.display.sha256,
        },
  summary: v.summary,
  recordedBy: v.recordedBy,
  recordedAt: v.recordedAt,
});
const listOf = (state: State, work: Work) => ({
  drawings: rowsOf(state)
    .filter((r) => r.documentId === work.documentId)
    .map((r) => ({ ...headOf(r), versions: r.versions.map(versionOf) })),
});

/** The checked files of an upload, or undefined when the real service refuses them. */
function fileOf(base64: string, max: number): File | undefined {
  const bytes = Buffer.from(base64, "base64");
  const format = drawingFormatOf(bytes);
  if (bytes.length === 0 || bytes.length > max || format === undefined) return undefined;
  return { format, bytes, sha256: sha(bytes) };
}
function versionFrom(body: Upload, number: number, accountId: string, at: string) {
  const file = fileOf(body.contentBase64, DRAWING_MAX_BYTES);
  const display =
    body.displayContentBase64 === null
      ? null
      : fileOf(body.displayContentBase64, DRAWING_DISPLAY_MAX_BYTES);
  const summary = drawingText(body.summary, DRAWING_TEXT_LIMITS.summary);
  if (
    file === undefined ||
    display === undefined ||
    (display !== null && !isDrawingDisplayFormat(display.format)) ||
    !drawingFileNameFits(body.fileName, file.format) ||
    summary === undefined
  ) {
    return undefined;
  }
  const version: Version = {
    version: number,
    fileName: body.fileName,
    file,
    display,
    summary,
    recordedBy: accountId,
    recordedAt: at,
  };
  return version;
}
const sameBytes = (a: Version, b: Version) =>
  a.file.sha256 === b.file.sha256 && (a.display?.sha256 ?? null) === (b.display?.sha256 ?? null);

const ownWork = (state: State, assignmentId: string, accountId: string) =>
  state.works.find(
    (w) => w.assignmentId === assignmentId.toLowerCase() && w.studentId === accountId,
  );

function readVersion(
  state: State,
  account: Parameters<typeof readerOf>[2],
  params: Record<string, string>,
) {
  const row = rowsOf(state).find((r) => r.id === params.drawingId?.toLowerCase());
  const work = state.works.find((w) => w.documentId === row?.documentId);
  if (row === undefined || readerOf(state, work, account) === null) return undefined;
  const version = row.versions.find((v) => v.version === Number(params.version));
  return version === undefined ? undefined : { row, version };
}

export const DRAWING_ATTACHMENT_HANDLERS: Handlers = {
  "student.drawings.post": ({ state, account, params, body, now }) => {
    if (account === null) return { error: "unauthorized" };
    const work = ownWork(state, params.assignmentId, account.id);
    if (work === undefined) return { error: "not_found" };
    if (work.state === "submitted") return { error: "already_submitted" };
    const at = now.toISOString();
    const version = versionFrom(body, 1, account.id, at);
    const title = drawingText(body.title, DRAWING_TEXT_LIMITS.title);
    if (version === undefined || title === undefined) return { error: "invalid_input" };
    const rows = rowsOf(state);
    const own = rows.filter((r) => r.documentId === work.documentId);
    const old = own.find(
      (r) => r.title === title && r.versions.length === 1 && sameBytes(r.versions[0]!, version),
    );
    if (old !== undefined) {
      return {
        ...OK,
        body: { drawing: headOf(old), version: versionOf(old.versions[0]!), created: false },
      };
    }
    if (own.length >= DRAWING_MAX_DRAWINGS) return { error: "invalid_input" };
    const row: Row = {
      id: idOf(rows.length + 1),
      documentId: work.documentId,
      title,
      createdAt: at,
      versions: [version],
    };
    rows.push(row);
    return { ...OK, body: { drawing: headOf(row), version: versionOf(version), created: true } };
  },
  "student.drawings.get": ({ state, account, params }) => {
    if (account === null) return { error: "unauthorized" };
    const work = ownWork(state, params.assignmentId, account.id);
    if (work === undefined) return { error: "not_found" };
    return { ...OK, body: listOf(state, work) as never };
  },
  "student.drawing-versions.post": ({ state, account, params, body, now }) => {
    if (account === null) return { error: "unauthorized" };
    const row = rowsOf(state).find((r) => r.id === params.drawingId?.toLowerCase());
    const work = state.works.find((w) => w.documentId === row?.documentId);
    if (row === undefined || work === undefined || work.studentId !== account.id)
      return { error: "not_found" };
    if (work.state === "submitted") return { error: "already_submitted" };
    const newest = row.versions.at(-1)!;
    const version = versionFrom(body, newest.version + 1, account.id, now.toISOString());
    if (version === undefined) return { error: "invalid_input" };
    if (sameBytes(newest, version)) {
      return { ...OK, body: { drawing: headOf(row), version: versionOf(newest), created: false } };
    }
    if (body.expectedVersion !== newest.version) return { error: "conflict" };
    if (row.versions.length >= DRAWING_MAX_VERSIONS) return { error: "invalid_input" };
    row.versions.push(version);
    return { ...OK, body: { drawing: headOf(row), version: versionOf(version), created: true } };
  },
  "teacher.drawings.get": ({ state, account, params }) => {
    if (account === null) return { error: "unauthorized" };
    const work = state.works.find(
      (w) =>
        w.assignmentId === params.assignmentId.toLowerCase() &&
        w.studentId === params.studentId.toLowerCase(),
    );
    if (work === undefined || readerOf(state, work, account) !== "teacher")
      return { error: "not_found" };
    return { ...OK, body: listOf(state, work) as never };
  },
  "work.drawing-file.get": ({ state, account, params }) => {
    if (account === null) return { error: "unauthorized" };
    const found = readVersion(state, account, params);
    if (found === undefined) return { error: "not_found" };
    return {
      ...OK,
      body: {
        drawing: headOf(found.row),
        version: versionOf(found.version),
        contentBase64: found.version.file.bytes.toString("base64"),
      },
    };
  },
  "work.drawing-display.get": ({ state, account, params }) => {
    if (account === null) return { error: "unauthorized" };
    const found = readVersion(state, account, params);
    if (found?.version.display == null) return { error: "not_found" };
    return {
      ...OK,
      body: {
        drawing: headOf(found.row),
        version: versionOf(found.version),
        contentBase64: found.version.display.bytes.toString("base64"),
      },
    };
  },
};
