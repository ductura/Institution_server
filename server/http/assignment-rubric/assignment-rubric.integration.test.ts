// SRV-V17-RUBRIC-DEF: the rubric routes on a real server and pipeline, over a fake
// withActor that answers like the database (the SQL itself is db/main/tests/250-assignment-rubric.sql):
// a teacher reads and adds versions, a student reads (the six default criteria while none is set),
// everyone else reads 404, a stale version is 409, input outside the contract is 422, and nobody
// reads a mark, a number or a grade.
import { request as httpRequest } from "node:http";

import { afterEach, describe, expect, it, vi } from "vitest";

import { WORKING_CRITERION_IDS } from "../../contracts/index.ts";
import { defaultRubricCriteria } from "../../database/index.ts";
import {
  createDatabases,
  createLayers,
  type Running,
  startServer,
  type TeachingRecord,
} from "../index.ts";

import { createAssignmentRubricRoutesFor } from "./index.ts";

const ASSIGNMENT = "00000000-0000-4000-8000-0000000000a1";
const OTHER = "00000000-0000-4000-8000-0000000000a2";
const ORIGIN = "https://ductura.example.invalid";
const TEACHER = "izmisljeni-token-nastavnika-000000000000001";
const STUDENT = "izmisljeni-token-studenta-00000000000000001";
const STRANGER = "izmisljeni-token-stranca-000000000000000001";
const SIGNED_OUT = "izmisljeni-token-odjavljen-0000000000000000";
const BROKEN = "izmisljeni-token-pokvaren-00000000000000000";

const level = { label: "Dobro", descriptor: "Izmišljeni opis." };
const criterion = (id: string) => ({
  id,
  title: `Izmišljeni ${id}`,
  levels: [level, level, level],
});

type Row = { version: number; criteria: unknown[] };
const stored = new Map<string, Row>();
// OC-4: what the last publish sent as the scale (null: none was sent), as the database would keep it.
const sentScale = new Map<string, string | null>();
let touches = 0;
const roles: Record<string, string> = { [TEACHER]: "teacher", [STUDENT]: "student" };
const refuse = (code: string) => Object.assign(new Error(code), { code });

const withActor = (async (token: string, fn: (tx: unknown) => Promise<unknown>) => {
  if (token === SIGNED_OUT) throw refuse("ZD401");
  if (token === BROKEN) throw new Error("down");
  return fn({
    async query(sql: string, params: unknown[] = []) {
      const id = params[0] as string;
      const role = roles[token];
      const allowed = (want: string) => {
        if (role !== want || id !== ASSIGNMENT) throw refuse("ZD404");
      };
      if (sql.includes("read_assignment_rubric_teacher")) {
        allowed("teacher");
        return { rows: stored.has(id) ? [stored.get(id)] : [] };
      }
      if (sql.includes("read_assignment_rubric_student")) {
        allowed("student");
        return { rows: stored.has(id) ? [stored.get(id)] : [] };
      }
      if (sql.includes("read_assignment_rubric_scale")) {
        allowed(params[1] as string);
        const scale = JSON.parse(sentScale.get(id) ?? "[]") as unknown[];
        return { rows: stored.has(id) ? [{ version: stored.get(id)!.version, scale }] : [] };
      }
      if (sql.includes("publish_scaled_assignment_rubric")) {
        allowed("teacher");
        const latest = stored.get(id)?.version ?? 0;
        if (params[1] !== latest) throw refuse("ZD409");
        const row = { version: latest + 1, criteria: JSON.parse(params[2] as string) as unknown[] };
        stored.set(id, row);
        sentScale.set(id, params[3] as string | null);
        return { rows: [row] };
      }
      if (sql.includes("assignment_rubric_stats")) {
        allowed("teacher");
        return {
          rows: [
            { version: 1, criterionId: "a", levelLow: 1, levelMiddle: 0, levelHigh: 2, works: 3 },
            { version: 1, criterionId: "b", levelLow: 0, levelMiddle: 0, levelHigh: 0, works: 0 },
          ],
        };
      }
      if (sql.includes("list_assignment_rubric_changes")) {
        if (role === undefined || id !== ASSIGNMENT || role !== params[1]) throw refuse("ZD404");
        const change = {
          id: "00000000-0000-4000-8000-0000000000c1",
          fromVersion: 1,
          toVersion: 2,
          changedAt: new Date("2026-12-19T10:00:00Z"),
          added: ["c"],
          removed: [],
          reworded: ["a"],
        };
        return {
          rows: [
            role === "teacher"
              ? { ...change, carriedMarks: 4, droppedMarks: 1 }
              : { ...change, carriedMarks: null, droppedMarks: null },
          ],
        };
      }
      if (sql.includes("touch_current_session")) {
        touches += 1;
        return { rows: [{ touched: true }] };
      }
      throw new Error(`unexpected sql ${sql}`);
    },
  });
}) as never;

let server: Running | undefined;
const recordTeaching = vi.fn<TeachingRecord>();
const recorded = () => recordTeaching.mock.calls.map((call) => call.slice(2));
afterEach(async () => {
  recordTeaching.mockClear();
  await server?.close();
  server = undefined;
  stored.clear();
  sentScale.clear();
  touches = 0;
});

async function call(
  method: "GET" | "PUT",
  path: string,
  token?: string,
  body?: string,
  type = "application/json",
) {
  server ??= await startServer({
    host: "127.0.0.1",
    port: 0,
    layers: createLayers({ expectedOrigin: ORIGIN }),
    databases: createDatabases(),
    routes: createAssignmentRubricRoutesFor({ withActor }, recordTeaching),
  });
  return new Promise<{ status: number; body: Record<string, unknown> }>((resolve, reject) => {
    const headers: Record<string, string> = {};
    if (token !== undefined) headers.cookie = `__Host-ductus_session=${token}`;
    if (method === "PUT") {
      Object.assign(headers, {
        origin: ORIGIN,
        "sec-fetch-site": "same-origin",
        "content-type": type,
      });
    }
    const req = httpRequest(
      { host: "127.0.0.1", port: server!.port, path, method, headers },
      (res) => {
        let text = "";
        res.setEncoding("utf8");
        res.on("data", (chunk: string) => (text += chunk));
        res.on("end", () => resolve({ status: res.statusCode ?? 0, body: JSON.parse(text) }));
      },
    );
    req.on("error", reject);
    req.end(body);
  });
}
const teacherUrl = (id: string) => `/api/v1/teacher/assignments/${id}/rubric`;
const studentUrl = (id: string) => `/api/v1/student/assignments/${id}/rubric`;
const put = (
  token: string | undefined,
  expectedVersion: number,
  criteria: unknown[],
  id = ASSIGNMENT,
) => call("PUT", teacherUrl(id), token, JSON.stringify({ expectedVersion, criteria }));

describe("assignment rubric statistics and changes (RUBRIKA-STATISTIKA-SRV)", () => {
  const stats = `/api/v1/teacher/assignments/${ASSIGNMENT}/rubric/stats`;
  const teacherChanges = `/api/v1/teacher/assignments/${ASSIGNMENT}/rubric/changes`;
  const studentChanges = `/api/v1/student/assignments/${ASSIGNMENT}/rubric/changes`;

  it("gives the teacher counts per criterion and nothing else", async () => {
    const answer = await call("GET", stats, TEACHER);
    expect(answer.status).toBe(200);
    expect(answer.body).toEqual({
      version: 1,
      criteria: [
        { criterionId: "a", levelLow: 1, levelMiddle: 0, levelHigh: 2, works: 3 },
        { criterionId: "b", levelLow: 0, levelMiddle: 0, levelHigh: 0, works: 0 },
      ],
    });
  });

  it("gives the teacher the record with the counts and the student the record without them", async () => {
    const teacher = await call("GET", teacherChanges, TEACHER);
    expect(teacher.status).toBe(200);
    expect(teacher.body).toEqual({
      changes: [
        {
          id: "00000000-0000-4000-8000-0000000000c1",
          fromVersion: 1,
          toVersion: 2,
          changedAt: "2026-12-19T10:00:00.000Z",
          added: ["c"],
          removed: [],
          reworded: ["a"],
          carriedMarks: 4,
          droppedMarks: 1,
        },
      ],
    });
    const student = await call("GET", studentChanges, STUDENT);
    expect(student.status).toBe(200);
    expect(JSON.stringify(student.body)).not.toMatch(/carried|dropped/u);
  });

  it("answers the same 404 to the wrong side, a stranger, an unknown and a malformed assignment, 401 without a session", async () => {
    expect((await call("GET", stats, STUDENT)).status).toBe(404);
    expect((await call("GET", stats, STRANGER)).status).toBe(404);
    // Each record route serves its own side only, with no invented counts for the other.
    expect((await call("GET", teacherChanges, STUDENT)).status).toBe(404);
    expect((await call("GET", studentChanges, TEACHER)).status).toBe(404);
    expect((await call("GET", teacherChanges, STRANGER)).status).toBe(404);
    expect((await call("GET", studentChanges.replace(ASSIGNMENT, OTHER), STUDENT)).status).toBe(
      404,
    );
    expect(
      (await call("GET", teacherChanges.replace(ASSIGNMENT, "nije-uuid"), TEACHER)).status,
    ).toBe(404);
    expect((await call("GET", stats)).status).toBe(401);
    expect((await call("GET", stats, BROKEN)).status).toBe(503);
  });
});

describe("assignment rubric", () => {
  it("defaults to exactly the working criteria of the mentor, in their order", () => {
    expect(defaultRubricCriteria().map((c) => c.id)).toEqual([...WORKING_CRITERION_IDS]);
  });

  it("counts an accepted PUT as session activity, and nothing else", async () => {
    await call("GET", teacherUrl(ASSIGNMENT), TEACHER);
    await put(TEACHER, 0, []); // refused: 422
    await put(TEACHER, 5, [criterion("a")]); // refused: 409
    await put(STUDENT, 0, [criterion("a")]); // refused: 404
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(touches).toBe(0);
    expect(recordTeaching).not.toHaveBeenCalled(); // reads and refusals record nothing
    expect((await put(TEACHER, 0, [criterion("a")])).status).toBe(200);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(touches).toBe(1);
    // KONZ-NASTAVA-SRV: the accepted PUT is one change of the criteria of the assignment.
    expect(recorded()).toEqual([["criteria_changed", "assignment", ASSIGNMENT]]);
    expect(recordTeaching.mock.calls[0]?.[0]).toBe(TEACHER);
  });

  it("is empty for the teacher and the six default criteria for the student while none is set", async () => {
    expect(await call("GET", teacherUrl(ASSIGNMENT), TEACHER)).toEqual({
      status: 200,
      body: { version: 0, criteria: [] },
    });
    const answer = await call("GET", studentUrl(ASSIGNMENT), STUDENT);
    expect(answer.status).toBe(200);
    expect(answer.body.version).toBe(0);
    expect((answer.body.criteria as { id: string; levels: unknown[] }[]).map((c) => c.id)).toEqual([
      "topic",
      "structure",
      "sources",
      "method",
      "language",
      "formatting",
    ]);
    expect(
      (answer.body.criteria as { levels: unknown[] }[]).every((c) => c.levels.length === 3),
    ).toBe(true);
  });

  it("adds versions and shows the latest to the student, without any number or grade", async () => {
    expect(await put(TEACHER, 0, [criterion("tema"), criterion("izvori")])).toMatchObject({
      status: 200,
      body: { version: 1 },
    });
    expect((await put(TEACHER, 1, [criterion("metoda")])).body.version).toBe(2);
    const seen = await call("GET", studentUrl(ASSIGNMENT), STUDENT);
    expect(seen).toEqual({ status: 200, body: { version: 2, criteria: [criterion("metoda")] } });
    expect(JSON.stringify(seen.body)).not.toMatch(/points|score|grade|weight|mark/u);
    // Two accepted PUTs are two records; the student's read is none.
    expect(recorded()).toEqual([
      ["criteria_changed", "assignment", ASSIGNMENT],
      ["criteria_changed", "assignment", ASSIGNMENT],
    ]);
  });

  it("answers 409 for a stale version and stores nothing", async () => {
    await put(TEACHER, 0, [criterion("tema")]);
    expect((await put(TEACHER, 0, [criterion("drugi")])).status).toBe(409);
    expect(stored.get(ASSIGNMENT)!.version).toBe(1);
    // Only the first PUT is recorded; the stale one is refused.
    expect(recorded()).toEqual([["criteria_changed", "assignment", ASSIGNMENT]]);
  });

  it("answers 422 for input outside the contract, and nothing reaches the database", async () => {
    const extra = { ...criterion("a"), points: 3 };
    const twoLevels = { ...criterion("a"), levels: [level, level] };
    for (const bad of [
      [],
      [extra],
      [twoLevels],
      [{ ...criterion("a"), id: "A b" }],
      Array.from({ length: 13 }, (_, n) => criterion(`c${n}`)),
    ]) {
      expect((await put(TEACHER, 0, bad)).status).toBe(422);
    }
    expect(
      (
        await call(
          "PUT",
          teacherUrl(ASSIGNMENT),
          TEACHER,
          JSON.stringify({ expectedVersion: 0, criteria: [criterion("a")], extra: 1 }),
        )
      ).status,
    ).toBe(422);
    expect(
      (
        await call(
          "PUT",
          teacherUrl(ASSIGNMENT),
          TEACHER,
          JSON.stringify({ expectedVersion: -1, criteria: [criterion("a")] }),
        )
      ).status,
    ).toBe(422);
    const nul = { ...criterion("a"), title: "a\u0000b" };
    expect((await put(TEACHER, 0, [nul])).status).toBe(422);
    expect(stored.size).toBe(0);
    expect(recordTeaching).not.toHaveBeenCalled();
  });

  it("answers 415 and 400 for a wrong media type and broken JSON", async () => {
    expect((await call("PUT", teacherUrl(ASSIGNMENT), TEACHER, "x", "text/plain")).status).toBe(
      415,
    );
    expect((await call("PUT", teacherUrl(ASSIGNMENT), TEACHER, "{")).status).toBe(400);
  });

  it("answers the same 404 to a stranger, to the wrong side, to an unknown and to a malformed assignment", async () => {
    await put(TEACHER, 0, [criterion("tema")]);
    const reads = [
      call("GET", teacherUrl(ASSIGNMENT), STUDENT),
      call("GET", studentUrl(ASSIGNMENT), TEACHER),
      call("GET", teacherUrl(ASSIGNMENT), STRANGER),
      call("GET", studentUrl(ASSIGNMENT), STRANGER),
      call("GET", teacherUrl(OTHER), TEACHER),
      call("GET", studentUrl(OTHER), STUDENT),
      call("GET", teacherUrl("nije-uuid"), TEACHER),
      put(STUDENT, 1, [criterion("a")]),
      put(STRANGER, 1, [criterion("a")]),
      put(TEACHER, 0, [criterion("a")], OTHER),
    ];
    const answers = await Promise.all(reads);
    expect(answers.map((a) => a.status)).toEqual(Array(10).fill(404));
    expect(new Set(answers.map((a) => a.body.code)).size).toBe(1);
    expect(stored.get(ASSIGNMENT)!.version).toBe(1);
    // Only the set-up PUT is recorded; every refused request after it is not.
    expect(recorded()).toEqual([["criteria_changed", "assignment", ASSIGNMENT]]);
  });

  it("answers 401 without a session or with a signed-out one, and 503 when the database fails", async () => {
    expect((await call("GET", teacherUrl(ASSIGNMENT))).status).toBe(401);
    expect((await call("GET", studentUrl(ASSIGNMENT), SIGNED_OUT)).status).toBe(401);
    expect((await put(undefined, 0, [criterion("a")])).status).toBe(401);
    expect((await call("GET", studentUrl(ASSIGNMENT), BROKEN)).status).toBe(503);
    expect((await put(BROKEN, 0, [criterion("a")])).status).toBe(503);
    expect(recordTeaching).not.toHaveBeenCalled();
  });
});

describe("assignment rubric scale (OC-4)", () => {
  const scaleOf = (side: "teacher" | "student", id = ASSIGNMENT) =>
    `/api/v1/${side}/assignments/${id}/rubric/scale`;
  const putScale = (expectedVersion: number, scale: unknown) =>
    call(
      "PUT",
      teacherUrl(ASSIGNMENT),
      TEACHER,
      JSON.stringify({ expectedVersion, criteria: [criterion("a"), criterion("b")], scale }),
    );
  const entry = { id: "a", weight: 30, points: [0, 2.5, 1000] };

  it("shows both sides what the teacher wrote, and computes nothing from it", async () => {
    const empty = { status: 200, body: { version: 0, scale: [] } };
    expect(await call("GET", scaleOf("teacher"), TEACHER)).toEqual(empty);
    expect(await call("GET", scaleOf("student"), STUDENT)).toEqual(empty);
    const scale = [entry, { id: "b", weight: 100, points: null }];
    const answer = await putScale(0, scale);
    expect(answer).toEqual({
      status: 200,
      body: { version: 1, criteria: [criterion("a"), criterion("b")] },
    });
    const seen = { status: 200, body: { version: 1, scale } };
    expect(await call("GET", scaleOf("teacher"), TEACHER)).toEqual(seen);
    expect(await call("GET", scaleOf("student"), STUDENT)).toEqual(seen);
  });

  it("tells the database apart a body without a scale and an empty one", async () => {
    expect((await put(TEACHER, 0, [criterion("a")])).status).toBe(200);
    expect(sentScale.get(ASSIGNMENT)).toBeNull();
    expect((await putScale(1, [])).status).toBe(200);
    expect(sentScale.get(ASSIGNMENT)).toBe("[]");
  });

  it("answers 422 for a scale outside the bounds, and stores nothing", async () => {
    for (const bad of [
      null,
      {},
      [{ ...entry, id: "c" }],
      [entry, entry],
      [{ ...entry, weight: 0 }],
      [{ ...entry, weight: 101 }],
      [{ ...entry, weight: 1.5 }],
      [{ ...entry, weight: "30" }],
      [{ ...entry, points: [1, 2] }],
      [{ ...entry, points: [1, 2, 3, 4] }],
      [{ ...entry, points: [-1, 2, 3] }],
      [{ ...entry, points: [1, 2, 1000.1] }],
      [{ ...entry, points: [1, 2.25, 3] }],
      [{ ...entry, points: [1, null, 3] }],
      [{ id: "a", weight: null, points: null }],
      [{ id: "a", weight: 3 }],
      [{ ...entry, sum: 5 }],
    ]) {
      expect((await putScale(0, bad)).status, JSON.stringify(bad)).toBe(422);
    }
    expect(stored.size).toBe(0);
    expect(recordTeaching).not.toHaveBeenCalled();
  });

  it("answers the same 404 to the wrong side, a stranger, an unknown and a malformed assignment, 401 without a session", async () => {
    await putScale(0, [entry]);
    const answers = await Promise.all([
      call("GET", scaleOf("teacher"), STUDENT),
      call("GET", scaleOf("student"), TEACHER),
      call("GET", scaleOf("teacher"), STRANGER),
      call("GET", scaleOf("student"), STRANGER),
      call("GET", scaleOf("teacher", OTHER), TEACHER),
      call("GET", scaleOf("student", "nije-uuid"), STUDENT),
    ]);
    expect(answers.map((a) => a.status)).toEqual(Array(6).fill(404));
    expect(new Set(answers.map((a) => a.body.code)).size).toBe(1);
    expect((await call("GET", scaleOf("teacher"))).status).toBe(401);
    expect((await call("GET", scaleOf("student"), SIGNED_OUT)).status).toBe(401);
    expect((await call("GET", scaleOf("student"), BROKEN)).status).toBe(503);
  });
});
