import { randomUUID } from "node:crypto";

import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  createAssessmentPublication,
  createReturnForRevision,
  createShownSubmissionsReader,
  createWithActor,
  createWorkConclusions,
  createWorkMilestones,
  createWorkRubric,
} from "../../server/database/index.ts";
import { requireLoopbackDatabaseUrl } from "./loopback-database-url.ts";
import {
  inOneTransaction,
  insertWorld,
  newWorld,
  removeWorld,
  submitWork,
  useLabels,
} from "./work-ref-fixture.ts";

// ARH-S8c-3e: the teacher's actions that name the submission they were shown, on the real functions
// and as the runtime role, while the assignment hides the names. The label names the work; the real
// id is an unknown one, the submission is named by its label as well, and no answer or error tells
// a real id. All data is random and synthetic.
const ADMIN_URL =
  process.env.DATABASE_URL ?? "postgres://ductus:ductus-local-only@127.0.0.1:54329/ductura";
requireLoopbackDatabaseUrl(ADMIN_URL, "this test deletes the rows it wrote");

const world = newWorld();
const { student, teacher } = world;
const { token } = teacher;
const hidden = world.scene("hidden");
const scenes = [hidden];
const TO_APPROVE = randomUUID();
const TO_REVISE = randomUUID();

const admin = new pg.Pool({ connectionString: ADMIN_URL, max: 2 });
const app = new pg.Pool({ connectionString: process.env.APP_DATABASE_URL ?? "", max: 2 });
const withActor = createWithActor(app);

const assessment = createAssessmentPublication(withActor);
const conclusions = createWorkConclusions(withActor);
const milestones = createWorkMilestones(withActor);
const returns = createReturnForRevision(withActor);
const rubric = createWorkRubric(withActor);

type Shown = { readonly submission: string; readonly revision: number };
type Action = (ref: string, shown: Shown) => Promise<unknown>;

const TEXT = "Izmišljeno.";

/** The revision of the saved draft; one sequence numbers the drafts of all works. */
let draftRev = 1;

/** In this order: a package needs the draft before it, and a return comes after the rest. */
const ACTIONS: Record<string, Action> = {
  "rubric level": (ref, { submission }) => rubric.save(token, ref, "topic", 1, TEXT, submission),
  "conclusion draft": async (ref, { submission }) => {
    const saved = await conclusions.saveDraftAt(token, ref, TEXT, null, submission);
    if (saved.status === "ok") draftRev = saved.state.draft?.rev ?? draftRev;
    return saved;
  },
  "conclusion package": (ref, { submission }) =>
    conclusions.publishPackage(token, ref, draftRev, submission),
  assessment: (ref, { submission }) =>
    assessment.publish(token, ref, {
      rubricVersion: 0,
      selectedLevels: [],
      feedback: TEXT,
      expectedSubmissionId: submission,
    }),
  "assessments of several works": (ref, { submission }) =>
    assessment.publishDrafts(
      token,
      hidden.assignment,
      0,
      [{ documentId: ref, feedback: TEXT }],
      [submission],
    ),
  "milestone approval": (ref, { revision }) =>
    milestones.approve(token, ref, TO_APPROVE, TEXT, revision),
  "milestone revision": (ref, { revision }) =>
    milestones.requestRevision(token, ref, TO_REVISE, TEXT, undefined, revision),
  "return for revision": (ref, { submission }) =>
    returns.returnWork(token, ref, TEXT, undefined, submission),
};

/** These name the shown state by the revision, the others by the submission. */
const BY_REVISION = ["milestone approval", "milestone revision"];

let label = "";
let submission = "";
let shown: Shown = { submission: "", revision: 1 };
const other = (): Shown => ({ submission: randomUUID(), revision: 7 });

/** What the port answers or throws, with every field a log or a response could carry. */
async function told(answer: Promise<unknown>): Promise<unknown> {
  try {
    return { answer: await answer };
  } catch (error) {
    return Object.assign({ message: (error as Error).message }, error);
  }
}

/** The kind of the outcome, whether the port returns it or throws it. */
function kindOf(outcome: unknown): unknown {
  const { answer, code } = outcome as { answer?: Record<string, unknown>; code?: unknown };
  return code ?? answer?.status ?? answer?.kind ?? "ok";
}

function expectNoName(outcome: unknown): void {
  const text = JSON.stringify(outcome);
  for (const real of [hidden.document, student.id, submission]) expect(text).not.toContain(real);
}

beforeAll(async () => {
  await insertWorld(admin, world, scenes);
  await inOneTransaction(admin, async (client) => {
    await client.query(
      `INSERT INTO institution.work_milestone (id, institution_id, assignment_id, position, title)
       VALUES ($1, $3, $4, 1, 'Nacrt'), ($2, $3, $4, 2, 'Drugi nacrt')`,
      [TO_APPROVE, TO_REVISE, world.institution, hidden.assignment],
    );
    await client.query("SELECT pg_catalog.set_config('app.session_token', $1, true)", [token]);
    await client.query("SELECT collaboration.set_anonymous_grading($1::uuid, true)", [
      hidden.assignment,
    ]);
  });
  await submitWork(admin, world, hidden);
  for (const milestone of [TO_APPROVE, TO_REVISE]) {
    await milestones.submit(student.token, hidden.document, milestone);
  }
  const { rows } = await admin.query<{ id: string }>(
    "SELECT id FROM evidence.submission WHERE assignment_id = $1",
    [hidden.assignment],
  );
  submission = rows[0]!.id;
  await useLabels(admin, true);
  const outcome = await createShownSubmissionsReader(withActor)(token, [hidden.assignment]);
  if (outcome.status !== "ok") throw new Error(`the read ended with ${JSON.stringify(outcome)}`);
  const row = outcome.submissions.get(hidden.assignment)?.[0];
  label = row?.documentId ?? "";
  shown = { submission: row?.submissionId ?? "", revision: 1 };
});

afterAll(async () => {
  try {
    await useLabels(admin, false);
    await removeWorld(admin, world, scenes);
  } finally {
    await Promise.all([app.end(), admin.end()]);
  }
});

describe("actions on a shown submission while the names are hidden", () => {
  it.each(Object.entries(ACTIONS))("%s: works by the label only", async (name, act) => {
    expect(label).toMatch(/./u);
    expect(label).not.toBe(hidden.document);
    expect(shown.submission).toMatch(/./u);
    expect(shown.submission).not.toBe(submission);

    const byRealId = await told(act(hidden.document, shown));
    expect(byRealId).toEqual(await told(act(randomUUID(), shown)));
    expectNoName(byRealId);

    const stale = await told(act(label, other()));
    expect(["ZD409", "conflict"]).toContain(kindOf(stale));
    expectNoName(stale);
    if (!BY_REVISION.includes(name)) {
      const byRealSubmission = await told(act(label, { submission, revision: 1 }));
      expect(kindOf(byRealSubmission)).toBe(kindOf(stale));
      expectNoName(byRealSubmission);
    }

    const done = await told(act(label, shown));
    expect(["ok", "saved", "returned"]).toContain(kindOf(done));
    expectNoName(done);
  });
});
