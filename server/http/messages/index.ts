// PORUKE-SRV poruke-medu-ulogama (Ductus#2071): conversations between the users of one institution,
// whatever their roles. Migration 20261223330000, port ../../database/messages.
//
//   GET  /api/v1/conversations                              messages.conversations.get
//   POST /api/v1/conversations                              messages.conversations.post
//   GET  /api/v1/conversations/{conversationId}/messages    messages.conversation-messages.get
//   POST /api/v1/conversations/{conversationId}/messages    messages.conversation-messages.post
//   POST /api/v1/conversations/{conversationId}/read        messages.read.post
//   GET  /api/v1/notifications/conversation-messages        notifications.conversation-messages.list.get
//   POST /api/v1/conversations/{conversationId}/mute        messages.mute.post
//   POST /api/v1/conversations/{conversationId}/archive     messages.archive.post
//
// The session decides who asks; the database decides the relation (C-23): only a member reads or
// writes, anyone else reads the same 404 as an unknown id, and an account of another institution
// is the same as none. A body outside the contract is 422 before anything is read or written; the
// writes pass the router's mutation guard first. A cross-site GET of a conversation is 403 before
// anything is read. Every JSON answer is checked against its contract before it leaves; one
// outside it is 503 and reported. Mute and archive (POST-SRV-PORUKE-UTISAJ, migration
// 20261225290000) are the member's own state only; a non-member reads the same 404 as an unknown id.
// A conversation may name the course or work it is about when it starts (PAR-POR-KONTEKST-SRV,
// migration 20261226210000): a work id that cannot be one is 404 like an unknown work, before the
// database; the database answers 404 for one some member has no relation to.
import type { IncomingMessage, ServerResponse } from "node:http";

import type { TSchema } from "@sinclair/typebox";
import { Value } from "@sinclair/typebox/value";

import {
  ConversationMessageNotificationsPage,
  isWorkId,
  ConversationSetting,
  MESSAGES_PAGE_SIZE,
  messagesArchivePost,
  messagesConversationMessagesGet,
  messagesConversationMessagesPost,
  messagesConversationsGet,
  messagesConversationsPost,
  messagesMutePost,
  messagesReadPost,
  notificationsConversationMessagesGet,
} from "../../contracts/index.ts";
import {
  type ConversationContext,
  createMessagesPort,
  createNotifications,
  type ConversationSettingResult,
  type MessagesPort,
  type MessagesRefusal,
  type MuteDuration,
  type WithActor,
} from "../../database/index.ts";
import { liveSessionTokenFromCookie } from "../../session/index.ts";
import {
  parseJson,
  readBodyWithLimit,
  refuse,
  reportServerError,
  requestIdOf,
  type Route,
  sendJson,
  sendProblem,
} from "../index.ts";

const BODY_TIMEOUT_MS = 10_000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
const LOWER_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;

const idOf = (value: string | null | undefined): string | null =>
  value !== null && value !== undefined && UUID.test(value) ? value.toLowerCase() : null;

/** A GET from another site is refused before anything is read; a navigation (none) is allowed. */
function crossSite(request: IncomingMessage): boolean {
  const site = request.headersDistinct["sec-fetch-site"];
  return (
    site !== undefined && (site.length !== 1 || (site[0] !== "same-origin" && site[0] !== "none"))
  );
}

function bodyOf(
  contract: { responses: readonly { status: number; body?: TSchema }[] },
  status: number,
): TSchema {
  const body = contract.responses.find((response) => response.status === status)?.body;
  if (body === undefined) throw new Error("no answer schema");
  return body;
}
const CONVERSATIONS_BODY = bodyOf(messagesConversationsGet, 200);
const MESSAGES_BODY = bodyOf(messagesConversationMessagesGet, 200);
const STARTED_BODY = bodyOf(messagesConversationsPost, 201);
const POSTED_BODY = bodyOf(messagesConversationMessagesPost, 201);

/** The one query parameter `before`, if any: a malformed or extra parameter is undefined (422). */
function beforeOf(request: IncomingMessage): string | null | undefined {
  const query = new URLSearchParams((request.url ?? "").split("?").slice(1).join("?"));
  const before = query.get("before");
  if (query.size > Number(before !== null)) return undefined;
  if (before === null) return null;
  return LOWER_UUID.test(before) ? before : undefined;
}

function refusalSent(response: ServerResponse, result: { status: string }): boolean {
  switch ((result as MessagesRefusal).status) {
    case "unauthorized":
      sendProblem(response, 401, "unauthorized");
      return true;
    case "not_found":
      sendProblem(response, 404, "not_found");
      return true;
    case "invalid_input":
      sendProblem(response, 422, "invalid_input");
      return true;
    case "too_many_attempts":
      sendProblem(response, 429, "too_many_attempts");
      return true;
    default:
      return false;
  }
}

function outside(response: ServerResponse, id: string): void {
  reportServerError("route", new Error("answer outside the contract"), requestIdOf(response), id);
  sendProblem(response, 503, "unavailable");
}

async function guarded(response: ServerResponse, id: string, run: () => Promise<void>) {
  try {
    await run();
  } catch (error) {
    reportServerError("route", error, requestIdOf(response), id);
    sendProblem(response, 503, "unavailable");
  }
}

/** The JSON body of a write, or undefined when a refusal was sent. */
async function jsonBody(
  request: IncomingMessage,
  response: ServerResponse,
  contract:
    | typeof messagesConversationsPost
    | typeof messagesConversationMessagesPost
    | typeof messagesMutePost
    | typeof messagesArchivePost,
): Promise<unknown> {
  const types = request.headersDistinct["content-type"];
  if (types?.length !== 1 || types[0]?.split(";")[0]?.trim().toLowerCase() !== "application/json") {
    refuse(response, 415, "unsupported_media_type");
    return undefined;
  }
  const raw = await readBodyWithLimit(request, contract.request.maxBodyBytes!, BODY_TIMEOUT_MS);
  if (!raw.ok) {
    refuse(response, raw.status, raw.reason);
    return undefined;
  }
  const json = parseJson(raw.bytes);
  if (!json.ok) {
    sendProblem(response, 400, "invalid_json");
    return undefined;
  }
  if (!Value.Check(contract.request.body!, json.value)) {
    sendProblem(response, 422, "invalid_input");
    return undefined;
  }
  return json.value;
}

export function createMessagesRoutes(
  port: MessagesPort,
  notifications: Pick<ReturnType<typeof createNotifications>, "listConversationMessages">,
): Route[] {
  const listConversations: Route = {
    contract: messagesConversationsGet,
    async handle(request, response) {
      if (crossSite(request)) return sendProblem(response, 403, "forbidden");
      const token = liveSessionTokenFromCookie(request.headers.cookie);
      if (token === undefined) return sendProblem(response, 401, "unauthorized");
      const before = beforeOf(request);
      if (before === undefined) return sendProblem(response, 422, "invalid_input");
      await guarded(response, messagesConversationsGet.id, async () => {
        const result = await port.conversations(token, before);
        if (refusalSent(response, result) || result.status !== "read") return;
        if (Value.Check(CONVERSATIONS_BODY, result.page)) {
          return sendJson(response, 200, result.page);
        }
        outside(response, messagesConversationsGet.id);
      });
    },
  };

  const listMessages: Route = {
    contract: messagesConversationMessagesGet,
    async handle(request, response, params) {
      if (crossSite(request)) return sendProblem(response, 403, "forbidden");
      const token = liveSessionTokenFromCookie(request.headers.cookie);
      if (token === undefined) return sendProblem(response, 401, "unauthorized");
      const conversationId = idOf(params?.conversationId);
      if (conversationId === null) return sendProblem(response, 404, "not_found");
      const before = beforeOf(request);
      if (before === undefined) return sendProblem(response, 422, "invalid_input");
      await guarded(response, messagesConversationMessagesGet.id, async () => {
        const result = await port.messages(token, conversationId, before);
        if (refusalSent(response, result) || result.status !== "read") return;
        if (Value.Check(MESSAGES_BODY, result.page)) return sendJson(response, 200, result.page);
        outside(response, messagesConversationMessagesGet.id);
      });
    },
  };

  const start: Route = {
    contract: messagesConversationsPost,
    async handle(request, response) {
      const token = liveSessionTokenFromCookie(request.headers.cookie);
      if (token === undefined) return refuse(response, 401, "unauthorized");
      const value = await jsonBody(request, response, messagesConversationsPost);
      if (value === undefined) return;
      const input = value as {
        participantIds: string[];
        title?: string | null;
        body: string;
        context?: ConversationContext | null;
        requestKey?: string;
      };
      const context = input.context ?? null;
      if (context?.kind === "work" && !isWorkId(context.workId)) {
        return sendProblem(response, 404, "not_found");
      }
      await guarded(response, messagesConversationsPost.id, async () => {
        const result = await port.start(token, {
          participantIds: input.participantIds,
          title: input.title ?? null,
          body: input.body,
          context,
          ...(input.requestKey === undefined ? {} : { requestKey: input.requestKey.toLowerCase() }),
        });
        if (refusalSent(response, result) || result.status !== "created") return;
        const answer = { conversation: result.conversation, message: result.message };
        if (Value.Check(STARTED_BODY, answer)) return sendJson(response, 201, answer);
        outside(response, messagesConversationsPost.id);
      });
    },
  };

  const post: Route = {
    contract: messagesConversationMessagesPost,
    async handle(request, response, params) {
      const token = liveSessionTokenFromCookie(request.headers.cookie);
      if (token === undefined) return refuse(response, 401, "unauthorized");
      const value = await jsonBody(request, response, messagesConversationMessagesPost);
      if (value === undefined) return;
      const conversationId = idOf(params?.conversationId);
      if (conversationId === null) return sendProblem(response, 404, "not_found");
      const { body, requestKey } = value as { body: string; requestKey?: string };
      await guarded(response, messagesConversationMessagesPost.id, async () => {
        const result = await port.post(token, conversationId, body, requestKey?.toLowerCase());
        if (refusalSent(response, result) || result.status !== "created") return;
        const answer = { message: result.message };
        if (Value.Check(POSTED_BODY, answer)) return sendJson(response, 201, answer);
        outside(response, messagesConversationMessagesPost.id);
      });
    },
  };

  const markRead: Route = {
    contract: messagesReadPost,
    async handle(request, response, params) {
      const token = liveSessionTokenFromCookie(request.headers.cookie);
      if (token === undefined) return refuse(response, 401, "unauthorized");
      const conversationId = idOf(params?.conversationId);
      if (conversationId === null) return refuse(response, 404, "not_found");
      const raw = await readBodyWithLimit(
        request,
        messagesReadPost.request.maxBodyBytes!,
        BODY_TIMEOUT_MS,
      );
      if (!raw.ok) return refuse(response, raw.status, raw.reason);
      await guarded(response, messagesReadPost.id, async () => {
        const result = await port.markRead(token, conversationId);
        if (refusalSent(response, result)) return;
        response.writeHead(204, { "cache-control": "no-store" });
        response.end();
      });
    },
  };

  const listNotifications: Route = {
    contract: notificationsConversationMessagesGet,
    async handle(request, response) {
      const token = liveSessionTokenFromCookie(request.headers.cookie);
      if (token === undefined) return sendProblem(response, 401, "unauthorized");
      const before = beforeOf(request);
      if (before === undefined) return sendProblem(response, 422, "invalid_input");
      try {
        const rows = await notifications.listConversationMessages(token, before);
        const page = rows.slice(0, MESSAGES_PAGE_SIZE);
        const nextBefore = rows.length > page.length ? (page.at(-1)?.id ?? null) : null;
        const body = { notifications: page, nextBefore };
        if (!Value.Check(ConversationMessageNotificationsPage, body)) {
          return outside(response, notificationsConversationMessagesGet.id);
        }
        return sendJson(response, 200, body);
      } catch (error) {
        const code = (error as { code?: unknown } | null)?.code;
        if (code === "ZD401") return sendProblem(response, 401, "unauthorized");
        // A cursor that is not the caller's own notification of this kind.
        if (code === "ZD403") return sendProblem(response, 404, "not_found");
        reportServerError(
          "route",
          error,
          requestIdOf(response),
          notificationsConversationMessagesGet.id,
        );
        return sendProblem(response, 503, "unavailable");
      }
    },
  };

  /** A route that sets the member's own state of a conversation from a JSON body. */
  const setting = (
    contract: typeof messagesMutePost | typeof messagesArchivePost,
    save: (
      token: string,
      conversationId: string,
      value: unknown,
    ) => Promise<ConversationSettingResult>,
  ): Route => ({
    contract,
    async handle(request, response, params) {
      const token = liveSessionTokenFromCookie(request.headers.cookie);
      if (token === undefined) return refuse(response, 401, "unauthorized");
      const value = await jsonBody(request, response, contract);
      if (value === undefined) return;
      const conversationId = idOf(params?.conversationId);
      if (conversationId === null) return sendProblem(response, 404, "not_found");
      await guarded(response, contract.id, async () => {
        const result = await save(token, conversationId, value);
        if (refusalSent(response, result) || result.status !== "saved") return;
        if (Value.Check(ConversationSetting, result.setting)) {
          return sendJson(response, 200, result.setting);
        }
        outside(response, contract.id);
      });
    },
  });
  const mute = setting(messagesMutePost, (token, id, value) =>
    port.mute(token, id, (value as { duration: MuteDuration | null }).duration),
  );
  const archive = setting(messagesArchivePost, (token, id, value) =>
    port.archive(token, id, (value as { archived: boolean }).archived),
  );

  return [listConversations, start, listMessages, post, markRead, listNotifications, mute, archive];
}

/** The routes over main's application withActor. */
export function createMessagesRoutesFor(main: { withActor: WithActor }): Route[] {
  return createMessagesRoutes(
    createMessagesPort(main.withActor),
    createNotifications(main.withActor),
  );
}
