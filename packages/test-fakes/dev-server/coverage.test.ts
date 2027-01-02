import { createHash, randomBytes, randomUUID } from "node:crypto";

import { describe, expect, it } from "vitest";

import { IMPORT_READ_LIMITS } from "../../../server/contracts/index.ts";
import { slidesSnapshotText, type SlidesDocument } from "../../../server/domain/index.ts";
import { prepareDocxImport } from "../../../server/import/index.ts";

import type { Operations } from "../../contracts/index.ts";
import { ROUTE_TABLE, VECTORS } from "../fake-server/index.ts";
import { similarityExclusionIdOf } from "./similarity-routes.ts";
import { errorCodes, type RouteId } from "./contract.ts";
import {
  CODES,
  createState,
  DEV_HANDLERS,
  EMPTY_DOCUMENT,
  IDS,
  type AccountKey,
  type State,
} from "./index.ts";
import { fakeCloudConnect } from "./cloud-import-routes.ts";
import { DEMO_CONVERSATION_ID } from "./conversations-routes.ts";
import { seedOpening } from "./course-openings-routes.ts";
import { plantAddinLink } from "./addin-link-routes.ts";
import { plantCalendarFeed } from "./calendar-feed-routes.ts";
import { pushSubscriptionScenario } from "./push-scenario.ts";
import { FAKE_ORIGIN_SEGMENTS } from "./origin-routes.ts";
import { fakeJournalScope } from "./state.ts";
import { fakeSessionId } from "./profile-sessions-routes.ts";
import { DEV_LOG } from "./evidence-log-routes.ts";
import { fakeImportIds } from "./import-routes.ts";
import {
  fakeMilestoneVersionIds,
  fakeMilestoneVersionRead,
  registerFakeCloudMilestoneVersion,
} from "./milestone-version-routes.ts";
import {
  fakePeerReviewId,
  fakePeerSampleId,
  fakePeerTaskId,
  seedReceivedReview,
} from "./peer-review-routes.ts";
import { fakeQualCodeId } from "./qualitative-codes-routes.ts";
import { issuedPdf } from "./teacher-routes.ts";
import { fakeQualSegmentId, seedQualSegment } from "./qualitative-segments-routes.ts";
import { FAKE_PLACEMENT_ID } from "./practice-routes.ts";
import { FAKE_QUESTIONNAIRE_ID } from "./questionnaire-routes.ts";
import { studentDataExportTokenHashOf } from "./student-data-export-routes.ts";
import { myDataExportTokenHashOf } from "./my-data-export-routes.ts";
import { bulkTokenFor } from "./submissions-bulk-routes.ts";
import { FAKE_TEAM_ID } from "./work-team-routes.ts";
import { fakeGradeExportId } from "./isvu-source-routes.ts";
import { FAKE_AAI_IDENTIFIERS, plantRosterImport } from "./roster-import-routes.ts";
import { plantTeacherImport } from "./teacher-import-routes.ts";
import { seedQualMaterial } from "./qualitative-materials-routes.ts";
import { seedDeadlineRequest } from "./deadline-request-routes.ts";
import { seedDeletionRequest, seedTrashedDraft } from "./work-deletion-routes.ts";
import { seedAssessmentObjection } from "./assessment-objection-routes.ts";
import { seedSubstitution } from "./mentor-substitution-routes.ts";
import { EXAMPLE_AI_RECORD } from "./ai-record-routes.ts";
import { silentWav } from "./dictation-routes.ts";
import { seedVoiceComment } from "./voice-comment-routes.ts";
import { seedAssessmentPublication } from "./work-rubric-routes.ts";
import { contractProblems, evidenceSegment, send, signIn, type Sent } from "./testing.ts";

// Every route of the contract answers on the dev fake server, and the answer
// fits the contract. A route added to ROUTE_TABLE without a handler or without
// a scenario here fails this file.

// Use only the named success example's JSON body. Session headers come from signIn.
function example<R extends RouteId>(route: R, name: string) {
  const match = VECTORS.find((v) => v.route === route && v.name === name);
  if (!match || match.response.status >= 300 || match.request.body === undefined)
    throw new Error(`Missing request example: ${route} / ${name}`);
  return {
    body: structuredClone(match.request.body) as Operations[R]["body"],
    origin: match.request.headers?.origin,
  };
}

// These fixtures are local to one run and only ever planted in the in-memory state.
const newLink = () => randomBytes(32).toString("base64url");
const CALENDAR_LINK = newLink();
const EXPORT_LINK = newLink();
const EXPORT_ID = randomUUID();
const ROSTER_IMPORT = randomUUID();
const TEACHER_IMPORT = randomUUID();
const NEW_TEACHER = {
  identifier: `teacher-${randomUUID()}@example.invalid`,
  givenName: "Nova",
  familyName: "Nastavnica",
};
const TEACHER_IMPORT_ROWS = [NEW_TEACHER];
const PLAN_NODE = randomUUID();
const SUBMITTED_PARAGRAPH = randomUUID();
const OBJECTED_PUBLICATION = randomUUID();
const OBJECTION = randomUUID();
/** NF-A-MENTOR-ZAMJENA-SRV: an invented proposal planted before the scenarios that need one. */
const SUBSTITUTION_PENDING = randomUUID();
type Step = Sent & { readonly path: string; readonly as?: AccountKey };
/** POST-SRV-MOJE-SESIJE: an invented second session of the student. */
const SECOND_SESSION = newLink();
type Scenario = {
  /** Changes the invented records before the first step. */
  readonly seed?: (state: State) => void;
  readonly before?: readonly Step[];
  readonly prepare?: (state: State) => void;
  readonly request: Step;
  /**
   * A route whose contract keeps a success no request reaches any more
   * (work.self-note.put since SRV-NF6-SIFRA-2): the contract error the
   * owner's request is answered with instead.
   */
  readonly refused?: string;
};

const GRADES_PREVIEW = {
  path: `/api/v1/teacher/courses/${IDS.course}/isvu-grades/preview`,
  as: "nastavnik",
  body: {
    sourceCourseKey: "SYN-101",
    grades: [
      { studentId: IDS.student, grade: 4 },
      { studentId: IDS.student2, grade: 5 },
    ],
  },
} as const satisfies Step;
const ADDIN_RECORD = randomUUID();
const ADDIN_TOKEN = newLink();
const OPENED_COURSE = "00000000-0000-4000-8000-000000281001";
const PAIR = example("addin.pair.post", "paired-word");
if (!PAIR.origin) throw new Error("Missing test origin");
const VOICE_COMMENT_ID = "5c4d3e2f-1a0b-4c9d-8e7f-6a5b4c3d2e01";
const ORIGIN = { origin: PAIR.origin, "sec-fetch-site": "same-origin" };
// SRV-PREDANO-5: a note beside a passage of the submitted revision 1.
const FIRST_TEXT_NOTE = "7e470000-0000-4000-8000-000000000001";
const TEXT_NOTE_POST = {
  path: `/api/v1/teacher/works/${IDS.document}/revisions/1/text-notes`,
  as: "nastavnik",
  method: "POST",
  headers: ORIGIN,
  body: {
    kind: "must",
    state: "draft",
    anchor: {
      nodeId: SUBMITTED_PARAGRAPH,
      quote: "Navod iz izvora.",
      prefix: "",
      suffix: "",
      startHint: 0,
      endHint: 16,
    },
    text: "Dodati navod.",
  },
} as const satisfies Step;
const PROPOSAL_SOURCE = example("institution.faculty-exam-term-proposals.post", "loaded").body
  .sources[0]!.url;
const TERM_SOURCE = example("institution.faculty-exam-terms.post", "created").body.sourceUrl;
const PROPOSAL_LOAD = {
  path: "/api/v1/institution/faculty-exam-term-proposals",
  as: "administrator",
  headers: ORIGIN,
  body: {
    schema: "ductura-local-calendar-proposal/1",
    timezone: "Europe/Zagreb",
    facultyKey: "fak",
    tool: "alat-rok-skupljac/1",
    sources: [
      { url: PROPOSAL_SOURCE, sha256: "3b".repeat(32), fetchedAt: "2026-12-04T00:30:00.000Z" },
    ],
    faculties: [{ key: "fak", name: "Fakultet urbanih studija", sourceUrl: PROPOSAL_SOURCE }],
    terms: [
      {
        faculty: "fak",
        id: "fak-winter",
        name: "Zimski ispitni rok",
        startsOn: "2027-02-01",
        endsOn: "2027-02-26",
        kind: "regular",
        granularity: "period",
        sourceUrl: PROPOSAL_SOURCE,
      },
    ],
  },
} as const satisfies Step;
// The first proposal of a fake state has this id.
const FIRST_PROPOSAL =
  "/api/v1/institution/faculty-exam-term-proposals/00000000-0000-4000-9000-000000000001";

const EVIDENCE = { ...ORIGIN, "ductus-protocol": "1" };
const SEGMENT = evidenceSegment(createState());
// SRV-USTANOVA-ZNAK: an invented 1x1 PNG as the logo of the display mark.
const BRANDING_BODY = example("institution.branding.put", "with-logo").body;
if (!BRANDING_BODY.logoBase64) throw new Error("Missing example logo");
const ONBOARDING_BODY = {
  slug: "demo-fakultet",
  displayName: "Ustanova C",
  aaiHomeOrg: "demo-fakultet.invalid",
  studentSeats: 500,
  teacherSeats: 40,
  networkEngineerSeats: 2,
  institutionAdminSeats: 3,
  requestRef: "URBROJ-2026-0123",
};
const BRANDING_LOGO_SHA256 = createHash("sha256")
  .update(Buffer.from(BRANDING_BODY.logoBase64, "base64"))
  .digest("hex");
const commit = (txid: string, baseRevision: number): Step => ({
  path: "/api/v1/evidence/commit",
  as: "student",
  headers: EVIDENCE,
  body: {
    documentId: IDS.document,
    clientTransactionId: txid,
    baseRevision,
    segments: [SEGMENT],
    document: EMPTY_DOCUMENT,
  },
});
// ED-POB-53-SRV: a stored text with one chapter, for the export of it.
const CHAPTER = "c0000000-0000-4000-8000-000000000053";
const CHAPTER_DOCUMENT = Buffer.from(
  JSON.stringify({
    schemaVersion: 1,
    nodes: [
      {
        id: CHAPTER,
        type: "heading",
        level: 1,
        children: [{ type: "text", text: "Uvod", marks: [] }],
      },
    ],
  }),
).toString("base64");
const SELF_NOTE = `/api/v1/works/${IDS.document}/self-note`;
const READING_PLACE = `/api/v1/works/${IDS.document}/reading-place`;
const PLAN = `/api/v1/works/${IDS.document}/plan`;
const PLAN_BODY = {
  question: "Pitanje rada?",
  purposes: [{ nodeId: PLAN_NODE, purpose: "Svrha." }],
  terms: [{ term: "Pojam", definition: "Definicija.", kind: "term" as const }],
};
const PLACE = { nodeId: PLAN_NODE, offset: 12 };
const NOTE_BODY = { text: "Bilješka za sebe.", place: PLACE };
// SRV-NF6-SIFRA: invented bytes in base64url, of the lengths the contract fixes.
const B64 = (byte: number, length: number) => Buffer.alloc(length, byte).toString("base64url");
const SEALED_NOTE = `/api/v1/works/${IDS.document}/sealed-self-note`;
const NOTE_KEY_ID = randomUUID();
const NOTE_KEY_BODY = {
  v: 1,
  keyId: NOTE_KEY_ID,
  kdf: { alg: "PBKDF2-SHA-256", iterations: 600000 },
  phrase: { salt: B64(1, 16), iv: B64(2, 12), ct: B64(3, 48) },
  recovery: { salt: B64(4, 16), iv: B64(5, 12), ct: B64(6, 48) },
  ifVersion: null,
};
const SET_NOTE_KEY: Step = {
  method: "PUT",
  path: "/api/v1/me/self-note-key",
  as: "student",
  headers: ORIGIN,
  body: NOTE_KEY_BODY,
};
const SEAL_NOTE: Step = {
  method: "PUT",
  path: SEALED_NOTE,
  as: "student",
  headers: ORIGIN,
  body: { sealed: { v: 1, keyId: NOTE_KEY_ID, iv: B64(7, 12), ct: B64(8, 1296) } },
};
// IDE-R1: a sealed note at a hole of the work, under an id the device made.
const HOLE_NOTES = `/api/v1/works/${IDS.document}/sealed-hole-notes`;
const HOLE_NOTE = `${HOLE_NOTES}/${randomUUID()}`;
const SEAL_HOLE_NOTE: Step = {
  method: "PUT",
  path: HOLE_NOTE,
  as: "student",
  headers: ORIGIN,
  body: { sealed: { v: 1, keyId: NOTE_KEY_ID, iv: B64(7, 12), ct: B64(8, 4112) } },
};
// KOL-TJEDNI-SRV: an invented one-page pdf (only its first bytes matter to the fake) in week 2.
const WEEK_PDF = {
  kind: "presentation",
  title: "Predavanja",
  fileName: "uvod.pdf",
  fileBase64: Buffer.from("%PDF-1.4\nizmisljeni sadrzaj").toString("base64"),
  url: null,
};
const WEEK_PDF_STEP: Step = {
  path: `/api/v1/teacher/courses/${IDS.course}/weekly-plan/weeks/2/materials`,
  as: "nastavnik",
  headers: ORIGIN,
  body: WEEK_PDF,
};
const WEEK_MATERIAL = "c7000000-0000-4000-8000-000000000001";
const ADD_TASK: Step = {
  path: `/api/v1/works/${IDS.document}/consultation-records/000000c0-0000-4000-8000-000000000001/tasks`,
  as: "nastavnik",
  headers: ORIGIN,
  body: { text: "Dogovoreni zadatak." },
};
const CREATE_CONSULTATION: Step = {
  path: `/api/v1/works/${IDS.document}/consultation-records`,
  as: "nastavnik",
  headers: ORIGIN,
  body: {
    heldOn: "2026-11-18",
    revision: 1,
    topic: "Struktura rada",
    agreement: "Dodati zaključak.",
  },
};
const CONFIRM_CONSULTATION: Step = {
  path: `/api/v1/teacher/works/${IDS.document}/consultation-records/000000c0-0000-4000-8000-000000000001/confirmation`,
  as: "nastavnik",
  method: "POST",
  headers: ORIGIN,
};
const ASSISTANT_MATCH_POST: Step = {
  path: `/api/v1/works/${IDS.document}/assistant-match`,
  as: "student",
  headers: ORIGIN,
  body: {
    segmentRef: "blok-1",
    text: "Kišobrani na tramvajskoj stanici čuvaju putnike od kiše, i to je sve.",
  },
};
const SIMILARITY = `/api/v1/works/${IDS.document}/similarity`;
const START_SIMILARITY: Step = {
  method: "POST",
  path: SIMILARITY,
  as: "student",
  headers: ORIGIN,
};
/** The check runs for one reading and is then done. */
const READ_SIMILARITY: Step = { path: SIMILARITY, as: "student" };
const TEACHER_SIMILARITY: Step[] = [
  { ...START_SIMILARITY, as: "nastavnik" },
  { ...READ_SIMILARITY, as: "nastavnik" },
];
const EXCLUDE_SOURCE: Step = {
  method: "POST",
  path: `${SIMILARITY}/exclusions`,
  as: "nastavnik",
  headers: ORIGIN,
  body: {
    sourceId: "1f43cecceb48b245",
    reason: "assignment_template",
    text: "Odlomak je iz predloška zadatka.",
  },
};
const LTI_LINK: Step = {
  path: "/api/v1/lti/launches/000000c1-0000-4000-8000-000000000001/resource-link",
  as: "nastavnik",
  headers: ORIGIN,
  body: { assignmentId: IDS.assignment },
};
const REPORT_EXCLUSION_POST: Step = {
  path: `/api/v1/works/${IDS.document}/report-exclusions`,
  as: "nastavnik",
  headers: ORIGIN,
  body: {
    target: {
      kind: "origin_segment",
      revision: 3,
      blockId: "2c1d0e9f-8a7b-4c6d-9e5f-1a2b3c4d5e62",
      start: 0,
      end: 30,
    },
    reason: "assignment_template",
    text: "Ovaj odlomak je predložak zadatka.",
  },
};
const RHYTHM_POST: Step = {
  path: `/api/v1/works/${IDS.document}/input-rhythm`,
  as: "student",
  headers: ORIGIN,
  body: { gapsMs: [120, 80, 4000] },
};

const CREATE_EVENT_DISPUTE: Step = {
  path: `/api/v1/works/${IDS.document}/event-disputes`,
  as: "student",
  headers: ORIGIN,
  body: { kind: "dispute", eventId: "pastes/0", text: "Osporavanje opisa." },
};
const CREATE_EVENT_EXPLANATION: Step = {
  path: `/api/v1/works/${IDS.document}/event-explanations`,
  as: "student",
  headers: ORIGIN,
  body: { eventId: "pastes/0", context: "own_notes", text: "Objašnjenje iz bilježaka." },
};
const ANCHOR = {
  nodeId: "0a000000-0000-4000-8000-000000000001",
  quote: "Poglavlje",
  prefix: "",
  suffix: "",
  startHint: 0,
  endHint: 9,
};
const LIVE = { nodes: [], schemaVersion: 1 };
const livePut: Step = {
  path: `/api/v1/live/${IDS.document}`,
  as: "student",
  method: "PUT",
  headers: { ...ORIGIN, "if-none-match": "*" },
  body: LIVE,
};
// SRV-ED42-PRIJEDLOZI: the live state and the pending suggestion of the suggestion scenarios.
const SUGGESTION_ID = randomUUID();
const SHARE_ID = randomUUID();
const SHARE_PATH = `/api/v1/student/works/${IDS.document}/revision-shares`;
function prepareShare(state: State) {
  const work = state.works.find((w) => w.documentId === IDS.document)!;
  work.revisionShares = [{ shareId: SHARE_ID, teacherId: IDS.teacher, revision: 1 }];
}

function prepareSuggestion(state: State) {
  const work = state.works.find((w) => w.documentId === IDS.document)!;
  work.live = {
    json: JSON.stringify({
      nodes: [
        {
          children: [{ marks: [], text: "Poglavlje.", type: "text" }],
          id: ANCHOR.nodeId,
          type: "paragraph",
        },
      ],
      schemaVersion: 1,
    }),
    token: randomUUID(),
  };
  state.suggestions.push({
    suggestionId: SUGGESTION_ID,
    documentId: IDS.document,
    authorId: IDS.teacher,
    anchor: { ...ANCHOR, suffix: "." },
    text: "Primjer",
    baseHash: "0".repeat(64),
    state: "pending",
    createdWindow: "2026-11-26T10:05:00.000Z",
    decidedWindow: null,
  });
}
const createRequest: Step = {
  path: "/api/v1/revision-requests/create",
  as: "nastavnik",
  headers: ORIGIN,
  body: {
    anchor: ANCHOR,
    documentId: IDS.document,
    instruction: "Uputa.",
    requestedRevision: 0,
  },
};
const SETTING = {
  level: "personal",
  course: null,
  key: "notifications.email",
  value: false,
  locked: false,
  min: null,
  max: null,
};
const REPORT = {
  appVersion: "1.4.0",
  browser: { family: "firefox", major: 140 },
  category: "technical",
  description: "Opis.",
  route: null,
  syncState: null,
};
const VERSION = {
  expectedVersion: 1,
  title: "Naslov",
  instructions: "Upute.",
  workType: "seminar_paper",
  opensAt: "2026-10-01T06:00:00Z",
  dueAt: "2027-01-31T22:59:00Z",
  aiPolicy: "partially_allowed",
  aiPurposes: ["proofreading"],
  evidenceProfile: "basic",
  importAllowed: false,
  wordMin: 1500,
  wordMax: 2500,
};
const A = `/api/v1/institution/assignments/${IDS.assignment}`;
// SRV-1803: an invented DOCX, its import into the demo work and the preview's hash.
const DOCX_BASE64 = example("work.imports.post", "preview").body.fileBase64;
const IMPORTS = `/api/v1/works/${IDS.document}/imports`;
const POST_IMPORT: Step = {
  path: IMPORTS,
  as: "student",
  headers: ORIGIN,
  body: { fileBase64: DOCX_BASE64, fileName: "Seminar.docx" },
};
const STUDIO_POST: Step = {
  path: IMPORTS + "/studio",
  as: "student",
  headers: ORIGIN,
  body: example("work.imports.studio.post", "confirmed").body,
};
const FIRST_IMPORT = (() => {
  const ids = fakeImportIds(1);
  const prepared = prepareDocxImport({
    bytes: new Uint8Array(Buffer.from(DOCX_BASE64, "base64")),
    documentId: IDS.document,
    fileName: "Seminar.docx",
    limits: IMPORT_READ_LIMITS,
    importId: ids.importId,
    uuid: ids.uuid,
  });
  if (!prepared.ok) throw new Error("the invented DOCX must read");
  return { importId: ids.importId, manifestSha256: prepared.preview.manifestSha256 };
})();
// PROC-KT-SRV: a version of the work uploaded against its milestone, confirmed and sent.
const MILESTONE_VERSIONS = `/api/v1/works/${IDS.document}/milestones/${IDS.milestone}/versions`;
const POST_MILESTONE_VERSION: Step = {
  path: MILESTONE_VERSIONS,
  as: "student",
  headers: ORIGIN,
  body: { fileBase64: DOCX_BASE64 },
};
const milestoneVersion = (n: number) => {
  const ids = fakeMilestoneVersionIds(n);
  const read = fakeMilestoneVersionRead(
    new Uint8Array(Buffer.from(DOCX_BASE64, "base64")),
    ids.uuid,
  );
  if (read === null) throw new Error("the invented DOCX must read");
  return { versionId: ids.versionId, contentSha256: read.sha256 };
};
const confirmMilestoneVersion = (n: number): Step => ({
  path: `${MILESTONE_VERSIONS}/${milestoneVersion(n).versionId}/confirm`,
  as: "student",
  headers: ORIGIN,
  body: { contentSha256: milestoneVersion(n).contentSha256 },
});
const shareMilestoneVersion = (n: number): Step => ({
  path: `${MILESTONE_VERSIONS}/${milestoneVersion(n).versionId}/share`,
  as: "student",
  headers: ORIGIN,
  body: {},
});
const CLOUD_VERSIONS = `/api/v1/works/${IDS.document}/cloud-imports/google/versions`;
const CLOUD_FILE = "1izmisljeniDatoteka-0001";
const CLOUD_CONNECT: Step = {
  path: `/api/v1/works/${IDS.document}/cloud-imports/google/connect`,
  as: "student",
  headers: ORIGIN,
  body: { returnPath: `/rad/${IDS.document}` },
};
const CLOUD_PREVIEW: Step = {
  path: CLOUD_VERSIONS,
  as: "student",
  headers: ORIGIN,
  body: { fileRef: CLOUD_FILE, versionId: "izmisljena-verzija-0002" },
};
const C = `/api/v1/institution/courses/${IDS.course}`;
const TEAM = `/api/v1/courses/${IDS.course}/team`;
const SET_TEAM: Step = {
  path: TEAM,
  as: "nastavnik",
  headers: ORIGIN,
  body: { assistantIds: [IDS.teacher2] },
};
const WORK_TEAM_BASE = `/api/v1/student/assignments/${IDS.assignment}/team`;
const TEACHER_TEAMS = `/api/v1/teacher/assignments/${IDS.assignment}/teams`;
const TEAM_SETTING_PATH = `/api/v1/institution/assignments/${IDS.assignment}/team-setting`;
const TEAMS_ON = { enabled: true, minSize: 2, maxSize: 4, formation: "student_choice" } as const;
const TEAMS_ON_STEP: Step = {
  path: TEAM_SETTING_PATH,
  method: "PUT",
  as: "nastavnik",
  headers: ORIGIN,
  body: TEAMS_ON,
};
const TEAM_CREATE_STEP: Step = {
  path: WORK_TEAM_BASE,
  as: "student",
  headers: ORIGIN,
  body: { action: "create" },
};
const STUDENT_ASSIGNMENT = `/api/v1/student/assignments/${IDS.assignment}`;
const CONSULTATION_SLOTS = `/api/v1/works/${IDS.document}/consultation-slots`;
const REQUEST_SLOT: Step = {
  path: CONSULTATION_SLOTS,
  as: "student",
  headers: ORIGIN,
  body: {
    startsAt: new Date(Date.now() + 86_400_000).toISOString(),
    topic: "Tema termina",
  },
};
const REQUEST_SLOT_DETAIL: Step = {
  path: `/api/v1/works/${IDS.document}/consultation-slot-requests`,
  as: "student",
  headers: ORIGIN,
  body: {
    startsAt: new Date(Date.now() + 86_400_000).toISOString(),
    topic: "Tema konzultacija",
    preparation: { text: "Priprema.", changedParagraphs: 3, resolvedComments: 1 },
  },
};
const OPEN_MENTORSHIP: Step = {
  path: "/api/v1/mentorships",
  as: "nastavnik",
  headers: ORIGIN,
  body: { studentId: IDS.student, workType: "master_thesis", topic: "Tema rada" },
};
const INTERVIEW = `/api/v1/works/${IDS.document}/interview`;
const INTERVIEW_QUESTION_ID = "c0300000-0000-4000-8000-000000000001";
const ADD_QUESTION: Step = {
  path: `${INTERVIEW}/questions`,
  as: "nastavnik",
  headers: ORIGIN,
  body: { paragraphRef: "odlomak-1", questionText: "Kako je nastao ovaj odlomak?" },
};
const INVITE: Step = { path: `${INTERVIEW}/invite`, as: "nastavnik", headers: ORIGIN };
const NOTE: Step = {
  path: "/api/v1/student/submission-notes",
  as: "student",
  headers: ORIGIN,
  body: { assignmentId: IDS.assignment, text: "Napomena." },
};
const SELF_REPORT: Step = { ...NOTE, path: "/api/v1/student/source-self-reports" };

const WORK_SOURCE = {
  id: "00000000-0000-4000-8000-00000000c0a1",
  type: "book",
  authors: [{ kind: "person", family: "Matić", given: "Autor" }],
  year: 2019,
  title: "Knjiga o kućnom kompostiranju",
  place: "Lipovac",
  publisher: "Naklada Lipa",
};

const SAVE_SOURCE: Step = {
  path: `${STUDENT_ASSIGNMENT}/sources/${WORK_SOURCE.id}`,
  as: "student",
  method: "PUT",
  headers: ORIGIN,
  body: { record: WORK_SOURCE },
};
const SOURCE_RECORDS = `${STUDENT_ASSIGNMENT}/source-records`;
/** ED-POB-26-SRV: a source without its author, year and publisher. */
const SAVE_INCOMPLETE: Step = {
  ...SAVE_SOURCE,
  path: `${SOURCE_RECORDS}/${WORK_SOURCE.id}`,
  body: {
    record: { id: WORK_SOURCE.id, type: "book", title: WORK_SOURCE.title, place: "Lipovac" },
  },
};
const IMPORT_INCOMPLETE: Step = {
  path: `${STUDENT_ASSIGNMENT}/bibliography-records`,
  as: "student",
  method: "POST",
  headers: ORIGIN,
  body: { format: "bibtex", text: "@book{k, title={Knjiga bez podataka}, edition={2. izdanje}}" },
};
const IMPORT_ENTRIES: Step = {
  ...IMPORT_INCOMPLETE,
  path: `${STUDENT_ASSIGNMENT}/bibliography-entries`,
};
const SAVE_ENTRY: Step = {
  ...SAVE_INCOMPLETE,
  path: `${STUDENT_ASSIGNMENT}/source-entries/${WORK_SOURCE.id}`,
};
const SOURCE_NOTES = `/api/v1/works/${IDS.document}/sources/${WORK_SOURCE.id}/notes`;
const NOTE_ID = randomUUID();
const ADD_NOTE: Step = {
  path: SOURCE_NOTES,
  as: "student",
  method: "POST",
  headers: ORIGIN,
  body: { note: "Bilješka." },
};
const CHECK_SOURCE: Step = {
  path: `/api/v1/works/${IDS.document}/sources/${WORK_SOURCE.id}/checks`,
  as: "student",
  method: "POST",
  headers: ORIGIN,
};
const SOURCE_ANNOTATIONS = `/api/v1/works/${IDS.document}/sources/${WORK_SOURCE.id}/annotations`;
const ADD_ANNOTATION: Step = {
  path: SOURCE_ANNOTATIONS,
  as: "student",
  method: "POST",
  headers: ORIGIN,
  body: { page: 3, quote: "Označeni odlomak.", textStart: 4, textEnd: 30 },
};
const seedAnnotation = (state: State) => {
  state.sourceAnnotations.set(`${IDS.assignment}:${IDS.student}:${WORK_SOURCE.id}`, [
    {
      id: NOTE_ID,
      page: 3,
      paragraph: null,
      textStart: null,
      textEnd: null,
      quote: "Označeni odlomak.",
      note: null,
    },
  ]);
};
const QUAL_MATERIAL_ID = randomUUID();
const seedQualMaterialOfStudent = (state: State) => {
  seedQualMaterial(state, IDS.student, {
    id: QUAL_MATERIAL_ID,
    title: "Bilješka A",
    kind: "note",
    text: "Bilješka.",
    createdOn: "2026-11-25",
    segmentCount: 0,
  });
};
// SRV-V18-KODIRANJE-OZNAKE: a material and a code of the student, then a marked passage.
const QUAL_SEGMENT_CODE_NAME = "Kod oznake";
const QUAL_SEGMENT_CODE_ID = fakeQualCodeId(IDS.student, QUAL_SEGMENT_CODE_NAME);
const QUAL_SEGMENTS = `/api/v1/student/qual/materials/${QUAL_MATERIAL_ID}/segments`;
const QUAL_SEGMENT_BODY = {
  codeId: QUAL_SEGMENT_CODE_ID,
  anchor: { paragraph: 0, start: 0, end: 8, quote: "Bilješka" },
  memo: "Napomena.",
};
const QUAL_SEGMENT_CODE: Step = {
  path: "/api/v1/student/qual/codes",
  as: "student",
  method: "POST",
  headers: ORIGIN,
  body: { name: QUAL_SEGMENT_CODE_NAME },
};
const QUAL_SEGMENT_MARK: Step = {
  path: QUAL_SEGMENTS,
  as: "student",
  method: "POST",
  headers: ORIGIN,
  body: QUAL_SEGMENT_BODY,
};
const seedQualMaterialAndSegment = (state: State) => {
  seedQualMaterialOfStudent(state);
  seedQualSegment(state, IDS.student, {
    materialId: QUAL_MATERIAL_ID,
    codeId: QUAL_SEGMENT_CODE_ID,
    ...QUAL_SEGMENT_BODY.anchor,
    memo: QUAL_SEGMENT_BODY.memo,
  });
};
const seedNote = (state: State) => {
  state.sourceNotes.set(`${IDS.assignment}:${IDS.student}:${WORK_SOURCE.id}`, [
    { id: NOTE_ID, quote: null, page: null, note: "Bilješka." },
  ]);
};

// SRV-1102: an invented JPEG excerpt in a multipart form.
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0xff, 0xd9]);
const BOUNDARY = "izmisljena-granica";
const PROOF_FORM = Buffer.concat([
  Buffer.from(`--${BOUNDARY}\r\nContent-Disposition: form-data; name="page"\r\n\r\n14\r\n`),
  Buffer.from(
    `--${BOUNDARY}\r\nContent-Disposition: form-data; name="image"; filename="isjecak.jpg"\r\nContent-Type: image/jpeg\r\n\r\n`,
  ),
  JPEG,
  Buffer.from(`\r\n--${BOUNDARY}--\r\n`),
]);
const PROOFS = `${STUDENT_ASSIGNMENT}/sources/${WORK_SOURCE.id}/proofs`;
const ADD_PROOF: Step = {
  path: PROOFS,
  as: "student",
  method: "POST",
  headers: { ...ORIGIN, "content-type": `multipart/form-data; boundary=${BOUNDARY}` },
  raw: PROOF_FORM,
};

// SRV-1605: the guidance of a teacher on sources. The holder of the course writes.
const TEACHER_WORK = `/api/v1/teacher/works/${IDS.document}`;
const TEACHER_LITERATURE = `/api/v1/teacher/courses/${IDS.course}/required-literature`;
const GUIDANCE_RECORD = { ...WORK_SOURCE, id: "00000000-0000-4000-8000-00000000c5a1" };
const GUIDANCE_DUE = "2099-01-01T10:00:00.000Z";
const RECOMMEND: Step = {
  path: `${TEACHER_WORK}/source-recommendations/${GUIDANCE_RECORD.id}`,
  as: "nastavnik",
  method: "PUT",
  headers: ORIGIN,
  body: { record: GUIDANCE_RECORD, requirement: "recommended" },
};
const REQUEST_PROOF: Step = {
  path: `${TEACHER_WORK}/sources/${WORK_SOURCE.id}/proof-request`,
  as: "nastavnik",
  method: "PUT",
  headers: ORIGIN,
  body: { instruction: "Priložite stranicu 14.", dueAt: GUIDANCE_DUE },
};
const ADD_LITERATURE: Step = {
  path: `${TEACHER_LITERATURE}/${GUIDANCE_RECORD.id}`,
  as: "nastavnik",
  method: "PUT",
  headers: ORIGIN,
  body: { record: GUIDANCE_RECORD, doi: "10.1000/izmisljeno-1" },
};

const PNG_BASE64 = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]).toString(
  "base64",
);
const ADD_ATTACHMENT: Step = {
  path: `${STUDENT_ASSIGNMENT}/attachments`,
  as: "student",
  headers: ORIGIN,
  body: { imageBase64: PNG_BASE64 },
};

const MARK_BLURRED: Step = {
  path: `${STUDENT_ASSIGNMENT}/attachments/blurs`,
  as: "student",
  headers: ORIGIN,
  body: {
    copyAttachmentId: "00000000-0000-4000-8000-a00000000001",
    originalAttachmentId: null,
  },
};

// SLIKA-SVG-SRV: an invented drawing with a script the sanitizer leaves out.
const ADD_SVG_ATTACHMENT: Step = {
  path: `${STUDENT_ASSIGNMENT}/attachments/svg`,
  as: "student",
  headers: ORIGIN,
  body: {
    svgBase64: Buffer.from(
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><script>x()</script><circle r="4"/></svg>',
    ).toString("base64"),
  },
};

const ADD_RESEARCH_ATTACHMENT: Step = {
  path: `${STUDENT_ASSIGNMENT}/research-attachments`,
  as: "student",
  headers: ORIGIN,
  body: {
    kind: "dataset",
    fileName: "anketa.csv",
    contentBase64: Buffer.from("godina,odgovor\n1,da\n").toString("base64"),
    title: "Skup podataka o anketi",
    authors: ["Horvat, A."],
    year: 2026,
    versionLabel: "1.0",
    description: null,
    license: null,
    includeInSubmission: true,
  },
};
const RESEARCH_ATTACHMENT = "/api/v1/research-attachments/00000000-0000-4000-8000-b00000000001";

// PRILOG-CRTEZ-VERZIJE-SRV: an invented PDF drawing; the fake numbers what it stores
// in order, so the drawing is ...d00000000001 and its first version ...d00000000002.
const ADD_WORK_DRAWING: Step = {
  path: `${STUDENT_ASSIGNMENT}/drawings`,
  as: "student",
  headers: ORIGIN,
  body: {
    title: "Tlocrt",
    summary: null,
    fileName: "tlocrt.pdf",
    contentBase64: Buffer.from("%PDF-1.7\nizmisljeni crtez\n").toString("base64"),
    previewBase64: null,
  },
};
const WORK_DRAWING_VERSION = "/api/v1/work-drawing-versions/00000000-0000-4000-8000-d00000000002";

const SUBMIT: Step = {
  path: "/api/v1/submission",
  as: "student",
  headers: EVIDENCE,
  body: { documentId: IDS.document, revision: 1 },
};
const SUBMIT_STEPS = [commit("izmisljena-transakcija-1", 0), SUBMIT];

/** R-94: the SHA-256 of the invented PDF the export routes issue. */
const ISSUED_PDF_SHA256 = createHash("sha256").update(issuedPdf()).digest("hex");

const DELETION_REQUEST_ID = "00000000-0000-4000-8000-0000000000c1";
function seedPendingDeletion(state: State): void {
  seedDeletionRequest(state, {
    requestId: DELETION_REQUEST_ID,
    documentId: IDS.document,
    requesterId: IDS.student,
  });
}
const GRADE_WORK: Step = {
  path: `/api/v1/teacher/works/${IDS.document}/grade`,
  as: "nastavnik",
  method: "PUT",
  headers: ORIGIN,
  body: { grade: "4", reason: null, publish: false },
};
const PORTABLE_SUBMISSION = "c1312000-0000-4000-8000-000000000001";
// NF-S-PRODULJ-SRV: a pending request of the fake student, for the withdrawal and the decision.
const PENDING_REQUEST = {
  id: "d2e00000-0000-4000-8000-000000000001",
  assignmentId: IDS.assignment,
  studentId: IDS.student,
  kind: "extension" as const,
  proposedAt: "2030-01-01T12:00:00.000Z",
};
/** The work at version 2 with the saved document of version 1. */
const secondVersion = (state: State) => {
  const work = state.works.find((w) => w.documentId === IDS.document);
  const document = work?.versionSnapshots.get(1);
  if (work !== undefined && document !== undefined) {
    work.revision = 2;
    work.versionSnapshots.set(2, document);
  }
};
const pinPortableSubmission = (state: State) => {
  const receipt = state.works.find((work) => work.submissionReceipt !== null)?.submissionReceipt;
  if (receipt) Object.assign(receipt.payload, { submissionId: PORTABLE_SUBMISSION });
};
// The fake's own token of that submission and kind, valid far past any test clock.
const PACKAGE_EXPIRES = 4_102_444_800_000;
const PACKAGE_TOKEN = `${PACKAGE_EXPIRES}.${createHash("sha256")
  .update(`${PORTABLE_SUBMISSION}\npackage\n${PACKAGE_EXPIRES}`)
  .digest("base64url")}`;

// SRV-1703: an invented draft and an invented bank entry. The fake numbers
// what it stores in order (comments-routes.ts nextId): the first draft is
// thread 1 and comment 2, the first bank entry id 1.
const DRAFT_COMMENT_ID = "c1700000-0000-4000-8000-000000000002";
const BANK_ENTRY_ID = "c1700000-0000-4000-8000-000000000001";
const DRAFT_STEP: Step = {
  path: `/api/v1/works/${IDS.document}/comment-drafts`,
  as: "nastavnik",
  headers: ORIGIN,
  body: {
    text: "Napomena o izvoru.",
    anchor: {
      nodeId: randomUUID(),
      quote: "Prvi odlomak rada.",
      prefix: "",
      suffix: "",
      startHint: 0,
      endHint: 18,
    },
  },
};
// F4-EDI-R20-SRV: a general draft (no anchor) with a kind.
const GENERAL_DRAFT_STEP: Step = {
  path: `/api/v1/works/${IDS.document}/comment-drafts/v2`,
  as: "nastavnik",
  headers: ORIGIN,
  body: { text: "Opći komentar o radu.", anchor: null, kind: "praise" },
};
const BANK_STEP: Step = {
  path: "/api/v1/teacher/comment-bank",
  as: "nastavnik",
  headers: ORIGIN,
  body: { text: "Navedite izvor.", kind: "must" },
};

// POST-SRV-PREDLOSCI-KOMENTARA: a teacher's feedback snippet; the fake's first id.
const SNIPPET_ID = "d2071000-0000-4000-8000-000000000001";
const SNIPPET_STEP: Step = {
  path: "/api/v1/teacher/feedback-snippets",
  as: "nastavnik",
  headers: ORIGIN,
  body: { text: "Dobra struktura rada." },
};

// SRV-ED-1: the fake numbers plans and items in order (teacher-editor-routes.ts): the first plan
// is e7ed1000-...-000000000001, its first item ...002; the first bank entry is c1700000-...-01.
const PLAN_ID = "e7ed1000-0000-4000-8000-000000000001";
const PLAN_ITEM_ID = "e7ed1000-0000-4000-8000-000000000002";
const CREATE_PLAN: Step = {
  path: `/api/v1/works/${IDS.document}/revision-plans`,
  as: "nastavnik",
  headers: ORIGIN,
  body: { revision: 1, items: [{ text: "Dopunite uvod primjerom." }] },
};
const PLAN_RESPONSE: Step = {
  path: `/api/v1/works/${IDS.document}/revision-plans/${PLAN_ID}/items/${PLAN_ITEM_ID}/steps`,
  as: "student",
  headers: ORIGIN,
  body: { kind: "response", state: "revised" },
};

// SRV-PLAN-DORADE: a plan with marked items, numbered as the plans above (PLAN_ID first).
const CREATE_MARKED_PLAN: Step = {
  path: `/api/v1/works/${IDS.document}/marked-revision-plans`,
  as: "nastavnik",
  headers: ORIGIN,
  body: {
    revision: 1,
    items: [{ text: "Navedite izvor.", label: "sources", priority: "required" }],
  },
};

// ED-CIJELI-SRV-PRIVATNE-BILJESKE: a teacher's own note; the fake's first id.
const NOTE_STEP: Step = {
  path: `/api/v1/works/${IDS.document}/teacher-notes`,
  as: "nastavnik",
  headers: ORIGIN,
  body: { text: "Bilješka: provjeriti izvor.", anchor: null },
};
const TEACHER_NOTE_ID = "d1300000-0000-4000-8000-000000000001";
// SRV-BILJESKE-RAD: a note beside a whole paragraph, without a quoted passage.
const PARAGRAPH_NOTE_STEP: Step = {
  ...NOTE_STEP,
  body: {
    text: "Bilješka uz cijeli odlomak.",
    anchor: null,
    paragraphId: randomUUID(),
  },
};
// R-3: a note on one step of the replay.
const STEP_NOTE_STEP: Step = {
  ...NOTE_STEP,
  body: {
    text: "Bilješka uz korak reprodukcije.",
    anchor: null,
    step: { eventId: `step-note/${"0a1b2c3d".repeat(8)}/42/3` },
  },
};
// SRV-PREDANO-2: a teacher's own question for the defence.
const DEFENCE_QUESTION_STEP: Step = {
  path: `/api/v1/teacher/works/${IDS.document}/defence-questions`,
  as: "nastavnik",
  headers: ORIGIN,
  body: { text: "Koga uzorak ne obuhvaća?", anchor: null },
};

const DEFENCE_CLAIM = {
  nodeId: "6a5b4c3d-2e1f-4a0b-9c8d-7e6f5a4b3c02",
  quote: "izmišljeni uzorak od 120 studenata",
  prefix: "",
  suffix: "",
  startHint: 0,
  endHint: 34,
};
const DEFENCE_OPEN_STEP: Step = {
  path: `/api/v1/teacher/works/${IDS.document}/defence`,
  as: "nastavnik",
  headers: ORIGIN,
  body: {
    action: "open",
    round: 1,
    after: 0,
    question: "Izmišljeno pitanje?",
    claim: DEFENCE_CLAIM,
  },
};
const DEFENCE_REPLY_STEP: Step = {
  path: `/api/v1/student/works/${IDS.document}/defence`,
  as: "student",
  headers: ORIGIN,
  body: {
    round: 1,
    after: 1,
    argument: "Izmišljeno obrazloženje.",
    evidence: { ...DEFENCE_CLAIM, quote: "izmišljena anketa", startHint: 40, endHint: 57 },
  },
};

// STUDIO-13-SRV: the first row a fresh state makes has this made-up id.
const FIRST_ID = "00000000-0000-4000-8000-000000000001";
const mentoring = (path: string, as: AccountKey, body: object): Step => ({
  path,
  as,
  headers: ORIGIN,
  body,
});
const WORK_PATH = `/api/v1/teacher/works/${IDS.document}`;
const PREP_PLAN = mentoring(`${WORK_PATH}/prep`, "nastavnik", {
  action: "plan",
  round: 1,
  after: 0,
  items: ["Izmišljena stavka pripreme"],
});
const PREP_REFLECT = mentoring(`/api/v1/student/works/${IDS.document}/prep`, "student", {
  round: 1,
  after: 1,
  reflection: "Izmišljeni osvrt.",
});
const TWO_PROPOSE = mentoring(`${WORK_PATH}/two-mentors`, "nastavnik", {
  action: "propose",
  proposal: 1,
  after: 0,
  text: "Izmišljeni prijedlog.",
  anchor: DEFENCE_CLAIM,
});
const NOTE_ADD = mentoring(`${WORK_PATH}/reading-notes`, "nastavnik", {
  action: "add",
  aspect: "argument",
  visibility: "shared",
  text: "Izmišljena bilješka.",
  anchor: DEFENCE_CLAIM,
});
const AGREEMENT_CREATE = mentoring(`${WORK_PATH}/agreements`, "nastavnik", {
  action: "create",
  text: "Izmišljeni dogovor.",
  before: DEFENCE_CLAIM,
  after: null,
});
const GUIDE_PUBLISH = mentoring(
  `/api/v1/teacher/assignments/${IDS.assignment}/group-guides`,
  "nastavnik",
  {
    action: "publish",
    title: "Izmišljene upute",
    group: "Izmišljena skupina",
    intro: "Izmišljeni uvod.",
    steps: ["Prvi korak", "Drugi korak"],
  },
);

const MENTORSHIP_REQUESTS = "/api/v1/mentorship-requests";
const MENTOR_NOTES = `/api/v1/mentorships/${IDS.mentorship}/notes`;
const PRACTICE_PLACEMENT = `/api/v1/practice/placements/${FAKE_PLACEMENT_ID}`;
const PRACTICE_ENTRIES = `${PRACTICE_PLACEMENT}/entries`;
const PRACTICE_ENTRY: Step = {
  path: PRACTICE_ENTRIES,
  as: "student",
  method: "POST",
  headers: ORIGIN,
  body: { date: "2026-03-09", hours: 4, text: "Izmisljen opis rada u izmisljenoj organizaciji." },
};
// SRV-V19-RECENZIJA-UGOVOR: an open round of one review and one rubric, allocated.
const PEER = `/api/v1/teacher/assignments/${IDS.assignment}/peer-review`;
const PEER_ROUND = {
  path: PEER,
  as: "nastavnik",
  method: "PUT",
  headers: ORIGIN,
  body: {
    opensAt: new Date(Date.now() - 3_600_000).toISOString(),
    dueAt: new Date(Date.now() + 86_400_000).toISOString(),
    reviewsPerStudent: 1,
    rubrics: [{ key: "argument", label: "Jasnoca argumenta" }],
  },
} satisfies Step;
const PEER_ALLOCATE: Step = {
  path: `${PEER}/allocations`,
  as: "nastavnik",
  method: "POST",
  headers: ORIGIN,
};
const PEER_TASK = fakePeerTaskId(IDS.assignment, IDS.student, 1);
const QUAL_CODE_NAME = "Kod odnosa";
const QUAL_CODES = "/api/v1/student/qual/codes";
const QUAL_CODE = `${QUAL_CODES}/${fakeQualCodeId(IDS.student, QUAL_CODE_NAME)}`;
const QUAL_CREATE: Step = {
  path: QUAL_CODES,
  as: "student",
  method: "POST",
  headers: ORIGIN,
  body: { name: QUAL_CODE_NAME, description: "Opis." },
};
const PEER_REVIEW: Step = {
  path: `/api/v1/student/peer-review/tasks/${PEER_TASK}/review`,
  as: "student",
  method: "POST",
  headers: ORIGIN,
  body: { byRubric: [{ key: "argument", text: "Izmisljena recenzija." }] },
};
const PEER_SAMPLE: Step = {
  path: `${PEER}/calibration-samples`,
  as: "nastavnik",
  method: "POST",
  headers: ORIGIN,
  body: {
    title: "Probni primjer",
    text: "Probni odlomak o jeseni.",
    levels: [{ key: "argument", level: 4 }],
  },
};
const PEER_SAMPLE_ID = fakePeerSampleId(IDS.assignment, 1);
const MODERATED_ROUND: Step = {
  ...PEER_ROUND,
  body: { ...PEER_ROUND.body, moderated: true },
};
const RECEIVED_ID = randomUUID();
const REQUEST_MENTORSHIP: Step = {
  path: MENTORSHIP_REQUESTS,
  as: "student",
  headers: ORIGIN,
  body: { teacherId: IDS.teacher, workType: "master_thesis" },
};
const MENTORSHIP_REQUEST = `${MENTORSHIP_REQUESTS}/b1400000-0000-4000-8000-000000000001`;

/** SRV-ED-KOM-VISE-MJESTA: an invented text anchor. */
const COMMENT_PLACE = {
  nodeId: randomUUID(),
  quote: "drugo mjesto",
  prefix: "",
  suffix: "",
  startHint: 10,
  endHint: 22,
};
/** ARH-D1: an appointment of the second teacher by the administrator. */
const APPOINT = (action: string): Step => ({
  path: `/api/v1/institution/admin/people/${IDS.teacher2}/${action}`,
  as: "administrator",
  method: "POST",
  headers: ORIGIN,
  body: {},
});
const sheetExport = (path: string): Scenario => ({
  before: [commit("izmisljena-transakcija-1", 0)],
  prepare: (state) => {
    const work = state.works.find((w) => w.documentId === IDS.document);
    if (work === undefined) throw new Error("no work");
    const sheet = {
      schemaVersion: 1,
      kind: "spreadsheet",
      sheets: [
        {
          id: "00000000-0000-4000-8000-0000000000a1",
          name: "Demo",
          rows: 3,
          columns: 2,
          cells: { ["A1"]: { value: 2 }, ["A2"]: { value: null, formula: "=A1*2" } },
        },
      ],
    };
    work.document = Buffer.from(JSON.stringify(sheet)).toString("base64");
  },
  request: { path: `/api/v1/works/${IDS.document}/export/xlsx${path}`, as: "nastavnik" },
});
const SCENARIOS: Record<RouteId, Scenario> = {
  "mentorship.requests.post": { request: REQUEST_MENTORSHIP },
  // F4 wave 2 #3: a declined request carries the teacher's reason.
  "mentorship.student-requests.get": {
    before: [
      REQUEST_MENTORSHIP,
      {
        path: `${MENTORSHIP_REQUEST}/decline`,
        as: "nastavnik",
        headers: ORIGIN,
        body: { reason: "Razlog." },
      },
    ],
    request: { path: "/api/v1/student/mentorship-requests", as: "student" },
  },
  "mentorship.student-mentor-candidates.get": {
    request: { path: "/api/v1/student/mentor-candidates", as: "student" },
  },
  "mentorship.key-dates.get": {
    request: { path: `/api/v1/mentorships/${IDS.mentorship}/key-dates`, as: "student" },
  },
  "mentorship.assignment.get": {
    request: { path: `/api/v1/mentorship-assignments/${IDS.thesis}`, as: "nastavnik" },
  },
  "mentorship.notes.get": { request: { path: MENTOR_NOTES, as: "nastavnik" } },
  "mentorship.notes.post": {
    request: {
      path: MENTOR_NOTES,
      as: "nastavnik",
      method: "POST",
      headers: ORIGIN,
      body: { body: "Izmisljena privatna biljeska." },
    },
  },
  // F4-MEN-R09-SRV: the mentor writes the own text, the student of the mentor reads it.
  "mentorship.working-style.put": {
    request: {
      path: "/api/v1/teacher/mentor-working-style",
      as: "nastavnik",
      method: "PUT",
      headers: ORIGIN,
      body: { text: "Izmisljeni nacin rada: tjedni sastanak." },
    },
  },
  "mentorship.working-style.get": {
    request: { path: `/api/v1/student/mentors/${IDS.teacher}/working-style`, as: "student" },
  },
  // NF-A-MENTOR-PRIJENOS-SRV: the administrator moves the invented mentorship to the second teacher.
  "mentorship.transfer-preview.get": {
    request: {
      path: `/api/v1/institution/teachers/${IDS.teacher}/mentorship-transfer`,
      as: "administrator",
    },
  },
  "mentorship.transfer.post": {
    request: {
      path: `/api/v1/institution/teachers/${IDS.teacher}/mentorship-transfer`,
      as: "administrator",
      method: "POST",
      headers: ORIGIN,
      body: { toTeacherId: IDS.teacher2 },
    },
  },
  "mentorship.mentor-changes.list.get": {
    request: { path: "/api/v1/notifications/mentor-changes", as: "student" },
  },
  // NF-A-MENTOR-ZAMJENA-SRV: the mentor proposes the second teacher; the administrator decides.
  "mentorship.substitution.post": {
    request: {
      path: `/api/v1/mentorships/${IDS.mentorship}/substitutions`,
      as: "nastavnik",
      method: "POST",
      headers: ORIGIN,
      body: {
        substituteId: IDS.teacher2,
        startsAt: "2027-01-11T08:00:00.000Z",
        endsAt: "2027-01-25T08:00:00.000Z",
      },
    },
  },
  "mentorship.substitutions.get": {
    prepare: (state) => seedSubstitution(state, SUBSTITUTION_PENDING, "pending", IDS.teacher2),
    request: { path: "/api/v1/mentor-substitutions", as: "nastavnik" },
  },
  "mentorship.substitution-decision.post": {
    prepare: (state) => seedSubstitution(state, SUBSTITUTION_PENDING, "pending", IDS.teacher2),
    request: {
      path: `/api/v1/institution/mentor-substitutions/${SUBSTITUTION_PENDING}/decision`,
      as: "administrator",
      method: "POST",
      headers: ORIGIN,
      body: { decision: "confirm" },
    },
  },
  "mentorship.substitution-end.post": {
    prepare: (state) => seedSubstitution(state, SUBSTITUTION_PENDING, "confirmed", IDS.teacher2),
    request: {
      path: `/api/v1/mentor-substitutions/${SUBSTITUTION_PENDING}/end`,
      as: "nastavnik",
      method: "POST",
      headers: ORIGIN,
    },
  },
  "mentorship.substitute-notices.list.get": {
    prepare: (state) => seedSubstitution(state, SUBSTITUTION_PENDING, "confirmed", IDS.teacher2),
    request: { path: "/api/v1/notifications/mentor-substitutes", as: "student" },
  },
  // SRV-V19-DNEVNIK-UGOVOR: the practice journal; the invented placement exists from the start.
  "practice.placements.post": {
    request: {
      path: "/api/v1/practice/placements",
      as: "nastavnik",
      method: "POST",
      headers: ORIGIN,
      body: {
        mentorshipId: IDS.mentorship,
        organisationName: "Organizacija B",
        startsOn: "2026-03-02",
        endsOn: "2026-06-30",
      },
    },
  },
  "practice.placements.get": { request: { path: "/api/v1/practice/placements", as: "student" } },
  "practice.entries.get": {
    before: [PRACTICE_ENTRY],
    request: { path: PRACTICE_ENTRIES, as: "nastavnik" },
  },
  "practice.entries.post": { request: PRACTICE_ENTRY },
  "practice.signoffs.post": {
    before: [PRACTICE_ENTRY],
    request: {
      path: `${PRACTICE_PLACEMENT}/signoffs`,
      as: "nastavnik",
      method: "POST",
      headers: ORIGIN,
      body: { throughDate: "2026-03-10", comment: "Potvrdujem zapise." },
    },
  },
  "practice.signoffs.get": {
    request: { path: `${PRACTICE_PLACEMENT}/signoffs`, as: "nastavnik" },
  },
  // SRV-V19-RECENZIJA-UGOVOR: the anonymous peer review; the demo students count as submitted.
  "peer-review.round.put": { request: PEER_ROUND },
  "peer-review.round.get": { before: [PEER_ROUND], request: { path: PEER, as: "nastavnik" } },
  "peer-review.allocate.post": { before: [PEER_ROUND], request: PEER_ALLOCATE },
  "peer-review.teacher-overview.get": {
    before: [PEER_ROUND, PEER_ALLOCATE],
    request: { path: `${PEER}/overview`, as: "nastavnik" },
  },
  "peer-review.review.get": {
    before: [MODERATED_ROUND, PEER_ALLOCATE, PEER_REVIEW],
    request: { path: `${PEER}/reviews/${fakePeerReviewId(PEER_TASK)}`, as: "nastavnik" },
  },
  "peer-review.moderation.post": {
    before: [MODERATED_ROUND, PEER_ALLOCATE, PEER_REVIEW],
    request: {
      path: `${PEER}/reviews/${fakePeerReviewId(PEER_TASK)}/moderation`,
      as: "nastavnik",
      method: "POST",
      headers: ORIGIN,
      body: { action: "approve" },
    },
  },
  "student.peer-review-response.post": {
    before: [MODERATED_ROUND, PEER_ALLOCATE],
    prepare: (state) => seedReceivedReview(state, IDS.assignment, IDS.student, RECEIVED_ID),
    request: {
      path: `/api/v1/student/assignments/${IDS.assignment}/peer-review/reviews/${RECEIVED_ID}/response`,
      as: "student",
      method: "POST",
      headers: ORIGIN,
      body: { response: "Odgovor recenzentu." },
    },
  },
  "peer-review.review-withdrawal.post": {
    before: [PEER_ROUND, PEER_ALLOCATE, PEER_REVIEW],
    request: {
      path: `${PEER}/reviews/${fakePeerReviewId(PEER_TASK)}/withdrawal`,
      as: "nastavnik",
      method: "POST",
      headers: ORIGIN,
      body: { reason: "Izmisljen razlog povlacenja." },
    },
  },
  "student.peer-review-tasks.get": {
    before: [PEER_ROUND, PEER_ALLOCATE],
    request: {
      path: `/api/v1/student/assignments/${IDS.assignment}/peer-review/tasks`,
      as: "student",
    },
  },
  "student.peer-review-work.get": {
    before: [PEER_ROUND, PEER_ALLOCATE],
    request: { path: `/api/v1/student/peer-review/tasks/${PEER_TASK}/work`, as: "student" },
  },
  "student.peer-review.post": { before: [PEER_ROUND, PEER_ALLOCATE], request: PEER_REVIEW },
  "student.peer-reviews-received.get": {
    before: [PEER_ROUND, PEER_ALLOCATE],
    request: {
      path: `/api/v1/student/assignments/${IDS.assignment}/peer-review/received`,
      as: "student",
    },
  },
  // SRV-V19-KALIBRACIJA-SRV: calibration samples and the usefulness of a review.
  "peer-review.calibration-sample.post": { before: [PEER_ROUND], request: PEER_SAMPLE },
  "peer-review.calibration-overview.get": {
    before: [PEER_ROUND, PEER_ALLOCATE, PEER_SAMPLE],
    request: { path: `${PEER}/calibration`, as: "nastavnik" },
  },
  "student.peer-review-calibration.get": {
    before: [PEER_ROUND, PEER_ALLOCATE, PEER_SAMPLE],
    request: {
      path: `/api/v1/student/assignments/${IDS.assignment}/peer-review/calibration`,
      as: "student",
    },
  },
  "student.peer-review-calibration-rating.post": {
    before: [PEER_ROUND, PEER_ALLOCATE, PEER_SAMPLE],
    request: {
      path: `/api/v1/student/assignments/${IDS.assignment}/peer-review/calibration/${PEER_SAMPLE_ID}/rating`,
      as: "student",
      method: "POST",
      headers: ORIGIN,
      body: { levels: [{ key: "argument", level: 2 }] },
    },
  },
  "student.peer-review-usefulness.post": {
    before: [MODERATED_ROUND, PEER_ALLOCATE],
    prepare: (state) => seedReceivedReview(state, IDS.assignment, IDS.student, RECEIVED_ID),
    request: {
      path: `/api/v1/student/assignments/${IDS.assignment}/peer-review/reviews/${RECEIVED_ID}/usefulness`,
      as: "student",
      method: "POST",
      headers: ORIGIN,
      body: { level: 4 },
    },
  },
  // SRV-V18-KODIRANJE-SIFRARNIK: the codebook of a student's own coding.
  "student.qual-codes.get": { before: [QUAL_CREATE], request: { path: QUAL_CODES, as: "student" } },
  "student.qual-codes.post": { request: QUAL_CREATE },
  "student.qual-code.patch": {
    before: [QUAL_CREATE],
    request: {
      path: QUAL_CODE,
      as: "student",
      method: "PATCH",
      headers: ORIGIN,
      body: { description: "Novi opis." },
    },
  },
  "student.qual-code.delete": {
    before: [QUAL_CREATE],
    request: { path: QUAL_CODE, as: "student", method: "DELETE", headers: ORIGIN },
  },
  // SRV-V15-UGOVOR: the stateless analysis.
  "analysis.catalogue.get": { request: { path: "/api/v1/analysis/catalogue", as: "student" } },
  "analysis.runs.post": {
    request: {
      path: "/api/v1/analysis/runs",
      as: "student",
      method: "POST",
      headers: ORIGIN,
      body: {
        analysisId: "descriptive",
        analysisVersion: "1.0.0",
        variables: ["sati"],
        columns: [{ name: "sati", kind: "numeric" }],
        rows: [[1], [2], [null], [4]],
      },
    },
  },
  // SRV-MENTOR-2: forms of the faculty, the mentor's consent and the stage after submission.
  "institution.thesis-forms.get": {
    request: { path: "/api/v1/institution/thesis-forms", as: "student" },
  },
  "institution.thesis-forms.post": {
    request: {
      path: "/api/v1/institution/thesis-forms",
      as: "administrator",
      method: "POST",
      headers: ORIGIN,
      body: {
        code: "izjava-izvornost",
        title: "Izjava o izvornosti rada",
        workTypes: ["master_thesis", "bachelor_thesis"],
        active: true,
      },
    },
  },
  "institution.thesis-settings.get": {
    request: { path: "/api/v1/institution/thesis-settings", as: "administrator" },
  },
  "institution.thesis-settings.put": {
    request: {
      path: "/api/v1/institution/thesis-settings",
      as: "administrator",
      method: "PUT",
      headers: ORIGIN,
      body: { mentorConsentRequired: true },
    },
  },
  "work.thesis-forms.get": {
    request: { path: `/api/v1/works/${IDS.document}/thesis-forms`, as: "student" },
  },
  "work.thesis-form.put": {
    request: {
      path: `/api/v1/works/${IDS.document}/thesis-forms/prijava-teme`,
      as: "student",
      method: "PUT",
      headers: ORIGIN,
      body: { state: "submitted" },
    },
  },
  "work.mentor-consent.get": {
    request: { path: `/api/v1/works/${IDS.document}/mentor-consent`, as: "student" },
  },
  "work.mentor-consent.put": {
    request: {
      path: `/api/v1/works/${IDS.document}/mentor-consent`,
      as: "nastavnik",
      method: "PUT",
      headers: ORIGIN,
      body: { given: true, comment: "Rad je spreman za predaju." },
    },
  },
  "work.thesis-stage.get": {
    request: { path: `/api/v1/works/${IDS.document}/thesis-stage`, as: "student" },
  },
  "work.thesis-stage.put": {
    request: {
      path: `/api/v1/works/${IDS.document}/thesis-stage`,
      as: "administrator",
      method: "PUT",
      headers: ORIGIN,
      body: { stage: "defense_scheduled", defenseAt: "2027-06-15T09:00:00Z" },
    },
  },
  // ED-NOV-02-SRV: what a student adds to a thesis for the repository.
  "work.repository-details.get": {
    request: { path: `/api/v1/works/${IDS.document}/repository-details`, as: "student" },
  },
  "work.repository-details.put": {
    request: {
      path: `/api/v1/works/${IDS.document}/repository-details`,
      as: "student",
      method: "PUT",
      headers: ORIGIN,
      body: {
        expectedVersion: 0,
        language: "hr",
        titles: [],
        abstracts: [],
        keywords: [],
        funding: null,
        statement: null,
        access: null,
      },
    },
  },
  // SRV-V16-TEMA-PRIJEDLOG: the topic of a thesis, proposed by the student and decided by the mentor.
  "work.thesis-topic.get": {
    request: { path: `/api/v1/works/${IDS.document}/thesis-topic`, as: "student" },
  },
  "work.thesis-topic.put": {
    request: {
      path: `/api/v1/works/${IDS.document}/thesis-topic`,
      as: "student",
      method: "PUT",
      headers: ORIGIN,
      body: { title: "Tema rada", summary: "Kratak opis." },
    },
  },
  "work.thesis-topic-decision.post": {
    before: [
      {
        path: `/api/v1/works/${IDS.document}/thesis-topic`,
        as: "student",
        method: "PUT",
        headers: ORIGIN,
        body: { title: "Tema rada" },
      },
    ],
    request: {
      path: `/api/v1/works/${IDS.document}/thesis-topic/decision`,
      as: "nastavnik",
      method: "POST",
      headers: ORIGIN,
      body: { version: 1, decision: "approved" },
    },
  },
  // SRV-V16-POVJERENSTVO-ZAPIS: the committee of a thesis as a list kept with the work.
  "work.thesis-committee.get": {
    request: { path: `/api/v1/works/${IDS.document}/thesis-committee`, as: "student" },
  },
  "work.thesis-committee.put": {
    request: {
      path: `/api/v1/works/${IDS.document}/thesis-committee`,
      as: "administrator",
      method: "PUT",
      headers: ORIGIN,
      body: {
        members: [
          { userId: IDS.teacher, role: "chair" },
          { userId: IDS.teacher2, role: "member" },
        ],
      },
    },
  },
  // NF-S-REPOZITORIJ-SRV: the package of a defended thesis, read by the student owner.
  "work.repository-package.get": {
    before: [
      {
        path: `/api/v1/works/${IDS.document}/thesis-stage`,
        as: "administrator",
        method: "PUT",
        headers: ORIGIN,
        body: { stage: "defended", defenseAt: "2027-06-15T09:00:00Z" },
      },
    ],
    request: { path: `/api/v1/works/${IDS.document}/repository-package`, as: "student" },
  },
  // ED-NOV-02-SRV: the second version of that package, with the record of the student.
  "work.repository-package-second.get": {
    before: [
      {
        path: `/api/v1/works/${IDS.document}/thesis-stage`,
        as: "administrator",
        method: "PUT",
        headers: ORIGIN,
        body: { stage: "defended", defenseAt: "2027-06-15T09:00:00Z" },
      },
    ],
    request: { path: `/api/v1/works/${IDS.document}/repository-package/v2`, as: "student" },
  },
  // SRV-V16-POPIS-FAKULTET: the theses of the faculty, read by the administrator.
  "institution.thesis-overview.get": {
    request: { path: "/api/v1/institution/thesis-overview?limit=1", as: "administrator" },
  },
  // NF-A-IZVJESCE-DEKANAT-SRV: the counts per group for the dean's office.
  "institution.thesis-report.get": {
    request: { path: "/api/v1/institution/thesis-overview/report", as: "administrator" },
  },
  "institution.thesis-report-csv.get": {
    request: { path: "/api/v1/institution/thesis-overview/report/csv", as: "administrator" },
  },
  // SRV-IZVJESCA-USTANOVE-DODATAK: the report by study programme, and its totals.
  "institution.thesis-report-filtered.get": {
    request: {
      path: "/api/v1/institution/thesis-overview/report/filtered?studyProgramme=unknown",
      as: "administrator",
    },
  },
  "institution.thesis-report-filtered-csv.get": {
    request: {
      path: "/api/v1/institution/thesis-overview/report/filtered/csv?studyProgramme=graduate",
      as: "administrator",
    },
  },
  "institution.thesis-report-totals-csv.get": {
    request: {
      path: "/api/v1/institution/thesis-overview/report/totals/csv",
      as: "administrator",
    },
  },
  "mentorship.request-approve.post": {
    before: [REQUEST_MENTORSHIP],
    request: { path: `${MENTORSHIP_REQUEST}/approve`, as: "nastavnik", headers: ORIGIN },
  },
  "mentorship.request-decline.post": {
    before: [REQUEST_MENTORSHIP],
    request: {
      path: `${MENTORSHIP_REQUEST}/decline`,
      as: "nastavnik",
      headers: ORIGIN,
      body: { reason: "Razlog." },
    },
  },
  "mentorship.request-withdraw.post": {
    before: [REQUEST_MENTORSHIP],
    request: { path: `${MENTORSHIP_REQUEST}/withdraw`, as: "student", headers: ORIGIN },
  },
  "student.declaration.get": {
    request: { path: `/api/v1/student/assignments/${IDS.assignment}/declaration`, as: "student" },
  },
  "student.declaration-conversations.get": {
    request: {
      path: `/api/v1/student/assignments/${IDS.assignment}/declaration-conversations`,
      as: "student",
    },
  },
  "student.declaration.put": {
    before: [commit("c0000000-0000-4000-8000-000000000197", 0)],
    request: {
      path: `/api/v1/student/assignments/${IDS.assignment}/declaration`,
      as: "student",
      method: "PUT",
      headers: ORIGIN,
      body: {
        baseVersion: 0,
        revision: 1,
        form: { formId: "test-izjava", formVersion: 1, formSha256: "a".repeat(64) },
        ownWork: { confirmed: false },
        humanHelp: { received: false, entries: [] },
        ai: { use: null, declaredTools: [], attachments: [], externalAttachmentIds: [] },
        confirm: false,
      },
    },
  },
  // F4-PRE-R02-SRV: the declaration-v2 routes over the same store.
  "student.declaration-second.get": {
    request: {
      path: `/api/v1/student/assignments/${IDS.assignment}/declaration-v2`,
      as: "student",
    },
  },
  "student.declaration-second.put": {
    before: [commit("c0000000-0000-4000-8000-000000000197", 0)],
    request: {
      path: `/api/v1/student/assignments/${IDS.assignment}/declaration-v2`,
      as: "student",
      method: "PUT",
      headers: ORIGIN,
      body: {
        baseVersion: 0,
        revision: 1,
        form: { formId: "test-izjava", formVersion: 1, formSha256: "a".repeat(64) },
        ownWork: { confirmed: false },
        humanHelp: { received: false, entries: [] },
        ai: { use: null, declaredTools: [], attachments: [], externalAttachmentIds: [] },
        confirm: false,
      },
    },
  },
  // AI-RECORDED-5000: the declaration-v3 routes, alike.
  "student.declaration-third.get": {
    request: {
      path: `/api/v1/student/assignments/${IDS.assignment}/declaration-v3`,
      as: "student",
    },
  },
  "student.declaration-third.put": {
    before: [commit("c0000000-0000-4000-8000-0000000005a3", 0)],
    request: {
      path: `/api/v1/student/assignments/${IDS.assignment}/declaration-v3`,
      as: "student",
      method: "PUT",
      headers: ORIGIN,
      body: {
        baseVersion: 0,
        revision: 1,
        form: { formId: "test-izjava", formVersion: 1, formSha256: "a".repeat(64) },
        ownWork: { confirmed: false },
        humanHelp: { received: false, entries: [] },
        ai: { use: null, declaredTools: [], attachments: [], externalAttachmentIds: [] },
        confirm: false,
      },
    },
  },
  "student.declaration-attachments.post": {
    request: {
      path: `/api/v1/student/assignments/${IDS.assignment}/declaration-attachments`,
      as: "student",
      method: "POST",
      headers: { ...ORIGIN, "content-type": "text/plain" },
      raw: "Ispis",
    },
  },
  "student.assistant-request.post": {
    request: {
      path: "/api/v1/student/assistant/requests",
      as: "student",
      headers: { ...ORIGIN, "idempotency-key": randomUUID() },
      body: {
        assignmentId: IDS.assignment,
        conversationId: null,
        purposeCatalogVersion: 1,
        purposeKey: "proofreading",
        paragraph: "Odlomak o vodenim mlinovima.",
      },
    },
  },
  "student.assistant-conversation.get": {
    request: {
      path: "/api/v1/student/assistant/conversations/00000000-0000-4000-8000-0000000000c1",
      as: "student",
    },
  },
  "work.interview.get": { before: [ADD_QUESTION], request: { path: INTERVIEW, as: "nastavnik" } },
  "work.interview-pdf.get": {
    before: [ADD_QUESTION, INVITE],
    request: { path: `${INTERVIEW}/pdf`, as: "nastavnik" },
  },
  "work.interview-questions.post": { request: ADD_QUESTION },
  "work.interview-questions.delete": {
    before: [ADD_QUESTION],
    request: {
      path: `${INTERVIEW}/questions/${INTERVIEW_QUESTION_ID}`,
      as: "nastavnik",
      method: "DELETE",
      headers: ORIGIN,
    },
  },
  "work.interview-question-close.post": {
    before: [ADD_QUESTION, INVITE],
    request: {
      path: `${INTERVIEW}/questions/${INTERVIEW_QUESTION_ID}/close`,
      as: "nastavnik",
      headers: ORIGIN,
      body: { systemError: false, reason: "Izmišljeni razlog." },
    },
  },
  "work.interview-question-criterion.put": {
    before: [ADD_QUESTION],
    request: {
      method: "PUT",
      path: `${INTERVIEW}/questions/${INTERVIEW_QUESTION_ID}/criterion`,
      as: "nastavnik",
      headers: ORIGIN,
      body: { criterion: { rubricVersion: 0, criterionId: "sources" } },
    },
  },
  "work.interview-invite.post": { before: [ADD_QUESTION], request: INVITE },
  // PROC-RAZGOVOR-SRV: no provider in the dev server, so the teacher reads ai_disabled.
  "work.interview-question-suggestions.post": {
    request: { path: `${INTERVIEW}/question-suggestions`, as: "nastavnik", headers: ORIGIN },
    refused: "ai_disabled",
  },
  "work.interview-appointment.put": {
    request: {
      path: `${INTERVIEW}/appointment`,
      as: "nastavnik",
      method: "PUT",
      headers: ORIGIN,
      body: { place: "Ured 12", at: new Date(Date.now() + 86_400_000).toISOString() },
    },
  },
  "work.interview-held.post": {
    before: [ADD_QUESTION, INVITE],
    request: {
      path: `${INTERVIEW}/held`,
      as: "nastavnik",
      headers: ORIGIN,
      body: { date: new Date().toISOString().slice(0, 10) },
    },
  },
  "work.interview-explanations.post": {
    before: [ADD_QUESTION, INVITE],
    request: {
      path: `${INTERVIEW}/explanations`,
      as: "student",
      headers: ORIGIN,
      body: { text: "Objašnjenje." },
    },
  },
  "work.interview-notes.post": {
    before: [ADD_QUESTION, INVITE],
    request: {
      path: `${INTERVIEW}/notes`,
      as: "student",
      headers: ORIGIN,
      body: {
        fileName: "biljeska.txt",
        mediaType: "text/plain",
        contentBase64: Buffer.from("Bilješka.").toString("base64"),
      },
    },
  },
  "work.consultation-slots.get": {
    before: [REQUEST_SLOT],
    request: { path: CONSULTATION_SLOTS, as: "nastavnik" },
  },
  "work.consultation-slots.post": { request: REQUEST_SLOT },
  // SRV-MENTOR-1: slot details, a request with topic and preparation, and the closing moves.
  "work.consultation-slot-details.get": {
    before: [REQUEST_SLOT_DETAIL],
    request: { path: `/api/v1/works/${IDS.document}/consultation-slot-details`, as: "nastavnik" },
  },
  "work.consultation-slot-requests.post": { request: REQUEST_SLOT_DETAIL },
  "work.consultation-slot-close.post": {
    before: [REQUEST_SLOT_DETAIL],
    request: {
      path: `${CONSULTATION_SLOTS}/c0200000-0000-4000-8000-000000000001/close`,
      as: "nastavnik",
      headers: ORIGIN,
      body: { action: "decline", reason: "Razlog: termin je zauzet." },
    },
  },
  "mentorship.open.post": { request: OPEN_MENTORSHIP },
  "mentorship.student-mentorships.get": {
    before: [OPEN_MENTORSHIP],
    request: { path: "/api/v1/student/mentorships", as: "student" },
  },
  "notifications.mentorship-opened.list.get": {
    before: [OPEN_MENTORSHIP],
    request: { path: "/api/v1/notifications/mentorship-opened", as: "student" },
  },
  "work.consultation-slots.patch": {
    before: [REQUEST_SLOT],
    request: {
      path: `${CONSULTATION_SLOTS}/c0200000-0000-4000-8000-000000000001`,
      as: "nastavnik",
      method: "PATCH",
      headers: ORIGIN,
      body: { action: "confirm" },
    },
  },
  "auth.backchannel-logout.post": {
    request: {
      path: "/api/v1/auth/backchannel-logout",
      body: new URLSearchParams({ logout_token: newLink() }).toString(),
      headers: { "content-type": "application/x-www-form-urlencoded" },
    },
  },
  "auth.callback.get": { request: { path: "/api/v1/auth/callback" } },
  "auth.login.get": { request: { path: "/api/v1/auth/login" } },
  "auth.logout-all.post": {
    request: { path: "/api/v1/auth/logout-all", as: "student", method: "POST" },
  },
  "auth.logout.post": { request: { path: "/api/v1/auth/logout", as: "student", method: "POST" } },
  "auth.webauthn-assertion.post": {
    request: {
      path: "/api/v1/auth/webauthn/assertion",
      as: "student",
      body: {
        authenticatorData: B64(0, 1),
        clientDataJSON: B64(0, 1),
        credentialId: B64(0, 1),
        signature: B64(0, 1),
      },
    },
  },
  "auth.second-factor.get": { request: { path: "/api/v1/auth/second-factor", as: "student" } },
  "auth.totp-enrolment.post": {
    request: { path: "/api/v1/auth/totp/enrolment", as: "nastavnik", body: {} },
  },
  "auth.totp-enrolment-confirm.post": {
    request: {
      path: "/api/v1/auth/totp/enrolment/confirm",
      as: "nastavnik",
      body: { code: "123456" },
    },
  },
  "auth.totp-verify.post": {
    request: { path: "/api/v1/auth/totp/verify", as: "nastavnik", body: { code: "123456" } },
  },
  "auth.totp-recovery.post": {
    request: {
      path: "/api/v1/auth/totp/recovery",
      as: "nastavnik",
      body: { code: "ABCD-EFGH-IJKL-MNOP" },
    },
  },
  "auth.totp-recovery-codes.post": {
    request: { path: "/api/v1/auth/totp/recovery-codes", as: "nastavnik", body: {} },
  },
  "auth.webauthn-challenge.post": {
    request: {
      path: "/api/v1/auth/webauthn/challenge",
      as: "student",
      body: { purpose: "registration" },
    },
  },
  "auth.webauthn-registration.post": {
    request: {
      path: "/api/v1/auth/webauthn/registration",
      as: "student",
      body: { authenticatorData: B64(0, 1), clientDataJSON: B64(0, 1), credentialId: B64(0, 1) },
    },
  },
  "public.verification.post": {
    request: {
      path: "/api/v1/public/verification",
      body: example("public.verification.post", "match").body,
    },
  },
  "public.verification-code.post": {
    request: {
      path: "/api/v1/public/verification/code",
      body: example("public.verification-code.post", "match").body,
    },
  },
  "public.drawing-verification.post": {
    request: {
      path: "/api/v1/public/verification/drawing",
      body: example("public.drawing-verification.post", "match").body,
    },
  },
  "client.context.post": {
    request: {
      path: "/api/v1/client-context",
      body: {
        app: "web",
        appVersion: "1.0.0",
        browser: "firefox",
        device: "desktop",
        os: "linux",
        screen: "expanded",
      },
    },
  },
  "client.error.post": {
    request: {
      path: "/api/v1/client-error",
      body: { appVersion: "1.4.0", errorClass: "type_error", kind: "error", page: "assignments" },
    },
  },
  "csp.reports.post": {
    request: {
      path: "/api/v1/csp-reports",
      body: '[{"type":"csp-violation","body":{"effectiveDirective":"img-src","disposition":"report"}}]',
      headers: { "content-type": "application/reports+json" },
    },
  },
  "csp.report-uri.post": {
    request: {
      path: "/api/v1/csp-report-uri",
      body: '{"csp-report":{"effective-directive":"img-src","disposition":"report"}}',
      headers: { "content-type": "application/csp-report" },
    },
  },
  "collaboration.comments.post": {
    before: [
      commit("izmisljena-transakcija-1", 0),
      {
        path: "/api/v1/comments/create",
        as: "nastavnik",
        body: {
          anchor: ANCHOR,
          body: "Komentar.",
          documentId: IDS.document,
          revision: 1,
        },
      },
    ],
    request: { path: "/api/v1/comments/list", as: "student", body: { documentId: IDS.document } },
  },
  // SRV-ED-KOM-POTVRDA: the teacher's thread, resolved, then confirmed by the teacher.
  "collaboration.comment-confirmation.post": {
    prepare: (state) => {
      const work = state.works.find((w) => w.documentId === IDS.document)!;
      state.comments.push({
        id: "00000000-0000-4000-8000-0000000d4701",
        threadId: "00000000-0000-4000-8000-0000000d4702",
        documentId: work.documentId,
        authorId: IDS.teacher,
        body: "Obavezni komentar.",
        anchor: null,
        revision: 1,
        at: "2026-12-03T10:00:00.000Z",
        deletedAt: null,
      });
      state.threads.set("00000000-0000-4000-8000-0000000d4702", "resolved");
    },
    request: {
      path: "/api/v1/comment-confirmation/confirm",
      as: "nastavnik",
      body: { threadId: "00000000-0000-4000-8000-0000000d4702" },
    },
  },
  // OC-22: the teacher's own thread gets a criterion of the default rubric.
  "collaboration.comment-criterion.post": {
    prepare: (state) => {
      const work = state.works.find((w) => w.documentId === IDS.document)!;
      state.comments.push({
        id: "00000000-0000-4000-8000-0000000d2201",
        threadId: "00000000-0000-4000-8000-0000000d2202",
        documentId: work.documentId,
        authorId: IDS.teacher,
        body: "Komentar uz kriterij.",
        anchor: null,
        revision: 1,
        at: "2026-12-03T10:00:00.000Z",
        deletedAt: null,
      });
    },
    request: {
      path: "/api/v1/comment-criteria",
      as: "nastavnik",
      body: {
        criterion: { rubricVersion: 0, criterionId: "sources" },
        documentId: IDS.document,
        threadId: "00000000-0000-4000-8000-0000000d2202",
      },
    },
  },
  // SRV-ED-KOM-VISE-MJESTA: the teacher's thread with a place; the teacher adds a second one.
  "collaboration.comment-place.post": {
    prepare: (state) => {
      const work = state.works.find((w) => w.documentId === IDS.document)!;
      state.comments.push({
        id: "00000000-0000-4000-8000-0000000d5601",
        threadId: "00000000-0000-4000-8000-0000000d5602",
        documentId: work.documentId,
        authorId: IDS.teacher,
        body: "Komentar na više mjesta.",
        anchor: { ...COMMENT_PLACE, startHint: 0, endHint: 6, quote: "Prvo m" },
        revision: 1,
        at: "2026-12-03T10:00:00.000Z",
        deletedAt: null,
      });
    },
    request: {
      path: "/api/v1/comment-places",
      as: "nastavnik",
      body: {
        anchor: COMMENT_PLACE,
        documentId: IDS.document,
        threadId: "00000000-0000-4000-8000-0000000d5602",
      },
    },
  },
  // ED-OGL-18-MJESTO-SRV: the comment names revision 1, so the work has one first.
  "collaboration.placed-comment.post": {
    before: [commit("izmisljena-transakcija-1", 0)],
    request: {
      path: "/api/v1/placed-comments",
      as: "nastavnik",
      body: {
        body: "Komentar na cijeli odlomak.",
        documentId: IDS.document,
        place: { type: "node", nodeId: COMMENT_PLACE.nodeId, quote: "Prvi odlomak." },
        revision: 1,
      },
    },
  },
  "collaboration.revision-requests.post": {
    before: [createRequest],
    request: {
      path: "/api/v1/revision-requests/list",
      as: "student",
      body: { documentId: IDS.document },
    },
  },
  // SRV-ED42-PRIJEDLOZI: a live state whose first paragraph holds the quote, and one pending suggestion.
  "collaboration.suggestions-list.post": {
    prepare: prepareSuggestion,
    request: {
      path: "/api/v1/suggestions/list",
      as: "student",
      body: { documentId: IDS.document },
    },
  },
  "collaboration.suggestions-list-reasons.post": {
    prepare: prepareSuggestion,
    request: {
      path: "/api/v1/suggestions/list-with-reasons",
      as: "student",
      body: { documentId: IDS.document },
    },
  },
  "collaboration.suggestions.post": {
    prepare: prepareSuggestion,
    request: {
      path: "/api/v1/suggestions",
      as: "nastavnik",
      body: { anchor: ANCHOR, documentId: IDS.document, text: "Primjer" },
    },
  },
  "collaboration.shared-suggestions.post": {
    prepare(state) {
      prepareSuggestion(state);
      prepareShare(state);
      const w = state.works.find((work) => work.documentId === IDS.document)!;
      w.versionSnapshots.set(1, Buffer.from(w.live!.json).toString("base64"));
    },
    request: {
      path: "/api/v1/collaboration/suggestions/shared",
      as: "nastavnik",
      body: { anchor: ANCHOR, documentId: IDS.document, revision: 1, text: "Primjer" },
    },
  },
  "collaboration.suggestion-accept.post": {
    prepare: prepareSuggestion,
    request: {
      path: "/api/v1/suggestions/accept",
      as: "student",
      body: { suggestionId: SUGGESTION_ID },
    },
  },
  "collaboration.suggestion-origins.post": {
    prepare: prepareSuggestion,
    request: {
      path: "/api/v1/suggestions/origins",
      as: "nastavnik",
      body: { documentId: IDS.document, revision: 1 },
    },
  },
  "collaboration.suggestion-reject.post": {
    prepare: prepareSuggestion,
    request: {
      path: "/api/v1/suggestions/reject",
      as: "student",
      body: { suggestionId: SUGGESTION_ID },
    },
  },
  "collaboration.revision-send.post": {
    before: [createRequest],
    request: {
      path: "/api/v1/revision-send",
      as: "student",
      body: { documentId: IDS.document, message: null },
    },
  },
  "downloads.manifest.get": { request: { path: "/api/v1/downloads/manifest" } },
  "evidence.commit.post": { request: commit("izmisljena-transakcija-1", 0) },
  // ED-D-AITRANSFER-SRV: the v4 path, the same commit.
  "evidence.commit-four.post": {
    request: { ...commit("izmisljena-transakcija-1", 0), path: "/api/v1/evidence/commit/v4" },
  },
  // PASTE-IZVOR-SRV: the paste source path, the same commit.
  "evidence.commit-paste.post": {
    request: { ...commit("izmisljena-transakcija-1", 0), path: "/api/v1/evidence/commit/paste" },
  },
  "evidence.open.post": {
    request: {
      path: "/api/v1/evidence/open",
      as: "student",
      headers: EVIDENCE,
      body: { assignmentId: IDS.assignment },
    },
  },
  "evidence.replay.post": {
    before: [commit("izmisljena-transakcija-1", 0)],
    request: {
      path: "/api/v1/evidence/replay",
      as: "nastavnik",
      headers: EVIDENCE,
      body: { documentId: IDS.document, from: 0 },
    },
  },
  "evidence.replay-authors.post": {
    before: [commit("izmisljena-transakcija-1", 0)],
    request: {
      path: "/api/v1/evidence/replay-authors",
      as: "nastavnik",
      headers: EVIDENCE,
      body: { documentId: IDS.document, from: 0 },
    },
  },
  "evidence.team-changes.post": {
    // The mode changes only before the first acknowledgment.
    seed: (state) => state.assignments.find((a) => a.id === IDS.assignment)?.acknowledged.clear(),
    before: [
      { ...TEAMS_ON_STEP, body: { ...TEAMS_ON, documentMode: "shared_document" } },
      TEAM_CREATE_STEP,
    ],
    request: {
      path: "/api/v1/evidence/team-changes",
      as: "student",
      headers: EVIDENCE,
      body: { documentId: `${FAKE_TEAM_ID.slice(0, -4)}d000`, fromRevision: "0" },
    },
  },
  "institution.assignment.get": { request: { path: A, as: "nastavnik" } },
  "teacher.assignment-grade.get": {
    request: { path: `/api/v1/teacher/assignments/${IDS.assignment}/grade`, as: "nastavnik" },
  },
  "institution.enrollment-code-state.get": {
    request: {
      path: `${C}/enrollment-code/state`,
      as: "nastavnik",
    },
  },
  "institution.acknowledgment.post": {
    request: {
      path: `${A}/acknowledgment`,
      as: "student",
      body: { versionNo: 1, fingerprint: "0".repeat(64) },
    },
  },
  "institution.assignment-versions.post": {
    request: { path: `${A}/versions`, as: "nastavnik", body: VERSION },
  },
  "institution.admin-courses.post": {
    request: {
      path: "/api/v1/institution/admin/courses",
      as: "administrator",
      body: {
        name: "Kolegij administratorice",
        academicYear: "2026/2027",
        aiPolicy: "prohibited",
        holderId: IDS.teacher2,
        groups: ["Grupa A"],
      },
    },
  },
  // SRV-ADMIN-2: the preview of a list with the second student, then the confirmation of an unknown import.
  "institution.roster-imports.post": {
    request: {
      path: `/api/v1/institution/admin/courses/${IDS.course}/roster-imports`,
      as: "administrator",
      body: {
        source: "merlin",
        csv: `identifikator;ime;prezime\r\n${FAKE_AAI_IDENTIFIERS["student-2"]};Marko;Ljubić\r\n`,
      },
    },
  },
  "institution.roster-import-confirm.post": {
    prepare: (state) =>
      plantRosterImport(state, ROSTER_IMPORT, IDS.course, [IDS.student2], new Date(8.64e15)),
    request: {
      path: `/api/v1/institution/admin/roster-imports/${ROSTER_IMPORT}/confirm`,
      as: "administrator",
      body: {},
    },
  },
  // NF-A-UVOZ-NASTAVNIKA-SRV: the preview of a list with one new teacher, then the confirmation and
  // the read of a planted import.
  "institution.teacher-imports.post": {
    request: {
      path: "/api/v1/institution/admin/teacher-imports",
      as: "administrator",
      body: {
        csv: `identifikator;ime;prezime\r\n${NEW_TEACHER.identifier};${NEW_TEACHER.givenName};${NEW_TEACHER.familyName}\r\n`,
      },
    },
  },
  "institution.teacher-import-confirm.post": {
    prepare: (state) =>
      plantTeacherImport(state, TEACHER_IMPORT, TEACHER_IMPORT_ROWS, new Date(8.64e15)),
    request: {
      path: `/api/v1/institution/admin/teacher-imports/${TEACHER_IMPORT}/confirm`,
      as: "administrator",
      body: {},
    },
  },
  "institution.teacher-import.get": {
    prepare: (state) =>
      plantTeacherImport(state, TEACHER_IMPORT, TEACHER_IMPORT_ROWS, new Date(8.64e15)),
    request: {
      path: `/api/v1/institution/admin/teacher-imports/${TEACHER_IMPORT}`,
      as: "administrator",
    },
  },
  // SRV-V22-ISVU-POPIS: the trial source's courses of a year, and the preview of one course's students.
  "institution.isvu-courses.get": {
    request: {
      path: "/api/v1/institution/admin/isvu/courses?academicYear=2026%2F2027",
      as: "administrator",
    },
  },
  "institution.isvu-roster-imports.post": {
    request: {
      path: `/api/v1/institution/admin/courses/${IDS.course}/isvu-roster-imports`,
      as: "administrator",
      body: { sourceCourseKey: "SYN-101" },
    },
  },
  // NF-N-ISVU-OCJ-SRV: the teacher's export of grades to the trial source, preview and confirmation.
  "teacher.isvu-grades-preview.post": { request: GRADES_PREVIEW },
  "teacher.isvu-grades-confirm.post": {
    before: [GRADES_PREVIEW],
    request: {
      path: `/api/v1/teacher/courses/${IDS.course}/isvu-grades/${fakeGradeExportId(1)}/confirm`,
      as: "nastavnik",
      body: { requestKey: randomUUID() },
    },
  },
  "institution.admin-courses.get": {
    request: {
      path: "/api/v1/institution/admin/courses",
      as: "administrator",
      query: "?academicYear=2026/2027",
    },
  },
  "institution.academic-years.get": {
    request: { path: "/api/v1/institution/admin/academic-years", as: "administrator" },
  },
  "institution.teacher-roles.get": {
    request: { path: "/api/v1/institution/teachers", as: "administrator" },
  },
  "institution.course-assignments.post": {
    request: {
      path: `${C}/assignments`,
      as: "nastavnik",
      body: (({ expectedVersion: _v, ...content }) => ({
        requestKey: randomUUID(),
        ...content,
      }))(VERSION),
    },
  },
  "institution.course-group-teachers.post": {
    request: {
      path: `/api/v1/institution/groups/${IDS.groupA}/teachers`,
      as: "nastavnik",
      body: { teacherId: IDS.teacher2 },
    },
  },
  "institution.course-groups.get": { request: { path: `${C}/groups`, as: "nastavnik" } },
  // SRV-V19-GRUPA-UGOVOR: work teams; the first team of a fake state has FAKE_TEAM_ID.
  "institution.assignment-team-setting.put": { request: TEAMS_ON_STEP },
  "institution.assignment-team-setting.get": {
    before: [TEAMS_ON_STEP],
    request: { path: TEAM_SETTING_PATH, as: "nastavnik" },
  },
  "student.work-team.get": {
    before: [TEAMS_ON_STEP, TEAM_CREATE_STEP],
    request: { path: WORK_TEAM_BASE, as: "student" },
  },
  "student.work-team.post": { before: [TEAMS_ON_STEP], request: TEAM_CREATE_STEP },
  "teacher.work-teams.get": {
    before: [TEAMS_ON_STEP, TEAM_CREATE_STEP],
    request: { path: TEACHER_TEAMS, as: "nastavnik" },
  },
  "teacher.work-teams.post": {
    before: [TEAMS_ON_STEP],
    request: { path: TEACHER_TEAMS, as: "nastavnik", headers: ORIGIN, body: {} },
  },
  "teacher.work-teams-second.post": {
    before: [TEAMS_ON_STEP],
    request: {
      path: `${TEACHER_TEAMS}-v2`,
      as: "nastavnik",
      headers: ORIGIN,
      body: { requestKey: randomUUID() },
    },
  },
  "teacher.work-team-member.post": {
    prepare: (state) => {
      state.courses.find((course) => course.id === IDS.course)?.studentIds.push(IDS.student2);
    },
    before: [TEAMS_ON_STEP, TEAM_CREATE_STEP],
    request: {
      path: `${TEACHER_TEAMS}/${FAKE_TEAM_ID}/members`,
      as: "nastavnik",
      headers: ORIGIN,
      body: { studentId: IDS.student2, action: "add" },
    },
  },
  "student.work-team-contribution.get": {
    before: [TEAMS_ON_STEP, TEAM_CREATE_STEP],
    request: { path: `${WORK_TEAM_BASE}/contribution`, as: "student" },
  },
  "teacher.work-team-contribution.get": {
    before: [TEAMS_ON_STEP, TEAM_CREATE_STEP],
    request: { path: `${TEACHER_TEAMS}/${FAKE_TEAM_ID}/contribution`, as: "nastavnik" },
  },
  // TIM-ROK-IZNIMKA-SRV: a work team's extension or late exception.
  "teacher.team-deadline-grants.get": {
    before: [TEAMS_ON_STEP, TEAM_CREATE_STEP],
    request: {
      path: `/api/v1/teacher/assignments/${IDS.assignment}/team-deadline-grants`,
      as: "nastavnik",
      method: "GET",
    },
  },
  "teacher.team-deadline-grant.post": {
    before: [TEAMS_ON_STEP, TEAM_CREATE_STEP],
    request: {
      path: `/api/v1/teacher/assignments/${IDS.assignment}/team-deadline-grants`,
      as: "nastavnik",
      headers: ORIGIN,
      body: {
        teamId: FAKE_TEAM_ID,
        kind: "late_exception",
        at: "2030-01-01T12:00:00.000Z",
        reasonId: "agreement",
      },
    },
  },
  "student.work-team-document.get": {
    before: [TEAMS_ON_STEP, TEAM_CREATE_STEP],
    request: { path: `${WORK_TEAM_BASE}/document`, as: "student" },
  },
  "teacher.work-team-document.get": {
    before: [TEAMS_ON_STEP, TEAM_CREATE_STEP],
    request: { path: `${TEACHER_TEAMS}/${FAKE_TEAM_ID}/document`, as: "nastavnik" },
  },
  "institution.teaching-team.get": { request: { path: TEAM, as: "nastavnik" } },
  "institution.teaching-team-view.get": { request: { path: `${TEAM}/view`, as: "nastavnik" } },
  "institution.teaching-team-candidates.get": {
    request: { path: `${TEAM}/candidates`, as: "nastavnik" },
  },
  "institution.teaching-team.post": { request: SET_TEAM },
  "institution.teaching-group-members.put": {
    before: [SET_TEAM],
    request: {
      path: `/api/v1/courses/${IDS.course}/groups/${IDS.groupA}/members`,
      method: "PUT",
      as: "nastavnik",
      headers: ORIGIN,
      body: { assistantIds: [IDS.teacher2], studentIds: [IDS.student] },
    },
  },
  "institution.course-groups.post": {
    request: { path: `${C}/groups`, as: "nastavnik", body: { name: "Grupa C" } },
  },
  "institution.courses.post": {
    request: {
      path: "/api/v1/institution/courses",
      as: "nastavnik",
      body: { name: "Kolegij", academicYear: "2026/2027", aiPolicy: "encouraged" },
    },
  },
  "institution.enrollment-code-revocation.post": {
    request: { path: `${C}/enrollment-code/revocation`, as: "nastavnik", body: {} },
  },
  "institution.enrollment-code.post": {
    request: {
      path: `${C}/enrollment-code`,
      as: "nastavnik",
      body: { validUntil: "2027-06-30T21:59:00Z" },
    },
  },
  "institution.enrollments.post": {
    request: {
      path: "/api/v1/institution/enrollments",
      as: "student-2",
      body: { code: CODES.valid },
    },
  },
  "institution.role-confirmation.post": {
    request: {
      path: `/api/v1/institution/teachers/${IDS.noRole}/role-confirmation`,
      as: "administrator",
      body: {},
    },
  },
  "institution.role-revocation.post": {
    request: {
      path: `/api/v1/institution/teachers/${IDS.teacher2}/role-revocation`,
      as: "administrator",
      body: {},
    },
  },
  // ADM-KOR-1-SRV: the administrator lists the users of the institution.
  "institution.users.get": {
    request: { path: "/api/v1/institution/users", as: "administrator" },
  },
  // D1: and finds them by a part of the name.
  "institution.users-search.get": {
    request: { path: "/api/v1/institution/users/search?name=an", as: "administrator" },
  },
  // PRISTUP-ODLAZAK-SRV: the administrator offboards the second teacher.
  "institution.person-offboarding.post": {
    request: {
      path: `/api/v1/institution/admin/people/${IDS.teacher2}/offboarding`,
      as: "administrator",
      method: "POST",
      headers: ORIGIN,
      body: { reason: "Izmisljeni odlazak s ustanove." },
    },
  },
  // NAS-ROK-1-SRV: the administrator reads the end of a role and the two lists.
  "institution.role-expiry.get": {
    request: {
      path: `/api/v1/institution/admin/people/${IDS.teacher2}/roles/teacher/expiry`,
      as: "administrator",
    },
  },
  "institution.role-expiries.get": {
    request: { path: "/api/v1/institution/admin/role-expiries", as: "administrator" },
  },
  "institution.work-without-role.get": {
    request: { path: "/api/v1/institution/admin/work-without-role", as: "administrator" },
  },
  // IDN-1-SRV: the administrator reads and confirms the student's study status.
  "institution.study-status.get": {
    request: {
      path: `/api/v1/institution/admin/people/${IDS.student}/study-status`,
      as: "administrator",
    },
  },
  "institution.study-status.post": {
    request: {
      path: `/api/v1/institution/admin/people/${IDS.student}/study-status`,
      as: "administrator",
      method: "POST",
      headers: ORIGIN,
      body: { studyLevel: "undergraduate", yearOfStudy: 3, programYears: 3 },
    },
  },
  // PRISTUP-ROK-SRV: the administrator gives the second teacher's role an end date.
  "institution.role-expiry.post": {
    request: {
      path: `/api/v1/institution/admin/people/${IDS.teacher2}/roles/teacher/expiry`,
      as: "administrator",
      method: "POST",
      headers: ORIGIN,
      body: {
        expiresAt: "2099-02-28T23:00:00.000Z",
        reason: "Izmisljena zamjena do kraja semestra.",
      },
    },
  },
  "institution.student-removal.post": {
    request: { path: `${C}/students/${IDS.student}/removal`, as: "nastavnik", body: {} },
  },
  "institution.student-return.post": {
    request: { path: `${C}/students/${IDS.student}/return-permission`, as: "nastavnik", body: {} },
  },
  "institution.student-work-language.post": {
    request: {
      path: `${A}/students/${IDS.student}/work-language`,
      as: "nastavnik",
      body: { language: "en" },
    },
  },
  "institution.work-language.post": {
    request: {
      path: `${A}/work-language`,
      as: "nastavnik",
      body: { expectedVersion: 1, language: "en" },
    },
  },
  "institution.work-work-language.get": {
    request: { path: `${A}/works/${IDS.document}/work-language`, as: "nastavnik" },
  },
  "institution.work-work-language.post": {
    request: {
      path: `${A}/works/${IDS.document}/work-language`,
      as: "nastavnik",
      body: { language: null },
    },
  },
  "live.document.get": {
    before: [livePut],
    request: {
      path: `/api/v1/live/${IDS.document}`,
      as: "nastavnik",
      headers: { "ductus-protocol": "1" },
    },
  },
  "teacher.work.live.get": {
    before: SUBMIT_STEPS,
    request: {
      path: `/api/v1/teacher/works/${IDS.document}/live`,
      as: "nastavnik",
      headers: EVIDENCE,
    },
  },
  "student.work.revision-shares.get": { request: { path: SHARE_PATH, as: "student" } },
  "student.work.revision-shares.post": {
    before: [commit("izmisljena-transakcija-1", 0)],
    request: {
      path: SHARE_PATH,
      method: "POST",
      as: "student",
      headers: ORIGIN,
      body: { teacherId: IDS.teacher, revision: 1, requestKey: randomUUID() },
    },
  },
  "student.work.revision-share.delete": {
    prepare: prepareShare,
    request: {
      path: `${SHARE_PATH}/${SHARE_ID}`,
      method: "DELETE",
      as: "student",
      headers: ORIGIN,
    },
  },
  "live.document.put": { request: livePut },
  "platform.health.get": { request: { path: "/api/v1/health" } },
  "platform.ready.get": { request: { path: "/api/v1/ready" } },
  "platform.status.get": { request: { path: "/api/v1/status" } },
  "profile.interface-locale.get": {
    request: { path: "/api/v1/profile/interface-locale", as: "student" },
  },
  "profile.interface-locale.post": {
    request: { path: "/api/v1/profile/interface-locale", as: "student", body: { locale: "en" } },
  },
  // SRV-ME-PINS: the signed-in person's pinned places.
  "me.pins.get": { request: { path: "/api/v1/me/pins", as: "student" } },
  "me.pins.put": {
    request: {
      method: "PUT",
      path: "/api/v1/me/pins",
      as: "student",
      headers: ORIGIN,
      body: { pins: [{ href: "/kolegiji", label: "Kolegiji" }] },
    },
  },
  // SRV-SLIKA: the signed-in person's own profile photo (an invented 1x1 PNG).
  "me.profile-photo.get": {
    request: { path: "/api/v1/me/profile-photo", as: "student", method: "GET" },
  },
  "me.profile-photo.put": {
    request: {
      method: "PUT",
      path: "/api/v1/me/profile-photo",
      as: "student",
      headers: ORIGIN,
      body: { imageBase64: BRANDING_BODY.logoBase64 },
    },
  },
  "me.profile-photo.delete": {
    request: { method: "DELETE", path: "/api/v1/me/profile-photo", as: "student", headers: ORIGIN },
  },
  "me.profile-photo-image.get": {
    before: [
      {
        method: "PUT",
        path: "/api/v1/me/profile-photo",
        as: "student",
        headers: ORIGIN,
        body: { imageBase64: BRANDING_BODY.logoBase64 },
      },
    ],
    request: { path: `/api/v1/me/profile-photo/${BRANDING_LOGO_SHA256}`, as: "student" },
  },
  // SRV-STANJE: the presence of the signed-in person.
  "profile.presence.get": { request: { path: "/api/v1/profile/presence", as: "student" } },
  "profile.presence.put": {
    request: {
      method: "PUT",
      path: "/api/v1/profile/presence",
      as: "student",
      headers: ORIGIN,
      body: { status: "busy" },
    },
  },
  "profile.appearance.get": { request: { path: "/api/v1/profile/appearance", as: "student" } },
  "profile.appearance.put": {
    request: {
      method: "PUT",
      path: "/api/v1/profile/appearance",
      as: "student",
      headers: ORIGIN,
      body: { revision: 0, data: '{"version":1}' },
    },
  },
  // POST-SRV-ODSUTNOST: the away period of the signed-in person.
  "profile.away.get": { request: { path: "/api/v1/profile/away", as: "student" } },
  "profile.away.put": {
    request: {
      method: "PUT",
      path: "/api/v1/profile/away",
      as: "student",
      headers: ORIGIN,
      body: { away: null },
    },
  },
  "profile.isvu-sync.get": { request: { path: "/api/v1/me/isvu-sync", as: "student" } },
  "profile.me.get": { request: { path: "/api/v1/me", as: "administrator" } },
  "profile.staff-affiliation.get": {
    request: { path: "/api/v1/me/staff-affiliation", as: "nastavnik" },
  },
  "projection.process-summary.post": {
    request: {
      path: "/api/v1/process-summary",
      as: "nastavnik",
      body: { documentId: IDS.document },
    },
  },
  "projection.process-summary-details.post": {
    request: {
      path: "/api/v1/process-summary/details",
      as: "nastavnik",
      body: { documentId: IDS.document },
    },
  },
  "settings.catalogue.get": { request: { path: "/api/v1/settings/catalogue", as: "student" } },
  "settings.values.get": {
    request: {
      path: "/api/v1/settings/values",
      as: "nastavnik",
      query: `?level=course&course=${IDS.course}`,
    },
  },
  "settings.values.put": {
    request: { path: "/api/v1/settings/values", as: "student", method: "PUT", body: SETTING },
  },
  // POST-SRV-OSOBNO-TEMELJ: the caller's personal settings.
  "settings.personal.get": { request: { path: "/api/v1/settings/personal", as: "student" } },
  "settings.personal.patch": {
    request: {
      path: "/api/v1/settings/personal",
      as: "student",
      method: "PATCH",
      body: { values: [{ key: "notifications.email", value: false }] },
    },
  },
  "sources.lookup.post": {
    request: {
      path: "/api/v1/sources/lookup",
      as: "student",
      body: { kind: "doi", identifier: "10.99999/izmisljeni" },
    },
  },
  "sources.lookup-url.post": {
    request: {
      path: "/api/v1/sources/lookup-url",
      as: "student",
      body: { url: "https://doi.org/10.99999/izmisljeni" },
    },
  },
  "sources.search.post": {
    request: { path: "/api/v1/sources/search", as: "student", body: { query: "izmisljeni rad" } },
  },
  // HR-1: switched off on the platform until the DPIA is done.
  "sources.hrcak-search.post": {
    request: { path: "/api/v1/sources/hrcak/search", as: "student", body: { query: "tema" } },
    refused: "unavailable",
  },
  "citations.verify-existence.get": {
    request: {
      path: "/api/v1/citations/verify-existence",
      as: "student",
      query: "?doi=10.99999%2Fizmisljeni",
    },
  },
  "citations.enrich.get": {
    request: {
      path: "/api/v1/citations/enrich",
      as: "student",
      query: "?doi=10.99999%2Fizmisljeni",
    },
  },
  "student.access-log.get": {
    request: { path: `/api/v1/student/works/${IDS.document}/access-log`, as: "student" },
  },
  "work.access.get": {
    request: { path: `/api/v1/works/${IDS.document}/access`, as: "student" },
  },
  "student.assignment-requirements.get": {
    request: { path: `${STUDENT_ASSIGNMENT}/requirements`, as: "student" },
  },
  "student.assignment-profile-tools.get": {
    request: { path: `${STUDENT_ASSIGNMENT}/profile-tools`, as: "student" },
  },
  "student.assignment-format-rules.get": {
    request: { path: `${STUDENT_ASSIGNMENT}/format-rules`, as: "student" },
  },
  "student.assignment-format-rules-second.get": {
    request: { path: `${STUDENT_ASSIGNMENT}/format-rules/v2`, as: "student" },
  },
  "student.assignment-format-rules-third.get": {
    request: { path: `${STUDENT_ASSIGNMENT}/format-rules/v3`, as: "student" },
  },
  "student.assignment-submission-citation-styles.get": {
    request: { path: `${STUDENT_ASSIGNMENT}/submissions/citation-styles`, as: "student" },
  },
  "student.work-rules.get": {
    request: { path: `${STUDENT_ASSIGNMENT}/work-rules`, as: "student" },
  },
  "student.work-rules.put": {
    request: {
      path: `${STUDENT_ASSIGNMENT}/work-rules`,
      as: "student",
      method: "PUT",
      headers: ORIGIN,
      body: { mode: "other", profileId: "efzg-zavrsni" },
    },
  },
  "student.work-profile.get": {
    request: { path: `${STUDENT_ASSIGNMENT}/work-profile`, as: "student" },
  },
  "student.work-profile.patch": {
    request: {
      path: `${STUDENT_ASSIGNMENT}/work-profile`,
      as: "student",
      method: "PATCH",
      headers: ORIGIN,
      body: {
        title: "Naslov rada",
        kind: "final",
        rules: { mode: "other", profileId: "efzg-zavrsni" },
      },
    },
  },
  "teacher.work-profile.get": {
    request: {
      path: `/api/v1/teacher/assignments/${IDS.assignment}/students/${IDS.student}/work-profile`,
      as: "nastavnik",
    },
  },
  "teacher.course-passing-rules.get": {
    request: { path: `/api/v1/teacher/courses/${IDS.course}/passing-rules`, as: "nastavnik" },
  },
  "teacher.course-passing-rules.put": {
    request: {
      path: `/api/v1/teacher/courses/${IDS.course}/passing-rules`,
      method: "PUT",
      as: "nastavnik",
      headers: ORIGIN,
      body: {
        elements: [],
        passThreshold: null,
        passThresholdUnit: null,
        signatureCondition: "Prisutnost.",
        examCondition: null,
        partialValidity: null,
        gradeScale: [],
      },
    },
  },
  "teacher.course-weekly-plan.get": {
    request: { path: `/api/v1/teacher/courses/${IDS.course}/weekly-plan`, as: "nastavnik" },
  },
  "teacher.course-week.put": {
    request: {
      path: `/api/v1/teacher/courses/${IDS.course}/weekly-plan/weeks/2`,
      method: "PUT",
      as: "nastavnik",
      headers: ORIGIN,
      body: {
        title: "Uvod",
        startsOn: "2026-10-12",
        note: null,
        assignmentIds: [IDS.assignment],
      },
    },
  },
  "teacher.course-week-materials.post": {
    request: {
      path: `/api/v1/teacher/courses/${IDS.course}/weekly-plan/weeks/2/materials`,
      method: "POST",
      as: "nastavnik",
      headers: ORIGIN,
      body: WEEK_PDF,
    },
  },
  "teacher.course-week-materials.delete": {
    before: [WEEK_PDF_STEP],
    request: {
      path: `/api/v1/teacher/courses/${IDS.course}/weekly-plan/materials/${WEEK_MATERIAL}`,
      method: "DELETE",
      as: "nastavnik",
      headers: ORIGIN,
    },
  },
  "student.course-weekly-plan.get": {
    before: [WEEK_PDF_STEP],
    request: { path: `/api/v1/student/courses/${IDS.course}/weekly-plan`, as: "student" },
  },
  "student.materials.list.get": {
    before: [WEEK_PDF_STEP],
    request: { path: "/api/v1/student/materials", as: "student" },
  },
  "course.weekly-plan-material.get": {
    before: [WEEK_PDF_STEP],
    request: {
      path: `/api/v1/courses/${IDS.course}/weekly-plan/materials/${WEEK_MATERIAL}`,
      as: "student",
    },
  },
  "teacher.course-announcements.post": {
    request: {
      path: `/api/v1/teacher/courses/${IDS.course}/announcements`,
      method: "POST",
      as: "nastavnik",
      headers: ORIGIN,
      body: { title: "Obavijest", body: "Tekst obavijesti." },
    },
  },
  "teacher.course-announcements.get": {
    request: { path: `/api/v1/teacher/courses/${IDS.course}/announcements`, as: "nastavnik" },
  },
  "student.course-announcements.get": {
    request: { path: `/api/v1/student/courses/${IDS.course}/announcements`, as: "student" },
  },
  // PORUKE-SRV: conversations between the users of one institution.
  "messages.conversations.get": {
    request: { path: "/api/v1/conversations", as: "student" },
  },
  "messages.conversations.post": {
    request: {
      path: "/api/v1/conversations",
      method: "POST",
      as: "student",
      headers: ORIGIN,
      body: { participantIds: [IDS.student2], body: "Prva poruka." },
    },
  },
  "messages.conversation-messages.get": {
    request: { path: `/api/v1/conversations/${DEMO_CONVERSATION_ID}/messages`, as: "student" },
  },
  "messages.conversation-messages.post": {
    request: {
      path: `/api/v1/conversations/${DEMO_CONVERSATION_ID}/messages`,
      method: "POST",
      as: "student",
      headers: ORIGIN,
      body: { body: "Odgovor." },
    },
  },
  "messages.read.post": {
    request: {
      path: `/api/v1/conversations/${DEMO_CONVERSATION_ID}/read`,
      method: "POST",
      as: "student",
      headers: ORIGIN,
    },
  },
  // POST-SRV-PORUKE-UTISAJ: the member's own mute and archive.
  "messages.mute.post": {
    request: {
      path: `/api/v1/conversations/${DEMO_CONVERSATION_ID}/mute`,
      method: "POST",
      as: "student",
      headers: ORIGIN,
      body: { duration: "eight_hours" },
    },
  },
  "messages.archive.post": {
    request: {
      path: `/api/v1/conversations/${DEMO_CONVERSATION_ID}/archive`,
      method: "POST",
      as: "student",
      headers: ORIGIN,
      body: { archived: true },
    },
  },
  "student.course-syllabus.get": {
    request: { path: `/api/v1/student/courses/${IDS.course}/syllabus`, as: "student" },
  },
  "teacher.course-syllabus.get": {
    request: { path: `/api/v1/teacher/courses/${IDS.course}/syllabus`, as: "nastavnik" },
  },
  "teacher.course-syllabus.put": {
    request: {
      path: `/api/v1/teacher/courses/${IDS.course}/syllabus`,
      method: "PUT",
      as: "nastavnik",
      headers: ORIGIN,
      body: {
        summary: "Sažetak.",
        outcomes: ["Ishod."],
        units: [{ title: "Uvod", week: 1, hours: 2, description: null }],
        gradingNote: null,
      },
    },
  },
  "student.course.get": {
    request: { path: `/api/v1/student/courses/${IDS.course}`, as: "student" },
  },
  "student.my-assignments.get": {
    request: { path: "/api/v1/student/my-assignments", as: "student" },
  },
  "student.archive.get": { request: { path: "/api/v1/student/archive", as: "student" } },
  "student.assignment-progress.get": {
    request: { path: "/api/v1/student/assignment-progress", as: "student" },
  },
  "student.assignment-work.get": {
    request: { path: "/api/v1/student/assignment-work", as: "student" },
  },
  "student.assignment-submissions.get": {
    request: { path: "/api/v1/student/assignment-submissions", as: "student" },
  },
  // PROC-DODATAK-SRV: the add-in link of a work, its records, pairing and sending.
  "student.addin-link.post": {
    request: { path: `${STUDENT_ASSIGNMENT}/addin-link`, as: "student", method: "POST" },
  },
  "student.addin-link.get": {
    request: { path: `${STUDENT_ASSIGNMENT}/addin-link`, as: "student", method: "GET" },
  },
  "student.addin-link.delete": {
    prepare: (state) =>
      plantAddinLink(state, { assignmentId: IDS.assignment, studentId: IDS.student }),
    request: { path: `${STUDENT_ASSIGNMENT}/addin-link`, as: "student", method: "DELETE" },
  },
  "student.addin-record.get": {
    prepare: (state) =>
      plantAddinLink(state, {
        assignmentId: IDS.assignment,
        studentId: IDS.student,
        token: ADDIN_TOKEN,
        recordId: ADDIN_RECORD,
      }),
    request: { path: `${STUDENT_ASSIGNMENT}/addin-records/${ADDIN_RECORD}`, as: "student" },
  },
  "addin.pair.post": {
    prepare: (state) =>
      plantAddinLink(state, {
        assignmentId: IDS.assignment,
        studentId: IDS.student,
        code: PAIR.body.code,
      }),
    request: {
      path: "/api/v1/addin/pair",
      body: {
        code: `${PAIR.body.code.slice(0, 4)}-${PAIR.body.code.slice(4)}`.toLowerCase(),
        application: PAIR.body.application,
      },
    },
  },
  "addin.records.post": {
    prepare: (state) =>
      plantAddinLink(state, {
        assignmentId: IDS.assignment,
        studentId: IDS.student,
        token: ADDIN_TOKEN,
      }),
    request: {
      path: "/api/v1/addin/records",
      headers: { authorization: `Bearer ${ADDIN_TOKEN}` },
      body: { kind: "snapshot", trigger: "save", text: "Tekst dokumenta." },
    },
  },
  "student.assignments.get": { request: { path: "/api/v1/student/assignments", as: "student" } },
  "student.mentored-assignments.get": {
    request: { path: "/api/v1/student/mentored-assignments", as: "student" },
  },
  "profile.upcoming-deadlines.get": {
    request: { path: "/api/v1/me/upcoming-deadlines?limit=2", as: "student" },
  },
  "profile.sessions.get": {
    request: { path: "/api/v1/profile/sessions", as: "student" },
  },
  "profile.session-close.post": {
    prepare: (state) => state.sessions.set(SECOND_SESSION, IDS.student),
    request: {
      path: `/api/v1/profile/sessions/${fakeSessionId(SECOND_SESSION)}/close`,
      method: "POST",
      as: "student",
      headers: ORIGIN,
    },
  },
  "profile.sessions-close-others.post": {
    prepare: (state) => state.sessions.set(SECOND_SESSION, IDS.student),
    request: {
      path: "/api/v1/profile/sessions/close-others",
      method: "POST",
      as: "student",
      headers: ORIGIN,
    },
  },
  "student.calendar-feed.get": {
    request: { path: "/api/v1/student/calendar-feed", as: "student" },
  },
  "student.calendar-feed.post": {
    request: {
      path: "/api/v1/student/calendar-feed",
      method: "POST",
      as: "student",
      headers: ORIGIN,
    },
  },
  "student.calendar-feed-courses.post": {
    request: {
      path: "/api/v1/student/calendar-feed/courses",
      method: "POST",
      as: "student",
      headers: ORIGIN,
      body: { courseIds: [IDS.course] },
    },
  },
  "student.calendar-feed.delete": {
    request: {
      path: "/api/v1/student/calendar-feed",
      method: "DELETE",
      as: "student",
      headers: ORIGIN,
    },
  },
  "public.calendar-feed.get": {
    prepare: (state) => plantCalendarFeed(state, IDS.student, CALENDAR_LINK),
    request: {
      path: `/api/v1/public/calendar/${CALENDAR_LINK}`,
    },
  },
  "teacher.pending-summary.get": {
    request: { path: "/api/v1/teacher/pending-summary", as: "nastavnik" },
  },
  "teacher.pending-summary-second.get": {
    request: { path: "/api/v1/teacher/pending-summary-v2", as: "nastavnik" },
  },
  "teacher.deadline-calendar.get": {
    request: {
      path: "/api/v1/teacher/deadline-calendar?from=2026-01-01&to=2027-12-31",
      as: "nastavnik",
    },
  },
  // EVID-KLIJENT-PROVJERA-SRV: the invented log of evidence-log-routes.ts.
  "evidence.log-inclusion.get": {
    request: {
      path: `/api/v1/evidence/log/inclusion?digest=${DEV_LOG[4]!.digest}`,
      as: "student",
    },
  },
  "evidence.log-consistency.get": {
    request: { path: "/api/v1/evidence/log/consistency?firstSize=4", as: "student" },
  },
  "evidence.log-keys.get": {
    request: { path: "/api/v1/evidence/log/keys", as: "student" },
  },
  "student-work.start.post": {
    request: {
      path: `/api/v1/assignments/${IDS.assignment}/start`,
      method: "POST",
      as: "student",
      headers: ORIGIN,
    },
  },
  "student-work.works.get": { request: { path: "/api/v1/student/works", as: "student" } },
  "student.enrollments.get": {
    request: { path: "/api/v1/student/enrollments", as: "student" },
  },
  "student.enrollments.post": {
    request: {
      path: "/api/v1/student/enrollments",
      as: "student-2",
      body: { code: CODES.valid },
    },
  },
  "student.notice.get": {
    request: { path: `${A.replace("/institution/", "/student/")}/notice`, as: "student" },
  },
  "student.assistant-conversations.get": {
    request: {
      path: `${A.replace("/institution/", "/student/")}/assistant-conversations`,
      as: "student",
    },
  },
  "student.notice-read.post": {
    request: {
      path: `${A.replace("/institution/", "/student/")}/notice-read`,
      as: "student",
      body: { versionNo: 1 },
    },
  },
  "student.submission.get": {
    request: { path: `${STUDENT_ASSIGNMENT}/submission`, as: "student" },
  },
  "student.submission-confirmation-code.get": {
    request: { path: `${STUDENT_ASSIGNMENT}/submission/confirmation-code`, as: "student" },
  },
  "student.submission-unconfirmed-receipt.get": {
    request: { path: `${STUDENT_ASSIGNMENT}/submission/unconfirmed-receipt`, as: "student" },
  },
  // SRV-1312: the fake draws the submission id at random; the scenario pins it.
  "student.portable-record.get": {
    before: SUBMIT_STEPS,
    prepare: (state) => {
      const receipt = state.works.find(
        (work) => work.submissionReceipt !== null,
      )?.submissionReceipt;
      if (receipt) Object.assign(receipt.payload, { submissionId: PORTABLE_SUBMISSION });
    },
    request: {
      path: `/api/v1/student/submissions/${PORTABLE_SUBMISSION}/portable-record`,
      as: "student",
    },
  },
  // R-25: the record with a signed list of files.
  "student.portable-record-second.get": {
    before: SUBMIT_STEPS,
    prepare: (state) => {
      const receipt = state.works.find(
        (work) => work.submissionReceipt !== null,
      )?.submissionReceipt;
      if (receipt) Object.assign(receipt.payload, { submissionId: PORTABLE_SUBMISSION });
    },
    request: {
      path: `/api/v1/student/submissions/${PORTABLE_SUBMISSION}/portable-record/v2`,
      as: "student",
    },
  },
  // NF-S-EVID-IZVOZ-SRV: the owner's evidence export of the seeded work.
  "student.evidence-export.get": {
    request: { path: `/api/v1/student/works/${IDS.document}/evidence-export`, as: "student" },
  },
  // OC-83: the record of the grade a teacher published with its justification.
  "student.grade-record.get": {
    seed(state) {
      state.works.find((work) => work.documentId === IDS.document)!.state = "submitted";
    },
    before: [
      {
        path: `/api/v1/teacher/works/${IDS.document}/assessment-publication`,
        as: "nastavnik",
        method: "POST",
        headers: ORIGIN,
        body: { rubricVersion: 0, selectedLevels: [], feedback: "Obrazloženje." },
      },
      {
        path: `/api/v1/teacher/works/${IDS.document}/grade`,
        as: "nastavnik",
        method: "PUT",
        headers: ORIGIN,
        body: { grade: "4", reason: null, publish: true },
      },
    ],
    request: { path: `/api/v1/student/works/${IDS.document}/grade-record`, as: "student" },
  },
  // ED-NOV-05-SRV: a second own work of the student against the submitted one.
  "student.work-own-reuse.get": {
    before: SUBMIT_STEPS,
    prepare: (state) => {
      const work = state.works.find((w) => w.documentId === IDS.document)!;
      state.works.push({
        ...work,
        documentId: "rad-demo-drugi",
        state: "in_progress",
        submittedAt: null,
        submissionReceipt: null,
        submittedDocument: null,
      });
    },
    request: {
      path: `/api/v1/student/works/rad-demo-drugi/own-reuse/${IDS.document}`,
      as: "student",
    },
  },
  // NF-PORTFELJ: the owner's portfolio of the seeded, submitted work.
  "student.process-portfolio.post": {
    before: SUBMIT_STEPS,
    request: {
      path: "/api/v1/student/process-portfolio",
      as: "student",
      method: "POST",
      headers: ORIGIN,
      body: { assignmentIds: [IDS.assignment] },
    },
  },
  // SRV-1807: the same pinned submission id; the link is asked for, then followed.
  "student.submission-package-link.post": {
    before: SUBMIT_STEPS,
    prepare: pinPortableSubmission,
    request: {
      path: `/api/v1/student/submissions/${PORTABLE_SUBMISSION}/package-link`,
      as: "student",
      method: "POST",
      headers: ORIGIN,
      body: { kind: "referada" },
    },
  },
  "student.submission-package.get": {
    before: SUBMIT_STEPS,
    prepare: pinPortableSubmission,
    request: {
      path: `/api/v1/student/submissions/${PORTABLE_SUBMISSION}/package/package?token=${PACKAGE_TOKEN}`,
      as: "student",
    },
  },
  "student.receipt-pdf.get": {
    before: SUBMIT_STEPS,
    request: { path: `${STUDENT_ASSIGNMENT}/submission/pdf`, as: "student" },
  },
  "student.submission-notes.get": {
    before: [NOTE],
    request: { path: `${STUDENT_ASSIGNMENT}/submission-notes`, as: "student" },
  },
  "student.submission-notes.post": { request: NOTE },
  "student.source-self-reports.post": { before: SUBMIT_STEPS, request: SELF_REPORT },
  "student.text-check-config.get": {
    request: { path: `${STUDENT_ASSIGNMENT}/text-check-config`, as: "student" },
  },
  "work.attachments.post": { request: ADD_ATTACHMENT },
  "work.attachments-svg.post": { request: ADD_SVG_ATTACHMENT },
  "work.attachments-svg.get": {
    before: [ADD_SVG_ATTACHMENT],
    request: {
      path: "/api/v1/work-attachments/00000000-0000-4000-8000-a00000000001/svg",
      as: "student",
    },
  },
  "work.attachments-usage.get": {
    before: [ADD_ATTACHMENT, ADD_SVG_ATTACHMENT],
    request: { path: `${STUDENT_ASSIGNMENT}/attachments/usage`, as: "student" },
  },
  // ED-POB-142-SRV: the first picture is marked as a blurred copy of one that stayed on the device.
  "work.attachments-blurs.post": { before: [ADD_ATTACHMENT], request: MARK_BLURRED },
  "work.attachments-blurs.get": {
    before: [ADD_ATTACHMENT, MARK_BLURRED],
    request: { path: `${STUDENT_ASSIGNMENT}/attachments/blurs`, as: "student" },
  },
  "work.attachments-origins.get": {
    before: [ADD_ATTACHMENT],
    request: { path: `${STUDENT_ASSIGNMENT}/attachments/origins`, as: "student" },
  },
  // SRV-PRILOZI-ISTR: the research attachments of a work.
  "student.research-attachments.post": { request: ADD_RESEARCH_ATTACHMENT },
  "student.research-attachments.get": {
    before: [ADD_RESEARCH_ATTACHMENT],
    request: { path: `${STUDENT_ASSIGNMENT}/research-attachments`, as: "student" },
  },
  "student.research-attachment.put": {
    before: [ADD_RESEARCH_ATTACHMENT],
    request: {
      path: "/api/v1/student/research-attachments/00000000-0000-4000-8000-b00000000001",
      as: "student",
      method: "PUT",
      headers: ORIGIN,
      body: {
        expectedVersion: 1,
        title: "Skup podataka o anketi",
        authors: ["Horvat, A."],
        year: 2026,
        versionLabel: "1.1",
        description: null,
        license: null,
        includeInSubmission: true,
      },
    },
  },
  "work.research-attachment.get": {
    before: [ADD_RESEARCH_ATTACHMENT],
    request: { path: RESEARCH_ATTACHMENT, as: "student" },
  },
  "teacher.research-attachments.get": {
    before: [ADD_RESEARCH_ATTACHMENT],
    request: {
      path: `/api/v1/teacher/assignments/${IDS.assignment}/students/${IDS.student}/research-attachments`,
      as: "nastavnik",
    },
  },
  // PRILOG-CRTEZ-VERZIJE-SRV: the drawings of a work.
  "student.work-drawings.post": { request: ADD_WORK_DRAWING },
  "student.work-drawing-versions.post": {
    before: [ADD_WORK_DRAWING],
    request: {
      path: "/api/v1/student/drawings/00000000-0000-4000-8000-d00000000001/versions",
      as: "student",
      headers: ORIGIN,
      body: {
        expectedVersion: 1,
        summary: "Izmjena.",
        fileName: "tlocrt.pdf",
        contentBase64: Buffer.from("%PDF-1.7\nizmisljeni crtez 2\n").toString("base64"),
        previewBase64: null,
      },
    },
  },
  "student.work-drawings.get": {
    before: [ADD_WORK_DRAWING],
    request: { path: `${STUDENT_ASSIGNMENT}/drawings`, as: "student" },
  },
  "teacher.work-drawings.get": {
    before: [ADD_WORK_DRAWING],
    request: {
      path: `/api/v1/teacher/assignments/${IDS.assignment}/students/${IDS.student}/drawings`,
      as: "nastavnik",
    },
  },
  "work.work-drawing-preview.get": {
    before: [ADD_WORK_DRAWING],
    request: { path: `${WORK_DRAWING_VERSION}/preview`, as: "student" },
  },
  "work.work-drawing-file.get": {
    before: [ADD_WORK_DRAWING],
    request: { path: `${WORK_DRAWING_VERSION}/file`, as: "student" },
  },
  "work.replay-drawing-versions.get": {
    before: [ADD_WORK_DRAWING],
    request: { path: `/api/v1/works/${IDS.document}/replay-drawing-versions`, as: "nastavnik" },
  },
  "work.attachments.get": {
    before: [ADD_ATTACHMENT],
    request: {
      path: "/api/v1/work-attachments/00000000-0000-4000-8000-a00000000001",
      as: "student",
    },
  },
  "student.source-proofs.get": {
    before: [SAVE_SOURCE, ADD_PROOF],
    request: { path: PROOFS, as: "student" },
  },
  "student.source-proofs.post": { before: [SAVE_SOURCE], request: ADD_PROOF },
  "student.source-proof-image.get": {
    before: [SAVE_SOURCE, ADD_PROOF],
    request: { path: `${PROOFS}/00000000-0000-4000-8000-d00000000001/image`, as: "student" },
  },
  "student.source-proof.delete": {
    before: [SAVE_SOURCE, ADD_PROOF],
    request: {
      path: `${PROOFS}/00000000-0000-4000-8000-d00000000001`,
      as: "student",
      method: "DELETE",
      headers: ORIGIN,
    },
  },
  "student.work-sources.get": {
    request: { path: `${STUDENT_ASSIGNMENT}/sources`, as: "student" },
  },
  "work.source-notes.get": {
    before: [SAVE_SOURCE, ADD_NOTE],
    request: { path: SOURCE_NOTES, as: "student", method: "GET" },
  },
  "work.source-notes.post": { before: [SAVE_SOURCE], request: ADD_NOTE },
  "work.source-checks.post": { before: [SAVE_SOURCE], request: CHECK_SOURCE },
  "work.source-checks.get": {
    before: [SAVE_SOURCE, CHECK_SOURCE],
    request: { path: `/api/v1/works/${IDS.document}/source-checks`, as: "nastavnik" },
  },
  "work.source-annotations.get": {
    before: [SAVE_SOURCE, ADD_ANNOTATION],
    request: { path: SOURCE_ANNOTATIONS, as: "student", method: "GET" },
  },
  "work.source-annotations.post": { before: [SAVE_SOURCE], request: ADD_ANNOTATION },
  "work.source-annotations.patch": {
    before: [SAVE_SOURCE],
    prepare: seedAnnotation,
    request: {
      ...ADD_ANNOTATION,
      method: "PATCH",
      body: { annotationId: NOTE_ID, note: "Bilješka." },
    },
  },
  "work.source-annotations.delete": {
    before: [SAVE_SOURCE],
    prepare: seedAnnotation,
    request: {
      path: `${SOURCE_ANNOTATIONS}?annotationId=${NOTE_ID}`,
      as: "student",
      method: "DELETE",
      headers: ORIGIN,
    },
  },
  "work.source-notes.patch": {
    before: [SAVE_SOURCE],
    prepare: seedNote,
    request: { ...ADD_NOTE, method: "PATCH", body: { noteId: NOTE_ID, page: "12–14" } },
  },
  "work.source-notes.delete": {
    before: [SAVE_SOURCE],
    prepare: seedNote,
    request: {
      path: `${SOURCE_NOTES}?noteId=${NOTE_ID}`,
      as: "student",
      method: "DELETE",
      headers: ORIGIN,
    },
  },
  "student.work-sources.put": { request: SAVE_SOURCE },
  "student.work-source-records.get": {
    before: [SAVE_SOURCE],
    request: { path: SOURCE_RECORDS, as: "student" },
  },
  "student.work-source-records.put": { request: SAVE_INCOMPLETE },
  "student.work-source-entries.get": {
    before: [SAVE_ENTRY],
    request: { path: `${STUDENT_ASSIGNMENT}/source-entries`, as: "student" },
  },
  "student.work-source-entries.put": { request: SAVE_ENTRY },
  "student.work-sources.check.post": {
    before: [SAVE_SOURCE],
    request: {
      path: `${STUDENT_ASSIGNMENT}/sources/${WORK_SOURCE.id}/check`,
      as: "student",
      method: "POST",
      headers: ORIGIN,
    },
  },
  "student.work-sources.existence.post": {
    before: [SAVE_SOURCE],
    request: {
      path: `${STUDENT_ASSIGNMENT}/sources/${WORK_SOURCE.id}/existence`,
      as: "student",
      method: "POST",
      headers: ORIGIN,
    },
  },
  "student.work-sources.import.post": {
    request: {
      path: `${STUDENT_ASSIGNMENT}/bibliography`,
      as: "student",
      method: "POST",
      headers: ORIGIN,
      body: {
        format: "bibtex",
        text: "@book{k, author={Matić, Autor}, title={Knjiga}, publisher={Naklada}, address={Grad}, year={2019}}",
      },
    },
  },
  "student.work-source-records.import.post": { request: IMPORT_INCOMPLETE },
  "student.work-source-entries.import.post": { request: IMPORT_ENTRIES },
  "student.work-sources.export.get": {
    before: [SAVE_SOURCE],
    // The method is named: the path with a query would otherwise be read as a source id.
    request: {
      path: `${STUDENT_ASSIGNMENT}/bibliography?format=csl-json`,
      as: "student",
      method: "GET",
    },
  },
  "student.work-sources.delete": {
    before: [SAVE_SOURCE],
    request: {
      path: `${STUDENT_ASSIGNMENT}/sources/${WORK_SOURCE.id}`,
      as: "student",
      method: "DELETE",
      headers: ORIGIN,
    },
  },
  "teacher.source-guidance.get": {
    before: [SAVE_SOURCE],
    request: { path: `${TEACHER_WORK}/source-guidance`, as: "nastavnik" },
  },
  "teacher.source-guidance-records.get": {
    before: [SAVE_INCOMPLETE],
    request: { path: `${TEACHER_WORK}/source-guidance-records`, as: "nastavnik" },
  },
  "teacher.source-guidance-entries.get": {
    before: [SAVE_ENTRY],
    request: { path: `${TEACHER_WORK}/source-guidance-entries`, as: "nastavnik" },
  },
  "teacher.source-recommendation.put": { request: RECOMMEND },
  "teacher.source-recommendation.delete": {
    before: [RECOMMEND],
    request: {
      path: `${TEACHER_WORK}/source-recommendations/${GUIDANCE_RECORD.id}`,
      as: "nastavnik",
      method: "DELETE",
      headers: ORIGIN,
    },
  },
  "teacher.source-proof-request.put": { before: [SAVE_SOURCE], request: REQUEST_PROOF },
  "teacher.source-proof-request.delete": {
    before: [SAVE_SOURCE, REQUEST_PROOF],
    request: {
      path: `${TEACHER_WORK}/sources/${WORK_SOURCE.id}/proof-request`,
      as: "nastavnik",
      method: "DELETE",
      headers: ORIGIN,
    },
  },
  "teacher.literature-seen.put": {
    request: {
      path: `${TEACHER_WORK}/literature-seen`,
      as: "nastavnik",
      method: "PUT",
      headers: ORIGIN,
    },
  },
  "teacher.source-proofs.get": {
    before: [SAVE_SOURCE, ADD_PROOF],
    request: { path: `${TEACHER_WORK}/sources/${WORK_SOURCE.id}/proofs`, as: "nastavnik" },
  },
  "teacher.source-proof-image.get": {
    before: [SAVE_SOURCE, ADD_PROOF],
    request: {
      path: `${TEACHER_WORK}/sources/${WORK_SOURCE.id}/proofs/00000000-0000-4000-8000-d00000000001/image`,
      as: "nastavnik",
    },
  },
  "teacher.course-literature.get": {
    before: [ADD_LITERATURE],
    request: { path: TEACHER_LITERATURE, as: "nastavnik" },
  },
  "teacher.course-literature.put": { request: ADD_LITERATURE },
  "teacher.course-literature.delete": {
    before: [ADD_LITERATURE],
    request: {
      path: `${TEACHER_LITERATURE}/${GUIDANCE_RECORD.id}`,
      as: "nastavnik",
      method: "DELETE",
      headers: ORIGIN,
    },
  },
  "student.course-literature.get": {
    before: [ADD_LITERATURE],
    request: { path: `/api/v1/student/courses/${IDS.course}/required-literature`, as: "student" },
  },
  "student.source-proof-requests.get": {
    before: [SAVE_SOURCE, REQUEST_PROOF],
    request: { path: `${STUDENT_ASSIGNMENT}/source-proof-requests`, as: "student" },
  },
  "submission.submit.post": {
    before: [commit("izmisljena-transakcija-1", 0)],
    request: SUBMIT,
  },
  "submission.submit-second.post": {
    before: [commit("izmisljena-transakcija-1", 0)],
    request: { ...SUBMIT, path: "/api/v1/submission/v2" },
  },
  // IDE-F3-SRV-PREDAJA-BLOK: the demo work has fewer words than the demo range,
  // so the submission goes through with a word_min warning (the range never
  // refuses; submission-word-range.test.ts).
  "submission.submit-third.post": {
    before: [commit("izmisljena-transakcija-1", 0)],
    request: { ...SUBMIT, path: "/api/v1/submission/v3" },
  },
  // ED-OGL-6-SRV: the third with the student's message, trimmed and answered.
  "submission.submit-fourth.post": {
    before: [commit("izmisljena-transakcija-1", 0)],
    request: {
      ...SUBMIT,
      path: "/api/v1/submission/v4",
      body: { documentId: IDS.document, revision: 1, message: "  Izmišljena poruka mentoru.  " },
    },
  },
  "support.problem-report.post": {
    request: { path: "/api/v1/support/problem-report", as: "student", body: REPORT },
  },
  "support.problem-reports.post": {
    request: {
      path: "/api/v1/problem-reports",
      as: "student",
      body: {
        appVersion: REPORT.appVersion,
        category: REPORT.category,
        description: REPORT.description,
      },
    },
  },
  // SRV-ADMIN-1 (OA-7, OA-3): the teacher of the course reads and resolves the
  // invented report about it; the administrator reads the log.
  "support.problem-reports.get": { request: { path: "/api/v1/problem-reports", as: "nastavnik" } },
  "support.problem-report-status.post": {
    request: {
      path: "/api/v1/problem-reports/PR-2A3B4C5D6E/status",
      as: "nastavnik",
      body: { status: "resolved" },
    },
  },
  // NF-O-PRIJAVE-SRV: the administrator passes the technical report on, the
  // operator (an administrator stands in) reads the inbox and answers.
  "support.problem-report-escalations.post": {
    request: {
      path: "/api/v1/problem-reports/escalations",
      as: "administrator",
      headers: ORIGIN,
      body: { reference: "PR-3B4C5D6E7F" },
    },
  },
  "ops.problem-reports.get": { request: { path: "/api/v1/ops/problem-reports", as: "operater" } },
  "ops.problem-report-updates.post": {
    request: {
      path: "/api/v1/ops/problem-reports/updates",
      as: "operater",
      headers: ORIGIN,
      body: { reference: "PR-0A1B2C3D4E", state: "in_progress", assigneeId: null },
    },
  },
  "support.my-problem-reports.get": {
    request: { path: "/api/v1/me/problem-reports", as: "student" },
  },
  "institution.admin-actions.get": {
    request: { path: "/api/v1/institution/admin-actions", as: "administrator" },
  },
  "institution.admin-actions.page.get": {
    request: {
      path: "/api/v1/institution/admin-actions/page?action=role_confirmed&page=1",
      as: "administrator",
    },
  },
  "institution.admin-actions-second.page.get": {
    request: {
      path: "/api/v1/institution/admin-actions-v2/page?action=role_expiry_set&actorRole=institution_admin&page=1",
      as: "administrator",
    },
  },
  "institution.work-access.get": {
    request: {
      path: "/api/v1/institution/work-access?since=2026-12-01T00:00:00.000Z&until=2026-12-08T00:00:00.000Z&page=1",
      as: "administrator",
    },
  },
  "institution.access-list.get": {
    request: { path: "/api/v1/institution/access-list", as: "administrator" },
  },
  "institution.access-list-export.get": {
    request: { path: "/api/v1/institution/access-list/export?format=csv", as: "administrator" },
  },
  // ARH-D1: the administrator appoints the second teacher a network engineer and an
  // administrator, and revokes the network engineer appointed first.
  "institution.appointments.get": {
    request: { path: "/api/v1/institution/admin/appointments", as: "administrator" },
  },
  "institution.admin-appointment.post": { request: APPOINT("admin-appointment") },
  "institution.network-engineer-appointment.post": {
    request: APPOINT("network-engineer-appointment"),
  },
  "institution.network-engineer-revocation.post": {
    before: [APPOINT("network-engineer-appointment")],
    request: APPOINT("network-engineer-revocation"),
  },
  // MI-ALATI-SRV: the administrator stands in for the network engineer.
  "support.network-tools.get": { request: { path: "/api/v1/network-tools", as: "administrator" } },
  "support.network-tool-runs.post": {
    request: {
      path: "/api/v1/network-tools/connection_check/runs",
      as: "administrator",
      body: { confirm: true },
    },
  },
  // SRV-DOPUSTENJE-INFRA: an administrator stands in for the operator and is the account granted.
  "ops.infrastructure-permissions.get": {
    request: { path: "/api/v1/ops/infrastructure-permissions", as: "administrator" },
  },
  "ops.infrastructure-permissions.post": {
    request: {
      path: "/api/v1/ops/infrastructure-permissions",
      as: "administrator",
      headers: ORIGIN,
      body: { userId: IDS.operator },
    },
  },
  "ops.infrastructure-revocations.post": {
    request: {
      path: "/api/v1/ops/infrastructure-permissions/revocations",
      as: "administrator",
      headers: ORIGIN,
      body: { userId: IDS.operator },
    },
  },
  "infrastructure.permission.get": {
    before: [
      {
        path: "/api/v1/ops/infrastructure-permissions",
        as: "administrator",
        headers: ORIGIN,
        body: { userId: IDS.operator },
      },
    ],
    request: { path: "/api/v1/infrastructure/permission", as: "operater" },
  },
  // PRAVO-IZVOZ-USTANOVA: an administrator stands in for the operator; the
  // run starts the exit the request before it recorded.
  "ops.institution-exits.get": {
    request: { path: "/api/v1/ops/institution-exits", as: "administrator" },
  },
  "ops.institution-exits.post": {
    request: {
      path: "/api/v1/ops/institution-exits",
      as: "administrator",
      headers: ORIGIN,
      body: {
        institutionId: "00000000-0000-4000-8000-5e5500000001",
        writtenRequestRef: "KLASA: 602-04/26-01/7",
        recipientLabel: "Fakultet A, referada (test)",
      },
    },
  },
  "ops.institution-exit-runs.post": {
    prepare: (state) => {
      state.institutionExits.push({
        exitId: "00000000-0000-4000-8000-5e550000e201",
        institutionId: "00000000-0000-4000-8000-5e5500000001",
        writtenRequestRef: "KLASA: 602-04/26-01/7",
        recipientLabel: "Fakultet A, referada (test)",
        state: "requested",
        requestedBy: IDS.operator,
        requestedAt: "2026-12-12T09:00:00.000Z",
        startedAt: null,
        finishedAt: null,
        manifestSha256: null,
        failureCode: null,
      });
    },
    request: {
      path: "/api/v1/ops/institution-exits/runs",
      as: "administrator",
      headers: ORIGIN,
      body: { exitId: "00000000-0000-4000-8000-5e550000e201" },
    },
  },
  // POST-SRV-PREDLOSCI-KOMENTARA: a teacher's feedback snippets; the first one added has a fixed id.
  "teacher.feedback-snippets.get": {
    before: [SNIPPET_STEP],
    request: { path: "/api/v1/teacher/feedback-snippets", as: "nastavnik" },
  },
  "teacher.feedback-snippets.post": { request: SNIPPET_STEP },
  "teacher.feedback-snippets.put": {
    before: [SNIPPET_STEP],
    request: {
      path: `/api/v1/teacher/feedback-snippets/${SNIPPET_ID}`,
      as: "nastavnik",
      method: "PUT",
      headers: ORIGIN,
      body: { text: "Dopunite zaključak." },
    },
  },
  "teacher.feedback-snippets.delete": {
    before: [SNIPPET_STEP],
    request: {
      path: `/api/v1/teacher/feedback-snippets/${SNIPPET_ID}`,
      as: "nastavnik",
      method: "DELETE",
      headers: ORIGIN,
    },
  },
  // SRV-ED-1: the use counts of the comment bank and the revision plans of a work (NAST-4).
  "teacher.comment-bank-usage.get": {
    before: [BANK_STEP],
    request: { path: "/api/v1/teacher/comment-bank-usage", as: "nastavnik" },
  },
  "teacher.comment-bank-use.post": {
    before: [BANK_STEP],
    request: {
      path: `/api/v1/teacher/comment-bank/${BANK_ENTRY_ID}/uses`,
      as: "nastavnik",
      method: "POST",
      headers: ORIGIN,
    },
  },
  "work.revision-plans.get": {
    before: [commit("izmisljena-transakcija-1", 0), CREATE_PLAN],
    request: { path: `/api/v1/works/${IDS.document}/revision-plans`, as: "student" },
  },
  "work.revision-plans.post": {
    before: [commit("izmisljena-transakcija-1", 0)],
    request: CREATE_PLAN,
  },
  "work.revision-plan-steps.post": {
    before: [commit("izmisljena-transakcija-1", 0), CREATE_PLAN],
    request: PLAN_RESPONSE,
  },
  // SRV-PLAN-DORADE: the teacher confirms a marked plan, both read the marks, the student asks
  // for a review of it once a revision request is open (the same rule as the revision send).
  "work.marked-revision-plans.post": {
    before: [commit("izmisljena-transakcija-1", 0)],
    request: CREATE_MARKED_PLAN,
  },
  "work.revision-plan-marks.get": {
    before: [commit("izmisljena-transakcija-1", 0), CREATE_MARKED_PLAN],
    request: { path: `/api/v1/works/${IDS.document}/revision-plan-marks`, as: "student" },
  },
  "work.revision-plan-review.post": {
    before: [commit("izmisljena-transakcija-1", 0), createRequest, CREATE_MARKED_PLAN],
    request: {
      path: `/api/v1/works/${IDS.document}/revision-plans/${PLAN_ID}/review`,
      as: "student",
      headers: ORIGIN,
      body: { message: null },
    },
  },
  // SRV-LEKTA-ZAHTJEV-USTANOVE: a student asks for a faculty; the operator account stands in
  // for the application administrator, who reads the list.
  "lekta.faculty-requests.post": {
    request: {
      path: "/api/v1/lekta/faculty-requests",
      as: "student",
      headers: ORIGIN,
      body: { facultyName: "Fakultet urbanih studija", studyName: "Studij" },
    },
  },
  "app-admin.lekta-faculty-requests.get": {
    before: [
      {
        path: "/api/v1/lekta/faculty-requests",
        as: "student",
        headers: ORIGIN,
        body: { facultyName: "Fakultet urbanih studija" },
      },
    ],
    request: { path: "/api/v1/app-admin/lekta-faculty-requests", as: "operater" },
  },
  // LM-POPRAVI-SRV: the operator account stands in for the application administrator.
  "app-admin.lekta-editor-repair.get": {
    request: { path: "/api/v1/app-admin/lekta-editor-repair", as: "operater" },
  },
  "app-admin.lekta-editor-repair.put": {
    request: {
      method: "PUT",
      path: "/api/v1/app-admin/lekta-editor-repair/demo-fakultet",
      as: "operater",
      headers: ORIGIN,
      body: { enabled: true },
    },
  },
  "lekta.editor-repair.get": { request: { path: "/api/v1/lekta/editor-repair", as: "student" } },
  // APP-ADMIN-PRIJAVA: the operator account stands in for the application administrator.
  "app-admin.me.get": { request: { path: "/api/v1/app-admin", as: "operater" } },
  // NF-O-ALARMI-SRV: an administrator stands in for the operator; the state
  // starts with one open alarm and one open incident.
  "ops.alarms.get": { request: { path: "/api/v1/ops/alarms", as: "administrator" } },
  "ops.alarm-acknowledgments.post": {
    request: {
      path: "/api/v1/ops/alarms/acknowledgments",
      as: "administrator",
      headers: ORIGIN,
      body: { alarmId: "00000000-0000-4000-8000-a1a100000001" },
    },
  },
  "ops.incidents.get": { request: { path: "/api/v1/ops/incidents", as: "administrator" } },
  "ops.operator-actions.get": {
    request: {
      path: "/api/v1/ops/operator-actions?institutionId=00000000-0000-4000-8000-5e5500000001",
      as: "administrator",
    },
  },
  "ops.operator-actions-second.get": {
    request: {
      path: "/api/v1/ops/operator-actions-v2?institutionId=00000000-0000-4000-8000-5e5500000001",
      as: "administrator",
    },
  },
  "institution.operator-actions.get": {
    request: { path: "/api/v1/institution/operator-actions", as: "administrator" },
  },
  "institution.operator-actions-second.get": {
    request: { path: "/api/v1/institution/operator-actions-v2", as: "administrator" },
  },
  "ops.incidents.post": {
    request: {
      path: "/api/v1/ops/incidents",
      as: "administrator",
      headers: ORIGIN,
      body: {
        institutionId: null,
        alarmId: null,
        state: "identified",
        note: "Održavanje mreže.",
        publicMessage: "Kratki prekidi rada.",
      },
    },
  },
  "ops.incident-updates.post": {
    request: {
      path: "/api/v1/ops/incidents/updates",
      as: "administrator",
      headers: ORIGIN,
      body: {
        incidentId: "00000000-0000-4000-8000-c1c100000001",
        state: "resolved",
        note: "Riješeno.",
        publicMessage: "Rad je ponovno uredan.",
      },
    },
  },
  "platform.service-notices.get": { request: { path: "/api/v1/service-notices", as: "student" } },
  // SRV-INFRA-METRIKE: the same grant, then the view of the last hour.
  "infrastructure.metrics.get": {
    before: [
      {
        path: "/api/v1/ops/infrastructure-permissions",
        as: "administrator",
        headers: ORIGIN,
        body: { userId: IDS.operator },
      },
    ],
    request: { path: "/api/v1/infrastructure/metrics?range=1h", as: "operater" },
  },
  // NF-O-USTANOVE-SRV: an administrator stands in for the operator; the institution is created first.
  "ops.institutions.get": {
    before: [
      {
        path: "/api/v1/ops/institutions",
        as: "administrator",
        headers: ORIGIN,
        body: ONBOARDING_BODY,
      },
    ],
    request: { path: "/api/v1/ops/institutions", as: "administrator" },
  },
  "ops.institutions.post": {
    request: {
      path: "/api/v1/ops/institutions",
      as: "administrator",
      headers: ORIGIN,
      body: ONBOARDING_BODY,
    },
  },
  "ops.institution-administrators.post": {
    before: [
      {
        path: "/api/v1/ops/institutions",
        as: "administrator",
        headers: ORIGIN,
        body: ONBOARDING_BODY,
      },
    ],
    request: {
      path: "/api/v1/ops/institutions/demo-fakultet/administrators",
      as: "administrator",
      headers: ORIGIN,
      body: {
        hrEduPersonUniqueId: `student@${ONBOARDING_BODY.aaiHomeOrg}`,
        requestRef: "URBROJ-2026-0124",
      },
    },
  },
  "ops.institution-branding.put": {
    before: [
      {
        path: "/api/v1/ops/institutions",
        as: "administrator",
        headers: ORIGIN,
        body: ONBOARDING_BODY,
      },
    ],
    request: {
      path: "/api/v1/ops/institutions/demo-fakultet/branding",
      as: "administrator",
      method: "PUT",
      headers: ORIGIN,
      body: { ...BRANDING_BODY, requestRef: "URBROJ-2026-0125" },
    },
  },
  "institution.onboarding.get": {
    before: [
      {
        path: "/api/v1/ops/institutions",
        as: "administrator",
        headers: ORIGIN,
        body: ONBOARDING_BODY,
      },
    ],
    request: { path: "/api/v1/institution/onboarding", as: "administrator" },
  },
  "teacher.access.get": { request: { path: "/api/v1/teacher/access", as: "nastavnik" } },
  "work.milestones.get": {
    request: { path: `/api/v1/works/${IDS.document}/milestones`, as: "student" },
  },
  "work.milestones.patch": {
    request: {
      method: "PATCH",
      path: `/api/v1/works/${IDS.document}/milestones/${IDS.milestone}`,
      as: "nastavnik",
      headers: ORIGIN,
      body: { dueAt: "2026-12-03T15:30:00Z" },
    },
  },
  "teacher.assignment-rubric.get": {
    request: { path: `/api/v1/teacher/assignments/${IDS.assignment}/rubric`, as: "nastavnik" },
  },
  "teacher.assignment-rubric.put": {
    request: {
      method: "PUT",
      path: `/api/v1/teacher/assignments/${IDS.assignment}/rubric`,
      as: "nastavnik",
      headers: ORIGIN,
      body: {
        expectedVersion: 0,
        criteria: [
          {
            id: "tema",
            title: "Tema rada",
            levels: [
              { label: "Treba doraditi", descriptor: "Opis." },
              { label: "Dobro", descriptor: "" },
              { label: "Vrlo dobro", descriptor: "" },
            ],
          },
        ],
      },
    },
  },
  "teacher.assignment-similarity.get": {
    request: {
      path: `/api/v1/teacher/assignments/${IDS.assignment}/similarity-settings`,
      as: "nastavnik",
    },
  },
  "teacher.assignment-similarity.put": {
    request: {
      method: "PUT",
      path: `/api/v1/teacher/assignments/${IDS.assignment}/similarity-settings`,
      as: "nastavnik",
      headers: ORIGIN,
      body: { own: true, categories: ["uncited"], minWords: 15, minSource: 1, without: null },
    },
  },
  "teacher.assignment-milestones.get": {
    request: { path: `/api/v1/teacher/assignments/${IDS.assignment}/milestones`, as: "nastavnik" },
  },
  "teacher.assignment-milestones.put": {
    request: {
      method: "PUT",
      path: `/api/v1/teacher/assignments/${IDS.assignment}/milestones`,
      as: "nastavnik",
      headers: ORIGIN,
      body: {
        milestones: [
          { title: "Nacrt", dueAt: "2026-12-05T12:00:00Z" },
          {
            title: "Poglavlje",
            description: "Opis.",
            dueAt: "2027-01-10T12:00:00+01:00",
          },
        ],
      },
    },
  },
  "student.assignment-rubric.get": {
    request: { path: `${STUDENT_ASSIGNMENT}/rubric`, as: "student" },
  },
  // OC-4: the weights and points beside the criteria.
  "teacher.assignment-rubric-scale.get": {
    request: {
      path: `/api/v1/teacher/assignments/${IDS.assignment}/rubric/scale`,
      as: "nastavnik",
    },
  },
  "student.assignment-rubric-scale.get": {
    request: { path: `${STUDENT_ASSIGNMENT}/rubric/scale`, as: "student" },
  },
  // RUBRIKA-STATISTIKA-SRV: the fake counts no marks; the changes are those of its own replacements.
  "teacher.assignment-rubric-stats.get": {
    request: {
      path: `/api/v1/teacher/assignments/${IDS.assignment}/rubric/stats`,
      as: "nastavnik",
    },
  },
  "teacher.assignment-rubric-changes.get": {
    request: {
      path: `/api/v1/teacher/assignments/${IDS.assignment}/rubric/changes`,
      as: "nastavnik",
    },
  },
  "student.assignment-rubric-changes.get": {
    request: { path: `${STUDENT_ASSIGNMENT}/rubric/changes`, as: "student" },
  },
  "student.assignment-writing-pace.get": {
    request: { path: `${STUDENT_ASSIGNMENT}/writing-pace`, as: "student" },
  },
  "student.assignment-plan.get": {
    request: { path: `${STUDENT_ASSIGNMENT}/plan`, as: "student" },
  },
  "student.assignment-plan.put": {
    request: {
      method: "PUT",
      path: `${STUDENT_ASSIGNMENT}/plan`,
      as: "student",
      headers: ORIGIN,
      body: {
        expectedStateVersion: "0",
        steps: [{ id: "s1", text: "Izmišljeni korak", done: false, day: "2027-01-05" }],
      },
    },
  },
  "student.assignment-plan-suggestion.get": {
    request: { path: `${STUDENT_ASSIGNMENT}/plan/suggestion?wordGoal=3000`, as: "student" },
  },
  "teacher.assignment-code-tests.get": {
    request: { path: `/api/v1/teacher/assignments/${IDS.assignment}/code-tests`, as: "nastavnik" },
  },
  "teacher.assignment-code-tests.put": {
    request: {
      method: "PUT",
      path: `/api/v1/teacher/assignments/${IDS.assignment}/code-tests`,
      as: "nastavnik",
      headers: ORIGIN,
      body: {
        language: "javascript",
        tests: [{ id: "zbroj", title: "Zbroj", input: [1, 2], expected: 3 }],
      },
    },
  },
  "student.assignment-code-tests.get": {
    request: { path: `${STUDENT_ASSIGNMENT}/code-tests`, as: "student" },
  },
  "teacher.questionnaires.get": {
    request: { path: `/api/v1/teacher/courses/${IDS.course}/questionnaires`, as: "nastavnik" },
  },
  "teacher.questionnaires.post": {
    request: {
      method: "POST",
      path: `/api/v1/teacher/courses/${IDS.course}/questionnaires`,
      as: "nastavnik",
      headers: ORIGIN,
      body: { title: "Upitnik", questions: [{ kind: "text", text: "Primjedba?" }] },
    },
  },
  "teacher.questionnaire.get": {
    request: { path: `/api/v1/teacher/questionnaires/${FAKE_QUESTIONNAIRE_ID}`, as: "nastavnik" },
  },
  "teacher.questionnaire.patch": {
    request: {
      method: "PATCH",
      path: `/api/v1/teacher/questionnaires/${FAKE_QUESTIONNAIRE_ID}`,
      as: "nastavnik",
      headers: ORIGIN,
      body: { title: "Upitnik", questions: [{ kind: "text", text: "Primjedba?" }] },
    },
  },
  "teacher.questionnaire-state.post": {
    request: {
      method: "POST",
      path: `/api/v1/teacher/questionnaires/${FAKE_QUESTIONNAIRE_ID}/state`,
      as: "nastavnik",
      headers: ORIGIN,
      body: { state: "open" },
    },
  },
  "institution.milestone-template.get": {
    request: { path: "/api/v1/institution/milestone-template", as: "administrator" },
  },
  "institution.milestone-template.put": {
    request: {
      method: "PUT",
      path: "/api/v1/institution/milestone-template",
      as: "administrator",
      headers: ORIGIN,
      body: {
        expectedVersion: 0,
        requireFinalStageApproval: false,
        milestones: [
          { title: "Tema i nacrt", relativeDue: 14, submits: "topic_text" },
          { title: "Prvo poglavlje", submits: "current_version" },
        ],
      },
    },
  },
  "work.milestone-plan.get": {
    request: { path: `/api/v1/works/${IDS.document}/milestone-plan`, as: "student" },
  },
  "work.milestone-plan.add.post": {
    request: {
      method: "POST",
      path: `/api/v1/works/${IDS.document}/milestone-plan/milestones`,
      as: "nastavnik",
      headers: ORIGIN,
      body: { title: "Zaključak", dueAt: "2026-12-30T10:00:00Z", submits: "current_version" },
    },
  },
  "work.milestone-plan.apply-template.post": {
    before: [
      {
        method: "PUT",
        path: "/api/v1/institution/milestone-template",
        as: "administrator",
        headers: ORIGIN,
        body: {
          expectedVersion: 0,
          requireFinalStageApproval: false,
          milestones: [{ title: "Tema i nacrt", relativeDue: 14, submits: "topic_text" }],
        },
      },
    ],
    request: {
      method: "POST",
      path: `/api/v1/works/${IDS.document}/milestone-plan/apply-template`,
      as: "nastavnik",
      headers: ORIGIN,
    },
  },
  "institution.work-template.get": {
    request: { path: "/api/v1/institution/work-templates/seminar_paper", as: "administrator" },
  },
  "institution.work-template.put": {
    request: {
      method: "PUT",
      path: "/api/v1/institution/work-templates/seminar_paper",
      as: "administrator",
      headers: ORIGIN,
      body: {
        expectedVersion: 0,
        titlePage: ["title", "author", "mentor"],
        sections: [
          { title: "Uvod", hint: "Predstavite temu i pitanje rada." },
          { title: "Zaključak", hint: "" },
        ],
        citationStyle: "fpzg",
      },
    },
  },
  "institution.work-template-second.get": {
    request: { path: "/api/v1/institution/work-templates/seminar_paper/v2", as: "administrator" },
  },
  "institution.work-template-second.put": {
    request: {
      method: "PUT",
      path: "/api/v1/institution/work-templates/seminar_paper/v2",
      as: "administrator",
      headers: ORIGIN,
      body: {
        expectedVersion: 0,
        titlePage: ["title", "author", "mentor"],
        sections: [
          { title: "Uvod", hint: "Predstavite temu i pitanje rada." },
          { title: "Zaključak", hint: "" },
        ],
        citationStyle: "apa",
      },
    },
  },
  "teacher.assignment-template.put": {
    request: {
      method: "PUT",
      path: `/api/v1/teacher/assignments/${IDS.assignment}/template`,
      as: "nastavnik",
      headers: ORIGIN,
      body: { useInstitutionTemplate: false },
    },
  },
  "student.assignment-template.get": {
    before: [
      {
        method: "PUT",
        path: "/api/v1/institution/work-templates/seminar_paper",
        as: "administrator",
        headers: ORIGIN,
        body: {
          expectedVersion: 0,
          titlePage: ["title", "author"],
          sections: [{ title: "Uvod", hint: "" }],
          citationStyle: "fpzg",
        },
      },
      {
        method: "PUT",
        path: `/api/v1/teacher/assignments/${IDS.assignment}/template`,
        as: "nastavnik",
        headers: ORIGIN,
        body: { useInstitutionTemplate: true },
      },
    ],
    request: { path: `/api/v1/student/assignments/${IDS.assignment}/template`, as: "student" },
  },
  "student.assignment-template-second.get": {
    before: [
      {
        method: "PUT",
        path: "/api/v1/institution/work-templates/seminar_paper/v2",
        as: "administrator",
        headers: ORIGIN,
        body: {
          expectedVersion: 0,
          titlePage: ["title", "author"],
          sections: [{ title: "Uvod", hint: "" }],
          citationStyle: "ieee",
        },
      },
      {
        method: "PUT",
        path: `/api/v1/teacher/assignments/${IDS.assignment}/template`,
        as: "nastavnik",
        headers: ORIGIN,
        body: { useInstitutionTemplate: true },
      },
    ],
    request: { path: `/api/v1/student/assignments/${IDS.assignment}/template/v2`, as: "student" },
  },
  "student.assignment-title-page.get": {
    request: { path: `/api/v1/student/assignments/${IDS.assignment}/title-page`, as: "student" },
  },
  "teacher.anonymous-grading.get": {
    request: {
      path: `/api/v1/teacher/assignments/${IDS.assignment}/anonymous-grading`,
      as: "nastavnik",
    },
  },
  "teacher.anonymous-grading-second.get": {
    request: {
      path: `/api/v1/teacher/assignments/${IDS.assignment}/anonymous-grading-v2`,
      as: "nastavnik",
    },
  },
  "teacher.anonymous-grading.put": {
    request: {
      path: `/api/v1/teacher/assignments/${IDS.assignment}/anonymous-grading`,
      as: "nastavnik",
      method: "PUT",
      headers: ORIGIN,
      body: { enabled: true },
    },
  },
  "teacher.anonymous-grading.reveal.post": {
    before: [
      {
        path: `/api/v1/teacher/assignments/${IDS.assignment}/anonymous-grading`,
        as: "nastavnik",
        method: "PUT",
        headers: ORIGIN,
        body: { enabled: true },
      },
    ],
    request: {
      path: `/api/v1/teacher/assignments/${IDS.assignment}/anonymous-grading/reveal`,
      as: "nastavnik",
      method: "POST",
      headers: ORIGIN,
    },
  },
  "work.milestone-states.get": {
    request: { path: `/api/v1/works/${IDS.document}/milestone-states`, as: "student" },
  },
  "work.milestones.details.patch": {
    request: {
      method: "PATCH",
      path: `/api/v1/works/${IDS.document}/milestones/${IDS.milestone}/details`,
      as: "nastavnik",
      headers: ORIGIN,
      body: { title: "Prvi nacrt", dueAt: "2026-12-03T15:30:00Z" },
    },
  },
  "work.milestones.submit.post": {
    request: {
      method: "POST",
      path: `/api/v1/works/${IDS.document}/milestones/${IDS.milestone}/submit`,
      as: "student",
      headers: ORIGIN,
    },
  },
  "work.milestones.request-revision.post": {
    before: [
      {
        method: "POST",
        path: `/api/v1/works/${IDS.document}/milestones/${IDS.milestone}/submit`,
        as: "student",
        headers: ORIGIN,
      },
    ],
    request: {
      method: "POST",
      path: `/api/v1/works/${IDS.document}/milestones/${IDS.milestone}/request-revision`,
      as: "nastavnik",
      headers: ORIGIN,
      body: { comment: "Dopuni uvod.", revisionDueAt: "2026-12-10T12:00:00Z" },
    },
  },
  "work.milestones.approve.post": {
    before: [
      {
        method: "POST",
        path: `/api/v1/works/${IDS.document}/milestones/${IDS.milestone}/submit`,
        as: "student",
        headers: ORIGIN,
      },
    ],
    request: {
      method: "POST",
      path: `/api/v1/works/${IDS.document}/milestones/${IDS.milestone}/approve`,
      as: "nastavnik",
      headers: ORIGIN,
      body: { message: "Dobro." },
    },
  },
  "work.submission-acceptance.get": {
    before: SUBMIT_STEPS,
    request: { path: `/api/v1/works/${IDS.document}/submission-acceptance`, as: "student" },
  },
  "work.submission-acceptance.put": {
    before: SUBMIT_STEPS,
    prepare: pinPortableSubmission,
    request: {
      method: "PUT",
      path: `/api/v1/works/${IDS.document}/submission-acceptance`,
      as: "nastavnik",
      headers: ORIGIN,
      body: { submissionId: PORTABLE_SUBMISSION },
    },
  },
  "work.return-for-revision.post": {
    before: SUBMIT_STEPS,
    request: {
      method: "POST",
      path: `/api/v1/works/${IDS.document}/return-for-revision`,
      as: "nastavnik",
      headers: ORIGIN,
      body: { comment: "Doradi uvod.", revisionDueAt: "2026-12-10T12:00:00Z" },
    },
  },
  "work.revision-due.get": {
    before: SUBMIT_STEPS,
    request: { path: `/api/v1/works/${IDS.document}/revision-due`, as: "student" },
  },
  "work.retention.get": {
    before: SUBMIT_STEPS,
    request: { path: `/api/v1/works/${IDS.document}/retention`, as: "student" },
  },
  "work.milestones.delete": {
    request: {
      method: "DELETE",
      path: `/api/v1/works/${IDS.document}/milestones/${IDS.milestone}`,
      as: "nastavnik",
      headers: ORIGIN,
    },
  },
  "work.consultation-records.get": {
    before: [commit("izmisljena-transakcija-1", 0), CREATE_CONSULTATION],
    request: { path: `/api/v1/works/${IDS.document}/consultation-records`, as: "student" },
  },
  "work.consultation-records.post": {
    before: [commit("izmisljena-transakcija-1", 0)],
    request: { ...CREATE_CONSULTATION, as: "nastavnik" },
  },
  "work.consultation-additions.post": {
    before: [commit("izmisljena-transakcija-1", 0), CREATE_CONSULTATION],
    request: {
      path: `/api/v1/works/${IDS.document}/consultation-records/000000c0-0000-4000-8000-000000000001/additions`,
      as: "nastavnik",
      headers: ORIGIN,
      body: { text: "Dopuna." },
    },
  },
  // SRV-ED-ZAPISNIK-POTVRDA (D17): the owning student answers the teacher's record.
  "work.consultation-confirmation.post": {
    before: [commit("izmisljena-transakcija-1", 0), CREATE_CONSULTATION],
    request: {
      path: `/api/v1/works/${IDS.document}/consultation-records/000000c0-0000-4000-8000-000000000001/confirmation`,
      as: "student",
      headers: ORIGIN,
      body: { state: "objected", objection: "Primjedba." },
    },
  },
  // SRV-MENTOR-1 (MK-5): agreed tasks, written and marked by the teacher of the work.
  "work.consultation-tasks.get": {
    before: [commit("izmisljena-transakcija-1", 0), CREATE_CONSULTATION, ADD_TASK],
    request: { path: `/api/v1/works/${IDS.document}/consultation-tasks`, as: "student" },
  },
  "work.consultation-tasks.post": {
    before: [commit("izmisljena-transakcija-1", 0), CREATE_CONSULTATION],
    request: ADD_TASK,
  },
  "work.consultation-task-mark.post": {
    before: [commit("izmisljena-transakcija-1", 0), CREATE_CONSULTATION, ADD_TASK],
    request: {
      path: `/api/v1/works/${IDS.document}/consultation-tasks/000000c2-0000-4000-8000-000000000001/mark`,
      as: "nastavnik",
      headers: ORIGIN,
      body: { done: true },
    },
  },
  "work.event-disputes.get": {
    before: [commit("izmisljena-transakcija-1", 0), CREATE_EVENT_DISPUTE],
    request: { path: `/api/v1/works/${IDS.document}/event-disputes`, as: "nastavnik" },
  },
  "work.event-explanations.get": {
    before: [commit("izmisljena-transakcija-1", 0), CREATE_EVENT_EXPLANATION],
    request: { path: `/api/v1/works/${IDS.document}/event-explanations`, as: "nastavnik" },
  },
  "work.assistant-match.get": {
    before: [ASSISTANT_MATCH_POST],
    request: { path: `/api/v1/works/${IDS.document}/assistant-match`, as: "nastavnik" },
  },
  "work.assistant-match.post": { request: ASSISTANT_MATCH_POST },
  "work.ai-transfer.post": {
    request: {
      path: `/api/v1/works/${IDS.document}/ai-transfers`,
      as: "student",
      headers: ORIGIN,
      body: { responseId: "000000a1-0000-4000-8000-000000000002", text: "tramvajskoj stanici" },
    },
  },
  "work.ai-transfers.get": {
    request: { path: `/api/v1/works/${IDS.document}/ai-transfers`, as: "nastavnik", method: "GET" },
  },
  "work.assistant-match-explanation.post": {
    before: [ASSISTANT_MATCH_POST],
    request: {
      path: `/api/v1/works/${IDS.document}/assistant-match/explanation`,
      as: "student",
      headers: ORIGIN,
      body: {
        segmentRef: "blok-1",
        messageId: "000000a1-0000-4000-8000-000000000002",
        text: "Rečenicu sam napisala prema svojim bilješkama.",
      },
    },
  },
  "work.report-exclusions.get": {
    before: [REPORT_EXCLUSION_POST],
    request: { path: `/api/v1/works/${IDS.document}/report-exclusions`, as: "student" },
  },
  "work.report-exclusions.post": { request: REPORT_EXCLUSION_POST },
  // PODUDARNOST-SRV: a saved work, its check asked for, run and read.
  "work.similarity.get": {
    before: [commit("izmisljena-transakcija-1", 0), START_SIMILARITY, READ_SIMILARITY],
    request: READ_SIMILARITY,
  },
  "work.similarity.post": {
    before: [commit("izmisljena-transakcija-1", 0)],
    request: START_SIMILARITY,
  },
  // PODUDARNOST-IZUZIMANJE-SRV: a submitted work, checked, and one of its sources left out by the teacher.
  "work.similarity-exclusions.post": {
    before: [...SUBMIT_STEPS, ...TEACHER_SIMILARITY],
    request: EXCLUDE_SOURCE,
  },
  "work.similarity-exclusion-restore.post": {
    before: [...SUBMIT_STEPS, ...TEACHER_SIMILARITY, EXCLUDE_SOURCE],
    request: {
      method: "POST",
      path: `${SIMILARITY}/exclusions/${similarityExclusionIdOf(1)}/restore`,
      as: "nastavnik",
      headers: ORIGIN,
      body: { text: "Ipak nije predložak zadatka." },
    },
  },
  "work.similarity-source.get": {
    before: [commit("izmisljena-transakcija-1", 0), START_SIMILARITY, READ_SIMILARITY],
    request: { path: `${SIMILARITY}/sources/1f43cecceb48b245`, as: "student" },
  },
  "lti.initiation.get": { request: { path: "/api/v1/lti/initiation" } },
  "lti.initiation.post": {
    request: {
      path: "/api/v1/lti/initiation",
      body: "iss=https%3A%2F%2Flms.example.invalid&login_hint=x",
      headers: { "content-type": "application/x-www-form-urlencoded" },
    },
  },
  "lti.launch.post": {
    request: {
      path: "/api/v1/lti/launch",
      body: new URLSearchParams({ id_token: "a.b.c", state: newLink() }).toString(),
      headers: { "content-type": "application/x-www-form-urlencoded" },
    },
  },
  "lti.jwks.get": { request: { path: "/api/v1/lti/jwks" } },
  "lti.launch-claim.post": {
    request: { path: "/api/v1/lti/launch/claim", as: "nastavnik", method: "POST", headers: ORIGIN },
  },
  "lti.resource-link.post": { request: LTI_LINK },
  "lti.deep-link.post": {
    request: {
      path: "/api/v1/lti/launches/000000c1-0000-4000-8000-000000000001/deep-link",
      as: "nastavnik",
      headers: ORIGIN,
      body: { assignmentId: IDS.assignment },
    },
  },
  "lti.scores.post": {
    before: [LTI_LINK],
    request: {
      path: `/api/v1/lti/assignments/${IDS.assignment}/scores`,
      as: "nastavnik",
      headers: ORIGIN,
      body: { studentId: IDS.student, scoreGiven: 8, scoreMaximum: 10, confirmed: true },
    },
  },
  "lti.members.get": {
    before: [LTI_LINK],
    request: { path: `/api/v1/lti/assignments/${IDS.assignment}/members`, as: "nastavnik" },
  },
  "work.report-exclusion-restore.post": {
    before: [REPORT_EXCLUSION_POST],
    request: {
      path: `/api/v1/works/${IDS.document}/report-exclusions/000000e1-0000-4000-8000-000000000001/restore`,
      as: "nastavnik",
      headers: ORIGIN,
      body: { text: "Citat nije označen, vraćam ga u izvještaj." },
    },
  },
  "work.input-rhythm.post": { request: RHYTHM_POST },
  "work.input-rhythm.get": {
    before: [RHYTHM_POST],
    request: { path: `/api/v1/works/${IDS.document}/input-rhythm`, as: "nastavnik", method: "GET" },
  },
  // D-338: a student does not delete the rhythm; it goes with the work.
  "work.input-rhythm.delete": {
    refused: "not_found",
    before: [RHYTHM_POST],
    request: {
      path: `/api/v1/works/${IDS.document}/input-rhythm`,
      as: "student",
      method: "DELETE",
      headers: ORIGIN,
    },
  },
  "work.input-rhythm-setting.get": {
    request: { path: `/api/v1/works/${IDS.document}/input-rhythm/setting`, as: "student" },
  },
  "work.autotyper-flag.get": {
    request: { path: `/api/v1/works/${IDS.document}/autotyper-flag`, as: "student" },
  },
  "work.review-flags.get": {
    request: { path: `/api/v1/works/${IDS.document}/review-flags`, as: "nastavnik" },
  },
  // RAZ-4-ULOGE-UGOVOR-SRV: no model is released, so a submitted work is model_not_released.
  "work.sentence-roles.get": {
    before: [commit("izmisljena-transakcija-1", 0), SUBMIT],
    request: { path: `/api/v1/works/${IDS.document}/sentence-roles`, as: "nastavnik" },
    refused: "model_not_released",
  },
  "teacher.input-rhythm.get": {
    request: {
      path: `/api/v1/teacher/assignments/${IDS.assignment}/input-rhythm`,
      as: "nastavnik",
      method: "GET",
    },
  },
  "teacher.input-rhythm.put": {
    request: {
      path: `/api/v1/teacher/assignments/${IDS.assignment}/input-rhythm`,
      as: "nastavnik",
      method: "PUT",
      headers: ORIGIN,
      body: { enabled: false },
    },
  },
  "teacher.input-rhythm.delete": {
    request: {
      path: `/api/v1/teacher/assignments/${IDS.assignment}/input-rhythm`,
      as: "nastavnik",
      method: "DELETE",
      headers: ORIGIN,
    },
  },
  // SRV-V18-UPITNIK-ISPUNJAVANJE
  "student.questionnaires.get": {
    request: { path: "/api/v1/student/questionnaires", as: "student" },
  },
  "student.questionnaire.get": {
    request: {
      path: "/api/v1/student/questionnaires/b0000000-0000-4000-8000-000000000001",
      as: "student",
    },
  },
  "student.questionnaire-responses.post": {
    request: {
      path: "/api/v1/student/questionnaires/b0000000-0000-4000-8000-000000000001/responses",
      as: "student",
      method: "POST",
      headers: ORIGIN,
      body: { answers: [{ questionId: "b1000000-0000-4000-8000-000000000001", value: "da" }] },
    },
  },
  "teacher.questionnaire-manual-responses.post": {
    request: {
      path: "/api/v1/teacher/questionnaires/b0000000-0000-4000-8000-000000000001/responses/manual",
      as: "nastavnik",
      method: "POST",
      headers: ORIGIN,
      body: { answers: [{ questionId: "b1000000-0000-4000-8000-000000000002", value: 4 }] },
    },
  },
  // SRV-V18-UPITNIK-IZVOZ
  "teacher.questionnaire-export.get": {
    request: {
      path: "/api/v1/teacher/questionnaires/b0000000-0000-4000-8000-000000000001/export",
      as: "nastavnik",
    },
  },
  // STE-UPI-1-SRV
  "teacher.questionnaire-results.post": {
    request: {
      path: "/api/v1/teacher/questionnaires/b2000000-0000-4000-8000-000000000002/results",
      as: "nastavnik",
      method: "POST",
      headers: ORIGIN,
    },
  },
  "teacher.questionnaire-results.delete": {
    request: {
      path: "/api/v1/teacher/questionnaires/b2000000-0000-4000-8000-000000000001/results",
      as: "nastavnik",
      method: "DELETE",
      headers: ORIGIN,
    },
  },
  "teacher.questionnaire-results.get": {
    request: {
      path: "/api/v1/teacher/questionnaires/b2000000-0000-4000-8000-000000000001/results",
      as: "nastavnik",
    },
  },
  "student.questionnaire-results.list.get": {
    request: { path: "/api/v1/student/questionnaire-results", as: "student" },
  },
  "student.questionnaire-results.get": {
    request: {
      path: "/api/v1/student/questionnaires/b2000000-0000-4000-8000-000000000001/results",
      as: "student",
    },
  },
  "teacher.course-assistant.get": {
    request: { path: `/api/v1/teacher/courses/${IDS.course}/assistant`, as: "nastavnik" },
  },
  "teacher.course-assistant.put": {
    request: {
      path: `/api/v1/teacher/courses/${IDS.course}/assistant`,
      as: "nastavnik",
      method: "PUT",
      headers: ORIGIN,
      body: { enabled: false },
    },
  },
  "student.assignment-assistant.get": {
    request: {
      path: `/api/v1/student/assignments/${IDS.assignment}/assistant`,
      as: "student",
      method: "GET",
    },
  },
  "student.practice-feedback.post": {
    request: {
      path: `/api/v1/student/assignments/${IDS.assignment}/practice-feedback`,
      as: "student",
      headers: { ...ORIGIN, "idempotency-key": randomUUID() },
      body: { paragraph: "Odlomak vježbe o vodenim mlinovima." },
    },
    // No provider in the dev server: a student of the assignment reads ai_disabled.
    refused: "ai_disabled",
  },
  // FUN-ASISTENT-POVRATNA-SRV2: the teacher's switch on a practice assignment.
  "teacher.practice-feedback.get": {
    prepare: (state) => {
      state.assignments.find((a) => a.id === IDS.assignment)!.content.isPractice = true;
    },
    request: {
      path: `/api/v1/teacher/assignments/${IDS.assignment}/practice-feedback`,
      as: "nastavnik",
    },
  },
  "teacher.practice-feedback.put": {
    prepare: (state) => {
      state.assignments.find((a) => a.id === IDS.assignment)!.content.isPractice = true;
    },
    request: {
      path: `/api/v1/teacher/assignments/${IDS.assignment}/practice-feedback`,
      as: "nastavnik",
      method: "PUT",
      headers: ORIGIN,
      body: { enabled: true },
    },
  },
  "student.assignment-assistant-requests.get": {
    request: {
      path: `/api/v1/student/assignments/${IDS.assignment}/assistant/requests`,
      as: "student",
      method: "GET",
    },
  },
  "teacher.course-input-rhythm.get": {
    request: { path: `/api/v1/teacher/courses/${IDS.course}/input-rhythm`, as: "nastavnik" },
  },
  "teacher.course-input-rhythm.put": {
    request: {
      path: `/api/v1/teacher/courses/${IDS.course}/input-rhythm`,
      as: "nastavnik",
      method: "PUT",
      headers: ORIGIN,
      body: { enabled: false },
    },
  },
  "teacher.course-analytics.get": {
    request: { path: `/api/v1/teacher/courses/${IDS.course}/analytics`, as: "nastavnik" },
  },
  "teacher.course-analytics.put": {
    request: {
      path: `/api/v1/teacher/courses/${IDS.course}/analytics`,
      as: "nastavnik",
      method: "PUT",
      headers: ORIGIN,
      body: { kind: "review_flags", enabled: false },
    },
  },
  "student.assignment-analytics.get": {
    request: { path: `/api/v1/student/assignments/${IDS.assignment}/analytics`, as: "student" },
  },
  "teacher.course-origin-threshold-kinds.get": {
    request: {
      path: `/api/v1/teacher/courses/${IDS.course}/origin-threshold-kinds`,
      as: "nastavnik",
    },
  },
  "teacher.course-origin-threshold-kinds.put": {
    request: {
      path: `/api/v1/teacher/courses/${IDS.course}/origin-threshold-kinds`,
      as: "nastavnik",
      method: "PUT",
      headers: ORIGIN,
      body: { kinds: ["pasted_unknown"] },
    },
  },
  "institution.origin-thresholds.get": {
    request: { path: "/api/v1/institution/origin-thresholds", as: "administrator" },
  },
  "institution.origin-threshold.put": {
    request: {
      path: "/api/v1/institution/origin-thresholds/assistant_inserted",
      method: "PUT",
      as: "administrator",
      headers: ORIGIN,
      body: { thresholdPercent: 5, strictness: "hard" },
    },
  },
  "institution.origin-threshold.delete": {
    before: [
      {
        path: "/api/v1/institution/origin-thresholds/assistant_inserted",
        method: "PUT",
        as: "administrator",
        headers: ORIGIN,
        body: { thresholdPercent: 5, strictness: "hard" },
      },
    ],
    request: {
      path: "/api/v1/institution/origin-thresholds/assistant_inserted",
      method: "DELETE",
      as: "administrator",
      headers: ORIGIN,
    },
  },
  "work.origin-thresholds.get": {
    before: [
      {
        path: "/api/v1/institution/origin-thresholds/assistant_inserted",
        method: "PUT",
        as: "administrator",
        headers: ORIGIN,
        body: { thresholdPercent: 5, strictness: "hard" },
      },
    ],
    request: { path: `/api/v1/works/${IDS.document}/origin-thresholds`, as: "nastavnik" },
  },
  "work.origin-composition.get": {
    request: { path: `/api/v1/works/${IDS.document}/origin-composition`, as: "nastavnik" },
  },
  "work.origin-segments.get": {
    request: { path: `/api/v1/works/${IDS.document}/origin-segments?revision=5`, as: "nastavnik" },
  },
  "work.origin-segments.post": {
    request: {
      path: `/api/v1/works/${IDS.document}/origin-segments`,
      as: "student",
      headers: ORIGIN,
      body: {
        revision: 4,
        segments: [{ blockId: FAKE_ORIGIN_SEGMENTS[0]!.blockId, start: 0, end: 40, kind: "typed" }],
        // PODRIJETLO-LEKTA-SRV: a Lekta change of the revision, recorded with its ranges.
        lektaEdits: [
          { blockId: FAKE_ORIGIN_SEGMENTS[0]!.blockId, start: 4, end: 9, before: "kuca" },
        ],
      },
    },
  },
  // NF-ORIG-SEDMA-VRSTA: the seven kinds, the change and its explanation, the second thresholds.
  "work.origin-composition-second.get": {
    before: [
      {
        path: `/api/v1/works/${IDS.document}/origin-changes`,
        as: "student",
        headers: ORIGIN,
        body: { kind: "unknown_input", characters: 30 },
      },
    ],
    request: { path: `/api/v1/works/${IDS.document}/origin-composition/v2`, as: "nastavnik" },
  },
  // ORIG-UPIS: the shares from the ranges of the invented revision.
  "work.origin-shares.get": {
    request: { path: `/api/v1/works/${IDS.document}/origin-shares`, as: "nastavnik" },
  },
  "work.origin-changes.post": {
    request: {
      path: `/api/v1/works/${IDS.document}/origin-changes`,
      as: "student",
      headers: ORIGIN,
      body: { kind: "unknown_input", characters: 30 },
    },
  },
  "work.origin-change-explanation.post": {
    request: {
      path: `/api/v1/works/${IDS.document}/origin-changes/explanation`,
      as: "student",
      headers: ORIGIN,
      body: { changeId: randomUUID() },
    },
  },
  "institution.origin-thresholds-second.get": {
    before: [
      {
        path: "/api/v1/institution/origin-thresholds-v2/pasted_unknown",
        method: "PUT",
        as: "administrator",
        headers: ORIGIN,
        body: { thresholdPercent: 20, strictness: "hard" },
      },
    ],
    request: { path: "/api/v1/institution/origin-thresholds-v2", as: "administrator" },
  },
  "institution.origin-threshold-second.put": {
    request: {
      path: "/api/v1/institution/origin-thresholds-v2/pasted_unknown",
      method: "PUT",
      as: "administrator",
      headers: ORIGIN,
      body: { thresholdPercent: 20, strictness: "hard" },
    },
  },
  "institution.origin-threshold-second.delete": {
    before: [
      {
        path: "/api/v1/institution/origin-thresholds-v2/pasted_unknown",
        method: "PUT",
        as: "administrator",
        headers: ORIGIN,
        body: { thresholdPercent: 20, strictness: "hard" },
      },
    ],
    request: {
      path: "/api/v1/institution/origin-thresholds-v2/pasted_unknown",
      method: "DELETE",
      as: "administrator",
      headers: ORIGIN,
    },
  },
  "work.origin-thresholds-second.get": {
    before: [
      {
        path: "/api/v1/institution/origin-thresholds-v2/pasted_unknown",
        method: "PUT",
        as: "administrator",
        headers: ORIGIN,
        body: { thresholdPercent: 0, strictness: "soft" },
      },
      {
        path: `/api/v1/works/${IDS.document}/origin-changes`,
        as: "student",
        headers: ORIGIN,
        body: { kind: "pasted_unknown", characters: 30 },
      },
    ],
    request: { path: `/api/v1/works/${IDS.document}/origin-thresholds/v2`, as: "nastavnik" },
  },
  "work.event-disputes.post": {
    before: [commit("izmisljena-transakcija-1", 0)],
    request: CREATE_EVENT_DISPUTE,
  },
  "work.event-explanations.post": {
    before: [commit("izmisljena-transakcija-1", 0)],
    request: CREATE_EVENT_EXPLANATION,
  },
  "work.versions.get": {
    before: [commit("izmisljena-transakcija-1", 0)],
    request: { path: `/api/v1/works/${IDS.document}/versions`, as: "nastavnik" },
  },
  "work.versions-second.get": {
    before: [commit("izmisljena-transakcija-1", 0)],
    request: { path: `/api/v1/works/${IDS.document}/versions-v2`, as: "nastavnik" },
  },
  "work.restore.post": {
    before: [commit("izmisljena-transakcija-1", 0)],
    request: {
      path: `/api/v1/works/${IDS.document}/restores`,
      as: "student",
      headers: ORIGIN,
      body: { fromRevision: 1 },
    },
  },
  "work.paragraph-restores.post": {
    before: [commit("izmisljena-transakcija-1", 0)],
    request: {
      path: `/api/v1/works/${IDS.document}/paragraph-restores`,
      as: "student",
      headers: ORIGIN,
      body: { fromRevision: 1, revision: 2, blockId: "00000000-0000-4000-8000-000000205001" },
    },
  },
  "work.paragraph-restores.get": {
    request: { path: `/api/v1/works/${IDS.document}/paragraph-restores`, as: "nastavnik" },
  },
  "work.checkpoints.post": {
    before: [commit("izmisljena-transakcija-1", 0)],
    request: {
      path: `/api/v1/works/${IDS.document}/checkpoints`,
      as: "student",
      headers: ORIGIN,
      body: { name: "Prije preslagivanja Analize" },
    },
  },
  "work.replay-moments.get": {
    request: { path: `/api/v1/works/${IDS.document}/replay-moments`, as: "nastavnik" },
  },
  "work.record-state.get": {
    request: { path: `/api/v1/works/${IDS.document}/record-state`, as: "nastavnik" },
  },
  "work.rules-at-start.get": {
    request: { path: `/api/v1/works/${IDS.document}/rules-at-start`, as: "nastavnik" },
  },
  "work.editing-place.get": {
    request: { path: `/api/v1/works/${IDS.document}/editing-place`, as: "student" },
  },
  "work.editing-place.put": {
    request: {
      method: "PUT",
      path: `/api/v1/works/${IDS.document}/editing-place`,
      as: "student",
      headers: ORIGIN,
      body: { place: { block: "izmisljeni-odlomak", offset: 12 } },
    },
  },
  "work.version-notes.get": {
    request: { path: `/api/v1/works/${IDS.document}/version-notes`, as: "student" },
  },
  "work.version-note.put": {
    before: [
      commit("izmisljena-transakcija-1", 0),
      {
        path: `/api/v1/works/${IDS.document}/checkpoints`,
        as: "student",
        headers: ORIGIN,
        body: { name: "Prije preslagivanja Analize" },
      },
    ],
    request: {
      method: "PUT",
      path: `/api/v1/works/${IDS.document}/checkpoints/1/note`,
      as: "student",
      headers: ORIGIN,
      body: { note: "Mentor traži kraći uvod.\nVratiti se ako ne uspije." },
    },
  },
  "work.export.get": {
    before: [commit("izmisljena-transakcija-1", 0)],
    request: { path: `/api/v1/works/${IDS.document}/export?format=docx`, as: "nastavnik" },
  },
  // ED-POB-115: the same invented work, without marker colors.
  "work.export-choice.get": {
    before: [commit("izmisljena-transakcija-1", 0)],
    request: {
      path: `/api/v1/works/${IDS.document}/export/choice?highlights=none`,
      as: "nastavnik",
    },
  },
  // ED-POB-58: the same invented work, asked for with its comments.
  "work.export-comments.get": {
    before: [commit("izmisljena-transakcija-1", 0)],
    request: { path: `/api/v1/works/${IDS.document}/export/comments`, as: "nastavnik" },
  },
  // ED-POB-106: the same invented work with every source listed.
  "work.export-with-all-lists.get": {
    before: [commit("izmisljena-transakcija-1", 0)],
    request: {
      path: `/api/v1/works/${IDS.document}/export/with-all-lists?format=docx&lists=appendices`,
      as: "nastavnik",
    },
  },
  "work.export-chapter.get": {
    // The fake commit takes only its own empty text: the chapter is stored directly.
    seed: (state) => {
      const work = state.works.find((entry) => entry.documentId === IDS.document);
      if (work === undefined) throw new Error("missing work");
      work.document = CHAPTER_DOCUMENT;
      work.revision = 1;
      work.lastChangeAt = new Date().toISOString();
    },
    request: {
      path: `/api/v1/works/${IDS.document}/export/chapter?format=docx&chapter=${CHAPTER}`,
      as: "nastavnik",
    },
  },
  "work.export-with-lists.get": {
    before: [commit("izmisljena-transakcija-1", 0)],
    request: {
      path: `/api/v1/works/${IDS.document}/export/with-lists?format=docx&lists=tables`,
      as: "nastavnik",
    },
  },
  "work.export-with-abbreviations.get": {
    before: [commit("izmisljena-transakcija-1", 0)],
    request: {
      path: `/api/v1/works/${IDS.document}/export/with-abbreviations?format=docx`,
      as: "nastavnik",
    },
  },
  "work.export-with-uncited.get": {
    before: [commit("izmisljena-transakcija-1", 0)],
    request: {
      path: `/api/v1/works/${IDS.document}/export/with-uncited?uncited=all`,
      as: "nastavnik",
    },
  },
  "work.export-pdf-choice.get": {
    before: [commit("izmisljena-transakcija-1", 0)],
    request: {
      path: `/api/v1/assignments/${IDS.assignment}/works/${IDS.document}/export/pdf/choice?highlights=none`,
      as: "student",
    },
  },
  "work.export-pdf-print.get": {
    before: [commit("izmisljena-transakcija-1", 0)],
    request: {
      path: `/api/v1/assignments/${IDS.assignment}/works/${IDS.document}/export/pdf/print?mark=draft&pages=1`,
      as: "student",
    },
  },
  "work.export-pdf-with-uncited.get": {
    before: [commit("izmisljena-transakcija-1", 0)],
    request: {
      path: `/api/v1/assignments/${IDS.assignment}/works/${IDS.document}/export/pdf/with-uncited?uncited=all`,
      as: "student",
    },
  },
  // IZVOZ-ODT-SRV: the same invented work as the DOCX, so the ODT is an answer, not a 404.
  "work.export-odt.get": {
    before: [commit("izmisljena-transakcija-1", 0)],
    request: { path: `/api/v1/works/${IDS.document}/export/odt`, as: "nastavnik" },
  },
  // LEKTA-IZVOZ-VERZIJE: the same invented work as the DOCX, so its text is an answer, not a 404.
  "work.export-text.get": {
    before: [commit("izmisljena-transakcija-1", 0)],
    request: { path: `/api/v1/works/${IDS.document}/export/text`, as: "nastavnik" },
  },
  // LEKTA-IZVOZ-VERZIJE: the same invented work, whose rules are known.
  "work.export-rules.get": {
    before: [commit("izmisljena-transakcija-1", 0)],
    request: { path: `/api/v1/works/${IDS.document}/export/rules`, as: "nastavnik" },
  },
  // REPRO-OBLIK-LISTA: the same invented work on the usual page.
  "work.page-shape.get": {
    before: [commit("izmisljena-transakcija-1", 0)],
    request: { path: `/api/v1/works/${IDS.document}/page-shape`, as: "nastavnik" },
  },
  // FAK-4-SRV: no style is known for the invented faculty.
  "work.citation-style.get": {
    request: { path: `/api/v1/works/${IDS.document}/citation-style`, as: "nastavnik" },
  },
  "work.citation-style.put": {
    request: {
      method: "PUT",
      path: `/api/v1/works/${IDS.document}/citation-style`,
      as: "student",
      headers: ORIGIN,
      body: { style: "apa" },
    },
  },
  // SRV-V14-SHEET-CSV: the work holds an invented spreadsheet, so the CSV is an answer, not a 404.
  "work.export-sheet-csv.get": {
    prepare: (state) => {
      const work = state.works.find((w) => w.documentId === IDS.document);
      if (work === undefined) throw new Error("missing work fixture");
      work.document = Buffer.from(
        JSON.stringify({
          schemaVersion: 1,
          kind: "spreadsheet",
          sheets: [
            {
              id: randomUUID(),
              name: "Demo",
              rows: 10,
              columns: 3,
              cells: {
                ["A1"]: { value: 2 },
                ["B1"]: { value: 3 },
                ["C1"]: { value: null, formula: "=A1+B1" },
              },
            },
          ],
        }),
      ).toString("base64");
    },
    request: { path: `/api/v1/works/${IDS.document}/export/csv`, as: "nastavnik" },
  },
  // SRV-V14-SHEET-XLSX: the same invented spreadsheet, as the saved version of the work.
  "work.export-sheet-xlsx.get": sheetExport(""),
  "work.export-sheet-xlsx-verified.get": sheetExport("/verified?versionId=1"),
  // SRV-V13-RUTA-IZVOZ: an invented one-slide deck as the saved version of the work.
  "work.export-slides.get": {
    before: [commit("izmisljena-transakcija-1", 0)],
    prepare: (state) => {
      const work = state.works.find((w) => w.documentId === IDS.document);
      if (work === undefined) throw new Error("no work");
      const deck: SlidesDocument = {
        documentKind: "slides",
        schemaVersion: 1,
        slides: [
          {
            id: "00000000-0000-4000-8000-0000000000b1",
            layout: "title",
            blocks: [
              {
                type: "heading",
                id: "00000000-0000-4000-8000-0000000000b2",
                slot: "title",
                text: "Demo",
              },
            ],
          },
        ],
      };
      work.document = Buffer.from(slidesSnapshotText(deck)).toString("base64");
    },
    request: { path: `/api/v1/works/${IDS.document}/export-slides?format=pptx`, as: "nastavnik" },
  },
  "work.export-pdf.get": {
    before: [commit("izmisljena-transakcija-1", 0)],
    request: {
      path: `/api/v1/assignments/${IDS.assignment}/works/${IDS.document}/export/pdf`,
      as: "student",
    },
  },
  "work.version.get": {
    before: [commit("izmisljena-transakcija-1", 0)],
    request: { path: `/api/v1/works/${IDS.document}/versions/1`, as: "student" },
  },
  "work.compare.get": {
    before: [commit("izmisljena-transakcija-1", 0)],
    prepare: secondVersion,
    request: { path: `/api/v1/works/${IDS.document}/compare?from=1&to=2`, as: "student" },
  },
  "work.messages.get": {
    before: [
      {
        path: `/api/v1/works/${IDS.document}/messages`,
        as: "student",
        body: { text: "Poruka." },
      },
    ],
    request: { path: `/api/v1/works/${IDS.document}/messages`, as: "nastavnik" },
  },
  // SRV-MENTOR-3: the note to self, the reading place, the seen marks and the mentor's overview.
  "work.self-note.get": { request: { path: SELF_NOTE, as: "student" } },
  "work.self-note.put": {
    request: { method: "PUT", path: SELF_NOTE, as: "student", headers: ORIGIN, body: NOTE_BODY },
    refused: "invalid_input",
  },
  "work.self-note.delete": {
    before: [SET_NOTE_KEY, SEAL_NOTE],
    request: { method: "DELETE", path: SELF_NOTE, as: "student", headers: ORIGIN },
  },
  // SRV-NF6-SIFRA: the sealed note to self and the wrapped note key.
  "work.sealed-self-note.get": {
    before: [SET_NOTE_KEY, SEAL_NOTE],
    request: { path: SEALED_NOTE, as: "student" },
  },
  "work.sealed-self-note.put": { before: [SET_NOTE_KEY], request: SEAL_NOTE },
  "work.sealed-self-note.delete": {
    before: [SET_NOTE_KEY, SEAL_NOTE],
    request: { method: "DELETE", path: SEALED_NOTE, as: "student", headers: ORIGIN },
  },
  "work.sealed-hole-notes.get": {
    before: [SET_NOTE_KEY, SEAL_HOLE_NOTE],
    request: { path: HOLE_NOTES, as: "student" },
  },
  "work.sealed-hole-note.put": { before: [SET_NOTE_KEY], request: SEAL_HOLE_NOTE },
  "work.sealed-hole-note.delete": {
    before: [SET_NOTE_KEY, SEAL_HOLE_NOTE],
    request: { method: "DELETE", path: HOLE_NOTE, as: "student", headers: ORIGIN },
  },
  "profile.self-note-key.get": {
    before: [SET_NOTE_KEY],
    request: { path: "/api/v1/me/self-note-key", as: "student" },
  },
  "profile.self-note-key.put": { request: SET_NOTE_KEY },
  "profile.self-note-key.delete": {
    before: [SET_NOTE_KEY, SEAL_NOTE],
    request: { method: "DELETE", path: "/api/v1/me/self-note-key", as: "student", headers: ORIGIN },
  },
  "profile.self-note-key-checked.delete": {
    before: [SET_NOTE_KEY, SEAL_NOTE],
    request: {
      method: "DELETE",
      path: `/api/v1/me/self-note-key/${NOTE_KEY_ID}?ifVersion=1`,
      as: "student",
      headers: ORIGIN,
    },
  },
  // SRV-F4-PM2-R15: the plan of a work behind the panel Struktura.
  "work.plan.get": { request: { path: PLAN, as: "student" } },
  // SRV-PLAN-V1-ZATVORI: closed; the owner's request is the shared 410 route_retired.
  "work.plan.put": {
    request: { method: "PUT", path: PLAN, as: "student", headers: ORIGIN, body: PLAN_BODY },
    refused: "route_retired",
  },
  "work.plan.state.get": { request: { path: `${PLAN}-state`, as: "student" } },
  "work.plan.state.put": {
    request: {
      method: "PUT",
      path: `${PLAN}-state`,
      as: "student",
      headers: ORIGIN,
      // SRV-ED-ROKOVI: with the student's own deadline of a chapter.
      body: {
        ...PLAN_BODY,
        dues: [{ nodeId: PLAN_NODE, dueOn: "2027-01-15" }],
        expectedStateVersion: "0",
      },
    },
  },
  "work.reading-place.put": {
    request: {
      method: "PUT",
      path: READING_PLACE,
      as: "student",
      headers: ORIGIN,
      body: { place: PLACE },
    },
  },
  "work.reading-place.delete": {
    request: { method: "DELETE", path: READING_PLACE, as: "student", headers: ORIGIN },
  },
  "work.seen.post": {
    request: {
      path: `/api/v1/works/${IDS.document}/seen`,
      as: "nastavnik",
      headers: ORIGIN,
      body: { items: [{ kind: "comment", id: randomUUID() }] },
    },
  },
  "work.seen-by-student.get": {
    before: [
      {
        path: `/api/v1/works/${IDS.document}/seen`,
        as: "student",
        headers: ORIGIN,
        body: { items: [{ kind: "revision_request", id: randomUUID() }] },
      },
    ],
    request: { path: `/api/v1/works/${IDS.document}/seen-by-student`, as: "nastavnik" },
  },
  "mentorship.overview.get": {
    request: { path: "/api/v1/teacher/mentorship-overview", as: "nastavnik" },
  },
  "notifications.list.get": {
    request: { path: "/api/v1/notifications", as: "student" },
  },
  "notifications.returned-for-revision.list.get": {
    request: { path: "/api/v1/notifications/returned-for-revision", as: "student" },
  },
  "notifications.messages-and-slots.list.get": {
    request: { path: "/api/v1/notifications/messages-and-slots", as: "student" },
  },
  "notifications.questionnaires.list.get": {
    request: { path: "/api/v1/notifications/questionnaires", as: "student" },
  },
  "notifications.read.post": {
    request: {
      method: "POST",
      path: "/api/v1/notifications/00000000-0000-4000-8000-000000001701/read",
      as: "student",
    },
  },
  "notifications.archive.post": {
    request: {
      method: "POST",
      path: "/api/v1/notifications/00000000-0000-4000-8000-000000001701/archive",
      as: "student",
    },
  },
  "notifications.restore.post": {
    request: {
      method: "POST",
      path: "/api/v1/notifications/00000000-0000-4000-8000-000000001701/restore",
      as: "student",
    },
  },
  "notifications.snooze.post": {
    request: {
      method: "POST",
      path: "/api/v1/notifications/00000000-0000-4000-8000-000000001701/snooze",
      as: "student",
      body: { until: new Date(Date.now() + 3_600_000).toISOString() },
    },
  },
  "notifications.muted-kinds.get": {
    request: { path: "/api/v1/notifications/muted-kinds", as: "student" },
  },
  "notifications.muted-kinds.put": {
    request: {
      method: "PUT",
      path: "/api/v1/notifications/muted-kinds",
      as: "student",
      body: { kinds: ["deadline_reminder"] },
    },
  },
  // NF-N-OBAV-SRV: the teacher's work events and the muted kinds over every kind.
  "notifications.work-events.list.get": {
    request: { path: "/api/v1/notifications/work-events", as: "nastavnik" },
  },
  "notifications.course-announcements.list.get": {
    request: { path: "/api/v1/notifications/course-announcements", as: "student" },
  },
  "notifications.conversation-messages.list.get": {
    request: { path: "/api/v1/notifications/conversation-messages", as: "student" },
  },
  // NF-S-ROK-BRISANJA-SRV: rows with a date are covered by retention-warning-routes.test.ts.
  "notifications.retention-warnings.list.get": {
    request: { path: "/api/v1/notifications/retention-warnings", as: "student" },
  },
  // NF-S-PRODULJ-OBAV: rows are covered by deadline-request-notification-routes.test.ts.
  "notifications.deadline-requests.list.get": {
    request: { path: "/api/v1/notifications/deadline-requests", as: "student" },
  },
  // RUBRIKA-STATISTIKA-SRV: the fake derives no notice; the empty page is the whole answer.
  "notifications.rubric-changes.list.get": {
    request: { path: "/api/v1/notifications/rubric-changes", as: "student" },
  },
  // OC-28 and OC-16: rows are covered by grade-notification-routes.test.ts.
  "notifications.grades.list.get": {
    request: { path: "/api/v1/notifications/grades", as: "student" },
  },
  // NF-A-OBAVIJEST-SRV: the administrator tells every student; the student reads it.
  "notifications.institution-announcements.post": {
    request: {
      path: "/api/v1/institution/admin/announcements",
      as: "administrator",
      method: "POST",
      headers: ORIGIN,
      body: { audience: "students", title: "Upisi", body: "Upisi počinju u ponedjeljak." },
    },
  },
  // POST-SRV-SAZETAK: the fake makes no digest; the empty page is the whole answer.
  "notifications.digest.list.get": {
    request: { path: "/api/v1/notifications/digest", as: "student" },
  },
  "notifications.institution-announcements.list.get": {
    before: [
      {
        path: "/api/v1/institution/admin/announcements",
        as: "administrator",
        method: "POST",
        headers: ORIGIN,
        body: { audience: "students", title: "Upisi", body: "Upisi počinju u ponedjeljak." },
      },
    ],
    request: { path: "/api/v1/notifications/institution-announcements", as: "student" },
  },
  "notifications.muted-kinds-all.get": {
    request: { path: "/api/v1/notifications/muted-kinds/all", as: "nastavnik" },
  },
  "notifications.muted-kinds-all.put": {
    request: {
      method: "PUT",
      path: "/api/v1/notifications/muted-kinds/all",
      as: "nastavnik",
      body: { kinds: ["submission_received", "deadline_reminder"] },
    },
  },
  "work.direct-edit.get": {
    before: [
      {
        method: "PUT",
        path: `/api/v1/works/${IDS.document}/direct-edit`,
        as: "student",
        body: { mode: "direct" },
      },
    ],
    request: { path: `/api/v1/works/${IDS.document}/direct-edit`, as: "nastavnik" },
  },
  "work.direct-edit.put": {
    request: {
      method: "PUT",
      path: `/api/v1/works/${IDS.document}/direct-edit`,
      as: "student",
      body: { mode: "direct" },
    },
  },
  "work.imports.post": { request: POST_IMPORT },
  "work.milestone-versions.post": { request: POST_MILESTONE_VERSION },
  "work.milestone-versions.confirm.post": {
    before: [POST_MILESTONE_VERSION],
    request: confirmMilestoneVersion(1),
  },
  "work.milestone-versions.share.post": {
    before: [POST_MILESTONE_VERSION, confirmMilestoneVersion(1)],
    request: shareMilestoneVersion(1),
  },
  "work.milestone-versions.get": {
    before: [POST_MILESTONE_VERSION, confirmMilestoneVersion(1), shareMilestoneVersion(1)],
    request: { path: `/api/v1/works/${IDS.document}/milestone-versions`, as: "nastavnik" },
  },
  "work.milestone-versions.compare.get": {
    before: [
      POST_MILESTONE_VERSION,
      confirmMilestoneVersion(1),
      shareMilestoneVersion(1),
      POST_MILESTONE_VERSION,
      confirmMilestoneVersion(2),
      shareMilestoneVersion(2),
    ],
    request: {
      path: `/api/v1/works/${IDS.document}/milestone-versions/compare?from=${milestoneVersion(1).versionId}&to=${milestoneVersion(2).versionId}`,
      as: "nastavnik",
    },
  },
  // PROC-META-SRV: the teacher reads the facts of a version sent for review.
  "work.milestone-versions.file-facts.get": {
    before: [POST_MILESTONE_VERSION, confirmMilestoneVersion(1), shareMilestoneVersion(1)],
    request: {
      path: `/api/v1/works/${IDS.document}/milestone-versions/${milestoneVersion(1).versionId}/file-facts`,
      as: "nastavnik",
    },
  },
  // UVOZ-DOCX-FUSNOTE-SRV: the same file read as document v4 for review.
  "work.imports.preview.post": { request: { ...POST_IMPORT, path: `${IMPORTS}/preview` } },
  "work.imports.preview-images.post": {
    request: { ...POST_IMPORT, path: `${IMPORTS}/preview-images` },
  },
  "work.imports.preview-lists.post": {
    request: { ...POST_IMPORT, path: `${IMPORTS}/preview-lists` },
  },
  "work.imports.review.post": { request: { ...POST_IMPORT, path: `${IMPORTS}/review` } },
  "work.imports.review-full.post": { request: { ...POST_IMPORT, path: `${IMPORTS}/review-full` } },
  "work.imports.preview-full.post": {
    request: { ...POST_IMPORT, path: `${IMPORTS}/preview-full` },
  },
  "work.imports.review-cited.post": {
    request: { ...POST_IMPORT, path: `${IMPORTS}/review-cited` },
  },
  "work.imports.preview-cited.post": {
    request: { ...POST_IMPORT, path: `${IMPORTS}/preview-cited` },
  },
  "work.imports.review-file.post": { request: { ...POST_IMPORT, path: `${IMPORTS}/review-file` } },
  "work.imports.preview-file.post": {
    request: { ...POST_IMPORT, path: `${IMPORTS}/preview-file` },
  },
  "work.imports.review-odt.post": {
    request: {
      ...POST_IMPORT,
      path: `${IMPORTS}/review-odt`,
      body: example("work.imports.review-odt.post", "review-odt-style").body,
    },
  },
  "work.imports.file.post": { request: { ...POST_IMPORT, path: `${IMPORTS}/file` } },
  "work.imports.studio.post": { request: STUDIO_POST },
  "work.imports.studio.get": {
    before: [STUDIO_POST],
    request: {
      path: IMPORTS + "/studio/blocks/blk_dc5b1e2d5ac3e4426ac482e1426e1b2d",
      as: "student",
    },
  },
  "work.imports.get": {
    before: [POST_IMPORT],
    request: { path: IMPORTS, as: "student" },
  },
  // F4-PM2-R21-SRV (M8.11, D-198): a cloud import; both providers are on in the fake.
  "cloud-imports.providers.get": {
    request: { path: "/api/v1/cloud-imports/providers", as: "student" },
  },
  "work.cloud-imports.connect.post": { request: CLOUD_CONNECT },
  "cloud-imports.callback.get": {
    request: {
      path: "/api/v1/cloud-imports/google/callback?code=izmisljeni-kod-0001&state=izmisljeno-stanje",
      as: "student",
    },
  },
  "work.cloud-imports.versions.get": {
    prepare: (state) => fakeCloudConnect(state, "google"),
    request: { path: `${CLOUD_VERSIONS}?fileRef=${CLOUD_FILE}`, as: "student" },
  },
  "work.cloud-imports.versions.post": {
    prepare: (state) => fakeCloudConnect(state, "google"),
    request: CLOUD_PREVIEW,
  },
  // PROC-DRIVE-SRV: versions of the picked file against a milestone, then their source.
  "work.cloud-imports.milestone-versions.post": {
    prepare: (state) => fakeCloudConnect(state, "google"),
    request: {
      path: `/api/v1/works/${IDS.document}/cloud-imports/google/milestones/${IDS.milestone}/versions`,
      as: "student",
      headers: ORIGIN,
      body: { fileRef: CLOUD_FILE, versionIds: ["izmisljena-verzija-0002"] },
    },
  },
  // SRV-GDOCS: Google Docs is on in the fake; the export needs the Google connection and a saved version.
  "gdocs.status.get": { request: { path: "/api/v1/gdocs", as: "student" } },
  "gdocs.connect.post": {
    request: {
      path: "/api/v1/gdocs/connect",
      as: "student",
      headers: ORIGIN,
      body: { returnPath: "/" },
    },
  },
  "work.gdocs-export.post": {
    before: [commit("izmisljena-transakcija-1", 0)],
    prepare: (state) => fakeCloudConnect(state, "google"),
    request: {
      path: `/api/v1/works/${IDS.document}/gdocs-export`,
      as: "student",
      headers: ORIGIN,
      body: {},
    },
  },
  // SRV-PUSH: Web Push is on in the fake with an invented key; the subscription and the switches are kept per account.
  "push.status.get": { request: { path: "/api/v1/push", as: "student" } },
  "push.subscription.put": {
    request: {
      method: "PUT",
      path: "/api/v1/push/subscription",
      as: "student",
      headers: ORIGIN,
      body: pushSubscriptionScenario("put"),
    },
  },
  "push.subscription.delete": {
    request: {
      method: "DELETE",
      path: "/api/v1/push/subscription",
      as: "student",
      headers: ORIGIN,
      body: pushSubscriptionScenario("delete"),
    },
  },
  "push.preferences.get": { request: { path: "/api/v1/push/preferences", as: "student" } },
  "push.preferences.put": {
    request: {
      method: "PUT",
      path: "/api/v1/push/preferences",
      as: "student",
      headers: ORIGIN,
      body: { revision: true, deadline: false, mentorComment: true },
    },
  },
  "work.milestone-versions.cloud-source.get": {
    prepare: (state) => {
      registerFakeCloudMilestoneVersion(state, {
        documentId: IDS.document,
        milestoneId: IDS.milestone.toLowerCase(),
        provider: "google",
        providerSavedAt: "2026-11-20T10:15:00.000Z",
        rawByteLength: 1024,
        preparedAt: Date.parse("2026-11-21T09:00:00.000Z"),
        content: () => ({ schemaVersion: 2, nodes: [], sources: [] }),
      });
    },
    request: {
      path: `/api/v1/works/${IDS.document}/milestone-versions/${milestoneVersion(1).versionId}/cloud-source`,
      as: "student",
    },
  },
  "cloud-imports.disconnect.post": {
    prepare: (state) => fakeCloudConnect(state, "google"),
    request: { path: "/api/v1/cloud-imports/google/disconnect", as: "student", headers: ORIGIN },
  },
  "work.imports.confirm.post": {
    before: [POST_IMPORT],
    request: {
      path: `${IMPORTS}/${FIRST_IMPORT.importId}/confirm`,
      as: "student",
      headers: ORIGIN,
      body: FIRST_IMPORT,
    },
  },
  "work.messages.post": {
    request: {
      path: `/api/v1/works/${IDS.document}/messages`,
      as: "student",
      body: { text: "Poruka." },
    },
  },
  // DIKTAT-GOVOR-SRV: a piece of silence of the student who owns the work.
  "work.dictation.post": {
    request: {
      path: `/api/v1/works/${IDS.document}/dictation`,
      as: "student",
      headers: ORIGIN,
      body: { audioBase64: silentWav(100).toString("base64") },
    },
  },
  // GLASOVNI-KOMENTAR-SRV: a teacher's spoken comment on a paragraph of a work.
  "work.voice-comments.get": {
    prepare: (state) => seedVoiceComment(state, IDS.document, IDS.teacher, VOICE_COMMENT_ID),
    request: { path: `/api/v1/works/${IDS.document}/voice-comments`, as: "student" },
  },
  "work.voice-comments.post": {
    request: {
      path: `/api/v1/works/${IDS.document}/voice-comments`,
      as: "nastavnik",
      headers: ORIGIN,
      body: {
        anchor: ANCHOR,
        mediaType: "audio/webm",
        durationMs: 45_000,
        audioBase64: Buffer.concat([
          Buffer.from([0x1a, 0x45, 0xdf, 0xa3]),
          Buffer.alloc(16, 0xab),
        ]).toString("base64"),
      },
    },
  },
  "work.voice-comment-audio.get": {
    prepare: (state) => seedVoiceComment(state, IDS.document, IDS.teacher, VOICE_COMMENT_ID),
    request: {
      path: `/api/v1/works/${IDS.document}/voice-comments/${VOICE_COMMENT_ID}/audio`,
      as: "student",
    },
  },
  "work.voice-comment.delete": {
    prepare: (state) => seedVoiceComment(state, IDS.document, IDS.teacher, VOICE_COMMENT_ID),
    request: {
      method: "DELETE",
      path: `/api/v1/works/${IDS.document}/voice-comments/${VOICE_COMMENT_ID}`,
      as: "nastavnik",
      headers: ORIGIN,
    },
  },
  // SRV-1703 (D-51, N-03, N-05): delayed comments, the comment bank and the review mark.
  "work.comment-drafts.get": {
    before: [DRAFT_STEP],
    request: { path: `/api/v1/works/${IDS.document}/comment-drafts`, as: "nastavnik" },
  },
  "work.comment-drafts.post": { request: DRAFT_STEP },
  "work.comment-drafts-second.post": { request: GENERAL_DRAFT_STEP },
  "work.comment-draft.delete": {
    before: [DRAFT_STEP],
    request: {
      path: `/api/v1/comment-drafts/${DRAFT_COMMENT_ID}`,
      as: "nastavnik",
      method: "DELETE",
      headers: ORIGIN,
    },
  },
  "work.comments.publish.post": {
    before: [DRAFT_STEP],
    request: {
      path: `/api/v1/works/${IDS.document}/comments/publish`,
      as: "nastavnik",
      headers: ORIGIN,
    },
  },
  "work.comments.publish-selected.post": {
    before: [DRAFT_STEP],
    request: {
      path: `/api/v1/works/${IDS.document}/comments/publish-selected`,
      as: "nastavnik",
      headers: ORIGIN,
      body: { draftIds: [DRAFT_COMMENT_ID] },
    },
  },
  "teacher.comment-bank.get": {
    before: [BANK_STEP],
    request: { path: "/api/v1/teacher/comment-bank", as: "nastavnik" },
  },
  "teacher.comment-bank.post": { request: BANK_STEP },
  "teacher.comment-bank-entry.put": {
    before: [BANK_STEP],
    request: {
      path: `/api/v1/teacher/comment-bank/${BANK_ENTRY_ID}`,
      as: "nastavnik",
      method: "PUT",
      headers: ORIGIN,
      body: { text: "Dopunite izvor.", kind: "sugg", label: "Izvor" },
    },
  },
  "work.teacher-notes.get": {
    before: [NOTE_STEP, PARAGRAPH_NOTE_STEP, STEP_NOTE_STEP],
    request: { path: `/api/v1/works/${IDS.document}/teacher-notes`, as: "nastavnik" },
  },
  "work.teacher-notes.post": { request: NOTE_STEP },
  "teacher.defence-questions.get": {
    before: [DEFENCE_QUESTION_STEP],
    request: { path: `/api/v1/teacher/works/${IDS.document}/defence-questions`, as: "nastavnik" },
  },
  "teacher.defence-questions.post": { request: DEFENCE_QUESTION_STEP },
  "work.defence.get": {
    before: [DEFENCE_OPEN_STEP, DEFENCE_REPLY_STEP],
    request: { path: `/api/v1/works/${IDS.document}/defence`, as: "student" },
  },
  "teacher.defence.post": { request: DEFENCE_OPEN_STEP },
  "student.defence.post": { before: [DEFENCE_OPEN_STEP], request: DEFENCE_REPLY_STEP },
  "work.prep.get": {
    before: [PREP_PLAN, PREP_REFLECT],
    request: { path: `/api/v1/works/${IDS.document}/prep`, as: "student" },
  },
  "teacher.prep.post": { request: PREP_PLAN },
  "student.prep.post": { before: [PREP_PLAN], request: PREP_REFLECT },
  "teacher.two-mentors.get": {
    before: [TWO_PROPOSE],
    request: { path: `${WORK_PATH}/two-mentors`, as: "nastavnik" },
  },
  "teacher.two-mentors.post": { request: TWO_PROPOSE },
  "work.reading-notes.get": {
    before: [NOTE_ADD],
    request: { path: `/api/v1/works/${IDS.document}/reading-notes`, as: "student" },
  },
  "teacher.reading-note.post": { request: NOTE_ADD },
  "work.agreements.get": {
    before: [AGREEMENT_CREATE],
    request: { path: `/api/v1/works/${IDS.document}/agreements`, as: "student" },
  },
  "teacher.agreement.post": { request: AGREEMENT_CREATE },
  "student.agreement.post": {
    before: [AGREEMENT_CREATE],
    request: mentoring(`/api/v1/student/works/${IDS.document}/agreements`, "student", {
      id: FIRST_ID,
      revision: 1,
    }),
  },
  "teacher.group-guides.get": {
    before: [GUIDE_PUBLISH],
    request: {
      path: `/api/v1/teacher/assignments/${IDS.assignment}/group-guides`,
      as: "nastavnik",
    },
  },
  "teacher.group-guides.post": { request: GUIDE_PUBLISH },
  "student.group-guides.get": {
    before: [GUIDE_PUBLISH],
    request: { path: `${STUDENT_ASSIGNMENT}/group-guides`, as: "student" },
  },
  "student.group-guide-step.post": {
    before: [GUIDE_PUBLISH],
    request: mentoring(`${STUDENT_ASSIGNMENT}/group-guides/${FIRST_ID}/steps`, "student", {
      step: 1,
      done: true,
    }),
  },
  "teacher.note.delete": {
    before: [NOTE_STEP],
    request: {
      path: `/api/v1/teacher-notes/${TEACHER_NOTE_ID}`,
      as: "nastavnik",
      method: "DELETE",
      headers: ORIGIN,
    },
  },
  "teacher.comment-bank.delete": {
    before: [BANK_STEP],
    request: {
      path: `/api/v1/teacher/comment-bank/${BANK_ENTRY_ID}`,
      as: "nastavnik",
      method: "DELETE",
      headers: ORIGIN,
    },
  },
  "work.review.post": {
    before: [commit("izmisljena-transakcija-1", 0)],
    request: {
      path: `/api/v1/works/${IDS.document}/review`,
      as: "nastavnik",
      headers: ORIGIN,
    },
  },
  "work.review-second.post": {
    before: [commit("izmisljena-transakcija-1", 0)],
    request: {
      path: `/api/v1/works/${IDS.document}/review/v2`,
      as: "nastavnik",
      headers: ORIGIN,
      body: { reviewedRevision: 1 },
    },
  },
  "work.changes-since-review.get": {
    before: [commit("izmisljena-transakcija-1", 0)],
    request: { path: `/api/v1/works/${IDS.document}/changes-since-review`, as: "nastavnik" },
  },
  "work.changes-since-review-structured.get": {
    before: [commit("izmisljena-transakcija-1", 0)],
    request: {
      path: `/api/v1/works/${IDS.document}/changes-since-review/structured`,
      as: "nastavnik",
    },
  },
  "work.submitted-round.get": {
    request: { path: `/api/v1/works/${IDS.document}/submitted-round`, as: "student" },
  },
  "teacher.assignment-submissions.post": {
    request: {
      path: "/api/v1/teacher/assignment-submissions",
      as: "nastavnik",
      body: { assignmentIds: [IDS.assignment] },
    },
  },
  "teacher.assignment-submissions-second.post": {
    request: {
      path: "/api/v1/teacher/assignment-submissions-v2",
      as: "nastavnik",
      body: { assignmentIds: [IDS.assignment] },
    },
  },
  "teacher.courses.get": { request: { path: "/api/v1/teacher/courses", as: "nastavnik-2" } },
  "institution.config.get": {
    request: { path: "/api/v1/institution/config", as: "administrator" },
  },
  "institution.config-versions.post": {
    request: {
      path: "/api/v1/institution/config/versions",
      as: "administrator",
      body: {
        expectedVersion: 0,
        citationStyle: "fpzg",
        workLanguages: ["hr", "en"],
        defaultWorkLanguage: "hr",
      },
    },
  },
  // SRV-USTANOVA-ZNAK: the display mark; the logo is asked after the PUT stores it.
  "institution.branding.get": {
    request: { path: "/api/v1/institution/branding", as: "student" },
  },
  "institution.branding.put": {
    request: {
      path: "/api/v1/institution/branding",
      as: "administrator",
      method: "PUT",
      headers: ORIGIN,
      body: BRANDING_BODY,
    },
  },
  "institution.branding-logo.get": {
    before: [
      {
        path: "/api/v1/institution/branding",
        as: "administrator",
        method: "PUT",
        headers: ORIGIN,
        body: BRANDING_BODY,
      },
    ],
    request: { path: `/api/v1/institution/branding/logo/${BRANDING_LOGO_SHA256}`, as: "student" },
  },
  "student.qual-materials.get": {
    prepare: seedQualMaterialOfStudent,
    request: { path: "/api/v1/student/qual/materials", as: "student", method: "GET" },
  },
  "student.qual-materials.post": {
    request: {
      path: "/api/v1/student/qual/materials",
      as: "student",
      method: "POST",
      headers: ORIGIN,
      body: { title: "Intervju B", kind: "interview", text: "Tekst.\nDrugi red." },
    },
  },
  "student.qual-material.get": {
    prepare: seedQualMaterialOfStudent,
    request: {
      path: `/api/v1/student/qual/materials/${QUAL_MATERIAL_ID}`,
      as: "student",
      method: "GET",
    },
  },
  "student.qual-material.delete": {
    prepare: seedQualMaterialOfStudent,
    request: {
      path: `/api/v1/student/qual/materials/${QUAL_MATERIAL_ID}`,
      as: "student",
      method: "DELETE",
      headers: ORIGIN,
    },
  },
  "student.qual-segments.get": {
    prepare: seedQualMaterialAndSegment,
    before: [QUAL_SEGMENT_CODE],
    request: { path: QUAL_SEGMENTS, as: "student", method: "GET" },
  },
  "student.qual-segments.post": {
    prepare: seedQualMaterialOfStudent,
    before: [QUAL_SEGMENT_CODE],
    request: QUAL_SEGMENT_MARK,
  },
  "student.qual-segment.delete": {
    prepare: seedQualMaterialAndSegment,
    before: [QUAL_SEGMENT_CODE],
    request: {
      path: `/api/v1/student/qual/segments/${fakeQualSegmentId(QUAL_MATERIAL_ID, QUAL_SEGMENT_CODE_ID, 0, 0, 8)}`,
      as: "student",
      method: "DELETE",
      headers: ORIGIN,
    },
  },
  "student.qual-export.get": {
    prepare: seedQualMaterialAndSegment,
    before: [QUAL_SEGMENT_CODE],
    request: { path: "/api/v1/student/qual/export", as: "student", method: "GET" },
  },
  "institution.assistant-request-limit.get": {
    request: { path: "/api/v1/institution/assistant/request-limit", as: "administrator" },
  },
  "institution.assistant-request-limit.put": {
    request: {
      path: "/api/v1/institution/assistant/request-limit",
      as: "administrator",
      method: "PUT",
      body: { expectedVersion: 0, limit: 5 },
    },
  },
  "institution.faculty-rules.get": {
    request: { path: "/api/v1/institution/faculty-rules", as: "administrator" },
  },
  "institution.faculty-rules.student.get": {
    request: { path: "/api/v1/institution/faculty-rules/student", as: "student" },
  },
  "institution.assistant-setting.get": {
    request: { path: "/api/v1/institution/assistant-setting", as: "administrator" },
  },
  "institution.teacher-second-factor.get": {
    request: { path: "/api/v1/institution/teacher-two-step", as: "administrator" },
  },
  "institution.teacher-second-factor.put": {
    request: {
      path: "/api/v1/institution/teacher-two-step",
      as: "administrator",
      method: "PUT",
      headers: ORIGIN,
      body: { required: true },
    },
  },
  "institution.ai-levels.get": {
    request: { path: "/api/v1/institution/ai-levels", as: "nastavnik" },
  },
  "institution.ai-levels.post": {
    request: {
      path: "/api/v1/institution/ai-levels",
      as: "administrator",
      method: "POST",
      headers: ORIGIN,
      body: {
        key: "jezik",
        nameHr: "Jezična pomoć",
        nameEn: "Language help",
        descriptionHr: "Samo lektoriranje i prevođenje.",
        descriptionEn: "Proofreading and translation only.",
        aiPolicy: "partially_allowed",
        aiPurposes: ["translation", "proofreading"],
        lektaAllowed: true,
        aiTextWithDeclaration: false,
        declarationRequired: true,
      },
    },
  },
  "institution.ai-level.put": {
    request: {
      path: "/api/v1/institution/ai-levels/encouraged",
      as: "administrator",
      method: "PUT",
      headers: ORIGIN,
      body: {
        nameHr: "AI pomoć se potiče",
        nameEn: "AI help is encouraged",
        descriptionHr: "Izmišljeni novi opis.",
        descriptionEn: "A made-up new description.",
      },
    },
  },
  "institution.ai-level-retire.post": {
    request: {
      path: "/api/v1/institution/ai-levels/prohibited/retire",
      as: "administrator",
      method: "POST",
      headers: ORIGIN,
    },
  },
  "institution.faculty-rules.post": {
    request: {
      path: "/api/v1/institution/faculty-rules",
      as: "administrator",
      headers: ORIGIN,
      body: {
        workType: "essay",
        basedOnVersionNo: null,
        aiPolicy: "partially_allowed",
        aiPurposes: ["formatting"],
        evidenceProfile: "basic",
        importAllowed: false,
      },
    },
  },
  "institution.faculty-exam-terms.get": {
    request: { path: "/api/v1/institution/faculty-exam-terms", as: "administrator" },
  },
  "institution.faculty-exam-terms.post": {
    request: {
      path: "/api/v1/institution/faculty-exam-terms",
      as: "administrator",
      headers: ORIGIN,
      body: {
        name: "Zimski ispitni rok",
        startsOn: "2027-02-01",
        sourceUrl: TERM_SOURCE,
      },
    },
  },
  "institution.faculty-exam-terms.delete": {
    before: [
      {
        path: "/api/v1/institution/faculty-exam-terms",
        as: "administrator",
        headers: ORIGIN,
        body: {
          name: "Zimski ispitni rok",
          startsOn: "2027-02-01",
          sourceUrl: TERM_SOURCE,
        },
      },
    ],
    request: {
      path: "/api/v1/institution/faculty-exam-terms/00000000-0000-4000-8000-000000000001",
      as: "administrator",
      method: "DELETE",
      headers: ORIGIN,
    },
  },
  "institution.course-rollouts.get": {
    request: { path: "/api/v1/institution/course-rollouts", as: "administrator" },
  },
  "institution.course-rollout.put": {
    request: {
      path: "/api/v1/institution/course-rollouts/c0000000-0000-4000-8000-000000000001",
      as: "administrator",
      method: "PUT",
      headers: ORIGIN,
      body: { startsOn: "2027-02-01", endsOn: null, examTermId: null },
    },
  },
  "institution.course-rollout.delete": {
    before: [
      {
        path: "/api/v1/institution/course-rollouts/c0000000-0000-4000-8000-000000000001",
        as: "administrator",
        method: "PUT",
        headers: ORIGIN,
        body: { startsOn: "2027-02-01", endsOn: null, examTermId: null },
      },
    ],
    request: {
      path: "/api/v1/institution/course-rollouts/c0000000-0000-4000-8000-000000000001",
      as: "administrator",
      method: "DELETE",
      headers: ORIGIN,
    },
  },
  "institution.faculty-exam-terms.second.get": {
    // routeOf would take the v1 DELETE ({termId} = v2) for this path, so name the method.
    request: {
      path: "/api/v1/institution/faculty-exam-terms-v2",
      as: "administrator",
      method: "GET",
    },
  },
  "institution.faculty-exam-terms.second.post": {
    request: {
      path: "/api/v1/institution/faculty-exam-terms-v2",
      as: "administrator",
      headers: ORIGIN,
      body: {
        name: "Zimski ispitni rok",
        startsOn: "2027-02-01",
        endsOn: "2027-02-14",
        kind: "regular",
        sourceUrl: TERM_SOURCE,
      },
    },
  },
  "institution.faculty-exam-terms.second.student.get": {
    request: { path: "/api/v1/institution/faculty-exam-terms-v2/student", as: "student" },
  },
  "institution.faculty-exam-term-proposals.get": {
    request: { path: "/api/v1/institution/faculty-exam-term-proposals", as: "administrator" },
  },
  "institution.faculty-exam-term-proposals.post": { request: PROPOSAL_LOAD },
  "institution.faculty-exam-term-proposals.confirm.post": {
    before: [PROPOSAL_LOAD],
    request: { path: `${FIRST_PROPOSAL}/confirm`, as: "administrator", headers: ORIGIN },
  },
  "institution.faculty-exam-term-proposals.reject.post": {
    before: [PROPOSAL_LOAD],
    request: { path: `${FIRST_PROPOSAL}/reject`, as: "administrator", headers: ORIGIN },
  },
  "ops.pilot-metrics.get": { request: { path: "/api/v1/ops/pilot-metrics", as: "administrator" } },
  "ops.institution-usage.get": {
    request: { path: "/api/v1/ops/institutions/demo-fakultet/usage", as: "administrator" },
  },
  "platform.app-state.get": { request: { path: "/api/v1/app-state" } },
  "ops.app-state.get": { request: { path: "/api/v1/ops/app-state", as: "administrator" } },
  "ops.app-state.put": {
    request: {
      method: "PUT",
      path: "/api/v1/ops/app-state",
      as: "administrator",
      headers: ORIGIN,
      body: { state: "stopped", reason: "Planirano održavanje", message: "Vraćamo se uskoro." },
    },
  },
  "ops.status.get": { request: { path: "/api/v1/ops/status", as: "administrator" } },
  "ops.backups.get": { request: { path: "/api/v1/ops/backups", as: "administrator" } },
  "ops.aps-sign-in.get": {
    request: {
      path: "/api/v1/ops/aps-prijava?state=lazno-stanje-aps-0000000000000000000000001",
      as: "administrator",
    },
  },
  "ops.certificates.get": {
    request: { path: "/api/v1/ops/certificates", as: "administrator" },
  },
  "ops.sessions-live.get": { request: { path: "/api/v1/ops/sessions/live", as: "administrator" } },
  "institution.sessions-live.get": {
    request: { path: "/api/v1/institution/sessions/live", as: "administrator" },
  },
  "institution.mentor-workload.get": {
    request: { path: "/api/v1/institution/mentor-workload", as: "administrator" },
  },
  "institution.reports-export.get": {
    request: {
      path: "/api/v1/institution/reports/export?report=activity&week=2026-W48&format=csv",
      as: "administrator",
    },
  },
  "institution.usage-metrics.get": {
    request: { path: "/api/v1/institution/usage-metrics", as: "administrator" },
  },
  "ops.events.get": {
    request: {
      path: "/api/v1/ops/events?from=2026-11-18T00:00:00Z&to=2026-11-18T12:00:00Z",
      as: "administrator",
    },
  },
  "ops.action-log.get": {
    request: {
      path: "/api/v1/ops/action-log?from=2026-12-01T00:00:00Z&to=2026-12-08T00:00:00Z",
      as: "administrator",
    },
  },
  "institution.action-log.get": {
    request: {
      path: "/api/v1/institution/action-log?from=2026-12-01T00:00:00Z&to=2026-12-08T00:00:00Z",
      as: "administrator",
    },
  },
  "teacher.course-action-log.get": {
    request: {
      path: `/api/v1/teacher/courses/${IDS.course}/action-log?from=2026-12-01T00:00:00Z&to=2026-12-08T00:00:00Z`,
      as: "nastavnik",
    },
  },
  "student.action-log.get": {
    request: {
      path: "/api/v1/student/action-log?from=2026-12-01T00:00:00Z&to=2026-12-08T00:00:00Z",
      as: "student",
    },
  },
  "institution.action-log-export.get": {
    request: {
      path: "/api/v1/institution/action-log/export?from=2026-12-01T00:00:00Z&to=2026-12-08T00:00:00Z&format=csv",
      as: "administrator",
    },
  },
  "institution.retention.get": {
    request: { path: "/api/v1/institution/retention", as: "administrator" },
  },
  "course.aggregate.get": {
    request: { path: `/api/v1/courses/${IDS.course}/aggregate`, as: "nastavnik" },
  },
  "teacher.fast-path.post": {
    request: {
      path: "/api/v1/teacher/fast-path",
      as: "nastavnik",
      body: { assignmentId: IDS.assignment },
    },
  },
  // R-94: the invented PDF of the export route, once the work is submitted.
  "work.submitted-file.get": {
    before: SUBMIT_STEPS,
    request: {
      path: `/api/v1/works/${IDS.document}/submitted-files/${ISSUED_PDF_SHA256}`,
      as: "nastavnik",
    },
  },
  "teacher.work.submitted-version.get": {
    before: [commit("izmisljena-transakcija-1", 0), SUBMIT],
    request: {
      path: `/api/v1/teacher/works/${IDS.document}/submitted-versions/1`,
      as: "nastavnik",
    },
  },
  "teacher.work.get": {
    request: { path: `/api/v1/teacher/works/${IDS.document}`, as: "nastavnik" },
  },
  "teacher.work-citation-style.get": {
    request: { path: `/api/v1/teacher/works/${IDS.document}/citation-style`, as: "nastavnik" },
  },
  "teacher.work-citation-style-second.get": {
    request: { path: `/api/v1/teacher/works/${IDS.document}/citation-style/v2`, as: "nastavnik" },
  },
  "teacher.work-submission-citation-styles.get": {
    request: {
      path: `/api/v1/teacher/works/${IDS.document}/submissions/citation-styles`,
      as: "nastavnik",
    },
  },
  "teacher.working-criteria.get": {
    request: { path: `/api/v1/teacher/works/${IDS.document}/working-criteria`, as: "nastavnik" },
  },
  "teacher.working-criterion.put": {
    request: {
      path: `/api/v1/teacher/works/${IDS.document}/working-criteria/sources`,
      as: "nastavnik",
      method: "PUT",
      headers: ORIGIN,
      body: { assessment: 1, note: "Napomena." },
    },
  },
  "teacher.working-criterion-for-submission.put": {
    before: SUBMIT_STEPS,
    prepare: pinPortableSubmission,
    request: {
      path: `/api/v1/teacher/works/${IDS.document}/working-criteria/sources/submission`,
      as: "nastavnik",
      method: "PUT",
      headers: ORIGIN,
      body: { expectedSubmissionId: PORTABLE_SUBMISSION, assessment: 1, note: "Napomena." },
    },
  },
  "teacher.reading-progress.get": {
    request: { path: `/api/v1/teacher/works/${IDS.document}/reading-progress`, as: "nastavnik" },
  },
  "teacher.reading-progress.put": {
    request: {
      path: `/api/v1/teacher/works/${IDS.document}/reading-progress`,
      as: "nastavnik",
      method: "PUT",
      headers: ORIGIN,
      body: { chapters: ["00000000-0000-4000-8000-000000207101"] },
    },
  },
  "teacher.work.submission-version.get": {
    before: [commit("izmisljena-transakcija-1", 0), SUBMIT],
    request: {
      path: `/api/v1/teacher/works/${IDS.document}/submission-versions/1`,
      as: "nastavnik",
    },
  },
  "teacher.version-reading-progress.get": {
    before: [commit("izmisljena-transakcija-1", 0), SUBMIT],
    request: {
      path: `/api/v1/teacher/works/${IDS.document}/submission-versions/1/reading-progress`,
      as: "nastavnik",
    },
  },
  "teacher.version-reading-progress.put": {
    before: [commit("izmisljena-transakcija-1", 0), SUBMIT],
    request: {
      path: `/api/v1/teacher/works/${IDS.document}/submission-versions/1/reading-progress`,
      as: "nastavnik",
      method: "PUT",
      headers: ORIGIN,
      body: { chapters: ["00000000-0000-4000-8000-000000207101"] },
    },
  },
  // SRV-PREDANO-8: the teacher confirms a consultation record and downloads the minutes.
  "teacher.consultation-record-confirmation.post": {
    before: [commit("izmisljena-transakcija-1", 0), CREATE_CONSULTATION],
    request: CONFIRM_CONSULTATION,
  },
  "teacher.consultation-record-confirmations.get": {
    before: [commit("izmisljena-transakcija-1", 0), CREATE_CONSULTATION, CONFIRM_CONSULTATION],
    request: {
      path: `/api/v1/teacher/works/${IDS.document}/consultation-record-confirmations`,
      as: "nastavnik",
    },
  },
  "teacher.consultation-minutes-export.get": {
    before: [
      commit("izmisljena-transakcija-1", 0),
      CREATE_CONSULTATION,
      ADD_TASK,
      CONFIRM_CONSULTATION,
    ],
    request: {
      path: `/api/v1/teacher/works/${IDS.document}/consultation-records/000000c0-0000-4000-8000-000000000001/minutes`,
      as: "nastavnik",
    },
  },
  "student.working-criteria.get": {
    request: { path: `/api/v1/student/works/${IDS.document}/working-criteria`, as: "student" },
  },
  "work.studio-assessments.get": {
    request: { path: `/api/v1/works/${IDS.document}/studio-assessments`, as: "nastavnik" },
  },
  "work.studio-assessments.post": {
    request: {
      path: `/api/v1/works/${IDS.document}/studio-assessments`,
      as: "nastavnik",
      method: "POST",
      headers: ORIGIN,
      body: { op: "open", kind: "rubric", nodeId: "odlomak-1", topic: "Jasnoća argumenta" },
    },
  },
  "work.studio-exchange.get": {
    request: { path: `/api/v1/works/${IDS.document}/studio-exchange/portfolio`, as: "nastavnik" },
  },
  "work.studio-exchange.post": {
    request: {
      path: `/api/v1/works/${IDS.document}/studio-exchange/portfolio`,
      as: "student",
      method: "POST",
      headers: ORIGIN,
      body: {
        lane: "portfolio",
        op: "create",
        period: "Jesen",
        skill: "method",
        text: "Primjer osvrta.",
      },
    },
  },
  "teacher.studio.get": {
    request: { path: `/api/v1/teacher/works/${IDS.document}/studio`, as: "nastavnik" },
  },
  "teacher.studio.put": {
    request: {
      path: `/api/v1/teacher/works/${IDS.document}/studio`,
      as: "nastavnik",
      method: "PUT",
      headers: ORIGIN,
      body: { revision: 0, state: "{}", scope: fakeJournalScope(IDS.teacher) },
    },
  },
  // STUDIO-UGR-S7: the student's private notebook on her own work.
  "student.studio.get": {
    request: { path: `/api/v1/works/${IDS.document}/studio`, as: "student" },
  },
  "student.studio.put": {
    request: {
      path: `/api/v1/works/${IDS.document}/studio`,
      as: "student",
      method: "PUT",
      headers: ORIGIN,
      body: { revision: 0, state: "{}", scope: fakeJournalScope(IDS.student) },
    },
  },
  "teacher.private-notes.get": {
    request: { path: `/api/v1/teacher/works/${IDS.document}/private-notes`, as: "nastavnik" },
  },
  "teacher.private-notes.put": {
    request: {
      path: `/api/v1/teacher/works/${IDS.document}/private-notes`,
      as: "nastavnik",
      method: "PUT",
      headers: ORIGIN,
      body: { paragraphId: SUBMITTED_PARAGRAPH, text: "Bilješka uz odlomak." },
    },
  },
  "teacher.text-notes.get": {
    request: {
      path: `/api/v1/teacher/works/${IDS.document}/revisions/1/text-notes`,
      as: "nastavnik",
    },
  },
  "teacher.text-notes.post": {
    before: SUBMIT_STEPS,
    request: TEXT_NOTE_POST,
  },
  "teacher.text-note.patch": {
    before: [...SUBMIT_STEPS, TEXT_NOTE_POST],
    request: {
      path: `/api/v1/teacher/works/${IDS.document}/text-notes/${FIRST_TEXT_NOTE}`,
      as: "nastavnik",
      method: "PATCH",
      headers: ORIGIN,
      body: { rev: 1, state: "confirmed" },
    },
  },
  "teacher.text-note.delete": {
    before: [...SUBMIT_STEPS, TEXT_NOTE_POST],
    request: {
      path: `/api/v1/teacher/works/${IDS.document}/text-notes/${FIRST_TEXT_NOTE}`,
      as: "nastavnik",
      method: "DELETE",
      headers: ORIGIN,
    },
  },
  "student.text-notes.get": {
    request: {
      path: `/api/v1/student/works/${IDS.document}/revisions/1/text-notes`,
      as: "student",
    },
  },
  // SRV-PREDANO-4: the mentor's closing review, published once the work is submitted.
  "teacher.work-conclusion.get": {
    request: { path: `/api/v1/teacher/works/${IDS.document}/conclusion`, as: "nastavnik" },
  },
  "teacher.work-conclusion.put": {
    request: {
      path: `/api/v1/teacher/works/${IDS.document}/conclusion`,
      as: "nastavnik",
      method: "PUT",
      headers: ORIGIN,
      body: { text: "Osvrt recenzenta." },
    },
  },
  "teacher.work-conclusion-for-submission.put": {
    before: SUBMIT_STEPS,
    prepare: pinPortableSubmission,
    request: {
      path: `/api/v1/teacher/works/${IDS.document}/conclusion/submission`,
      as: "nastavnik",
      method: "PUT",
      headers: ORIGIN,
      body: { expectedSubmissionId: PORTABLE_SUBMISSION, text: "Osvrt recenzenta." },
    },
  },
  "teacher.work-conclusion-publish.post": {
    before: [
      ...SUBMIT_STEPS,
      {
        path: `/api/v1/teacher/works/${IDS.document}/conclusion`,
        as: "nastavnik",
        method: "PUT",
        headers: ORIGIN,
        body: { text: "Osvrt recenzenta." },
      },
    ],
    request: {
      path: `/api/v1/teacher/works/${IDS.document}/conclusion/publish`,
      as: "nastavnik",
      method: "POST",
      headers: ORIGIN,
    },
  },
  "teacher.work-conclusion-publish-for-submission.post": {
    before: [
      ...SUBMIT_STEPS,
      {
        path: `/api/v1/teacher/works/${IDS.document}/conclusion`,
        as: "nastavnik",
        method: "PUT",
        headers: ORIGIN,
        body: { text: "Osvrt recenzenta." },
      },
    ],
    prepare: pinPortableSubmission,
    request: {
      path: `/api/v1/teacher/works/${IDS.document}/conclusion/publish/submission`,
      as: "nastavnik",
      method: "POST",
      headers: ORIGIN,
      body: { expectedSubmissionId: PORTABLE_SUBMISSION },
    },
  },
  "student.work-conclusion.get": {
    before: [
      ...SUBMIT_STEPS,
      {
        path: `/api/v1/teacher/works/${IDS.document}/conclusion`,
        as: "nastavnik",
        method: "PUT",
        headers: ORIGIN,
        body: { text: "Osvrt recenzenta." },
      },
      {
        path: `/api/v1/teacher/works/${IDS.document}/conclusion/publish`,
        as: "nastavnik",
        method: "POST",
        headers: ORIGIN,
      },
    ],
    request: { path: `/api/v1/works/${IDS.document}/conclusion`, as: "student" },
  },
  // SRV-PREDANO-6: the locked draft, the idempotent package and the export of the published fields.
  "teacher.work-conclusion-draft.get": {
    request: { path: `/api/v1/teacher/works/${IDS.document}/conclusion/draft`, as: "nastavnik" },
  },
  "teacher.work-conclusion-draft.put": {
    request: {
      path: `/api/v1/teacher/works/${IDS.document}/conclusion/draft`,
      as: "nastavnik",
      method: "PUT",
      headers: ORIGIN,
      body: { text: "Osvrt recenzenta.", rev: null },
    },
  },
  "teacher.work-conclusion-packages.post": {
    before: [
      ...SUBMIT_STEPS,
      {
        path: `/api/v1/teacher/works/${IDS.document}/conclusion/draft`,
        as: "nastavnik",
        method: "PUT",
        headers: ORIGIN,
        body: { text: "Osvrt recenzenta.", rev: null },
      },
    ],
    request: {
      path: `/api/v1/teacher/works/${IDS.document}/conclusion/packages`,
      as: "nastavnik",
      method: "POST",
      headers: ORIGIN,
      body: { rev: 1 },
    },
  },
  "teacher.work-conclusion-export.get": {
    before: [
      ...SUBMIT_STEPS,
      {
        path: `/api/v1/teacher/works/${IDS.document}/conclusion`,
        as: "nastavnik",
        method: "PUT",
        headers: ORIGIN,
        body: { text: "Osvrt recenzenta." },
      },
      {
        path: `/api/v1/teacher/works/${IDS.document}/conclusion/publish`,
        as: "nastavnik",
        method: "POST",
        headers: ORIGIN,
      },
    ],
    request: { path: `/api/v1/teacher/works/${IDS.document}/conclusion/export`, as: "nastavnik" },
  },
  "student.work-conclusion-export.get": {
    before: [
      ...SUBMIT_STEPS,
      {
        path: `/api/v1/teacher/works/${IDS.document}/conclusion`,
        as: "nastavnik",
        method: "PUT",
        headers: ORIGIN,
        body: { text: "Osvrt recenzenta." },
      },
      {
        path: `/api/v1/teacher/works/${IDS.document}/conclusion/publish`,
        as: "nastavnik",
        method: "POST",
        headers: ORIGIN,
      },
    ],
    request: { path: `/api/v1/works/${IDS.document}/conclusion/export`, as: "student" },
  },
  "teacher.work-rubric.get": {
    request: { path: `/api/v1/teacher/works/${IDS.document}/rubric`, as: "nastavnik" },
  },
  "teacher.work-rubric-mark.put": {
    request: {
      path: `/api/v1/teacher/works/${IDS.document}/rubric/sources`,
      as: "nastavnik",
      method: "PUT",
      headers: ORIGIN,
      body: { level: 1, note: "Napomena." },
    },
  },
  "teacher.work-rubric-mark-for-submission.put": {
    before: SUBMIT_STEPS,
    prepare: pinPortableSubmission,
    request: {
      path: `/api/v1/teacher/works/${IDS.document}/rubric/sources/submission`,
      as: "nastavnik",
      method: "PUT",
      headers: ORIGIN,
      body: { level: 1, note: "Napomena.", expectedSubmissionId: PORTABLE_SUBMISSION },
    },
  },
  "teacher.work-rubric-mark-for-draft.put": {
    request: {
      path: `/api/v1/teacher/works/${IDS.document}/rubric/sources/draft`,
      as: "nastavnik",
      method: "PUT",
      headers: ORIGIN,
      body: { level: 1, note: "Napomena." },
    },
  },
  "teacher.change-criteria.get": {
    before: [commit("izmisljena-transakcija-1", 0)],
    prepare: secondVersion,
    request: {
      path: `/api/v1/teacher/works/${IDS.document}/change-criteria?fromRevision=1&toRevision=2`,
      as: "nastavnik",
    },
  },
  "teacher.change-criterion.put": {
    before: [commit("izmisljena-transakcija-1", 0)],
    prepare: secondVersion,
    request: {
      path: `/api/v1/teacher/works/${IDS.document}/change-criteria`,
      as: "nastavnik",
      method: "PUT",
      headers: ORIGIN,
      body: { fromRevision: 1, toRevision: 2, blockId: "blok-1", criterionId: "sources" },
    },
  },
  "teacher.work-rubric-aids.get": {
    request: { path: `/api/v1/teacher/works/${IDS.document}/rubric-aids`, as: "nastavnik" },
  },
  "teacher.work-rubric-passages.put": {
    request: {
      path: `/api/v1/teacher/works/${IDS.document}/rubric/sources/passages`,
      as: "nastavnik",
      method: "PUT",
      headers: ORIGIN,
      body: { passages: ["blok-1", "blok-2"] },
    },
  },
  "teacher.work-rubric-passages-for-submission.put": {
    before: SUBMIT_STEPS,
    prepare: pinPortableSubmission,
    request: {
      path: `/api/v1/teacher/works/${IDS.document}/rubric/sources/passages/submission`,
      as: "nastavnik",
      method: "PUT",
      headers: ORIGIN,
      body: { expectedSubmissionId: PORTABLE_SUBMISSION, passages: ["blok-1", "blok-2"] },
    },
  },
  "teacher.work-rubric-passages-for-version.put": {
    before: SUBMIT_STEPS,
    prepare: pinPortableSubmission,
    request: {
      path: `/api/v1/teacher/works/${IDS.document}/rubric/sources/passages/submission/version`,
      as: "nastavnik",
      method: "PUT",
      headers: ORIGIN,
      body: {
        expectedRubricVersion: 0,
        expectedSubmissionId: PORTABLE_SUBMISSION,
        passages: ["blok-1", "blok-2"],
      },
    },
  },
  "teacher.work-rubric-examples.put": {
    request: {
      path: `/api/v1/teacher/works/${IDS.document}/rubric/sources/examples`,
      as: "nastavnik",
      method: "PUT",
      headers: ORIGIN,
      body: {
        examples: [
          {
            kind: "good",
            title: "Izmišljeni navod",
            text: "Izmišljeni odlomak.",
            why: "Izmišljeno obrazloženje.",
          },
        ],
      },
    },
  },
  "teacher.work-rubric-examples-for-submission.put": {
    before: SUBMIT_STEPS,
    prepare: pinPortableSubmission,
    request: {
      path: `/api/v1/teacher/works/${IDS.document}/rubric/sources/examples/submission`,
      as: "nastavnik",
      method: "PUT",
      headers: ORIGIN,
      body: {
        expectedSubmissionId: PORTABLE_SUBMISSION,
        examples: [
          {
            kind: "good",
            title: "Izmišljeni navod",
            text: "Izmišljeni odlomak.",
            why: "Izmišljeno obrazloženje.",
          },
        ],
      },
    },
  },
  "teacher.exercise-rubric-publication.put": {
    prepare(state) {
      state.assignments.find((assignment) => assignment.id === IDS.assignment)!.content.isPractice =
        true;
    },
    request: {
      path: `/api/v1/teacher/works/${IDS.document}/rubric-publication`,
      as: "nastavnik",
      method: "PUT",
      headers: ORIGIN,
      body: { rubricVersion: 0, selectedLevels: [], feedback: "Povratna informacija." },
    },
  },
  "teacher.exercise-rubric-definition.get": {
    prepare(state) {
      state.assignments.find((assignment) => assignment.id === IDS.assignment)!.content.isPractice =
        true;
    },
    request: {
      path: `/api/v1/teacher/works/${IDS.document}/rubric-publication/definition`,
      as: "nastavnik",
    },
  },
  "student.exercise-rubric-publication.get": {
    prepare(state) {
      state.assignments.find((assignment) => assignment.id === IDS.assignment)!.content.isPractice =
        true;
    },
    request: { path: `/api/v1/works/${IDS.document}/rubric-publication`, as: "student" },
  },
  "teacher.assessment-publication.post": {
    prepare(state) {
      state.works.find((work) => work.documentId === IDS.document)!.state = "submitted";
    },
    request: {
      path: `/api/v1/teacher/works/${IDS.document}/assessment-publication`,
      as: "nastavnik",
      method: "POST",
      headers: ORIGIN,
      body: {
        rubricVersion: 0,
        selectedLevels: [{ criterionId: "sources", level: 1 }],
        feedback: "Obrazloženje.",
      },
    },
  },
  "teacher.assessment-publications.post": {
    prepare(state) {
      state.works.find((work) => work.documentId === IDS.document)!.state = "submitted";
    },
    request: {
      path: `/api/v1/teacher/assignments/${IDS.assignment}/assessment-publications`,
      as: "nastavnik",
      method: "POST",
      headers: ORIGIN,
      body: {
        rubricVersion: 0,
        works: [{ documentId: IDS.document, feedback: "Obrazloženje." }],
      },
    },
  },
  "student.assessment-publication.get": {
    request: { path: `/api/v1/works/${IDS.document}/assessment-publication`, as: "student" },
  },
  // NF-N-PRIGOVOR-SRV: the student objects to the latest publication (seeded now, so the period
  // lasts); the teacher lists and answers; the teacher is told; the administrator reads the trail.
  "student.assessment-objections.get": {
    prepare: (state) =>
      seedAssessmentPublication(
        state,
        IDS.document,
        OBJECTED_PUBLICATION,
        new Date().toISOString(),
      ),
    request: {
      path: `/api/v1/works/${IDS.document}/assessment-objections`,
      as: "student",
      method: "GET",
    },
  },
  "student.assessment-objection.post": {
    prepare: (state) =>
      seedAssessmentPublication(
        state,
        IDS.document,
        OBJECTED_PUBLICATION,
        new Date().toISOString(),
      ),
    request: {
      path: `/api/v1/works/${IDS.document}/assessment-objections`,
      as: "student",
      method: "POST",
      headers: ORIGIN,
      body: {
        publicationId: OBJECTED_PUBLICATION,
        text: "Prigovor.",
        criterionId: "sources",
      },
    },
  },
  "teacher.assessment-objections.get": {
    prepare(state) {
      seedAssessmentPublication(
        state,
        IDS.document,
        OBJECTED_PUBLICATION,
        new Date().toISOString(),
      );
      seedAssessmentObjection(state, IDS.document, OBJECTION);
    },
    request: {
      path: `/api/v1/teacher/assignments/${IDS.assignment}/assessment-objections`,
      as: "nastavnik",
    },
  },
  "teacher.assessment-objection-answer.post": {
    prepare(state) {
      seedAssessmentPublication(
        state,
        IDS.document,
        OBJECTED_PUBLICATION,
        new Date().toISOString(),
      );
      seedAssessmentObjection(state, IDS.document, OBJECTION);
    },
    request: {
      path: `/api/v1/teacher/assignments/${IDS.assignment}/assessment-objections/${OBJECTION}/answer`,
      as: "nastavnik",
      method: "POST",
      headers: ORIGIN,
      body: { outcome: "answered", text: "Odgovor." },
    },
  },
  "notifications.assessment-objections.list.get": {
    prepare(state) {
      seedAssessmentPublication(
        state,
        IDS.document,
        OBJECTED_PUBLICATION,
        new Date().toISOString(),
      );
      seedAssessmentObjection(state, IDS.document, OBJECTION);
    },
    request: { path: "/api/v1/notifications/assessment-objections", as: "nastavnik" },
  },
  "institution.assessment-objection-trail.get": {
    prepare(state) {
      seedAssessmentPublication(
        state,
        IDS.document,
        OBJECTED_PUBLICATION,
        new Date().toISOString(),
      );
      seedAssessmentObjection(state, IDS.document, OBJECTION);
    },
    request: { path: "/api/v1/institution/assessment-objection-trail", as: "administrator" },
  },
  "teacher.work-grade.get": {
    request: { path: `/api/v1/teacher/works/${IDS.document}/grade`, as: "nastavnik" },
  },
  "teacher.course-work-grades.get": {
    before: [...SUBMIT_STEPS, GRADE_WORK],
    request: { path: `/api/v1/teacher/courses/${IDS.course}/work-grades`, as: "nastavnik" },
  },
  "teacher.work-grade.put": {
    prepare(state) {
      state.works.find((work) => work.documentId === IDS.document)!.state = "submitted";
    },
    request: {
      path: `/api/v1/teacher/works/${IDS.document}/grade`,
      as: "nastavnik",
      method: "PUT",
      headers: ORIGIN,
      body: { grade: "4", reason: null, publish: false, points: { value: 17.5, max: 20 } },
    },
  },
  "student.work-grade.get": {
    request: { path: `/api/v1/works/${IDS.document}/grade`, as: "student" },
  },
  "teacher.mentorship.get": {
    request: { path: `/api/v1/teacher/mentorships/${IDS.mentorship}`, as: "nastavnik" },
  },
  "teacher.mentorships.get": { request: { path: "/api/v1/teacher/mentorships", as: "nastavnik" } },
  "teacher.submissions.get": {
    before: SUBMIT_STEPS,
    request: { path: `/api/v1/teacher/assignments/${IDS.assignment}/submissions`, as: "nastavnik" },
  },
  "teacher.submissions-third.get": {
    before: SUBMIT_STEPS,
    request: {
      path: `/api/v1/teacher/assignments/${IDS.assignment}/submissions-v3`,
      as: "nastavnik",
    },
  },
  "teacher.submission-detail.get": {
    before: SUBMIT_STEPS,
    request: {
      path: `/api/v1/teacher/assignments/${IDS.assignment}/submissions/${IDS.student}`,
      as: "nastavnik",
    },
  },
  "teacher.submission-detail-second.get": {
    before: SUBMIT_STEPS,
    request: {
      path: `/api/v1/teacher/assignments/${IDS.assignment}/submissions/${IDS.student}/detail-v2`,
      as: "nastavnik",
    },
  },
  "teacher.receipt-pdf.get": {
    before: SUBMIT_STEPS,
    request: {
      path: `/api/v1/teacher/assignments/${IDS.assignment}/submissions/${IDS.student}/pdf`,
      as: "nastavnik",
    },
  },
  "teacher.course-students.get": {
    request: { path: `/api/v1/teacher/courses/${IDS.course}/students`, as: "nastavnik" },
  },
  "teacher.assignment-overview.get": {
    before: SUBMIT_STEPS,
    request: { path: `/api/v1/teacher/assignments/${IDS.assignment}/overview`, as: "nastavnik" },
  },
  "teacher.assignment-overview-second.get": {
    before: SUBMIT_STEPS,
    request: { path: `/api/v1/teacher/assignments/${IDS.assignment}/overview-v2`, as: "nastavnik" },
  },
  "teacher.assignment-follow-up.get": {
    request: { path: `/api/v1/teacher/assignments/${IDS.assignment}/follow-up`, as: "nastavnik" },
  },
  "teacher.assignment-follow-up-second.get": {
    request: {
      path: `/api/v1/teacher/assignments/${IDS.assignment}/follow-up-v2`,
      as: "nastavnik",
    },
  },
  "teacher.submission-receipt.get": {
    before: SUBMIT_STEPS,
    request: {
      path: `/api/v1/teacher/assignments/${IDS.assignment}/students/${IDS.student}/submission`,
      as: "nastavnik",
    },
  },
  "teacher.submission-receipt-second.get": {
    before: SUBMIT_STEPS,
    request: {
      path: `/api/v1/teacher/assignments/${IDS.assignment}/students/${IDS.student}/submission-v2`,
      as: "nastavnik",
    },
  },
  "teacher.submission-confirmation-code.get": {
    before: SUBMIT_STEPS,
    request: {
      path: `/api/v1/teacher/assignments/${IDS.assignment}/students/${IDS.student}/submission/confirmation-code`,
      as: "nastavnik",
    },
  },
  "student.work-trash.post": {
    request: { path: `/api/v1/student/works/${IDS.document}/trash`, as: "student", body: {} },
  },
  "student.work-restore.post": {
    prepare: (state) => {
      seedTrashedDraft(state, IDS.student, {
        documentId: IDS.document,
        trashedAt: "2026-12-10T09:00:00.000Z",
        purgeAfter: "9999-01-01T00:00:00.000Z",
      });
    },
    request: { path: `/api/v1/student/works/${IDS.document}/restore`, as: "student", body: {} },
  },
  "student.trash.get": {
    prepare: (state) => {
      seedTrashedDraft(state, IDS.student, {
        documentId: IDS.document,
        trashedAt: "2026-12-10T09:00:00.000Z",
        purgeAfter: "9999-01-01T00:00:00.000Z",
      });
    },
    request: { path: "/api/v1/student/trash", as: "student" },
  },
  "student.work-deletion-request.post": {
    before: SUBMIT_STEPS,
    request: {
      path: `/api/v1/student/works/${IDS.document}/deletion-requests`,
      as: "student",
      body: { reason: "Testni razlog." },
    },
  },
  "student.deletion-requests.get": {
    prepare: seedPendingDeletion,
    request: { path: "/api/v1/student/deletion-requests", as: "student" },
  },
  "institution.deletion-requests.get": {
    prepare: seedPendingDeletion,
    request: { path: "/api/v1/institution/deletion-requests", as: "administrator" },
  },
  "institution.deletion-request-approve.post": {
    prepare: seedPendingDeletion,
    request: {
      path: `/api/v1/institution/deletion-requests/${DELETION_REQUEST_ID}/approve`,
      as: "administrator",
      body: {},
    },
  },
  "institution.deletion-request-reject.post": {
    prepare: seedPendingDeletion,
    request: {
      path: `/api/v1/institution/deletion-requests/${DELETION_REQUEST_ID}/reject`,
      as: "administrator",
      body: {},
    },
  },
  "institution.legal-holds.get": {
    request: { path: "/api/v1/institution/legal-holds", as: "administrator" },
  },
  "institution.legal-holds.post": {
    request: {
      path: "/api/v1/institution/legal-holds",
      as: "administrator",
      body: {
        subjectType: "assignment",
        subjectId: IDS.assignment,
        caseReference: "IZMISLJENI-SLUCAJ-2026-01",
      },
    },
  },
  // ARH-D3: the administrator reads and proposes; the operator reads and decides open proposals.
  "institution.legal-addendum.get": {
    request: { path: "/api/v1/institution/legal-addendum", as: "administrator" },
  },
  "institution.legal-addendum.post": {
    request: {
      path: "/api/v1/institution/legal-addendum",
      as: "administrator",
      body: {
        language: "hr",
        content: "Izmišljeni dodatak uvjetima korištenja.",
        effectiveAt: "2027-01-01T00:00:00.000Z",
      },
    },
  },
  "institution.legal-addendum-proposals.get": {
    prepare: (state) => {
      state.legalAddenda.push({
        id: "1",
        language: "en",
        version: 1,
        contentSha256: "0".repeat(64),
        effectiveAt: "2027-01-01T00:00:00.000Z",
        proposedAt: "2026-12-20T08:00:00.000Z",
        status: "proposed",
        decidedByKind: null,
        decidedAt: null,
        inForceAt: null,
        content: "An invented addendum to the terms.",
        proposedBy: "administrator",
      });
    },
    request: { path: "/api/v1/institution/legal-addendum/proposals", as: "operater" },
  },
  "institution.legal-addendum-decision.post": {
    prepare: (state) => {
      state.legalAddenda.push({
        id: "1",
        language: "en",
        version: 1,
        contentSha256: "0".repeat(64),
        effectiveAt: "2027-01-01T00:00:00.000Z",
        proposedAt: "2026-12-20T08:00:00.000Z",
        status: "proposed",
        decidedByKind: null,
        decidedAt: null,
        inForceAt: null,
        content: "An invented addendum to the terms.",
        proposedBy: "administrator",
      });
    },
    request: {
      path: "/api/v1/institution/legal-addendum/1/decision",
      as: "operater",
      body: { approve: true },
    },
  },
  "institution.student-data-exports.get": {
    request: { path: "/api/v1/institution/student-data-exports", as: "bez-uloge" },
  },
  "institution.student-data-export-students.get": {
    request: { path: "/api/v1/institution/student-data-export-students", as: "bez-uloge" },
  },
  "institution.student-data-exports.post": {
    request: {
      path: "/api/v1/institution/student-data-exports",
      as: "bez-uloge",
      body: {
        studentId: IDS.student,
        identityCheckedBy: "identity_card",
        note: "IZMISLJENA-PROVJERA-2026-01",
      },
    },
  },
  "student.data-exports.post": {
    request: { path: "/api/v1/student/data-exports", as: "student", body: {} },
  },
  // POST-SRV-MOJI-PODACI: any role asks for its own data; a ready link downloads it once.
  "profile.my-data-exports.post": {
    request: { path: "/api/v1/profile/my-data-exports", as: "nastavnik", body: {} },
  },
  "profile.my-data-export.get": {
    prepare: (state) => {
      state.myDataExports.push({
        exportId: EXPORT_ID,
        userId: IDS.student,
        state: "ready",
        requestedAt: "2026-11-21T09:15:00.000Z",
        expiresAt: "2999-01-01T00:00:00.000Z",
        tokenHash: myDataExportTokenHashOf(EXPORT_LINK),
      });
    },
    request: { path: `/api/v1/profile/my-data-export/${EXPORT_LINK}` },
  },
  "institution.student-data-exports-approve.post": {
    // A request the clerk made: the administrator, who did not request it, approves.
    prepare: (state) => {
      state.studentDataExports.push({
        exportId: EXPORT_ID,
        studentId: IDS.student,
        requestedBy: IDS.noRole,
        state: "requested",
        requestedAt: "2026-11-21T09:15:00.000Z",
        expiresAt: null,
        tokenHash: null,
      });
    },
    request: {
      path: `/api/v1/institution/student-data-exports/${EXPORT_ID}/approve`,
      as: "administrator",
      body: { reference: "IZMISLJENI-POSAO-2026-01" },
    },
  },
  "student.data-export.get": {
    // A ready export whose link is the token below; the fake has no worker.
    prepare: (state) => {
      state.studentDataExports.push({
        exportId: EXPORT_ID,
        studentId: IDS.student,
        requestedBy: IDS.noRole,
        state: "ready",
        requestedAt: "2026-11-21T09:15:00.000Z",
        expiresAt: "2999-01-01T00:00:00.000Z",
        tokenHash: studentDataExportTokenHashOf(EXPORT_LINK),
      });
    },
    request: { path: `/api/v1/student/data-export/${EXPORT_LINK}` },
  },
  "institution.withheld-items.get": {
    prepare: (state) => {
      state.legalHolds.push({
        holdId: "00000000-0000-4000-8000-0000000000b1",
        subjectType: "assignment",
        subjectId: IDS.assignment,
        caseReference: "IZMISLJENI-SLUCAJ-2026-01",
        placedBy: "00000000-0000-4000-8000-0000000000a2",
        placedAt: "2026-11-20T08:00:00.000Z",
        releasedBy: null,
        releasedAt: null,
      });
    },
    request: {
      path: "/api/v1/institution/legal-holds/00000000-0000-4000-8000-0000000000b1/withheld-items",
      as: "administrator",
    },
  },
  "institution.withheld-items.post": {
    prepare: (state) => {
      state.legalHolds.push({
        holdId: "00000000-0000-4000-8000-0000000000b1",
        subjectType: "assignment",
        subjectId: IDS.assignment,
        caseReference: "IZMISLJENI-SLUCAJ-2026-01",
        placedBy: "00000000-0000-4000-8000-0000000000a2",
        placedAt: "2026-11-20T08:00:00.000Z",
        releasedBy: null,
        releasedAt: null,
      });
    },
    request: {
      path: "/api/v1/institution/legal-holds/00000000-0000-4000-8000-0000000000b1/withheld-items",
      as: "administrator",
      body: { itemType: "private_note", basis: "student_privacy", itemDate: "2026-11-20" },
    },
  },
  "institution.legal-hold-release.post": {
    // A hold another administrator placed: the one who placed it may not release it.
    prepare: (state) => {
      state.legalHolds.push({
        holdId: "00000000-0000-4000-8000-0000000000b1",
        subjectType: "assignment",
        subjectId: IDS.assignment,
        caseReference: "IZMISLJENI-SLUCAJ-2026-01",
        placedBy: "00000000-0000-4000-8000-0000000000a2",
        placedAt: "2026-11-20T08:00:00.000Z",
        releasedBy: null,
        releasedAt: null,
      });
    },
    request: {
      path: "/api/v1/institution/legal-holds/00000000-0000-4000-8000-0000000000b1/release",
      as: "administrator",
      body: { reason: "Razlog: slučaj je zaključen." },
    },
  },
  "teacher.declaration.get": {
    before: SUBMIT_STEPS,
    request: {
      path: `/api/v1/teacher/assignments/${IDS.assignment}/students/${IDS.student}/declaration`,
      as: "nastavnik",
    },
  },
  // F4-PRE-R06-SRV: the same read checked against the declaration-v2 body.
  "teacher.declaration-second.get": {
    before: SUBMIT_STEPS,
    request: {
      path: `/api/v1/teacher/assignments/${IDS.assignment}/students/${IDS.student}/declaration-v2`,
      as: "nastavnik",
    },
  },
  "teacher.declaration-third.get": {
    before: SUBMIT_STEPS,
    request: {
      path: `/api/v1/teacher/assignments/${IDS.assignment}/students/${IDS.student}/declaration-v3`,
      as: "nastavnik",
    },
  },
  "teacher.declaration-fourth.get": {
    before: SUBMIT_STEPS,
    request: {
      path: `/api/v1/teacher/assignments/${IDS.assignment}/students/${IDS.student}/declaration-v4`,
      as: "nastavnik",
    },
  },
  // F4-NAS-R04-SRV: the fake stores no conversation, so nothing is attached.
  "teacher.declaration-conversation.get": {
    before: SUBMIT_STEPS,
    request: {
      path: `/api/v1/teacher/assignments/${IDS.assignment}/students/${IDS.student}/declaration/conversations/00000000-0000-4000-8000-0000000000c1`,
      as: "nastavnik",
    },
    refused: "not_found",
  },
  "teacher.submission-notes.get": {
    before: [NOTE],
    request: {
      path: `/api/v1/teacher/assignments/${IDS.assignment}/students/${IDS.student}/submission-notes`,
      as: "nastavnik",
    },
  },
  "teacher.mentorship-requests.get": {
    request: { path: "/api/v1/teacher/mentorship-requests", as: "nastavnik" },
  },
  "teacher.mentorship-request-decision.post": {
    request: {
      path: "/api/v1/teacher/mentorship-requests/decision",
      as: "nastavnik",
      body: { requestId: IDS.mentorship, decision: "approve" },
    },
  },
  "student.deadline-history.get": {
    request: {
      path: `/api/v1/student/assignments/${IDS.assignment}/deadline-extensions`,
      as: "student",
      method: "GET",
    },
  },
  "teacher.deadline-extensions.get": {
    request: {
      path: `/api/v1/teacher/assignments/${IDS.assignment}/deadline-extensions`,
      as: "nastavnik",
      method: "GET",
    },
  },
  "teacher.deadline-extension.post": {
    request: {
      path: `/api/v1/teacher/assignments/${IDS.assignment}/deadline-extensions`,
      as: "nastavnik",
      body: { scope: "all", dueAt: "2030-01-01T12:00:00.000Z", reasonId: "all" },
    },
  },
  "teacher.late-exceptions.get": {
    request: {
      path: `/api/v1/teacher/assignments/${IDS.assignment}/late-submission-exceptions`,
      as: "nastavnik",
      method: "GET",
    },
  },
  "teacher.late-exception.post": {
    request: {
      path: `/api/v1/teacher/assignments/${IDS.assignment}/late-submission-exceptions`,
      as: "nastavnik",
      body: { studentId: IDS.student, untilAt: "2030-01-01T12:00:00.000Z", reasonId: "agreement" },
    },
  },
  "student.late-exceptions.get": {
    request: {
      path: `/api/v1/student/assignments/${IDS.assignment}/late-submission-exceptions`,
      as: "student",
      method: "GET",
    },
  },
  // NF-S-PRODULJ-SRV: the student asks and withdraws; the teacher lists and decides.
  "student.deadline-request.post": {
    request: {
      path: `/api/v1/student/assignments/${IDS.assignment}/deadline-requests`,
      as: "student",
      body: {
        kind: "extension",
        proposedAt: "2030-01-01T12:00:00.000Z",
        reason: "Razlog.",
      },
    },
  },
  "student.deadline-requests.get": {
    request: {
      path: `/api/v1/student/assignments/${IDS.assignment}/deadline-requests`,
      as: "student",
      method: "GET",
    },
  },
  "student.deadline-request.delete": {
    prepare: (state) => seedDeadlineRequest(state, PENDING_REQUEST),
    request: {
      path: `/api/v1/student/assignments/${IDS.assignment}/deadline-requests/${PENDING_REQUEST.id}`,
      as: "student",
      method: "DELETE",
    },
  },
  "teacher.deadline-requests.get": {
    request: {
      path: `/api/v1/teacher/assignments/${IDS.assignment}/deadline-requests`,
      as: "nastavnik",
      method: "GET",
    },
  },
  "teacher.deadline-request-decision.post": {
    prepare: (state) => seedDeadlineRequest(state, PENDING_REQUEST),
    request: {
      path: `/api/v1/teacher/assignments/${IDS.assignment}/deadline-requests/${PENDING_REQUEST.id}/decision`,
      as: "nastavnik",
      body: { decision: "approve", reasonId: "justified" },
    },
  },
  // STU-PRODUZENJE-ZAHTJEV: the student asks for a longer deadline with a reason of N-13 while
  // the deadline lasts (lengthened here so the scenario does not age); the teacher lists and decides.
  "student.extension-request.post": {
    prepare: (state) =>
      state.deadlineExtensions.push({
        assignmentId: IDS.assignment,
        id: "d2e00000-0000-4000-8000-0000000000e1",
        scope: "one",
        studentId: IDS.student,
        previousDueAt: "2027-01-31T22:59:00.000Z",
        dueAt: "2029-12-31T22:59:00.000Z",
        reasonId: "agreement",
        createdBy: IDS.teacher,
        createdAt: "2026-12-01T09:00:00.000Z",
      }),
    request: {
      path: `/api/v1/student/assignments/${IDS.assignment}/extension-requests`,
      as: "student",
      body: {
        reasonId: "technical",
        note: "Napomena.",
        proposedAt: "2030-01-01T12:00:00.000Z",
      },
    },
  },
  "student.extension-requests.get": {
    request: {
      path: `/api/v1/student/assignments/${IDS.assignment}/extension-requests`,
      as: "student",
      method: "GET",
    },
  },
  "student.extension-requests-second.get": {
    request: {
      path: `/api/v1/student/assignments/${IDS.assignment}/extension-requests-v2`,
      as: "student",
      method: "GET",
    },
  },
  "student.extension-request.delete": {
    prepare: (state) => seedDeadlineRequest(state, PENDING_REQUEST),
    request: {
      path: `/api/v1/student/assignments/${IDS.assignment}/extension-requests/${PENDING_REQUEST.id}`,
      as: "student",
      method: "DELETE",
    },
  },
  "teacher.extension-requests.get": {
    request: {
      path: `/api/v1/teacher/assignments/${IDS.assignment}/extension-requests`,
      as: "nastavnik",
      method: "GET",
    },
  },
  "teacher.extension-requests-second.get": {
    request: {
      path: `/api/v1/teacher/assignments/${IDS.assignment}/extension-requests-v2`,
      as: "nastavnik",
      method: "GET",
    },
  },
  "teacher.extension-request-decision.post": {
    prepare: (state) => seedDeadlineRequest(state, PENDING_REQUEST),
    request: {
      path: `/api/v1/teacher/assignments/${IDS.assignment}/extension-requests/${PENDING_REQUEST.id}/decision`,
      as: "nastavnik",
      body: { decision: "approve", reasonId: "justified" },
    },
  },
  // NF-N-SKUPNO-SRV: the teacher acts on several students or works of an assignment at once.
  "teacher.deadline-extension-some.post": {
    request: {
      path: `/api/v1/teacher/assignments/${IDS.assignment}/deadline-extensions/some`,
      as: "nastavnik",
      body: {
        scope: "some",
        requestKey: randomUUID(),
        studentIds: [IDS.student],
        dueAt: "2030-01-01T12:00:00.000Z",
        reasonId: "justified",
      },
    },
  },
  "teacher.assignment-submission-ids.post": {
    before: SUBMIT_STEPS,
    request: {
      path: `/api/v1/teacher/assignments/${IDS.assignment}/submission-ids`,
      as: "nastavnik",
      headers: ORIGIN,
      body: { documentIds: [IDS.document] },
    },
  },
  "teacher.returns-for-revision.post": {
    before: SUBMIT_STEPS,
    request: {
      path: `/api/v1/teacher/assignments/${IDS.assignment}/returns-for-revision`,
      as: "nastavnik",
      headers: ORIGIN,
      body: {
        requestKey: randomUUID(),
        documentIds: [IDS.document],
        comment: "Doradi uvod.",
        revisionDueAt: "2026-12-10T12:00:00Z",
      },
    },
  },
  "teacher.comments-publish.post": {
    before: [DRAFT_STEP],
    request: {
      path: `/api/v1/teacher/assignments/${IDS.assignment}/comments-publish`,
      as: "nastavnik",
      headers: ORIGIN,
      body: {
        requestKey: randomUUID(),
        documentIds: [IDS.document],
      },
    },
  },
  // SRV-1903: the student submits, then withdraws before the deadline.
  "student.submission-withdrawal.post": {
    before: [commit("izmisljena-transakcija-1", 0), SUBMIT],
    request: {
      path: `/api/v1/student/assignments/${IDS.assignment}/submission/withdrawal`,
      as: "student",
      method: "POST",
      headers: ORIGIN,
    },
  },
  "student.submission-withdrawal.get": {
    request: {
      path: `/api/v1/student/assignments/${IDS.assignment}/submission/withdrawal`,
      as: "student",
      method: "GET",
    },
  },
  "student.submission-history.get": {
    request: {
      path: `/api/v1/student/assignments/${IDS.assignment}/submission/history`,
      as: "student",
      method: "GET",
    },
  },
  "teacher.submission-history.get": {
    request: {
      path: `/api/v1/teacher/assignments/${IDS.assignment}/students/${IDS.student}/submission-history`,
      as: "nastavnik",
      method: "GET",
    },
  },
  "teacher.submission-history-second.get": {
    request: {
      path: `/api/v1/teacher/assignments/${IDS.assignment}/students/${IDS.student}/submission-history-v2`,
      as: "nastavnik",
      method: "GET",
    },
  },
  "teacher.submission-history-third.get": {
    request: {
      path: `/api/v1/teacher/assignments/${IDS.assignment}/students/${IDS.student}/submission-history-v3`,
      as: "nastavnik",
      method: "GET",
    },
  },
  "teacher.declaration-required.get": {
    request: {
      path: `/api/v1/teacher/assignments/${IDS.assignment}/declaration-required`,
      as: "nastavnik",
      method: "GET",
    },
  },
  "teacher.declaration-required.put": {
    request: {
      path: `/api/v1/teacher/assignments/${IDS.assignment}/declaration-required`,
      as: "nastavnik",
      method: "PUT",
      body: { required: true },
    },
  },
  "teacher.assignment-profile-tools.get": {
    request: {
      path: `/api/v1/teacher/assignments/${IDS.assignment}/profile-tools`,
      as: "nastavnik",
      method: "GET",
    },
  },
  "teacher.assignment-profile-tools.put": {
    request: {
      path: `/api/v1/teacher/assignments/${IDS.assignment}/profile-tools`,
      as: "nastavnik",
      method: "PUT",
      body: { tools: ["chem", "formula"] },
    },
  },
  "student.accommodation.get": {
    request: {
      path: `/api/v1/student/assignments/${IDS.assignment}/accommodation`,
      as: "student",
      method: "GET",
    },
  },
  "student.accommodation.put": {
    request: {
      path: `/api/v1/student/assignments/${IDS.assignment}/accommodation`,
      as: "student",
      method: "PUT",
      body: { marked: true },
    },
  },
  "student.accommodation-kinds.put": {
    request: {
      path: `/api/v1/student/assignments/${IDS.assignment}/accommodation/kinds`,
      as: "student",
      method: "PUT",
      body: { kinds: ["dictation"] },
    },
  },
  "teacher.student-accommodation.get": {
    request: {
      path: `/api/v1/teacher/assignments/${IDS.assignment}/students/${IDS.student}/accommodation`,
      as: "nastavnik",
      method: "GET",
    },
  },
  "institution.assignment-late-submission.put": {
    request: {
      path: `/api/v1/institution/assignments/${IDS.assignment}/late-submission`,
      as: "nastavnik",
      method: "PUT",
      body: { lateSubmissionAllowed: false },
    },
  },
  "student.assignment-late-submission.get": {
    request: {
      path: `/api/v1/student/assignments/${IDS.assignment}/late-submission`,
      as: "student",
      method: "GET",
    },
  },
  "student.assignment-submission-reconstruction.get": {
    before: SUBMIT_STEPS,
    request: {
      path: `/api/v1/student/assignments/${IDS.assignment}/submission-reconstruction`,
      as: "student",
      method: "GET",
    },
  },
  "teacher.assignment-source-rule.put": {
    request: {
      path: `/api/v1/teacher/assignments/${IDS.assignment}/source-rule`,
      as: "nastavnik",
      method: "PUT",
      body: { allowedTypes: ["web", "book"], note: "Izmišljena napomena." },
    },
  },
  "teacher.assignment-source-rule.get": {
    request: {
      path: `/api/v1/teacher/assignments/${IDS.assignment}/source-rule`,
      as: "nastavnik",
      method: "GET",
    },
  },
  "student.assignment-source-rule.get": {
    request: {
      path: `/api/v1/student/assignments/${IDS.assignment}/source-rule`,
      as: "student",
      method: "GET",
    },
  },
  "teacher.assignment-late-rule.put": {
    request: {
      path: `/api/v1/teacher/assignments/${IDS.assignment}/late-rule`,
      as: "nastavnik",
      method: "PUT",
      body: { lateSubmissionAllowed: true, consequence: "Izmišljena posljedica." },
    },
  },
  "teacher.assignment-late-rule.get": {
    request: {
      path: `/api/v1/teacher/assignments/${IDS.assignment}/late-rule`,
      as: "nastavnik",
      method: "GET",
    },
  },
  "student.assignment-late-rule.get": {
    request: {
      path: `/api/v1/student/assignments/${IDS.assignment}/late-rule`,
      as: "student",
      method: "GET",
    },
  },
  "teacher.late-submissions.get": {
    request: {
      path: `/api/v1/teacher/assignments/${IDS.assignment}/students/${IDS.student}/late-submissions`,
      as: "nastavnik",
      method: "GET",
    },
  },
  "student.late-submissions.get": {
    request: {
      path: `/api/v1/student/assignments/${IDS.assignment}/late-submissions`,
      as: "student",
      method: "GET",
    },
  },
  "teacher.submission-contents.get": {
    request: {
      path: `/api/v1/teacher/assignments/${IDS.assignment}/students/${IDS.student}/submission-contents`,
      as: "nastavnik",
      method: "GET",
    },
  },
  "student.submission-contents.get": {
    request: {
      path: `/api/v1/student/assignments/${IDS.assignment}/submission-contents`,
      as: "student",
      method: "GET",
    },
  },
  // EF-14: the student submits, then writes what they revised.
  "teacher.submission-reflections.get": {
    request: {
      path: `/api/v1/teacher/assignments/${IDS.assignment}/students/${IDS.student}/submission-reflections`,
      as: "nastavnik",
      method: "GET",
    },
  },
  "student.submission-reflections.get": {
    request: {
      path: `/api/v1/student/assignments/${IDS.assignment}/submission-reflections`,
      as: "student",
      method: "GET",
    },
  },
  "student.submission-reflection.post": {
    before: SUBMIT_STEPS,
    prepare: pinPortableSubmission,
    request: {
      path: `/api/v1/student/assignments/${IDS.assignment}/submission-reflections`,
      as: "student",
      headers: ORIGIN,
      body: { submissionId: PORTABLE_SUBMISSION, text: "Preradio sam uvod.", threadIds: [] },
    },
  },
  "teacher.assignment-late-submission.get": {
    request: {
      path: `/api/v1/teacher/assignments/${IDS.assignment}/late-submission`,
      as: "nastavnik",
      method: "GET",
    },
  },
  "teacher.declaration-question.get": {
    request: {
      path: `/api/v1/teacher/assignments/${IDS.assignment}/declaration-question`,
      as: "nastavnik",
      method: "GET",
    },
  },
  "teacher.declaration-question.put": {
    request: {
      path: `/api/v1/teacher/assignments/${IDS.assignment}/declaration-question`,
      as: "nastavnik",
      method: "PUT",
      body: { question: "Koji ti je izvor najviše pomogao?" },
    },
  },
  "teacher.submission-withdrawal.get": {
    request: {
      path: `/api/v1/teacher/assignments/${IDS.assignment}/submission-withdrawal`,
      as: "nastavnik",
      method: "GET",
    },
  },
  "teacher.submission-withdrawal.post": {
    request: {
      path: `/api/v1/teacher/assignments/${IDS.assignment}/submission-withdrawal`,
      as: "nastavnik",
      body: { allowed: false },
    },
  },
  "teacher.assignment-copy.post": {
    request: {
      path: `/api/v1/teacher/assignments/${IDS.assignment}/copy`,
      as: "nastavnik",
      body: { requestKey: randomUUID(), courseId: IDS.course },
    },
  },
  "teacher.course-openings.post": {
    request: {
      path: "/api/v1/teacher/course-openings",
      as: "nastavnik",
      body: {
        name: "Otvoreni kolegij",
        academicYear: "2026/2027",
        aiPolicy: "prohibited",
      },
    },
  },
  "institution.admin-course-openings.get": {
    request: {
      path: "/api/v1/institution/admin/course-openings",
      as: "administrator",
      method: "GET",
    },
  },
  "institution.admin-course-opening-resolution.post": {
    prepare: (state) => {
      state.courses.push({
        ...state.courses.find((c) => c.id === IDS.emptyCourse)!,
        id: OPENED_COURSE,
        name: "Kolegij nastavnika",
        codes: [],
      });
      seedOpening(state, OPENED_COURSE, IDS.teacher, "2026-11-30T10:00:00.000Z");
    },
    request: {
      path: `/api/v1/institution/admin/course-openings/${OPENED_COURSE}/resolution`,
      as: "administrator",
      body: { resolution: "kept", targetCourseId: null },
    },
  },
  // ARH-D4: the administrator names another teacher of the institution the holder.
  "institution.admin-course-handover.post": {
    request: {
      path: `/api/v1/institution/admin/courses/${IDS.course}/handover`,
      as: "administrator",
      body: { holderId: IDS.teacher2, expectedHolderId: IDS.teacher },
    },
  },
  "institution.admin-course-units.get": {
    request: {
      path: "/api/v1/institution/admin/course-units",
      as: "administrator",
      query: "?academicYear=2026/2027",
    },
  },
  "institution.admin-ai-records.get": {
    request: { path: "/api/v1/institution/admin/ai-records", as: "administrator", method: "GET" },
  },
  "institution.admin-ai-record.put": {
    request: {
      path: "/api/v1/institution/admin/ai-records",
      as: "administrator",
      method: "PUT",
      body: { unitId: "primjer-ekonomski", expectedVersion: 0, ...EXAMPLE_AI_RECORD },
    },
  },
  "institution.admin-ai-record-check.post": {
    request: {
      path: "/api/v1/institution/admin/ai-records/check",
      as: "administrator",
      method: "POST",
      body: { unitId: "primjer-filozofski", version: 1 },
    },
  },
  "institution.admin-rhythm-units.get": {
    request: {
      path: "/api/v1/institution/admin/input-rhythm",
      as: "administrator",
      method: "GET",
    },
  },
  "institution.admin-rhythm-unit.put": {
    request: {
      path: "/api/v1/institution/admin/input-rhythm",
      as: "administrator",
      method: "PUT",
      body: { unitId: null, enabled: false },
    },
  },
  "institution.admin-course-unit.put": {
    request: {
      path: `/api/v1/institution/admin/courses/${IDS.course}/unit`,
      as: "administrator",
      method: "PUT",
      body: { unitId: null, runByUniversity: true },
    },
  },
  "institution.admin-year-opening-preview.post": {
    request: {
      path: "/api/v1/institution/admin/year-openings/preview",
      as: "administrator",
      body: { academicYear: "2027/2028" },
    },
  },
  "institution.admin-year-openings.post": {
    request: {
      path: "/api/v1/institution/admin/year-openings",
      as: "administrator",
      body: { academicYear: "2027/2028", sourceCourseIds: [IDS.course] },
    },
  },
  "teacher.course-assignments-copy.post": {
    request: {
      path: `/api/v1/teacher/courses/${IDS.course}/assignments-copy`,
      as: "nastavnik",
      body: {
        requestKey: randomUUID(),
        targetCourseId: IDS.emptyCourse,
        shiftDays: 364,
      },
    },
  },
  "teacher.merlin-roster.get": {
    request: {
      path: `/api/v1/teacher/assignments/${IDS.assignment}/merlin/roster`,
      as: "nastavnik",
      method: "GET",
    },
  },
  "teacher.merlin-roster-second.get": {
    request: {
      path: `/api/v1/teacher/assignments/${IDS.assignment}/merlin/roster-v2`,
      as: "nastavnik",
      method: "GET",
    },
  },
  "teacher.merlin-roster-csv.get": {
    request: {
      path: `/api/v1/teacher/assignments/${IDS.assignment}/merlin/csv`,
      as: "nastavnik",
      method: "GET",
    },
  },
  // NF-N-IZVOZ-SRV: the teacher exports the submission states of an assignment and of the course.
  "teacher.assignment-status-export.get": {
    request: {
      path: `/api/v1/teacher/assignments/${IDS.assignment}/status-export?format=csv`,
      as: "nastavnik",
      method: "GET",
    },
  },
  "teacher.course-status-export.get": {
    request: {
      path: `/api/v1/teacher/courses/${IDS.course}/status-export?format=xlsx`,
      as: "nastavnik",
      method: "GET",
    },
  },
  // SRV-1902: the teacher of the assignment asks for the link, then follows a far-future one.
  "teacher.submissions-bulk-link.post": {
    request: {
      path: `/api/v1/teacher/assignments/${IDS.assignment}/submissions-bulk-link`,
      as: "nastavnik",
      method: "POST",
      headers: ORIGIN,
      body: { format: "pdf" },
    },
  },
  "teacher.submissions-bulk.get": {
    request: {
      path: `/api/v1/teacher/assignments/${IDS.assignment}/submissions-bulk/docx?token=${bulkTokenFor(IDS.assignment, "docx", PACKAGE_EXPIRES)}`,
      as: "nastavnik",
    },
  },
  "teacher.merlin-packages.post": {
    request: {
      path: `/api/v1/teacher/assignments/${IDS.assignment}/merlin/packages`,
      as: "nastavnik",
      body: { requestKey: randomUUID() },
    },
  },
  "teacher.merlin-package.get": {
    request: {
      path: `/api/v1/teacher/assignments/${IDS.assignment}/merlin/packages/00000000-0000-4000-8000-0000000000b1`,
      as: "nastavnik",
      method: "GET",
    },
  },
  "teacher.merlin-package-download.get": {
    request: {
      path: `/api/v1/teacher/assignments/${IDS.assignment}/merlin/packages/00000000-0000-4000-8000-0000000000b1/download`,
      as: "nastavnik",
      method: "GET",
    },
  },
};

async function run(state: State, step: Step) {
  const session = step.as === undefined ? {} : await signIn(state, step.as);
  const raw = typeof step.body === "string";
  return send(state, step.path, {
    ...step,
    ...(raw ? { body: undefined, raw: step.body as string } : {}),
    method: step.method ?? (step.body === undefined ? ROUTE_TABLE[routeOf(step)].method : "POST"),
    headers: { ...session, ...step.headers },
  });
}

function routeOf(step: Step): RouteId {
  const found = (Object.keys(ROUTE_TABLE) as RouteId[]).find((id) => {
    const pattern = new RegExp("^" + ROUTE_TABLE[id].path.replace(/\{\w+\}/g, "[^/]+") + "$");
    return pattern.test(step.path);
  });
  return found ?? "platform.health.get";
}

const ROUTES = Object.keys(ROUTE_TABLE) as RouteId[];

describe("dev fake server covers the whole contract", () => {
  it("keeps an incomplete source with its mark and out of the v2 list", async () => {
    const state = createState();
    const saved = await run(state, SAVE_INCOMPLETE);
    expect(saved.status).toBe(200);
    expect(JSON.parse(saved.body)).toMatchObject({ missing: ["authors", "year", "publisher"] });
    const read = SCENARIOS["student.work-sources.get"].request;
    expect(JSON.parse((await run(state, read)).body)).toEqual({ sources: [] });
    expect((await run(state, SAVE_SOURCE)).status).toBe(404);
    const records: Step = { path: SOURCE_RECORDS, as: "student" };
    expect((await run(state, records)).body).toBe(`{"sources":[${saved.body}]}`);
    const complete = { ...SAVE_INCOMPLETE, body: { record: { ...WORK_SOURCE, doi: "10.1234/x" } } };
    expect((await run(state, complete)).status).toBe(200);
    expect(JSON.parse((await run(state, read)).body)).toMatchObject({
      sources: [{ id: WORK_SOURCE.id, doi: "10.1234/x", undated: false }],
    });
  });
  it("imports an incomplete source, exports it and shows it to the teacher", async () => {
    const state = createState();
    const { imported } = JSON.parse((await run(state, IMPORT_INCOMPLETE)).body);
    expect(imported).toMatchObject([
      {
        record: { type: "book", title: "Knjiga bez podataka", edition: "2. izdanje" },
        missing: ["authors", "year", "place", "publisher"],
      },
    ]);
    expect(JSON.parse((await run(state, IMPORT_INCOMPLETE)).body)).toEqual({
      imported: [],
      duplicates: [{ index: 0, of: imported[0].id, by: "title" }],
      rejected: [],
    });
    expect(JSON.parse((await run(state, IMPORT_ENTRIES)).body)).toMatchObject({
      imported: [],
      duplicates: [{ index: 0, of: imported[0].id, by: "title" }],
    });
    const file = await run(state, SCENARIOS["student.work-sources.export.get"].request);
    expect(JSON.parse(file.body)).toMatchObject({ count: 1 });
    const of = async (id: RouteId) =>
      JSON.parse((await run(state, SCENARIOS[id].request)).body).sources;
    expect(await of("teacher.source-guidance-records.get")).toEqual([
      { ...imported[0], proofCount: 0 },
    ]);
    expect(await of("teacher.source-guidance.get")).toEqual([]);
  });
  it("refuses a work source whose record lacks its fields, and stores nothing", async () => {
    const state = createState();
    const step = { ...SAVE_SOURCE, body: { record: { id: WORK_SOURCE.id } } };
    expect((await run(state, step)).status).toBe(422);
    const read = SCENARIOS["student.work-sources.get"].request;
    expect(JSON.parse((await run(state, read)).body)).toEqual({ sources: [] });
  });

  it("takes a note with the CR LF line breaks of a form and drops the proofs of a removed source", async () => {
    const state = createState();
    expect((await run(state, SAVE_SOURCE)).status).toBe(200);
    const note = Buffer.from(
      `--${BOUNDARY}\r\nContent-Disposition: form-data; name="note"\r\n\r\nprvi\r\ndrugi\r\n`,
    );
    const added = await run(state, { ...ADD_PROOF, raw: Buffer.concat([note, PROOF_FORM]) });
    expect(added.status).toBe(201);
    expect(JSON.parse(added.body)).toMatchObject({ page: "14", note: "prvi\ndrugi" });
    const remove: Step = {
      path: SAVE_SOURCE.path,
      as: "student",
      method: "DELETE",
      headers: ORIGIN,
    };
    expect((await run(state, remove)).status).toBe(204);
    expect(state.sourceProofs).toEqual([]);
    expect((await run(state, SAVE_SOURCE)).status).toBe(200);
    const read = await run(state, { path: PROOFS, as: "student" });
    expect(JSON.parse(read.body)).toEqual({ proofs: [] });
  });

  it("removes one proof of a source and keeps the source and its other proofs (C-40)", async () => {
    const state = createState();
    for (const step of [SAVE_SOURCE, ADD_PROOF, ADD_PROOF])
      expect((await run(state, step)).status).toBeLessThan(300);
    const first = `${PROOFS}/00000000-0000-4000-8000-d00000000001`;
    const remove: Step = { path: first, as: "student", method: "DELETE", headers: ORIGIN };
    expect((await run(state, remove)).status).toBe(204);
    const read = await run(state, { path: PROOFS, as: "student" });
    expect(JSON.parse(read.body).proofs.map((p: { id: string }) => p.id)).toEqual([
      "00000000-0000-4000-8000-d00000000002",
    ]);
    expect((await run(state, { path: `${first}/image`, as: "student" })).status).toBe(404);
    // A second removal, and a removal through another source, are 404.
    expect((await run(state, remove)).status).toBe(404);
    const otherSource = `${STUDENT_ASSIGNMENT}/sources/00000000-0000-4000-8000-00000000c0a2/proofs/00000000-0000-4000-8000-d00000000002`;
    expect((await run(state, { ...remove, path: otherSource })).status).toBe(404);
    expect((await run(state, SCENARIOS["student.work-sources.get"].request)).body).toContain(
      WORK_SOURCE.id,
    );
  });

  it("never gives a new proof the id of one that still exists after a source is removed", async () => {
    const state = createState();
    const other = { ...WORK_SOURCE, id: "00000000-0000-4000-8000-00000000c0a2" };
    const saveOther: Step = {
      ...SAVE_SOURCE,
      path: `${STUDENT_ASSIGNMENT}/sources/${other.id}`,
      body: { record: other },
    };
    const addOther: Step = {
      ...ADD_PROOF,
      path: `${STUDENT_ASSIGNMENT}/sources/${other.id}/proofs`,
    };
    for (const step of [SAVE_SOURCE, saveOther, ADD_PROOF, addOther])
      expect((await run(state, step)).status).toBeLessThan(300);
    const remove: Step = {
      path: SAVE_SOURCE.path,
      as: "student",
      method: "DELETE",
      headers: ORIGIN,
    };
    expect((await run(state, remove)).status).toBe(204);
    expect((await run(state, addOther)).status).toBe(201);
    const ids = state.sourceProofs.map((p) => p.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("has a handler and a scenario for every route of ROUTE_TABLE, and nothing else", () => {
    expect(Object.keys(DEV_HANDLERS).sort()).toEqual([...ROUTES].sort());
    expect(ROUTES.filter((route) => typeof DEV_HANDLERS[route] !== "function")).toEqual([]);
    expect(Object.keys(SCENARIOS).sort()).toEqual([...ROUTES].sort());
  });

  it("does not restore a revoked review grant on a delayed retry", async () => {
    const state = createState();
    const scenario = SCENARIOS["student.work.revision-shares.post"];
    for (const step of scenario.before ?? [])
      expect((await run(state, step)).status).toBeLessThan(300);
    const first = await run(state, scenario.request);
    expect(first.status).toBe(201);
    expect(first.json).not.toHaveProperty("requestKey");
    expect((await run(state, scenario.request)).json).toEqual(first.json);
    const { shareId } = first.json as { shareId: string };
    const revoked = await run(state, {
      ...SCENARIOS["student.work.revision-share.delete"].request,
      path: SHARE_PATH + "/" + shareId,
    });
    expect(revoked.status).toBe(204);
    expect((await run(state, scenario.request)).status).toBe(409);
    expect(
      (await run(state, SCENARIOS["student.work.revision-shares.get"].request)).json,
    ).toMatchObject({ shares: [] });
  });

  it.each(ROUTES)("%s answers (not 501) and the answer fits the contract", async (route) => {
    const state = createState();
    const scenario = SCENARIOS[route];
    scenario.seed?.(state);
    for (const step of scenario.before ?? [])
      expect((await run(state, step)).status).toBeLessThan(300);
    scenario.prepare?.(state);
    const answer = await run(state, scenario.request);
    expect(answer.status, answer.body).not.toBe(501);
    if (scenario.refused === undefined) {
      expect(answer.status, answer.body).toBeLessThan(400);
      expect(contractProblems(route, answer)).toEqual([]);
    } else {
      expect(answer.json, answer.body).toMatchObject({ code: scenario.refused });
      expect(contractProblems(route, answer, scenario.refused)).toEqual([]);
    }
  });

  it.each(ROUTES)("%s answers every contract error it may be asked for", async (route) => {
    for (const code of errorCodes(route)) {
      const answer = await send(createState(), ROUTE_TABLE[route].path, {
        method: ROUTE_TABLE[route].method,
        headers: { "x-lazni-greska": code },
      });
      expect(contractProblems(route, answer, code), code).toEqual([]);
    }
  });
});

// STE-KOD-2-SRV: the hierarchy of the codebook, as the database keeps it.
it("puts a code under another without a loop, and lifts what stood under a deleted one", async () => {
  const state = createState();
  const send = async (method: string, path: string, body?: unknown) =>
    (
      await run(state, {
        path: `${QUAL_CODES}${path}`,
        as: "student",
        method,
        headers: ORIGIN,
        body,
      })
    ).json as { id: string; parentId: string | null; code: string };
  const a = await send("POST", "", { name: "A" });
  const b = await send("POST", "", { name: "B", parentId: a.id });
  const c = await send("POST", "", { name: "C", parentId: b.id });
  expect([a.parentId, b.parentId, c.parentId]).toEqual([null, a.id, b.id]);
  for (const parentId of [a.id, b.id, c.id, "00000000-0000-4000-8000-0000000000ff"]) {
    expect(await send("PATCH", `/${a.id}`, { parentId })).toMatchObject({ code: "invalid_input" });
  }
  expect(
    (
      await run(state, {
        path: `${QUAL_CODES}/${b.id}`,
        as: "student",
        method: "DELETE",
        headers: ORIGIN,
      })
    ).status,
  ).toBe(204);
  expect((await run(state, { path: QUAL_CODES, as: "student" })).json).toMatchObject({
    codes: [
      { id: a.id, parentId: null, order: 1 },
      { id: c.id, parentId: a.id, order: 2 },
    ],
  });
  expect(await send("PATCH", `/${c.id}`, { parentId: null })).toMatchObject({ parentId: null });
});

it("lists the grades of a course, without an assignment graded anonymously", async () => {
  const state = createState();
  const path = `/api/v1/teacher/courses/${IDS.course}/work-grades`;
  for (const step of [...SUBMIT_STEPS, GRADE_WORK]) await run(state, step);
  const list = (as: "nastavnik" | "student") => run(state, { path, as });
  expect((await list("nastavnik")).json).toMatchObject({
    official: false,
    grades: [{ documentId: IDS.document, studentId: IDS.student, grade: "4", published: false }],
    anonymousAssignmentIds: [],
  });
  expect((await list("student")).json).toMatchObject({ code: "not_found" });
  await run(state, {
    path: `/api/v1/teacher/assignments/${IDS.assignment}/anonymous-grading`,
    as: "nastavnik",
    method: "PUT",
    headers: ORIGIN,
    body: { enabled: true },
  });
  expect((await list("nastavnik")).json).toEqual({
    official: false,
    grades: [],
    anonymousAssignmentIds: [IDS.assignment],
  });
});

it("keeps a hidden work's retention private when the real id is used", async () => {
  const state = createState();
  const read = SCENARIOS["work.retention.get"].request;
  const readers = ["nastavnik", "administrator"] as const;
  for (const as of readers) expect((await run(state, { ...read, as })).status).toBe(200);
  expect((await run(state, SCENARIOS["teacher.anonymous-grading.put"].request)).status).toBe(200);
  for (const as of readers) expect((await run(state, { ...read, as })).status).toBe(404);
  expect((await run(state, read)).status).toBe(200);
  expect((await run(state, { ...read, as: "student-2" })).status).toBe(404);
  expect(
    (await run(state, SCENARIOS["teacher.anonymous-grading.reveal.post"].request)).status,
  ).toBe(200);
  for (const as of readers) expect((await run(state, { ...read, as })).status).toBe(200);
});

it("shares the changed milestone deadline and refuses changes after submission", async () => {
  const state = createState();
  const read = SCENARIOS["work.milestones.get"].request;
  const change = SCENARIOS["work.milestones.patch"].request;
  expect((await run(state, { ...read, as: "student-2" })).status).toBe(404);
  expect((await run(state, { ...change, as: "student" })).status).toBe(403);

  const updated = await run(state, change);
  expect(updated.status).toBe(200);
  expect(updated.json).toMatchObject({ id: IDS.milestone, dueAt: "2026-12-03T15:30:00.000Z" });
  for (const as of ["student", "nastavnik"] as const) {
    expect((await run(state, { ...read, as })).json).toEqual({ milestones: [updated.json] });
  }

  const submit = SCENARIOS["submission.submit.post"];
  for (const step of submit.before ?? []) expect((await run(state, step)).status).toBe(200);
  expect((await run(state, submit.request)).status).toBe(200);
  expect((await run(state, { ...change, body: { dueAt: "2026-12-04T12:00:00Z" } })).status).toBe(
    409,
  );
  expect((await run(state, read)).json).toEqual({ milestones: [updated.json] });
});

it("moves a milestone through submission, revision request and approval (SRV-1520)", async () => {
  const state = createState();
  const path = `/api/v1/works/${IDS.document}/milestones/${IDS.milestone}`;
  const post = (action: string, as: "student" | "nastavnik", body?: Record<string, unknown>) =>
    run(state, {
      method: "POST",
      path: `${path}/${action}`,
      as,
      headers: ORIGIN,
      ...(body && { body }),
    });
  expect((await post("submit", "nastavnik")).status).toBe(403);
  expect((await post("approve", "nastavnik", {})).status).toBe(409);
  expect((await post("submit", "student")).json).toMatchObject({
    state: "submitted",
    everSubmitted: true,
  });
  expect((await post("submit", "student")).status).toBe(409);
  expect((await post("approve", "student", {})).status).toBe(403);
  expect((await post("request-revision", "nastavnik", { comment: " " })).status).toBe(422);
  const revised = await post("request-revision", "nastavnik", { comment: "Dopuni uvod." });
  expect(revised.json).toMatchObject({
    state: "revision_requested",
    revisionComment: "Dopuni uvod.",
  });
  expect((await post("submit", "student")).json).toMatchObject({
    state: "submitted",
    revisionComment: null,
  });
  expect((await post("approve", "nastavnik", { message: "Dobro." })).json).toMatchObject({
    state: "approved",
    approvalMessage: "Dobro.",
  });
  const del = { method: "DELETE" as const, path, as: "nastavnik" as const, headers: ORIGIN };
  expect((await run(state, del)).status).toBe(409);
  const read = { path: `/api/v1/works/${IDS.document}/milestone-states`, as: "student" as const };
  expect((await run(state, read)).json).toMatchObject({ milestones: [{ state: "approved" }] });
});

describe("student submission on the dev fake server", () => {
  it("reads the exact receipt returned by submission", async () => {
    const state = createState();
    const read = SCENARIOS["student.submission.get"].request;
    expect(JSON.parse((await run(state, read)).body)).toEqual({ state: "none" });
    const submit = SCENARIOS["submission.submit.post"];
    for (const step of submit.before ?? []) expect((await run(state, step)).status).toBe(200);
    const submitted = await run(state, submit.request);
    expect(submitted.status).toBe(200);
    const confirmed = await run(state, read);
    expect(confirmed.status).toBe(200);
    expect(JSON.parse(confirmed.body)).toEqual({
      state: "potvrdeno",
      receipt: JSON.parse(submitted.body).receipt,
    });
    expect((await run(state, { ...read, as: "student-2" })).status).toBe(404);
  });

  it("gives the confirmation code only after the receipt is bound, and only to its student", async () => {
    const state = createState();
    const read = SCENARIOS["student.submission-confirmation-code.get"].request;
    expect(JSON.parse((await run(state, read)).body)).toEqual({ code: null });
    const submit = SCENARIOS["submission.submit.post"];
    for (const step of submit.before ?? []) expect((await run(state, step)).status).toBe(200);
    expect((await run(state, submit.request)).status).toBe(200);
    const answer = await run(state, read);
    expect(contractProblems("student.submission-confirmation-code.get", answer)).toEqual([]);
    expect(JSON.parse(answer.body).code).toMatch(
      /^[0-9A-HJKMNP-TV-Z]{4}(-[0-9A-HJKMNP-TV-Z]{4}){3}$/,
    );
    expect((await run(state, { ...read, as: "student-2" })).status).toBe(404);
  });

  it("gives the teacher the same confirmation code as the student", async () => {
    const state = createState();
    const teacher = SCENARIOS["teacher.submission-confirmation-code.get"];
    expect(JSON.parse((await run(state, teacher.request)).body)).toEqual({ code: null });
    for (const step of teacher.before ?? []) expect((await run(state, step)).status).toBe(200);
    const answer = await run(state, teacher.request);
    expect(contractProblems("teacher.submission-confirmation-code.get", answer)).toEqual([]);
    const student = SCENARIOS["student.submission-confirmation-code.get"].request;
    expect(JSON.parse(answer.body).code).toBe(JSON.parse((await run(state, student)).body).code);
    expect(JSON.parse(answer.body).code).not.toBeNull();
  });

  it("lists the receipt's time only to its own student", async () => {
    const state = createState();
    const list = SCENARIOS["student.assignment-submissions.get"].request;
    const before = JSON.parse((await run(state, list)).body).assignments;
    expect(before.length).toBeGreaterThan(0);
    for (const row of before) expect(row).toMatchObject({ submittedAt: null, afterDeadline: null });
    const submit = SCENARIOS["submission.submit.post"];
    for (const step of submit.before ?? []) expect((await run(state, step)).status).toBe(200);
    const { payload } = JSON.parse((await run(state, submit.request)).body).receipt;
    const after = JSON.parse((await run(state, list)).body).assignments;
    expect(after).toContainEqual({
      assignmentId: payload.assignmentId,
      submittedAt: payload.requestedAt,
      afterDeadline: payload.afterDeadline,
    });
    const other = JSON.parse((await run(state, { ...list, as: "student-2" })).body).assignments;
    for (const row of other) expect(row).toMatchObject({ submittedAt: null, afterDeadline: null });
  });

  it("shows a recorded submission awaiting a receipt", async () => {
    const state = createState();
    const work = state.works[0]!;
    work.submittedAt = "2026-11-20T10:00:00.125Z";
    work.revision = 1;
    const answer = await run(state, SCENARIOS["student.submission.get"].request);
    expect(contractProblems("student.submission.get", answer)).toEqual([]);
    expect(JSON.parse(answer.body)).toEqual({
      state: "ceka",
      revision: 1,
      requestedAt: "2026-11-20T10:00:00.125000Z",
    });
  });

  it("keeps notes append-only and private to the student", async () => {
    const state = createState();
    const read = SCENARIOS["student.submission-notes.get"].request;
    expect(JSON.parse((await run(state, read)).body)).toEqual({ notes: [] });
    const other = await run(state, { ...NOTE, as: "student-2" });
    expect(other.status).toBe(404);
    const added = await run(state, NOTE);
    expect(added.status).toBe(201);
    expect(JSON.parse((await run(state, read)).body)).toEqual({ notes: [JSON.parse(added.body)] });
    expect((await run(state, { ...read, as: "student-2" })).status).toBe(404);
  });

  it("keeps one reflection of a submission, for one key, and the teacher reads it (EF-14)", async () => {
    const state = createState();
    const { request: write, prepare } = SCENARIOS["student.submission-reflection.post"];
    const read = SCENARIOS["student.submission-reflections.get"].request;
    const teacherRead = SCENARIOS["teacher.submission-reflections.get"].request;
    const post = async (content: object, as: AccountKey = "student") => {
      const answer = await run(state, {
        ...write,
        as,
        body: { ...(write.body as object), ...content },
      });
      return { status: answer.status, body: JSON.parse(answer.body) as unknown };
    };
    expect((await post({})).status).toBe(404);
    for (const step of SUBMIT_STEPS) await run(state, step);
    prepare!(state);
    expect((await post({}, "student-2")).status).toBe(404);
    expect((await post({ threadIds: [randomUUID()] })).status).toBe(422);
    expect(JSON.parse((await run(state, read)).body)).toEqual({ reflections: [] });

    const requestKey = randomUUID();
    const reflection = { attempt: 1, revision: 1, text: "Preradio sam uvod.", threadIds: [] };
    for (const key of [requestKey, requestKey.toUpperCase()])
      expect(await post({ requestKey: key })).toEqual({ status: 201, body: reflection });
    expect((await post({ requestKey, text: "Nešto drugo." })).status).toBe(409);
    expect((await post({})).status).toBe(409);
    for (const reader of [read, teacherRead])
      expect(JSON.parse((await run(state, reader)).body)).toEqual({ reflections: [reflection] });
    expect((await run(state, { ...teacherRead, as: "student" })).status).toBe(404);

    expect((await run(state, SCENARIOS["student.submission-withdrawal.post"].request)).status).toBe(
      200,
    );
    expect(JSON.parse((await run(state, read)).body)).toEqual({ reflections: [reflection] });
    expect(JSON.parse((await run(state, teacherRead)).body)).toEqual({ reflections: [] });
  });

  it("marks a self-report of an omitted source only after the submission (R-146)", async () => {
    const state = createState();
    const own = SCENARIOS["student.submission-notes.get"].request;
    const teacher = SCENARIOS["teacher.submission-notes.get"].request;
    expect((await run(state, SELF_REPORT)).status).toBe(409);
    expect((await run(state, { ...SELF_REPORT, as: "student-2" })).status).toBe(404);
    expect(JSON.parse((await run(state, teacher)).body)).toEqual({ notes: [] });
    for (const step of SUBMIT_STEPS) await run(state, step);
    const added = await run(state, SELF_REPORT);
    expect(added.status).toBe(201);
    const note = JSON.parse(added.body);
    expect(contractProblems("student.source-self-reports.post", added)).toEqual([]);
    expect(note.selfReport).toEqual({ revision: state.works[0]!.revision });
    for (const read of [own, teacher])
      expect(JSON.parse((await run(state, read)).body)).toEqual({ notes: [note] });

    const requestKey = randomUUID();
    const keyed = (text: string) => ({
      ...SELF_REPORT,
      body: { assignmentId: IDS.assignment, text, requestKey },
    });
    const first = await run(state, keyed("Izvor."));
    expect(JSON.parse((await run(state, keyed("Izvor."))).body)).toEqual(JSON.parse(first.body));
    expect((await run(state, keyed("Drugi izvor."))).status).toBe(409);
  });

  it("lets the teacher read a student's notes, and no one else (SRV-F4-NAS-R11)", async () => {
    const state = createState();
    const read = SCENARIOS["teacher.submission-notes.get"].request;
    expect(JSON.parse((await run(state, read)).body)).toEqual({ notes: [] });
    const added = await run(state, NOTE);
    expect(JSON.parse((await run(state, read)).body)).toEqual({ notes: [JSON.parse(added.body)] });
    // A student is no reader; an unknown assignment or student is the same 404.
    expect((await run(state, { ...read, as: "student" })).status).toBe(404);
    expect(
      (await run(state, { ...read, path: read.path.replace(IDS.student, randomUUID()) })).status,
    ).toBe(404);
    expect(
      (await run(state, { ...read, path: read.path.replace(IDS.assignment, randomUUID()) })).status,
    ).toBe(404);
  });
});

it("pins individual and batch returns to the submission even when its revision repeats", async () => {
  const state = createState();
  const read = SCENARIOS["teacher.assignment-submission-ids.post"].request;
  const single = SCENARIOS["work.return-for-revision.post"].request;
  const bulk = SCENARIOS["teacher.returns-for-revision.post"].request;
  for (const step of SUBMIT_STEPS) expect((await run(state, step)).status).toBe(200);
  pinPortableSubmission(state);
  const documentId = IDS.document;
  const original = { documentId, submissionId: PORTABLE_SUBMISSION, revision: 1 };
  expect((await run(state, read)).json).toEqual({ items: [original] });
  expect((await run(state, { ...read, as: "student" })).status).toBe(404);
  const duplicate = { ...read, body: { documentIds: [documentId, documentId] } };
  expect((await run(state, duplicate)).status).toBe(422);
  const comment = "Doradi uvod.";
  const pinned = { ...single, body: { comment, expectedSubmissionId: PORTABLE_SUBMISSION } };
  expect((await run(state, pinned)).status).toBe(200);
  expect((await run(state, read)).json).toEqual({
    items: [{ documentId, submissionId: null, revision: null }],
  });
  expect((await run(state, SUBMIT)).status).toBe(200);
  const current = state.works.find((w) => w.documentId === documentId)!.submissionReceipt!.payload;
  expect(current.submissionId).not.toBe(PORTABLE_SUBMISSION);
  expect((await run(state, read)).json).toEqual({
    items: [{ ...original, submissionId: current.submissionId }],
  });
  expect((await run(state, pinned)).status).toBe(409);
  const requestKey = randomUUID();
  const batch = (expectedSubmissionIds: (string | null)[]) =>
    run(state, {
      ...bulk,
      body: { requestKey, comment, documentIds: [documentId], expectedSubmissionIds },
    });
  expect((await batch([current.submissionId, null])).status).toBe(422);
  expect((await batch([PORTABLE_SUBMISSION])).status).toBe(409);
  expect((await batch([null])).status).toBe(409);
  expect(state.workReturns).toHaveLength(1);
  const sent = await batch([current.submissionId]);
  expect(sent.status).toBe(200);
  expect((await batch([current.submissionId])).json).toEqual(sent.json);
  expect((await batch([PORTABLE_SUBMISSION])).status).toBe(409);
  expect(state.workReturns).toHaveLength(2);
});

it("refuses a grade that expects no submission once the work is submitted (ARH-C1)", async () => {
  const state = createState();
  const { request } = SCENARIOS["teacher.work-grade.put"];
  for (const step of SUBMIT_STEPS) expect((await run(state, step)).status).toBe(200);
  const work = state.works.find((w) => w.documentId === IDS.document)!;
  const { submissionId } = work.submissionReceipt!.payload;
  const body = { grade: "4", reason: null, publish: false };
  const put = (more: object) => run(state, { ...request, body: { ...body, ...more } });
  expect((await put({ expectedNoSubmission: true })).status).toBe(409);
  const both = { expectedNoSubmission: true, expectedSubmissionId: submissionId };
  expect((await put(both)).status).toBe(422);
  expect((await put({ expectedSubmissionId: PORTABLE_SUBMISSION })).status).toBe(409);
  expect((await put({ expectedSubmissionId: submissionId })).status).toBe(200);
});

it("returns a submitted work for revision and lets the student submit anew (SRV-1606)", async () => {
  const state = createState();
  const scenario = SCENARIOS["work.return-for-revision.post"];
  const read = SCENARIOS["student.submission.get"].request;
  // Nothing is submitted yet: nothing to return.
  expect((await run(state, scenario.request)).status).toBe(409);
  for (const step of scenario.before ?? []) expect((await run(state, step)).status).toBe(200);
  // The student owner may not, another student does not see the work.
  expect((await run(state, { ...scenario.request, as: "student" })).status).toBe(403);
  expect((await run(state, { ...scenario.request, as: "student-2" })).status).toBe(404);
  expect((await run(state, { ...scenario.request, body: { comment: " " } })).status).toBe(422);
  const returned = await run(state, scenario.request);
  expect(returned.status).toBe(200);
  expect(returned.json).toMatchObject({ state: "returned_for_revision", round: 1 });
  expect(JSON.parse((await run(state, read)).body)).toEqual({ state: "none" });
  expect((await run(state, scenario.request)).status).toBe(409);
  expect((await run(state, SUBMIT)).status).toBe(200);
});

// SRV-PREDANO-8: only the teacher confirms, once; the copy keeps what was there and
// the student answer is read live.
it("confirms a consultation record once and downloads the copy kept then", async () => {
  const state = createState();
  for (const step of [commit("izmisljena-transakcija-1", 0), CREATE_CONSULTATION, ADD_TASK]) {
    expect((await run(state, step)).status).toBeLessThan(300);
  }
  const minutes = SCENARIOS["teacher.consultation-minutes-export.get"].request;
  // Not confirmed yet: the same 404 as for anyone else.
  expect((await run(state, minutes)).status).toBe(404);
  expect((await run(state, { ...CONFIRM_CONSULTATION, as: "student" })).status).toBe(404);
  expect((await run(state, { ...CONFIRM_CONSULTATION, as: "student-2" })).status).toBe(404);
  const confirmed = await run(state, CONFIRM_CONSULTATION);
  expect(confirmed.status).toBe(201);
  expect(JSON.parse(confirmed.body)).toMatchObject({ additionCount: 0, taskCount: 1 });
  expect((await run(state, CONFIRM_CONSULTATION)).status).toBe(409);
  // A task added after the confirmation stays out of the copy.
  expect((await run(state, ADD_TASK)).status).toBe(201);
  const file = await run(state, minutes);
  expect(file.status).toBe(200);
  expect(contractProblems("teacher.consultation-minutes-export.get", file)).toEqual([]);
  const body = JSON.parse(file.body);
  expect(body.tasks).toHaveLength(1);
  expect(body.studentAnswer).toBeNull();
  expect((await run(state, { ...minutes, as: "student" })).status).toBe(404);
});

it("binds a grade and a rubric mark to the submission the teacher saw", async () => {
  const state = createState();
  for (const step of SUBMIT_STEPS) expect((await run(state, step)).status).toBe(200);
  pinPortableSubmission(state);
  const bound = { expectedSubmissionId: PORTABLE_SUBMISSION };
  const stale = { expectedSubmissionId: randomUUID() };
  const mark = SCENARIOS["teacher.work-rubric-mark-for-submission.put"].request;
  const put = (step: Step, body: object) => run(state, { ...step, body });
  const four = { grade: "4", reason: null, publish: false };
  const five = { grade: "5", reason: "Ispravak.", publish: false };
  expect((await put(GRADE_WORK, { ...four, ...stale })).status).toBe(409);
  expect((await put(GRADE_WORK, { ...four, ...bound })).status).toBe(200);
  expect((await put(GRADE_WORK, { ...five, ...bound })).status).toBe(200);
  expect((await put(GRADE_WORK, { ...four, reason: "Kasno.", ...stale })).status).toBe(409);
  expect((await run(state, SCENARIOS["teacher.work-grade.get"].request)).json).toMatchObject({
    current: { grade: "5" },
  });
  expect((await put(mark, { level: 1, note: null, ...bound })).status).toBe(200);
  expect((await put(mark, { level: 2, note: null, ...stale })).status).toBe(409);
});

it("answers a repeated grade and rubric mark by its request key without writing again", async () => {
  const state = createState();
  for (const step of SUBMIT_STEPS) expect((await run(state, step)).status).toBe(200);
  pinPortableSubmission(state);
  const bound = { expectedSubmissionId: PORTABLE_SUBMISSION };
  const put = (step: Step, body: object) => run(state, { ...step, body });
  const [first, second, third] = [randomUUID(), randomUUID(), randomUUID()];
  const four = { grade: "4", reason: null, publish: false, ...bound, requestKey: first };
  // A refused write leaves the key free.
  const stale = { ...four, expectedSubmissionId: randomUUID() };
  expect((await put(GRADE_WORK, stale)).status).toBe(409);
  const none = {
    grade: "4",
    reason: null,
    publish: false,
    requestKey: first,
    expectedNoSubmission: true,
  };
  expect((await put(GRADE_WORK, none)).status).toBe(409);
  const graded = await put(GRADE_WORK, four);
  expect(graded.status).toBe(200);
  const upper = { ...four, requestKey: first.toUpperCase() };
  expect((await put(GRADE_WORK, upper)).json).toEqual(graded.json);
  expect((await put(GRADE_WORK, none)).status).toBe(409);
  const five = { grade: "5", reason: "Ispravak.", publish: false, requestKey: second };
  const newer = await put(GRADE_WORK, five);
  expect(newer.status).toBe(200);
  // The repeat of the older one answers with the present state; other content is refused.
  expect((await put(GRADE_WORK, four)).json).toEqual(newer.json);
  expect((await put(GRADE_WORK, { ...four, grade: "3" })).status).toBe(409);
  expect((await put(GRADE_WORK, { ...four, grade: "3", requestKey: "nije-uuid" })).status).toBe(
    422,
  );

  const mark = SCENARIOS["teacher.work-rubric-mark-for-submission.put"].request;
  // The same key on another action is another request.
  const two = { level: 2, note: null, ...bound, requestKey: first };
  expect((await put(mark, two)).json).toMatchObject({ level: 2 });
  expect((await put(mark, { ...two, level: 1, requestKey: third })).json).toMatchObject({
    level: 1,
  });
  const again = await put(mark, { ...two, requestKey: first.toUpperCase() });
  expect(again.status).toBe(200);
  expect(again.json).toMatchObject({ level: 1, note: null });
  expect((await put(mark, { ...two, level: 0 })).status).toBe(409);
  expect((await run(state, { ...mark, as: "student", body: two })).status).toBe(404);
});

it("binds a publication and a decision on a milestone to what the teacher saw", async () => {
  const state = createState();
  const publish = SCENARIOS["teacher.assessment-publication.post"].request;
  const drafts = SCENARIOS["teacher.assessment-publications.post"].request;
  const review = SCENARIOS["teacher.work-conclusion-publish-for-submission.post"].request;
  const pack = SCENARIOS["teacher.work-conclusion-packages.post"].request;
  const draftMark = SCENARIOS["teacher.work-rubric-mark-for-draft.put"].request;
  const put = (step: Step, extra: object) =>
    run(state, { ...step, body: { ...(step.body as object), ...extra } });
  // No submission yet: a mark for a draft of the work.
  expect((await run(state, draftMark)).status).toBe(200);
  for (const step of SUBMIT_STEPS) expect((await run(state, step)).status).toBe(200);
  for (const step of SCENARIOS["teacher.work-conclusion-packages.post"].before ?? [])
    if (!SUBMIT_STEPS.includes(step)) expect((await run(state, step)).status).toBe(200);
  pinPortableSubmission(state);
  expect((await run(state, draftMark)).status).toBe(409);
  for (const other of [randomUUID(), null]) {
    const stale = { expectedSubmissionId: other };
    expect((await put(publish, stale)).status).toBe(409);
    expect((await put(drafts, { expectedSubmissionIds: [other] })).status).toBe(409);
    expect((await put(review, stale)).status).toBe(409);
    expect((await put(pack, stale)).status).toBe(409);
  }
  const bound = { expectedSubmissionId: PORTABLE_SUBMISSION };
  expect((await put(publish, bound)).status).toBe(200);
  expect((await put(drafts, { expectedSubmissionIds: [PORTABLE_SUBMISSION, null] })).status).toBe(
    422,
  );
  expect((await put(drafts, { expectedSubmissionIds: [PORTABLE_SUBMISSION] })).status).toBe(200);
  expect((await put(pack, bound)).status).toBe(200);
  expect((await put(review, bound)).status).toBe(200);
});

it("rejects a stale rubric before linking passages to the same criterion", async () => {
  const state = createState();
  const { request } = SCENARIOS["teacher.work-rubric-passages-for-version.put"];
  const put = (expectedRubricVersion: number) =>
    run(state, {
      ...request,
      body: { expectedSubmissionId: null, expectedRubricVersion, passages: ["blok-1"] },
    });
  expect((await put(1)).status).toBe(409);
  expect((await put(0)).status).toBe(200);
});

/** Each route that carries the submission shown, with the route that carries none. */
const SHOWN_SUBMISSION_ROUTES = [
  ["teacher.work-rubric-passages-for-submission.put", "teacher.work-rubric-passages.put"],
  ["teacher.work-rubric-passages-for-version.put", "teacher.work-rubric-passages.put"],
  ["teacher.work-rubric-examples-for-submission.put", "teacher.work-rubric-examples.put"],
  ["teacher.exercise-rubric-publication.put", "teacher.exercise-rubric-publication.put"],
  ["teacher.work-conclusion-for-submission.put", "teacher.work-conclusion.put"],
  ["teacher.work-conclusion-draft.put", "teacher.work-conclusion-draft.put"],
  ["teacher.defence.post", "teacher.defence.post"],
  ["teacher.working-criterion-for-submission.put", "teacher.working-criterion.put"],
  ["teacher.comments-publish.post", "teacher.comments-publish.post"],
] as const;

it.each(SHOWN_SUBMISSION_ROUTES)("%s holds only for the submission shown", async (route, plain) => {
  const { request, before = [], prepare }: Scenario = SCENARIOS[plain];
  const many = route === "teacher.comments-publish.post";
  const showing = (shown: string | null): Step => ({
    ...request,
    path: SCENARIOS[route].request.path,
    body: {
      ...(request.body as object),
      ...(route === "teacher.work-rubric-passages-for-version.put"
        ? { expectedRubricVersion: 0 }
        : {}),
      ...(many ? { expectedSubmissionIds: [shown] } : { expectedSubmissionId: shown }),
    },
  });
  const status = async (submitted: boolean, step: Step) => {
    const state = createState();
    prepare?.(state);
    for (const done of before) expect((await run(state, done)).status).toBeLessThan(300);
    if (submitted) {
      for (const done of SUBMIT_STEPS) expect((await run(state, done)).status).toBe(200);
      pinPortableSubmission(state);
    }
    return (await run(state, step)).status;
  };
  // Nothing was submitted: the teacher saw none, or shows one that is not there.
  const done = await status(false, request);
  expect(done).toBeLessThan(300);
  expect(await status(false, showing(null))).toBe(done);
  expect(await status(false, showing(PORTABLE_SUBMISSION))).toBe(409);
  // Submitted since: only the submission itself holds; the old request stays unchecked.
  expect(await status(true, showing(null))).toBe(409);
  expect(await status(true, showing(randomUUID()))).toBe(409);
  expect(await status(true, showing(PORTABLE_SUBMISSION))).toBe(await status(true, request));
  if (many) {
    const two = { ...(request.body as object), expectedSubmissionIds: [null, null] };
    expect(await status(false, { ...request, body: two })).toBe(422);
  }
});

it("gives the grade record only to the student owner of a published grade (OC-83)", async () => {
  const state = createState();
  const { request, before, seed } = SCENARIOS["student.grade-record.get"];
  seed?.(state);
  expect((await run(state, request)).status).toBe(404);
  for (const step of before ?? []) expect((await run(state, step)).status).toBe(200);
  expect((await run(state, request)).status).toBe(200);
  for (const as of ["student-2", "nastavnik"] as const) {
    expect((await run(state, { ...request, as })).status).toBe(404);
  }
});
