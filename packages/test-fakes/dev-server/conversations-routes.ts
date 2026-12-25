// PORUKE-SRV: conversations between the users of one institution, whatever their roles, in the dev
// fake server. Only a member reads, writes and marks a conversation read; anyone else reads 404, the
// same as an unknown id. A direct conversation is one per pair (a second start reuses it), a group
// has a title or three and more members. Messages are text only and append-only; every other member
// (never the author) gets a notification, listed by notifications.conversation-messages.list.get.
// The real rules and bounds are in migration 20261223330000. POST-SRV-PORUKE-UTISAJ: a member mutes
// (eight hours, a week, always; null unmutes) and archives (false takes back) a conversation for
// themselves; while the mute holds the member is not told of a new message (migration 20261225290000).
// PAR-POR-KONTEKST-SRV: a conversation may name the course or work it is about; every member must
// be a student or teacher of the course, or the work's student or a teacher of its course, else 404
// as an unknown account. A direct conversation is one per pair and context (migration 20261226210000).
import { requestKeyOf } from "./request-key.ts";
import type { Handlers } from "./server.ts";
import { addNotificationOwnerCheck, stateOf } from "./notification-archive-routes.ts";
import { courseOfWork, courseTeachers, type Course, IDS, type State } from "./state.ts";

const PAGE = 50;
const MEMBERS_MAX = 100;
const PER_MINUTE = 20;
const PER_DAY = 500;
const NEW_PER_DAY = 30;
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

type Message = {
  messageId: string;
  conversationId: string;
  senderId: string;
  body: string;
  createdAt: string;
};
type Context = { kind: "course"; courseId: string } | { kind: "work"; workId: string };
type Conversation = {
  conversationId: string;
  context: Context | null;
  kind: "direct" | "group";
  title: string | null;
  createdBy: string;
  createdAt: string;
  memberIds: string[];
  messages: Message[];
  /** How many messages each member has read (the oldest first). */
  readCount: Map<string, number>;
  /** Each member's own mute end (Infinity for always) and archive time. */
  mutedUntil: Map<string, number>;
  archivedAt: Map<string, string>;
  seq: number;
};
type Notice = {
  id: string;
  recipientId: string;
  conversationId: string;
  messageId: string;
  createdAt: string;
  readAt: string | null;
};
type Store = { conversations: Conversation[]; notices: Notice[]; counter: number };

// Keyed by the courses array, which a reset of the state (POST /__lazni/ponovno) replaces while the
// State object stays, so a reset also forgets every conversation, notice and bound (as the syllabus).
const stores = new WeakMap<object, Store>();
const hex = (prefix: string, n: number) =>
  `${prefix}-0000-4000-8000-${n.toString(16).padStart(12, "0")}`;

/** The demo conversation of the student and the teacher, with one unread message of the teacher. */
export const DEMO_CONVERSATION_ID = "00000000-0000-4000-8000-000000001801";

function storeOf(state: State): Store {
  let store = stores.get(state.courses);
  if (store === undefined) {
    store = { conversations: [], notices: [], counter: 0 };
    stores.set(state.courses, store);
    const first = hex("c9100000", ++store.counter);
    const at = "2026-12-01T09:00:00.000Z";
    store.conversations.push({
      conversationId: DEMO_CONVERSATION_ID,
      context: null,
      kind: "direct",
      title: null,
      createdBy: IDS.teacher,
      createdAt: at,
      memberIds: [IDS.teacher, IDS.student],
      messages: [
        {
          messageId: first,
          conversationId: DEMO_CONVERSATION_ID,
          senderId: IDS.teacher,
          body: "Poruka: konzultacije su u srijedu u 11:00.",
          createdAt: at,
        },
      ],
      readCount: new Map([[IDS.teacher, 1]]),
      mutedUntil: new Map(),
      archivedAt: new Map(),
      seq: 0,
    });
    store.notices.push({
      id: "00000000-0000-4000-8000-000000001802",
      recipientId: IDS.student,
      conversationId: DEMO_CONVERSATION_ID,
      messageId: first,
      createdAt: at,
      readAt: null,
    });
  }
  return store;
}

const isMember = (c: Conversation, accountId: string) => c.memberIds.includes(accountId);

const inCourse = (course: Course | undefined, id: string) =>
  course !== undefined && (course.studentIds.includes(id) || courseTeachers(course).includes(id));

/** Has the account a relation to the context: the course's student or teacher, the work's student or a teacher of it. */
function relatedTo(state: State, context: Context, id: string): boolean {
  if (context.kind === "course") {
    return inCourse(
      state.courses.find((c) => c.id === context.courseId),
      id,
    );
  }
  const work = state.works.find((w) => w.documentId === context.workId);
  if (work === undefined) return false;
  const course = courseOfWork(state, work);
  return work.studentId === id || (course !== undefined && courseTeachers(course).includes(id));
}

const sameContext = (a: Context | null, b: Context | null) =>
  JSON.stringify(a) === JSON.stringify(b);
const ownConversation = (state: State, accountId: string, id: string) =>
  storeOf(state).conversations.find((c) => c.conversationId === id && isMember(c, accountId));

const unreadOf = (c: Conversation, accountId: string) =>
  c.messages.slice(c.readCount.get(accountId) ?? 0).filter((m) => m.senderId !== accountId).length;

const activityOf = (c: Conversation) => c.messages.at(-1)?.createdAt ?? c.createdAt;

const HOUR = 60 * MINUTE;
const muteFor = (duration: "eight_hours" | "week" | "always"): number =>
  duration === "eight_hours" ? 8 * HOUR : duration === "week" ? 7 * DAY : Infinity;

/** The member's own state now: muted while the end is ahead, its end null when it is always. */
function settingOf(c: Conversation, accountId: string, now: Date) {
  const until = c.mutedUntil.get(accountId) ?? 0;
  const muted = until > now.getTime();
  return {
    muted,
    mutedUntil: muted && Number.isFinite(until) ? new Date(until).toISOString() : null,
    archived: c.archivedAt.has(accountId),
  };
}

const view = (c: Conversation, accountId: string, now: Date) => ({
  conversationId: c.conversationId,
  kind: c.kind,
  title: c.title,
  createdBy: c.createdBy,
  createdAt: c.createdAt,
  memberIds: c.memberIds,
  context: c.context,
  lastMessage: c.messages.at(-1) ?? null,
  unreadCount: unreadOf(c, accountId),
  ...settingOf(c, accountId, now),
});

function markRead(state: State, c: Conversation, accountId: string, now: Date): void {
  c.readCount.set(accountId, c.messages.length);
  for (const n of storeOf(state).notices)
    if (n.recipientId === accountId && n.conversationId === c.conversationId)
      n.readAt ??= now.toISOString();
}

/** Writes a message; the author has read the conversation, every other member is told. */
function write(state: State, c: Conversation, accountId: string, body: string, now: Date): Message {
  const store = storeOf(state);
  const message: Message = {
    messageId: hex("c9100000", ++store.counter),
    conversationId: c.conversationId,
    senderId: accountId,
    body,
    createdAt: now.toISOString(),
  };
  c.messages.push(message);
  c.readCount.set(accountId, c.messages.length);
  for (const memberId of c.memberIds)
    if (memberId !== accountId && !((c.mutedUntil.get(memberId) ?? 0) > now.getTime()))
      store.notices.push({
        id: hex("c9200000", ++store.counter),
        recipientId: memberId,
        conversationId: c.conversationId,
        messageId: message.messageId,
        createdAt: message.createdAt,
        readAt: null,
      });
  return message;
}

const overMessageLimit = (state: State, accountId: string, now: Date): boolean => {
  const mine = storeOf(state).conversations.flatMap((c) =>
    c.messages.filter((m) => m.senderId === accountId),
  );
  const since = (ms: number) => mine.filter((m) => Date.parse(m.createdAt) > now.getTime() - ms);
  return since(MINUTE).length >= PER_MINUTE || since(DAY).length >= PER_DAY;
};

/** The message a kept request key wrote, with its conversation. */
function sentMessage(state: State, messageId: string | null) {
  for (const conversation of storeOf(state).conversations) {
    const message = conversation.messages.find((m) => m.messageId === messageId);
    if (message !== undefined) return { conversation, message };
  }
  return undefined;
}

/** A page, newest first; undefined when the cursor is not in the list. */
function pageOf<T>(list: readonly T[], idOf: (item: T) => string, before: string | undefined) {
  let rest = list;
  if (before !== undefined) {
    const at = list.findIndex((item) => idOf(item) === before);
    if (at < 0) return undefined;
    rest = list.slice(at + 1);
  }
  const page = rest.slice(0, PAGE);
  return {
    page,
    nextBefore: rest.length > PAGE ? idOf(page.at(-1) as T) : null,
  };
}

const noticesOf = (state: State, accountId: string) =>
  storeOf(state).notices.filter((n) => n.recipientId === accountId);
addNotificationOwnerCheck((state, accountId, id) =>
  noticesOf(state, accountId).some((n) => n.id === id),
);

/**
 * notifications.read.post for a notice of this kind: true when it is the caller's own (marked
 * read once, the first time kept), false when it is not one of them.
 */
export function readConversationNotice(
  state: State,
  accountId: string,
  id: string,
  now: Date,
): boolean {
  const notice = noticesOf(state, accountId).find((n) => n.id === id);
  if (notice === undefined) return false;
  notice.readAt ??= now.toISOString();
  return true;
}

export const CONVERSATION_HANDLERS: Handlers = {
  "messages.conversations.get": ({ state, account, query, now }) => {
    if (account === null) return { error: "unauthorized" };
    const mine = storeOf(state)
      .conversations.filter((c) => isMember(c, account.id))
      .sort((a, b) => activityOf(b).localeCompare(activityOf(a)) || b.seq - a.seq);
    const found = pageOf(mine, (c) => c.conversationId, query.before);
    if (found === undefined) return { error: "not_found" };
    return {
      status: 200,
      body: {
        conversations: found.page.map((c) => view(c, account.id, now)),
        nextBefore: found.nextBefore,
      },
    };
  },
  "messages.conversations.post": ({ state, account, body, now }) => {
    if (account === null) return { error: "unauthorized" };
    const store = storeOf(state);
    const others = [...new Set(body.participantIds)].filter((id) => id !== account.id);
    if (others.length === 0 || others.length + 1 > MEMBERS_MAX) return { error: "invalid_input" };
    // An account of another institution (here: the operator) is the same as an unknown one.
    for (const id of others) {
      const found = state.accounts.find((a) => a.id === id);
      if (found === undefined || found.roles.includes("network_engineer"))
        return { error: "not_found" };
    }
    const title = body.title ?? null;
    const memberIds = [account.id, ...others];
    const context = body.context ?? null;
    if (context !== null && !memberIds.every((id) => relatedTo(state, context, id)))
      return { error: "not_found" };
    // ARH-S9b: a repeated request answers with the message it sent, before every limit.
    const key = requestKeyOf(state, account.id, "messages.conversations.post", body.requestKey, [
      [...others].sort(),
      title,
      body.body,
      context,
    ]);
    if (key.use === "other") return { error: "invalid_input" };
    if (key.use === "repeat") {
      const sent = sentMessage(state, key.outcomeId);
      if (sent === undefined || !isMember(sent.conversation, account.id))
        return { error: "not_found" };
      return {
        status: 201,
        body: { conversation: view(sent.conversation, account.id, now), message: sent.message },
      };
    }
    const existing =
      others.length === 1 && title === null
        ? store.conversations.find(
            (c) =>
              c.kind === "direct" &&
              isMember(c, account.id) &&
              c.memberIds.includes(others[0]!) &&
              sameContext(c.context, context),
          )
        : undefined;
    if (existing === undefined) {
      const since = now.getTime() - DAY;
      const started = store.conversations.filter(
        (c) => c.createdBy === account.id && Date.parse(c.createdAt) > since,
      );
      if (started.length >= NEW_PER_DAY) return { error: "too_many_attempts" };
    }
    if (overMessageLimit(state, account.id, now)) return { error: "too_many_attempts" };
    const conversation: Conversation = existing ?? {
      conversationId: hex("c9000000", ++store.counter),
      context,
      kind: others.length === 1 && title === null ? "direct" : "group",
      title,
      createdBy: account.id,
      createdAt: now.toISOString(),
      memberIds,
      messages: [],
      readCount: new Map(),
      mutedUntil: new Map(),
      archivedAt: new Map(),
      seq: store.counter,
    };
    if (existing === undefined) store.conversations.push(conversation);
    const message = write(state, conversation, account.id, body.body, now);
    key.remember(message.messageId);
    return {
      status: 201,
      body: { conversation: view(conversation, account.id, now), message },
    };
  },
  "messages.conversation-messages.get": ({ state, account, params, query }) => {
    if (account === null) return { error: "unauthorized" };
    const conversation = ownConversation(state, account.id, params.conversationId);
    if (conversation === undefined) return { error: "not_found" };
    const found = pageOf([...conversation.messages].reverse(), (m) => m.messageId, query.before);
    if (found === undefined) return { error: "not_found" };
    return {
      status: 200,
      body: {
        conversationId: conversation.conversationId,
        messages: found.page,
        nextBefore: found.nextBefore,
      },
    };
  },
  "messages.conversation-messages.post": ({ state, account, params, body, now }) => {
    if (account === null) return { error: "unauthorized" };
    const conversation = ownConversation(state, account.id, params.conversationId);
    if (conversation === undefined) return { error: "not_found" };
    const key = requestKeyOf(
      state,
      account.id,
      "messages.conversation-messages.post",
      body.requestKey,
      [conversation.conversationId, body.body],
    );
    if (key.use === "other") return { error: "invalid_input" };
    const sent = sentMessage(state, key.outcomeId);
    if (sent !== undefined) return { status: 201, body: { message: sent.message } };
    if (overMessageLimit(state, account.id, now)) return { error: "too_many_attempts" };
    const message = write(state, conversation, account.id, body.body, now);
    key.remember(message.messageId);
    return { status: 201, body: { message } };
  },
  "messages.read.post": ({ state, account, params, now }) => {
    if (account === null) return { error: "unauthorized" };
    const conversation = ownConversation(state, account.id, params.conversationId);
    if (conversation === undefined) return { error: "not_found" };
    markRead(state, conversation, account.id, now);
    return { status: 204 };
  },
  "messages.mute.post": ({ state, account, params, body, now }) => {
    if (account === null) return { error: "unauthorized" };
    const conversation = ownConversation(state, account.id, params.conversationId);
    if (conversation === undefined) return { error: "not_found" };
    if (body.duration === null) conversation.mutedUntil.delete(account.id);
    else conversation.mutedUntil.set(account.id, now.getTime() + muteFor(body.duration));
    return {
      status: 200,
      body: {
        conversationId: conversation.conversationId,
        ...settingOf(conversation, account.id, now),
      },
    };
  },
  "messages.archive.post": ({ state, account, params, body, now }) => {
    if (account === null) return { error: "unauthorized" };
    const conversation = ownConversation(state, account.id, params.conversationId);
    if (conversation === undefined) return { error: "not_found" };
    if (!body.archived) conversation.archivedAt.delete(account.id);
    else if (!conversation.archivedAt.has(account.id))
      conversation.archivedAt.set(account.id, now.toISOString());
    return {
      status: 200,
      body: {
        conversationId: conversation.conversationId,
        ...settingOf(conversation, account.id, now),
      },
    };
  },
  "notifications.conversation-messages.list.get": ({ state, account, query, now }) => {
    if (account === null) return { error: "unauthorized" };
    const mine = [...noticesOf(state, account.id)].reverse();
    const found = pageOf(mine, (n) => n.id, query.before);
    if (found === undefined) return { error: "not_found" };
    return {
      status: 200,
      body: {
        notifications: found.page.map((n) => ({
          id: n.id,
          kind: "conversation_message" as const,
          targetId: n.conversationId,
          conversationId: n.conversationId,
          messageId: n.messageId,
          createdAt: n.createdAt,
          readAt: n.readAt,
          ...stateOf(state, n.id, now),
        })),
        nextBefore: found.nextBefore,
      },
    };
  },
};
