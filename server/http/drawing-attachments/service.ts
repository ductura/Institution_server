// PRILOG-CRTEZ-VERZIJE-SRV: the service behind the drawing routes. It decodes
// the Base64 of the file and the display image, derives each format from the
// bytes (never from the name or a media type), checks a PNG's dimensions,
// then records the version through the port and stores the bytes inside the
// same transaction, so an I/O error rolls the rows back. A DWG is stored
// exactly as uploaded: never read further, edited or converted.
import { createHash, randomUUID } from "node:crypto";

import {
  createDrawingAttachments,
  DRAWING_DISPLAY_MAX_BYTES,
  DRAWING_MAX_BYTES,
  DRAWING_MEDIA_TYPES,
  DRAWING_TEXT_LIMITS,
  type DrawingDisplayFormat,
  type DrawingFile,
  type DrawingFormat,
  drawingFileNameFits,
  drawingFormatOf,
  drawingText,
  type DrawingVersion,
  type DrawingVersionInput,
  type DrawingWrite,
  isDrawingDisplayFormat,
  type WithActor,
} from "../../database/index.ts";
import { type AttachmentStorage, imageDetails } from "../attachments/index.ts";

type WriteRefusal = Exclude<DrawingWrite, { status: "added" }>;
class Refused extends Error {
  readonly result: WriteRefusal;

  constructor(result: WriteRefusal) {
    super(result.status);
    this.result = result;
  }
}

const sha256 = (bytes: Buffer): string => createHash("sha256").update(bytes).digest("hex");

/** The wire form of one version (drawing-attachments-v1): never a storage reference. */
export function versionBody(version: DrawingVersion) {
  return {
    version: version.version,
    fileName: version.fileName,
    format: version.file.format,
    mediaType: DRAWING_MEDIA_TYPES[version.file.format],
    byteSize: version.file.byteSize,
    sha256: version.file.sha256,
    display:
      version.display === null
        ? null
        : {
            format: version.display.format,
            mediaType: DRAWING_MEDIA_TYPES[version.display.format],
            byteSize: version.display.byteSize,
            sha256: version.display.sha256,
          },
    summary: version.summary,
    recordedBy: version.recordedBy,
    recordedAt: version.recordedAt,
  };
}

/** The bytes of standard Base64 when they round-trip exactly; else undefined. */
function decoded(base64: string): Buffer | undefined {
  const bytes = Buffer.from(base64, "base64");
  return bytes.length > 0 && bytes.toString("base64") === base64 ? bytes : undefined;
}

/** The format of the bytes, with a PNG's dimensions inside the image limits. */
function formatOf(bytes: Buffer): DrawingFormat | undefined {
  const format = drawingFormatOf(bytes);
  if (format === "png" && imageDetails(bytes)?.mediaType !== "image/png") return undefined;
  return format;
}

export type VersionUpload = {
  readonly fileName: string;
  readonly contentBase64: string;
  readonly displayContentBase64: string | null;
  readonly summary: string;
};

/** What the routes log of an upload: closed fields only. */
export type DrawingUploaded = {
  readonly format: DrawingFormat;
  readonly hasDisplay: boolean;
  readonly newDrawing: boolean;
  readonly created: boolean;
};

type Prepared = {
  readonly input: DrawingVersionInput;
  readonly bytes: Buffer;
  readonly displayBytes: Buffer | null;
};

/** The checked files of a version, or the refusal. Nothing is stored yet. */
function prepare(upload: VersionUpload): Prepared | { status: "body_too_large" | "invalid_input" } {
  const bytes = decoded(upload.contentBase64);
  const displayBytes =
    upload.displayContentBase64 === null ? null : decoded(upload.displayContentBase64);
  if (bytes === undefined || displayBytes === undefined) return { status: "invalid_input" };
  if (
    bytes.length > DRAWING_MAX_BYTES ||
    (displayBytes !== null && displayBytes.length > DRAWING_DISPLAY_MAX_BYTES)
  ) {
    return { status: "body_too_large" };
  }
  const format = formatOf(bytes);
  const displayFormat = displayBytes === null ? null : formatOf(displayBytes);
  const summary = drawingText(upload.summary, DRAWING_TEXT_LIMITS.summary);
  if (
    format === undefined ||
    displayFormat === undefined ||
    (displayFormat !== null && !isDrawingDisplayFormat(displayFormat)) ||
    !drawingFileNameFits(upload.fileName, format) ||
    summary === undefined
  ) {
    return { status: "invalid_input" };
  }
  const file: DrawingFile = {
    format,
    byteSize: bytes.length,
    sha256: sha256(bytes),
    storageRef: randomUUID(),
  };
  const display: DrawingFile<DrawingDisplayFormat> | null =
    displayBytes === null
      ? null
      : {
          format: displayFormat as DrawingDisplayFormat,
          byteSize: displayBytes.length,
          sha256: sha256(displayBytes),
          storageRef: randomUUID(),
        };
  return { input: { fileName: upload.fileName, file, display, summary }, bytes, displayBytes };
}

export function createDrawingAttachmentService(
  withActor: WithActor,
  storage: AttachmentStorage,
  onUploaded: (uploaded: DrawingUploaded) => void = () => undefined,
) {
  const drawings = createDrawingAttachments(withActor);

  async function verified(file: DrawingFile<string>): Promise<Buffer> {
    const bytes = await storage.read(file.storageRef);
    if (bytes.length !== file.byteSize || sha256(bytes) !== file.sha256) {
      throw new Error("drawing bytes do not match their record");
    }
    return bytes;
  }

  /** Records through `write` inside one transaction, then stores or verifies the bytes. */
  async function record(
    token: string,
    prepared: Prepared,
    newDrawing: boolean,
    write: (
      port: ReturnType<typeof createDrawingAttachments>,
      input: DrawingVersionInput,
    ) => Promise<DrawingWrite>,
  ) {
    try {
      const result = await withActor(token, async (tx) => {
        // The RPC checks access, the lock and the bounds before storage is
        // touched; the transaction stays open until the bytes exist.
        const added = await write(
          createDrawingAttachments((_token, run) => run(tx)),
          prepared.input,
        );
        if (added.status !== "added") throw new Refused(added);
        const { version } = added;
        if (added.created) {
          await storage.put(version.file.storageRef, prepared.bytes);
          if (version.display !== null && prepared.displayBytes !== null) {
            await storage.put(version.display.storageRef, prepared.displayBytes);
          }
        } else {
          await verified(version.file);
          if (version.display !== null) await verified(version.display);
        }
        return added;
      });
      onUploaded({
        format: result.version.file.format,
        hasDisplay: result.version.display !== null,
        newDrawing: newDrawing && result.created,
        created: result.created,
      });
      return {
        status: "ok",
        body: {
          drawing: {
            drawingId: result.drawingId,
            title: result.title,
            createdAt: result.createdAt,
          },
          version: versionBody(result.version),
          created: result.created,
        },
      } as const;
    } catch (error) {
      if (error instanceof Refused) return error.result;
      throw error;
    }
  }

  async function readFile(
    token: string,
    drawingId: string,
    version: number,
    which: "file" | "display",
  ) {
    const result = await drawings.read(token, drawingId, version);
    if (result.status !== "read") return result;
    const { record } = result;
    const file = which === "file" ? record.version.file : record.version.display;
    if (file === null) return { status: "not_found" } as const;
    const bytes = await verified(file);
    return {
      status: "ok",
      body: {
        drawing: {
          drawingId: record.drawingId,
          title: record.title,
          createdAt: record.createdAt,
        },
        version: versionBody(record.version),
        contentBase64: bytes.toString("base64"),
      },
    } as const;
  }

  return {
    async add(token: string, assignmentId: string, title: string, upload: VersionUpload) {
      const checkedTitle = drawingText(title, DRAWING_TEXT_LIMITS.title);
      const prepared = prepare(upload);
      if ("status" in prepared) return prepared;
      if (checkedTitle === undefined) return { status: "invalid_input" } as const;
      return record(token, prepared, true, (port, input) =>
        port.add(token, assignmentId, checkedTitle, input),
      );
    },
    async addVersion(
      token: string,
      drawingId: string,
      expectedVersion: number,
      upload: VersionUpload,
    ) {
      const prepared = prepare(upload);
      if ("status" in prepared) return prepared;
      return record(token, prepared, false, (port, input) =>
        port.addVersion(token, drawingId, expectedVersion, input),
      );
    },
    async list(token: string, assignmentId: string, studentId: string | null) {
      const result = await drawings.list(token, assignmentId, studentId);
      if (result.status !== "read") return result;
      return {
        status: "ok",
        body: {
          drawings: result.drawings.map((drawing) => ({
            drawingId: drawing.id,
            title: drawing.title,
            createdAt: drawing.createdAt,
            versions: drawing.versions.map(versionBody),
          })),
        },
      } as const;
    },
    file: (token: string, drawingId: string, version: number) =>
      readFile(token, drawingId, version, "file"),
    display: (token: string, drawingId: string, version: number) =>
      readFile(token, drawingId, version, "display"),
  };
}

export type DrawingAttachmentService = ReturnType<typeof createDrawingAttachmentService>;
