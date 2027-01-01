// The Merlin roster of one assignment (SRV-1109, Val 11, N-18, C-16, D-286):
// one row per student of the assignment, by surname (Croatian alphabet), then
// given name, then shown id; a student without a name pair comes last. While
// the names are withheld the shown id is a label, so the order and the file
// names follow the labels, and the minute and the deadline stay empty. The
// columns are those of D-286: surname, given name, submitted, the minute of
// the submission, after the deadline (judged against the deadline in force,
// with an approved extension, as the submission recorded it), and the names
// of the student's files in the package with their SHA-256 fingerprints. A
// student without a submission has empty fingerprints. Nothing from the
// process summary, no reason and no private criterion is a column (D-286).
//
// The rows join two reads: the submissions of the assignment (minute, after
// the deadline, revision) and the documents (names, text). The two must agree
// on every student, on the submitted revision and on the minute of the submission whose citation
// style the files print (DAN-1678); if they do not, the roster
// throws and the route answers 503, never a roster whose file is not the
// submitted one. A submission made under a version of our printing this code does not know (DAN-1684)
// is never printed under another one: its two files say that the work is not in them, and the rest
// of the class still gets its package.
import type { SubmittedWorkSource } from "../../../database/index.ts";
import {
  compareHr,
  isKnownPrintVersion,
  newNodeId,
  paragraphNode,
  textNode,
  verifyVersionedDocumentSnapshot,
  type VersionedDocument,
} from "../../../domain/index.ts";
import {
  fileBaseName,
  renderWorkFiles,
  sha256Hex,
  type WorkFileLabels,
  type WorkFiles,
} from "../files/index.ts";

export type MerlinRosterRow = {
  readonly familyName: string | null;
  readonly givenName: string | null;
  readonly submitted: boolean;
  /** The submission's request on a whole UTC minute (D-24); null without one or withheld. */
  readonly submittedMinute: string | null;
  readonly afterDeadline: boolean | null;
  readonly pdfName: string | null;
  readonly pdfSha256: string | null;
  readonly docxName: string | null;
  readonly docxSha256: string | null;
};

/** A row of the submissions read (teacher.submissions.get). */
export type RosterSubmission = {
  readonly studentId: string;
  readonly submitted: boolean;
  readonly revision: number | null;
  readonly requestedMinute: string | null;
  readonly afterDeadline: boolean | null;
};

/** One file of the package: the roster names it and the package carries its bytes. */
export type MerlinFile = { readonly name: string; readonly bytes: Uint8Array };

export type MerlinRoster = {
  readonly rows: readonly MerlinRosterRow[];
  readonly files: readonly MerlinFile[];
  /** The ids of the students of the rows, in row order (SRV-1110: the scope of a package). */
  readonly studentIds: readonly string[];
  /** The rows carry no name, minute or deadline, and the files are named by a label. */
  readonly withheld: boolean;
};

function byName(a: SubmittedWorkSource, b: SubmittedWorkSource): number {
  if ((a.familyName === null) !== (b.familyName === null)) return a.familyName === null ? 1 : -1;
  return (
    compareHr(a.familyName ?? "", b.familyName ?? "") ||
    compareHr(a.givenName ?? "", b.givenName ?? "") ||
    (a.shownId < b.shownId ? -1 : a.shownId > b.shownId ? 1 : 0)
  );
}

/** One fixed node id, so the same roster gives the same bytes. */
const notPrinted = (text: string): VersionedDocument => ({
  schemaVersion: 1,
  nodes: [
    paragraphNode(
      newNodeId(() => "00000000-0000-4000-8000-000000000001"),
      [textNode(text)],
    ),
  ],
});

async function filesOf(
  student: SubmittedWorkSource,
  { revision, requestedMinute }: RosterSubmission,
  labels: WorkFileLabels,
  withheld: boolean,
): Promise<WorkFiles> {
  const { work } = student;
  if (work === null || !work.submitted || work.revision !== revision) {
    throw new Error("submitted revision not readable");
  }
  // The style is that of the submission of the list: submitted again meanwhile, it is another one.
  if (work.submission === null || work.submission.requestedMinute !== requestedMinute) {
    throw new Error("submitted style of another submission");
  }
  const verified = await verifyVersionedDocumentSnapshot(new TextEncoder().encode(work.body));
  if (!verified.ok) throw new Error("submitted document invalid");
  const cover =
    student.givenName === null ? "" : `${student.givenName} ${student.familyName ?? ""}`;
  return renderWorkFiles({
    document: isKnownPrintVersion(work.submission.printVersion)
      ? verified.document
      : notPrinted(labels.notPrinted),
    student: cover,
    labels,
    citationStyle: work.submission.citationStyle,
    // The time and the topic of a submission may say whose work it is: not printed while names are withheld.
    ...(!withheld && { submittedAt: requestedMinute, fields: work.submission.fields }),
  });
}

/** The rows by surname and the files they name, or throws when the two reads disagree. */
export async function buildMerlinRoster(
  submissions: readonly RosterSubmission[],
  students: readonly SubmittedWorkSource[],
  labels: WorkFileLabels,
  withheld: boolean,
): Promise<MerlinRoster> {
  const byStudent = new Map(submissions.map((s) => [s.studentId, s]));
  if (byStudent.size !== submissions.length || byStudent.size !== students.length) {
    throw new Error("roster reads disagree");
  }
  const rows: MerlinRosterRow[] = [];
  const files: MerlinFile[] = [];
  const studentIds: string[] = [];
  // A short name two students would share takes the whole id for both, so a
  // name in the roster always names one file (and the result does not depend
  // on which of the two comes first).
  const shortNames = new Map<string, number>();
  for (const s of students) {
    const name = fileBaseName(s.familyName, s.givenName, s.shownId);
    shortNames.set(name, (shortNames.get(name) ?? 0) + 1);
  }
  const baseOf = (s: SubmittedWorkSource) => {
    const short = fileBaseName(s.familyName, s.givenName, s.shownId);
    return (shortNames.get(short) ?? 0) > 1
      ? fileBaseName(s.familyName, s.givenName, s.shownId, true)
      : short;
  };
  for (const student of [...students].sort(byName)) {
    const submission = byStudent.get(student.studentId);
    if (submission === undefined) throw new Error("roster reads disagree");
    studentIds.push(student.studentId);
    const names = { familyName: student.familyName, givenName: student.givenName };
    if (!submission.submitted || submission.revision === null) {
      rows.push({
        ...names,
        submitted: false,
        submittedMinute: null,
        afterDeadline: null,
        pdfName: null,
        pdfSha256: null,
        docxName: null,
        docxSha256: null,
      });
      continue;
    }
    const rendered = await filesOf(student, submission, labels, withheld);
    const base = baseOf(student);
    const pdf = { name: `${base}.pdf`, bytes: rendered.pdf };
    const docx = { name: `${base}.docx`, bytes: rendered.docx };
    files.push(pdf, docx);
    rows.push({
      ...names,
      submitted: true,
      submittedMinute: withheld ? null : submission.requestedMinute,
      afterDeadline: withheld ? null : submission.afterDeadline,
      pdfName: pdf.name,
      pdfSha256: sha256Hex(pdf.bytes),
      docxName: docx.name,
      docxSha256: sha256Hex(docx.bytes),
    });
  }
  return { rows, files, studentIds, withheld };
}
