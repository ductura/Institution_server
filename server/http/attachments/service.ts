import { createHash, randomUUID } from "node:crypto";

import {
  createWorkAttachments,
  type WithActor,
  type WorkAttachment,
  type WorkAttachmentAdd,
  type WorkAttachmentOriginInput,
  type WorkAttachmentRecord,
  WORK_ATTACHMENT_MAX_BYTES,
  WORK_ATTACHMENT_SVG_MAX_BYTES,
  WORK_ATTACHMENTS_MAX_BYTES,
  WORK_ATTACHMENTS_MAX_COUNT,
} from "../../database/index.ts";
import { sanitizeSvg } from "../../import/index.ts";

import { imageDetails } from "./image.ts";
import { withoutMetadata } from "./metadata.ts";
import { type DroppedPart, pictureOrigin } from "./origin.ts";
import type { AttachmentStorage } from "./storage.ts";

type AddRefusal = Exclude<WorkAttachmentAdd, { status: "added" }>;
type Origin = Omit<WorkAttachmentOriginInput, "attachmentId">;
class Refused extends Error {
  readonly result: AddRefusal;

  constructor(result: AddRefusal) {
    super(result.status);
    this.result = result;
  }
}

const sha256 = (bytes: Buffer): string => createHash("sha256").update(bytes).digest("hex");
const SVG = "image/svg+xml";

function attachmentFields(record: WorkAttachment) {
  return {
    attachmentId: record.id,
    attachmentSha256: record.sha256,
    mediaType: record.mediaType,
    byteSize: record.byteSize,
    pixelWidth: record.pixelWidth,
    pixelHeight: record.pixelHeight,
  };
}

/**
 * The bytes for this reader. While the names of an assignment are withheld, a picture is sent
 * without what its author wrote about it and without the metadata of the file; the hash and the
 * size then describe the bytes sent. A file with nothing to leave out is sent as stored.
 * Undefined when it cannot be read well enough to do that.
 */
function forReader(record: WorkAttachmentRecord, stored: Buffer) {
  if (!record.namesWithheld) return { fields: attachmentFields(record), bytes: stored };
  const bytes =
    record.mediaType === SVG
      ? sanitizeSvg(stored, { descriptions: false })?.bytes
      : withoutMetadata(stored, record.mediaType);
  if (bytes === undefined) return undefined;
  const sent = { ...record, byteSize: bytes.length, sha256: sha256(bytes) };
  return { fields: attachmentFields(sent), bytes };
}

export function createAttachments(withActor: WithActor, storage: AttachmentStorage) {
  const attachments = createWorkAttachments(withActor);

  async function verifiedBytes(attachment: WorkAttachment): Promise<Buffer> {
    const bytes = await storage.read(attachment.storageRef);
    if (bytes.length !== attachment.byteSize || sha256(bytes) !== attachment.sha256) {
      throw new Error("attachment bytes do not match their record");
    }
    return bytes;
  }

  /**
   * Records and stores bytes already checked. The RPC checks access and quota before
   * touching storage; the same transaction stays open until the bytes exist, so an
   * I/O error rolls back the row. What the file received said about itself is noted with it.
   */
  async function store(
    token: string,
    assignmentId: string,
    bytes: Buffer,
    details: {
      mediaType: WorkAttachment["mediaType"];
      pixelWidth: number | null;
      pixelHeight: number | null;
    },
    origin?: Origin,
  ) {
    try {
      return await withActor(token, async (tx) => {
        const own = createWorkAttachments((_token, run) => run(tx));
        const result = await own.add(token, {
          assignmentId,
          ...details,
          byteSize: bytes.length,
          sha256: sha256(bytes),
          storageRef: randomUUID(),
        });
        if (result.status !== "added") throw new Refused(result);
        const { attachment, created } = result;
        if (created) await storage.put(attachment.storageRef, bytes);
        else await verifiedBytes(attachment);
        if (origin !== undefined) {
          const noted = await own.addOrigin(token, { attachmentId: attachment.id, ...origin });
          if (noted.status !== "added") throw new Refused(noted);
        }
        return { status: "ok", attachment, created } as const;
      });
    } catch (error) {
      if (error instanceof Refused) return error.result;
      throw error;
    }
  }

  return {
    /** The assignment of the caller's own work by its document id, or null. */
    assignmentOfWork: (token: string, documentId: string) =>
      attachments.assignmentOfWork(token, documentId),
    async upload(token: string, assignmentId: string, imageBase64: string) {
      const received = Buffer.from(imageBase64, "base64");
      if (received.length > WORK_ATTACHMENT_MAX_BYTES) {
        return { status: "body_too_large" } as const;
      }
      const image = imageDetails(received);
      if (image === undefined || received.toString("base64") !== imageBase64) {
        return { status: "invalid_input" } as const;
      }
      // Only the image without location and other metadata is stored, hashed and returned.
      const dropped: DroppedPart[] = [];
      const bytes = withoutMetadata(received, image.mediaType, dropped);
      const kept = bytes === undefined ? undefined : imageDetails(bytes);
      if (
        bytes === undefined ||
        kept?.pixelWidth !== image.pixelWidth ||
        kept.pixelHeight !== image.pixelHeight
      ) {
        return { status: "invalid_input" } as const;
      }
      const stored = await store(token, assignmentId, bytes, image, {
        originalSha256: sha256(received),
        ...pictureOrigin(dropped, !bytes.equals(received)),
      });
      if (stored.status !== "ok") return stored;
      return {
        status: "ok",
        body: { ...attachmentFields(stored.attachment), created: stored.created },
      } as const;
    },
    /**
     * SLIKA-SVG-SRV: only the sanitized file is stored, hashed and answered, never the
     * bytes received. A file that is not one whole SVG within the bounds is invalid_input.
     */
    async uploadSvg(
      token: string,
      assignmentId: string,
      svgBase64: string,
      /** The faculty's image limit; the stored (sanitized) bytes fit min(this, 512 KiB). */
      maxBytes: number = WORK_ATTACHMENT_SVG_MAX_BYTES,
    ) {
      const received = Buffer.from(svgBase64, "base64");
      if (received.length > WORK_ATTACHMENT_SVG_MAX_BYTES) {
        return { status: "body_too_large" } as const;
      }
      if (received.toString("base64") !== svgBase64) return { status: "invalid_input" } as const;
      const svg = sanitizeSvg(received);
      if (svg === undefined) return { status: "invalid_input" } as const;
      if (svg.bytes.length > Math.min(maxBytes, WORK_ATTACHMENT_SVG_MAX_BYTES)) {
        return { status: "body_too_large" } as const;
      }
      const stored = await store(token, assignmentId, svg.bytes, {
        mediaType: SVG,
        pixelWidth: svg.pixelWidth,
        pixelHeight: svg.pixelHeight,
      });
      if (stored.status !== "ok") return stored;
      const fields = attachmentFields(stored.attachment);
      if (fields.mediaType !== SVG) throw new Error("stored attachment is not the SVG");
      return {
        status: "ok",
        body: {
          ...fields,
          mediaType: SVG,
          created: stored.created,
          removedParts: svg.removedParts,
        },
      } as const;
    },
    /**
     * SL-1: what the caller's own images of a work take of its bound. Every stored
     * attachment counts, also one the text no longer shows, as it does when one is added.
     */
    async usage(token: string, assignmentId: string) {
      const result = await attachments.list(token, assignmentId, null);
      if (result.status !== "read") return result;
      return {
        status: "ok",
        body: {
          usedBytes: result.attachments.reduce((sum, { byteSize }) => sum + byteSize, 0),
          count: result.attachments.length,
          maxBytes: WORK_ATTACHMENTS_MAX_BYTES,
          maxCount: WORK_ATTACHMENTS_MAX_COUNT,
        },
      } as const;
    },
    /** ED-POB-142-SRV: from now on whoever else may read the work gets the copy, except where a version submitted before the first copy names the original. */
    async addBlur(
      token: string,
      assignmentId: string,
      link: { copyAttachmentId: string; originalAttachmentId: string | null },
    ) {
      const result = await attachments.addBlur(token, {
        assignmentId,
        copyId: link.copyAttachmentId,
        originalId: link.originalAttachmentId,
      });
      if (result.status !== "added") return result;
      const { copyAttachmentId, originalAttachmentId } = link;
      return {
        status: "ok",
        body: { copyAttachmentId, originalAttachmentId, created: result.created },
      } as const;
    },
    async blurs(token: string, assignmentId: string) {
      const result = await attachments.listBlurs(token, assignmentId);
      if (result.status !== "read") return result;
      return {
        status: "ok",
        body: {
          blurs: result.blurs.map((blur) => ({
            copyAttachmentId: blur.copyId,
            originalAttachmentId: blur.originalId,
            originalInSubmittedVersion: blur.originalInSubmission,
            createdAt: blur.createdAt,
          })),
        },
      } as const;
    },
    /** TEH-88: what the files of the caller's own pictures said about themselves. No one else is told. */
    async origins(token: string, assignmentId: string) {
      const result = await attachments.listOrigins(token, assignmentId);
      if (result.status !== "read") return result;
      return { status: "ok", body: { origins: result.origins } } as const;
    },
    /**
     * A PNG or JPEG. An SVG is not_found here, so this route, the slides export and
     * every other reader of raster bytes never meet one (SLIKA-SVG-SRV).
     */
    async read(token: string, attachmentId: string) {
      const result = await attachments.read(token, attachmentId);
      if (result.status !== "read") return result;
      const { mediaType } = result.attachment;
      if (mediaType === SVG) return { status: "not_found" } as const;
      const sent = forReader(result.attachment, await verifiedBytes(result.attachment));
      if (sent === undefined) return { status: "not_found" } as const;
      return {
        status: "ok",
        body: {
          ...sent.fields,
          // Said by the author, never checked here: the reader learns that the picture is a blurred copy.
          ...(result.attachment.blurred ? { blurred: true as const } : {}),
          mediaType,
          imageBase64: sent.bytes.toString("base64"),
        },
      } as const;
    },
    /** A sanitized SVG; a PNG or JPEG is not_found here. */
    async readSvg(token: string, attachmentId: string) {
      const result = await attachments.read(token, attachmentId);
      if (result.status !== "read") return result;
      if (result.attachment.mediaType !== SVG) return { status: "not_found" } as const;
      const bytes = await verifiedBytes(result.attachment);
      // Served only when the stored bytes are exactly what the sanitizer writes: a row
      // whose bytes did not come through uploadSvg (the RPC alone does not sanitize) is
      // an error, never a file handed to a reader.
      if (sanitizeSvg(bytes)?.bytes.equals(bytes) !== true) {
        throw new Error("stored SVG is not sanitized");
      }
      const sent = forReader(result.attachment, bytes);
      if (sent === undefined) return { status: "not_found" } as const;
      return {
        status: "ok",
        body: {
          ...sent.fields,
          mediaType: SVG,
          svgBase64: sent.bytes.toString("base64"),
        },
      } as const;
    },
  };
}
