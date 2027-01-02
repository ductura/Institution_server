// FAK-16-SRV (ductura/.github docs/plan/FAKULTET-AUTOMATSKI.md, decisions O1 and O2): a student of
// two faculties of one institution has a study at each, and at most one open mentorship at each. An
// administrator records the studies; the student names the study on the request and the mentor
// confirms it as any other (mentorship.request-approve.post). Who may is the SECURITY DEFINER RPCs'
// of migration 20270102280000; the caller and the institution come only from the session.
import { Type } from "@sinclair/typebox";

import { closed, defineRoute, error } from "../schema/index.ts";

import { UnitId } from "./course-units.ts";
import { MUTATION_GUARD } from "./shared.ts";
import { END } from "./teacher.ts";

const HEX = "[0-9a-fA-F]";
const Uuid = Type.String({
  pattern: `^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}${END}`,
});
const AnyCaseUuid = Type.String({
  pattern: `^${HEX}{8}-${HEX}{4}-${HEX}{4}-${HEX}{4}-${HEX}{12}${END}`,
});
const Instant = Type.String({
  pattern: `^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}\\.\\d{3}Z${END}`,
});
const StudyYears = Type.Integer({ minimum: 1, maximum: 8 });
/** A level, the year of study and the length of the programme, as institution.study-status. */
const studyFields = {
  studyLevel: Type.Union([
    Type.Literal("undergraduate"),
    Type.Literal("graduate"),
    Type.Literal("integrated"),
  ]),
  yearOfStudy: StudyYears,
  programYears: StudyYears,
};
const unitFields = { unitId: UnitId, unitName: Type.String({ minLength: 1 }) };
const pathId = Type.String({ minLength: 1 });

const ADMIN_PATH = "/api/v1/institution/admin/people/{userId}/unit-studies";
const ADMIN_INVENTORY = "app/api/institution/admin/people/[userId]/unit-studies";
const SAME_404 =
  "A person of another institution, a missing one and one who did not sign in as a student are the same 404.";
const READ_ERRORS = [
  error(401, "unauthorized"),
  error(403, "forbidden"),
  error(503, "unavailable"),
] as const;
const WRITE_ERRORS = [
  ...MUTATION_GUARD,
  error(401, "unauthorized"),
  error(404, "not_found"),
  error(422, "invalid_input"),
  error(503, "unavailable"),
  error(415, "unsupported_media_type"),
  error(400, "invalid_json"),
] as const;

export const unitStudiesGet = defineRoute({
  id: "institution.unit-studies.get",
  method: "GET",
  path: ADMIN_PATH,
  inventory: `${ADMIN_INVENTORY}/route.ts`,
  access: "institution_admin",
  summary: `The studies recorded for the student in the path at the faculties (units) of the institution, one per unit, by the name of the unit; for a confirmed administrator of the student's institution. Empty while nobody recorded one: the status from AAI, ISVU or the institution (institution.study-status.get) then holds. The read is recorded as log_read on the institution. ${SAME_404} A caller who is not a confirmed administrator is 403; a malformed id is 422.`,
  request: { params: closed({ userId: pathId }) },
  responses: [
    {
      status: 200,
      description: "the recorded studies",
      body: closed({
        studies: Type.Array(closed({ ...unitFields, ...studyFields, recordedAt: Instant })),
      }),
      headers: ["cache-control"],
    },
  ],
  errors: [...READ_ERRORS, error(404, "not_found"), error(422, "invalid_input")],
});

export const unitStudyPut = defineRoute({
  id: "institution.unit-study.put",
  method: "PUT",
  path: `${ADMIN_PATH}/{unitId}`,
  inventory: `${ADMIN_INVENTORY}/[unitId]/route.ts`,
  access: "institution_admin",
  summary: `A confirmed administrator of the institution records the study of the student in the path at the unit in the path, or ends it with study null. Ending it closes no mentorship. changed is false when the same already holds, and nothing is written; every change is kept with who made it and when. ${SAME_404} A caller who is not a confirmed administrator, and an administrator naming themself, is 403. A unit of another institution, a year past the length of the study, a value outside its range and a malformed id are 422.`,
  request: {
    contentType: "application/json",
    maxBodyBytes: 1024,
    params: closed({ userId: pathId, unitId: pathId }),
    body: closed({ study: Type.Union([closed(studyFields), Type.Null()]) }),
  },
  responses: [
    {
      status: 200,
      description: "whether the recorded study changed",
      body: closed({ changed: Type.Boolean() }),
      headers: ["cache-control"],
    },
  ],
  errors: [...WRITE_ERRORS, error(403, "forbidden")],
});

export const ownUnitStudiesGet = defineRoute({
  id: "student.studies.get",
  method: "GET",
  path: "/api/v1/student/studies",
  inventory: "app/api/student/studies/route.ts",
  access: "student",
  summary:
    "The caller's own studies at the faculties (units) of the institution, by the name of the unit. mentorshipEligible says whether the year of that study gives the right to ask for a mentor; openRequestId and mentorshipId are the open request and the open mentorship at that unit, or null. Empty while nobody recorded a study; the caller then asks by mentorship.requests.post. With two or more studies only student.study-mentorship-request.post asks, since that one names the study.",
  request: {},
  responses: [
    {
      status: 200,
      description: "the caller's studies",
      body: closed({
        studies: Type.Array(
          closed({
            ...unitFields,
            ...studyFields,
            mentorshipEligible: Type.Boolean(),
            openRequestId: Type.Union([Uuid, Type.Null()]),
            mentorshipId: Type.Union([Uuid, Type.Null()]),
          }),
        ),
      }),
      headers: ["cache-control"],
    },
  ],
  errors: READ_ERRORS,
});

export const unitMentorshipRequestPost = defineRoute({
  id: "student.study-mentorship-request.post",
  method: "POST",
  path: "/api/v1/student/studies/{unitId}/mentorship-requests",
  inventory: "app/api/student/studies/[unitId]/mentorship-requests/route.ts",
  access: "student",
  summary:
    "As mentorship.requests.post, for the caller's study at the unit in the path. Creates no mentorship. A unit the caller does not study at or whose year may not ask yet, and a teacher who is unknown, of another institution, unconfirmed, revoked or the caller, read the same 404. An open request or an open mentorship at that unit, of any kind of work, is 409; so is one of the same kind that names no unit. One at another unit is not in the way. A malformed unit id is 422.",
  request: {
    contentType: "application/json",
    maxBodyBytes: 1024,
    params: closed({ unitId: pathId }),
    body: closed({
      teacherId: AnyCaseUuid,
      workType: Type.Union([
        Type.Literal("bachelor_thesis"),
        Type.Literal("master_thesis"),
        Type.Literal("specialist_thesis"),
        Type.Literal("doctoral_thesis"),
      ]),
    }),
  },
  responses: [
    {
      status: 201,
      description: "the open request",
      body: closed({ requestId: Uuid, state: Type.Literal("requested") }),
      headers: ["cache-control"],
    },
  ],
  errors: [...WRITE_ERRORS, error(409, "conflict")],
});

export const mentorshipRequestUnitsGet = defineRoute({
  id: "teacher.mentorship-request-units.get",
  method: "GET",
  path: "/api/v1/teacher/mentorship-request-units",
  inventory: "app/api/teacher/mentorship-request-units/route.ts",
  access: "teacher",
  summary:
    "The faculty (unit) of each open request of teacher.mentorship-requests.get that names one, so the teacher sees where the work is before confirming. A request without a unit is not in the list; a caller who is no confirmed teacher reads an empty one.",
  request: {},
  responses: [
    {
      status: 200,
      description: "the units of the open requests",
      body: closed({ requests: Type.Array(closed({ requestId: Uuid, ...unitFields })) }),
      headers: ["cache-control"],
    },
  ],
  errors: READ_ERRORS,
});

export const unitStudyRoutes = [
  unitStudiesGet,
  unitStudyPut,
  ownUnitStudiesGet,
  unitMentorshipRequestPost,
  mentorshipRequestUnitsGet,
] as const;
