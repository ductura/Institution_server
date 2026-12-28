// SL-1: the used space of a work's images, on the real RPCs over the shared pgTAP fixture. The
// bounds the route answers are the ones institution.add_work_attachment enforces: a work filled to
// exactly maxBytes or maxCount takes nothing more. All people and files are invented.
import { readFileSync } from "node:fs";

import { afterEach, beforeEach, expect, it } from "vitest";

import { createTestDatabase } from "../../../test-support/database/index.ts";
import {
  createWorkAttachments,
  type WithActor,
  WORK_ATTACHMENT_MAX_BYTES,
  WORK_ATTACHMENTS_MAX_BYTES,
  WORK_ATTACHMENTS_MAX_COUNT,
} from "../../database/index.ts";

import { createAttachments } from "./service.ts";

const FIXTURES = new URL("../../../db/main/tests/fixtures/", import.meta.url);
const STUDENT = "D".repeat(43); // Ana, owner of doc-a
const OTHER_STUDENT = "E".repeat(43); // Dora, in the same course
const TEACHER = "A".repeat(43); // Vesna, teacher of the course
const NO_SESSION = "Z".repeat(43);
const BOUNDS = { maxBytes: WORK_ATTACHMENTS_MAX_BYTES, maxCount: WORK_ATTACHMENTS_MAX_COUNT };

let db: Awaited<ReturnType<typeof createTestDatabase>>;
let assignment: string;

beforeEach(async () => {
  db = await createTestDatabase("main", { authority: true });
  await db.exec(readFileSync(new URL("institution.inc", FIXTURES), "utf8"));
  await db.exec(
    readFileSync(new URL("evidence-acceptance.inc", FIXTURES), "utf8").replace(
      /^\\ir institution\.inc\r?\n/mu,
      "",
    ),
  );
  const { rows } = await db.query<{ id: string }>(
    `SELECT p.assignment_id::text AS id FROM evidence.document d
       JOIN evidence.project p ON p.id = d.project_id WHERE d.id = 'doc-a'`,
  );
  assignment = rows[0]!.id;
});
afterEach(() => db.close());

const withActor: WithActor = async (token, run) => {
  await db.query("SELECT set_config('app.session_token', $1, true)", [token]);
  await db.exec("SET LOCAL ROLE ductus_app");
  try {
    return await run({
      async query<Row>(sql: string, args?: readonly unknown[]) {
        const { rows } = await db.query<Row>(sql, [...(args ?? [])]);
        return { rows, rowCount: rows.length };
      },
    });
  } finally {
    await db.exec("RESET ROLE");
  }
};
const port = createWorkAttachments(withActor);
const service = createAttachments(withActor, {
  put: () => Promise.reject(new Error("not used")),
  read: () => Promise.reject(new Error("not used")),
});
const add = (n: number, byteSize: number, mediaType = "image/png", token = STUDENT) =>
  port.add(token, {
    assignmentId: assignment,
    mediaType,
    byteSize,
    sha256: n.toString(16).padStart(64, "0"),
    storageRef: `izmisljeno-${n}`,
  });

it("counts every stored image once, SVG too, and only the caller's own", async () => {
  expect(await service.usage(STUDENT, assignment)).toEqual({
    status: "ok",
    body: { usedBytes: 0, count: 0, ...BOUNDS },
  });
  expect(await add(1, 2048)).toMatchObject({ status: "added", created: true });
  expect(await add(1, 2048)).toMatchObject({ status: "added", created: false });
  expect(await add(2, 95, "image/svg+xml")).toMatchObject({ status: "added", created: true });
  expect(await service.usage(STUDENT, assignment)).toEqual({
    status: "ok",
    body: { usedBytes: 2143, count: 2, ...BOUNDS },
  });
});

it("refuses a teacher, an unknown assignment and no session, and hides another student's images", async () => {
  expect(await add(1, 2048)).toMatchObject({ status: "added" });
  const unknown = "00000000-0000-4000-8000-00000000ffff";
  expect(await service.usage(TEACHER, assignment)).toEqual({ status: "not_found" });
  expect(await service.usage(STUDENT, unknown)).toEqual({ status: "not_found" });
  expect(await service.usage(NO_SESSION, assignment)).toEqual({ status: "unauthorized" });
  // Another student of the assignment reads their own work, never this one.
  const other = await service.usage(OTHER_STUDENT, assignment);
  expect(other).toEqual({ status: "ok", body: { usedBytes: 0, count: 0, ...BOUNDS } });
});

it("answers the byte bound the database enforces", async () => {
  const files = WORK_ATTACHMENTS_MAX_BYTES / WORK_ATTACHMENT_MAX_BYTES;
  for (let n = 1; n <= files; n += 1) {
    expect(await add(n, WORK_ATTACHMENT_MAX_BYTES)).toMatchObject({ status: "added" });
  }
  expect(await service.usage(STUDENT, assignment)).toMatchObject({
    body: { usedBytes: WORK_ATTACHMENTS_MAX_BYTES, count: files },
  });
  expect(await add(files + 1, 1)).toEqual({ status: "invalid_input" });
});

it("answers the count bound the database enforces", async () => {
  for (let n = 1; n <= WORK_ATTACHMENTS_MAX_COUNT; n += 1) {
    expect(await add(n, 1)).toMatchObject({ status: "added" });
  }
  expect(await service.usage(STUDENT, assignment)).toMatchObject({
    body: { usedBytes: WORK_ATTACHMENTS_MAX_COUNT, count: WORK_ATTACHMENTS_MAX_COUNT },
  });
  expect(await add(WORK_ATTACHMENTS_MAX_COUNT + 1, 1)).toEqual({ status: "invalid_input" });
});
