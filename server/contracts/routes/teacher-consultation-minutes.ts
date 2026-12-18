import { Type } from "@sinclair/typebox";

import { closed, defineRoute, error } from "../schema/index.ts";

import {
  Agreement,
  AdditionText,
  HeldOn,
  Minute,
  RecordId,
  Revision,
  Topic,
} from "./consultation-records.ts";
import { MUTATION_GUARD } from "./shared.ts";
import { WorkId } from "./versions.ts";

// SRV-PREDANO-8 (LAB-EDITOR c.7667436658 item 4, NAST-1; Ductus#2074): the teacher's
// confirmation of a consultation record and the download of the confirmed minutes.
//
// A teacher of the work confirms a record of the same work once ("Spremi i potvrdi");
// the server keeps a copy of the record as it stood at that moment, so the confirmed
// minutes never change, also when an addition or a task is made later. The teacher
// lists which records are confirmed and downloads the copy as a JSON file together with
// the owning student's answer. Only the teacher of the work: the student, another
// teacher, another institution, an unknown work, a record of another work and a
// malformed id all read the same 404 (C-23). A minute is a whole UTC minute (D-24).
// Identity and author are never in a body; the file never holds an author id or a name.

/** The format of the downloaded minutes (`format` of the file). */
export const CONSULTATION_MINUTES_FORMAT = "ductura.consultation-minutes.v1";

const Count = Type.Integer({ minimum: 0, maximum: 10_000 });
const TaskKind = Type.Union([
  Type.Literal("agreement"),
  Type.Literal("student_task"),
  Type.Literal("teacher_task"),
  Type.Literal("open_question"),
]);
const MinutesAddition = closed({ text: AdditionText, createdAt: Minute });
/** A task of the copy: 1 to 500 code points (the UTF-16 bound is twice that). */
const MinutesTask = closed({
  text: Type.String({ minLength: 1, maxLength: 1000 }),
  kind: Type.Union([TaskKind, Type.Null()]),
  dueOn: Type.Union([HeldOn, Type.Null()]),
});
const StudentAnswer = closed({
  state: Type.Union([Type.Literal("confirmed"), Type.Literal("objected")]),
  objection: Type.Union([AdditionText, Type.Null()]),
  answeredAt: Minute,
});
/** The file: the confirmed copy, the confirmation minute and the student's answer. */
const ConsultationMinutesFile = closed({
  format: Type.Literal(CONSULTATION_MINUTES_FORMAT),
  work: WorkId,
  recordId: RecordId,
  heldOn: HeldOn,
  heldAt: Type.Union([Minute, Type.Null()]),
  revision: Revision,
  topic: Topic,
  agreement: Agreement,
  additions: Type.Array(MinutesAddition, { maxItems: 10_000 }),
  tasks: Type.Array(MinutesTask, { maxItems: 20 }),
  teacherConfirmedAt: Minute,
  studentAnswer: Type.Union([StudentAnswer, Type.Null()]),
});
const EXPORT_HEADERS = ["content-disposition", "cache-control"];
const params = closed({ documentId: WorkId, recordId: RecordId });

export const teacherConsultationRecordConfirmationPost = defineRoute({
  id: "teacher.consultation-record-confirmation.post",
  method: "POST",
  path: "/api/v1/teacher/works/{documentId}/consultation-records/{recordId}/confirmation",
  inventory:
    "app/api/teacher/works/[documentId]/consultation-records/[recordId]/confirmation/route.ts",
  access: "course_teacher",
  summary:
    "A teacher of the work confirms a consultation record of the same work, once: the server keeps a copy of the record as it stands now (day, time, revision, topic, agreement, additions, tasks), which is never changed afterwards. No body. Answers 201 with the whole-minute time of the confirmation and how many additions and tasks the copy holds. A second confirmation is 409, a copy that is too large 422. Only a teacher of the work; the student, anyone else, a record of another work, an unknown work and a malformed id all read the same 404.",
  request: { params },
  responses: [
    {
      status: 201,
      description: "the confirmation",
      body: closed({ confirmedAt: Minute, additionCount: Count, taskCount: Count }),
    },
  ],
  errors: [
    ...MUTATION_GUARD,
    error(401, "unauthorized"),
    error(404, "not_found"),
    error(409, "conflict"),
    error(422, "invalid_input"),
    error(503, "unavailable"),
  ],
});

export const teacherConsultationRecordConfirmationsGet = defineRoute({
  id: "teacher.consultation-record-confirmations.get",
  method: "GET",
  path: "/api/v1/teacher/works/{documentId}/consultation-record-confirmations",
  inventory: "app/api/teacher/works/[documentId]/consultation-record-confirmations/route.ts",
  access: "course_teacher",
  summary:
    "The consultation records of the work that a teacher has confirmed, oldest meeting first: the record, the whole-minute time of the confirmation and the size of its copy. Never who confirmed. Empty while none is. Only a teacher of the work; anyone else, an unknown work and a malformed id read the same 404.",
  request: { params: closed({ documentId: WorkId }) },
  responses: [
    {
      status: 200,
      description: "the confirmed records, possibly none",
      body: closed({
        confirmations: Type.Array(
          closed({
            recordId: RecordId,
            confirmedAt: Minute,
            additionCount: Count,
            taskCount: Count,
          }),
          { maxItems: 10_000 },
        ),
      }),
    },
  ],
  errors: [error(401, "unauthorized"), error(404, "not_found"), error(503, "unavailable")],
});

export const teacherConsultationMinutesExportGet = defineRoute({
  id: "teacher.consultation-minutes-export.get",
  method: "GET",
  path: "/api/v1/teacher/works/{documentId}/consultation-records/{recordId}/minutes",
  inventory: "app/api/teacher/works/[documentId]/consultation-records/[recordId]/minutes/route.ts",
  access: "course_teacher",
  summary:
    "Downloads the confirmed minutes of a consultation record as a JSON file (zapisnik-konzultacija-{heldOn}.json): the copy kept at the confirmation (never what was added after it), the whole-minute time of the confirmation and the owning student's answer as it stands (null while there is none). Never an author id or a name. A record that is not confirmed yet, anyone but a teacher of the work, an unknown work or record and a malformed id all read the same 404.",
  request: { params },
  responses: [
    {
      status: 200,
      description: "the confirmed minutes as a file",
      body: ConsultationMinutesFile,
      headers: EXPORT_HEADERS,
    },
  ],
  errors: [error(401, "unauthorized"), error(404, "not_found"), error(503, "unavailable")],
});

export const teacherConsultationMinutesRoutes = [
  teacherConsultationRecordConfirmationPost,
  teacherConsultationRecordConfirmationsGet,
  teacherConsultationMinutesExportGet,
] as const;
