// NF-N-SKUPNO-SRV: the HTTP edge of the teacher's actions on several students or works, over fake
// ports: the answer is the port's items in the contract; no session 401; a content type other than
// JSON 415; a body that is not JSON 400; a body outside the contract or a repeated id 422 and the
// port is not asked; a malformed assignment and a refusal of the port 404; the port's invalid 422
// and conflict 409; a throw, or an answer outside the contract, 503; the same requestKey and body
// asks the port once, another body under it is 409.
import { afterEach, describe, expect, it, vi } from "vitest";

import type {
  CommentsPublishOnWorks,
  DeadlineExtensionsSome,
  ReturnsForRevision,
} from "../../database/index.ts";
import { createDeadlineExtensionSomeRoute } from "../deadline-extensions/index.ts";
import {
  createDatabases,
  createLayers,
  startServer,
  type Running,
  type TeachingRecord,
} from "../index.ts";

import { REPLAY_BOUNDS, type AccountOf } from "./bulk.ts";
import { createCommentsPublishRoute, createReturnsForRevisionRoute } from "./works.ts";

const TOKEN = "R".repeat(43);
const OTHER_TOKEN = "S".repeat(43);
const ORIGIN = "https://ductura.example.invalid";
const A = "00000000-0000-4000-8000-0000000000a1";
const KEY = "00000000-0000-4000-8000-0000000000b1";
const S1 = "00000000-0000-4000-8000-0000000000e1";
const S2 = "00000000-0000-4000-8000-0000000000e2";
const AT = "2026-12-10T08:00:00.000Z";
const RETURN = {
  id: "00000000-0000-4000-8000-000000000a06",
  round: 1,
  comment: "Dopuni uvod.",
  revisionDueAt: null,
  returnedAt: AT,
};

let running: Running | undefined;
afterEach(async () => {
  await running?.close();
  running = undefined;
});

async function serve(ports: {
  returns?: ReturnsForRevision["returnWorks"];
  publish?: CommentsPublishOnWorks["publishOnWorks"];
  some?: DeadlineExtensionsSome["addForSome"];
  accountOf?: AccountOf;
}) {
  const returnWorks = vi.fn(ports.returns ?? (async () => ({ status: "not_found" as const })));
  const publishOnWorks = vi.fn(ports.publish ?? (async () => ({ status: "not_found" as const })));
  const addForSome = vi.fn(ports.some ?? (async () => ({ status: "not_found" as const })));
  const recordTeaching = vi.fn<TeachingRecord>();
  running = await startServer({
    host: "127.0.0.1",
    port: 0,
    databases: createDatabases(),
    layers: createLayers({ expectedOrigin: ORIGIN }),
    routes: [
      createReturnsForRevisionRoute({ returnWorks }, recordTeaching, ports.accountOf),
      createCommentsPublishRoute({ publishOnWorks }, ports.accountOf),
      createDeadlineExtensionSomeRoute({ addForSome }, recordTeaching, ports.accountOf),
    ],
  });
  const post = (
    path: string,
    body: unknown,
    { token = TOKEN as string | null, type = "application/json", assignment = A } = {},
  ) =>
    fetch(`http://127.0.0.1:${running!.port}/api/v1/teacher/assignments/${assignment}/${path}`, {
      method: "POST",
      headers: {
        origin: ORIGIN,
        ...(token === null ? {} : { cookie: `__Host-ductus_session=${token}` }),
        "content-type": type,
      },
      body: typeof body === "string" ? body : JSON.stringify(body),
    });
  return { post, returnWorks, publishOnWorks, addForSome, recordTeaching };
}

const recordedOf = (record: ReturnType<typeof vi.fn<TeachingRecord>>) =>
  record.mock.calls.map((call) => call.slice(2));

const RETURNS = { requestKey: KEY, documentIds: ["doc-a", "doc-d"], comment: "Dopuni uvod." };

describe("teacher.returns-for-revision.post", () => {
  it("answers the port's items with the state of a return, and passes the body", async () => {
    const { post, returnWorks, recordTeaching } = await serve({
      returns: async () => ({
        status: "returned",
        items: [
          { documentId: "doc-a", outcome: "returned", return: RETURN },
          { documentId: "doc-d", outcome: "skipped", reason: "not_submitted" },
        ],
      }),
    });
    const response = await post("returns-for-revision", {
      ...RETURNS,
      revisionDueAt: "2026-12-20T12:00:00+01:00",
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      items: [
        {
          documentId: "doc-a",
          outcome: "returned",
          return: { ...RETURN, state: "returned_for_revision" },
        },
        { documentId: "doc-d", outcome: "skipped", reason: "not_submitted" },
      ],
    });
    expect(returnWorks).toHaveBeenCalledWith(
      TOKEN,
      A,
      ["doc-a", "doc-d"],
      "Dopuni uvod.",
      "2026-12-20T12:00:00+01:00",
      undefined,
    );
    // KONZ-NASTAVA-SRV: one record for the returned work only, not for the skipped one.
    expect(recordedOf(recordTeaching)).toEqual([["submission_returned", "work", ["doc-a"]]]);
    expect(recordTeaching.mock.calls[0]?.[0]).toBe(TOKEN);
  });

  it.each([
    ["not_found", 404],
    ["invalid", 422],
    ["unauthorized", 401],
    ["conflict", 409],
  ] as const)("the port's %s is %i for the whole request", async (status, code) => {
    const { post, recordTeaching } = await serve({ returns: async () => ({ status }) });
    expect((await post("returns-for-revision", RETURNS)).status).toBe(code);
    expect(recordTeaching).not.toHaveBeenCalled();
  });

  it("binds the replay key to the original document and submission pairs", async () => {
    const { post, returnWorks, recordTeaching } = await serve({
      returns: async () => ({
        status: "returned",
        items: [
          { documentId: "doc-a", outcome: "returned", return: RETURN },
          { documentId: "doc-d", outcome: "skipped", reason: "not_submitted" },
        ],
      }),
    });
    const body = { ...RETURNS, expectedSubmissionIds: [S1, null] };
    const send = (payload: unknown) => post("returns-for-revision", payload);
    for (const ids of [[S1], [S1, null, S2], [S1, "invalid"], null]) {
      expect((await send({ ...RETURNS, expectedSubmissionIds: ids })).status).toBe(422);
    }
    expect(returnWorks).not.toHaveBeenCalled();
    expect((await send(body)).status).toBe(200);
    expect((await send(body)).status).toBe(200);
    expect((await send({ ...body, expectedSubmissionIds: [S2, null] })).status).toBe(409);
    expect((await send(RETURNS)).status).toBe(409);
    expect(returnWorks).toHaveBeenCalledExactlyOnceWith(
      TOKEN,
      A,
      RETURNS.documentIds,
      RETURNS.comment,
      undefined,
      [S1, null],
    );
    expect(recordedOf(recordTeaching)).toEqual([["submission_returned", "work", ["doc-a"]]]);
  });

  it("the same requestKey and body ask the port once; another body is 409; another session asks again", async () => {
    const { post, returnWorks, recordTeaching } = await serve({
      returns: async () => ({
        status: "returned",
        items: [{ documentId: "doc-a", outcome: "returned", return: RETURN }],
      }),
    });
    const body = { ...RETURNS, documentIds: ["doc-a"] };
    const first = await (await post("returns-for-revision", body)).json();
    expect(await (await post("returns-for-revision", body)).json()).toEqual(first);
    expect((await post("returns-for-revision", { ...body, comment: "Drugo." })).status).toBe(409);
    expect(returnWorks).toHaveBeenCalledTimes(1);
    // The replay and the conflicting body record nothing more.
    expect(recordedOf(recordTeaching)).toEqual([["submission_returned", "work", ["doc-a"]]]);
    expect((await post("returns-for-revision", body, { token: OTHER_TOKEN })).status).toBe(200);
    expect(returnWorks).toHaveBeenCalledTimes(2);
    expect(recordedOf(recordTeaching)).toHaveLength(2);
  });

  it("a refusal is not kept: the key asks the port again", async () => {
    let calls = 0;
    const { post, recordTeaching } = await serve({
      returns: async () => {
        calls += 1;
        return { status: "not_found" };
      },
    });
    expect((await post("returns-for-revision", RETURNS)).status).toBe(404);
    expect((await post("returns-for-revision", RETURNS)).status).toBe(404);
    expect(calls).toBe(2);
    expect(recordTeaching).not.toHaveBeenCalled();
  });

  it("records one return per work with outcome returned, and none when every work is skipped", async () => {
    const { post, recordTeaching } = await serve({
      returns: async () => ({
        status: "returned",
        items: [
          { documentId: "doc-a", outcome: "returned", return: RETURN },
          { documentId: "doc-b", outcome: "skipped", reason: "not_submitted" },
          { documentId: "doc-c", outcome: "returned", return: RETURN },
        ],
      }),
    });
    const response = await post("returns-for-revision", {
      ...RETURNS,
      documentIds: ["doc-a", "doc-b", "doc-c"],
    });
    expect(response.status).toBe(200);
    // One call per request with every work returned now: the account is read once.
    expect(recordedOf(recordTeaching)).toEqual([
      ["submission_returned", "work", ["doc-a", "doc-c"]],
    ]);
    const skipped = await serve({
      returns: async () => ({
        status: "returned",
        items: [{ documentId: "doc-b", outcome: "skipped", reason: "not_submitted" }],
      }),
    });
    expect((await skipped.post("returns-for-revision", RETURNS)).status).toBe(200);
    expect(skipped.recordTeaching).not.toHaveBeenCalled();
  });
});

describe("teacher.comments-publish.post", () => {
  it("answers the port's items", async () => {
    const items = [
      { documentId: "doc-a", outcome: "published", published: 2 },
      { documentId: "doc-d", outcome: "skipped", reason: "no_drafts" },
    ] as const;
    const { post } = await serve({ publish: async () => ({ status: "published", items }) });
    const response = await post("comments-publish", {
      requestKey: KEY,
      documentIds: ["doc-a", "doc-d"],
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ items });
  });

  it("passes the submission shown of each work, null for none, and nothing when not sent", async () => {
    const { post, publishOnWorks } = await serve({
      publish: async () => ({ status: "published", items: [] }),
    });
    const documentIds = ["doc-a", "doc-d"];
    const send = (requestKey: string, expectedSubmissionIds?: unknown[]) =>
      post("comments-publish", { requestKey, documentIds, expectedSubmissionIds });
    const key = (last: string) => `${KEY.slice(0, -1)}${last}`;
    await send(key("1"), [S1, null]);
    await send(key("2"));
    expect(publishOnWorks.mock.calls.map((call) => call.slice(2))).toEqual([
      [documentIds, [S1, null]],
      [documentIds, undefined],
    ]);
    expect((await send(key("3"), [S1])).status).toBe(422);
    expect((await send(key("4"), [S1, "nije-uuid"])).status).toBe(422);
    expect(publishOnWorks).toHaveBeenCalledTimes(2);
  });

  it("the port's conflict is 409", async () => {
    const { post } = await serve({ publish: async () => ({ status: "conflict" }) });
    expect(
      (await post("comments-publish", { requestKey: KEY, documentIds: ["doc-a"] })).status,
    ).toBe(409);
  });
});

describe("teacher.deadline-extension-some.post", () => {
  const SOME = {
    scope: "some",
    requestKey: KEY,
    studentIds: [S1.toUpperCase(), S2],
    dueAt: "2026-12-27T23:00:00.000Z",
    reasonId: "justified",
  };

  it("passes the students in lower case and answers the port's items", async () => {
    const items = [
      { studentId: S1, outcome: "skipped", reason: "not_later" },
      { studentId: S2, outcome: "skipped", reason: "not_later" },
    ] as const;
    const { post, addForSome, recordTeaching } = await serve({
      some: async () => ({ status: "added", items }),
    });
    const response = await post("deadline-extensions/some", SOME);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ items });
    // KONZ-NASTAVA-SRV: every student skipped (not_later) moved no due date, so nothing is
    // recorded; a replay of its key is cached and silent too.
    expect(recordTeaching).not.toHaveBeenCalled();
    expect((await post("deadline-extensions/some", SOME)).status).toBe(200);
    expect(addForSome).toHaveBeenCalledTimes(1);
    expect(recordTeaching).not.toHaveBeenCalled();
    expect(addForSome).toHaveBeenCalledWith(TOKEN, {
      assignmentId: A,
      studentIds: [S1, S2],
      dueAt: SOME.dueAt,
      reasonId: "justified",
    });
  });

  it("the same student in another case is a repeated id: 422 and the port is not asked", async () => {
    const { post, addForSome, recordTeaching } = await serve({});
    expect(
      (await post("deadline-extensions/some", { ...SOME, studentIds: [S1, S1.toUpperCase()] }))
        .status,
    ).toBe(422);
    expect(addForSome).not.toHaveBeenCalled();
    expect(recordTeaching).not.toHaveBeenCalled();
  });

  it("the port's invalid_input is 422", async () => {
    const { post, recordTeaching } = await serve({
      some: async () => ({ status: "invalid_input" }),
    });
    expect((await post("deadline-extensions/some", SOME)).status).toBe(422);
    expect(recordTeaching).not.toHaveBeenCalled();
  });

  it.each([
    ["the reason all", { reasonId: "all" }],
    ["no student", { studentIds: [] }],
    ["another scope", { scope: "all" }],
    ["no requestKey", { requestKey: undefined }],
    ["an unknown key", { extra: true }],
  ])("%s is 422 and the port is not asked", async (_name, change) => {
    const { post, addForSome, recordTeaching } = await serve({});
    expect((await post("deadline-extensions/some", { ...SOME, ...change })).status).toBe(422);
    expect(addForSome).not.toHaveBeenCalled();
    expect(recordTeaching).not.toHaveBeenCalled();
  });
});

describe("the edge of all three", () => {
  it("no session is 401, another type 415, not JSON 400, a malformed assignment 404; the port is not asked", async () => {
    const { post, returnWorks, recordTeaching } = await serve({});
    expect((await post("returns-for-revision", RETURNS, { token: null })).status).toBe(401);
    expect((await post("returns-for-revision", RETURNS, { type: "text/plain" })).status).toBe(415);
    expect((await post("returns-for-revision", "{")).status).toBe(400);
    expect((await post("returns-for-revision", RETURNS, { assignment: "z1" })).status).toBe(404);
    expect(
      (await post("returns-for-revision", { ...RETURNS, documentIds: ["doc-a", "doc-a"] })).status,
    ).toBe(422);
    expect(returnWorks).not.toHaveBeenCalled();
    expect(recordTeaching).not.toHaveBeenCalled();
  });

  it("a throw of the port, and an answer outside the contract, are 503 and never a part of the items", async () => {
    const { post, recordTeaching } = await serve({
      returns: () => Promise.reject(new Error("database down")),
      publish: async () => ({
        status: "published",
        items: [{ documentId: "doc-a", outcome: "published", published: 0 }],
      }),
    });
    const thrown = await post("returns-for-revision", RETURNS);
    expect(thrown.status).toBe(503);
    expect(JSON.stringify(await thrown.json())).not.toContain("database down");
    const outside = await post("comments-publish", { requestKey: KEY, documentIds: ["doc-a"] });
    expect(outside.status).toBe(503);
    expect(await outside.json()).not.toHaveProperty("items");
    expect(recordTeaching).not.toHaveBeenCalled();
  });
});

describe("the kept answers of an account", () => {
  const keyOf = (n: number) => `00000000-0000-4000-9000-${String(n).padStart(12, "0")}`;
  const ports = {
    returns: async () => ({
      status: "returned" as const,
      items: [{ documentId: "doc-a", outcome: "returned" as const, return: RETURN }],
    }),
    publish: async () => ({
      status: "published" as const,
      items: [{ documentId: "doc-a", outcome: "published" as const, published: 1 }],
    }),
    some: async () => ({
      status: "added" as const,
      items: [{ studentId: S1, outcome: "skipped" as const, reason: "not_later" as const }],
    }),
  };
  const BODIES = {
    "returns-for-revision": { documentIds: ["doc-a"], comment: "Dopuni uvod." },
    "comments-publish": { documentIds: ["doc-a"] },
    "deadline-extensions/some": {
      scope: "some",
      studentIds: [S1],
      dueAt: "2026-12-27T23:00:00.000Z",
      reasonId: "justified",
    },
  } as const;
  const PATHS = Object.keys(BODIES) as (keyof typeof BODIES)[];

  /** Asks once from TOKEN, fills the bound from OTHER_TOKEN, asks again: how often it computed. */
  async function askedAfterOthers(path: keyof typeof BODIES, accountOf: AccountOf) {
    const { post, returnWorks, publishOnWorks, addForSome } = await serve({ ...ports, accountOf });
    const send = async (n: number, token: string) =>
      expect((await post(path, { ...BODIES[path], requestKey: keyOf(n) }, { token })).status).toBe(
        200,
      );
    await send(0, TOKEN);
    for (let n = 1; n <= REPLAY_BOUNDS.keysPerAccount; n += 1) await send(n, OTHER_TOKEN);
    await send(0, TOKEN);
    const tokens = [
      ...returnWorks.mock.calls.map(([token]) => token),
      ...publishOnWorks.mock.calls.map(([token]) => token),
      ...addForSome.mock.calls.map(([token]) => token),
    ];
    return tokens.filter((token) => token === TOKEN).length;
  }

  it.each(PATHS)("%s: the sessions of one account share its bound", async (path) => {
    expect(await askedAfterOthers(path, async () => "vesna")).toBe(2);
  });

  it.each(PATHS)("%s: another account takes nothing from it", async (path) => {
    expect(await askedAfterOthers(path, async (token) => token)).toBe(1);
  });

  it("a failed read of the account leaves the done action 200, and its repeat asks nothing", async () => {
    const { post, returnWorks } = await serve({
      ...ports,
      accountOf: () => Promise.reject(new Error("database down")),
    });
    const body = { ...BODIES["returns-for-revision"], requestKey: KEY };
    expect((await post("returns-for-revision", body)).status).toBe(200);
    expect((await post("returns-for-revision", body)).status).toBe(200);
    expect(returnWorks).toHaveBeenCalledTimes(1);
  });
});
