import { createHash, randomUUID } from "node:crypto";

import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  createMySubmissionConfirmationCodeReader,
  createResearchAttachments,
  createShownSubmissionsReader,
  createTeacherDeclarationConversationReader,
  createTeacherSubmissionNotesReader,
  createTeacherSubmissionReader,
  createTeacherSubmissionVersion,
  createTeacherSubmittedVersion,
  createTeacherWork,
  createWithActor,
  createWorkAttachments,
  createWorkDrawings,
  createWorkLanguages,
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

// ARH-S8c-3d: one work and one submission as their teacher opens them, on the real functions and as
// the runtime role. While an assignment hides the names a work opens only by its label; its real id
// gets the answer of an id that names nothing. All data is random and synthetic.
const ADMIN_URL =
  process.env.DATABASE_URL ?? "postgres://ductus:ductus-local-only@127.0.0.1:54329/ductura";
requireLoopbackDatabaseUrl(ADMIN_URL, "this test deletes the rows it wrote");

const world = newWorld();
const { teacher, student, scene } = world;
const hidden = scene("hidden");
const waiting = scene("waiting");
const open = scene("open");
const renewed = scene("renewed");
const anonymousPicture = scene("anonymous-picture");
const namedPicture = scene("named-picture");
const scenes = [hidden, waiting, open, renewed, anonymousPicture, namedPicture];

const admin = new pg.Pool({ connectionString: ADMIN_URL, max: 2 });
const app = new pg.Pool({ connectionString: process.env.APP_DATABASE_URL ?? "", max: 2 });
const withActor = createWithActor(app);
const submissions = createShownSubmissionsReader(withActor);
const works = createTeacherWork(withActor);

type Refs = { readonly document: string; readonly student: string };

/** What the teacher was shown in the list of the scene's assignment. */
async function shownIn({ assignment }: Scene): Promise<Refs> {
  const outcome = await submissions(teacher.token, [assignment]);
  if (outcome.status !== "ok") throw new Error(`the read ended with ${JSON.stringify(outcome)}`);
  const row = outcome.submissions.get(assignment)?.[0];
  if (row?.documentId == null) throw new Error("the list holds no work");
  return { document: row.documentId, student: row.studentId };
}

const asTeacher = (statement: string, values: readonly unknown[]) =>
  inOneTransaction(admin, async (client) => {
    await client.query("SELECT pg_catalog.set_config('app.session_token', $1, true)", [
      teacher.token,
    ]);
    await client.query(statement, [...values]);
  });

const token = teacher.token;
const submissionDetail = createTeacherSubmissionReader(withActor);
const submissionVersion = createTeacherSubmissionVersion(withActor);
const submittedVersion = createTeacherSubmittedVersion(withActor);
const languages = createWorkLanguages(withActor);
const notes = createTeacherSubmissionNotesReader(withActor);
const codes = createMySubmissionConfirmationCodeReader(withActor);
const attachments = createResearchAttachments(withActor);
const drawings = createWorkDrawings(withActor);
const conversation = createTeacherDeclarationConversationReader(withActor);
const images = createWorkAttachments(withActor);

/** Every read of one work, by the reference the caller holds. */
const READS: Record<string, (at: Scene, refs: Refs) => Promise<unknown>> = {
  work: (_, refs) => works.get(token, refs.document),
  "submission detail": (at, refs) => submissionDetail(token, at.assignment, refs.student),
  "submission version": (_, refs) => submissionVersion.get(token, refs.document, 1),
  "submitted version": (_, refs) => submittedVersion.get(token, refs.document, 1),
  "work language": (at, refs) =>
    languages.readWorkLanguageForDocument(token, at.assignment, refs.document),
  notes: (at, refs) => notes(token, at.assignment, refs.student),
  "confirmation code": (at, refs) => codes.teacherRead(token, at.assignment, refs.student),
  "research attachments": (at, refs) => attachments.list(token, at.assignment, refs.student),
  drawings: (at, refs) => drawings.list(token, at.assignment, refs.student),
  conversation: (at, refs) => conversation(token, at.assignment, refs.student, randomUUID()),
};

beforeAll(async () => {
  await insertWorld(admin, world, scenes);
  await admin.query(
    `INSERT INTO identity.person_name (user_id, institution_id, given_name, family_name)
     VALUES ($1, $2, $3, $4)`,
    [student.id, world.institution, NAME.given, NAME.family],
  );
  for (const { assignment } of [hidden, waiting, anonymousPicture]) {
    await asTeacher("SELECT collaboration.set_anonymous_grading($1::uuid, true)", [assignment]);
  }
  for (const submitted of [hidden, open]) await submitWork(admin, world, submitted);
});

afterAll(async () => {
  try {
    await removeWorld(admin, world, scenes);
  } finally {
    await Promise.all([app.end(), admin.end()]);
  }
});

/** An image the student put in the text of the scene's work; its bytes are not read here. */
async function addImage({ assignment }: Scene): Promise<string> {
  const outcome = await images.add(student.token, {
    assignmentId: assignment,
    mediaType: "image/png",
    byteSize: 100,
    sha256: createHash("sha256").update(randomUUID()).digest("hex"),
    storageRef: `test/${randomUUID()}`,
  });
  if (outcome.status !== "added") throw new Error(`the image was refused: ${outcome.status}`);
  return outcome.attachment.id;
}

async function submitImage(at: Scene): Promise<string> {
  const attachmentId = await addImage(at);
  expect(await images.read(teacher.token, attachmentId)).toMatchObject({ status: "not_found" });
  const body = JSON.stringify({ type: "doc", content: [{ type: "image", attachmentId }] });
  await submitWork(admin, world, at, body);
  expect(await images.read(teacher.token, await addImage(at))).toMatchObject({
    status: "not_found",
  });
  return attachmentId;
}

/** Whether the reader's copy of the image has to leave out what names its author. */
async function imageWithheld(reader: string, image: string): Promise<boolean> {
  const outcome = await images.read(reader, image);
  if (outcome.status !== "read") throw new Error(`the image was refused: ${outcome.status}`);
  return outcome.attachment.namesWithheld;
}

/** Reads that open the work of a label. */
const OPEN_BY_LABEL = [
  "work",
  "submission detail",
  "submission version",
  "submitted version",
  "work language",
  "notes",
  "confirmation code",
];
/** Reads that stay closed until the names are revealed. */
const CLOSED = ["research attachments", "drawings", "conversation"];

const real = (at: Scene): Refs => ({ document: at.document, student: student.id });
const unknown = (): Refs => ({ document: randomUUID(), student: randomUUID() });
const read = (name: string, at: Scene, refs: Refs) => READS[name]!(at, refs);

const NAME = { given: "Izmišljeno", family: "Prezime" };
/** What a read of an open work says about the person, and what the hidden one says instead. */
const WITHHELD: Record<string, readonly [string, string]> = {
  work: [`"studentName":"${NAME.given} ${NAME.family}"`, '"studentName":null'],
  "submission detail": ['"late":false', '"late":null'],
};

/** The answer as text, with the references of its scene written the same for every scene. */
const answer = (value: unknown, at: Scene, refs: Refs) =>
  JSON.stringify(value)
    .replaceAll(at.assignment, "assignment")
    .replaceAll(refs.document, "document")
    .replaceAll(refs.student, "student");

it("compares every read", () => {
  expect([...OPEN_BY_LABEL, ...CLOSED].sort()).toEqual(Object.keys(READS).sort());
});

describe("a work of an assignment that hides the names", () => {
  it.each(OPEN_BY_LABEL)("opens by its label and names nobody: %s", async (name) => {
    const label = await shownIn(hidden);
    const shown = await read(name, hidden, label);
    const plain = answer(await read(name, open, real(open)), open, real(open));

    for (const hiddenValue of [hidden.document, student.id, NAME.given, NAME.family]) {
      expect(JSON.stringify(shown)).not.toContain(hiddenValue);
    }
    // The answer of an open work, but for the references and what is withheld.
    const [said, instead] = WITHHELD[name] ?? ["", ""];
    expect(plain).toContain(said);
    expect(answer(shown, hidden, label)).toBe(plain.replace(said, instead));
    expect(shown).not.toEqual(await read(name, hidden, unknown()));
  });

  it.each(Object.keys(READS))("answers the real id like an unknown one: %s", async (name) => {
    expect(await read(name, hidden, real(hidden))).toEqual(await read(name, hidden, unknown()));
  });

  it.each(CLOSED)("keeps closed until the names are shown: %s", async (name) => {
    const label = await shownIn(hidden);
    expect(await read(name, hidden, label)).toEqual({ status: "not_found" });
  });
});

it.each(["research attachments", "drawings"])("opens in an open assignment: %s", async (name) => {
  expect(await read(name, open, real(open))).toMatchObject({ status: "read" });
});

it("withholds the author of an image from the teacher while the names are hidden", async () => {
  const image = await submitImage(anonymousPicture);
  expect(await imageWithheld(teacher.token, image)).toBe(true);
  expect(await imageWithheld(student.token, image)).toBe(false);
  expect(await imageWithheld(teacher.token, await submitImage(namedPicture))).toBe(false);
});

it("answers the real id again once the names are revealed", async () => {
  const label = await shownIn(waiting);
  expect(label.document).not.toBe(waiting.document);
  expect(await read("drawings", waiting, label)).toEqual({ status: "not_found" });
  const image = await submitImage(waiting);
  expect(await imageWithheld(teacher.token, image)).toBe(true);

  await asTeacher("SELECT collaboration.publish_assessment($1, 0, '[]', 'Izmišljeno.')", [
    waiting.document,
  ]);
  await asTeacher("SELECT collaboration.put_work_grade($1, '4', NULL, true)", [waiting.document]);
  await asTeacher("SELECT collaboration.reveal_anonymous_grading($1::uuid)", [waiting.assignment]);

  expect(await imageWithheld(teacher.token, image)).toBe(false);
  for (const refs of [label, real(waiting)]) {
    expect(await read("work", waiting, refs)).toMatchObject({
      status: "ok",
      work: { documentId: waiting.document, studentId: student.id },
    });
    expect(await read("drawings", waiting, refs)).toMatchObject({ status: "read" });
  }
});

it("answers a label of an earlier hiding like an unknown one", async () => {
  const hide = (on: boolean) =>
    asTeacher("SELECT collaboration.set_anonymous_grading($1::uuid, $2)", [renewed.assignment, on]);
  await hide(true);
  const earlier = await shownIn(renewed);
  expect(await read("work", renewed, earlier)).toMatchObject({ status: "ok" });
  await hide(false);
  await hide(true);

  const current = await shownIn(renewed);
  expect(current.document).not.toBe(earlier.document);
  expect(current.student).not.toBe(earlier.student);
  expect(await read("work", renewed, current)).toMatchObject({ status: "ok" });
  for (const name of Object.keys(READS)) {
    expect(await read(name, renewed, earlier), name).toEqual(await read(name, renewed, unknown()));
  }
});

it("answers as before while the labels are off", async () => {
  await useLabels(admin, false);
  try {
    expect(await read("work", hidden, real(hidden))).toMatchObject({
      status: "ok",
      work: { documentId: hidden.document, studentId: student.id },
    });
    expect(await read("submission detail", hidden, real(hidden))).toMatchObject({
      status: "ok",
      body: { studentId: student.id, late: false },
    });
  } finally {
    await useLabels(admin, true);
  }
});
