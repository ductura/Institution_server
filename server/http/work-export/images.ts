import type { TeacherWork, WorkAttachments } from "../../database/index.ts";
import type { ExportImageFile, WorkImageLoader } from "../../downloads/index.ts";

export type ScopedImageLoader = (token: string, documentId: string) => WorkImageLoader;

/** The caller must be allowed to read this exact work, not just some work
 * containing an attachment with the supplied id. The list is scoped to the
 * assignment and owner, and readImage independently checks the session again.
 * The work and its owner go by what the session was shown: the teacher port
 * answers for exactly the work it was asked for, or not at all.
 */
export function workImageLoader(
  attachments: Pick<WorkAttachments, "assignmentOfWork" | "list">,
  teacher: TeacherWork,
  readImage: (token: string, id: string) => Promise<ExportImageFile | null>,
): ScopedImageLoader {
  return (token, documentId) => async (bindings) => {
    const images = new Map<string, ExportImageFile>();
    if (!bindings.length) return images;
    let assignmentId = await attachments.assignmentOfWork(token, documentId);
    let studentId: string | null = null;
    if (assignmentId === null) {
      const result = await teacher.get(token, documentId);
      if (result.status !== "ok") return images;
      assignmentId = result.work.assignmentId;
      studentId = result.work.studentId;
    }
    const listed = await attachments.list(token, assignmentId, studentId);
    if (listed.status !== "read") return images;
    const requested = new Set(bindings.map((b) => b.id + ":" + b.sha256));
    // Iterating the authorized list bounds I/O to one read per attachment
    // (at most 200, 100 MiB total). Never read a target from the document directly.
    for (const file of listed.attachments) {
      if (file.mediaType !== "image/png" && file.mediaType !== "image/jpeg") continue;
      if (!requested.has(file.id + ":" + file.sha256)) continue;
      const image = await readImage(token, file.id);
      // Shorter than recorded when the reader is sent the image without its metadata.
      const size = image?.bytes.byteLength ?? 0;
      if (image && size > 0 && size <= file.byteSize) images.set(file.id, image);
    }
    return images;
  };
}
