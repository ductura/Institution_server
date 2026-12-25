import { Type } from "@sinclair/typebox";

import { closed, defineRoute, error } from "../schema/index.ts";

import { NotificationState } from "./notifications.ts";
import { MUTATION_GUARD } from "./shared.ts";
import { CODE_POINT, END } from "./teacher.ts";
import { RequestKeyWithoutConflict } from "./request-key.ts";

// PORUKE-SRV poruke-medu-ulogama (Ductus#2071; Daniel 12 Dec 2026): conversations between the users
// of one institution, whatever their roles (student, teacher, mentor, administrator ...), one to one
// (direct) or in a group. Migration 20261223330000.
//
// Who may comes from the relation, never the role alone (C-23): only a member of a conversation
// reads it, writes to it and marks it read; anyone else (another user of the institution, an
// administrator, anyone of another institution) reads 404, the same as an unknown id. A
// conversation starts with any accounts of the caller's own institution; an account of another
// institution is the same as none, so no conversation crosses an institution. Its members are fixed
// when it starts. Messages are text only (no attachments), never changed or removed, and kept for
// good. Every other member is told of a new message (notifications.conversation-messages.list.get),
// never the author. Bounds per user: 20 messages a minute, 500 in 24 hours, 30 new conversations in
// 24 hours (429).
//
// POST-SRV-PORUKE-UTISAJ (Daniel 12 Dec 2026, settings and sounds): a member mutes a conversation for
// eight hours, a week or always, and archives it, each for themselves only (migration
// 20261225290000). A muted conversation makes no notification, so no sound, but its messages stay
// and count as unread; an archived one stays in the list with archived true, and no message is hidden
// from anyone. The same two routes undo them (null, false): a mute "always" that could not be undone
// would leave the feature unusable.
//
// POST-SRV-ODSUTNOST (Daniel 12 Dec 2026, settings and sounds; migration 20261225330000): a member
// who set an away period (profile.away.put) is listed in awayMemberIds of the conversation for the
// other members while it holds (a state; the words belong to the front), and the first message of
// a day to them shows their note after it, in awayNotices of the messages page: at most once a day
// per away member and conversation, never to the away person themselves. Both are optional fields.
//
// PAR-POR-KONTEKST-SRV (proposal of Studentska 20 Dec 2026; migration 20261226210000): a
// conversation may name what it is about when it starts, a course or a work, as the optional field
// context. Every member, the caller included, must have a relation to it (C-23): a course through
// an open student membership or its teaching team, a work as its own student or a teacher of it.
// Otherwise, and for a course or work that is unknown or of another institution, the answer is the
// same 404 as for an unknown account (as with messages.allow_from) and nothing is written. The
// context never changes and carries no access of its own; a direct conversation is one per pair
// and context.

export const MESSAGE_BODY_MAX = 4000;
export const CONVERSATION_TITLE_MAX = 120;
/** The caller and at most 99 others. */
export const CONVERSATION_MEMBERS_MAX = 100;
/** A page: the server reads one more to tell whether there is a next one. */
export const MESSAGES_PAGE_SIZE = 50;
// 4000 characters of 4 bytes (or a control character escaped to 6 bytes), the title and 100 ids.
const MAX_BODY_BYTES = 32_768;

const LowerUuid = Type.String({
  pattern: "^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$",
});
/** ISO 8601 UTC (Date.toISOString). */
const Instant = Type.String({ pattern: "^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}\\.\\d{3}Z$" });
const nullable = <T extends Parameters<typeof Type.Union>[0][number]>(schema: T) =>
  Type.Union([schema, Type.Null()]);

// A text without NUL and without a lone surrogate (PostgreSQL refuses both); every other refused
// character is the database's 422.
const PLAIN_TEXT = `^(?:${CODE_POINT}|[^\\u0000\\uD800-\\uDFFF])+${END}`;

/** What a conversation is about: a course, or a work (the id of its document, as the work routes). */
export const ConversationContext = Type.Union([
  closed({ kind: Type.Literal("course"), courseId: LowerUuid }),
  closed({ kind: Type.Literal("work"), workId: Type.String({ minLength: 1, maxLength: 256 }) }),
]);

/** One message of a conversation. */
export const ConversationMessage = closed({
  messageId: LowerUuid,
  conversationId: LowerUuid,
  /** The member who wrote it. */
  senderId: LowerUuid,
  body: Type.String({ minLength: 1, maxLength: MESSAGE_BODY_MAX }),
  createdAt: Instant,
});

/** One conversation of the caller, as its members read it. */
export const Conversation = closed({
  conversationId: LowerUuid,
  /** direct: exactly two members, at most one per pair; group: 2 to 100 members. */
  kind: Type.Union([Type.Literal("direct"), Type.Literal("group")]),
  /** A group's title; null for a direct conversation and a group without one. */
  title: nullable(Type.String({ minLength: 1, maxLength: CONVERSATION_TITLE_MAX })),
  /** The member who started it. */
  createdBy: LowerUuid,
  createdAt: Instant,
  /** Every member, the caller included (account ids, nothing else). */
  memberIds: Type.Array(LowerUuid, { minItems: 2, maxItems: CONVERSATION_MEMBERS_MAX }),
  /** The newest message. */
  lastMessage: nullable(ConversationMessage),
  /** How many messages of the other members the caller has not read. */
  unreadCount: Type.Integer({ minimum: 0 }),
  /** The caller's own mute holds now: no notification of a new message (messages.mute.post). */
  muted: Type.Optional(Type.Boolean()),
  /** When the caller's mute ends; null when not muted or muted always. */
  mutedUntil: Type.Optional(nullable(Instant)),
  /** The caller archived it, for the caller only (messages.archive.post). */
  archived: Type.Optional(Type.Boolean()),
  /** The other members whose away period holds now (profile.away.put); never the caller. */
  awayMemberIds: Type.Optional(Type.Array(LowerUuid, { maxItems: CONVERSATION_MEMBERS_MAX - 1 })),
  /** What it is about, fixed when it started; null when it names nothing. */
  context: Type.Optional(nullable(ConversationContext)),
});

/** The note of an away member, shown after the message that brought it (once a day). */
export const ConversationAwayNotice = closed({
  /** The message it follows, one of the page. */
  messageId: LowerUuid,
  /** The member who is away; never the reader. */
  userId: LowerUuid,
  /** The member's own plain text as it was when shown (never markup to render). */
  note: Type.String({ minLength: 1, maxLength: 500 }),
  /** When the member's period ends, as it was when shown. */
  endsAt: Instant,
  createdAt: Instant,
});

/** The caller's own state of one conversation. */
export const ConversationSetting = closed({
  conversationId: LowerUuid,
  /** The mute holds now: a new message makes no notification for the caller. */
  muted: Type.Boolean(),
  /** When the mute ends; null when not muted or muted always. */
  mutedUntil: nullable(Instant),
  /** Archived for the caller only; every member still reads every message. */
  archived: Type.Boolean(),
});

/** eight_hours, week or always from now; null unmutes. */
export const MUTE_DURATIONS = ["eight_hours", "week", "always"] as const;
export const ConversationMuteInput = closed({
  duration: nullable(Type.Union(MUTE_DURATIONS.map((d) => Type.Literal(d)))),
});
export const ConversationArchiveInput = closed({ archived: Type.Boolean() });

/** Latest activity first, a page of at most 50; nextBefore is the cursor of the next page or null. */
export const ConversationsPage = closed({
  conversations: Type.Array(Conversation, { maxItems: MESSAGES_PAGE_SIZE }),
  nextBefore: nullable(LowerUuid),
});

/** Newest first, a page of at most 50; nextBefore is the cursor of the next page or null. */
export const ConversationMessagesPage = closed({
  conversationId: LowerUuid,
  messages: Type.Array(ConversationMessage, { maxItems: MESSAGES_PAGE_SIZE }),
  nextBefore: nullable(LowerUuid),
  /**
   * The away notes shown after the messages of this page, newest first; none about the caller. A
   * message brings at most one per other member.
   */
  awayNotices: Type.Optional(
    Type.Array(ConversationAwayNotice, {
      maxItems: MESSAGES_PAGE_SIZE * (CONVERSATION_MEMBERS_MAX - 1),
    }),
  ),
});

const MessageBody = Type.String({ minLength: 1, maxLength: MESSAGE_BODY_MAX, pattern: PLAIN_TEXT });

export const ConversationInput = closed({
  /** The other members: accounts of the caller's institution; the caller's own id and repeats are dropped. */
  participantIds: Type.Array(LowerUuid, { minItems: 1, maxItems: CONVERSATION_MEMBERS_MAX }),
  /** A group's title; with one other member it makes a group instead of a direct conversation. */
  title: Type.Optional(
    nullable(Type.String({ minLength: 1, maxLength: CONVERSATION_TITLE_MAX, pattern: PLAIN_TEXT })),
  ),
  /** The first message. */
  body: MessageBody,
  /**
   * What it is about: a course or a work every member (the caller included) has a relation to;
   * absent or null names nothing. A direct conversation is one per pair and context.
   */
  context: Type.Optional(nullable(ConversationContext)),
  requestKey: RequestKeyWithoutConflict,
});

export const ConversationMessageInput = closed({
  body: MessageBody,
  requestKey: RequestKeyWithoutConflict,
});

const ConversationParams = closed({ conversationId: Type.String({ minLength: 1 }) });
const PageQuery = closed({ before: Type.Optional(LowerUuid) });

const READ_ERRORS = [
  error(401, "unauthorized"),
  error(403, "forbidden"),
  error(404, "not_found"),
  error(422, "invalid_input"),
  error(503, "unavailable"),
] as const;
const WRITE_ERRORS = [
  ...MUTATION_GUARD,
  error(401, "unauthorized"),
  error(404, "not_found"),
  error(415, "unsupported_media_type"),
  error(400, "invalid_json"),
  error(422, "invalid_input"),
  error(429, "too_many_attempts"),
  error(503, "unavailable"),
] as const;

const CONVERSATIONS_PATH = "/api/v1/conversations";
const MESSAGES_PATH = "/api/v1/conversations/{conversationId}/messages";

export const messagesConversationsGet = defineRoute({
  id: "messages.conversations.get",
  method: "GET",
  path: CONVERSATIONS_PATH,
  inventory: "app/api/conversations/route.ts",
  access: "signed_in",
  summary:
    "The signed-in user's own conversations (only those they are a member of), latest activity first (the newest message, else the start), in pages of 50; each with its kind, title, members, newest message and how many messages of the others the caller has not read. Start without a cursor; pass nextBefore as before to continue. A cursor that is not a conversation of the caller returns 404, a malformed one 422; a cross-site request returns 403.",
  request: { query: PageQuery },
  responses: [
    {
      status: 200,
      description: "one page of conversations, possibly empty",
      headers: ["cache-control"],
      body: ConversationsPage,
    },
  ],
  errors: READ_ERRORS,
});

export const messagesConversationsPost = defineRoute({
  id: "messages.conversations.post",
  method: "POST",
  path: CONVERSATIONS_PATH,
  inventory: "app/api/conversations/route.ts",
  access: "signed_in",
  summary:
    "Starts a conversation with the first message. participantIds are the other members, accounts of the caller's own institution of any role; the caller is always a member and their own id and repeats are dropped. One other member without a title is a direct conversation: if the two already have one, the message goes there and that conversation is returned. A title, or more members (at most 100 with the caller), makes a group. Every other member is told of the message, never the author. Answers 201 with the conversation and the message. 422 for no other member, too many, a title (1 to 120 characters) or text (1 to 4000, line breaks allowed) out of bounds or with control or invisible characters; 429 for more than 30 new conversations or 20 messages a minute (500 in 24 hours) of the caller; 403 for a cross-site request. An account of another institution is the same as an unknown one: 404, and nothing is written.",
  request: {
    contentType: "application/json",
    maxBodyBytes: MAX_BODY_BYTES,
    body: ConversationInput,
  },
  responses: [
    {
      status: 201,
      description: "the conversation and its new message",
      body: closed({ conversation: Conversation, message: ConversationMessage }),
    },
  ],
  errors: WRITE_ERRORS,
});

export const messagesConversationMessagesGet = defineRoute({
  id: "messages.conversation-messages.get",
  method: "GET",
  path: MESSAGES_PATH,
  inventory: "app/api/conversations/[conversationId]/messages/route.ts",
  access: "signed_in",
  summary:
    "A member reads the messages of a conversation, newest first, in pages of 50. Start without a cursor; pass nextBefore as before to continue. Anyone who is not a member (another user of the institution, an administrator, anyone of another institution), an unknown and a malformed id, and a cursor that is not a message of the conversation return the same 404; a malformed cursor returns 422; a cross-site request returns 403.",
  request: { params: ConversationParams, query: PageQuery },
  responses: [
    {
      status: 200,
      description: "one page of messages",
      headers: ["cache-control"],
      body: ConversationMessagesPage,
    },
  ],
  errors: READ_ERRORS,
});

export const messagesConversationMessagesPost = defineRoute({
  id: "messages.conversation-messages.post",
  method: "POST",
  path: MESSAGES_PATH,
  inventory: "app/api/conversations/[conversationId]/messages/route.ts",
  access: "signed_in",
  summary:
    "A member writes a message (1 to 4000 characters, line breaks allowed, no attachments) to a conversation. It is never changed or removed. Every other member is told, never the author; the conversation counts as read for the author. Answers 201 with the message. 422 for a text out of bounds or with control or invisible characters; 429 for more than 20 messages a minute or 500 in 24 hours of the caller; 403 for a cross-site request. Anyone who is not a member, an unknown and a malformed id return the same 404.",
  request: {
    params: ConversationParams,
    contentType: "application/json",
    maxBodyBytes: MAX_BODY_BYTES,
    body: ConversationMessageInput,
  },
  responses: [
    {
      status: 201,
      description: "the message as written",
      body: closed({ message: ConversationMessage }),
    },
  ],
  errors: WRITE_ERRORS,
});

export const messagesReadPost = defineRoute({
  id: "messages.read.post",
  method: "POST",
  path: "/api/v1/conversations/{conversationId}/read",
  inventory: "app/api/conversations/[conversationId]/read/route.ts",
  access: "signed_in",
  summary:
    "A member has read the conversation up to its newest message; their notifications of it are marked read too. A retry changes nothing. Anyone who is not a member, an unknown and a malformed id return the same 404; a cross-site request returns 403.",
  request: { params: ConversationParams, maxBodyBytes: 0 },
  responses: [{ status: 204, description: "conversation marked read" }],
  errors: [
    ...MUTATION_GUARD,
    error(401, "unauthorized"),
    error(404, "not_found"),
    error(503, "unavailable"),
  ],
});

// Like the other kinds with a list of their own, NOT a kind of notifications.list.get (a wider enum
// breaks clients) and not a muted kind: its own list; notifications.list.get leaves these out and
// notifications.read.post (or messages.read.post) marks them. Identifiers only, no text: read it with
// messages.conversation-messages.get.
const ConversationMessageNotification = closed({
  id: LowerUuid,
  kind: Type.Literal("conversation_message"),
  /** The conversation (the link to open); it carries no access to it. */
  targetId: LowerUuid,
  /** The conversation, the same as targetId. */
  conversationId: LowerUuid,
  /** The new message. */
  messageId: LowerUuid,
  createdAt: Instant,
  readAt: nullable(Instant),
  ...NotificationState,
});
export const ConversationMessageNotificationsPage = closed({
  notifications: Type.Array(ConversationMessageNotification, { maxItems: MESSAGES_PAGE_SIZE }),
  nextBefore: nullable(LowerUuid),
});

export const notificationsConversationMessagesGet = defineRoute({
  id: "notifications.conversation-messages.list.get",
  method: "GET",
  path: "/api/v1/notifications/conversation-messages",
  inventory: "app/api/notifications/conversation-messages/route.ts",
  access: "signed_in",
  summary:
    "The signed-in user's notifications that another member wrote in one of their conversations, newest first, each with the conversation and the message (identifiers only, no text: read it with messages.conversation-messages.get). Only the other members are told, never the author, and only the one told sees a notification. Start without a cursor; pass nextBefore as before to continue (a cursor that is not the caller's own of this kind returns 404, a malformed one 422). Mark one read with notifications.read.post, or a whole conversation with messages.read.post. notifications.list.get leaves these out.",
  request: { query: PageQuery },
  responses: [
    {
      status: 200,
      description: "one page of notifications",
      headers: ["cache-control"],
      body: ConversationMessageNotificationsPage,
    },
  ],
  errors: [
    error(401, "unauthorized"),
    error(404, "not_found"),
    error(422, "invalid_input"),
    error(503, "unavailable"),
  ],
});

const SETTING_ERRORS = [
  ...MUTATION_GUARD,
  error(401, "unauthorized"),
  error(404, "not_found"),
  error(415, "unsupported_media_type"),
  error(400, "invalid_json"),
  error(422, "invalid_input"),
  error(503, "unavailable"),
] as const;

export const messagesMutePost = defineRoute({
  id: "messages.mute.post",
  method: "POST",
  path: "/api/v1/conversations/{conversationId}/mute",
  inventory: "app/api/conversations/[conversationId]/mute/route.ts",
  access: "signed_in",
  summary:
    "A member mutes a conversation for themselves: duration eight_hours, week or always, from now (muting again replaces the end), or null to unmute it. While the mute holds a new message makes no notification for the member, so no sound either; the messages stay, count as unread and are read as before, and the other members are not affected. Answers 200 with the member's state. Anyone who is not a member (another user of the institution, an administrator, anyone of another institution), an unknown and a malformed id return the same 404; a body outside the contract 422; a cross-site request 403.",
  request: {
    params: ConversationParams,
    contentType: "application/json",
    maxBodyBytes: 256,
    body: ConversationMuteInput,
  },
  responses: [{ status: 200, description: "the member's state", body: ConversationSetting }],
  errors: SETTING_ERRORS,
});

export const messagesArchivePost = defineRoute({
  id: "messages.archive.post",
  method: "POST",
  path: "/api/v1/conversations/{conversationId}/archive",
  inventory: "app/api/conversations/[conversationId]/archive/route.ts",
  access: "signed_in",
  summary:
    "A member archives a conversation for themselves (archived true; again keeps the first time) or takes it back (false). It stays in messages.conversations.get with archived true; no message is hidden from anyone, the other members are not affected, a new message does not take it out of the archive and, unless muted, still makes a notification. Answers 200 with the member's state. Anyone who is not a member, an unknown and a malformed id return the same 404; a body outside the contract 422; a cross-site request 403.",
  request: {
    params: ConversationParams,
    contentType: "application/json",
    maxBodyBytes: 256,
    body: ConversationArchiveInput,
  },
  responses: [{ status: 200, description: "the member's state", body: ConversationSetting }],
  errors: SETTING_ERRORS,
});

export const messagesRoutes = [
  messagesConversationsGet,
  messagesConversationsPost,
  messagesConversationMessagesGet,
  messagesConversationMessagesPost,
  messagesReadPost,
  notificationsConversationMessagesGet,
  messagesMutePost,
  messagesArchivePost,
] as const;
