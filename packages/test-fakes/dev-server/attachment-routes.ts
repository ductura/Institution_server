// Work image attachments on the dev fake server (work.attachments.post and
// work.attachments.get, SRV-10C): the student uploads a PNG or JPEG of an own
// assignment in Base64, the student and the teachers of its course read it
// back. The type is told from the file signature, never from the claim of the
// client. The real rules are the SRV-10B functions and server/http/attachments.
// SLIKA-SVG-SRV: an SVG goes through work.attachments-svg.post and .get and is
// stored only as the real sanitizer writes it; the PNG/JPEG read answers 404 for it.
// ED-POB-142-SRV: the student names a blurred copy through work.attachments-blurs.post; a teacher then
// reads the newest copy in place of the original, unless a document submitted before the first copy names it.
import { createHash } from "node:crypto";

import { sanitizeSvg } from "../../../server/import/index.ts";

import type { Handlers } from "./server.ts";
import { courseOfWork, courseTeachers, type Attachment, type State } from "./state.ts";

const MAX_BYTES = 5 * 1024 * 1024;
// The bounds of one work, as in server/database/work-attachments.
const WORK_MAX_BYTES = 100 * 1024 * 1024;
const WORK_MAX_COUNT = 200;
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function mediaTypeOf(bytes: Buffer): "image/png" | "image/jpeg" | null {
  if (bytes.length > PNG.length && bytes.subarray(0, PNG.length).equals(PNG)) return "image/png";
  if (bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return "image/jpeg";
  }
  return null;
}

const SVG = "image/svg+xml";

/** The attachment when the account is the student of its work or a teacher of the course. */
function readable(state: State, accountId: string, attachmentId: string) {
  const attachment = state.attachments.find((a) => a.id === attachmentId);
  const work = state.works.find((w) => w.documentId === attachment?.documentId);
  if (attachment === undefined || work === undefined) return undefined;
  const course = courseOfWork(state, work);
  const allowed =
    work.studentId === accountId ||
    (course !== undefined && courseTeachers(course).includes(accountId));
  return allowed ? attachment : undefined;
}

/** The blurs that replaced the picture, oldest first: of an original all, of a copy those after it. */
function laterCopies(state: State, attachmentId: string) {
  const at = state.attachmentBlurs.findIndex((b) => b.copyId === attachmentId);
  const original = state.attachmentBlurs[at]?.originalId ?? attachmentId;
  return state.attachmentBlurs.slice(at + 1).filter((b) => b.originalId === original);
}

/** Whether a submission made before the picture was first replaced names it: such a version does not change. */
function submittedBefore(state: State, documentId: string, attachmentId: string): boolean {
  const work = state.works.find((w) => w.documentId === documentId);
  const first = laterCopies(state, attachmentId)[0];
  if (first === undefined || typeof work?.submittedAt !== "string") return false;
  return (
    Date.parse(work.submittedAt) < Date.parse(first.createdAt) &&
    (work.submittedDocument?.includes(`"${attachmentId}"`) ?? false)
  );
}

/** The attachment a reader gets: the student the one asked for, anyone else its newest blurred copy. */
function servedTo(state: State, accountId: string, asked: Attachment): Attachment {
  const work = state.works.find((w) => w.documentId === asked.documentId);
  if (work?.studentId === accountId || submittedBefore(state, asked.documentId, asked.id)) {
    return asked;
  }
  const copy = laterCopies(state, asked.id).at(-1);
  return state.attachments.find((a) => a.id === copy?.copyId) ?? asked;
}

/** The nth attachment id (the fake counts, so a scenario can name the first). */
const idOf = (n: number): string => `00000000-0000-4000-8000-a${String(n).padStart(11, "0")}`;

export const ATTACHMENT_HANDLERS: Handlers = {
  "work.attachments.post": ({ state, account, params, body }) => {
    if (account === null) return { error: "unauthorized" };
    const work = state.works.find(
      (w) => w.assignmentId === params.assignmentId.toLowerCase() && w.studentId === account.id,
    );
    if (work === undefined) return { error: "not_found" };
    const bytes = Buffer.from(body.imageBase64, "base64");
    const mediaType = mediaTypeOf(bytes);
    if (mediaType === null || bytes.length > MAX_BYTES) return { error: "invalid_input" };
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    const old = state.attachments.find(
      (a) => a.documentId === work.documentId && a.sha256 === sha256,
    );
    const attachment = old ?? {
      id: idOf(state.attachments.length + 1),
      documentId: work.documentId,
      sha256,
      mediaType,
      bytes,
    };
    if (old === undefined) state.attachments.push(attachment);
    return {
      status: 200,
      headers: { "cache-control": "private, no-store" },
      body: {
        attachmentId: attachment.id,
        attachmentSha256: sha256,
        mediaType,
        byteSize: bytes.length,
        pixelWidth: null,
        pixelHeight: null,
        created: old === undefined,
      },
    };
  },
  "work.attachments-usage.get": ({ state, account, params }) => {
    if (account === null) return { error: "unauthorized" };
    const work = state.works.find(
      (w) => w.assignmentId === params.assignmentId.toLowerCase() && w.studentId === account.id,
    );
    if (work === undefined) return { error: "not_found" };
    const own = state.attachments.filter((a) => a.documentId === work.documentId);
    return {
      status: 200,
      headers: { "cache-control": "private, no-store" },
      body: {
        usedBytes: own.reduce((sum, a) => sum + a.bytes.length, 0),
        count: own.length,
        maxBytes: WORK_MAX_BYTES,
        maxCount: WORK_MAX_COUNT,
      },
    };
  },
  "work.attachments-blurs.post": ({ state, account, params, body, now }) => {
    if (account === null) return { error: "unauthorized" };
    const work = state.works.find(
      (w) => w.assignmentId === params.assignmentId.toLowerCase() && w.studentId === account.id,
    );
    const { copyAttachmentId: copyId, originalAttachmentId: originalId } = body;
    const own = (id: string) =>
      state.attachments.find((a) => a.id === id && a.documentId === work?.documentId);
    if (copyId === originalId) return { error: "invalid_input" };
    const pair = [own(copyId), ...(originalId === null ? [] : [own(originalId)])];
    if (work === undefined || pair.includes(undefined)) return { error: "not_found" };
    const known = state.attachmentBlurs.find((b) => b.copyId === copyId);
    if (
      known === undefined
        ? pair.some((a) => a?.mediaType === SVG) ||
          state.attachmentBlurs.some(
            (b) => b.originalId === copyId || (b.copyId === originalId && b.originalId !== null),
          )
        : known.originalId !== originalId
    ) {
      return { error: "invalid_input" };
    }
    if (known === undefined) {
      state.attachmentBlurs.push({ copyId, originalId, createdAt: now.toISOString() });
    }
    return {
      status: 200,
      headers: { "cache-control": "private, no-store" },
      body: {
        copyAttachmentId: copyId,
        originalAttachmentId: originalId,
        created: known === undefined,
      },
    };
  },
  "work.attachments-blurs.get": ({ state, account, params }) => {
    if (account === null) return { error: "unauthorized" };
    const work = state.works.find(
      (w) => w.assignmentId === params.assignmentId.toLowerCase() && w.studentId === account.id,
    );
    if (work === undefined) return { error: "not_found" };
    const own = new Set(
      state.attachments.filter((a) => a.documentId === work.documentId).map((a) => a.id),
    );
    return {
      status: 200,
      headers: { "cache-control": "private, no-store" },
      body: {
        blurs: state.attachmentBlurs
          .filter((b) => own.has(b.copyId))
          .map(({ copyId, originalId, createdAt }) => ({
            copyAttachmentId: copyId,
            originalAttachmentId: originalId,
            originalInSubmittedVersion:
              originalId !== null && submittedBefore(state, work.documentId, originalId),
            createdAt,
          })),
      },
    };
  },
  // TEH-88: the fake stores a picture as received, so nothing was taken out of it.
  "work.attachments-origins.get": ({ state, account, params }) => {
    if (account === null) return { error: "unauthorized" };
    const work = state.works.find(
      (w) => w.assignmentId === params.assignmentId.toLowerCase() && w.studentId === account.id,
    );
    if (work === undefined) return { error: "not_found" };
    return {
      status: 200,
      headers: { "cache-control": "private, no-store" },
      body: {
        origins: state.attachments
          .filter((a) => a.documentId === work.documentId && a.mediaType !== SVG)
          .map(({ id, sha256 }) => ({
            attachmentId: id,
            originalSha256: sha256,
            takenAt: null,
            removed: [],
          })),
      },
    };
  },
  "work.attachments.get": ({ state, account, params }) => {
    if (account === null) return { error: "unauthorized" };
    const asked = readable(state, account.id, params.attachmentId);
    if (asked === undefined || asked.mediaType === SVG) return { error: "not_found" };
    const attachment = servedTo(state, account.id, asked);
    const blurred = state.attachmentBlurs.some((b) => b.copyId === attachment.id);
    return {
      status: 200,
      headers: { "cache-control": "private, no-store" },
      body: {
        attachmentId: asked.id,
        ...(blurred ? { blurred: true as const } : {}),
        attachmentSha256: attachment.sha256,
        mediaType: attachment.mediaType,
        byteSize: attachment.bytes.length,
        pixelWidth: null,
        pixelHeight: null,
        imageBase64: attachment.bytes.toString("base64"),
      },
    };
  },
  "work.attachments-svg.post": ({ state, account, params, body }) => {
    if (account === null) return { error: "unauthorized" };
    const work = state.works.find(
      (w) => w.assignmentId === params.assignmentId.toLowerCase() && w.studentId === account.id,
    );
    if (work === undefined) return { error: "not_found" };
    const svg = sanitizeSvg(Buffer.from(body.svgBase64, "base64"));
    if (svg === undefined) return { error: "invalid_input" };
    const sha256 = createHash("sha256").update(svg.bytes).digest("hex");
    const old = state.attachments.find(
      (a) => a.documentId === work.documentId && a.sha256 === sha256,
    );
    const attachment = old ?? {
      id: idOf(state.attachments.length + 1),
      documentId: work.documentId,
      sha256,
      mediaType: SVG,
      bytes: svg.bytes,
    };
    if (old === undefined) state.attachments.push(attachment);
    return {
      status: 200,
      headers: { "cache-control": "private, no-store" },
      body: {
        attachmentId: attachment.id,
        attachmentSha256: sha256,
        mediaType: SVG,
        byteSize: svg.bytes.length,
        pixelWidth: svg.pixelWidth,
        pixelHeight: svg.pixelHeight,
        created: old === undefined,
        removedParts: svg.removedParts,
      },
    };
  },
  "work.attachments-svg.get": ({ state, account, params }) => {
    if (account === null) return { error: "unauthorized" };
    const attachment = readable(state, account.id, params.attachmentId);
    if (attachment === undefined || attachment.mediaType !== SVG) return { error: "not_found" };
    const svg = sanitizeSvg(attachment.bytes);
    return {
      status: 200,
      headers: { "cache-control": "private, no-store" },
      body: {
        attachmentId: attachment.id,
        attachmentSha256: attachment.sha256,
        mediaType: SVG,
        byteSize: attachment.bytes.length,
        pixelWidth: svg?.pixelWidth ?? null,
        pixelHeight: svg?.pixelHeight ?? null,
        svgBase64: attachment.bytes.toString("base64"),
      },
    };
  },
};
