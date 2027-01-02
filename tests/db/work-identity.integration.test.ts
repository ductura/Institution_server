import { type ChildProcess, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { fileURLToPath } from "node:url";

import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { SERVER_NODE_FLAGS } from "../../scripts/build/index.ts";
import { ROUTES, TO_SWITCH, WORK_IDENTITY } from "../../server/contracts/index.ts";
import { requireLoopbackDatabaseUrl } from "./loopback-database-url.ts";
import {
  inOneTransaction,
  insertWorld,
  newWorld,
  removeWorld,
  type Scene,
  submitWork,
  type World,
} from "./work-ref-fixture.ts";

// ARH-S8c-3b: which id the answers really carry. The real server/server.ts runs beside this
// test and a teacher reads every GET route of the contract, in a course whose assignment is graded anonymously and
// in one whose assignment is not. Under anonymous grading only a route that WORK_IDENTITY still
// plans to switch may answer with the real id of the work or of the student. The other course shows
// that the search finds these ids where they are written. All data is random and synthetic.
const ADMIN_URL =
  process.env.DATABASE_URL ?? "postgres://ductus:ductus-local-only@127.0.0.1:54329/ductura";
requireLoopbackDatabaseUrl(ADMIN_URL, "this test deletes the rows it wrote");

const ORIGIN = "https://ductura.invalid";
const ROOT = fileURLToPath(new URL("../..", import.meta.url));

let server: ChildProcess | undefined;
let port = 0;

/** Starts the real entry on a free port and resolves once it announced it. */
function startServer(): Promise<number> {
  const child = spawn(process.execPath, [...SERVER_NODE_FLAGS, `${ROOT}server/server.ts`], {
    cwd: ROOT,
    env: { ...process.env, APP_ORIGIN: ORIGIN, PORT: "0", HOST: "127.0.0.1" },
    stdio: ["ignore", "pipe", "ignore"],
  });
  server = child;
  return new Promise((resolve, reject) => {
    let output = "";
    // Read to the end of the test, so that the pipe never fills.
    child.stdout.on("data", (chunk: Buffer) => {
      if (port !== 0) return;
      output += String(chunk);
      const line = output.split("\n").find((text) => text.includes('"server.listening"'));
      if (line?.endsWith("}") !== true) return;
      port = (JSON.parse(line) as { readonly port: number }).port;
      resolve(port);
    });
    child.on("exit", (code) => reject(new Error(`the server ended with ${code}`)));
  });
}

async function stopServer(): Promise<void> {
  const child = server;
  if (child === undefined || child.exitCode !== null) return;
  const ended = new Promise((resolve) => child.once("exit", resolve));
  child.kill("SIGTERM");
  await ended;
}

const admin = new pg.Pool({ connectionString: ADMIN_URL, max: 2 });

type Course = { readonly world: World; readonly scene: Scene };
const newCourse = (name: string): Course => {
  const world = newWorld();
  return { world, scene: world.scene(name) };
};
const hidden = newCourse("hidden");
const open = newCourse("open");

/** The ids put in the path of a request: the real ones, or the labels the teacher is shown. */
type Refs = { readonly document: string; readonly student: string };
const realIds = ({ world, scene }: Course): Refs => ({
  document: scene.document,
  student: world.student.id,
});
let labels: Refs;

type Route = (typeof ROUTES)[number];
type Schema = {
  readonly $ref?: string;
  readonly const?: string;
  readonly pattern?: string;
  readonly anyOf?: readonly Schema[];
};
type Parameter = {
  readonly name: string;
  readonly in: string;
  readonly required?: boolean;
  readonly schema: Schema;
};
const contract = JSON.parse(
  readFileSync(new URL("../../openapi/v1.json", import.meta.url), "utf8"),
) as {
  readonly paths: Readonly<
    Record<string, { readonly get?: { readonly parameters?: readonly Parameter[] } }>
  >;
};

/** What a parameter that names nothing of the course gets: the first of these that it accepts. */
const fillers = (days: number, digit: string) => {
  const instant = new Date(Date.now() - days * 86_400_000).toISOString();
  return [
    `00000000-0000-4000-8000-00000000000${digit}`,
    instant.slice(0, 10),
    instant,
    digit,
    "2026/2027",
    "a".repeat(64),
    `1.${"a".repeat(43)}`,
    "tables",
  ];
};
/** A range starts before it ends, so `from` has its own values. */
const FROM = fillers(7, "1");
const OTHER = fillers(0, "2");

function filler(name: string, schema: Schema): string {
  if (schema.const !== undefined) return schema.const;
  if (schema.anyOf?.[0] !== undefined) return filler(name, schema.anyOf[0]);
  const pattern = new RegExp(schema.pattern ?? "", "u");
  const values = name === "from" ? FROM : OTHER;
  return values.find((value) => pattern.test(value)) ?? values[0]!;
}

/** The URL of `route` with the ids of `course` and with every parameter the route requires. */
function urlOf(route: Route, course: Course, refs: Refs): string {
  const { world, scene } = course;
  const ids: Readonly<Record<string, string>> = {
    documentId: refs.document,
    studentId: refs.student,
    assignmentId: scene.assignment,
    courseId: world.course,
    role: "teacher",
    "works/id": refs.document,
    "assignments/id": scene.assignment,
    "courses/id": world.course,
    "students/id": refs.student,
    // A pair of versions, the first before the second.
    fromRevision: "1",
    toRevision: "2",
    // A list the server knows; the route refuses an unknown name with 422.
    lists: "tables",
  };
  const parameters = contract.paths[route.path]?.get?.parameters ?? [];
  const valueOf = (name: string) =>
    ids[name] ??
    filler(name, parameters.find((parameter) => parameter.name === name)?.schema ?? {});
  const path = route.path.replace(
    /([^/]+)\/\{([A-Za-z]+)\}/gu,
    (_, parent: string, name: string) => `${parent}/${ids[`${parent}/${name}`] ?? valueOf(name)}`,
  );
  const query = new URLSearchParams(
    parameters
      .filter((parameter) => parameter.in === "query" && parameter.required === true)
      .map(({ name }): [string, string] => [name, valueOf(name)]),
  );
  return query.size > 0 ? `${path}?${query}` : path;
}

type Answer = { readonly status: number; readonly text: string };

/** A same-site GET of the browser, or the given write. A live connection is closed after a moment; what came is kept. */
function get(
  path: string,
  token: string,
  write?: { readonly method: "PUT"; readonly body: string },
): Promise<Answer> {
  return new Promise((resolve, reject) => {
    const headers = {
      cookie: `__Host-ductus_session=${token}`,
      origin: ORIGIN,
      "sec-fetch-site": "same-origin",
      ...(write && { "content-type": "application/json" }),
    };
    const { method = "GET", body } = write ?? {};
    const to = { host: "127.0.0.1", port, path, method, headers, agent: false };
    const req = httpRequest(to, (res) => {
      const chunks: Buffer[] = [];
      const done = () => {
        clearTimeout(timer);
        resolve({
          status: res.statusCode ?? 0,
          text: JSON.stringify(res.headers) + Buffer.concat(chunks).toString("utf8"),
        });
      };
      const live = String(res.headers["content-type"]).startsWith("text/event-stream");
      const timer = live ? setTimeout(() => res.destroy(), 500) : undefined;
      res.on("data", (chunk: Buffer) => chunks.push(chunk));
      res.on("close", done);
      res.on("error", () => undefined);
    });
    req.on("error", reject);
    req.end(body);
  });
}

type Seen = {
  readonly id: string;
  readonly status: number;
  readonly work: boolean;
  readonly student: boolean;
  readonly submission: boolean;
  /** The exact minute of the submission. */
  readonly minute: boolean;
  /** The answer without the parts every request has anew. */
  readonly answer: string;
};

/** The body after the headers that `get` puts in front, without the id of the request. */
const bodyOf = (text: string) =>
  text.slice(text.indexOf("}") + 1).replace(/"requestId":"[^"]*"/u, "");

type Submitted = { readonly id: string; readonly minute: string };

/** The recorded submission of the course: its real id and its minute, as an answer writes it. */
async function submissionOf({ scene }: Course): Promise<Submitted> {
  const { rows } = await admin.query<{ id: string; at: Date }>(
    "SELECT id, requested_at AS at FROM evidence.submission WHERE assignment_id = $1",
    [scene.assignment],
  );
  expect(rows).toHaveLength(1);
  return { id: rows[0]!.id, minute: rows[0]!.at.toISOString().slice(0, "2026-01-01T00:00".length) };
}

/** Reads every GET route as the teacher and says which answers carry a real id or the minute. */
async function readAll(course: Course, refs: Refs): Promise<Seen[]> {
  const real = realIds(course);
  const submitted = await submissionOf(course);
  const seen: Seen[] = [];
  const next = ROUTES.filter((route) => route.method === "GET").values();
  const worker = async () => {
    for (const route of next) {
      const path = urlOf(route, course, refs);
      const { status, text } = await get(path, course.world.teacher.token);
      seen.push({
        id: route.id,
        status,
        work: text.includes(real.document),
        student: text.includes(real.student),
        submission: text.includes(submitted.id),
        minute: text.includes(submitted.minute),
        answer: bodyOf(text),
      });
    }
  };
  await Promise.all([worker(), worker(), worker(), worker()]);
  return seen;
}

const idsOf = (seen: readonly Seen[]) => seen.map(({ id }) => id).toSorted();

const planned = new Set<string>(TO_SWITCH.flatMap((group) => WORK_IDENTITY[group]));
// A conversation names its members, so its work is what the list leaves out; a test below reads it.
const named = new Set<string>([...WORK_IDENTITY.named, "messages.conversations.get"]);
/** The answers that carry an id or a submission minute their route may not write while the assignment hides the names. */
const forbidden = (seen: readonly Seen[]) =>
  seen.filter(
    ({ id, work, student, submission, minute }) =>
      !planned.has(id) && (work || submission || minute || (student && !named.has(id))),
  );

/** They need a citation to look up or an assignment for practice, which this course does not have. */
const NEEDS_MORE = [
  "citations.enrich.get",
  "citations.verify-existence.get",
  "teacher.practice-feedback.get",
];

/** The switched reads whose path names one work or one student of the assignment. */
const SWITCHED_READS: readonly string[] = ROUTES.filter(
  ({ id, method, path }) =>
    method === "GET" &&
    [...WORK_IDENTITY.label, ...WORK_IDENTITY.closed].some((switched) => switched === id) &&
    /\{(documentId|studentId)\}|works\/\{id\}/u.test(path),
).map(({ id }) => id);

/** Of them, the ones this scene has something to answer for. */
const ANSWER_THE_LABEL = [
  "institution.work-work-language.get",
  "teacher.consultation-record-confirmations.get",
  "teacher.declaration-fourth.get",
  "teacher.defence-questions.get",
  "teacher.late-submissions.get",
  "teacher.private-notes.get",
  "teacher.reading-progress.get",
  "teacher.source-guidance-entries.get",
  "teacher.source-guidance-records.get",
  "teacher.source-guidance.get",
  "teacher.studio.get",
  "teacher.submission-confirmation-code.get",
  "teacher.submission-contents.get",
  "teacher.submission-detail-second.get",
  "teacher.submission-history-second.get",
  "teacher.submission-history-third.get",
  "teacher.submission-notes.get",
  "teacher.submission-receipt-second.get",
  "teacher.submission-reflections.get",
  "teacher.text-notes.get",
  "teacher.two-mentors.get",
  "teacher.work-citation-style-second.get",
  "teacher.work-citation-style.get",
  "teacher.work-conclusion-draft.get",
  "teacher.work-conclusion.get",
  "teacher.work-grade.get",
  "teacher.work-rubric-aids.get",
  "teacher.work-rubric.get",
  "teacher.work-submission-citation-styles.get",
  "teacher.work.get",
  "teacher.working-criteria.get",
  "work.agreements.get",
  "work.ai-transfers.get",
  "work.assistant-match.get",
  "work.autotyper-flag.get",
  "work.changes-since-review-structured.get",
  "work.changes-since-review.get",
  "work.citation-style.get",
  "work.comment-drafts.get",
  "work.consultation-records.get",
  "work.consultation-slot-details.get",
  "work.consultation-slots.get",
  "work.consultation-tasks.get",
  "work.defence.get",
  "work.direct-edit.get",
  "work.event-disputes.get",
  "work.event-explanations.get",
  "work.export-rules.get",
  "work.export-text.get",
  "work.imports.get",
  "work.input-rhythm-setting.get",
  "work.input-rhythm.get",
  "work.interview.get",
  "work.messages.get",
  "work.milestone-plan.get",
  "work.milestone-states.get",
  "work.milestone-versions.get",
  "work.milestones.get",
  "work.origin-composition-second.get",
  "work.origin-composition.get",
  "work.origin-segments.get",
  "work.origin-shares.get",
  "work.origin-thresholds-second.get",
  "work.origin-thresholds.get",
  "work.page-shape.get",
  "work.prep.get",
  "work.reading-notes.get",
  "work.record-state.get",
  "work.replay-drawing-versions.get",
  "work.replay-moments.get",
  "work.report-exclusions.get",
  "work.retention.get",
  "work.review-flags.get",
  "work.revision-due.get",
  "work.revision-plan-marks.get",
  "work.revision-plans.get",
  "work.rules-at-start.get",
  "work.seen-by-student.get",
  "work.similarity.get",
  "work.source-checks.get",
  "work.studio-assessments.get",
  "work.studio-exchange.get",
  "work.submission-acceptance.get",
  "work.teacher-notes.get",
  "work.versions-second.get",
  "work.voice-comments.get",
];

let withReal: Seen[];
let withLabels: Seen[];
let inOpen: Seen[];
let withUnknown: Seen[];

/** A conversation of the teacher and the student about the work, begun a day before it is submitted. */
async function insertConversation({ world, scene }: Course): Promise<void> {
  await inOneTransaction(admin, async (client) => {
    const id = randomUUID();
    await client.query(
      `INSERT INTO institution.conversation (id, institution_id, kind, created_by, context_work_id, created_at)
       VALUES ($1, $2, 'group', $3, $4, now() - interval '1 day')`,
      [id, world.institution, world.teacher.id, scene.document],
    );
    await client.query(
      `INSERT INTO institution.conversation_member (conversation_id, institution_id, user_id)
       VALUES ($1, $2, $3), ($1, $2, $4)`,
      [id, world.institution, world.teacher.id, world.student.id],
    );
  });
}

beforeAll(async () => {
  for (const { world, scene } of [hidden, open]) await insertWorld(admin, world, [scene]);
  await inOneTransaction(admin, async (client) => {
    const { world, scene } = hidden;
    await client.query("SELECT pg_catalog.set_config('app.session_token', $1, true)", [
      world.teacher.token,
    ]);
    await client.query("SELECT collaboration.set_anonymous_grading($1::uuid, true)", [
      scene.assignment,
    ]);
    const { rows } = await client.query<Refs>(
      `SELECT (SELECT shown_id FROM collaboration.shown_work_refs(ARRAY[$1]::text[])) AS document,
              (SELECT shown_id::text FROM collaboration.anonymous_grading_shown_ids($2::uuid, ARRAY[$3]::uuid[])) AS student`,
      [scene.document, scene.assignment, world.student.id],
    );
    labels = rows[0]!;
  });
  for (const { world, scene } of [hidden, open]) await submitWork(admin, world, scene);
  for (const course of [hidden, open]) await insertConversation(course);

  await startServer();
  withReal = await readAll(hidden, realIds(hidden));
  withLabels = await readAll(hidden, labels);
  inOpen = await readAll(open, realIds(open));
  withUnknown = await readAll(hidden, { document: randomUUID(), student: randomUUID() });
}, 120_000);

afterAll(async () => {
  try {
    await stopServer();
    for (const { world, scene } of [hidden, open]) await removeWorld(admin, world, [scene]);
  } finally {
    await admin.end();
  }
}, 60_000);

describe("the ids in the answers of the real server", () => {
  it("every read got an answer of its route", () => {
    for (const seen of [withReal, withLabels, inOpen, withUnknown]) {
      expect(seen.length).toBeGreaterThan(300);
      expect(idsOf(seen.filter(({ status }) => status === 401 || status === 429))).toEqual([]);
      // Every other request was well formed, so the route itself answered.
      expect(idsOf(seen.filter(({ status }) => status === 422))).toEqual(NEEDS_MORE);
    }
  });

  it("without anonymous grading the search finds the ids in the answers", () => {
    // What this scene has; a route switched in a later part adds its data here.
    expect(idsOf(inOpen.filter(({ work }) => work))).toEqual(
      expect.arrayContaining([
        "messages.conversations.get",
        "teacher.course-students.get",
        "teacher.pending-summary-second.get",
        "teacher.pending-summary.get",
        "teacher.submissions-third.get",
        "teacher.submissions.get",
        "teacher.work.get",
      ]),
    );
    expect(idsOf(inOpen.filter(({ student }) => student))).toEqual(
      expect.arrayContaining([
        "teacher.assignment-follow-up-second.get",
        "teacher.assignment-follow-up.get",
        "teacher.assignment-overview-second.get",
        "teacher.assignment-overview.get",
        "teacher.course-students.get",
        "teacher.submissions-third.get",
        "teacher.submissions.get",
        "teacher.work.get",
      ]),
    );
    expect(idsOf(inOpen.filter(({ submission }) => submission))).toEqual(
      expect.arrayContaining([
        "teacher.submission-history-second.get",
        "teacher.submission-history.get",
        "teacher.submission-history-third.get",
        "teacher.submissions-third.get",
        "teacher.work-submission-citation-styles.get",
        "work.submission-acceptance.get",
      ]),
    );
    expect(idsOf(inOpen.filter(({ minute }) => minute))).toEqual(
      expect.arrayContaining([
        "teacher.submissions-third.get",
        "teacher.submissions.get",
        "work.versions-second.get",
        "work.versions.get",
      ]),
    );
  });

  it("under anonymous grading only a route that is yet to be switched writes a real id or the submission minute", () => {
    expect(idsOf(forbidden(withReal))).toEqual([]);
    expect(idsOf(forbidden(withLabels))).toEqual([]);
  });

  it("a switched route answers a real id as an id that names nothing", () => {
    const answers = (seen: readonly Seen[]) =>
      SWITCHED_READS.map((id) => {
        const { status, answer } = seen.find((read) => read.id === id)!;
        return { id, status, answer };
      });
    expect(answers(withReal)).toEqual(answers(withUnknown));
    // With similarity disabled the route never looks up a work. For a real id,
    // a label and an unknown id it must return only the same switch state.
    for (const seen of [withReal, withLabels, withUnknown]) {
      const read = seen.find(({ id }) => id === "work.similarity.get")!;
      expect(read.status).toBe(200);
      expect(JSON.parse(read.answer)).toEqual({ state: "off" });
    }
    // Other reads of a work out of reach have always answered with 403 or 404.
    const non404 = withReal
      .filter(({ id, status }) => SWITCHED_READS.includes(id) && status !== 404)
      .map(({ id, status }) => [id, status]);
    expect(Object.fromEntries(non404)).toEqual({
      "institution.work-work-language.get": 403,
      "live.document.get": 403,
      "teacher.work.live.get": 403,
      "work.consultation-slot-details.get": 403,
      "work.consultation-slots.get": 403,
      "work.interview-pdf.get": 403,
      "work.interview.get": 403,
      "work.similarity.get": 200,
    });
  });

  it("a switched route answers the label of one work with the labels", () => {
    const answered = withLabels.filter(
      ({ id, status }) => SWITCHED_READS.includes(id) && status === 200,
    );
    expect(idsOf(answered)).toEqual(ANSWER_THE_LABEL);
    expect(answered.find(({ id }) => id === "teacher.work.get")?.answer).toContain(labels.student);
  });

  it("a conversation names its members, so under anonymous grading not its work", async () => {
    const contextsOf = async ({ world }: Course) => {
      const { status, text } = await get("/api/v1/conversations", world.teacher.token);
      expect(status).toBe(200);
      expect(text).toContain(world.student.id);
      const { conversations } = JSON.parse(bodyOf(text)) as {
        conversations: { context: unknown }[];
      };
      return { text, contexts: conversations.map(({ context }) => context) };
    };
    const shown = await contextsOf(hidden);
    expect(shown.contexts).toEqual([null]);
    expect(shown.text).not.toContain(labels.document);
    expect((await contextsOf(open)).contexts).toEqual([
      expect.objectContaining({ kind: "work", workId: open.scene.document }),
    ]);
  });

  it("a switched list answers with the labels, and its first version refuses", async () => {
    const { world, scene } = hidden;
    const read = (path: string) =>
      get(`/api/v1/teacher/assignments/${scene.assignment}/${path}`, world.teacher.token);
    const shown = await read("submissions-v3");
    expect(shown.status).toBe(200);
    expect(shown.text).toContain(labels.document);
    expect(shown.text).toContain(labels.student);
    // The submission has a label as well: a value for the actions, not a permanent id.
    const submitted = await submissionOf(hidden);
    expect(shown.text).toMatch(/"submissionId":"[0-9a-f-]{36}"/u);
    expect(shown.text).not.toContain(submitted.id);
    expect((await read("submissions")).status).toBe(503);
    for (const list of ["overview", "follow-up"]) {
      const second = await read(`${list}-v2`);
      expect(second.status).toBe(200);
      expect(second.text).toContain(labels.student);
      expect((await read(list)).status).toBe(503);
    }
    const pending = await get("/api/v1/teacher/pending-summary-v2", world.teacher.token);
    expect(pending.status).toBe(200);
    expect(pending.text).toContain(labels.document);
    expect((await get("/api/v1/teacher/pending-summary", world.teacher.token)).status).toBe(503);
  });

  it("a switched read of versions leaves the minute out, and its first version refuses", async () => {
    const read = (path: string) =>
      get(`/api/v1/works/${labels.document}/${path}`, hidden.world.teacher.token);
    const second = await read("versions-v2");
    expect(second.status).toBe(200);
    expect(JSON.parse(bodyOf(second.text)).versions).toContainEqual({
      kind: "submission",
      revision: 1,
      savedMinute: null,
      afterDeadline: null,
    });
    expect((await read("versions")).status).toBe(503);
  });

  it("a round of the history is named by the label the other routes give the submission", async () => {
    const { token } = hidden.world.teacher;
    const read = async (path: string) => {
      const { status, text } = await get(`/api/v1/${path}`, token);
      expect(status).toBe(200);
      return { text, body: JSON.parse(bodyOf(text)) as Record<string, unknown> };
    };
    const history = await read(
      `teacher/assignments/${hidden.scene.assignment}/students/${labels.student}/submission-history-v3`,
    );
    const styles = await read(`teacher/works/${labels.document}/submissions/citation-styles`);
    const acceptance = await read(`works/${labels.document}/submission-acceptance`);
    const { submissionId } = acceptance.body as { submissionId: string };
    expect(submissionId).toMatch(/^[0-9a-f-]{36}$/u);
    // Exactly these fields: no id of the event, no time.
    expect(history.body).toEqual({
      withheld: true,
      events: [{ kind: "submission", attempt: 1, revision: 1, receipt: null, submissionId }],
    });
    expect(styles.text).toContain(`"${submissionId}"`);
    expect(history.text).not.toContain((await submissionOf(hidden)).id);
  });

  it("a submission is accepted by the id the teacher is shown, never by the real one", async () => {
    const path = `/api/v1/works/${labels.document}/submission-acceptance`;
    const { token } = hidden.world.teacher;
    const submitted = await submissionOf(hidden);
    const shown = JSON.parse(bodyOf((await get(path, token)).text)) as { submissionId: string };
    expect(shown.submissionId).toMatch(/^[0-9a-f-]{36}$/u);
    expect(shown.submissionId).not.toBe(submitted.id);

    const accept = (submissionId: string) =>
      get(path, token, { method: "PUT", body: JSON.stringify({ submissionId }) });
    const refused = await accept(submitted.id);
    expect(refused.status).toBe(409);
    expect(refused.text).not.toContain(shown.submissionId);
    const accepted = await accept(shown.submissionId);
    expect(accepted.status).toBe(200);
    expect(accepted.text).toContain(shown.submissionId);
    expect(accepted.text).not.toContain(submitted.id);
  });
});
