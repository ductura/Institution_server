import { createHash, randomUUID } from "node:crypto";

import {
  createWorkDrawings,
  drawingMediaTypeOfFileName,
  isDwg,
  isDxf,
  isPdf,
  WORK_DRAWING_MAX_BYTES,
  WORK_DRAWING_PREVIEW_MAX_BYTES,
  WORK_DRAWING_SVG_MAX_BYTES,
  type WithActor,
  type WorkDrawing,
  type WorkDrawingMediaType,
  type WorkDrawingPreviewType,
  type WorkDrawingStored,
  type WorkDrawingUpload,
  type WorkDrawingVersion,
  type WorkDrawingWrite,
} from "../../database/index.ts";
import { sanitizeSvg } from "../../import/index.ts";
import { type AttachmentStorage, imageDetails, withoutMetadata } from "../attachments/index.ts";

// PRILOG-CRTEZ-VERZIJE-SRV: the service behind the drawing routes. Every type
// comes from the file name and the bytes, never from the client: a DWG, DXF or
// PDF must be that file (server/domain/work-drawings), a PNG is stored without
// its metadata (as the images of a work, DAN-1121) and an SVG only as the
// sanitized file (as SLIKA-SVG-SRV). DWG and DXF are never drawn, so they come
// with an image (PDF, PNG or SVG); a PDF, PNG or SVG is its own image.

type Refusal = Exclude<WorkDrawingWrite, { status: "recorded" }>;
class Refused extends Error {
  readonly result: Refusal;

  constructor(result: Refusal) {
    super(result.status);
    this.result = result;
  }
}

const INVALID = { status: "invalid_input" } as const;
const sha256 = (bytes: Buffer): string => createHash("sha256").update(bytes).digest("hex");
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** Strict standard Base64 (the contract's pattern holds; the round trip rejects a non-canonical tail). */
function decoded(base64: string): Buffer | undefined {
  const bytes = Buffer.from(base64, "base64");
  return bytes.length > 0 && bytes.toString("base64") === base64 ? bytes : undefined;
}

/** The PNG without its metadata, when the bytes are a whole PNG whose size survives the rewrite. */
function cleanPng(bytes: Buffer): Buffer | undefined {
  const image = imageDetails(bytes);
  if (image?.mediaType !== "image/png") return undefined;
  const kept = withoutMetadata(bytes, "image/png");
  const after = kept === undefined ? undefined : imageDetails(kept);
  return after?.pixelWidth === image.pixelWidth && after.pixelHeight === image.pixelHeight
    ? kept
    : undefined;
}

/** The sanitized SVG, at most 512 KiB before and after. */
function cleanSvg(bytes: Buffer): Buffer | undefined {
  if (bytes.length > WORK_DRAWING_SVG_MAX_BYTES) return undefined;
  const sanitized = sanitizeSvg(bytes)?.bytes;
  return sanitized !== undefined && sanitized.length <= WORK_DRAWING_SVG_MAX_BYTES
    ? sanitized
    : undefined;
}

/** The bytes to store for a file of the type, or undefined when the bytes are not that file. */
function storedBytes(bytes: Buffer, mediaType: WorkDrawingMediaType): Buffer | undefined {
  switch (mediaType) {
    case "image/vnd.dwg":
      return isDwg(bytes) ? bytes : undefined;
    case "image/vnd.dxf":
      return isDxf(bytes) ? bytes : undefined;
    case "application/pdf":
      return isPdf(bytes) ? bytes : undefined;
    case "image/png":
      return cleanPng(bytes);
    case "image/svg+xml":
      return cleanSvg(bytes);
  }
}

/** The image shown for a DWG or DXF: its type from its bytes (PDF, PNG or else SVG). */
function previewOf(
  bytes: Buffer,
): { mediaType: WorkDrawingPreviewType; bytes: Buffer } | undefined {
  if (bytes.length > WORK_DRAWING_PREVIEW_MAX_BYTES) return undefined;
  if (isPdf(bytes)) return { mediaType: "application/pdf", bytes };
  if (bytes.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE)) {
    const png = cleanPng(bytes);
    return png === undefined ? undefined : { mediaType: "image/png", bytes: png };
  }
  const svg = cleanSvg(bytes);
  return svg === undefined ? undefined : { mediaType: "image/svg+xml", bytes: svg };
}

const isPreviewType = (type: WorkDrawingMediaType): type is WorkDrawingPreviewType =>
  type === "image/svg+xml" || type === "application/pdf" || type === "image/png";

export type UploadInput = {
  readonly summary: string | null;
  readonly fileName: string;
  readonly contentBase64: string;
  readonly previewBase64: string | null;
};

type Prepared = {
  readonly upload: WorkDrawingUpload;
  readonly fileBytes: Buffer;
  readonly previewBytes: Buffer;
};

/** The checked upload with its storage references, or undefined for an input the contract allows but the rules refuse. */
function prepare(input: UploadInput): Prepared | undefined {
  const mediaType = drawingMediaTypeOfFileName(input.fileName);
  const received = decoded(input.contentBase64);
  if (
    mediaType === undefined ||
    received === undefined ||
    received.length > WORK_DRAWING_MAX_BYTES
  ) {
    return undefined;
  }
  const fileBytes = storedBytes(received, mediaType);
  if (fileBytes === undefined) return undefined;
  const file: WorkDrawingStored<WorkDrawingMediaType> = {
    mediaType,
    byteSize: fileBytes.length,
    sha256: sha256(fileBytes),
    storageRef: randomUUID(),
  };
  if (input.previewBase64 === null) {
    // Only a PDF, PNG or SVG is its own image.
    if (!isPreviewType(mediaType)) return undefined;
    return {
      upload: {
        summary: input.summary,
        fileName: input.fileName,
        file,
        preview: { ...file, mediaType },
      },
      fileBytes,
      previewBytes: fileBytes,
    };
  }
  // A separate image only for a DWG or DXF, which are never drawn.
  if (isPreviewType(mediaType)) return undefined;
  const previewReceived = decoded(input.previewBase64);
  const preview = previewReceived === undefined ? undefined : previewOf(previewReceived);
  if (preview === undefined) return undefined;
  return {
    upload: {
      summary: input.summary,
      fileName: input.fileName,
      file,
      preview: {
        mediaType: preview.mediaType,
        byteSize: preview.bytes.length,
        sha256: sha256(preview.bytes),
        storageRef: randomUUID(),
      },
    },
    fileBytes,
    previewBytes: preview.bytes,
  };
}

const sameStored = (a: WorkDrawingStored<string>, b: WorkDrawingStored<string>): boolean =>
  a.storageRef === b.storageRef;

/** The wire form of one version (work-drawings-v1): never a storage reference. */
export function versionBody(version: WorkDrawingVersion) {
  return {
    versionId: version.versionId,
    version: version.version,
    summary: version.summary,
    authorId: version.authorId,
    createdAt: version.createdAt,
    file: {
      fileName: version.fileName,
      mediaType: version.file.mediaType,
      byteSize: version.file.byteSize,
      sha256: version.file.sha256,
    },
    preview: {
      mediaType: version.preview.mediaType,
      byteSize: version.preview.byteSize,
      sha256: version.preview.sha256,
      sameAsFile: sameStored(version.file, version.preview),
    },
  };
}

export function drawingBody(drawing: WorkDrawing) {
  return {
    drawingId: drawing.drawingId,
    title: drawing.title,
    createdAt: drawing.createdAt,
    versions: drawing.versions.map(versionBody),
  };
}

export function createWorkDrawingService(withActor: WithActor, storage: AttachmentStorage) {
  const drawings = createWorkDrawings(withActor);

  async function verifiedBytes(stored: WorkDrawingStored<string>): Promise<Buffer> {
    const bytes = await storage.read(stored.storageRef);
    if (bytes.length !== stored.byteSize || sha256(bytes) !== stored.sha256) {
      throw new Error("work drawing bytes do not match their record");
    }
    // Only a file the sanitizer would leave as it is reaches a reader as SVG.
    if (stored.mediaType === "image/svg+xml" && !cleanSvg(bytes)?.equals(bytes)) {
      throw new Error("work drawing SVG is not sanitized");
    }
    return bytes;
  }

  /**
   * Records and stores a checked upload. The RPC checks access, the lock and the
   * bounds before storage is touched; the transaction stays open until the bytes
   * exist, so an I/O error rolls the rows back. A retry answered by the rows
   * already there stores nothing and checks the stored bytes instead.
   */
  async function record(
    token: string,
    prepared: Prepared,
    write: (port: ReturnType<typeof createWorkDrawings>) => Promise<WorkDrawingWrite>,
    answered: (drawing: WorkDrawing) => WorkDrawingVersion,
  ) {
    try {
      return await withActor(token, async (tx) => {
        const result = await write(createWorkDrawings((_token, run) => run(tx)));
        if (result.status !== "recorded") throw new Refused(result);
        const version = answered(result.drawing);
        if (result.created) {
          await storage.put(version.file.storageRef, prepared.fileBytes);
          if (!sameStored(version.file, version.preview)) {
            await storage.put(version.preview.storageRef, prepared.previewBytes);
          }
        } else {
          await verifiedBytes(version.file);
          await verifiedBytes(version.preview);
        }
        return {
          status: "ok",
          body: { drawing: drawingBody(result.drawing), created: result.created },
        } as const;
      });
    } catch (error) {
      if (error instanceof Refused) return error.result;
      throw error;
    }
  }

  return {
    async create(token: string, assignmentId: string, title: string, input: UploadInput) {
      const prepared = prepare(input);
      if (prepared === undefined) return INVALID;
      return record(
        token,
        prepared,
        (port) => port.add(token, assignmentId, title, prepared.upload),
        (drawing) => drawing.versions.at(-1)!,
      );
    },
    async addVersion(
      token: string,
      drawingId: string,
      expectedVersion: number,
      input: UploadInput,
    ) {
      const prepared = prepare(input);
      if (prepared === undefined || input.summary === null) return INVALID;
      return record(
        token,
        prepared,
        (port) => port.addVersion(token, drawingId, expectedVersion, prepared.upload),
        (drawing) => drawing.versions[0]!,
      );
    },
    async list(token: string, assignmentId: string, studentId: string | null) {
      const result = await drawings.list(token, assignmentId, studentId);
      if (result.status !== "read") return result;
      return { status: "ok", body: { drawings: result.drawings.map(drawingBody) } } as const;
    },
    async preview(token: string, versionId: string) {
      const result = await drawings.read(token, versionId);
      if (result.status !== "read") return result;
      const bytes = await verifiedBytes(result.record.version.preview);
      return {
        status: "ok",
        body: {
          drawingId: result.record.drawingId,
          version: versionBody(result.record.version),
          previewBase64: bytes.toString("base64"),
        },
      } as const;
    },
    async file(token: string, versionId: string) {
      const result = await drawings.read(token, versionId);
      if (result.status !== "read") return result;
      const bytes = await verifiedBytes(result.record.version.file);
      return {
        status: "ok",
        body: {
          drawingId: result.record.drawingId,
          version: versionBody(result.record.version),
          contentBase64: bytes.toString("base64"),
        },
      } as const;
    },
  };
}

export type WorkDrawingService = ReturnType<typeof createWorkDrawingService>;
