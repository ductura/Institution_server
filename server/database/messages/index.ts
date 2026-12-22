// PORUKE-SRV poruke-medu-ulogama (Ductus#2071): migration 20261223330000. Conversations between the
// users of one institution, whatever their roles: start one with the first message, write, list,
// read and mark read.
//
// The database decides who may (C-23): institution.start_conversation, post_conversation_message,
// my_conversations, conversation_messages and read_conversation; only a member reads or writes.
// Refusals are outcomes, never thrown: ZD401 unauthorized, ZD404 not_found, ZD422 invalid_input,
// ZD429 too_many_attempts. Any other error, and an answer that is not what the database promises,
// is thrown. A page is 50 rows: the database gives at most 51, the 51st only tells there is more
// (nextBefore is the id of the 50th).
//
// POST-SRV-PORUKE-UTISAJ: migration 20261225290000. A member's own mute and archive of a
// conversation (institution.mute_conversation, archive_conversation), and their state beside every
// listed conversation (institution.my_conversation_settings, one call per page).
//
// POST-SRV-ODSUTNOST: migration 20261225330000. Beside every listed conversation, the other members
// who are away now (institution.my_conversation_away, one call per page), and beside a page of
// messages the away notes shown after them (institution.conversation_away_notices, one call per
// page; never a note about the caller). The caller's own period is ./away.ts.
//
// PAR-POR-KONTEKST-SRV: migration 20261226210000. A conversation may name the course or the work it
// is about when it starts (institution.start_conversation with five arguments); every member must
// have a relation to it, else ZD404 as for an unknown account. Beside every listed conversation its
// context (institution.my_conversation_contexts, one call per page), null when it names none.
import { shownWorkIds, withWork, type ActorTransaction, type WithActor } from "../index.ts";

export {
  createAwayPort,
  type AwayPeriod,
  type AwayPort,
  type AwayResult,
  type AwayState,
} from "./away.ts";

export const MESSAGES_PAGE = 50;

/** What a conversation is about: a course, or a work (the id of its document). */
export type ConversationContext =
  | { readonly kind: "course"; readonly courseId: string }
  | { readonly kind: "work"; readonly workId: string };

export type ConversationMessageRow = {
  readonly messageId: string;
  readonly conversationId: string;
  readonly senderId: string;
  readonly body: string;
  readonly createdAt: string;
};

export type ConversationRow = {
  readonly conversationId: string;
  readonly kind: "direct" | "group";
  readonly title: string | null;
  readonly createdBy: string;
  readonly createdAt: string;
  readonly memberIds: readonly string[];
  readonly lastMessage: ConversationMessageRow | null;
  readonly unreadCount: number;
  /** The caller's own mute holds now. */
  readonly muted: boolean;
  /** When the caller's mute ends; null when not muted or muted always. */
  readonly mutedUntil: string | null;
  /** The caller archived it (for the caller only). */
  readonly archived: boolean;
  /** The other members whose away period holds now; never the caller. */
  readonly awayMemberIds?: readonly string[];
  /** What it is about, fixed when it started; null when it names nothing. */
  readonly context?: ConversationContext | null;
};

/** The note of an away member, shown after a message of the page. */
export type ConversationAwayNoticeRow = {
  readonly messageId: string;
  readonly userId: string;
  readonly note: string;
  readonly endsAt: string;
  readonly createdAt: string;
};

/** The caller's own state of one conversation. */
export type ConversationSetting = {
  readonly conversationId: string;
  readonly muted: boolean;
  readonly mutedUntil: string | null;
  readonly archived: boolean;
};

export type MuteDuration = "eight_hours" | "week" | "always";

export type ConversationsPageRead = {
  readonly conversations: readonly ConversationRow[];
  readonly nextBefore: string | null;
};

export type ConversationMessagesPageRead = {
  readonly conversationId: string;
  readonly messages: readonly ConversationMessageRow[];
  readonly nextBefore: string | null;
  /** The away notes shown after the messages of the page, newest first. */
  readonly awayNotices?: readonly ConversationAwayNoticeRow[];
};

export type ConversationDraft = {
  readonly participantIds: readonly string[];
  readonly title: string | null;
  readonly body: string;
  /** What it is about; every member must have a relation to it. */
  readonly context?: ConversationContext | null;
  /** ARH-S9b: the key of one press of the button, in lower case; absent means a new request. */
  readonly requestKey?: string;
};

export type MessagesRefusal = {
  readonly status: "unauthorized" | "not_found" | "invalid_input" | "too_many_attempts";
};
export type ConversationsResult =
  { readonly status: "read"; readonly page: ConversationsPageRead } | MessagesRefusal;
export type ConversationMessagesResult =
  { readonly status: "read"; readonly page: ConversationMessagesPageRead } | MessagesRefusal;
export type ConversationStartResult =
  | {
      readonly status: "created";
      readonly conversation: ConversationRow;
      readonly message: ConversationMessageRow;
    }
  | MessagesRefusal;
export type ConversationMessagePostResult =
  { readonly status: "created"; readonly message: ConversationMessageRow } | MessagesRefusal;
export type ConversationReadResult = { readonly status: "read" } | MessagesRefusal;
export type ConversationSettingResult =
  { readonly status: "saved"; readonly setting: ConversationSetting } | MessagesRefusal;

export type MessagesPort = {
  /** The caller's own conversations, latest activity first. */
  conversations(token: string, before: string | null): Promise<ConversationsResult>;
  /** The messages of a conversation for a member, newest first; anyone else not_found. */
  messages(
    token: string,
    conversationId: string,
    before: string | null,
  ): Promise<ConversationMessagesResult>;
  /** Starts a conversation (or reuses the direct one of the pair) with the first message. */
  start(token: string, draft: ConversationDraft): Promise<ConversationStartResult>;
  /** A member writes a message; requestKey as in ConversationDraft. */
  post(
    token: string,
    conversationId: string,
    body: string,
    requestKey?: string,
  ): Promise<ConversationMessagePostResult>;
  /** A member has read the conversation up to its newest message. */
  markRead(token: string, conversationId: string): Promise<ConversationReadResult>;
  /** A member mutes the conversation for themselves (null unmutes it). */
  mute(
    token: string,
    conversationId: string,
    duration: MuteDuration | null,
  ): Promise<ConversationSettingResult>;
  /** A member archives the conversation for themselves (false takes it back). */
  archive(
    token: string,
    conversationId: string,
    archived: boolean,
  ): Promise<ConversationSettingResult>;
};

const LOWER_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
const CONVERSATIONS_SQL = `SELECT id, kind, title, created_by AS "createdBy", created_at AS "createdAt",
  member_ids AS "memberIds", last_message_id AS "lastMessageId", last_sender_id AS "lastSenderId",
  last_body AS "lastBody", last_at AS "lastAt", unread_count AS "unreadCount"
  FROM institution.my_conversations($1::uuid)`;
const MESSAGES_SQL = `SELECT id, sender_id AS "senderId", body, created_at AS "createdAt"
  FROM institution.conversation_messages($1::uuid, $2::uuid)`;
const START_SQL = `SELECT conversation_id AS "conversationId", message_id AS "messageId"
  FROM institution.start_conversation($1::uuid[], $2::text, $3::text, $4::uuid, $5::text)`;
const POST_SQL = "SELECT institution.post_conversation_message($1::uuid, $2::text) AS id";
const START_WITH_KEY_SQL = `SELECT conversation_id AS "conversationId", message_id AS "messageId"
  FROM institution.start_conversation_with_key(
    $1::uuid, $2::uuid[], $3::text, $4::text, $5::uuid, $6::text)`;
const POST_WITH_KEY_SQL =
  "SELECT institution.post_conversation_message_with_key($1::uuid, $2::uuid, $3::text) AS id";
const READ_SQL = "SELECT institution.read_conversation($1::uuid)";
const SETTINGS_SQL = `SELECT conversation_id AS "conversationId", muted, muted_until AS "mutedUntil",
  archived FROM institution.my_conversation_settings($1::uuid[])`;
const MUTE_SQL = `SELECT muted, muted_until AS "mutedUntil", archived
  FROM institution.mute_conversation($1::uuid, $2::text)`;
const ARCHIVE_SQL = `SELECT muted, muted_until AS "mutedUntil", archived
  FROM institution.archive_conversation($1::uuid, $2::boolean)`;
const CONTEXTS_SQL = `SELECT conversation_id AS "conversationId", course_id AS "courseId",
  work_id AS "workId" FROM institution.my_conversation_contexts($1::uuid[])`;
const AWAY_MEMBERS_SQL = `SELECT conversation_id AS "conversationId", user_id AS "userId"
  FROM institution.my_conversation_away($1::uuid[])`;
const AWAY_NOTICES_SQL = `SELECT message_id AS "messageId", away_user_id AS "userId", note,
  ends_at AS "endsAt", created_at AS "createdAt"
  FROM institution.conversation_away_notices($1::uuid, $2::uuid[])`;

type Row = Readonly<Record<string, unknown>>;
type Tx = ActorTransaction;

const invalid = () => new Error("Invalid conversation response");

// An escaped NUL (22P05) or a lone surrogate (22P02) in a text: PostgreSQL refuses both.
const INPUT_REFUSALS = new Set(["22P05", "22P02"]);

function refusalOf(error: unknown, writing: boolean): MessagesRefusal | undefined {
  const code = (error as { code?: unknown } | null)?.code;
  if (code === "ZD401") return { status: "unauthorized" };
  if (code === "ZD403" || code === "ZD404") return { status: "not_found" };
  // ZD409 is only the request key with other content; the routes declare no 409.
  if (code === "ZD422" || code === "ZD409") return { status: "invalid_input" };
  if (code === "ZD429") return { status: "too_many_attempts" };
  if (writing && typeof code === "string" && INPUT_REFUSALS.has(code)) {
    return { status: "invalid_input" };
  }
  return undefined;
}

const idOf = (value: unknown): string => {
  if (typeof value !== "string" || !LOWER_UUID.test(value)) throw invalid();
  return value;
};

const instantOf = (value: unknown): string => {
  const at =
    value instanceof Date ? value : typeof value === "string" ? new Date(value) : undefined;
  if (at === undefined || !Number.isFinite(at.getTime())) throw invalid();
  return at.toISOString();
};

function messageOf(conversationId: string, row: Row): ConversationMessageRow {
  if (typeof row.body !== "string") throw invalid();
  return {
    messageId: idOf(row.id),
    conversationId,
    senderId: idOf(row.senderId),
    body: row.body,
    createdAt: instantOf(row.createdAt),
  };
}

/** Exactly one of a course id and a work id, as the database promises. */
function contextOf(row: Row): ConversationContext {
  if (row.courseId !== null && row.workId === null) {
    return { kind: "course", courseId: idOf(row.courseId) };
  }
  if (row.courseId === null && typeof row.workId === "string" && row.workId.length > 0) {
    return { kind: "work", workId: row.workId };
  }
  throw invalid();
}

/** The state of a conversation the caller has no row for. */
const NO_SETTING = { muted: false, mutedUntil: null, archived: false } as const;

function settingOf(conversationId: string, row: Row): ConversationSetting {
  if (
    typeof row.muted !== "boolean" ||
    typeof row.archived !== "boolean" ||
    (row.mutedUntil !== null && !row.muted)
  ) {
    throw invalid();
  }
  return {
    conversationId,
    muted: row.muted,
    mutedUntil: row.mutedUntil === null ? null : instantOf(row.mutedUntil),
    archived: row.archived,
  };
}

function conversationOf(row: Row): Omit<ConversationRow, keyof typeof NO_SETTING> {
  const conversationId = idOf(row.id);
  if (
    (row.kind !== "direct" && row.kind !== "group") ||
    (row.title !== null && typeof row.title !== "string") ||
    !Array.isArray(row.memberIds) ||
    typeof row.unreadCount !== "number" ||
    !Number.isInteger(row.unreadCount) ||
    row.unreadCount < 0
  ) {
    throw invalid();
  }
  const lastMessage =
    row.lastMessageId === null
      ? null
      : messageOf(conversationId, {
          id: row.lastMessageId,
          senderId: row.lastSenderId,
          body: row.lastBody,
          createdAt: row.lastAt,
        });
  return {
    conversationId,
    kind: row.kind,
    title: row.title,
    createdBy: idOf(row.createdBy),
    createdAt: instantOf(row.createdAt),
    memberIds: (row.memberIds as unknown[]).map(idOf),
    lastMessage,
    unreadCount: row.unreadCount,
  };
}

function paged<T>(rows: readonly T[], idOfRow: (row: T) => string) {
  if (rows.length > MESSAGES_PAGE + 1) throw invalid();
  const page = rows.slice(0, MESSAGES_PAGE);
  const last = page.at(-1);
  const nextBefore = rows.length > page.length && last !== undefined ? idOfRow(last) : null;
  return { page, nextBefore };
}

async function conversationsOf(tx: Tx, before: string | null): Promise<ConversationsPageRead> {
  const { rows } = await tx.query<Row>(CONVERSATIONS_SQL, [before]);
  const { page, nextBefore } = paged(rows.map(conversationOf), (c) => c.conversationId);
  const ids = page.map((c) => c.conversationId);
  const settings = new Map<string, ConversationSetting>();
  if (ids.length > 0) {
    const read = await tx.query<Row>(SETTINGS_SQL, [ids]);
    for (const row of read.rows) {
      const id = idOf(row.conversationId);
      // Only the conversations asked for, each once.
      if (!ids.includes(id) || settings.has(id)) throw invalid();
      settings.set(id, settingOf(id, row));
    }
  }
  const away = new Map<string, string[]>(ids.map((id) => [id, []]));
  if (ids.length > 0) {
    const read = await tx.query<Row>(AWAY_MEMBERS_SQL, [ids]);
    for (const row of read.rows) {
      const members = away.get(idOf(row.conversationId));
      const userId = idOf(row.userId);
      // Only the conversations asked for, each member once.
      if (members === undefined || members.includes(userId)) throw invalid();
      members.push(userId);
    }
  }
  const contexts = new Map<string, ConversationContext>();
  if (ids.length > 0) {
    const read = await tx.query<Row>(CONTEXTS_SQL, [ids]);
    for (const row of read.rows) {
      const id = idOf(row.conversationId);
      // Only the conversations asked for, each once.
      if (!ids.includes(id) || contexts.has(id)) throw invalid();
      contexts.set(id, contextOf(row));
    }
  }
  const works = [...contexts.values()].flatMap((c) => (c.kind === "work" ? [c.workId] : []));
  const shown = await shownWorkIds(tx, works);
  for (const [id, context] of contexts) {
    // The members are named, so a work whose author the caller may not be told is left out: its
    // label beside a name would say whose work it is.
    if (context.kind === "work" && shown.get(context.workId) !== context.workId) {
      contexts.delete(id);
    }
  }
  const conversations = page.map((c) => {
    const { muted, mutedUntil, archived } = settings.get(c.conversationId) ?? NO_SETTING;
    const awayMemberIds = away.get(c.conversationId) ?? [];
    // Another member of the conversation, never the caller (who is a member too).
    if (awayMemberIds.some((id) => !c.memberIds.includes(id))) throw invalid();
    const context = contexts.get(c.conversationId) ?? null;
    return { ...c, muted, mutedUntil, archived, awayMemberIds, context };
  });
  return { conversations, nextBefore };
}

/** The away notes shown after the messages of a page; only notes of those messages. */
async function awayNoticesOf(
  tx: Tx,
  conversationId: string,
  messageIds: readonly string[],
): Promise<ConversationAwayNoticeRow[]> {
  if (messageIds.length === 0) return [];
  const { rows } = await tx.query<Row>(AWAY_NOTICES_SQL, [conversationId, messageIds]);
  return rows.map((row) => {
    const messageId = idOf(row.messageId);
    if (!messageIds.includes(messageId) || typeof row.note !== "string") throw invalid();
    return {
      messageId,
      userId: idOf(row.userId),
      note: row.note,
      endsAt: instantOf(row.endsAt),
      createdAt: instantOf(row.createdAt),
    };
  });
}

/** Runs one setting call and maps its single row. */
async function settingFrom(
  tx: Tx,
  sql: string,
  conversationId: string,
  value: unknown,
): Promise<ConversationSetting> {
  const { rows } = await tx.query<Row>(sql, [conversationId, value]);
  const row = rows.length === 1 ? rows[0] : undefined;
  if (row === undefined) throw invalid();
  return settingOf(conversationId, row);
}

async function messagesOf(
  tx: Tx,
  conversationId: string,
  before: string | null,
): Promise<ConversationMessagesPageRead> {
  const { rows } = await tx.query<Row>(MESSAGES_SQL, [conversationId, before]);
  const all = rows.map((row) => messageOf(conversationId, row));
  const { page, nextBefore } = paged(all, (m) => m.messageId);
  const awayNotices = await awayNoticesOf(
    tx,
    conversationId,
    page.map((m) => m.messageId),
  );
  return { conversationId, messages: page, nextBefore, awayNotices };
}

/** Finds one conversation of the caller by reading the pages until it is there. */
async function findConversation(tx: Tx, conversationId: string): Promise<ConversationRow> {
  let before: string | null = null;
  for (;;) {
    const read: ConversationsPageRead = await conversationsOf(tx, before);
    const found = read.conversations.find((c) => c.conversationId === conversationId);
    if (found !== undefined) return found;
    if (read.nextBefore === null) throw invalid();
    before = read.nextBefore;
  }
}

/** Finds one message of a conversation by reading its pages (newest first) until it is there. */
async function findMessage(
  tx: Tx,
  conversationId: string,
  messageId: string,
): Promise<ConversationMessageRow> {
  let before: string | null = null;
  for (;;) {
    const read: ConversationMessagesPageRead = await messagesOf(tx, conversationId, before);
    const found = read.messages.find((m) => m.messageId === messageId);
    if (found !== undefined) return found;
    if (read.nextBefore === null) throw invalid();
    before = read.nextBefore;
  }
}

async function guarded<T>(writing: boolean, run: () => Promise<T>): Promise<T | MessagesRefusal> {
  try {
    return await run();
  } catch (error) {
    const refusal = refusalOf(error, writing);
    if (refusal !== undefined) return refusal;
    throw error;
  }
}

export function createMessagesPort(withActor: WithActor): MessagesPort {
  return {
    async conversations(token, before) {
      if (before !== null && !LOWER_UUID.test(before)) return { status: "not_found" };
      return guarded(false, async () => ({
        status: "read" as const,
        page: await withActor(token, (tx) => conversationsOf(tx, before)),
      }));
    },
    async messages(token, conversationId, before) {
      if (!LOWER_UUID.test(conversationId) || (before !== null && !LOWER_UUID.test(before))) {
        return { status: "not_found" };
      }
      return guarded(false, async () => ({
        status: "read" as const,
        page: await withActor(token, (tx) => messagesOf(tx, conversationId, before)),
      }));
    },
    async start(token, draft) {
      if (draft.participantIds.some((id) => !LOWER_UUID.test(id))) return { status: "not_found" };
      const context = draft.context ?? null;
      // A course id that cannot be one is the same as an unknown course.
      if (context?.kind === "course" && !LOWER_UUID.test(context.courseId)) {
        return { status: "not_found" };
      }
      const startAbout = async (
        tx: Tx,
        workId: string | null,
      ): Promise<ConversationStartResult> => {
        const content = [
          draft.participantIds,
          draft.title,
          draft.body,
          context?.kind === "course" ? context.courseId : null,
          workId,
        ];
        const { rows } =
          draft.requestKey === undefined
            ? await tx.query<Row>(START_SQL, content)
            : await tx.query<Row>(START_WITH_KEY_SQL, [draft.requestKey, ...content]);
        const row = rows.length === 1 ? rows[0] : undefined;
        if (row === undefined) throw invalid();
        const conversationId = idOf(row.conversationId);
        const messageId = idOf(row.messageId);
        // Read back by id: another member may commit a newer message in between (READ
        // COMMITTED), so the new message need not be the conversation's latest one.
        const conversation = await findConversation(tx, conversationId);
        const message = await findMessage(tx, conversationId, messageId);
        return { status: "created" as const, conversation, message };
      };
      return guarded(true, () =>
        context?.kind === "work"
          ? withWork(withActor, token, context.workId, async (tx, { id, shownId }) =>
              // Only the real id starts a conversation: accepting a label would confirm whose it is.
              shownId === id ? startAbout(tx, id) : { status: "not_found" as const },
            )
          : withActor(token, (tx) => startAbout(tx, null)),
      );
    },
    async post(token, conversationId, body, requestKey) {
      if (!LOWER_UUID.test(conversationId)) return { status: "not_found" };
      return guarded(true, () =>
        withActor(token, async (tx) => {
          const { rows } =
            requestKey === undefined
              ? await tx.query<Row>(POST_SQL, [conversationId, body])
              : await tx.query<Row>(POST_WITH_KEY_SQL, [conversationId, requestKey, body]);
          const id = idOf(rows.length === 1 ? rows[0]?.id : undefined);
          // Read back by id, as start does: newer messages of others may come first.
          const message = await findMessage(tx, conversationId, id);
          return { status: "created" as const, message };
        }),
      );
    },
    async markRead(token, conversationId) {
      if (!LOWER_UUID.test(conversationId)) return { status: "not_found" };
      return guarded(true, async () => {
        await withActor(token, (tx) => tx.query(READ_SQL, [conversationId]));
        return { status: "read" as const };
      });
    },
    async mute(token, conversationId, duration) {
      if (!LOWER_UUID.test(conversationId)) return { status: "not_found" };
      return guarded(false, async () => ({
        status: "saved" as const,
        setting: await withActor(token, (tx) =>
          settingFrom(tx, MUTE_SQL, conversationId, duration),
        ),
      }));
    },
    async archive(token, conversationId, archived) {
      if (!LOWER_UUID.test(conversationId)) return { status: "not_found" };
      return guarded(false, async () => ({
        status: "saved" as const,
        setting: await withActor(token, (tx) =>
          settingFrom(tx, ARCHIVE_SQL, conversationId, archived),
        ),
      }));
    },
  };
}
