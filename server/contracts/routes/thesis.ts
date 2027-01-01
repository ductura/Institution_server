// SRV-MENTOR-2 mentorstvo-obrasci-suglasnost (Ductus#2055; the owner's
// decisions of 23. 11. 2026 for NF-6, MK-12 and MK-14): the forms of the
// faculty for a thesis with versions and the state of each form on one work,
// the mentor's consent to the submission, and the stage after the submission
// (to the office, defense scheduled, defended). None of it enters a grade; a
// submission without consent is not blocked (the faculty's switch is off by
// default). Access is decided by the database (app.* RPCs in
// 20261216120000_thesis_forms_consent.sql): the student owner, the mentor of
// the work and the administrator of its institution.
import { Type } from "@sinclair/typebox";

import { closed, defineRoute, error } from "../schema/index.ts";

import { RepositoryDetails } from "./repository-details.ts";
import { RequestKeyWithConflict } from "./request-key.ts";
import { RepositoryAttachment } from "./research-attachments.ts";
import { MUTATION_GUARD } from "./shared.ts";
import { CODE_POINT, END, Name } from "./teacher.ts";

const DocumentId = Type.String({
  pattern: `^(?!\\s)(?:${CODE_POINT}|[^\\u0000-\\u001f\\u007f-\\u009f\\uD800-\\uDFFF]){1,256}(?<!\\s)${END}`,
});
export const ThesisFormCode = Type.String({ pattern: `^[a-z][a-z0-9-]{1,47}${END}` });
const Instant = Type.String({
  pattern: `^\\d{4}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\\d|3[01])T(?:[01]\\d|2[0-3]):[0-5]\\d:[0-5]\\d(?:\\.\\d{1,3})?(?:Z|[+-](?:[01]\\d|2[0-3]):[0-5]\\d)${END}`,
});
const UserId = Type.String({ pattern: `^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}${END}` });
const Version = Type.Integer({ minimum: 1, maximum: 10_000 });
/** One line a person wrote: no control character; the database also asks for NFC. */
const Title = Type.String({
  pattern: `^(?=[\\s\\S]*[^ \\t\\r\\n])(?:${CODE_POINT}|[^\\u0000-\\u001f\\u007f-\\u009f\\uD800-\\uDFFF]){1,200}${END}`,
});
/** A short text a person wrote: newline and tab allowed, no other control character. */
const Comment = Type.String({
  pattern: `^(?=[\\s\\S]*[^ \\t\\r\\n])(?:${CODE_POINT}|[^\\u0000-\\u0008\\u000b-\\u001f\\u007f-\\u009f\\uD800-\\uDFFF]){1,1000}${END}`,
});
export const THESIS_WORK_TYPES = [
  "bachelor_thesis",
  "master_thesis",
  "specialist_thesis",
  "doctoral_thesis",
] as const;
const WorkType = Type.Union(THESIS_WORK_TYPES.map((type) => Type.Literal(type)));
export const THESIS_FORM_STATES = ["not_submitted", "submitted", "accepted"] as const;
const FormState = Type.Union(THESIS_FORM_STATES.map((state) => Type.Literal(state)));
export const THESIS_STAGES = [
  "none",
  "submitted_to_office",
  "defense_scheduled",
  "defended",
] as const;
const Stage = Type.Union(THESIS_STAGES.map((stage) => Type.Literal(stage)));
const Part = <const P extends readonly string[]>(parts: P) =>
  Type.Union([...parts.map((part) => Type.Literal(part)), Type.Null()]);

const ThesisForm = closed({
  code: ThesisFormCode,
  version: Version,
  title: Title,
  workTypes: Type.Array(WorkType, { minItems: 1, maxItems: 4 }),
  active: Type.Boolean(),
  publishedAt: Instant,
});
export const ThesisFormInput = closed({
  code: ThesisFormCode,
  title: Title,
  workTypes: Type.Array(WorkType, { minItems: 1, maxItems: 4 }),
  active: Type.Boolean(),
  requestKey: RequestKeyWithConflict,
});
const ThesisSetting = closed({
  mentorConsentRequired: Type.Boolean(),
  changedAt: Type.Union([Instant, Type.Null()]),
});
export const ThesisSettingInput = closed({ mentorConsentRequired: Type.Boolean() });

const WorkThesisForm = closed({
  code: ThesisFormCode,
  version: Version,
  title: Title,
  state: FormState,
  /** The version of the form in force when the state was last set; null while never set. */
  stateFormVersion: Type.Union([Version, Type.Null()]),
  changedAt: Type.Union([Instant, Type.Null()]),
  changedBy: Type.Union([UserId, Type.Null()]),
  changedByPart: Part(["student", "mentor", "faculty"] as const),
});
export const WorkThesisFormInput = closed({ state: FormState });

const ConsentChange = closed({
  given: Type.Boolean(),
  changedBy: UserId,
  changedAt: Instant,
  comment: Type.Union([Comment, Type.Null()]),
});
const MentorConsent = closed({
  state: Type.Union([Type.Literal("none"), Type.Literal("given"), Type.Literal("withdrawn")]),
  changedBy: Type.Union([UserId, Type.Null()]),
  changedAt: Type.Union([Instant, Type.Null()]),
  comment: Type.Union([Comment, Type.Null()]),
  /** The faculty's switch; off by default. Off: a submission without consent is not blocked. */
  requiredForSubmission: Type.Boolean(),
  history: Type.Array(ConsentChange, { maxItems: 1000 }),
});
export const MentorConsentInput = closed({
  given: Type.Boolean(),
  comment: Type.Optional(Comment),
});

const ThesisStage = closed({
  stage: Stage,
  defenseAt: Type.Union([Instant, Type.Null()]),
  changedBy: Type.Union([UserId, Type.Null()]),
  changedAt: Type.Union([Instant, Type.Null()]),
  changedByPart: Part(["mentor", "faculty"] as const),
});
export const ThesisStageInput = closed({
  stage: Stage,
  defenseAt: Type.Optional(Instant),
});

const readErrors = [error(401, "unauthorized"), error(404, "not_found"), error(503, "unavailable")];
const writeErrors = [
  ...MUTATION_GUARD,
  ...readErrors,
  error(400, "invalid_json"),
  error(403, "forbidden"),
  error(409, "conflict"),
  error(415, "unsupported_media_type"),
  error(422, "invalid_input"),
];
const noStore = ["cache-control"];
const work = closed({ documentId: DocumentId });

export const thesisFormsGet = defineRoute({
  id: "institution.thesis-forms.get",
  method: "GET",
  path: "/api/v1/institution/thesis-forms",
  inventory: "app/api/institution/thesis-forms/route.ts",
  access: "signed_in",
  summary:
    "The forms of the caller's faculty for a thesis (for example the topic application, the statement of originality as the official name of the form, the statement of deposit): the newest version of each code. Retired forms are listed for the administrator only.",
  request: {},
  responses: [
    {
      status: 200,
      description: "The forms in force, by code",
      body: closed({ forms: Type.Array(ThesisForm, { maxItems: 200 }) }),
      headers: noStore,
    },
  ],
  errors: [error(401, "unauthorized"), error(503, "unavailable")],
});

export const thesisFormsPost = defineRoute({
  id: "institution.thesis-forms.post",
  method: "POST",
  path: "/api/v1/institution/thesis-forms",
  inventory: "app/api/institution/thesis-forms/route.ts",
  access: "institution_admin",
  summary:
    "The administrator of the faculty publishes a new version of a form (version 1 for a new code). A version is only ever added; active = false retires the form.",
  request: {
    body: ThesisFormInput,
    contentType: "application/json",
    maxBodyBytes: 4096,
  },
  responses: [
    { status: 201, description: "The published version", body: ThesisForm, headers: noStore },
  ],
  errors: [
    ...MUTATION_GUARD,
    error(401, "unauthorized"),
    error(503, "unavailable"),
    error(400, "invalid_json"),
    error(403, "forbidden"),
    error(409, "conflict"),
    error(415, "unsupported_media_type"),
    error(422, "invalid_input"),
  ],
});

export const thesisSettingsGet = defineRoute({
  id: "institution.thesis-settings.get",
  method: "GET",
  path: "/api/v1/institution/thesis-settings",
  inventory: "app/api/institution/thesis-settings/route.ts",
  access: "institution_admin",
  summary:
    "The faculty's switch for the mentor's consent to a submission (off by default: no row) and when it was last set.",
  request: {},
  responses: [
    { status: 200, description: "The switch in force", body: ThesisSetting, headers: noStore },
  ],
  errors: [error(401, "unauthorized"), error(403, "forbidden"), error(503, "unavailable")],
});

export const thesisSettingsPut = defineRoute({
  id: "institution.thesis-settings.put",
  method: "PUT",
  path: "/api/v1/institution/thesis-settings",
  inventory: "app/api/institution/thesis-settings/route.ts",
  access: "institution_admin",
  summary:
    "The administrator sets the faculty's switch. Setting the value in force writes nothing.",
  request: {
    body: ThesisSettingInput,
    contentType: "application/json",
    maxBodyBytes: 256,
  },
  responses: [
    { status: 200, description: "The switch in force", body: ThesisSetting, headers: noStore },
  ],
  errors: [
    ...MUTATION_GUARD,
    error(401, "unauthorized"),
    error(503, "unavailable"),
    error(400, "invalid_json"),
    error(403, "forbidden"),
    error(415, "unsupported_media_type"),
    error(422, "invalid_input"),
  ],
});

export const workThesisFormsGet = defineRoute({
  id: "work.thesis-forms.get",
  method: "GET",
  path: "/api/v1/works/{documentId}/thesis-forms",
  inventory: "app/api/works/[documentId]/thesis-forms/route.ts",
  access: "owner_or_mentor",
  summary:
    "The forms in force for the type of this thesis with the state of each (not_submitted, submitted, accepted), for the student owner, the mentor and the administrator of the faculty. A form whose state was set stays listed after it is retired.",
  request: { params: work },
  responses: [
    {
      status: 200,
      description: "The forms of this work",
      body: closed({ forms: Type.Array(WorkThesisForm, { maxItems: 200 }) }),
      headers: noStore,
    },
  ],
  errors: readErrors,
});

export const workThesisFormPut = defineRoute({
  id: "work.thesis-form.put",
  method: "PUT",
  path: "/api/v1/works/{documentId}/thesis-forms/{code}",
  inventory: "app/api/works/[documentId]/thesis-forms/[code]/route.ts",
  access: "owner_or_mentor",
  summary:
    "Sets the state of one form of this work. The student owner moves between not_submitted and submitted and cannot touch an accepted form (403 for accepted, 409 on an accepted form); the mentor and the administrator set any state. The state in force writes nothing.",
  request: {
    params: closed({ documentId: DocumentId, code: ThesisFormCode }),
    body: WorkThesisFormInput,
    contentType: "application/json",
    maxBodyBytes: 256,
  },
  responses: [
    { status: 200, description: "The form of this work", body: WorkThesisForm, headers: noStore },
  ],
  errors: writeErrors,
});

export const workMentorConsentGet = defineRoute({
  id: "work.mentor-consent.get",
  method: "GET",
  path: "/api/v1/works/{documentId}/mentor-consent",
  inventory: "app/api/works/[documentId]/mentor-consent/route.ts",
  access: "owner_or_mentor",
  summary:
    "The mentor's consent to the submission of this thesis (none, given, withdrawn), who changed it, when and with what comment, every change in order, and the faculty's switch. The student sees what the mentor sees.",
  request: { params: work },
  responses: [
    { status: 200, description: "The consent in force", body: MentorConsent, headers: noStore },
  ],
  errors: readErrors,
});

export const workMentorConsentPut = defineRoute({
  id: "work.mentor-consent.put",
  method: "PUT",
  path: "/api/v1/works/{documentId}/mentor-consent",
  inventory: "app/api/works/[documentId]/mentor-consent/route.ts",
  access: "mentor_teacher",
  summary:
    "The mentor gives (given = true) or withdraws the consent, with an optional comment. Giving it while it is given, or withdrawing it while it is not, is 409. Anyone else is 403.",
  request: {
    params: work,
    body: MentorConsentInput,
    contentType: "application/json",
    maxBodyBytes: 8192,
  },
  responses: [
    { status: 200, description: "The consent in force", body: MentorConsent, headers: noStore },
  ],
  errors: writeErrors,
});

export const workThesisStageGet = defineRoute({
  id: "work.thesis-stage.get",
  method: "GET",
  path: "/api/v1/works/{documentId}/thesis-stage",
  inventory: "app/api/works/[documentId]/thesis-stage/route.ts",
  access: "owner_or_mentor",
  summary:
    "The stage of this thesis after the submission: none, submitted_to_office (predano referadi), defense_scheduled (with its date) or defended.",
  request: { params: work },
  responses: [
    { status: 200, description: "The stage in force", body: ThesisStage, headers: noStore },
  ],
  errors: readErrors,
});

export const workThesisStagePut = defineRoute({
  id: "work.thesis-stage.put",
  method: "PUT",
  path: "/api/v1/works/{documentId}/thesis-stage",
  inventory: "app/api/works/[documentId]/thesis-stage/route.ts",
  access: "mentor_teacher",
  summary:
    "The mentor or the administrator of the faculty sets the stage; any stage may follow any other (a correction too). defense_scheduled needs defenseAt; none and submitted_to_office take none. The student owner is 403.",
  request: {
    params: work,
    body: ThesisStageInput,
    contentType: "application/json",
    maxBodyBytes: 512,
  },
  responses: [
    { status: 200, description: "The stage in force", body: ThesisStage, headers: noStore },
  ],
  errors: writeErrors.filter((spec) => spec.status !== 409),
});

const submissionId = Type.String({ pattern: "^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$" });
const acceptance = closed({
  submissionId,
  revision: Type.Integer({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER }),
  acceptedAt: Type.Union([Instant, Type.Null()]),
});
const decisionPath = "/api/v1/works/{documentId}/submission-acceptance";
const decisionInventory = "app/api/works/[documentId]/submission-acceptance/route.ts";
const decisionResponse = [
  {
    status: 200,
    description: "Current submission and its decision",
    body: acceptance,
    headers: noStore,
  },
] as const;
const acceptanceRead = defineRoute({
  id: "work.submission-acceptance.get",
  method: "GET",
  path: decisionPath,
  inventory: decisionInventory,
  access: "owner_or_course_teacher",
  summary:
    "The student owner and teacher can read acceptance of the live submission. No live submission returns 404.",
  request: { params: work },
  responses: decisionResponse,
  errors: readErrors,
});
const acceptanceWrite = defineRoute({
  id: "work.submission-acceptance.put",
  method: "PUT",
  path: decisionPath,
  inventory: decisionInventory,
  access: "course_teacher",
  summary:
    "The teacher accepts this live submission once. A repeated confirmation returns the original date. A stale submission returns 409.",
  request: {
    params: work,
    body: closed({ submissionId }),
    contentType: "application/json",
    maxBodyBytes: 8192,
  },
  responses: decisionResponse,
  errors: writeErrors,
});

export const thesisRoutes = [
  acceptanceRead,
  acceptanceWrite,
  thesisFormsGet,
  thesisFormsPost,
  thesisSettingsGet,
  thesisSettingsPut,
  workThesisFormsGet,
  workThesisFormPut,
  workMentorConsentGet,
  workMentorConsentPut,
  workThesisStageGet,
  workThesisStagePut,
] as const;

// NF-S-REPOZITORIJ-SRV (Ductus#2064): the package a student takes for the
// repository (Dabar/ZIR) once the thesis is defended. Additive: one new route,
// no table and no RPC of its own; it only reads what the student owner may
// already read (the stage, the topic, the committee, the saved text). It makes
// no claim about who wrote the work (PRODUCT 5 rule 1) and takes in no
// provenance record: that enters a package only if the student adds it, and
// there is no such choice yet. The deposit itself (an account and secrets of
// the institution) is a separate step of the owner.
const PackageTitle = Type.String({ minLength: 1, maxLength: 512 });
const PackageText = Type.String({ minLength: 1, maxLength: 512 });
/** What the package cannot carry yet, so a client never mistakes a gap for a value. */
export const REPOSITORY_PACKAGE_GAPS = ["keywords", "language", "licence", "pdfa"] as const;
const RepositoryPackage = closed({
  standard: Type.Literal("dublin-core"),
  metadata: closed({
    /** dc:title: the topic the mentor approved or, failing that, the title of the work. */
    title: PackageTitle,
    /** dc:creator: the name the institution holds for the student owner. */
    creator: PackageText,
    /** dc:contributor (advisor): the mentor; null when the institution holds no name, and also when the mentorship has ended or the mentor's teacher role was revoked, because the student's own list no longer shows it. */
    advisor: Type.Union([PackageText, Type.Null()]),
    /** dc:contributor (committee): the chair first, then by user id; empty while none was named. */
    committee: Type.Array(
      closed({
        name: Type.Union([closed({ givenName: Name, familyName: Name }), Type.Null()]),
        role: Type.Union([Type.Literal("chair"), Type.Literal("member")]),
      }),
      { maxItems: 5 },
    ),
    /** dc:date: the date of the defense, or the moment the stage was set when none was kept. */
    date: Instant,
    /** dc:type: the kind of thesis of the mentorship; null for the same reasons as the advisor, or when it is not one of the four kinds. */
    type: Type.Union([WorkType, Type.Null()]),
    /** dc:publisher: the institution of the student. */
    publisher: PackageText,
    /** dc:language: null while this route cannot read it. */
    language: Type.Union([Type.String({ pattern: `^[a-z]{2,3}${END}` }), Type.Null()]),
    /** dc:subject: the keywords; empty while the application holds none. */
    subject: Type.Array(PackageText, { maxItems: 20 }),
    /** dc:description: the abstract, the summary of the approved topic; "" when none. At most 1000 code points (the bound is 2000 because the validator counts UTF-16 units). */
    description: Type.String({ maxLength: 2000 }),
  }),
  /**
   * The student's choice of licence or embargo; none can be written yet. A later
   * version of this contract replaces null with the choice (a known, planned change
   * of shape: it needs a table and RPCs of its own, decided by the owner).
   */
  licence: Type.Null(),
  pdf: closed({
    filename: Type.Literal("rad.pdf"),
    revision: Type.Integer({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER }),
    format: Type.Union([Type.Literal("pdfa-2u"), Type.Literal("pdf")]),
    /** At most 32 MiB of PDF as base64; a larger one is not packaged (503), as the PDF export. */
    pdfBase64: Type.String({ pattern: "^JVBERi0[A-Za-z0-9+/]*={0,2}$", maxLength: 44_739_244 }),
    outputSha256: Type.String({ pattern: "^[0-9a-f]{64}$" }),
    /** The veraPDF report hash; present only for certified PDF/A bytes. */
    reportHash: Type.Union([Type.String({ pattern: "^[0-9a-f]{64}$" }), Type.Null()]),
  }),
  /** Closed list of what is missing from this package; see REPOSITORY_PACKAGE_GAPS. */
  gaps: Type.Array(Type.Union(REPOSITORY_PACKAGE_GAPS.map((gap) => Type.Literal(gap))), {
    maxItems: REPOSITORY_PACKAGE_GAPS.length,
  }),
});

export const workRepositoryPackageGet = defineRoute({
  id: "work.repository-package.get",
  method: "GET",
  path: "/api/v1/works/{documentId}/repository-package",
  inventory: "app/api/works/[documentId]/repository-package/route.ts",
  access: "student_owner",
  summary:
    "The package for the repository of a defended thesis, for the student owner only: the saved text of the submitted version as PDF (PDF/A only when veraPDF confirms the bytes, otherwise a plain PDF and the gap pdfa) and the Dublin Core description of the work. Before the defense, or while the newest saved text is not the submitted one, it is 409. The mentor, the administrator, another student and a work that is not a mentored thesis read 404. The package states nothing about who wrote the work and holds no provenance record. It is not a deposit: that is a separate step of the owner.",
  request: { params: work },
  responses: [
    {
      status: 200,
      description: "The package",
      body: RepositoryPackage,
      headers: noStore,
    },
  ],
  errors: [
    error(401, "unauthorized"),
    error(404, "not_found"),
    error(409, "conflict"),
    error(503, "unavailable"),
  ],
});

// ED-NOV-02-SRV: the second version of the package, with what the student keeps for the repository
// (work.repository-details.put) and the files handed in with the work. The first version stays.
/** What is still missing; a field the student filled in is not in the list. */
export const REPOSITORY_PACKAGE_SECOND_GAPS = [
  "abstract",
  "keywords",
  "language",
  "licence",
  "pdfa",
] as const;
const RepositoryPackageSecond = closed({
  standard: RepositoryPackage.properties.standard,
  metadata: closed({
    ...RepositoryPackage.properties.metadata.properties,
    /** dc:description: the student's abstract in the language of the work, else the summary of the approved topic, else "". At most 5000 code points (the validator counts UTF-16 units). */
    description: Type.String({ maxLength: 10_000 }),
  }),
  /** The whole record of the student: every language, the funding, the statement and how open the work is. */
  details: RepositoryDetails,
  pdf: RepositoryPackage.properties.pdf,
  /** The files the student handed in with the work, oldest first. */
  attachments: Type.Array(RepositoryAttachment, { maxItems: 50 }),
  /** Closed list of what is missing from this package; see REPOSITORY_PACKAGE_SECOND_GAPS. */
  gaps: Type.Array(Type.Union(REPOSITORY_PACKAGE_SECOND_GAPS.map((gap) => Type.Literal(gap))), {
    maxItems: REPOSITORY_PACKAGE_SECOND_GAPS.length,
  }),
});

export const workRepositoryPackageSecondGet = defineRoute({
  id: "work.repository-package-second.get",
  method: "GET",
  path: "/api/v1/works/{documentId}/repository-package/v2",
  inventory: "app/api/works/[documentId]/repository-package/v2/route.ts",
  access: "student_owner",
  summary:
    "The package for the repository of a defended thesis as work.repository-package.get, and with it what the student keeps for the repository and the list of files handed in with the work. The title, the abstract, the keywords and the language are the student's own where they are filled in; gaps names only what is missing. Before the defense, or while the newest saved text is not the submitted one, it is 409. The mentor, the administrator, another student, a work that is not a mentored thesis and a mentorship that has ended read 404. Nothing states who wrote the work, and it is not a deposit.",
  request: { params: work },
  responses: [
    {
      status: 200,
      description: "The package",
      body: RepositoryPackageSecond,
      headers: noStore,
    },
  ],
  errors: workRepositoryPackageGet.errors,
});

export const thesisRepositoryRoutes = [
  workRepositoryPackageGet,
  workRepositoryPackageSecondGet,
] as const;
