import { describe, expect, it } from "vitest";

import { withRefs } from "../../../test-support/work-ref/index.ts";
import { createAiTransfers } from "../ai-transfer/index.ts";
import { createAssistantMatch } from "../assistant-match/index.ts";
import { createChangeCriteria } from "../change-criteria/index.ts";
import { createConsultationSlotStore } from "../consultation-slots/index.ts";
import { createDirectEdits } from "../direct-edit/index.ts";
import { createEventDisputes } from "../event-disputes/index.ts";
import { createEventExplanations } from "../event-explanations/index.ts";
import { createFacultyThresholds } from "../faculty-thresholds/index.ts";
import { createImports } from "../import/index.ts";
import {
  createLiveStates,
  createReplayAuthorReader,
  createReplayResolutionReader,
  createReplaySessionReader,
  createReplaySource,
  createReplaySuggestionReader,
  createTeacherNotes,
  type WithActor,
} from "../index.ts";
import { createInputRhythm } from "../input-rhythm/index.ts";
import { createInterviewQuestionSuggestions } from "../interview-question-suggestions/index.ts";
import { createMentorshipConsultationStore } from "../mentorship-consultations/index.ts";
import { createMentorshipFollow } from "../mentorship-follow/index.ts";
import { createMilestoneCloudSources } from "../milestone-cloud-sources/index.ts";
import { createMilestoneFileFacts } from "../milestone-file-facts/index.ts";
import { createMilestoneTemplate } from "../milestone-template/index.ts";
import { createMilestoneVersions } from "../milestone-versions/index.ts";
import { createOriginKind } from "../origin-kind/index.ts";
import { readReplayDrawingVersions } from "../replay-drawing-versions/index.ts";
import { createWorkRecordState } from "../work-record-state/index.ts";
import { createParagraphRestores } from "../paragraph-restore/index.ts";
import { createReplayRestoreReader } from "../replay-restores/index.ts";
import {
  createReplayStepsNotReceivedReader,
  createSummaryStepsNotReceivedReader,
} from "../replay-steps-not-received/index.ts";
import { createReportExclusions } from "../report-exclusions/index.ts";
import { createSimilarityExclusions } from "../work-similarity/index.ts";
import { createReviewFlagsReader } from "../review-flags/index.ts";
import { readWorkCitationStyle, readWorkSubmissionCitationStyles } from "../settings/index.ts";
import { createSourceNotebook } from "../source-notebook/index.ts";
import { createStudioAssessments } from "../studio-assessment/index.ts";
import { createStudioExchange } from "../studio-exchange/index.ts";
import { createSuggestions } from "../suggestions/index.ts";
import { createTeacherEditorStore } from "../teacher-editor/index.ts";
import { createThesisStore } from "../thesis/index.ts";
import { createVoiceComments } from "../voice-comments/index.ts";
import {
  createWorkExportFormatReader,
  createWorkExportReader,
  createWorkCitationStyleWriter,
  createWorkFacultyStyleReader,
} from "../work-export/index.ts";
import { createWorkInterviewStore } from "../work-interview/index.ts";
import { createWorkMessages } from "../work-messages/index.ts";
import { createWorkMilestones } from "../work-milestones/index.ts";
import { createWorkRevisionDue } from "../work-revision-due/index.ts";
import { createWorkRetention } from "../work-retention/index.ts";
import { createWorkVersionsReader } from "../work-versions/index.ts";

// Every method that a teacher calls for a work of an assignment takes the shown id of that work.
// Its statements must get the work itself, and neither its answer nor its error may carry it.
const WORK = "izmisljeni-rad-0001";
const LABEL = "oznaka-rada-0001";
const ID = "00000000-0000-4000-8000-000000000a01";
const OTHER_ID = "00000000-0000-4000-8000-000000000a02";
const AT = "2026-10-01T10:00:00.000Z";
const HASH = "a".repeat(64);
const ANCHOR = {
  nodeId: "blok-1",
  quote: "tvrdnja",
  prefix: "",
  suffix: "",
  startHint: 0,
  endHint: 7,
};

type Act = readonly [string, (withActor: WithActor) => Promise<unknown>];

function port<Store>(
  name: string,
  create: (withActor: WithActor) => Store,
  acts: Readonly<Record<string, (store: Store) => Promise<unknown>>>,
): Act[] {
  return Object.entries(acts).map(([act, run]) => [
    `${name}: ${act}`,
    (withActor) => run(create(withActor)),
  ]);
}

const ACTS: readonly Act[] = [
  ...port("ai transfers", createAiTransfers, { recorded: (s) => s.recorded("t", LABEL) }),
  ...port("assistant match", createAssistantMatch, {
    check: (s) => s.check("t", LABEL, ID, "Izmišljeni tekst."),
    list: (s) => s.list("t", LABEL),
    explain: (s) => s.explain("t", LABEL, ID, OTHER_ID, "Izmišljeno objašnjenje."),
  }),
  ...port("change criteria", createChangeCriteria, {
    list: (s) => s.list("t", LABEL, 1, 2),
    set: (s) =>
      s.set("t", LABEL, {
        fromRevision: 1,
        toRevision: 2,
        blockId: "blok-1",
        criterionId: "sources",
      }),
  }),
  ["citation style: read", (withActor) => readWorkCitationStyle(withActor, "t", LABEL)],
  [
    "citation style: of submissions",
    (withActor) => readWorkSubmissionCitationStyles(withActor, "t", LABEL),
  ],
  ...port("consultation slots", createConsultationSlotStore, {
    list: (s) => s.list("t", LABEL),
    request: (s) => s.request("t", LABEL, AT, null),
    transition: (s) => s.transition("t", LABEL, ID, "accept", null),
  }),
  ...port("direct edits", createDirectEdits, {
    publish: (s) => s.publishTeacherEdit("t", LABEL, HASH, "{}"),
  }),
  ...port("event disputes", createEventDisputes, { list: (s) => s.listForWork("t", LABEL) }),
  ...port("event explanations", createEventExplanations, {
    add: (s) =>
      s.addToWork("t", LABEL, {
        eventId: ID,
        context: "other",
        text: "Izmišljeno objašnjenje.",
        supersedes: null,
      }),
    list: (s) => s.listForWork("t", LABEL),
  }),
  ["work export", (withActor) => createWorkExportReader(withActor)("t", LABEL, null)],
  [
    "work export: faculty style",
    (withActor) => createWorkFacultyStyleReader(withActor)("t", LABEL),
  ],
  [
    "work export: the student's citation style",
    (withActor) => createWorkCitationStyleWriter(withActor)("t", LABEL, "apa"),
  ],
  ["work export: format", (withActor) => createWorkExportFormatReader(withActor)("t", LABEL, null)],
  ...port("faculty thresholds", createFacultyThresholds, {
    compare: (s) => s.compare("t", LABEL),
    "compare, second": (s) => s.compareSecond("t", LABEL),
  }),
  ...port("imports", createImports, { list: (s) => s.list("t", LABEL) }),
  ...port("input rhythm", createInputRhythm, {
    record: (s) => s.record("t", LABEL, [100, 120]),
    state: (s) => s.state("t", LABEL),
    read: (s) => s.read("t", LABEL),
  }),
  ...port("interview question suggestions", createInterviewQuestionSuggestions, {
    begin: (s) => s.begin("t", LABEL, null),
    "submitted text": (s) => s.submittedText("t", LABEL),
  }),
  ...port("live states", createLiveStates, { read: (s) => s.read("t", LABEL, null) }),
  ...port("mentorship consultations", createMentorshipConsultationStore, {
    slots: (s) => s.slots("t", LABEL),
    request: (s) => s.request("t", LABEL, AT, null, null),
    close: (s) => s.close("t", LABEL, ID, "cancel", null),
    tasks: (s) => s.tasks("t", LABEL),
    "add task": (s) => s.addTask("t", LABEL, ID, "Izmišljeni zadatak."),
    "mark task": (s) => s.markTask("t", LABEL, ID, true),
  }),
  ...port("mentorship follow", createMentorshipFollow, {
    "mark seen": (s) => s.markSeen("t", LABEL, [{ kind: "comment", id: ID }]),
    "seen by the student": (s) => s.seenByStudent("t", LABEL),
  }),
  ...port("milestone cloud sources", createMilestoneCloudSources, {
    read: (s) => s.read("t", LABEL, ID),
  }),
  ...port("milestone file facts", createMilestoneFileFacts, {
    read: (s) => s.read("t", LABEL, ID),
  }),
  ...port("milestone template", createMilestoneTemplate, {
    plan: (s) => s.plan("t", LABEL),
    add: (s) => s.add("t", LABEL, { title: "Izmišljena etapa", submits: "current_version" }),
    apply: (s) => s.applyTemplate("t", LABEL),
  }),
  ...port("milestone versions", createMilestoneVersions, {
    list: (s) => s.list("t", LABEL),
    pair: (s) => s.pair("t", LABEL, ID, OTHER_ID),
  }),
  ...port("origin kind", createOriginKind, {
    composition: (s) => s.composition("t", LABEL),
    "composition, second": (s) => s.compositionSecond("t", LABEL),
    record: (s) => s.record("t", LABEL, "typed", 10),
    explain: (s) => s.explain("t", LABEL, ID),
    segments: (s) => s.segments("t", LABEL, null),
  }),
  ["replay drawing versions: read", (w) => readReplayDrawingVersions(w, "t", LABEL)],
  ["paragraph restores: read", (w) => createParagraphRestores(w).read("t", LABEL)],
  ["work record state: read", (w) => createWorkRecordState(w)("t", LABEL)],
  ...port("replay restores", (w) => createReplayRestoreReader(w, "t"), {
    read: (s) => s.readRestores(LABEL),
  }),
  ...port("replay authors", (w) => createReplayAuthorReader(w, "t"), {
    read: (s) => s.readAuthors(LABEL),
  }),
  ...port("replay resolutions", (w) => createReplayResolutionReader(w, "t"), {
    read: (s) => s.readResolutions(LABEL),
  }),
  ...port("replay sessions", (w) => createReplaySessionReader(w, "t"), {
    read: (s) => s.readSessions(LABEL),
  }),
  ...port("replay suggestions", (w) => createReplaySuggestionReader(w, "t"), {
    read: (s) => s.readSuggestions(LABEL),
  }),
  ...port("replay steps not received", (w) => createReplayStepsNotReceivedReader(w, "t"), {
    read: (s) => s.readStepsNotReceived(LABEL),
  }),
  ...port(
    "summary steps not received",
    (w) => createSummaryStepsNotReceivedReader(w, "t", "process_summary"),
    { read: (s) => s.readStepsNotReceived(LABEL) },
  ),
  ...port("replay source", (w) => createReplaySource(w, "t"), {
    read: (s) => s.readSource(LABEL),
    checkpoints: (s) => s.readCheckpoints(LABEL, [HASH]),
  }),
  ...port("report exclusions", createReportExclusions, {
    list: (s) => s.list("t", LABEL),
    exclude: (s) =>
      s.exclude("t", LABEL, {
        target: { kind: "origin_segment", revision: 1, blockId: "blok-1", start: 0, end: 7 },
        reason: "quotation",
        text: "Izmišljeni razlog.",
      }),
    restore: (s) => s.restore("t", LABEL, ID, "Izmišljeni razlog."),
  }),
  ...port("similarity exclusions", createSimilarityExclusions, {
    list: (s) => s.list("t", LABEL),
    exclude: (s) =>
      s.exclude("t", LABEL, {
        source: { id: "a".repeat(16), title: "Izmišljeno", url: null },
        reason: "quotation",
        text: "Izmišljeni razlog.",
      }),
    restore: (s) => s.restore("t", LABEL, ID, "Izmišljeni razlog."),
  }),
  ...port("review flags", createReviewFlagsReader, { read: (s) => s("t", LABEL) }),
  ...port("source notebook", createSourceNotebook, {
    read: (s) => s("t", LABEL, ID, "GET", null, null, () => true),
  }),
  ...port("studio assessments", createStudioAssessments, {
    list: (s) => s.list("t", LABEL),
    write: (s) => s.write("t", LABEL, {}),
  }),
  ...port("studio exchange", createStudioExchange, {
    get: (s) => s.get("t", LABEL, "mentors"),
    write: (s) => s.write("t", LABEL, "mentors", {}),
  }),
  ...port("suggestions", createSuggestions, {
    list: (s) => s.list("t", LABEL),
    create: (s) => s.create("t", LABEL, ANCHOR, "Izmišljeni prijedlog."),
    origins: (s) => s.origins("t", LABEL, 1),
  }),
  ...port("teacher editor", createTeacherEditorStore, {
    plans: (s) => s.plans("t", LABEL),
    "create a plan": (s) => s.createPlan("t", LABEL, 1, [{ text: "Izmišljeni korak." }]),
    "add a step": (s) =>
      s.addStep("t", LABEL, ID, OTHER_ID, { kind: "decision", state: "accepted" }),
  }),
  ...port("teacher notes", createTeacherNotes, {
    create: (s) => s.createNote("t", LABEL, "Izmišljena bilješka.", null, undefined),
    list: (s) => s.listNotes("t", LABEL),
  }),
  ...port("thesis", createThesisStore, { acceptance: (s) => s.acceptance("t", LABEL, null) }),
  ...port("voice comments", createVoiceComments, {
    create: (s) =>
      s.create("t", LABEL, {
        anchor: ANCHOR,
        mediaType: "audio/webm",
        durationMs: 1000,
        audio: Buffer.from([1]),
      }),
    list: (s) => s.list("t", LABEL),
    audio: (s) => s.audio("t", LABEL, ID),
    remove: (s) => s.remove("t", LABEL, ID),
  }),
  ...port("work interview", createWorkInterviewStore, {
    get: (s) => s.get("t", LABEL),
    "add a question": (s) => s.addQuestion("t", LABEL, null, "Izmišljeno pitanje?", null),
    "remove a question": (s) => s.removeQuestion("t", LABEL, ID),
    "close a question": (s) => s.closeQuestion("t", LABEL, ID, false, "Izmišljeni razlog."),
    "link a question to a criterion": (s) => s.setCriterion("t", LABEL, ID, null),
    invite: (s) => s.invite("t", LABEL),
    "set the appointment": (s) => s.setAppointment("t", LABEL, { place: "Dvorana 1", at: AT }),
    "mark as held": (s) => s.markHeld("t", LABEL, "2026-10-01"),
    "add an explanation": (s) => s.addExplanation("t", LABEL, null, "Izmišljeno objašnjenje."),
    "add a note": (s) =>
      s.addNote("t", LABEL, {
        fileName: "biljeska.txt",
        mediaType: "text/plain",
        content: new Uint8Array([1]),
      }),
  }),
  ...port("work messages", createWorkMessages, {
    create: (s) => s.create("t", LABEL, "Izmišljena poruka."),
    list: (s) => s.list("t", LABEL),
  }),
  ...port("work milestones", createWorkMilestones, {
    list: (s) => s.list("t", LABEL),
    "change the due time": (s) => s.changeDueAt("t", LABEL, ID, AT),
    "list the states": (s) => s.listStates("t", LABEL),
    change: (s) => s.change("t", LABEL, ID, { title: "Izmišljena etapa" }),
    "request a revision": (s) =>
      s.requestRevision("t", LABEL, ID, "Izmišljena uputa.", undefined, undefined),
    approve: (s) => s.approve("t", LABEL, ID, undefined, undefined),
    remove: (s) => s.remove("t", LABEL, ID),
  }),
  ...port("work revision due", createWorkRevisionDue, { read: (s) => s.read("t", LABEL) }),
  ...port("work retention", createWorkRetention, { read: (s) => s.read("t", LABEL) }),
  ...port("work versions", createWorkVersionsReader, {
    read: (s) => s("t", LABEL, null, undefined),
  }),
];

function recorder(code?: string) {
  const values: unknown[] = [];
  const withActor: WithActor = async (_token, run) =>
    run({
      async query(_text: string, params: readonly unknown[] = []) {
        values.push(...params);
        if (code !== undefined) throw Object.assign(new Error("refused"), { code });
        return { rows: [], rowCount: 0 };
      },
    });
  return { values, withActor: withRefs(withActor, { [LABEL]: WORK }) };
}

const told = (outcome: unknown) =>
  outcome instanceof Error
    ? `${outcome.message} ${JSON.stringify(outcome)}`
    : (JSON.stringify(outcome) ?? "");

describe("the shown id of a work in the ports of the teacher", () => {
  it.each(ACTS)("%s: the statements get the work itself", async (_name, act) => {
    const { values, withActor } = recorder();
    const outcome = await act(withActor).catch((error: unknown) => error);
    expect(JSON.stringify(values)).toContain(WORK);
    expect(JSON.stringify(values)).not.toContain(LABEL);
    expect(told(outcome)).not.toContain(WORK);
  });

  it.each(ACTS)("%s: a refusal does not tell the work", async (_name, act) => {
    const { withActor } = recorder("ZD403");
    const outcome = await act(withActor).catch((error: unknown) => error);
    expect(told(outcome)).not.toContain(WORK);
  });
});

describe("a session that ends before the work is named", () => {
  const ended: WithActor = async (_token, run) =>
    run({
      async query() {
        throw Object.assign(new Error("refused"), { code: "ZD401" });
      },
    });

  it("is told as a missing session by the revision due date", async () => {
    await expect(createWorkRevisionDue(ended).read("t", LABEL)).resolves.toEqual({
      status: "unauthenticated",
    });
  });
});
