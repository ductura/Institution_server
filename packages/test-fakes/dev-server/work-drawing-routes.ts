// Work drawings on the dev fake server (PRILOG-CRTEZ-VERZIJE-SRV): technical
// drawings of an own work as versioned attachments, each version with the image
// shown for it. The real rules are in server/http/work-drawings; the fake keeps
// one small in-memory list per state and does not look into the bytes beyond a
// magic-number check of the separate image. Every drawing here is invented.
import { createHash } from "node:crypto";

import type { Handlers } from "./server.ts";
import { readerOf, type State, type Work } from "./state.ts";

type FileType =
  "image/vnd.dwg" | "image/vnd.dxf" | "image/svg+xml" | "application/pdf" | "image/png";
type PreviewType = "image/svg+xml" | "application/pdf" | "image/png";
type Version = {
  id: string;
  version: number;
  summary: string | null;
  authorId: string;
  createdAt: string;
  /** The last segment of the record when the version was added (R-11). */
  afterSegmentHash: string | null;
  fileName: string;
  mediaType: FileType;
  bytes: Buffer;
  previewType: PreviewType;
  previewBytes: Buffer;
  sameAsFile: boolean;
};
type Drawing = {
  id: string;
  documentId: string;
  title: string;
  createdAt: string;
  versions: Version[];
};

const MAX_BYTES = 16 * 1024 * 1024;
const MAX_PREVIEW_BYTES = 8 * 1024 * 1024;
const MAX_VERSIONS = 100;
const BY_EXTENSION: Record<string, FileType> = {
  dwg: "image/vnd.dwg",
  dxf: "image/vnd.dxf",
  svg: "image/svg+xml",
  pdf: "application/pdf",
  png: "image/png",
};

// Keyed by the works array: a reset of the fake replaces it, and the drawings go too.
const DRAWINGS = new WeakMap<object, { drawings: Drawing[]; next: number }>();
const storeOf = (state: State) => {
  const store = DRAWINGS.get(state.works) ?? { drawings: [], next: 1 };
  DRAWINGS.set(state.works, store);
  return store;
};
const idOf = (n: number): string => `00000000-0000-4000-8000-d${String(n).padStart(11, "0")}`;
const sha = (data: Buffer): string => createHash("sha256").update(data).digest("hex");

const lastSegmentHash = (work: Work): string | null => {
  const last = work.segments.at(-1);
  return last === undefined ? null : sha(Buffer.from(last, "utf8"));
};

const typeOfFileName = (fileName: string): FileType | undefined =>
  BY_EXTENSION[fileName.slice(fileName.lastIndexOf(".") + 1).toLowerCase()];

function previewTypeOf(bytes: Buffer): PreviewType | undefined {
  if (bytes.subarray(0, 4).toString("latin1") === "%PDF") return "application/pdf";
  if (bytes.subarray(1, 4).toString("latin1") === "PNG") return "image/png";
  if (bytes.subarray(0, 1).toString("latin1") === "<") return "image/svg+xml";
  return undefined;
}

const shapeVersion = (v: Version) => ({
  versionId: v.id,
  version: v.version,
  summary: v.summary,
  authorId: v.authorId,
  createdAt: v.createdAt,
  file: {
    fileName: v.fileName,
    mediaType: v.mediaType,
    byteSize: v.bytes.length,
    sha256: sha(v.bytes),
  },
  preview: {
    mediaType: v.previewType,
    byteSize: v.previewBytes.length,
    sha256: sha(v.previewBytes),
    sameAsFile: v.sameAsFile,
  },
});

const shape = (d: Drawing) => ({
  drawingId: d.id,
  title: d.title,
  createdAt: d.createdAt,
  versions: [...d.versions].reverse().map(shapeVersion),
});

/** The newest version of each drawing of a work, as the elements of its submission (TEH-54). */
export const newestDrawingsOf = (state: State, documentId: string) =>
  storeOf(state)
    .drawings.filter((d) => d.documentId === documentId)
    .map((d) => {
      const { fileName, version, bytes } = d.versions.at(-1)!;
      return { kind: "drawing" as const, name: fileName, version, sha256: sha(bytes) };
    });

const answer = (body: object) => ({
  status: 200 as const,
  headers: { "cache-control": "no-store" },
  body: body as never,
});

const workOf = (state: State, assignmentId: string, studentId: string): Work | undefined =>
  state.works.find(
    (w) => w.assignmentId === assignmentId.toLowerCase() && w.studentId === studentId,
  );

type Upload = { fileName: string; contentBase64: string; previewBase64: string | null };

// The file and its image from an upload, or undefined when the pair is not valid.
function readUpload(body: Upload) {
  const mediaType = typeOfFileName(body.fileName);
  const bytes = Buffer.from(body.contentBase64, "base64");
  if (mediaType === undefined || bytes.length === 0 || bytes.length > MAX_BYTES) return undefined;
  const needsImage = mediaType === "image/vnd.dwg" || mediaType === "image/vnd.dxf";
  if (!needsImage) {
    if (body.previewBase64 !== null) return undefined;
    return { mediaType, bytes, previewType: mediaType, previewBytes: bytes, sameAsFile: true };
  }
  if (body.previewBase64 === null) return undefined;
  const previewBytes = Buffer.from(body.previewBase64, "base64");
  const previewType = previewTypeOf(previewBytes);
  if (previewType === undefined || previewBytes.length > MAX_PREVIEW_BYTES) return undefined;
  return { mediaType, bytes, previewType, previewBytes, sameAsFile: false };
}

const sameContent = (v: Version, u: NonNullable<ReturnType<typeof readUpload>>): boolean =>
  v.bytes.equals(u.bytes) && v.previewBytes.equals(u.previewBytes);

const versionById = (state: State, versionId: string) => {
  for (const drawing of storeOf(state).drawings) {
    const version = drawing.versions.find((v) => v.id === versionId.toLowerCase());
    if (version !== undefined) return { drawing, version };
  }
  return undefined;
};

function readableVersion(state: State, account: Parameters<typeof readerOf>[2], versionId: string) {
  const found = versionById(state, versionId);
  const work = state.works.find((w) => w.documentId === found?.drawing.documentId);
  if (found === undefined || readerOf(state, work, account) === null) return undefined;
  return found;
}

export const WORK_DRAWING_HANDLERS: Handlers = {
  "student.work-drawings.post": ({ state, account, params, body, now }) => {
    if (account === null) return { error: "unauthorized" };
    const work = workOf(state, params.assignmentId, account.id);
    if (work === undefined) return { error: "not_found" };
    if (work.state === "submitted") return { error: "already_submitted" };
    const upload = readUpload(body);
    if (upload === undefined) return { error: "invalid_input" };
    const store = storeOf(state);
    const old = store.drawings.find(
      (d) =>
        d.documentId === work.documentId &&
        d.versions.length === 1 &&
        sameContent(d.versions[0]!, upload),
    );
    if (old !== undefined) return answer({ drawing: shape(old), created: false });
    const at = now.toISOString();
    const drawing: Drawing = {
      id: idOf(store.next++),
      documentId: work.documentId,
      title: body.title,
      createdAt: at,
      versions: [],
    };
    drawing.versions.push({
      id: idOf(store.next++),
      version: 1,
      summary: body.summary,
      authorId: account.id,
      createdAt: at,
      afterSegmentHash: lastSegmentHash(work),
      fileName: body.fileName,
      ...upload,
    });
    store.drawings.push(drawing);
    return answer({ drawing: shape(drawing), created: true });
  },
  "student.work-drawing-versions.post": ({ state, account, params, body, now }) => {
    if (account === null) return { error: "unauthorized" };
    const store = storeOf(state);
    const drawing = store.drawings.find((d) => d.id === params.drawingId.toLowerCase());
    const work = state.works.find((w) => w.documentId === drawing?.documentId);
    if (drawing === undefined || work === undefined || work.studentId !== account.id)
      return { error: "not_found" };
    if (work.state === "submitted") return { error: "already_submitted" };
    const upload = readUpload(body);
    if (upload === undefined) return { error: "invalid_input" };
    const newest = drawing.versions[drawing.versions.length - 1]!;
    if (
      newest.version === body.expectedVersion + 1 &&
      newest.summary === body.summary &&
      sameContent(newest, upload)
    )
      return answer({ drawing: shape(drawing), created: false });
    if (body.expectedVersion !== newest.version || newest.version >= MAX_VERSIONS)
      return { error: "conflict" };
    drawing.versions.push({
      id: idOf(store.next++),
      version: newest.version + 1,
      summary: body.summary,
      authorId: account.id,
      createdAt: now.toISOString(),
      afterSegmentHash: lastSegmentHash(work),
      fileName: body.fileName,
      ...upload,
    });
    return answer({ drawing: shape(drawing), created: true });
  },
  "student.work-drawings.get": ({ state, account, params }) => {
    if (account === null) return { error: "unauthorized" };
    const work = workOf(state, params.assignmentId, account.id);
    if (work === undefined) return { error: "not_found" };
    const drawings = storeOf(state).drawings.filter((d) => d.documentId === work.documentId);
    return answer({ drawings: drawings.map(shape) });
  },
  "teacher.work-drawings.get": ({ state, account, params }) => {
    if (account === null) return { error: "unauthorized" };
    const work = workOf(state, params.assignmentId, params.studentId.toLowerCase());
    if (work === undefined || readerOf(state, work, account) !== "teacher")
      return { error: "not_found" };
    const drawings = storeOf(state).drawings.filter((d) => d.documentId === work.documentId);
    return answer({ drawings: drawings.map(shape) });
  },
  "work.work-drawing-preview.get": ({ state, account, params }) => {
    if (account === null) return { error: "unauthorized" };
    const found = readableVersion(state, account, params.versionId);
    if (found === undefined) return { error: "not_found" };
    return answer({
      drawingId: found.drawing.id,
      version: shapeVersion(found.version),
      previewBase64: found.version.previewBytes.toString("base64"),
    });
  },
  "work.work-drawing-file.get": ({ state, account, params }) => {
    if (account === null) return { error: "unauthorized" };
    const found = readableVersion(state, account, params.versionId);
    if (found === undefined) return { error: "not_found" };
    return answer({
      drawingId: found.drawing.id,
      version: shapeVersion(found.version),
      contentBase64: found.version.bytes.toString("base64"),
    });
  },
  // R-11: in the order the versions were added; the ids count up across the drawings.
  "work.replay-drawing-versions.get": ({ state, account, params }) => {
    if (account === null) return { error: "unauthorized" };
    const work = state.works.find((w) => w.documentId === params.documentId);
    if (work === undefined || readerOf(state, work, account) === null)
      return { error: "not_found" };
    const drawingVersions = storeOf(state)
      .drawings.filter((d) => d.documentId === work.documentId)
      .flatMap((d) => d.versions.map((v) => ({ d, v })))
      .sort((a, b) => a.v.id.localeCompare(b.v.id))
      .map(({ d, v }) => ({
        afterSegmentHash: v.afterSegmentHash,
        drawingId: d.id,
        versionId: v.id,
        title: d.title,
        version: v.version,
        summary: v.summary,
        preview: {
          mediaType: v.previewType,
          byteSize: v.previewBytes.length,
          sha256: sha(v.previewBytes),
        },
      }));
    return answer({ drawingVersions });
  },
};
