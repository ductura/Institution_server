import { randomUUID } from "node:crypto";

import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  createAssessmentPublication,
  createCommentDelay,
  createCommentsPublishOnWorks,
  createConsultationMinutes,
  createConsultationRecords,
  createReturnForRevision,
  createShownSubmissionsReader,
  createTeacherDefenceQuestions,
  createTeacherPrivateNotes,
  createTeacherReadingProgress,
  createTeacherSources,
  createTeacherStudio,
  createTeacherTextNotes,
  createTeacherVersionReadingProgress,
  createTeacherWorkingCriteria,
  createWithActor,
  createWorkConclusions,
  createWorkDefence,
  createWorkGrade,
  createWorkRubric,
  createWorkRubricAid,
} from "../../server/database/index.ts";
import { requireLoopbackDatabaseUrl } from "./loopback-database-url.ts";
import {
  inOneTransaction,
  insertWorld,
  newWorld,
  removeWorld,
  type Scene,
  submitWork,
  useLabels,
} from "./work-ref-fixture.ts";

// ARH-S8c-3e: what a teacher writes on one work, on the real functions and as the runtime role.
// While an assignment hides the names a write lands only by the label of the work; its real id gets
// the answer of an id that names nothing and leaves nothing behind. All data is random and synthetic.
const ADMIN_URL =
  process.env.DATABASE_URL ?? "postgres://ductus:ductus-local-only@127.0.0.1:54329/ductura";
requireLoopbackDatabaseUrl(ADMIN_URL, "this test deletes the rows it wrote");

const world = newWorld();
const { teacher, scene } = world;
const hidden = scene("hidden");
const open = scene("open");
const scenes = [hidden, open];

const admin = new pg.Pool({ connectionString: ADMIN_URL, max: 2 });
const app = new pg.Pool({ connectionString: process.env.APP_DATABASE_URL ?? "", max: 2 });
const withActor = createWithActor(app);
const submissions = createShownSubmissionsReader(withActor);
const token = teacher.token;

const defenceQuestions = createTeacherDefenceQuestions(withActor);
const privateNotes = createTeacherPrivateNotes(withActor);
const textNotes = createTeacherTextNotes(withActor);
const progress = createTeacherReadingProgress(withActor);
const versionProgress = createTeacherVersionReadingProgress(withActor);
const studio = createTeacherStudio(withActor);
const criteria = createTeacherWorkingCriteria(withActor);
const conclusions = createWorkConclusions(withActor);
const comments = createCommentDelay(withActor);
const publishing = createCommentsPublishOnWorks(withActor);
const records = createConsultationRecords(withActor);
const defence = createWorkDefence(withActor);
const grades = createWorkGrade(withActor);
const returns = createReturnForRevision(withActor);
const rubric = createWorkRubric(withActor);
const rubricAid = createWorkRubricAid(withActor);
const assessment = createAssessmentPublication(withActor);
const sources = createTeacherSources(withActor);
const minutes = createConsultationMinutes(withActor);

const NODE = randomUUID();
const ANCHOR = {
  nodeId: NODE,
  quote: "tekst",
  prefix: "",
  suffix: "",
  startHint: 0,
  endHint: 5,
};

type Write = {
  /** Writes on the work of the reference; answers what the port answers. */
  readonly write: (ref: string, at: Scene) => Promise<unknown>;
  /** What a teacher then reads; absent when the write itself is its only trace. */
  readonly read: (ref: string) => Promise<unknown>;
};

const readDrafts = (ref: string) => comments.listDrafts(token, ref);
const readRecords = (ref: string) => records.list(token, ref);

/** In this order: a published draft must have been written, a return comes after the rest. */
const WRITES: Record<string, Write> = {
  "defence question": {
    write: (ref) => defenceQuestions.create(token, ref, "Izmišljeno pitanje?", null),
    read: (ref) => defenceQuestions.list(token, ref),
  },
  "private note": {
    write: (ref) => privateNotes.save(token, ref, NODE, "Izmišljena bilješka."),
    read: (ref) => privateNotes.list(token, ref),
  },
  "text note": {
    write: (ref) =>
      textNotes.create(token, ref, 1, {
        kind: "personal",
        state: "draft",
        anchor: ANCHOR,
        text: "Izmišljena bilješka.",
      }),
    read: (ref) => textNotes.list(token, ref, 1),
  },
  "read chapters": {
    write: (ref) => progress.save(token, ref, [NODE]),
    read: (ref) => progress.list(token, ref),
  },
  "read chapters of a version": {
    write: (ref) => versionProgress.save(token, ref, 1, [NODE]),
    read: (ref) => versionProgress.list(token, ref, 1),
  },
  studio: {
    write: (ref) => studio.save(token, ref, 0, JSON.stringify({ step: 1 })),
    read: (ref) => studio.get(token, ref),
  },
  "working criterion": {
    write: (ref) => criteria.save(token, ref, "topic", 1, "Izmišljena napomena."),
    read: (ref) => criteria.list(token, ref),
  },
  "conclusion draft": {
    write: (ref) => conclusions.saveDraft(token, ref, "Izmišljeni zaključak."),
    read: (ref) => conclusions.forTeacher(token, ref),
  },
  "comment draft": {
    write: (ref) => comments.createDraft(token, ref, "Izmišljeni komentar.", ANCHOR),
    read: readDrafts,
  },
  "comments of several works": {
    write: (ref, at) => publishing.publishOnWorks(token, at.assignment, [ref]),
    read: readDrafts,
  },
  "consultation record": {
    write: (ref) =>
      records.create(token, ref, {
        heldOn: new Date().toISOString().slice(0, 10),
        revision: 1,
        topic: "Izmišljena tema",
        agreement: "Izmišljeni dogovor",
      }),
    read: readRecords,
  },
  "defence round": {
    write: (ref) =>
      defence.act(token, ref, {
        round: 1,
        after: 0,
        kind: "open",
        body: "Izmišljeno pitanje?",
        anchor: ANCHOR,
        feedback: null,
      }),
    read: (ref) => defence.read(token, ref),
  },
  grade: {
    write: (ref) => grades.put(token, ref, { grade: "4", reason: null, publish: false }),
    read: (ref) => grades.history(token, ref),
  },
  "return for revision": {
    write: (ref) => returns.returnWork(token, ref, "Izmišljena napomena.", undefined),
    read: (ref) => grades.read(token, ref),
  },
};

/** Reads whose writes need more than one work: here only whom they answer. */
const READS: Record<string, (ref: string) => Promise<unknown>> = {
  rubric: (ref) => rubric.list(token, ref),
  "rubric aid": (ref) => rubricAid.list(token, ref),
  "state of the review": (ref) => comments.reviewState(token, ref),
  sources: (ref) => sources.guidance(token, ref),
  "confirmed records": (ref) => minutes.listConfirmations(token, ref),
  "conclusion state": (ref) => conclusions.stateForTeacher(token, ref),
};

/** Reads of the student who owns the work; an exercise never hides its names. */
const OWN_READS: Record<string, (ref: string) => Promise<unknown>> = {
  "published assessment": (ref) => assessment.read(world.student.token, ref),
  "round of the submission": (ref) => comments.submittedRound(world.student.token, ref),
};

async function labelIn({ assignment }: Scene): Promise<string> {
  const outcome = await submissions(token, [assignment]);
  if (outcome.status !== "ok") throw new Error(`the read ended with ${JSON.stringify(outcome)}`);
  const label = outcome.submissions.get(assignment)?.[0]?.documentId;
  if (label == null) throw new Error("the list holds no work");
  return label;
}

const statusOf = (answer: unknown) => (answer as { status?: unknown }).status;

beforeAll(async () => {
  await insertWorld(admin, world, scenes);
  await inOneTransaction(admin, async (client) => {
    await client.query("SELECT pg_catalog.set_config('app.session_token', $1, true)", [token]);
    await client.query("SELECT collaboration.set_anonymous_grading($1::uuid, true)", [
      hidden.assignment,
    ]);
  });
  for (const submitted of scenes) await submitWork(admin, world, submitted);
  await useLabels(admin, true);
});

afterAll(async () => {
  try {
    await useLabels(admin, false);
    await removeWorld(admin, world, scenes);
  } finally {
    await Promise.all([app.end(), admin.end()]);
  }
});

describe("writes on a work whose assignment hides the names", () => {
  it.each(Object.entries(WRITES))("%s: lands by the label only", async (name, { write, read }) => {
    const label = await labelIn(hidden);
    expect(label).not.toBe(hidden.document);
    const before = await read(label);

    const byRealId = await write(hidden.document, hidden);
    expect(byRealId).toEqual(await write(randomUUID(), hidden));
    expect(await read(label)).toEqual(before);

    const written = await write(label, hidden);
    expect(written).not.toEqual(byRealId);
    expect(JSON.stringify(written)).not.toContain(hidden.document);
    const after = await read(label);
    if (name !== "return for revision") expect(after).not.toEqual(before);
    expect(JSON.stringify(after)).not.toContain(hidden.document);
  });
});

describe("writes on a work whose assignment names its students", () => {
  it.each(Object.entries(WRITES))("%s: lands by the id, as before", async (_, { write }) => {
    const refused = await write(randomUUID(), open);
    const written = await write(open.document, open);
    expect(written).not.toEqual(refused);
    expect(statusOf(written)).not.toBe("unavailable");
  });
});

describe("reads of one work", () => {
  it.each(Object.entries(READS))("%s: answers the label only while hidden", async (_, read) => {
    const label = await labelIn(hidden);
    const unknown = await read(randomUUID());
    expect(await read(hidden.document)).toEqual(unknown);
    const answer = await read(label);
    expect(answer).not.toEqual(unknown);
    for (const real of [hidden.document, world.student.id]) {
      expect(JSON.stringify(answer)).not.toContain(real);
    }
    expect(await read(open.document)).not.toEqual(unknown);
  });
});

describe("reads of the student's own work", () => {
  it.each(Object.entries(OWN_READS))("%s: keeps its id while hidden", async (_, read) => {
    const unknown = await read(randomUUID());
    expect(await read(hidden.document)).not.toEqual(unknown);
    expect(await read(await labelIn(hidden))).toEqual(unknown);
  });
});
