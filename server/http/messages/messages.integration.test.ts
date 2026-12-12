// PORUKE-SRV: the message routes on a real server with the real pipeline, over a fake port: success
// shapes (200 pages, 201, 204), 401, cross-site GET 403, malformed ids 404, malformed cursor 422,
// bodies outside the contract 422 before the port, a wrong content type 415, refusals of the port as
// problems (404, 422, 429), and 503 for an answer outside the contract. All values are invented.
import { afterEach, describe, expect, it } from "vitest";

import type {
  ConversationMessagePostResult,
  ConversationMessagesResult,
  ConversationReadResult,
  ConversationRow,
  ConversationsResult,
  ConversationStartResult,
  MessagesPort,
} from "../../database/index.ts";
import { createDatabases, createLayers, type Running, startServer } from "../index.ts";

import { createMessagesRoutes } from "./index.ts";

const ORIGIN = "https://ductura.example.invalid";
const COOKIE = "__Host-ductus_session=izmisljeni-token-poruke-0000000000000000001";
const WRITE = {
  cookie: COOKIE,
  origin: ORIGIN,
  "sec-fetch-site": "same-origin",
  "content-type": "application/json",
};
const ME = "00000000-0000-4000-8000-000000000104";
const OTHER = "00000000-0000-4000-8000-000000000102";
const CONVERSATION = "00000000-0000-4000-8000-0000003510c1";
const MESSAGE = {
  messageId: "00000000-0000-4000-8000-0000003510a1",
  conversationId: CONVERSATION,
  senderId: ME,
  body: "Izmišljena poruka.\nDrugi redak.",
  createdAt: "2026-12-12T08:00:00.123Z",
};
const CONVERSATION_ROW: ConversationRow = {
  conversationId: CONVERSATION,
  kind: "direct",
  title: null,
  createdBy: ME,
  createdAt: "2026-12-12T08:00:00.123Z",
  memberIds: [OTHER, ME],
  lastMessage: MESSAGE,
  unreadCount: 0,
};
const NOTICE = {
  id: "00000000-0000-4000-8000-0000003510e1",
  kind: "conversation_message",
  targetId: CONVERSATION,
  conversationId: CONVERSATION,
  messageId: MESSAGE.messageId,
  createdAt: "2026-12-12T08:00:00.123Z",
  readAt: null,
  archivedAt: null,
  snoozedUntil: null,
};

let running: Running | undefined;
let calls: unknown[][] = [];
let conversations: () => Promise<ConversationsResult> = async () => ({
  status: "read",
  page: { conversations: [CONVERSATION_ROW], nextBefore: null },
});
let messages: () => Promise<ConversationMessagesResult> = async () => ({
  status: "read",
  page: { conversationId: CONVERSATION, messages: [MESSAGE], nextBefore: null },
});
let started: () => Promise<ConversationStartResult> = async () => ({
  status: "created",
  conversation: CONVERSATION_ROW,
  message: MESSAGE,
});
let posted: () => Promise<ConversationMessagePostResult> = async () => ({
  status: "created",
  message: MESSAGE,
});
let read: () => Promise<ConversationReadResult> = async () => ({ status: "read" });
let notices: () => Promise<unknown[]> = async () => [NOTICE];

async function start(): Promise<string> {
  const port: MessagesPort = {
    conversations: async (...a) => (calls.push(["conversations", ...a]), conversations()),
    messages: async (...a) => (calls.push(["messages", ...a]), messages()),
    start: async (...a) => (calls.push(["start", ...a]), started()),
    post: async (...a) => (calls.push(["post", ...a]), posted()),
    markRead: async (...a) => (calls.push(["markRead", ...a]), read()),
  };
  running = await startServer({
    host: "127.0.0.1",
    port: 0,
    databases: createDatabases(),
    layers: createLayers({ expectedOrigin: ORIGIN }),
    routes: createMessagesRoutes(port, {
      listConversationMessages: async (...a) => (calls.push(["notices", ...a]), notices()) as never,
    }),
  });
  return `http://127.0.0.1:${running.port}/api/v1`;
}

afterEach(async () => {
  calls = [];
  conversations = async () => ({
    status: "read",
    page: { conversations: [CONVERSATION_ROW], nextBefore: null },
  });
  messages = async () => ({
    status: "read",
    page: { conversationId: CONVERSATION, messages: [MESSAGE], nextBefore: null },
  });
  started = async () => ({ status: "created", conversation: CONVERSATION_ROW, message: MESSAGE });
  posted = async () => ({ status: "created", message: MESSAGE });
  read = async () => ({ status: "read" });
  notices = async () => [NOTICE];
  await running?.close();
  running = undefined;
});

const get = (url: string, headers: Record<string, string> = { cookie: COOKIE }) =>
  fetch(url, { headers });
const post = (url: string, body?: unknown, headers: Record<string, string> = WRITE) =>
  fetch(url, {
    method: "POST",
    headers,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });

describe("reads", () => {
  it("lists the caller's conversations and passes the cursor", async () => {
    const base = await start();
    const response = await get(`${base}/conversations?before=${CONVERSATION}`);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ conversations: [CONVERSATION_ROW], nextBefore: null });
    expect(calls).toEqual([["conversations", expect.any(String), CONVERSATION]]);
  });

  it("reads the messages of a conversation, the id lower-cased", async () => {
    const base = await start();
    const response = await get(`${base}/conversations/${CONVERSATION.toUpperCase()}/messages`);
    expect(response.status).toBe(200);
    expect(calls).toEqual([["messages", expect.any(String), CONVERSATION, null]]);
  });

  it("401 without a session, 403 cross-site, 404 malformed id, 422 bad cursor, none reach the port", async () => {
    const base = await start();
    expect((await get(`${base}/conversations`, {})).status).toBe(401);
    expect(
      (await get(`${base}/conversations`, { cookie: COOKIE, "sec-fetch-site": "cross-site" }))
        .status,
    ).toBe(403);
    expect((await get(`${base}/conversations/nope/messages`)).status).toBe(404);
    expect((await get(`${base}/conversations?before=nope`)).status).toBe(422);
    expect((await get(`${base}/conversations?other=1`)).status).toBe(422);
    expect((await get(`${base}/conversations/${CONVERSATION}/messages?before=x`)).status).toBe(422);
    expect(calls).toEqual([]);
  });

  it("a non-member is the port's not_found: 404", async () => {
    messages = async () => ({ status: "not_found" });
    const base = await start();
    expect((await get(`${base}/conversations/${CONVERSATION}/messages`)).status).toBe(404);
  });

  it("an answer outside the contract is 503", async () => {
    conversations = async () => ({
      status: "read",
      page: { conversations: [{ ...CONVERSATION_ROW, unreadCount: -1 }], nextBefore: null },
    });
    const base = await start();
    expect((await get(`${base}/conversations`)).status).toBe(503);
  });
});

describe("writes", () => {
  it("starts a conversation: 201 with the conversation and the message", async () => {
    const base = await start();
    const response = await post(`${base}/conversations`, { participantIds: [OTHER], body: "Bok." });
    expect(response.status).toBe(201);
    expect(await response.json()).toEqual({ conversation: CONVERSATION_ROW, message: MESSAGE });
    expect(calls).toEqual([
      ["start", expect.any(String), { participantIds: [OTHER], title: null, body: "Bok." }],
    ]);
  });

  it("writes a message: 201", async () => {
    const base = await start();
    const response = await post(`${base}/conversations/${CONVERSATION}/messages`, { body: "Bok." });
    expect(response.status).toBe(201);
    expect(await response.json()).toEqual({ message: MESSAGE });
    expect(calls).toEqual([["post", expect.any(String), CONVERSATION, "Bok."]]);
  });

  it("refuses bodies outside the contract before the port", async () => {
    const base = await start();
    for (const body of [
      { participantIds: [], body: "x" },
      { participantIds: [OTHER], body: "" },
      { participantIds: [OTHER], body: "x".repeat(4001) },
      { participantIds: ["NOPE"], body: "x" },
      { participantIds: [OTHER], body: "x", title: "t".repeat(121) },
      { participantIds: [OTHER], body: "x", extra: true },
    ]) {
      expect((await post(`${base}/conversations`, body)).status, JSON.stringify(body)).toBe(422);
    }
    expect(
      (await post(`${base}/conversations/${CONVERSATION}/messages`, { body: "" })).status,
    ).toBe(422);
    expect(
      (await post(`${base}/conversations/${CONVERSATION}/messages`, { body: "a\u0000" })).status,
    ).toBe(422);
    expect(
      (
        await post(
          `${base}/conversations/${CONVERSATION}/messages`,
          { body: "x" },
          {
            ...WRITE,
            "content-type": "text/plain",
          },
        )
      ).status,
    ).toBe(415);
    expect(calls).toEqual([]);
  });

  it("maps the port's refusals: 404, 422 and 429", async () => {
    const base = await start();
    for (const [status, code] of [
      ["not_found", 404],
      ["invalid_input", 422],
      ["too_many_requests", 429],
      ["unauthorized", 401],
    ] as const) {
      posted = async () => ({ status });
      started = async () => ({ status });
      expect(
        (await post(`${base}/conversations/${CONVERSATION}/messages`, { body: "x" })).status,
      ).toBe(code);
      expect(
        (await post(`${base}/conversations`, { participantIds: [OTHER], body: "x" })).status,
      ).toBe(code);
    }
  });

  it("401 without a session and 403 cross-site before the port", async () => {
    const base = await start();
    expect(
      (
        await post(
          `${base}/conversations`,
          { participantIds: [OTHER], body: "x" },
          {
            origin: ORIGIN,
            "sec-fetch-site": "same-origin",
            "content-type": "application/json",
          },
        )
      ).status,
    ).toBe(401);
    expect(
      (
        await post(
          `${base}/conversations`,
          { participantIds: [OTHER], body: "x" },
          {
            ...WRITE,
            "sec-fetch-site": "cross-site",
          },
        )
      ).status,
    ).toBe(403);
    expect(calls).toEqual([]);
  });

  it("marks a conversation read: 204; a non-member 404; a body 413", async () => {
    const base = await start();
    expect((await post(`${base}/conversations/${CONVERSATION}/read`)).status).toBe(204);
    expect(calls).toEqual([["markRead", expect.any(String), CONVERSATION]]);
    read = async () => ({ status: "not_found" });
    expect((await post(`${base}/conversations/${CONVERSATION}/read`)).status).toBe(404);
    expect((await post(`${base}/conversations/nope/read`)).status).toBe(404);
    expect((await post(`${base}/conversations/${CONVERSATION}/read`, { x: 1 })).status).toBe(413);
  });
});

describe("notifications", () => {
  it("lists the caller's notices of new messages, paging by 50", async () => {
    const base = await start();
    const response = await get(`${base}/notifications/conversation-messages`);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ notifications: [NOTICE], nextBefore: null });
    const many = Array.from({ length: 51 }, (_, i) => ({
      ...NOTICE,
      id: `00000000-0000-4000-8000-${String(i + 1).padStart(12, "0")}`,
    }));
    notices = async () => many;
    const page = (await (await get(`${base}/notifications/conversation-messages`)).json()) as {
      notifications: unknown[];
      nextBefore: string;
    };
    expect(page.notifications).toHaveLength(50);
    expect(page.nextBefore).toBe("00000000-0000-4000-8000-000000000050");
  });

  it("a cursor not of the caller is 404, a malformed one 422, no session 401", async () => {
    notices = async () => {
      throw Object.assign(new Error("forbidden"), { code: "ZD403" });
    };
    const base = await start();
    expect(
      (await get(`${base}/notifications/conversation-messages?before=${CONVERSATION}`)).status,
    ).toBe(404);
    expect((await get(`${base}/notifications/conversation-messages?before=x`)).status).toBe(422);
    expect((await get(`${base}/notifications/conversation-messages`, {})).status).toBe(401);
  });
});
