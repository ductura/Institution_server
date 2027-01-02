import { createHash, randomUUID } from "node:crypto";

import {
  createResearchAttachments,
  type ResearchAttachment,
  type ResearchAttachmentAdd,
  type ResearchPackage,
  type WithActor,
  bytesMatchMediaType,
  checkResearchAttachmentDescription,
  isResearchAttachmentKind,
  mediaTypeOfFileName,
  RESEARCH_ATTACHMENT_MAX_BYTES,
  researchAttachmentCitation,
  researchAttachmentManifestSha256,
  type ResearchAttachmentDescription,
  type ResearchAttachmentKind,
} from "../../database/index.ts";
import type { AttachmentStorage } from "../attachments/index.ts";
import { checkStoredPackage, type PackageKind } from "../../import/index.ts";
import { parseJson } from "../index.ts";

/** TEH-151: the package each of these types must really be. */
const PACKAGE_OF: ReadonlyMap<string, PackageKind> = new Map([
  ["application/zip", "zip"],
  ["application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "xlsx"],
  ["application/vnd.openxmlformats-officedocument.wordprocessingml.document", "docx"],
  ["application/vnd.oasis.opendocument.spreadsheet", "ods"],
]);

type AddRefusal = Exclude<ResearchAttachmentAdd, { status: "added" }>;
class Refused extends Error {
  readonly result: AddRefusal;

  constructor(result: AddRefusal) {
    super(result.status);
    this.result = result;
  }
}

const sha256 = (bytes: Buffer): string => createHash("sha256").update(bytes).digest("hex");

function citationOf(kind: ResearchAttachmentKind, description: ResearchAttachmentDescription) {
  return researchAttachmentCitation({ kind, ...description });
}

/** The wire form of one file (research-attachments-v1): never the storage reference. */
export function attachmentBody(record: ResearchAttachment) {
  return {
    attachmentId: record.id,
    kind: record.kind,
    fileName: record.fileName,
    mediaType: record.mediaType,
    byteSize: record.byteSize,
    sha256: record.sha256,
    createdAt: record.createdAt,
    version: record.version,
    describedAt: record.describedAt,
    description: { ...record.description, authors: [...record.description.authors] },
    citation: citationOf(record.kind, record.description),
  };
}

/** The wire form of the package of a submission, with the digest of its manifest. */
export function packageBody(pack: ResearchPackage) {
  const attachments = pack.attachments.map((item) => ({
    attachmentId: item.id,
    kind: item.kind,
    fileName: item.fileName,
    mediaType: item.mediaType,
    byteSize: item.byteSize,
    sha256: item.sha256,
    version: item.version,
    description: { ...item.description, authors: [...item.description.authors] },
    citation: citationOf(item.kind, item.description),
  }));
  const manifestSha256 =
    pack.submittedAt === null
      ? null
      : researchAttachmentManifestSha256(
          pack.submittedAt,
          pack.attachments.map((item) => ({
            attachmentId: item.id,
            kind: item.kind,
            fileName: item.fileName,
            mediaType: item.mediaType,
            byteSize: item.byteSize,
            sha256: item.sha256,
            version: item.version,
            title: item.description.title,
            authors: item.description.authors,
            year: item.description.year,
            versionLabel: item.description.versionLabel,
            license: item.description.license,
          })),
        );
  return { state: pack.state, submittedAt: pack.submittedAt, manifestSha256, attachments };
}

export type UploadInput = {
  readonly kind: unknown;
  readonly fileName: unknown;
  readonly contentBase64: string;
  readonly description: unknown;
};

export function createResearchAttachmentService(withActor: WithActor, storage: AttachmentStorage) {
  const attachments = createResearchAttachments(withActor);

  async function verifiedBytes(record: ResearchAttachment): Promise<Buffer> {
    const bytes = await storage.read(record.storageRef);
    if (bytes.length !== record.byteSize || sha256(bytes) !== record.sha256) {
      throw new Error("research attachment bytes do not match their record");
    }
    return bytes;
  }

  return {
    async upload(token: string, assignmentId: string, input: UploadInput) {
      const bytes = Buffer.from(input.contentBase64, "base64");
      if (bytes.length > RESEARCH_ATTACHMENT_MAX_BYTES)
        return { status: "body_too_large" } as const;
      const description = checkResearchAttachmentDescription(input.description);
      const mediaType =
        typeof input.fileName === "string" ? mediaTypeOfFileName(input.fileName) : undefined;
      if (
        description === undefined ||
        mediaType === undefined ||
        !isResearchAttachmentKind(input.kind) ||
        typeof input.fileName !== "string" ||
        bytes.toString("base64") !== input.contentBase64 ||
        !bytesMatchMediaType(bytes, mediaType) ||
        // A .json file must also be one JSON text (strict UTF-8, no BOM); at most 10 MiB.
        (mediaType === "application/json" && !parseJson(bytes).ok)
      ) {
        return { status: "invalid_input" } as const;
      }
      const packageKind = PACKAGE_OF.get(mediaType);
      const checked = packageKind === undefined ? "ok" : checkStoredPackage(bytes, packageKind);
      if (checked === "too_large") return { status: "body_too_large" } as const;
      if (checked !== "ok") return { status: "invalid_input" } as const;
      const kind = input.kind;
      const fileName = input.fileName;
      try {
        return await withActor(token, async (tx) => {
          // The RPC checks access, the lock and the bounds before storage is
          // touched; the transaction stays open until the bytes exist, so an
          // I/O error rolls the rows back.
          const result = await createResearchAttachments((_token, run) => run(tx)).add(token, {
            assignmentId,
            kind,
            fileName,
            mediaType,
            byteSize: bytes.length,
            sha256: sha256(bytes),
            storageRef: randomUUID(),
            description,
          });
          if (result.status !== "added") throw new Refused(result);
          if (result.created) await storage.put(result.attachment.storageRef, bytes);
          else await verifiedBytes(result.attachment);
          return {
            status: "ok",
            body: { attachment: attachmentBody(result.attachment), created: result.created },
          } as const;
        });
      } catch (error) {
        if (error instanceof Refused) return error.result;
        throw error;
      }
    },
    async describe(token: string, attachmentId: string, expectedVersion: number, input: unknown) {
      const description = checkResearchAttachmentDescription(input);
      if (description === undefined) return { status: "invalid_input" } as const;
      const result = await attachments.describe(token, attachmentId, expectedVersion, description);
      if (result.status !== "described") return result;
      return { status: "ok", body: { attachment: attachmentBody(result.attachment) } } as const;
    },
    async list(token: string, assignmentId: string, studentId: string | null) {
      const result = await attachments.list(token, assignmentId, studentId);
      if (result.status !== "read") return result;
      return {
        status: "ok",
        body: {
          attachments: result.attachments.map(attachmentBody),
          submission: packageBody(result.submission),
        },
      } as const;
    },
    async read(token: string, attachmentId: string) {
      const result = await attachments.read(token, attachmentId);
      if (result.status !== "read") return result;
      const bytes = await verifiedBytes(result.attachment);
      return {
        status: "ok",
        body: {
          attachment: attachmentBody(result.attachment),
          contentBase64: bytes.toString("base64"),
        },
      } as const;
    },
  };
}

export type ResearchAttachmentService = ReturnType<typeof createResearchAttachmentService>;
