// SRV-14: POST …/courses/{courseId}/assignments and …/assignments/{id}/versions
// on a real server with the real pipeline, over a fake InstitutionAssignments
// port. Every vector that does not frame the body itself (those are the
// shared reader's, institution-courses.integration.test.ts) is sent, with the
// port's outcome for its refusal; a refusal before the port leaves it
// uncalled. All values are invented.
import { readFileSync } from "node:fs";

import { afterEach, describe, expect, it, vi } from "vitest";

import type {
  AssignmentContent,
  AssignmentCreateOutcome,
  AssignmentPublishOutcome,
  InstitutionAssignments,
} from "../database/index.ts";

import { createDatabases } from "./databases.ts";
import { createInstitutionAssignmentRoutes } from "./institution-assignments.ts";
import { createLayers } from "./pipeline.ts";
import { type Running, startServer } from "./start.ts";
import type { TeachingRecord } from "./teaching-record.ts";

type Vector = {
  name: string;
  kind: "success" | "error";
  code?: string;
  request: {
    params: Record<string, string>;
    headers: Record<string, string>;
    body?: unknown;
    rawBody?: string;
  };
  response: { status: number; body: Record<string, unknown> };
};
const vectorsOf = (id: string): Vector[] =>
  (
    JSON.parse(
      readFileSync(new URL(`../contracts/vectors/${id}.json`, import.meta.url), "utf8"),
    ) as { vectors: Vector[] }
  ).vectors;
const CREATE = vectorsOf("institution.course-assignments.post");
const PUBLISH = vectorsOf("institution.assignment-versions.post");
/** The body framing vectors: the shared JSON reader's, tested with the course routes. */
const framed = (v: Vector) =>
  v.request.rawBody !== undefined || v.request.headers["content-length"] !== undefined;

// What the port answers for each refusal the database decides.
const PORT_REFUSAL: ReadonlyMap<string, string> = new Map([
  ["forbidden", "forbidden"],
  ["conflict", "conflict"],
  ["version_conflict", "version_conflict"],
  ["unavailable", "unavailable"],
  ["unauthorized", "unauthenticated"],
]);

let server: Running | undefined;
const calls: unknown[][] = [];
const activity: string[] = [];
let recordTeaching = vi.fn<TeachingRecord>();
let createAnswer: () => AssignmentCreateOutcome;
let publishAnswer: () => AssignmentPublishOutcome;

async function start(origin: string) {
  recordTeaching = vi.fn<TeachingRecord>();
  const assignments = {
    createAssignment: async (...args: unknown[]) => {
      calls.push(["create", ...args]);
      return createAnswer();
    },
    publishVersion: async (...args: unknown[]) => {
      calls.push(["publish", ...args]);
      return publishAnswer();
    },
  } as InstitutionAssignments;
  server = await startServer({
    host: "127.0.0.1",
    port: 0,
    layers: createLayers({ expectedOrigin: origin }),
    databases: createDatabases(),
    routes: createInstitutionAssignmentRoutes({
      assignments,
      recordActivity: async (token) => {
        activity.push(token);
      },
      timeoutMs: 300,
      recordTeaching,
    }),
  });
}
afterEach(async () => {
  calls.length = 0;
  activity.length = 0;
  await server?.close();
  server = undefined;
});

async function send(path: string, v: Vector): Promise<{ status: number; body: unknown }> {
  const answer = await fetch(`http://127.0.0.1:${server!.port}${path}`, {
    method: "POST",
    headers: v.request.headers,
    body: JSON.stringify(v.request.body),
  });
  return { status: answer.status, body: await answer.json() };
}
const withoutRequestId = (body: unknown) =>
  Object.fromEntries(
    Object.entries(body as Record<string, unknown>).filter(([k]) => k !== "requestId"),
  );
/** The content the port gets: the body without the key and the setup fields. */
const contentWithoutSetup = (body: Record<string, unknown>) =>
  Object.fromEntries(
    Object.entries(body).filter(
      ([k]) => !["requestKey", "externalToolsAllowed", "aiSummaryOnly", "groupIds"].includes(k),
    ),
  );
const NO_SETUP = { externalToolsAllowed: false, aiSummaryOnly: false };
const GROUP_A = "5b6c7d8e-9f0a-4b1c-8d2e-3f4a5b6c7d01";
const GROUP_B = "5b6c7d8e-9f0a-4b1c-8d2e-3f4a5b6c7d02";
const TWENTY_ONE_GROUPS = Array.from(
  { length: 21 },
  (_, i) => `5b6c7d8e-9f0a-4b1c-8d2e-3f4a5b6c7e${String(i).padStart(2, "0")}`,
);
const tokenOf = (v: Vector) => v.request.headers.cookie!.slice("__Host-ductus_session=".length);

describe.each([
  {
    route: "institution.course-assignments.post",
    vectors: CREATE,
    path: (v: Vector) => `/api/v1/institution/courses/${v.request.params.courseId}/assignments`,
    success: (v: Vector) => {
      createAnswer = () => ({ status: "created", id: v.response.body.id as string });
    },
    action: "assignment_created",
    subject: (v: Vector) => (v.response.body.id as string).toLowerCase(),
    refuse: (status: string) => {
      createAnswer = () => ({ status, reason: "database_error" }) as AssignmentCreateOutcome;
    },
  },
  {
    route: "institution.assignment-versions.post",
    vectors: PUBLISH,
    path: (v: Vector) =>
      `/api/v1/institution/assignments/${encodeURIComponent(v.request.params.assignmentId!)}/versions`,
    success: (v: Vector) => {
      publishAnswer = () => ({
        status: "published",
        versionNo: v.response.body.versionNo as number,
      });
    },
    action: "assignment_changed",
    subject: (v: Vector) => v.request.params.assignmentId!.toLowerCase(),
    refuse: (status: string) => {
      publishAnswer = () => ({ status, reason: "database_error" }) as AssignmentPublishOutcome;
    },
  },
])("$route", ({ vectors, path, success, refuse, action, subject }) => {
  const origin = vectors[0]!.request.headers.origin!;

  it.each(vectors.filter((v) => !framed(v)).map((v) => [v.name, v] as const))(
    "answers the %s vector",
    async (_name, v) => {
      if (v.kind === "success") success(v);
      else refuse(PORT_REFUSAL.get(v.code!) ?? "unexpected");
      await start(origin);
      const got = await send(path(v), v);
      expect([got.status, withoutRequestId(got.body)]).toEqual([
        v.response.status,
        withoutRequestId(v.response.body),
      ]);
      // The port is asked only once the session, ids, key and body pass;
      // a refusal the database decides comes from the port.
      const asked = v.kind === "success" || PORT_REFUSAL.has(v.code!);
      const signedIn = v.request.headers.cookie !== undefined;
      const guarded = ["origin_missing", "origin_mismatch", "cross_site"].includes(v.code ?? "");
      expect(calls.length).toBe(asked && signedIn && !guarded ? 1 : 0);
      expect(activity).toEqual(v.kind === "success" ? [tokenOf(v)] : []);
      // KONZ-NASTAVA-SRV: only an accepted action is recorded, with the session token first.
      expect(recordTeaching.mock.calls.map((call) => call.slice(2))).toEqual(
        v.kind === "success" ? [[action, "assignment", subject(v)]] : [],
      );
      if (v.kind === "success") expect(recordTeaching.mock.calls[0]?.[0]).toBe(tokenOf(v));
    },
  );
});

describe("the arguments of the port", () => {
  it("create: the session token, the course and key in lower case, the parsed content", async () => {
    const v = CREATE.find((x) => x.kind === "success")!;
    createAnswer = () => ({ status: "created", id: v.response.body.id as string });
    await start(v.request.headers.origin!);
    const { requestKey, ...content } = v.request.body as { requestKey: string } & AssignmentContent;
    const upper = {
      ...v,
      request: { ...v.request, body: { requestKey: requestKey.toUpperCase(), ...content } },
    };
    const course = v.request.params.courseId!;
    const path = `/api/v1/institution/courses/${course.toUpperCase()}/assignments`;
    expect((await send(path, upper)).status).toBe(201);
    expect(calls).toEqual([
      ["create", tokenOf(v), course, requestKey, content, false, NO_SETUP, [], "text"],
    ]);
  });

  it.each([
    [true, 201],
    [false, 201],
    [null, 422],
    ["true", 422],
    [1, 422],
    [{}, 422],
  ])("create: isPractice=%j returns %i", async (isPractice, status) => {
    const v = CREATE.find((x) => x.kind === "success")!;
    createAnswer = () => ({ status: "created", id: v.response.body.id as string });
    await start(v.request.headers.origin!);
    const body = { ...(v.request.body as Record<string, unknown>), isPractice };
    const path = `/api/v1/institution/courses/${v.request.params.courseId}/assignments`;
    expect((await send(path, { ...v, request: { ...v.request, body } })).status).toBe(status);
    expect(calls.map((args) => args[5])).toEqual(status === 201 ? [isPractice] : []);
  });

  // UGOVORI-API zs-2/zs-3 (INT-32: the teacher's form sends them and was 422).
  const setupCase = (extra: Record<string, unknown>, policy?: string) => {
    const v = CREATE.find((x) => x.kind === "success")!;
    const base = v.request.body as Record<string, unknown>;
    const body: Record<string, unknown> = {
      ...base,
      ...(policy === undefined ? {} : { aiPolicy: policy, aiPurposes: [] }),
      ...extra,
    };
    return { v, body };
  };
  it.each([
    [{ externalToolsAllowed: true }, { externalToolsAllowed: true, aiSummaryOnly: false }],
    [{ externalToolsAllowed: false }, NO_SETUP],
    [{ aiSummaryOnly: true }, { externalToolsAllowed: false, aiSummaryOnly: true }],
    [
      { externalToolsAllowed: true, aiSummaryOnly: true, groupIds: [] },
      { externalToolsAllowed: true, aiSummaryOnly: true },
    ],
  ])("create: %j is 201 and the port gets the rules %j", async (extra, setup) => {
    const { v, body } = setupCase(extra, "partially_allowed");
    createAnswer = () => ({ status: "created", id: v.response.body.id as string });
    await start(v.request.headers.origin!);
    const path = `/api/v1/institution/courses/${v.request.params.courseId}/assignments`;
    expect((await send(path, { ...v, request: { ...v.request, body } })).status).toBe(201);
    const setupKeys = new Set(["requestKey", "externalToolsAllowed", "aiSummaryOnly", "groupIds"]);
    const content = Object.fromEntries(Object.entries(body).filter(([k]) => !setupKeys.has(k)));
    expect(calls).toEqual([
      [
        "create",
        tokenOf(v),
        v.request.params.courseId,
        body.requestKey,
        content,
        false,
        setup,
        [],
        "text",
      ],
    ]);
  });

  it.each([
    ["externalToolsAllowed null", { externalToolsAllowed: null }, undefined],
    ['externalToolsAllowed "true"', { externalToolsAllowed: "true" }, undefined],
    ["aiSummaryOnly 1", { aiSummaryOnly: 1 }, undefined],
    ["aiSummaryOnly under a prohibited policy", { aiSummaryOnly: true }, "prohibited"],
    [
      "aiSummaryOnly with a purpose",
      { aiSummaryOnly: true, aiPolicy: "partially_allowed", aiPurposes: ["proofreading"] },
      undefined,
    ],
    ["groupIds that is not an array", { groupIds: {} }, undefined],
    ["a group id that is not a UUID", { groupIds: ["grupa-a"] }, undefined],
    ["a group id that is not a string", { groupIds: [1] }, undefined],
    [
      "a group named twice in another case",
      { groupIds: [GROUP_A, GROUP_A.toUpperCase()] },
      undefined,
    ],
    ["21 groups", { groupIds: TWENTY_ONE_GROUPS }, undefined],
  ])("create: %s is 422 before the port", async (_name, extra, policy) => {
    const { v, body } = setupCase(extra, policy);
    await start(v.request.headers.origin!);
    const path = `/api/v1/institution/courses/${v.request.params.courseId}/assignments`;
    expect((await send(path, { ...v, request: { ...v.request, body } })).status).toBe(422);
    expect(calls).toEqual([]);
  });

  // F4 wave 2 #5 (1.8): the groups reach the port in lower case, in the order sent;
  // whether they are the course's is the database's (ZD422, the port's invalid).
  it("create: groups of the course are 201 and reach the port in lower case", async () => {
    const { v, body } = setupCase({ groupIds: [GROUP_B.toUpperCase(), GROUP_A] });
    createAnswer = () => ({ status: "created", id: v.response.body.id as string });
    await start(v.request.headers.origin!);
    const path = `/api/v1/institution/courses/${v.request.params.courseId}/assignments`;
    const got = await send(path, { ...v, request: { ...v.request, body } });
    expect([got.status, got.body]).toEqual([201, { id: v.response.body.id }]);
    expect(calls.map((args) => args[7])).toEqual([[GROUP_B, GROUP_A]]);
  });

  it("create: 20 groups reach the port", async () => {
    const { v, body } = setupCase({ groupIds: TWENTY_ONE_GROUPS.slice(0, 20) });
    createAnswer = () => ({ status: "created", id: v.response.body.id as string });
    await start(v.request.headers.origin!);
    const path = `/api/v1/institution/courses/${v.request.params.courseId}/assignments`;
    expect((await send(path, { ...v, request: { ...v.request, body } })).status).toBe(201);
    expect(calls.map((args) => args[7])).toEqual([TWENTY_ONE_GROUPS.slice(0, 20)]);
  });

  it.each([
    ["invalid", 422, "invalid_input"],
    ["conflict", 409, "conflict"],
  ] as const)("create: the port's %s for the groups is %i", async (status, code, problem) => {
    const { v, body } = setupCase({ groupIds: [GROUP_A] });
    createAnswer = () => ({ status }) as AssignmentCreateOutcome;
    await start(v.request.headers.origin!);
    const path = `/api/v1/institution/courses/${v.request.params.courseId}/assignments`;
    const got = await send(path, { ...v, request: { ...v.request, body } });
    expect([got.status, (got.body as { code?: string }).code]).toEqual([code, problem]);
    expect(calls).toHaveLength(1);
    expect(activity).toEqual([]);
  });

  // SRV-V14-KIND-ENUM: workKind beside documentKind; workKind wins, a difference is 422.
  // SRV-V13-VRSTA-PISAC: every kind the database stores reaches the port (absent is text).
  it.each([
    ["no kind", {}, 201, "text"],
    ["workKind text alone", { workKind: "text" }, 201, "text"],
    [
      "workKind and documentKind both text",
      { workKind: "text", documentKind: "text" },
      201,
      "text",
    ],
    ["documentKind slides alone", { documentKind: "slides" }, 201, "slides"],
    ["workKind slides alone", { workKind: "slides" }, 201, "slides"],
    [
      "workKind and documentKind both slides",
      { workKind: "slides", documentKind: "slides" },
      201,
      "slides",
    ],
    ["workKind spreadsheet alone", { workKind: "spreadsheet" }, 201, "spreadsheet"],
    ["workKind text, documentKind slides", { workKind: "text", documentKind: "slides" }, 422, null],
    [
      "workKind spreadsheet, documentKind slides",
      { workKind: "spreadsheet", documentKind: "slides" },
      422,
      null,
    ],
    ["documentKind spreadsheet (not a DocumentKind)", { documentKind: "spreadsheet" }, 422, null],
    [
      "documentKind spreadsheet with workKind spreadsheet",
      { workKind: "spreadsheet", documentKind: "spreadsheet" },
      422,
      null,
    ],
    ["workKind unknown", { workKind: "video" }, 422, null],
    ["documentKind unknown", { documentKind: "video" }, 422, null],
    ["workKind not a string", { workKind: 1 }, 422, null],
    ["documentKind null", { documentKind: null }, 422, null],
  ])("create: %s is %i", async (_name, extra, status, kind) => {
    const v = CREATE.find((x) => x.kind === "success")!;
    createAnswer = () => ({ status: "created", id: v.response.body.id as string });
    await start(v.request.headers.origin!);
    const base = v.request.body as Record<string, unknown>;
    const body = { ...base, ...extra };
    const path = `/api/v1/institution/courses/${v.request.params.courseId}/assignments`;
    expect((await send(path, { ...v, request: { ...v.request, body } })).status).toBe(status);
    expect(calls.length).toBe(status === 201 ? 1 : 0);
    // The kind fields never reach the port as content; the kind is its own last argument.
    if (status === 201) {
      expect(calls[0]![4]).toEqual(contentWithoutSetup(base));
      expect(calls[0]![8]).toBe(kind);
    }
  });

  it.each([
    ["no kind", {}, 201, null],
    ["documentKind slides", { documentKind: "slides" }, 201, "slides"],
    ["workKind spreadsheet", { workKind: "spreadsheet" }, 201, "spreadsheet"],
    ["workKind text", { workKind: "text" }, 201, "text"],
    ["different kinds", { workKind: "spreadsheet", documentKind: "text" }, 422, null],
    ["documentKind spreadsheet", { documentKind: "spreadsheet" }, 422, null],
    ["workKind unknown", { workKind: "video" }, 422, null],
  ])(
    "publish: %s is %i; the kind (null for none) is the port's last argument",
    async (_name, extra, status, kind) => {
      const v = PUBLISH.find((x) => x.kind === "success")!;
      publishAnswer = () => ({
        status: "published",
        versionNo: v.response.body.versionNo as number,
      });
      await start(v.request.headers.origin!);
      const body = { ...(v.request.body as Record<string, unknown>), ...extra };
      const path = `/api/v1/institution/assignments/${v.request.params.assignmentId}/versions`;
      expect((await send(path, { ...v, request: { ...v.request, body } })).status).toBe(status);
      expect(calls.map((args) => args[5])).toEqual(status === 201 ? [kind] : []);
    },
  );

  // The database refuses a version that names another kind than the assignment's (ZD422).
  it("publish: the port's invalid for another kind is the 422 of the contract", async () => {
    const v = PUBLISH.find((x) => x.kind === "success")!;
    publishAnswer = () => ({ status: "invalid" }) as AssignmentPublishOutcome;
    await start(v.request.headers.origin!);
    const body = { ...(v.request.body as Record<string, unknown>), documentKind: "slides" };
    const path = `/api/v1/institution/assignments/${v.request.params.assignmentId}/versions`;
    const got = await send(path, { ...v, request: { ...v.request, body } });
    expect([got.status, (got.body as { code?: string }).code]).toEqual([422, "invalid_input"]);
    expect(calls).toHaveLength(1);
    expect(activity).toEqual([]);
  });

  it("create: no key, or a key that is not a UUID, is 422 before the port", async () => {
    const v = CREATE.find((x) => x.kind === "success")!;
    await start(v.request.headers.origin!);
    const content = Object.fromEntries(
      Object.entries(v.request.body as Record<string, unknown>).filter(([k]) => k !== "requestKey"),
    );
    const path = `/api/v1/institution/courses/${v.request.params.courseId}/assignments`;
    for (const body of [content, { ...content, requestKey: "x" }]) {
      expect((await send(path, { ...v, request: { ...v.request, body } })).status).toBe(422);
    }
    expect(calls).toEqual([]);
  });

  it("publish: the expected version and the content without it", async () => {
    const v = PUBLISH.find((x) => x.kind === "success")!;
    publishAnswer = () => ({ status: "published", versionNo: v.response.body.versionNo as number });
    await start(v.request.headers.origin!);
    expect(
      (await send(`/api/v1/institution/assignments/${v.request.params.assignmentId}/versions`, v))
        .status,
    ).toBe(201);
    const { expectedVersion, ...content } = v.request.body as Record<string, unknown>;
    expect(calls).toEqual([
      ["publish", tokenOf(v), v.request.params.assignmentId, expectedVersion, content, null],
    ]);
  });
});
