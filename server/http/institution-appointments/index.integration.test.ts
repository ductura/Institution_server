// ARH-D1: the appointment routes on a real server with the real pipeline. The database is a
// stand-in that answers each statement the route sends; who may, the audit rows and the 404 of
// another institution's person are proven against PostgreSQL in index.pg.integration.test.ts.
// Every vector a socket can reach is sent as its bytes; a refusal before the database leaves it
// unasked. All values are invented.
import { readFileSync } from "node:fs";
import { connect } from "node:net";

import { afterEach, describe, expect, it, vi } from "vitest";

import type {
  AccessListResult,
  AccessListRow,
  ActorTransaction,
  WithActor,
} from "../../database/index.ts";
import { createDatabases, createLayers, startServer, type Running } from "../index.ts";

import { createInstitutionAppointmentRoutes } from "./index.ts";

type Vector = {
  name: string;
  request: {
    params?: Record<string, string>;
    query?: Record<string, string>;
    headers: Record<string, string>;
    body?: unknown;
    rawBody?: string;
  };
  response: { status: number; body: Record<string, unknown> };
};
const vectorsOf = (id: string): Vector[] =>
  (
    JSON.parse(
      readFileSync(new URL(`../../contracts/vectors/${id}.json`, import.meta.url), "utf8"),
    ) as { vectors: Vector[] }
  ).vectors;

type Kind = "admin" | "engineer" | "revocation";
const ROUTE: Record<Kind, { id: string; path: (userId: string) => string }> = {
  admin: {
    id: "institution.admin-appointment.post",
    path: (id) => `/api/v1/institution/admin/people/${id}/admin-appointment`,
  },
  engineer: {
    id: "institution.network-engineer-appointment.post",
    path: (id) => `/api/v1/institution/admin/people/${id}/network-engineer-appointment`,
  },
  revocation: {
    id: "institution.network-engineer-revocation.post",
    path: (id) => `/api/v1/institution/admin/people/${id}/network-engineer-revocation`,
  },
};
const LIST_ID = "institution.appointments.get";
const LIST_PATH = "/api/v1/institution/admin/appointments";
const ORIGIN = vectorsOf(ROUTE.admin.id)[0]!.request.headers.origin!;

type Step = { rows: Record<string, unknown>[] } | { error: unknown };
const ADMIN: Step = { rows: [{ userId: "a0000000-0000-4000-8000-000000000001", admin: true }] };
const TEACHER: Step = { rows: [{ userId: "a0000000-0000-4000-8000-000000000002", admin: false }] };
const NO_SESSION: Step = { rows: [{ userId: null, admin: false }] };
const sqlError = (code: string): Step => ({ error: Object.assign(new Error(code), { code }) });
const outcome = (value: unknown): Step => ({ rows: [{ outcome: value }] });
const FOUND: Step = { rows: [{ found: true, mentorships: [], committees: [], courses: [] }] };
const NOT_HERE: Step = { rows: [{ found: false, mentorships: [], committees: [], courses: [] }] };

let server: Running | undefined;
let script: Step[] = [];
const statements: { sql: string; args: readonly unknown[] }[] = [];
const actors: unknown[] = [];
const activity: string[] = [];
const read = vi.fn<(token: string) => Promise<AccessListResult>>();
const record = vi.fn(() => ({ ok: true as const, value: {} as never }));

const withActor: WithActor = async (token, run) => {
  actors.push(token);
  const tx: ActorTransaction = {
    async query<Row>(sql: string, args: readonly unknown[] = []) {
      statements.push({ sql, args });
      const step = script.shift();
      if (step === undefined) throw new Error(`unexpected statement ${sql}`);
      if ("error" in step) throw step.error;
      return { rows: step.rows as Row[], rowCount: step.rows.length };
    },
  } as ActorTransaction;
  return run(tx);
};

async function start() {
  server = await startServer({
    host: "127.0.0.1",
    port: 0,
    layers: createLayers({ expectedOrigin: ORIGIN }),
    databases: createDatabases(),
    routes: createInstitutionAppointmentRoutes({
      withActor,
      reader: { read },
      recordActivity: async (token) => activity.push(token),
      record,
      timeoutMs: 300,
    }),
  });
}
afterEach(async () => {
  script = [];
  statements.length = 0;
  actors.length = 0;
  activity.length = 0;
  read.mockReset();
  record.mockClear();
  await server?.close();
  server = undefined;
});

type Answer = { status: number; head: Record<string, string>; body: string };
function send(raw: Buffer): Promise<Answer> {
  return new Promise((resolve, reject) => {
    const socket = connect(server!.port, "127.0.0.1");
    let text = "";
    socket.write(raw);
    const finish = (): Answer => {
      const [head = "", ...rest] = text.split("\r\n\r\n");
      const headers: Record<string, string> = {};
      for (const field of head.split("\r\n").slice(1)) {
        const at = field.indexOf(":");
        headers[field.slice(0, at).toLowerCase()] = field.slice(at + 1).trim();
      }
      return { status: Number(head.split(" ")[1]), head: headers, body: rest.join("\r\n\r\n") };
    };
    socket.on("data", (chunk: Buffer) => {
      text += chunk.toString("utf8");
      if (!text.includes("\r\n\r\n")) return;
      const got = finish();
      if (Buffer.byteLength(got.body) >= Number(got.head["content-length"] ?? 0)) {
        socket.destroy();
        resolve(got);
      }
    });
    socket.on("error", reject);
    socket.on("close", () => resolve(finish()));
  });
}

function raw(path: string, headers: [string, string][], body: string): Buffer {
  const all: [string, string][] = [["host", "127.0.0.1"], ...headers];
  const framed = all.some(([k]) => /^(content-length|transfer-encoding)$/i.test(k));
  if (!framed) all.push(["content-length", String(Buffer.byteLength(body))]);
  const head = `POST ${path} HTTP/1.1\r\n${all.map(([k, v]) => `${k}: ${v}`).join("\r\n")}\r\n\r\n`;
  return Buffer.concat([Buffer.from(head, "latin1"), Buffer.from(body)]);
}

// A short body under a longer Content-Length is a wait or a client gone on a real socket; the
// reader's own 400 is mutation-request.test.ts.
const UNREACHABLE = new Set(["content-length-mismatch", "body-stream-error"]);
const APPOINTMENT: Record<string, Step[]> = {
  appointed: [ADMIN, outcome(true)],
  forbidden: [TEACHER],
  "not-found": [ADMIN, sqlError("ZD403")],
  unavailable: [ADMIN, sqlError("57P01")],
};
const SCRIPT: Record<Kind, Record<string, Step[]>> = {
  admin: { ...APPOINTMENT, "already-in-office": [ADMIN, outcome(false)] },
  engineer: { ...APPOINTMENT, "already-appointed": [ADMIN, outcome(false)] },
  revocation: {
    revoked: [ADMIN, outcome(true)],
    "not-appointed": [ADMIN, outcome(false), FOUND],
    forbidden: [TEACHER],
    "not-found": [ADMIN, outcome(false), NOT_HERE],
    unavailable: [ADMIN, sqlError("57P01")],
  },
};

const cases = (Object.keys(ROUTE) as Kind[]).flatMap((kind) =>
  vectorsOf(ROUTE[kind].id)
    .filter((v) => !UNREACHABLE.has(v.name))
    .map((v) => [`${ROUTE[kind].id} ${v.name}`, kind, v] as const),
);

describe("every mutation vector a socket can reach", () => {
  it("each scripted answer names a vector", () => {
    for (const kind of Object.keys(ROUTE) as Kind[]) {
      const names = vectorsOf(ROUTE[kind].id).map((v) => v.name);
      for (const name of Object.keys(SCRIPT[kind])) expect(names).toContain(name);
    }
  });

  it.each(cases)("%s", async (_name, kind, v) => {
    const steps = SCRIPT[kind][v.name];
    script = [...(steps ?? [])];
    await start();
    const body = v.request.rawBody ?? JSON.stringify(v.request.body);
    const got = await send(
      raw(ROUTE[kind].path(v.request.params!.userId!), Object.entries(v.request.headers), body),
    );
    expect(got.status).toBe(v.response.status);
    if (v.name === "content-length-invalid") return; // Node's parser answers it itself.
    expect(got.head["content-type"]?.split(";")[0]).toBe("application/json");
    expect(got.head["cache-control"]).toBe("no-store");
    const json = JSON.parse(got.body) as Record<string, unknown>;
    if (got.status < 300) expect(json).toEqual(v.response.body);
    else expect(json).toEqual({ ...v.response.body, requestId: got.head["x-request-id"] });
    const token = v.request.headers.cookie?.slice("__Host-ductus_session=".length);
    expect(actors).toEqual(steps === undefined ? [] : [token]);
    expect(script).toEqual([]);
    expect(activity).toEqual(got.status < 300 ? [token] : []);
  });
});

describe("what reaches the database", () => {
  const appointed = vectorsOf(ROUTE.admin.id).find((v) => v.name === "appointed")!;
  const headers = Object.entries(appointed.request.headers);
  const USER_ID = appointed.request.params!.userId!;
  const CALLER = `SELECT a.user_id AS "userId", institution.actor_has_role('admin') AS admin FROM app.current_actor() a`;

  it.each([
    ["admin", "SELECT institution.admin_appoint_admin($1) AS outcome"],
    ["engineer", "SELECT identity.appoint_network_engineer($1) AS outcome"],
  ] as const)(
    "%s appointment reads the caller first, then sends the id in lower case",
    async (kind, sql) => {
      script = [ADMIN, outcome(true)];
      await start();
      const got = await send(raw(ROUTE[kind].path(USER_ID.toUpperCase()), headers, "{}"));
      expect(got.status).toBe(200);
      expect(statements).toEqual([
        { sql: CALLER, args: [] },
        { sql, args: [USER_ID] },
      ]);
    },
  );

  it("a revocation that revoked asks nothing more; one that did not asks whether the person is here", async () => {
    await start();
    script = [ADMIN, outcome(true)];
    expect(
      JSON.parse((await send(raw(ROUTE.revocation.path(USER_ID), headers, "{}"))).body),
    ).toEqual({ revoked: true });
    expect(statements.map((s) => s.sql)).toEqual([
      CALLER,
      "SELECT identity.revoke_network_engineer($1) AS outcome",
    ]);
    statements.length = 0;
    script = [ADMIN, outcome(false), NOT_HERE];
    expect((await send(raw(ROUTE.revocation.path(USER_ID), headers, "{}"))).status).toBe(404);
    expect(statements[2]).toEqual({
      sql: expect.stringContaining("app.mentorship_transfer_preview($1)"),
      args: [USER_ID],
    });
  });

  it("a caller who is not an administrator never reaches an appointment or a revocation", async () => {
    await start();
    for (const kind of Object.keys(ROUTE) as Kind[]) {
      script = [TEACHER];
      expect((await send(raw(ROUTE[kind].path(USER_ID), headers, "{}"))).status).toBe(403);
    }
    expect(statements).toHaveLength(3);
  });

  it("a session the database no longer knows is 401", async () => {
    await start();
    for (const kind of Object.keys(ROUTE) as Kind[]) {
      script = [NO_SESSION];
      expect((await send(raw(ROUTE[kind].path(USER_ID), headers, "{}"))).status).toBe(401);
      script = [ADMIN, sqlError("ZD401")];
      expect((await send(raw(ROUTE[kind].path(USER_ID), headers, "{}"))).status).toBe(401);
    }
    expect(activity).toEqual([]);
  });

  it("a ZD403 before the caller was read as an administrator stays 403, not 404", async () => {
    await start();
    for (const kind of Object.keys(ROUTE) as Kind[]) {
      script = [sqlError("ZD403")];
      expect((await send(raw(ROUTE[kind].path(USER_ID), headers, "{}"))).status).toBe(403);
    }
  });

  it("a ZD403 of the revocation itself is 403: only its false asks about the person", async () => {
    script = [ADMIN, sqlError("ZD403")];
    await start();
    expect((await send(raw(ROUTE.revocation.path(USER_ID), headers, "{}"))).status).toBe(403);
  });

  it("an answer that is not what the functions return is 503 and counts no activity", async () => {
    await start();
    for (const kind of Object.keys(ROUTE) as Kind[]) {
      for (const steps of [
        [{ rows: [{ userId: "a0000000-0000-4000-8000-000000000001", admin: "yes" }] }],
        [ADMIN, { rows: [] }],
        [ADMIN, outcome("true")],
        [ADMIN, { rows: [{ outcome: true }, { outcome: true }] }],
      ] as Step[][]) {
        script = [...steps];
        expect((await send(raw(ROUTE[kind].path(USER_ID), headers, "{}"))).status).toBe(503);
      }
    }
    script = [ADMIN, outcome(false), { rows: [] }];
    expect((await send(raw(ROUTE.revocation.path(USER_ID), headers, "{}"))).status).toBe(503);
    expect(activity).toEqual([]);
  });

  it("a body other than {} or a path id that is not one UUID is 422 without asking the database", async () => {
    await start();
    for (const kind of Object.keys(ROUTE) as Kind[]) {
      for (const body of ['{"userId":"x"}', "[]", "null", '""', "0", '{"__proto__":{}}']) {
        expect((await send(raw(ROUTE[kind].path(USER_ID), headers, body))).status).toBe(422);
      }
      for (const id of [`${USER_ID}x`, "%E0%A4%A", `${USER_ID.slice(0, 35)}%00`, "%20"]) {
        expect((await send(raw(ROUTE[kind].path(id), headers, "{}"))).status).toBe(422);
      }
    }
    expect(actors).toEqual([]);
  });
});

describe("the list of appointed people", () => {
  // The access list's own vector holds a teacher too; this list answers only the others.
  const ROWS = (vectorsOf("institution.access-list.get")[0]!.response.body.entries ??
    []) as AccessListRow[];
  const VIEWER = { userId: "00000000-0000-4000-8000-0000000000a1", institutionId: "f".repeat(8) };
  const ANSWER: Record<string, AccessListResult> = {
    list: { status: "ok", entries: ROWS, viewer: VIEWER },
    "teacher-is-not-an-administrator": { status: "forbidden" },
    unavailable: { status: "unavailable" },
  };

  it.each(vectorsOf(LIST_ID).map((v) => [v.name, v] as const))("%s", async (name, v) => {
    const answer = ANSWER[name];
    if (answer !== undefined) read.mockResolvedValue(answer);
    await start();
    const query = new URLSearchParams(v.request.query ?? {}).toString();
    const got = await fetch(
      `http://127.0.0.1:${server!.port}${LIST_PATH}${query === "" ? "" : `?${query}`}`,
      { headers: v.request.headers },
    );
    expect(got.status).toBe(v.response.status);
    expect(got.headers.get("cache-control")).toBe("no-store");
    const json = (await got.json()) as Record<string, unknown>;
    if (got.status < 300) expect(json).toEqual(v.response.body);
    else expect(json).toEqual({ ...v.response.body, requestId: got.headers.get("x-request-id") });
    expect(read).toHaveBeenCalledTimes(answer === undefined ? 0 : 1);
    expect(record).toHaveBeenCalledTimes(got.status < 300 ? 1 : 0);
  });

  it("holds only administrators and network engineers, and records the read as log_read", async () => {
    read.mockResolvedValue({ status: "ok", entries: ROWS, viewer: VIEWER });
    await start();
    const got = await fetch(`http://127.0.0.1:${server!.port}${LIST_PATH}`, {
      headers: { cookie: `__Host-ductus_session=${"A".repeat(43)}` },
    });
    const { entries } = (await got.json()) as { entries: { role: string }[] };
    expect(ROWS.some((row) => row.role === "teacher")).toBe(true);
    expect(entries.map((e) => e.role)).toEqual(["admin", "network_engineer"]);
    expect(record).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "log_read",
        actorId: VIEWER.userId,
        subjectId: VIEWER.institutionId,
      }),
    );
  });

  it("a database answer the reader rejects is 503 and records nothing", async () => {
    read.mockRejectedValue(new Error("gone"));
    await start();
    const got = await fetch(`http://127.0.0.1:${server!.port}${LIST_PATH}`, {
      headers: { cookie: `__Host-ductus_session=${"A".repeat(43)}` },
    });
    expect(got.status).toBe(503);
    expect(record).not.toHaveBeenCalled();
  });
});
