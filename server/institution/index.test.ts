// DAN-852-1, 3a, 3b: the public interface of server/institution (docs/server-map.md).
import { describe, expect, expectTypeOf, it } from "vitest";
import * as area from "./index.ts";
import type {
  CourseBody,
  EnrollmentBody,
  EnrollmentCodeBody,
  InstitutionService,
} from "./index.ts";

describe("server/institution public interface", () => {
  it("exports only the notice template version, the body parsers, the service factory, the access log read (SRV-11), the student's write bodies (SRV-10), the student's courses (SRV-09), the assignment content (SRV-14) and the submission state and requirements reads (SRV-22) and the teacher's read of one student's state (SRV-30)", () => {
    expect(Object.keys(area).sort()).toEqual([
      // SRV-USTANOVA-ZNAK: the limits and the reading of the display mark (branding/).
      "LOGO_MAX_BYTES",
      "LOGO_MAX_PIXELS",
      "MAX_ENROLLMENT_CODE_LENGTH",
      "NOTICE_TEMPLATE_VERSION",
      // SRV-MENTOR-3B: the retention job of the data of works that are gone (purge-orphan-work-data.ts).
      "PURGE_ORPHAN_WORK_DATA_EVERY_MS",
      "PURGE_ORPHAN_WORK_DATA_JOB",
      // SRV-ADMIN-2: the limits of the roster import (roster-import.ts).
      "ROSTER_IMPORT_MAX_CSV_LENGTH",
      "ROSTER_IMPORT_MAX_ROWS",
      "WORK_TYPES",
      "accessLogCursorOf",
      "createCalendarLinks",
      "createInstitutionService",
      "createStudentNotes",
      // NF-PRAVEDNOST: the signals of the evidence that accommodation kinds explain.
      "evidenceConsiderations",
      // SRV-2001: the faculty rules of an institution (faculty-rules.ts).
      "facultyRuleRefusal",
      // SRV-14: the content of an assignment version (assignment-input.ts).
      "isAssignmentVersion",
      // SRV-ADMIN-2: the reading of an uploaded roster (roster-import.ts).
      "isPlainName",
      "parseAcknowledgmentBody",
      "parseAssignmentInput",
      "parseAssignmentVersionBody",
      "parseAssignmentWorkLanguageBody",
      "parseBrandingBody",
      "parseCourseBody",
      "parseEnrollmentBody",
      "parseEnrollmentCodeBody",
      "parseNoticeReadBody",
      "parseRosterCsv",
      "parseStudentEnrollmentBody",
      "parseWorkLanguageExceptionBody",
      "publishFacultyRule",
      "purgeOrphanWorkDataJob",
      // LOK-SRV-2: the administrator's reads (institution-courses.ts, teacher-roles.ts).
      "readAcademicYears",
      "readAssignmentCurrentVersion",
      // SRV-NF4-POTVRDE-DORADE: notice and revision follow-up beside the overview.
      "readAssignmentFollowUp",
      "readAssignmentOverview",
      // SRV-ADMIN-3: the faculty's assistant setting, read only (assistant-setting.ts).
      "readAssistantSetting",
      // INT-32: whether a course has an active enrollment code, for its teacher (enrollment-code-state).
      "readEnrollmentCodeState",
      "readFacultyRules",
      "readInstitutionCourses",
      "readLogo",
      // F4-PM2-R08-SRV: the accommodation mark of a work over HTTP (work-accommodation.ts).
      "readMentorshipAssignment",
      "readOwnWorkAccommodation",
      "readStudentAccessLog",
      // SRV-NF1-PREDANO: when each own submission was confirmed.
      "readStudentAssignmentSubmissions",
      "readStudentRequirements",
      "readStudentSubmission",
      "readTeacherRoles",
      "readTeacherRoster",
      "readTeacherSubmission",
      "readWorkAccommodation",
      "registerPurgeOrphanWorkData",
      "setWorkAccommodation",
      "studentCoursesOf",
      // FAK-10-SRV: forbidden words of a faculty's AI rules outside a quotation (unquoted-terms.ts).
      "unquotedTerms",
    ]);
  });

  it("has a service of eight methods and closed bodies", () => {
    expectTypeOf<keyof InstitutionService>().toEqualTypeOf<
      | "createCourse"
      | "issueEnrollmentCode"
      | "revokeEnrollmentCode"
      | "removeStudent"
      | "allowStudentReturn"
      | "setAssignmentWorkLanguage"
      | "setWorkLanguage"
      | "setWorkLanguageForDocument"
    >();
    expectTypeOf<keyof CourseBody>().toEqualTypeOf<
      "name" | "academicYear" | "aiPolicy" | "aiLevelKey"
    >();
    expectTypeOf<EnrollmentCodeBody>().toEqualTypeOf<{ validUntil: string }>();
    expectTypeOf<EnrollmentBody>().toEqualTypeOf<{ code: string }>();
  });
});
