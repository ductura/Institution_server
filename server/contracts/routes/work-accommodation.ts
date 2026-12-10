import { Type } from "@sinclair/typebox";

import { closed, defineRoute, error } from "../schema/index.ts";

import { MUTATION_GUARD } from "./shared.ts";

// F4-PM2-R08-SRV (M2.9, D-50; DAN-380): the accommodation mark of one work,
// a yes or no and nothing else: no kind, reason or note goes in or out. The
// student of the work reads and sets their own until their submission
// request; the holder of the work (a teacher of the course within the
// earlier-work rule, or the mentor) reads it for the teacher overview. Nobody
// else, an assistant of a seminar group included (SRV-1410). Database:
// institution.work_accommodation and institution.set_work_accommodation
// (20261108130000, 20261126100500); edge: server/http/work-accommodation.ts.

const Uuid = Type.String({
  pattern: "^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$",
});
// NF-PRAVEDNOST (owner's extension of 8. 12. 2026., Ductus#2064; migration
// 20261221970000): the mark may carry the kinds of the accommodation, a closed
// list, and the view of the evidence takes them into account through the
// signals they explain (server/institution/work-accommodation.ts,
// ACCOMMODATION_CONSIDERATIONS). Both answer fields are optional, so a client
// of the yes or no reads as before; the kinds are written on their own route
// (student.accommodation-kinds.put), so the body of the mark stays {marked}.
// Still no reason, note or free text anywhere.
const Kind = Type.Union([
  Type.Literal("dictation"),
  Type.Literal("screen_reader"),
  Type.Literal("dyslexia"),
  Type.Literal("non_native_language"),
]);
const Kinds = Type.Array(Kind, {
  maxItems: 4,
  description:
    "The kinds of the accommodation, each once, in the order dictation, screen_reader, dyslexia, non_native_language; [] for an unmarked work or a mark without a kind. Read by exactly the readers of the mark.",
});
const Considerations = Type.Array(
  Type.Union([
    Type.Literal("large_insertions"),
    Type.Literal("uniform_rhythm"),
    Type.Literal("long_pauses"),
    Type.Literal("many_revisions"),
  ]),
  {
    maxItems: 4,
    description:
      "The signals of the writing process that the kinds explain, each once, in this order; the view of the evidence shows them as expected with the accommodation instead of on their own. Never pasted text, and nothing of the evidence is left out.",
  },
);
const Mark = closed({
  marked: Type.Boolean(),
  kinds: Type.Optional(Kinds),
  considerations: Type.Optional(Considerations),
});
// A repeated kind is the server's 422: uniqueItems is not in the generated validator.
const KindsInput = closed({
  kinds: Type.Array(Kind, {
    maxItems: 4,
    description:
      "The kinds of the mark, in any order, each once (a repeated kind is 422); [] is a mark without a kind.",
  }),
});

export const studentAccommodationGet = defineRoute({
  id: "student.accommodation.get",
  method: "GET",
  path: "/api/v1/student/assignments/{assignmentId}/accommodation",
  inventory: "app/api/student/assignments/[assignmentId]/accommodation/route.ts",
  access: "student_enrolled",
  summary:
    "Whether the caller marked their own work on the assignment as one with an approved accommodation (D-50): a yes or no, never a reason. The identity comes from the session only. Sec-Fetch-Site, when sent, other than same-origin is 403. An assignment the caller is no student of, an unknown one and a malformed id are the same 404 (C-23).",
  description:
    "NF-PRAVEDNOST: the answer also carries the kinds of the caller's own accommodation and the signals they explain (considerations); [] for both on an unmarked work.",
  request: { params: closed({ assignmentId: Uuid }) },
  responses: [{ status: 200, description: "the mark", body: Mark, headers: ["cache-control"] }],
  errors: [
    error(401, "unauthorized"),
    error(403, "forbidden"),
    error(404, "not_found"),
    error(503, "unavailable"),
  ],
});

export const studentAccommodationPut = defineRoute({
  id: "student.accommodation.put",
  method: "PUT",
  path: "/api/v1/student/assignments/{assignmentId}/accommodation",
  inventory: "app/api/student/assignments/[assignmentId]/accommodation/route.ts",
  access: "student_enrolled",
  summary:
    "The caller marks or unmarks their own work on the assignment, exactly {marked}, and gets back the mark in force. Setting the mark in force changes nothing. After the caller's submission request the mark is fixed: 409 conflict and nothing changes. A body that is not exactly this is 422. An assignment the caller is no student of, an unknown one and a malformed id are the same 403 forbidden (C-23).",
  description:
    "NF-PRAVEDNOST: marking keeps the kinds in force and unmarking removes them with the mark; the answer carries the kinds in force and their considerations. Kinds are written with student.accommodation-kinds.put.",
  request: {
    params: closed({ assignmentId: Type.String({ minLength: 1 }) }),
    contentType: "application/json",
    maxBodyBytes: 64,
    body: closed({ marked: Type.Boolean() }),
  },
  responses: [
    { status: 200, description: "the mark in force", body: Mark, headers: ["cache-control"] },
  ],
  errors: [
    ...MUTATION_GUARD,
    error(401, "unauthorized"),
    error(403, "forbidden"),
    error(415, "unsupported_media_type"),
    error(400, "invalid_json"),
    error(422, "invalid_input"),
    error(409, "conflict"),
    error(503, "unavailable"),
  ],
});

export const studentAccommodationKindsPut = defineRoute({
  id: "student.accommodation-kinds.put",
  method: "PUT",
  path: "/api/v1/student/assignments/{assignmentId}/accommodation/kinds",
  inventory: "app/api/student/assignments/[assignmentId]/accommodation/kinds/route.ts",
  access: "student_enrolled",
  summary:
    "NF-PRAVEDNOST (Ductus#2064): the caller sets the kinds of the accommodation of their own work on the assignment, exactly {kinds}, and the work is marked with them; [] keeps the mark without a kind. Unmarking stays with student.accommodation.put and removes the kinds. The same kinds again change nothing. After the caller's submission request the kinds are fixed: 409 conflict and nothing changes. A body that is not exactly this (an unknown kind, more than four) is 422 before anything else is looked at. An assignment the caller is no student of, an unknown one and a malformed id are the same 403 forbidden (C-23); a repeated kind is 422 only for the student of the work, so it tells nobody else anything.",
  request: {
    params: closed({ assignmentId: Type.String({ minLength: 1 }) }),
    contentType: "application/json",
    maxBodyBytes: 192,
    body: KindsInput,
  },
  responses: [
    {
      status: 200,
      description: "the mark in force, with its kinds and their considerations",
      body: Mark,
      headers: ["cache-control"],
    },
  ],
  errors: [
    ...MUTATION_GUARD,
    error(401, "unauthorized"),
    error(403, "forbidden"),
    error(415, "unsupported_media_type"),
    error(400, "invalid_json"),
    error(422, "invalid_input"),
    error(409, "conflict"),
    error(503, "unavailable"),
  ],
});

export const teacherStudentAccommodationGet = defineRoute({
  id: "teacher.student-accommodation.get",
  method: "GET",
  path: "/api/v1/teacher/assignments/{assignmentId}/students/{studentId}/accommodation",
  inventory:
    "app/api/teacher/assignments/[assignmentId]/students/[studentId]/accommodation/route.ts",
  access: "course_teacher",
  summary:
    "Whether the student's work on the assignment is marked as one with an approved accommodation (D-50), for the holder of the work: a teacher of the course within the earlier-work rule, or the mentor. A yes or no, never a reason. Sec-Fetch-Site, when sent, other than same-origin is 403. An assistant of a seminar group, another student, any other caller, an unknown or a malformed id all read the same 404 (C-23).",
  description:
    "NF-PRAVEDNOST: for the same readers the answer also carries the kinds of the accommodation and the signals of the writing process they explain (considerations), which the view of the evidence shows as expected with the accommodation instead of on their own. Nothing of the evidence is left out, and pasted text is never among them.",
  request: { params: closed({ assignmentId: Uuid, studentId: Uuid }) },
  responses: [{ status: 200, description: "the mark", body: Mark, headers: ["cache-control"] }],
  errors: [
    error(401, "unauthorized"),
    error(403, "forbidden"),
    error(404, "not_found"),
    error(503, "unavailable"),
  ],
});

export const workAccommodationRoutes = [
  studentAccommodationGet,
  studentAccommodationPut,
  studentAccommodationKindsPut,
  teacherStudentAccommodationGet,
] as const;
