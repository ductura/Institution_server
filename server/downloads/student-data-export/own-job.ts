// NF-S-IZVOZ-SVE-SRV: one pass of the job of a person's own exports in the
// worker. For each approved self export, oldest first: read the person's
// works (the clerk's reads for the submitted texts, receipts, codes and
// notes, the self reads for the works, their last saved version, evidence,
// declarations, keys, uploaded files and saved versions), build the package of all the works, store it, then
// mark the export ready. The person already holds the link (the web process
// made it and returned it once; only its hash is in the database), so nothing
// is delivered and no token is made here. The package is stored before the
// export is ready, so a ready link always has a package; a crash in between
// leaves the export approved and the next pass builds it again.
//
// One export failing does not stop the others; the pass reports closed
// reasons only, never an id, a token or content.
import type { StudentDataExportJobPort } from "./job.ts";
import type { OwnWorksFiles, OwnWorksVersion } from "./own-contents.ts";
import {
  buildOwnWorksPackage,
  type OwnWork,
  type OwnWorksDeclaration,
  type OwnWorksKey,
  type OwnWorksPackageOptions,
  type OwnWorksPrint,
  type OwnWorksSubmission,
} from "./own-package.ts";

/** The worker's port of the self exports (the adapter is server/database/student-data-export/own.ts). */
export type OwnStudentDataExportJobPort = Pick<StudentDataExportJobPort, "contents"> & {
  ownToPrepare(): Promise<
    { status: "ok"; exportIds: readonly string[] } | { status: "unavailable" }
  >;
  ownReads(exportId: string): Promise<
    | {
        status: "ok";
        reads: {
          works: readonly OwnWork[];
          submissionDocuments: readonly {
            submissionId: string;
            documentId: string;
            artifactSha256: string;
            print: OwnWorksPrint;
          }[];
          declarations: readonly OwnWorksDeclaration[];
          keys: readonly OwnWorksKey[];
          versions: readonly OwnWorksVersion[];
        } & OwnWorksFiles;
      }
    | { status: "unavailable" }
  >;
  markOwnReady(
    exportId: string,
  ): Promise<{ status: "ok"; expiresAt: string } | { status: "conflict" | "unavailable" }>;
};

export type OwnStudentDataExportFailure =
  | "own_list_unavailable"
  | "own_contents_unavailable"
  | "own_submission_unmatched"
  | "own_package_refused"
  | "own_storage_failed"
  | "own_mark_conflict"
  | "own_mark_unavailable";

export type OwnStudentDataExportJobDeps = {
  readonly exports: OwnStudentDataExportJobPort;
  readonly storage: { put(exportId: string, bytes: Uint8Array): Promise<void> };
  readonly options: OwnWorksPackageOptions;
};

export type OwnStudentDataExportPass = {
  readonly ready: number;
  readonly failures: readonly OwnStudentDataExportFailure[];
};

export async function runOwnStudentDataExportPass(
  deps: OwnStudentDataExportJobDeps,
): Promise<OwnStudentDataExportPass> {
  const list = await deps.exports.ownToPrepare();
  if (list.status !== "ok") return { ready: 0, failures: ["own_list_unavailable"] };
  let ready = 0;
  const failures: OwnStudentDataExportFailure[] = [];
  for (const exportId of list.exportIds) {
    const outcome = await prepare(deps, exportId);
    if (outcome === "ready") ready += 1;
    else failures.push(outcome);
  }
  return { ready, failures };
}

async function prepare(
  deps: OwnStudentDataExportJobDeps,
  exportId: string,
): Promise<"ready" | OwnStudentDataExportFailure> {
  const [read, own] = await Promise.all([
    deps.exports.contents(exportId),
    deps.exports.ownReads(exportId),
  ]);
  if (read.status !== "ok" || own.status !== "ok") return "own_contents_unavailable";
  // The self read gives the document of each submission, the clerk's read its
  // text and receipt. Both follow one rule (a team's submission is the
  // person's only if made while they were a member, C-23), and the clerk's read
  // must have every submission of the self read.
  const documents = new Map(own.reads.submissionDocuments.map((d) => [d.submissionId, d]));
  const submissions: OwnWorksSubmission[] = [];
  for (const submission of read.contents.submissions) {
    const document = documents.get(submission.submissionId);
    if (document === undefined) continue;
    submissions.push({
      submissionId: submission.submissionId,
      documentId: document.documentId,
      assignmentId: submission.assignmentId,
      revision: submission.revision,
      requestedAt: submission.requestedAt,
      artifactSha256: document.artifactSha256,
      body: submission.body,
      print: document.print,
      receipt: submission.receipt,
      confirmationCode: submission.confirmationCode,
      elements: submission.elements,
      titles: submission.titles,
    });
  }
  if (submissions.length !== documents.size) return "own_submission_unmatched";
  const built = await buildOwnWorksPackage(
    {
      works: own.reads.works,
      submissions,
      declarations: own.reads.declarations,
      notes: read.contents.notes,
      keys: own.reads.keys,
      pictures: own.reads.pictures,
      drawings: own.reads.drawings,
      researchAttachments: own.reads.researchAttachments,
      versions: own.reads.versions,
    },
    deps.options,
  );
  if (built.status !== "built") return "own_package_refused";
  try {
    await deps.storage.put(exportId, built.bytes);
  } catch {
    return "own_storage_failed";
  }
  const marked = await deps.exports.markOwnReady(exportId);
  if (marked.status === "conflict") return "own_mark_conflict";
  if (marked.status !== "ok") return "own_mark_unavailable";
  return "ready";
}
