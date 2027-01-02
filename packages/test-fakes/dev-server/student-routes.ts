// Student routes of the dev fake server: own courses and assignments, the
// state of own works and who opened them (PRODUCT §5 rule 17). Only the
// caller's own memberships and works are ever read.
import { createHash, randomUUID } from "node:crypto";

import { Value } from "@sinclair/typebox/value";

import {
  WorkSourceEntryRecord,
  WorkSourceRecord,
  WorkSourceRecordV5,
} from "../../../server/contracts/index.ts";
import {
  documentWordCount,
  enabledCheckIdsFor,
  EXPORT_FILE_NAMES,
  isSourceType,
  isWrittenSourceType,
  hasUnwrittenSourceField,
  lektaProfileOf,
  MAX_IMPORT_TEXT_LENGTH,
  missingSourceFields,
  judgeCandidate,
  parseBibliographyEntries,
  parseBibliographyRecords,
  planImport,
  serializeBibliography,
  SOURCE_TYPES_WITHOUT_STYLE_RULE,
  validateVersionedDocument,
} from "../../../server/domain/index.ts";
import type { Operations } from "../../contracts/index.ts";
import { successBody } from "./contract.ts";

import { requestKeyOf } from "./request-key.ts";
import { citationStyleOf } from "./assignment-template-routes.ts";
import type { Handlers } from "./server.ts";
import {
  teachesCourse,
  visibleStudents,
  type Account,
  type Assignment,
  type ExtendedSource,
  type SourceProof,
  type State,
  type WorkSource,
  type SubmissionNote,
} from "./state.ts";
import { fakeConfirmationCode } from "./work.ts";

const noteBody = ({ id, text, createdAt, selfReport }: SubmissionNote) => ({
  id,
  text,
  createdAt,
  ...(selfReport === undefined ? {} : { selfReport }),
});

/** Assignments of the courses the account is a student in. */
export function studentAssignments(state: State, account: Account): Assignment[] {
  const courses = new Set(
    state.courses.filter((c) => c.studentIds.includes(account.id)).map((c) => c.id),
  );
  return state.assignments.filter((a) => courses.has(a.courseId));
}

export function ownAssignment(state: State, account: Account, id: string): Assignment | undefined {
  return studentAssignments(state, account).find(
    (assignment) => assignment.id === id.toLowerCase(),
  );
}

const missingOf = (record: ExtendedSource["record"]) =>
  missingSourceFields(record) as ExtendedSource["missing"];

const styled = (record: ExtendedSource["record"]) =>
  !SOURCE_TYPES_WITHOUT_STYLE_RULE.includes(record.type);

/** ED-FAK-04-SRV: every source of a student's work as document v5 holds it, oldest first. */
export function sourceEntries(state: State, assignmentId: string, studentId: string) {
  const own = (s: { assignmentId: string; studentId: string }) =>
    s.assignmentId === assignmentId && s.studentId === studentId;
  const old = state.workSources.filter(own).map((s) => {
    const { year, ...rest } = s.record;
    const record = {
      ...rest,
      ...(s.undated ? {} : { year }),
      ...(s.doi === null ? {} : { doi: s.doi }),
      ...(s.isbn === null ? {} : { isbn: s.isbn }),
    } as ExtendedSource["record"];
    const { id, requirement, createdAt, updatedAt } = s;
    const missing = missingOf(record);
    return { id, record, missing, hasStyleRule: styled(record), requirement, createdAt, updatedAt };
  });
  const extended = state.extendedSources
    .filter(own)
    .map(({ assignmentId: _a, studentId: _s, ...source }) => source);
  return [...old, ...extended].sort(
    (a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id),
  );
}

type RecordSource = Operations["student.work-source-records.put"]["success"]["body"];

/** ED-POB-26-SRV: the same without the types beyond the first four, as the older routes give it. */
export function sourceRecords(state: State, assignmentId: string, studentId: string) {
  return sourceEntries(state, assignmentId, studentId).flatMap(
    ({ hasStyleRule: _unused, ...source }) =>
      Value.Check(WorkSourceRecordV5, source.record) ? [source as RecordSource] : [],
  );
}

/** Adds or changes a student's own source given as document v5 holds it, and reads it back. */
function keepRecord(
  state: State,
  assignmentId: string,
  studentId: string,
  given: ExtendedSource["record"],
  now: Date,
) {
  const { id } = given;
  const old = sourceEntries(state, assignmentId, studentId).find((s) => s.id === id);
  const others = (s: { assignmentId: string; studentId: string; id: string }) =>
    s.assignmentId !== assignmentId || s.studentId !== studentId || s.id !== id;
  state.workSources = state.workSources.filter(others);
  state.extendedSources = state.extendedSources.filter(others);
  const at = now.toISOString();
  const held = { id, createdAt: old?.createdAt ?? at, updatedAt: at, requirement: null };
  const owner = { assignmentId, studentId };
  const { doi = null, isbn = null, ...record } = given;
  // A record v2 can hold is kept as one, as on the server.
  if (Value.Check(WorkSourceRecord, record))
    state.workSources.push({ ...held, record, doi, isbn, undated: false, ...owner });
  else {
    const read = { missing: missingOf(given), hasStyleRule: styled(given) };
    state.extendedSources.push({ ...held, record: given, ...read, ...owner });
  }
  return sourceEntries(state, assignmentId, studentId).find((s) => s.id === id)!;
}

/** A source of the caller's own work (one the caller added or a teacher's), or undefined. */
function ownSource(state: State, account: Account, assignmentId: string, sourceId: string) {
  const assignment = ownAssignment(state, account, assignmentId);
  return [...state.workSources, ...state.extendedSources].find(
    (s) =>
      s.assignmentId === assignment?.id &&
      s.studentId === account.id &&
      s.id === sourceId.toLowerCase(),
  );
}

function proofAnswer(proof: SourceProof) {
  return {
    id: proof.id,
    page: proof.page,
    note: proof.note,
    imagePath: `/api/v1/student/assignments/${proof.assignmentId}/sources/${proof.sourceId}/proofs/${proof.id}/image`,
  };
}

export const STUDENT_HANDLERS: Handlers = {
  "student.assignments.get": ({ state, account }) => {
    if (account === null) return { error: "unauthorized" };
    const own = studentAssignments(state, account);
    const courses = state.courses
      .filter((c) => c.studentIds.includes(account.id))
      .sort((a, b) => a.name.localeCompare(b.name, "hr") || a.id.localeCompare(b.id))
      .map((course) => ({
        id: course.id,
        name: course.name,
        assignments: own
          .filter((a) => a.courseId === course.id)
          .sort(
            (a, b) => a.content.dueAt.localeCompare(b.content.dueAt) || a.id.localeCompare(b.id),
          )
          .map((a) => ({
            id: a.id,
            title: a.content.title,
            dueAt: a.content.dueAt,
            noticeFirst: a.acknowledged.get(account.id)?.version !== a.version,
          })),
      }));
    return { status: 200, body: { courses } };
  },
  "student.my-assignments.get": ({ state, account }) => {
    if (account === null) return { error: "unauthorized" };
    const assignments = studentAssignments(state, account)
      .flatMap((a) => {
        const course = state.courses.find(({ id }) => id === a.courseId);
        if (course === undefined) return [];
        const work = state.works.find((w) => w.assignmentId === a.id && w.studentId === account.id);
        const returned =
          work === undefined
            ? undefined
            : state.workReturns.findLast((entry) => entry.documentId === work.documentId);
        const dueAt = state.deadlineExtensions
          .filter(
            (entry) =>
              entry.assignmentId === a.id &&
              (entry.studentId === null || entry.studentId === account.id),
          )
          .reduce(
            (latest, entry) => (entry.dueAt > latest ? entry.dueAt : latest),
            a.content.dueAt,
          );
        return [
          {
            assignmentId: a.id,
            courseId: course.id,
            courseName: course.name,
            title: a.content.title,
            opensAt: a.content.opensAt,
            dueAt,
            workState:
              work === undefined
                ? "not_started"
                : work.state === "submitted"
                  ? "submitted"
                  : returned !== undefined && returned.closed !== true
                    ? "returned"
                    : "in_progress",
          } as const,
        ];
      })
      .sort(
        (a, b) =>
          a.courseName.localeCompare(b.courseName, "hr") ||
          a.courseId.localeCompare(b.courseId) ||
          a.dueAt.localeCompare(b.dueAt) ||
          a.assignmentId.localeCompare(b.assignmentId),
      );
    return { status: 200, body: { assignments } };
  },
  // SRV-MOJI-ZADACI-NAPREDAK: the progress of the caller's own works. The fake
  // keeps no seen marks, so every teacher comment or open revision request
  // counts as unread; milestone revision requests are not modelled here.
  "student.assignment-progress.get": ({ state, account }) => {
    if (account === null) return { error: "unauthorized" };
    const assignments = studentAssignments(state, account)
      .map((a) => {
        const work = state.works.find((w) => w.assignmentId === a.id && w.studentId === account.id);
        if (work === undefined) {
          return {
            assignmentId: a.id,
            wordCount: null,
            lastEditedAt: null,
            hasFeedback: false,
            feedbackUnread: false,
          };
        }
        let wordCount: number | null = null;
        try {
          const checked = validateVersionedDocument(
            JSON.parse(Buffer.from(work.document, "base64").toString("utf8")),
          );
          wordCount = checked.ok ? documentWordCount(checked.doc) : null;
        } catch {
          wordCount = null;
        }
        const feedback =
          state.comments.some(
            (c) =>
              c.documentId === work.documentId && c.authorId !== account.id && c.deletedAt === null,
          ) ||
          state.revisionRequests.some(
            (r) =>
              r.documentId === work.documentId &&
              r.openerId !== account.id &&
              r.state !== "withdrawn",
          );
        return {
          assignmentId: a.id,
          wordCount,
          lastEditedAt: work.lastChangeAt,
          hasFeedback: feedback,
          feedbackUnread: feedback,
        };
      })
      .sort((a, b) => a.assignmentId.localeCompare(b.assignmentId));
    return { status: 200, body: { assignments } };
  },
  "student.assignment-work.get": ({ state, account }) => {
    if (account === null) return { error: "unauthorized" };
    const assignments = studentAssignments(state, account)
      .map((a) => {
        const work = state.works.find((w) => w.assignmentId === a.id && w.studentId === account.id);
        const workState =
          work === undefined
            ? "not_started"
            : work.state === "submitted"
              ? "submitted"
              : "in_progress";
        // SRV-NF4-IZNIMKA-PREDAJA: the caller's own latest exception (the last record holds).
        const exception = state.lateExceptions.findLast(
          (e) => e.assignmentId === a.id && e.studentId === account.id,
        );
        return exception === undefined
          ? ({ assignmentId: a.id, workState } as const)
          : ({
              assignmentId: a.id,
              workState,
              lateException: { untilAt: exception.untilAt },
            } as const);
      })
      .sort((a, b) => a.assignmentId.localeCompare(b.assignmentId));
    return { status: 200, body: { assignments } };
  },
  // NF-S-ARHIVA-SRV: every own work of a course assignment, also of a course
  // left. The fake keeps one submission per work and no slides or sheets, so a
  // work is text with at most one submission, never withdrawn; nothing deletes
  // a work (deletesOn null, as the server while D-30 waits).
  "student.archive.get": ({ state, account }) => {
    if (account === null) return { error: "unauthorized" };
    const works = state.works
      .filter((w) => w.studentId === account.id)
      .flatMap((w) => {
        const assignment = state.assignments.find((a) => a.id === w.assignmentId);
        const course = state.courses.find((c) => c.id === assignment?.courseId);
        if (assignment === undefined || course === undefined) return [];
        const receipt = w.submissionReceipt;
        return [
          {
            workId: w.documentId,
            workKind: "text" as const,
            assignmentId: assignment.id,
            assignmentTitle: assignment.content.title,
            courseId: course.id,
            courseName: course.name,
            academicYear: course.academicYear,
            submissions:
              receipt == null
                ? []
                : [
                    {
                      submittedAt: receipt.payload.requestedAt,
                      afterDeadline: receipt.payload.afterDeadline,
                      withdrawn: false,
                    },
                  ],
            deletesOn: null,
          },
        ];
      })
      .sort(
        (a, b) =>
          b.academicYear.localeCompare(a.academicYear) ||
          a.courseName.localeCompare(b.courseName, "hr") ||
          a.assignmentTitle.localeCompare(b.assignmentTitle, "hr") ||
          a.workId.localeCompare(b.workId),
      );
    return { status: 200, body: { works } };
  },
  // SRV-NF1-PREDANO: the confirmed receipt of each own assignment, as student.submission.get
  // reads it one by one; none and ceka are null.
  "student.assignment-submissions.get": ({ state, account }) => {
    if (account === null) return { error: "unauthorized" };
    const assignments = studentAssignments(state, account)
      .map((a) => {
        const receipt = state.works.find(
          (w) => w.assignmentId === a.id && w.studentId === account.id,
        )?.submissionReceipt;
        return receipt == null
          ? ({ assignmentId: a.id, submittedAt: null, afterDeadline: null } as const)
          : {
              assignmentId: a.id,
              submittedAt: receipt.payload.requestedAt,
              afterDeadline: receipt.payload.afterDeadline,
            };
      })
      .sort((a, b) => a.assignmentId.localeCompare(b.assignmentId));
    return { status: 200, body: { assignments } };
  },
  // INT-31 (Ductus#2055): the assignments of the caller's mentorships, which
  // no course lists. The fake keeps no ended mentorships and no notice of a
  // mentored assignment, so every one is listed and asks for its notice first.
  "student.mentored-assignments.get": ({ state, account }) => {
    if (account === null) return { error: "unauthorized" };
    const assignments = state.mentorships
      .filter((m) => m.studentId === account.id)
      .sort(
        (a, b) => a.dueAt.localeCompare(b.dueAt) || a.assignmentId.localeCompare(b.assignmentId),
      )
      .map((m) => {
        const mentor = state.accounts.find((a) => a.id === m.mentorId);
        return {
          id: m.assignmentId,
          mentorshipId: m.id,
          title: m.title,
          dueAt: m.dueAt,
          noticeFirst: true,
          workType: m.workType,
          mentor:
            mentor === undefined
              ? null
              : { id: mentor.id, givenName: mentor.givenName, familyName: mentor.familyName },
          extendedDueAt: null,
        };
      });
    return { status: 200, body: { assignments } };
  },
  "student.deadline-history.get": ({ state, account, params }) => {
    if (account === null) return { error: "unauthorized" };
    const assignment = ownAssignment(state, account, params.assignmentId);
    if (assignment === undefined) return { error: "not_found" };
    const extensions = state.deadlineExtensions.flatMap((extension) => {
      const { id, scope, studentId, previousDueAt, dueAt, reasonId, createdAt } = extension;
      return extension.assignmentId === assignment.id &&
        (studentId === null || studentId === account.id) &&
        reasonId !== null
        ? [{ id, scope, previousDueAt, dueAt, reasonId, createdAt }]
        : [];
    });
    return { status: 200, body: { extensions } };
  },
  // SRV-NF4-IZNIMKA-ZAPIS: only the caller's own exceptions, marked as such.
  "student.late-exceptions.get": ({ state, account, params }) => {
    if (account === null) return { error: "unauthorized" };
    const assignment = ownAssignment(state, account, params.assignmentId);
    if (assignment === undefined) return { error: "not_found" };
    const exceptions = state.lateExceptions.flatMap((exception) =>
      exception.assignmentId === assignment.id && exception.studentId === account.id
        ? [
            {
              id: exception.id,
              kind: "exception" as const,
              untilAt: exception.untilAt,
              reasonId: exception.reasonId as NonNullable<typeof exception.reasonId>,
              createdAt: exception.createdAt,
            },
          ]
        : [],
    );
    return { status: 200, body: { exceptions } };
  },
  "student.submission.get": ({ state, account, params }) => {
    if (account === null) return { error: "unauthorized" };
    const assignment = ownAssignment(state, account, params.assignmentId);
    if (assignment === undefined) return { error: "not_found" };
    const work = state.works.find(
      (item) => item.assignmentId === assignment.id && item.studentId === account.id,
    );
    if (work === undefined || work.submittedAt === null)
      return { status: 200, body: { state: "none" } };
    if (work.submissionReceipt === null)
      return {
        status: 200,
        body: {
          state: "ceka",
          revision: work.revision,
          requestedAt: `${work.submittedAt.slice(0, -1)}000Z`,
        },
      };
    return { status: 200, body: { state: "potvrdeno", receipt: work.submissionReceipt } };
  },
  // SRV-KOD-POTVRDE: the fake derives the code from the bound receipt (the real server
  // draws it at random when the receipt is bound); a submission awaiting its receipt has none.
  "student.submission-confirmation-code.get": ({ state, account, params }) => {
    if (account === null) return { error: "unauthorized" };
    const assignment = ownAssignment(state, account, params.assignmentId);
    if (assignment === undefined) return { error: "not_found" };
    const receipt = state.works.find(
      (item) => item.assignmentId === assignment.id && item.studentId === account.id,
    )?.submissionReceipt;
    return { status: 200, body: { code: receipt == null ? null : fakeConfirmationCode(receipt) } };
  },
  // R-203: the fake confirms every record it is sent, so no submission has this receipt.
  "student.submission-unconfirmed-receipt.get": ({ state, account, params }) => {
    if (account === null) return { error: "unauthorized" };
    if (ownAssignment(state, account, params.assignmentId) === undefined)
      return { error: "not_found" };
    return { status: 200, body: { receipt: null } };
  },
  "student.receipt-pdf.get": ({ state, account, params }) => {
    if (account === null) return { error: "unauthorized" };
    const assignment = ownAssignment(state, account, params.assignmentId);
    const work = state.works.find(
      (item) => item.assignmentId === assignment?.id && item.studentId === account.id,
    );
    if (work?.submissionReceipt == null) return { error: "not_found" };
    return {
      status: 200,
      body: successBody(
        "student.receipt-pdf.get",
      ) as Operations["student.receipt-pdf.get"]["success"]["body"],
    };
  },
  "student.assignment-requirements.get": ({ state, account, params }) => {
    if (account === null) return { error: "unauthorized" };
    const assignment = ownAssignment(state, account, params.assignmentId);
    if (assignment === undefined) return { error: "not_found" };
    const { wordMin, wordMax } = assignment.content;
    const wordRange =
      wordMin !== null
        ? { min: wordMin, max: wordMax }
        : wordMax !== null
          ? { min: null, max: wordMax }
          : null;
    return { status: 200, body: { wordRange } };
  },
  "student.submission-notes.get": ({ state, account, params }) => {
    if (account === null) return { error: "unauthorized" };
    const assignment = ownAssignment(state, account, params.assignmentId);
    if (assignment === undefined) return { error: "not_found" };
    const notes = state.submissionNotes
      .filter((note) => note.assignmentId === assignment.id && note.studentId === account.id)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))
      .map(noteBody);
    return { status: 200, body: { notes } };
  },
  // SRV-F4-NAS-R11: a teacher reads the notes of a student they may see; another's, an
  // unknown or an unrelated assignment or student is 404. The read leaves no access-log row.
  "teacher.submission-notes.get": ({ state, account, params }) => {
    if (account === null) return { error: "unauthorized" };
    const assignment = state.assignments.find((a) => a.id === params.assignmentId.toLowerCase());
    const course = state.courses.find((c) => c.id === assignment?.courseId);
    const studentId = params.studentId.toLowerCase();
    if (
      assignment === undefined ||
      course === undefined ||
      !teachesCourse(course, account) ||
      !visibleStudents(course, account).includes(studentId)
    )
      return { error: "not_found" };
    const notes = state.submissionNotes
      .filter((note) => note.assignmentId === assignment.id && note.studentId === studentId)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))
      .map(noteBody);
    return { status: 200, body: { notes } };
  },
  "student.submission-notes.post": ({ state, account, body, now }) => {
    if (account === null) return { error: "unauthorized" };
    const assignment = ownAssignment(state, account, body.assignmentId);
    if (assignment === undefined) return { error: "not_found" };
    const key = requestKeyOf(state, account.id, "student.submission-notes.post", body.requestKey, [
      assignment.id,
      body.text,
    ]);
    if (key.use === "other") return { error: "invalid_input" };
    const kept = state.submissionNotes.find((n) => n.id === key.outcomeId);
    if (kept !== undefined)
      return { status: 201, body: { id: kept.id, text: kept.text, createdAt: kept.createdAt } };
    const note = { id: randomUUID(), text: body.text, createdAt: now.toISOString() };
    state.submissionNotes.push({ ...note, assignmentId: assignment.id, studentId: account.id });
    key.remember(note.id);
    return { status: 201, body: note };
  },
  // R-146: a note that says which submitted revision a source was left out of.
  "student.source-self-reports.post": ({ state, account, body, now }) => {
    if (account === null) return { error: "unauthorized" };
    const assignment = ownAssignment(state, account, body.assignmentId);
    if (assignment === undefined) return { error: "not_found" };
    const key = requestKeyOf(
      state,
      account.id,
      "student.source-self-reports.post",
      body.requestKey,
      [assignment.id, body.text],
    );
    if (key.use === "other") return { error: "conflict" };
    const kept = state.submissionNotes.find((n) => n.id === key.outcomeId);
    if (kept?.selfReport !== undefined)
      return { status: 201, body: { ...noteBody(kept), selfReport: kept.selfReport } };
    const work = state.works.find(
      (item) => item.assignmentId === assignment.id && item.studentId === account.id,
    );
    if (work === undefined || work.submittedAt === null) return { error: "work_not_submitted" };
    const note = {
      id: randomUUID(),
      text: body.text,
      createdAt: now.toISOString(),
      selfReport: { revision: work.revision },
    };
    state.submissionNotes.push({ ...note, assignmentId: assignment.id, studentId: account.id });
    key.remember(note.id);
    return { status: 201, body: note };
  },
  // SRV-1101: the dev fake knows no institution profile or style, so it answers as an
  // institution that has set none (the real route reads the institution's setting). ARH-E5: a
  // style named by the assignment's frozen template comes first, as on the real route.
  "student.text-check-config.get": ({ state, account, params }) => {
    if (account === null) return { error: "unauthorized" };
    if (ownAssignment(state, account, params.assignmentId) === undefined)
      return { error: "not_found" };
    return {
      status: 200,
      body: {
        enabledCheckIds: enabledCheckIdsFor(null),
        lektaProfileId: null,
        citationStyle: citationStyleOf(state, params.assignmentId),
      },
    };
  },
  // SRV-PRAVILA-FAKULTETA: the student's choice of rules for the own work; unit until stored.
  "student.work-rules.get": ({ state, account, params }) => {
    if (account === null) return { error: "unauthorized" };
    const assignment = ownAssignment(state, account, params.assignmentId);
    if (assignment === undefined) return { error: "not_found" };
    const choice = state.workRules.get(`${assignment.id}:${account.id}`);
    // FAK-3-SRV: the invented institution names no faculty, so without the student's choice there
    // are general rules (no_unit). A profile
    // is shown as not fully confirmed, and no record is kept of where a submission's rules came from.
    const profileId = choice?.mode === "other" ? choice.profileId : null;
    const inForce = {
      profileId,
      source: profileId === null ? ("none" as const) : ("student" as const),
      reason: profileId !== null ? null : choice?.mode === "free" ? "free" : "no_unit",
      confirmed: profileId === null ? null : false,
      offered: [],
    } as const;
    return {
      status: 200,
      body: {
        ...(choice ?? { mode: "unit", profileId: null }),
        inForce,
        mayChoose: true,
        submitted: null,
      },
    };
  },
  "student.work-rules.put": ({ state, account, params, body }) => {
    if (account === null) return { error: "unauthorized" };
    const assignment = ownAssignment(state, account, params.assignmentId);
    if (assignment === undefined) return { error: "not_found" };
    const profileId = body.profileId ?? null;
    if (
      body.mode === "other"
        ? profileId === null || lektaProfileOf(profileId) === null
        : profileId !== null
    ) {
      return { error: "invalid_input" };
    }
    const choice = { mode: body.mode, profileId };
    state.workRules.set(`${assignment.id}:${account.id}`, choice);
    return { status: 200, body: choice };
  },
  "student.work-sources.get": ({ state, account, params }) => {
    if (account === null) return { error: "unauthorized" };
    const assignment = ownAssignment(state, account, params.assignmentId);
    if (assignment === undefined) return { error: "not_found" };
    const sources = state.workSources
      .filter((s) => s.assignmentId === assignment.id && s.studentId === account.id)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))
      .map(({ assignmentId: _a, studentId: _s, ...source }) => source);
    return { status: 200, body: { sources } };
  },
  "student.work-sources.put": ({ state, account, params, body, now }) => {
    if (account === null) return { error: "unauthorized" };
    const assignment = ownAssignment(state, account, params.assignmentId);
    if (assignment === undefined) return { error: "not_found" };
    // The wire checks one level only; the deep shape is checked here, as the real server does.
    if (!Value.Check(WorkSourceRecord, body.record) || body.record.id !== params.sourceId)
      return { error: "invalid_input" };
    const mine = state.workSources.filter(
      (s) => s.assignmentId === assignment.id && s.studentId === account.id,
    );
    const extended = state.extendedSources.filter(
      (s) => s.assignmentId === assignment.id && s.studentId === account.id,
    );
    const old = mine.find((s) => s.id === params.sourceId);
    if (old?.requirement != null || extended.some((s) => s.id === params.sourceId))
      return { error: "not_found" };
    if (old === undefined && mine.length + extended.length >= 500)
      return { error: "invalid_input" };
    const at = now.toISOString();
    const source = {
      id: params.sourceId,
      // The wire checks the record's deep shape; this fake stores what it was sent.
      record: body.record as WorkSource["record"],
      doi: body.doi ?? null,
      isbn: body.isbn ?? null,
      undated: body.undated ?? false,
      requirement: null,
      createdAt: old?.createdAt ?? at,
      updatedAt: at,
    };
    state.workSources = state.workSources.filter((s) => s !== old);
    state.workSources.push({ ...source, assignmentId: assignment.id, studentId: account.id });
    return { status: 200 as const, body: source };
  },
  // ED-POB-26-SRV: every source as document v5 holds it, also those the two routes above leave out.
  "student.work-source-records.get": ({ state, account, params }) => {
    if (account === null) return { error: "unauthorized" };
    const assignment = ownAssignment(state, account, params.assignmentId);
    if (assignment === undefined) return { error: "not_found" };
    return { status: 200, body: { sources: sourceRecords(state, assignment.id, account.id) } };
  },
  "student.work-source-records.put": ({ state, account, params, body, now }) => {
    if (account === null) return { error: "unauthorized" };
    const assignment = ownAssignment(state, account, params.assignmentId);
    if (assignment === undefined) return { error: "not_found" };
    if (!Value.Check(WorkSourceRecordV5, body.record) || body.record.id !== params.sourceId)
      return { error: "invalid_input" };
    // ED-NOV-15-SRV: a field the server does not take yet, as in its work source store.
    if (hasUnwrittenSourceField(body.record)) return { error: "invalid_input" };
    const mine = sourceEntries(state, assignment.id, account.id);
    const old = mine.find((s) => s.id === params.sourceId);
    // A source of a type these routes do not know is not written over, as on the server.
    if (old !== undefined && (old.requirement !== null || !isSourceType(old.record.type)))
      return { error: "not_found" };
    if (old === undefined && mine.length >= 500) return { error: "invalid_input" };
    keepRecord(state, assignment.id, account.id, body.record, now);
    const saved = sourceRecords(state, assignment.id, account.id);
    return { status: 200 as const, body: saved.find((s) => s.id === params.sourceId)! };
  },
  // ED-FAK-04-SRV: the same for every type of v5; a type the web does not read yet is refused.
  "student.work-source-entries.get": ({ state, account, params }) => {
    if (account === null) return { error: "unauthorized" };
    const assignment = ownAssignment(state, account, params.assignmentId);
    if (assignment === undefined) return { error: "not_found" };
    return { status: 200, body: { sources: sourceEntries(state, assignment.id, account.id) } };
  },
  "student.work-source-entries.put": ({ state, account, params, body, now }) => {
    if (account === null) return { error: "unauthorized" };
    const assignment = ownAssignment(state, account, params.assignmentId);
    if (assignment === undefined) return { error: "not_found" };
    const { record } = body;
    if (!Value.Check(WorkSourceEntryRecord, record) || record.id !== params.sourceId)
      return { error: "invalid_input" };
    if (!isWrittenSourceType(record.type) || hasUnwrittenSourceField(record))
      return { error: "invalid_input" };
    const mine = sourceEntries(state, assignment.id, account.id);
    const old = mine.find((s) => s.id === params.sourceId);
    if (old !== undefined && old.requirement !== null) return { error: "not_found" };
    if (old === undefined && mine.length >= 500) return { error: "invalid_input" };
    const saved = keepRecord(state, assignment.id, account.id, record, now);
    return { status: 200 as const, body: saved };
  },
  // NF-IZVORI-PROVJERA: the fake has no catalogue, so a source with a DOI or ISBN is "found".
  "student.work-sources.check.post": ({ state, account, params }) => {
    if (account === null) return { error: "unauthorized" };
    const assignment = ownAssignment(state, account, params.assignmentId);
    if (assignment === undefined) return { error: "not_found" };
    const source = sourceEntries(state, assignment.id, account.id).find(
      (s) => s.id === params.sourceId,
    );
    if (source === undefined) return { error: "not_found" };
    const { doi, isbn } = source.record;
    const via =
      doi !== undefined ? ("doi" as const) : isbn !== undefined ? ("isbn" as const) : null;
    return {
      status: 200 as const,
      body: {
        sourceId: source.id,
        via,
        status: via === null ? ("no_identifier" as const) : ("found" as const),
        differences: [],
      },
    };
  },
  // SRV-LEKTA-REFERENCA-RUTA: the fake has no catalogue, so a source without an identifier is
  // "found" under its own title; one with a DOI or ISBN is has_identifier, as on the server.
  "student.work-sources.existence.post": ({ state, account, params }) => {
    if (account === null) return { error: "unauthorized" };
    const assignment = ownAssignment(state, account, params.assignmentId);
    if (assignment === undefined) return { error: "not_found" };
    const source = sourceEntries(state, assignment.id, account.id).find(
      (s) => s.id === params.sourceId,
    );
    if (source === undefined) return { error: "not_found" };
    const identified = source.record.doi !== undefined || source.record.isbn !== undefined;
    // As the real route: a catalogue holds none of these, and nothing of them is sent to it.
    if (
      !identified &&
      ["legislation", "caseLaw", "archival", "interview"].includes(source.record.type)
    ) {
      return { status: 200 as const, body: { sourceId: source.id, outcome: "unchecked" as const } };
    }
    return {
      status: 200 as const,
      body: identified
        ? { sourceId: source.id, outcome: "has_identifier" as const }
        : { sourceId: source.id, outcome: "found" as const, matchedTitle: source.record.title },
    };
  },
  // SRV-LIT-UVOZ: the same plan as the real route, kept in memory.
  "student.work-sources.import.post": ({ state, account, params, body, now }) => {
    if (account === null) return { error: "unauthorized" };
    const assignment = ownAssignment(state, account, params.assignmentId);
    if (assignment === undefined) return { error: "not_found" };
    const mine = sourceRecords(state, assignment.id, account.id);
    const plan = planImport({
      format: body.format,
      text: body.text,
      today: now.toISOString().slice(0, 10),
      existing: mine.map((s) => ({
        id: s.id,
        doi: s.record.doi ?? null,
        title: s.record.title,
      })),
      newId: randomUUID,
    });
    if (!plan.ok) return { error: "invalid_input" };
    const at = now.toISOString();
    const imported = plan.added.map(({ record, entry }) => ({
      id: record.id,
      record,
      doi: entry.doi,
      isbn: entry.isbn,
      undated: entry.undated,
      requirement: null,
      createdAt: at,
      updatedAt: at,
    }));
    for (const source of imported) {
      state.workSources.push({
        ...source,
        assignmentId: assignment.id,
        studentId: account.id,
      } as WorkSource);
    }
    return {
      status: 200 as const,
      body: {
        imported: imported as never,
        duplicates: plan.duplicates.map((d) => ({ ...d })) as never,
        rejected: plan.rejected.map((r) => ({ ...r })) as never,
      },
    };
  },
  "student.work-source-records.import.post": ({ state, account, params, body, now }) => {
    if (account === null) return { error: "unauthorized" };
    const assignment = ownAssignment(state, account, params.assignmentId);
    if (assignment === undefined) return { error: "not_found" };
    const file = parseBibliographyRecords(body.format, body.text);
    if (!file.ok) return { error: "invalid_input" };
    const imported: RecordSource[] = [];
    const duplicates: { index: number; of: string; by: "doi" | "title" }[] = [];
    const rejected = file.rejected.map((r) => ({ ...r }));
    for (const { index, draft } of file.entries) {
      const verdict = judgeCandidate(
        { doi: draft.doi ?? null, title: draft.title },
        sourceEntries(state, assignment.id, account.id).map((s) => ({
          id: s.id,
          doi: s.record.doi ?? null,
          title: s.record.title,
        })),
      );
      if (verdict === null) {
        const record = { ...draft, id: randomUUID() } as ExtendedSource["record"];
        keepRecord(state, assignment.id, account.id, record, now);
        const kept = sourceRecords(state, assignment.id, account.id);
        imported.push(kept.find(({ id }) => id === record.id)!);
      } else if ("of" in verdict) duplicates.push({ index, ...verdict });
      else rejected.push({ index, reason: "list_full" });
    }
    rejected.sort((a, b) => a.index - b.index);
    return {
      status: 200 as const,
      body: { imported, duplicates, rejected: rejected as never },
    };
  },
  "student.work-source-entries.import.post": ({ state, account, params, body, now }) => {
    if (account === null) return { error: "unauthorized" };
    const assignment = ownAssignment(state, account, params.assignmentId);
    if (assignment === undefined) return { error: "not_found" };
    const file = parseBibliographyEntries(body.format, body.text);
    if (!file.ok) return { error: "invalid_input" };
    const imported: ReturnType<typeof sourceEntries> = [];
    const duplicates: { index: number; of: string; by: "doi" | "title" }[] = [];
    const rejected = file.rejected.map((r) => ({ ...r }));
    for (const { index, draft } of file.entries) {
      const verdict = judgeCandidate(
        { doi: draft.doi ?? null, title: draft.title },
        sourceEntries(state, assignment.id, account.id).map((s) => ({
          id: s.id,
          doi: s.record.doi ?? null,
          title: s.record.title,
        })),
      );
      if (verdict === null) {
        const record = { ...draft, id: randomUUID() } as ExtendedSource["record"];
        imported.push(keepRecord(state, assignment.id, account.id, record, now));
      } else if ("of" in verdict) duplicates.push({ index, ...verdict });
      else rejected.push({ index, reason: "list_full" });
    }
    rejected.sort((a, b) => a.index - b.index);
    return {
      status: 200 as const,
      body: { imported, duplicates, rejected: rejected as never },
    };
  },
  "student.work-sources.export.get": ({ state, account, params, query }) => {
    if (account === null) return { error: "unauthorized" };
    const assignment = ownAssignment(state, account, params.assignmentId);
    if (assignment === undefined) return { error: "not_found" };
    const mine = sourceEntries(state, assignment.id, account.id);
    const text = serializeBibliography(
      query.format,
      mine.map(({ record }) => ({
        record: record as never,
        doi: record.doi ?? null,
        isbn: record.isbn ?? null,
        undated: record.year === undefined,
      })),
    );
    // As the real route: a file the import would refuse is not written.
    if (text.length > MAX_IMPORT_TEXT_LENGTH) return { error: "too_large" };
    return {
      status: 200 as const,
      body: {
        format: query.format,
        fileName: EXPORT_FILE_NAMES[query.format],
        count: mine.length,
        text,
      },
    };
  },
  "student.work-sources.delete": ({ state, account, params }) => {
    if (account === null) return { error: "unauthorized" };
    const assignment = ownAssignment(state, account, params.assignmentId);
    if (assignment === undefined) return { error: "not_found" };
    const old = [...state.workSources, ...state.extendedSources].find(
      (s) =>
        s.assignmentId === assignment.id && s.studentId === account.id && s.id === params.sourceId,
    );
    if (old === undefined || old.requirement !== null) return { error: "not_found" };
    state.workSources = state.workSources.filter((s) => s !== old);
    state.extendedSources = state.extendedSources.filter((s) => s !== old);
    state.sourceNotes.delete(`${old.assignmentId}:${old.studentId}:${old.id}`);
    state.sourceAnnotations.delete(`${old.assignmentId}:${old.studentId}:${old.id}`);
    // The proofs of the source go with it, as institution.delete_work_source removes them.
    state.sourceProofs = state.sourceProofs.filter(
      (p) =>
        !(
          p.assignmentId === old.assignmentId &&
          p.studentId === old.studentId &&
          p.sourceId === old.id
        ),
    );
    return { status: 204 };
  },
  // SRV-1102: the proofs of a source of the own work. The image arrives in
  // Base64 from the multipart reader; only a JPEG is kept, never a whole PDF.
  "student.source-proofs.get": ({ state, account, params }) => {
    if (account === null) return { error: "unauthorized" };
    const source = ownSource(state, account, params.assignmentId, params.sourceId);
    if (source === undefined) return { error: "not_found" };
    const proofs = state.sourceProofs
      .filter(
        (p) =>
          p.studentId === account.id &&
          p.assignmentId === source.assignmentId &&
          p.sourceId === source.id,
      )
      .map(proofAnswer);
    return { status: 200, body: { proofs } };
  },
  "student.source-proofs.post": ({ state, account, params, body }) => {
    if (account === null) return { error: "unauthorized" };
    const source = ownSource(state, account, params.assignmentId, params.sourceId);
    if (source === undefined) return { error: "not_found" };
    const image = Buffer.from(String(body.image as unknown), "base64");
    const jpeg =
      image.length >= 4 &&
      image.length <= 1_048_576 &&
      image[0] === 0xff &&
      image[1] === 0xd8 &&
      image[2] === 0xff;
    const mine = state.sourceProofs.filter(
      (p) => p.studentId === account.id && p.assignmentId === source.assignmentId,
    );
    if (!jpeg) return { error: "invalid_input" };
    const key = requestKeyOf(state, account.id, "student.source-proofs.post", body.requestKey, [
      source.assignmentId,
      source.id,
      body.page,
      body.note ?? null,
      createHash("sha256").update(image).digest("hex"),
    ]);
    if (key.use === "other") return { error: "invalid_input" };
    if (key.use === "repeat") {
      // A proof the student removed since is gone, on a repeat too.
      const kept = mine.find((p) => p.id === key.outcomeId);
      return kept === undefined ? { error: "not_found" } : { status: 201, body: proofAnswer(kept) };
    }
    if (mine.length >= 200) return { error: "invalid_input" };
    const proof = {
      // In order, so a script can name the proof it attached: …-d00000000001, then …02;
      // counted over every proof ever attached, so a removed one never lends its id.
      id: `00000000-0000-4000-8000-d${String((state.sourceProofCount += 1)).padStart(11, "0")}`,
      assignmentId: source.assignmentId,
      studentId: account.id,
      sourceId: source.id,
      page: body.page,
      note: body.note ?? null,
      image,
    };
    state.sourceProofs.push(proof);
    key.remember(proof.id);
    return { status: 201, body: proofAnswer(proof) };
  },
  // SRV-ED-IZVOR-POTVRDA-UKLONI (C-40): the student removes one proof; the
  // source and its other proofs stay. The live server keeps the row softly with
  // an audit row; here it simply no longer reads, and a second removal is 404.
  "student.source-proof.delete": ({ state, account, params }) => {
    if (account === null) return { error: "unauthorized" };
    const source = ownSource(state, account, params.assignmentId, params.sourceId);
    const proof = state.sourceProofs.find(
      (p) =>
        p.studentId === account.id &&
        p.sourceId === source?.id &&
        p.assignmentId === source?.assignmentId &&
        p.id === params.proofId.toLowerCase(),
    );
    if (proof === undefined) return { error: "not_found" };
    state.sourceProofs = state.sourceProofs.filter((p) => p !== proof);
    return { status: 204 };
  },
  "student.source-proof-image.get": ({ state, account, params }) => {
    if (account === null) return { error: "unauthorized" };
    const source = ownSource(state, account, params.assignmentId, params.sourceId);
    const proof = state.sourceProofs.find(
      (p) =>
        p.studentId === account?.id &&
        p.sourceId === source?.id &&
        p.assignmentId === source?.assignmentId &&
        p.id === params.proofId.toLowerCase(),
    );
    if (proof === undefined) return { error: "not_found" };
    return {
      status: 200,
      headers: { "cache-control": "private, no-store" },
      body: new Blob([proof.image], { type: "image/jpeg" }),
    };
  },
  "student.access-log.get": ({ state, account, params, query }) => {
    const work = state.works.find((w) => w.documentId === params.documentId);
    if (account === null || work === undefined || work.studentId !== account.id)
      return { error: "not_found" };
    const beforeAt = typeof query?.beforeAt === "string" ? query.beforeAt : null;
    const beforeId = typeof query?.beforeId === "string" ? query.beforeId : null;
    const continued = beforeAt !== null && beforeId !== null && !Number.isNaN(Date.parse(beforeAt));
    const entries = state.accessLog
      .filter((e) => e.documentId === work.documentId && (!continued || e.at < (beforeAt ?? "")))
      .sort((a, b) => b.at.localeCompare(a.at) || b.id.localeCompare(a.id))
      .map((e) => {
        const reader = state.accounts.find((a) => a.id === e.readerId);
        return {
          id: e.id,
          at: e.at,
          role: e.role,
          surface: e.surface,
          reader:
            reader === undefined
              ? null
              : { givenName: reader.givenName, familyName: reader.familyName },
        };
      });
    return { status: 200, body: { entries, next: null, continued } };
  },
};
