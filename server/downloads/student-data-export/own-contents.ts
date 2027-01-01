// TEH-140: what a person put into their works beside the submitted texts, as
// files of the package of all own works: the pictures, every version of the
// drawings, the research attachments and every saved version of the text. A
// file is stored by its attachment, so it belongs to an assignment; it goes to
// the first listed work of that assignment. A file that cannot be written is a
// named gap beside its description, never a failure of the package. The bytes
// come from the injected storage and are written only when their hash is the
// recorded one. The original file name stays in the manifest: a name in the ZIP
// is made of a number, so it never depends on what a person called their file.
import { createHash } from "node:crypto";

import type { ZipEntry } from "../export/index.ts";

/** An uploaded file as the database describes it. */
export type OwnWorksFile = {
  mediaType: string;
  byteSize: number;
  sha256: string;
  storageRef: string;
};
export type OwnWorksPicture = OwnWorksFile & {
  assignmentId: string;
  attachmentId: string;
  pixelWidth: number | null;
  pixelHeight: number | null;
};
/** One version of a drawing; instants here are whole minutes. */
export type OwnWorksDrawingVersion = OwnWorksFile & {
  assignmentId: string;
  drawingId: string;
  title: string;
  version: number;
  summary: string | null;
  savedAt: string;
  fileName: string;
  /** null when the file is its own image. */
  preview: OwnWorksFile | null;
};
/** One version of the description of a research attachment; the file is the same in all of them. */
export type OwnWorksResearchAttachment = OwnWorksFile & {
  assignmentId: string;
  attachmentId: string;
  kind: string;
  fileName: string;
  version: number;
  title: string;
  authors: readonly string[];
  year: number | null;
  versionLabel: string | null;
  description: string | null;
  license: string | null;
  included: boolean;
  savedAt: string;
};
/** One saved version of an individual work. */
export type OwnWorksVersion = {
  documentId: string;
  revision: number;
  savedAt: string;
  contentSha256: string;
  name: string | null;
  restoredFromRevision: number | null;
  submitted: boolean;
  /** null when the texts of the history are over their limit. */
  body: string | null;
};
export type OwnWorksFiles = {
  pictures: readonly OwnWorksPicture[];
  drawings: readonly OwnWorksDrawingVersion[];
  researchAttachments: readonly OwnWorksResearchAttachment[];
};

/** Reads the bytes of an uploaded file; the adapter is server/http/attachments. */
export type OwnWorksFileStorage = { read(storageRef: string): Promise<Uint8Array> };

/** The bytes of the uploaded files in one package, counted with OWN_WORKS_FILE_OVERHEAD for each. */
export const OWN_WORKS_FILES_MAX_BYTES = 256 * 1024 * 1024;
/** Counted for every file, so many small ones are bounded too (a ZIP has at most 65,535 entries). */
export const OWN_WORKS_FILE_OVERHEAD = 8 * 1024;

export type OwnWorksFileGap = "missing" | "changed" | "over_limit";
type Written = { file: string | null; gap: OwnWorksFileGap | null };
type Put = (file: OwnWorksFile, name: string) => Promise<Written>;

const encoder = new TextEncoder();
const compare = (x: string, y: string) => (x < y ? -1 : x > y ? 1 : 0);
const pad = (n: number, width: number) => String(n).padStart(width, "0");

const EXTENSION: Readonly<Record<string, string>> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/svg+xml": "svg",
  // The image of a DWG or DXF drawing can be a PDF.
  "application/pdf": "pdf",
};
const extensionOfType = (mediaType: string) => EXTENSION[mediaType] ?? "bin";
const extensionOfName = (fileName: string) =>
  /\.([a-z0-9]{1,8})$/i.exec(fileName)?.[1]!.toLowerCase() ?? "bin";

/** The values grouped by a key, the groups in code-point order of the key. */
function grouped<T>(values: readonly T[], key: (value: T) => string): [string, T[]][] {
  const groups = new Map<string, T[]>();
  for (const value of values) {
    const group = groups.get(key(value));
    if (group === undefined) groups.set(key(value), [value]);
    else group.push(value);
  }
  return [...groups].sort(([a], [b]) => compare(a, b));
}

/** Reads and checks files while the shared limit lasts, and adds them to `entries`. */
export function ownWorksFileWriter(
  entries: ZipEntry[],
  storage: OwnWorksFileStorage | null,
  maxBytes: number,
): Put {
  let left = maxBytes;
  return async (file, name) => {
    if (storage === null) return { file: null, gap: "missing" };
    const cost = file.byteSize + OWN_WORKS_FILE_OVERHEAD;
    if (cost > left) return { file: null, gap: "over_limit" };
    let data: Uint8Array;
    try {
      data = await storage.read(file.storageRef);
    } catch {
      return { file: null, gap: "missing" };
    }
    if (
      data.byteLength !== file.byteSize ||
      createHash("sha256").update(data).digest("hex") !== file.sha256
    )
      return { file: null, gap: "changed" };
    left -= cost;
    entries.push({ name, data });
    return { file: name, gap: null };
  };
}

const described = (file: OwnWorksFile) => ({
  mediaType: file.mediaType,
  bytes: file.byteSize,
  sha256: file.sha256,
});

/** The files of one assignment under `folder`, as the manifest lists them. */
export async function ownWorksFilesOf(
  files: OwnWorksFiles,
  assignmentId: string,
  folder: string,
  put: Put,
) {
  const here = <T extends { assignmentId: string }>(rows: readonly T[]) =>
    rows.filter((row) => row.assignmentId === assignmentId);
  const pictures = [];
  for (const [at, [, [picture]]] of grouped(here(files.pictures), (p) => p.attachmentId).entries())
    pictures.push({
      attachmentId: picture!.attachmentId,
      ...described(picture!),
      pixelWidth: picture!.pixelWidth,
      pixelHeight: picture!.pixelHeight,
      ...(await put(
        picture!,
        `${folder}/slike/${pad(at + 1, 3)}.${extensionOfType(picture!.mediaType)}`,
      )),
    });

  const researchAttachments = [];
  for (const [at, [, rows]] of grouped(
    here(files.researchAttachments),
    (r) => r.attachmentId,
  ).entries()) {
    const descriptions = [...rows].sort((a, b) => a.version - b.version);
    const first = descriptions[0]!;
    researchAttachments.push({
      attachmentId: first.attachmentId,
      kind: first.kind,
      fileName: first.fileName,
      ...described(first),
      ...(await put(
        first,
        `${folder}/prilozi/${pad(at + 1, 3)}.${extensionOfName(first.fileName)}`,
      )),
      descriptions: descriptions.map((d) => ({
        version: d.version,
        title: d.title,
        authors: d.authors,
        year: d.year,
        versionLabel: d.versionLabel,
        description: d.description,
        license: d.license,
        included: d.included,
        savedAt: d.savedAt,
      })),
    });
  }

  const drawings = [];
  for (const [at, [, rows]] of grouped(here(files.drawings), (d) => d.drawingId).entries()) {
    const versions = [];
    // The newest first: when the limit is reached, an older version is the one left out.
    for (const drawing of [...rows].sort((a, b) => b.version - a.version)) {
      const stem = `${folder}/crtezi/${pad(at + 1, 3)}-v${pad(drawing.version, 3)}`;
      versions.unshift({
        version: drawing.version,
        summary: drawing.summary,
        savedAt: drawing.savedAt,
        fileName: drawing.fileName,
        ...described(drawing),
        ...(await put(drawing, `${stem}.${extensionOfName(drawing.fileName)}`)),
        preview:
          drawing.preview === null
            ? null
            : {
                ...described(drawing.preview),
                ...(await put(
                  drawing.preview,
                  `${stem}-prikaz.${extensionOfType(drawing.preview.mediaType)}`,
                )),
              },
      });
    }
    drawings.push({ drawingId: rows[0]!.drawingId, title: rows[0]!.title, versions });
  }
  return { pictures, drawings, researchAttachments };
}

/** The assignments with files that no listed work took, in code-point order. */
export const assignmentsWithFiles = (files: OwnWorksFiles): string[] =>
  [
    ...new Set(
      [...files.pictures, ...files.drawings, ...files.researchAttachments].map(
        (file) => file.assignmentId,
      ),
    ),
  ].sort(compare);

/**
 * The saved versions of one work under `folder`: a list in the order of the
 * revisions and the text of each. The time is to the minute and nothing says
 * how much a version changed. null when the work has no saved version.
 */
export function ownWorksHistoryOf(
  versions: readonly OwnWorksVersion[],
  folder: string,
  entries: ZipEntry[],
  textFile: (body: string, stem: string) => string,
): { file: string; versions: number; texts: number } | null {
  if (versions.length === 0) return null;
  let texts = 0;
  const listed = [...versions]
    .sort((a, b) => a.revision - b.revision)
    .map((version) => {
      let file: string | null = null;
      if (version.body !== null) {
        file = textFile(version.body, pad(version.revision, 6));
        entries.push({
          name: `${folder}/povijest/${file}`,
          data: encoder.encode(version.body),
        });
        texts += 1;
      }
      return {
        revision: version.revision,
        savedAt: version.savedAt,
        sha256: version.contentSha256,
        name: version.name,
        restoredFromRevision: version.restoredFromRevision,
        submitted: version.submitted,
        file,
        gap: version.body === null ? "over_limit" : null,
      };
    });
  entries.push({
    name: `${folder}/povijest/popis.json`,
    data: encoder.encode(`${JSON.stringify({ versions: listed }, null, 2)}\n`),
  });
  return { file: "povijest/popis.json", versions: listed.length, texts };
}
