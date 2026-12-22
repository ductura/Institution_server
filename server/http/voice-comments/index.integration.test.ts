// The HTTP edge of the spoken comments (GLASOVNI-KOMENTAR-SRV): the session,
// the shape of a request, the audio read from its bytes, the closed answers and
// the headers of the audio. The database is a stub that answers rows; who may
// is the database's and is in db/main/tests/419-voice-comment.sql. Every sound
// below is invented bytes.
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import type { ActorTransaction, WithActor } from "../../database/index.ts";
import { createDatabases, createLayers, startServer, type Running } from "../index.ts";
import { withRefs } from "../../../test-support/work-ref/index.ts";

import { createVoiceCommentsRoutesFor, hasContainerSignature } from "./index.ts";

const ORIGIN = "https://ductura.example.invalid";
const TOKEN = "A".repeat(43);
const ID = "5c4d3e2f-1a0b-4c9d-8e7f-6a5b4c3d2e01";
const WINDOW = new Date("2026-12-19T09:00:00.000Z");
const ANCHOR = {
  nodeId: "0f0e0d0c-0b0a-4000-8000-000000000001",
  quote: "prvi odlomak",
  prefix: "",
  suffix: " teksta",
  startHint: 0,
  endHint: 12,
};
const WEBM = Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3]), Buffer.alloc(16, 0xab)]);
const ROW = {
  id: ID,
  anchor: ANCHOR,
  mediaType: "audio/webm",
  durationMs: 45_000,
  bytes: WEBM.length,
  sha256: "a".repeat(64),
  own: true,
  createdWindow: WINDOW,
};
const RECORDING = { ...ROW, createdWindow: WINDOW.toISOString() };
const BODY = {
  anchor: ANCHOR,
  mediaType: "audio/webm",
  durationMs: 45_000,
  audioBase64: WEBM.toString("base64"),
};

const query = vi.fn<ActorTransaction["query"]>();
const withActor: WithActor = (_token, run) => run({ query: query as ActorTransaction["query"] });
let server: Running;

beforeEach(async () => {
  query.mockReset();
  server = await startServer({
    host: "127.0.0.1",
    port: 0,
    layers: createLayers({ expectedOrigin: ORIGIN }),
    databases: createDatabases(),
    routes: createVoiceCommentsRoutesFor({ withActor: withRefs(withRefs(withActor)) }),
  });
});
afterEach(() => server.close());

const base = (id = "izmisljeni-rad") =>
  `http://127.0.0.1:${server.port}/api/v1/works/${id}/voice-comments`;
const cookie = { cookie: `__Host-ductus_session=${TOKEN}` };
const mutate = (method: string, url: string, body?: string, headers: Record<string, string> = {}) =>
  fetch(url, {
    method,
    headers: { origin: ORIGIN, "content-type": "application/json", ...cookie, ...headers },
    ...(body === undefined ? {} : { body }),
  });
const post = (body: string, headers: Record<string, string> = {}) =>
  mutate("POST", base(), body, headers);

it("lists the recordings without the audio", async () => {
  query.mockResolvedValueOnce({ rows: [ROW], rowCount: 1 });
  const response = await fetch(base(), { headers: cookie });
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ voiceComments: [RECORDING] });
  expect(query.mock.calls[0]![1]).toEqual(["izmisljeni-rad"]);
});

it("answers none when there is none", async () => {
  query.mockResolvedValueOnce({ rows: [], rowCount: 0 });
  expect(await (await fetch(base(), { headers: cookie })).json()).toEqual({ voiceComments: [] });
});

it("records a comment and answers 201 with it, the audio as bytes", async () => {
  query.mockResolvedValueOnce({ rows: [{ id: ID }], rowCount: 1 });
  query.mockResolvedValueOnce({ rows: [ROW], rowCount: 1 });
  const response = await post(JSON.stringify(BODY));
  expect(response.status).toBe(201);
  expect(await response.json()).toEqual(RECORDING);
  const params = query.mock.calls[0]![1]!;
  expect(params[0]).toBe("izmisljeni-rad");
  expect(Buffer.isBuffer(params[2]) && params[2].equals(WEBM)).toBe(true);
  expect(params.slice(3)).toEqual(["audio/webm", 45_000]);
});

it.each([
  ["over two minutes", { ...BODY, durationMs: 120_001 }],
  ["of no length", { ...BODY, durationMs: 0 }],
  ["of a type that is not allowed", { ...BODY, mediaType: "audio/wav" }],
  ["with a key too many", { ...BODY, extra: 1 }],
  ["without audio", { anchor: ANCHOR, mediaType: "audio/webm", durationMs: 1 }],
  ["with a bad anchor", { ...BODY, anchor: { nodeId: "x" } }],
  [
    "with Base64 that is not canonical",
    { ...BODY, audioBase64: `${BODY.audioBase64.slice(0, -2)}==` },
  ],
  ["of the wrong container", { ...BODY, mediaType: "audio/ogg" }],
  [
    "of a few bytes",
    { ...BODY, audioBase64: Buffer.from([0x1a, 0x45, 0xdf, 0xa3]).toString("base64") },
  ],
  [
    "over 2 MiB",
    {
      ...BODY,
      audioBase64: Buffer.concat([WEBM, Buffer.alloc(2 * 1024 * 1024)]).toString("base64"),
    },
  ],
])("refuses a recording %s and never reaches the database", async (_name, body) => {
  expect((await post(JSON.stringify(body))).status).toBe(422);
  expect(query).not.toHaveBeenCalled();
});

it("refuses a missing session, a wrong media type and broken JSON", async () => {
  expect((await fetch(base())).status).toBe(401);
  expect((await post("{}", { "content-type": "text/plain" })).status).toBe(415);
  expect((await post("{")).status).toBe(400);
  expect(query).not.toHaveBeenCalled();
});

it.each([
  ["ZD403", 404],
  ["ZD401", 401],
  ["ZD422", 422],
] as const)("maps the database error %s to %i", async (code, expected) => {
  query.mockRejectedValueOnce(Object.assign(new Error("x"), { code }));
  expect((await post(JSON.stringify(BODY))).status).toBe(expected);
});

it("serves the audio under its own type, nosniff, an ETag and a cache that asks again each time", async () => {
  query.mockResolvedValueOnce({
    rows: [{ mediaType: "audio/webm", audio: WEBM, sha256: "a".repeat(64) }],
    rowCount: 1,
  });
  const response = await fetch(`${base()}/${ID}/audio`, { headers: cookie });
  expect(response.status).toBe(200);
  expect(response.headers.get("content-type")).toBe("audio/webm");
  expect(response.headers.get("x-content-type-options")).toBe("nosniff");
  expect(response.headers.get("etag")).toBe(`"${"a".repeat(64)}"`);
  expect(response.headers.get("cache-control")).toBe("private, no-cache");
  expect(Buffer.from(await response.arrayBuffer()).equals(WEBM)).toBe(true);
});

it("answers 404 for a recording that is not there and for an id that is no UUID", async () => {
  query.mockResolvedValueOnce({ rows: [], rowCount: 0 });
  expect((await fetch(`${base()}/${ID}/audio`, { headers: cookie })).status).toBe(404);
  expect((await fetch(`${base()}/nije-uuid/audio`, { headers: cookie })).status).toBe(404);
  expect((await mutate("DELETE", `${base()}/nije-uuid`)).status).toBe(404);
  expect(query).toHaveBeenCalledTimes(1);
});

it("deletes a recording of this work only and answers 204", async () => {
  query.mockResolvedValueOnce({ rows: [ROW], rowCount: 1 });
  query.mockResolvedValueOnce({ rows: [{ removed: true }], rowCount: 1 });
  const response = await mutate("DELETE", `${base()}/${ID}`);
  expect(response.status).toBe(204);
  expect(query.mock.calls[1]![1]).toEqual([ID]);
});

it("does not delete a recording that is not in this work", async () => {
  query.mockResolvedValueOnce({ rows: [], rowCount: 0 });
  expect((await mutate("DELETE", `${base()}/${ID}`)).status).toBe(404);
  expect(query).toHaveBeenCalledTimes(1);
});

it("reads the container signature of each type", () => {
  expect(hasContainerSignature("audio/webm", WEBM)).toBe(true);
  expect(hasContainerSignature("audio/ogg", Buffer.from("OggS" + "x".repeat(16)))).toBe(true);
  expect(
    hasContainerSignature(
      "audio/mp4",
      Buffer.from("\0\0\0\u0018ftypisom" + "x".repeat(8), "latin1"),
    ),
  ).toBe(true);
  expect(hasContainerSignature("audio/mp4", WEBM)).toBe(false);
  expect(hasContainerSignature("audio/wav", WEBM)).toBe(false);
});

/** The key as a client may write it; the database gets it in lowercase. */
const REQUEST_KEY = "6A5B4C3D-2E1F-4A0B-9C8D-7E6F5A4B3C99";
const STORED_KEY = REQUEST_KEY.toLowerCase();

it("a recording with a key goes to the function that answers a repeat (ARH-S9b)", async () => {
  query.mockResolvedValueOnce({ rows: [{ id: ID }], rowCount: 1 });
  query.mockResolvedValueOnce({ rows: [ROW], rowCount: 1 });
  const response = await post(JSON.stringify({ ...BODY, requestKey: REQUEST_KEY }));
  expect(response.status).toBe(201);
  expect(await response.json()).toEqual(RECORDING);
  const [sql, params] = query.mock.calls[0]!;
  expect(sql).toContain(
    "collaboration.create_voice_comment_with_key($1, $2::uuid, $3::jsonb, $4::bytea, $5, $6)",
  );
  expect(params!.slice(0, 2)).toEqual(["izmisljeni-rad", STORED_KEY]);
  expect(JSON.parse(params![2] as string)).toEqual(ANCHOR);
  expect(WEBM.equals(params![3] as Buffer)).toBe(true);
  expect(params!.slice(4)).toEqual(["audio/webm", 45_000]);
});

it("the key with other content is 422, as is a bad key, unread (ARH-S9b)", async () => {
  query.mockRejectedValueOnce(Object.assign(new Error("ZD409"), { code: "ZD409" }));
  const answer = await post(JSON.stringify({ ...BODY, requestKey: REQUEST_KEY }));
  expect(answer.status).toBe(422);
  expect(((await answer.json()) as { code: string }).code).toBe("invalid_input");
  query.mockReset();
  expect((await post(JSON.stringify({ ...BODY, requestKey: "nije-uuid" }))).status).toBe(422);
  expect(query).not.toHaveBeenCalled();
});
