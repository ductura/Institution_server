// FUN-PLANER-SRV: the two routes of the milestones of a course assignment on a real server and
// pipeline, over a fake withActor that answers like the database (the SQL itself is
// db/main/tests/301-assignment-milestones.sql, the real database in
// assignment-milestones.pg.integration.test.ts): the course teacher reads and replaces the list,
// everyone else and a malformed id read 404, input outside the contract is 422 before the
// database, the database's ZD422 and ZD409 are 422 and 409, a throw or a row of another shape
// is 503. Invented tokens and texts only.
import { request as httpRequest } from "node:http";

import { afterEach, describe, expect, it } from "vitest";

import {
  createDatabases,
  createLayers,
  type Running,
  startServer,
  type TeachingRecord,
} from "../index.ts";

import { createAssignmentMilestonesRoutesFor } from "./index.ts";

const ASSIGNMENT = "00000000-0000-4000-8000-0000000f1a01";
const ORIGIN = "https://ductura.example.invalid";
const TEACHER = "izmisljeni-token-nastavnika-000000000000001";
const STUDENT = "izmisljeni-token-studenta-00000000000000001";
const SIGNED_OUT = "izmisljeni-token-odjavljen-0000000000000000";
const BROKEN = "izmisljeni-token-pokvaren-00000000000000000";
const MALFORMED_ROW = "izmisljeni-token-krivi-redak-00000000000000";

type Row = { id: string; position: number; title: string; description: string; dueAt: Date };
let stored: Row[] = [];
let calls: string[] = [];
let touches = 0;
let next = 0;
let refuseWith: string | null = null;
const fail = (code: string) => Object.assign(new Error(code), { code });

const withActor = (async (token: string, fn: (tx: unknown) => Promise<unknown>) => {
  if (token === SIGNED_OUT) throw fail("ZD401");
  if (token === BROKEN) throw new Error("down");
  return fn({
    async query(sql: string, params: unknown[] = []) {
      if (sql.includes("touch_current_session")) {
        touches += 1;
        return { rows: [{ touched: true }] };
      }
      calls.push(sql);
      if (token !== TEACHER && token !== MALFORMED_ROW) throw fail("ZD404");
      if (params[0] !== ASSIGNMENT) throw fail("ZD404");
      if (token === MALFORMED_ROW) {
        return { rows: [{ id: "x", position: 2, title: "T", description: "", dueAt: new Date() }] };
      }
      if (sql.includes("app.read_assignment_milestones($1::uuid)")) return { rows: stored };
      if (sql.includes("app.replace_assignment_milestones($1::uuid, $2::jsonb)")) {
        if (refuseWith !== null) throw fail(refuseWith);
        const sent = JSON.parse(params[1] as string) as {
          id?: string;
          title: string;
          description?: string;
          dueAt: string;
        }[];
        stored = sent.map((m, index) => ({
          id: m.id ?? `00000000-0000-4000-8000-0000000f1b${String(++next).padStart(2, "0")}`,
          position: index + 1,
          title: m.title,
          description: m.description ?? "",
          dueAt: new Date(m.dueAt),
        }));
        return { rows: stored };
      }
      throw new Error(`unexpected sql ${sql}`);
    },
  });
}) as never;

let server: Running | undefined;
afterEach(async () => {
  await server?.close();
  server = undefined;
  stored = [];
  calls = [];
  touches = 0;
  recorded.length = 0;
  next = 0;
  refuseWith = null;
});

// KONZ-NASTAVA-SRV: what the route handed the action record (token, action, kind, subject).
const recorded: unknown[][] = [];
const recordTeaching: TeachingRecord = (token, _response, ...rest) => {
  recorded.push([token, ...rest]);
};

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
    routes: createAssignmentMilestonesRoutesFor({ withActor }, recordTeaching),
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

const url = (id = ASSIGNMENT) => `/api/v1/teacher/assignments/${id}/milestones`;
const put = (token: string | undefined, milestones: unknown, id = ASSIGNMENT) =>
  call("PUT", url(id), token, JSON.stringify({ milestones }));
const LIST = [
  {
    title: "Izmišljeni nacrt",
    description: "Izmišljeni opis.",
    dueAt: "2026-12-05T22:59:00+01:00",
  },
  { title: "Izmišljeno poglavlje", dueAt: "2026-12-19T12:00:00Z" },
];

describe("milestones of a course assignment over HTTP", () => {
  it("lets the course teacher read and replace the list, in the contract's shape", async () => {
    expect(await call("GET", url(), TEACHER)).toEqual({ status: 200, body: { milestones: [] } });
    const replaced = await put(TEACHER, LIST);
    expect(replaced).toEqual({
      status: 200,
      body: {
        milestones: [
          {
            id: "00000000-0000-4000-8000-0000000f1b01",
            title: "Izmišljeni nacrt",
            description: "Izmišljeni opis.",
            dueAt: "2026-12-05T21:59:00.000Z",
          },
          {
            id: "00000000-0000-4000-8000-0000000f1b02",
            title: "Izmišljeno poglavlje",
            description: "",
            dueAt: "2026-12-19T12:00:00.000Z",
          },
        ],
      },
    });
    expect(await call("GET", url(), TEACHER)).toEqual(replaced);
    // An empty list removes every milestone.
    expect(await put(TEACHER, [])).toEqual({ status: 200, body: { milestones: [] } });
  });

  it("answers 401 without a live session", async () => {
    expect((await call("GET", url())).status).toBe(401);
    expect((await put(undefined, LIST)).status).toBe(401);
    expect((await call("GET", url(), SIGNED_OUT)).body.code).toBe("unauthorized");
    expect((await put(SIGNED_OUT, LIST)).status).toBe(401);
  });

  it("is the same 404 for a stranger, an unknown and a malformed assignment id", async () => {
    for (const [token, id] of [
      [STUDENT, ASSIGNMENT],
      [TEACHER, "00000000-0000-4000-8000-0000000003ff"],
    ] as const) {
      expect(await call("GET", url(id), token)).toMatchObject({
        status: 404,
        body: { code: "not_found" },
      });
      expect(await put(token, LIST, id)).toMatchObject({
        status: 404,
        body: { code: "not_found" },
      });
    }
    calls = [];
    for (const id of ["nije-uuid", ASSIGNMENT.toUpperCase()]) {
      expect((await call("GET", url(id), TEACHER)).status).toBe(404);
      expect((await put(TEACHER, LIST, id)).status).toBe(404);
    }
    // A malformed id never reaches the database.
    expect(calls).toEqual([]);
  });

  it("refuses another media type (415) and a body that is not JSON (400) without a call", async () => {
    expect(
      (await call("PUT", url(), TEACHER, JSON.stringify({ milestones: LIST }), "text/plain"))
        .status,
    ).toBe(415);
    expect(await call("PUT", url(), TEACHER, '{"milestones":')).toMatchObject({
      status: 400,
      body: { code: "invalid_json" },
    });
    expect(calls).toEqual([]);
  });

  it("refuses input outside the contract with 422 before the database", async () => {
    const one = LIST[1]!;
    const bad: unknown[] = [
      undefined,
      "x",
      [{ ...one, title: "" }],
      [{ ...one, title: "a".repeat(201) }],
      [{ ...one, description: "b".repeat(2001) }],
      [{ ...one, dueAt: "2026-12-19T12:00:00" }],
      [{ ...one, dueAt: "sutra" }],
      [{ ...one, id: "nije-uuid" }],
      [{ ...one, submits: "topic_text" }],
      [{ title: "Bez roka" }],
      [{ ...one, title: "Izmišljeni\u0000naslov" }],
      Array.from({ length: 21 }, () => one),
    ];
    for (const milestones of bad) {
      expect(await put(TEACHER, milestones)).toMatchObject({
        status: 422,
        body: { code: "invalid_input" },
      });
    }
    expect(
      await call("PUT", url(), TEACHER, JSON.stringify({ milestones: [], other: 1 })),
    ).toMatchObject({ status: 422 });
    expect(calls).toEqual([]);
    expect(
      (
        await put(
          TEACHER,
          Array.from({ length: 20 }, () => one),
        )
      ).status,
    ).toBe(200);
  });

  it("maps the database's refusals: ZD422 is 422, ZD409 is 409", async () => {
    refuseWith = "ZD422";
    expect(await put(TEACHER, LIST)).toMatchObject({
      status: 422,
      body: { code: "invalid_input" },
    });
    refuseWith = "ZD409";
    expect(await put(TEACHER, LIST)).toMatchObject({ status: 409, body: { code: "conflict" } });
  });

  it("answers 503 for a throw and for a row of another shape", async () => {
    expect(await call("GET", url(), BROKEN)).toMatchObject({
      status: 503,
      body: { code: "unavailable" },
    });
    expect((await put(BROKEN, LIST)).status).toBe(503);
    expect((await call("GET", url(), MALFORMED_ROW)).status).toBe(503);
  });

  it("counts an accepted PUT as session activity, and nothing else", async () => {
    await call("GET", url(), TEACHER);
    await put(TEACHER, [{ title: "" }]);
    await put(STUDENT, LIST);
    refuseWith = "ZD409";
    await put(TEACHER, LIST);
    refuseWith = null;
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(touches).toBe(0);
    expect(recorded).toEqual([]);
    expect((await put(TEACHER, LIST)).status).toBe(200);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(touches).toBe(1);
    // An accepted PUT replaces the milestones and their due dates: one deadline_changed.
    expect(recorded).toEqual([[TEACHER, "deadline_changed", "assignment", ASSIGNMENT]]);
  });
});
