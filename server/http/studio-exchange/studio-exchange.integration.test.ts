import { randomBytes, randomUUID } from "node:crypto";

import { afterEach, expect, it, vi } from "vitest";

import type { WithActor } from "../../database/index.ts";
import { createDatabases, createLayers, startServer, type Running } from "../index.ts";
import { withRefs } from "../../../test-support/work-ref/index.ts";
import { createStudioExchangeRoutesFor } from "./index.ts";

const ORIGIN = "https://ductura.example.invalid";
const TOKEN = randomBytes(32).toString("base64url");
const COOKIE = `__Host-ductus_session=${TOKEN}`;
const HEADERS = { cookie: COOKIE, origin: ORIGIN, "content-type": "application/json" };
const WORK = "rad/primjer";
const ITEM = { id: randomUUID(), revision: 1 };
const CLIP = "data:audio/wav;base64," + btoa("RIFF0000WAVE");
const PASSAGE = { nodeId: "p1", quote: "Nalaz" };
const AUDIO = { lane: "audio", ...PASSAGE, note: "", audio: CLIP };
const REFLECTION = {
  lane: "portfolio",
  period: "Prosinac",
  skill: "Argumentacija",
  text: "Primjer.",
};
const DRAFT = { ...REFLECTION, lane: "private" };
const MENTOR = { id: randomUUID(), name: "Izmišljena osoba" };
const TOPIC = { lane: "mentors", ...PASSAGE, topic: "Pitanje", lead: "Prvi savjet." };

let running: Running | undefined;
afterEach(async () => {
  await running?.close();
  running = undefined;
});

type Query = (sql: string, values?: readonly unknown[]) => Promise<object[]>;
async function fixture(query: Query) {
  const operation = vi.fn(query);
  const withActor: WithActor = async (token, run) => {
    expect(token).toBe(TOKEN);
    return run({
      async query<Row>(sql: string, values?: readonly unknown[]) {
        if (sql.includes("touch_current_session")) return { rows: [] as Row[], rowCount: 0 };
        const rows = await operation(sql, values);
        return { rows: rows as Row[], rowCount: rows.length };
      },
    });
  };
  running = await startServer({
    host: "127.0.0.1",
    port: 0,
    databases: createDatabases(),
    layers: createLayers({ expectedOrigin: ORIGIN }),
    routes: createStudioExchangeRoutesFor({ withActor: withRefs(withRefs(withActor)) }),
  });
  const url = `http://127.0.0.1:${running.port}/api/v1/works/${encodeURIComponent(WORK)}/studio-exchange/`;
  return { url, operation };
}

const get = (url: string) => fetch(url, { headers: { cookie: COOKIE } });
const post = (url: string, body: unknown, headers: Record<string, string> = HEADERS) =>
  fetch(url, { method: "POST", headers, body: JSON.stringify(body) });

it("checks session, path, origin, content type and JSON before a database call", async () => {
  const { url, operation } = await fixture(async () => []);
  const path = url + "audio";
  expect((await fetch(path)).status).toBe(401);
  expect(
    (await post(path, {}, { origin: ORIGIN, "content-type": "application/json" })).status,
  ).toBe(401);
  expect((await post(path, {}, { ...HEADERS, origin: "https://other.invalid" })).status).toBe(403);
  expect((await post(path, {}, { ...HEADERS, "content-type": "text/plain" })).status).toBe(415);
  expect((await fetch(path, { method: "POST", headers: HEADERS, body: "{" })).status).toBe(400);
  expect((await get(path.replace(encodeURIComponent(WORK), "%20rad"))).status).toBe(404);
  expect((await get(url + "unknown")).status).toBe(404);
  expect((await post(url + "unknown", {})).status).toBe(404);
  expect(operation).not.toHaveBeenCalled();
});

it("rejects malformed, blank and cross-lane commands without attempting a write", async () => {
  const { url, operation } = await fixture(async () => []);
  const create = { ...AUDIO, op: "create" };
  for (const body of [
    null,
    [],
    {},
    { ...REFLECTION, op: "create" },
    { ...create, authorId: randomUUID() },
    { ...create, quote: " \n\t " },
    { ...create, nodeId: "x".repeat(257) },
    { ...create, note: "\u0000" },
    { ...create, note: "\ud800" },
    { ...create, note: "x".repeat(1801) },
    { ...create, audio: "data:audio/wav;base64," + btoa("Not a clip.") },
    { ...create, audio: "data:audio/wav;base64," + btoa("RIFF0000WAVE".padEnd(310001, "x")) },
    { lane: "audio", op: "revoke", ...ITEM, revision: 0 },
  ])
    expect((await post(url + "audio", body)).status).toBe(422);
  expect(operation).not.toHaveBeenCalled();
});

it("confirms each accepted command without echoing any content", async () => {
  const { url, operation } = await fixture(async () => [{ saved: true }]);
  for (const body of [
    { ...AUDIO, op: "create" },
    { lane: "audio", op: "revoke", ...ITEM },
    { ...REFLECTION, op: "create" },
    { lane: "portfolio", op: "feedback", ...ITEM, text: "Savjet." },
    { lane: "portfolio", op: "revoke", ...ITEM },
    { ...DRAFT, op: "create" },
    { lane: "private", op: "share", ...ITEM },
    { lane: "private", op: "revoke", ...ITEM },
    { lane: "portfolio", op: "withdraw", ...ITEM },
    { ...TOPIC, op: "create", otherId: MENTOR.id },
    ...["second", "propose", "return"].map((op) => ({
      lane: "mentors",
      op,
      ...ITEM,
      text: "Prijedlog.",
    })),
    { lane: "mentors", op: "approve", ...ITEM },
  ]) {
    const response = await post(url + body.lane, body);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ saved: true });
    expect(operation).toHaveBeenLastCalledWith(expect.stringContaining("write_studio_exchange("), [
      WORK,
      body.lane,
      JSON.stringify(body),
    ]);
  }
});

it("passes the request key beside the command; only a new entry takes one", async () => {
  const { url, operation } = await fixture(async () => [{ saved: true }]);
  const requestKey = randomUUID();
  const command = { ...AUDIO, op: "create" };
  expect((await post(url + "audio", { ...command, requestKey })).status).toBe(200);
  expect(operation).toHaveBeenLastCalledWith(
    expect.stringContaining("write_studio_exchange_with_key("),
    [WORK, "audio", JSON.stringify(command), requestKey],
  );
  const calls = operation.mock.calls.length;
  for (const refused of [
    { ...command, requestKey: "nije-uuid" },
    { ...{ lane: "audio", op: "revoke", ...ITEM }, requestKey },
  ]) {
    expect((await post(url + "audio", refused)).status).toBe(422);
  }
  expect(operation).toHaveBeenCalledTimes(calls);
});

it("a key used for other content is a 409", async () => {
  const { url } = await fixture(async () => {
    throw Object.assign(new Error("izmišljeno"), { code: "ZD409" });
  });
  const answer = await post(url + "audio", {
    ...{ ...AUDIO, op: "create" },
    requestKey: randomUUID(),
  });
  expect(answer.status).toBe(409);
});

it("returns only the requested lane and never caches the response", async () => {
  const feeds = [
    { items: [{ ...AUDIO, ...ITEM, own: false }], candidates: [] },
    { items: [{ ...DRAFT, ...ITEM }], candidates: [] },
    { items: [{ ...REFLECTION, ...ITEM, feedback: "" }], candidates: [] },
    {
      items: [
        {
          ...TOPIC,
          ...ITEM,
          side: "lead",
          second: "",
          proposal: "",
          objection: "",
          final: "",
          proposedBy: "",
          otherName: MENTOR.name,
        },
      ],
      candidates: [MENTOR],
    },
  ];
  for (const feed of feeds) {
    const { url, operation } = await fixture(async () => [{ feed: JSON.stringify(feed) }]);
    const lane = feed.items[0]!.lane;
    const response = await get(url + lane);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(await response.json()).toEqual(feed);
    expect(operation).toHaveBeenCalledExactlyOnceWith(
      expect.stringContaining("get_studio_exchange("),
      [WORK, lane],
    );
    await running?.close();
    running = undefined;
  }
});

it("does not pass through cross-lane data, identities, unknown fields or invalid sound", async () => {
  const audio = { ...AUDIO, ...ITEM, own: true };
  const feeds = [
    { items: [{ ...REFLECTION, ...ITEM, feedback: "" }], candidates: [] },
    { items: [], candidates: [MENTOR] },
    { items: [{ ...audio, authorId: MENTOR.id }], candidates: [] },
    {
      items: [{ ...audio, audio: "data:audio/wav;base64," + btoa("Not a clip.") }],
      candidates: [],
    },
    { items: [audio], candidates: [], extra: true },
  ];
  const { url } = await fixture(async () => [{ feed: JSON.stringify(feeds.shift()) }]);
  while (feeds.length) {
    const response = await get(url + "audio");
    expect(response.status).toBe(503);
    expect(await response.text()).not.toContain(MENTOR.id);
  }
});

it("accepts only the source lane for reflection transfers and rejects mixed lists", async () => {
  const feeds = [
    { items: [{ ...DRAFT, ...ITEM }], candidates: [] },
    { items: [{ ...DRAFT, ...ITEM, feedback: "Prethodni komentar." }], candidates: [] },
    { items: [{ ...DRAFT, ...ITEM }], candidates: [MENTOR] },
  ];
  const { url, operation } = await fixture(async () => [{ feed: JSON.stringify(feeds.shift()) }]);
  for (const [lane, op] of [
    ["private", "withdraw"],
    ["portfolio", "share"],
    ["private", "feedback"],
  ]) {
    expect((await post(url + lane, { ...ITEM, lane, op })).status).toBe(422);
  }
  expect(operation).not.toHaveBeenCalled();
  for (const lane of ["portfolio", "private", "private"]) {
    const response = await get(url + lane);
    expect(response.status).toBe(503);
    expect(await response.text()).not.toContain(DRAFT.text);
  }
});

it("checks each returned mentor proposal and limits the history to fifty exchanges", async () => {
  const note = { proposal: "Usporedi.", proposedBy: "second", objection: "Objasni." };
  const history = [
    [note],
    [{ ...note, objection: "  " }],
    [{ ...note, proposedBy: "" }],
    Array(51).fill(note),
  ];
  const { url } = await fixture(async () => [
    {
      feed: JSON.stringify({
        candidates: [],
        items: [
          {
            ...TOPIC,
            ...ITEM,
            side: "lead",
            second: "Savjet.",
            proposal: "",
            proposedBy: "",
            objection: note.objection,
            final: "",
            otherName: MENTOR.name,
            history: history.shift(),
          },
        ],
      }),
    },
  ]);
  const accepted = await get(url + "mentors");
  expect(accepted.status).toBe(200);
  expect(await accepted.json()).toMatchObject({ items: [{ history: [note] }] });
  while (history.length) {
    const invalid = await get(url + "mentors");
    expect(invalid.status).toBe(503);
    expect(await invalid.text()).not.toContain(note.proposal);
  }
});

it("maps only the closed set of database refusals", async () => {
  const codes = ["ZD401", "ZD403", "ZD409", "ZD422", "XX000"];
  const { url } = await fixture(async () => {
    throw Object.assign(new Error("private"), { code: codes.shift() });
  });
  for (const status of [401, 404, 409, 422, 503]) {
    const response = await post(url + "portfolio", { ...REFLECTION, op: "create" });
    expect(response.status).toBe(status);
    expect(await response.text()).not.toContain("private");
  }
});
