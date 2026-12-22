// PORUKE-SRV: the messages adapter asks the start, post, read and list functions, reads the written
// row back in the same transaction, maps the database's refusals to outcomes, pages by 50 with the
// 51st row only telling there is more, and throws on anything the database does not promise. All
// values are invented.
import { describe, expect, it } from "vitest";

import { withRefs } from "../../../test-support/work-ref/index.ts";
import type { WithActor } from "../index.ts";

import { createMessagesPort } from "./index.ts";

const ME = "00000000-0000-4000-8000-000000000104";
const OTHER = "00000000-0000-4000-8000-000000000102";
const CONVERSATION = "00000000-0000-4000-8000-0000003510c1";
const MESSAGE = "00000000-0000-4000-8000-0000003510a1";
const AT = new Date("2026-12-12T08:00:00.123Z");
const KEY = "0f0f0f0f-0000-4000-8000-0000000000ab";
const idOf = (i: number) => `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`;

const conversationRow = (over: Record<string, unknown> = {}) => ({
  id: CONVERSATION,
  kind: "direct",
  title: null,
  createdBy: ME,
  createdAt: AT,
  memberIds: [OTHER, ME],
  lastMessageId: MESSAGE,
  lastSenderId: ME,
  lastBody: "Izmišljena poruka.",
  lastAt: AT,
  unreadCount: 0,
  ...over,
});
const messageRow = (i: number, over: Record<string, unknown> = {}) => ({
  id: idOf(i),
  senderId: ME,
  body: `Izmišljena poruka ${i}.`,
  createdAt: AT,
  ...over,
});

type Answer = (sql: string, args: readonly unknown[]) => unknown[];
// The caller's state beside a page of conversations: none unless a test answers it.
const NO_SETTINGS: Answer = () => [];
// POST-SRV-ODSUTNOST: nobody is away and no note was shown unless a test answers it.
const NOBODY_AWAY: Answer = () => [];
// PAR-POR-KONTEKST-SRV: no conversation names a context unless a test answers it.
const NO_CONTEXTS: Answer = () => [];
function fakeWithActor(
  answer: Answer,
  seen: { sql: string; args: readonly unknown[] }[] = [],
  settings: Answer = NO_SETTINGS,
  away: Answer = NOBODY_AWAY,
  contexts: Answer = NO_CONTEXTS,
  labels: Readonly<Record<string, string>> = {},
) {
  const withActor: WithActor = async (_token, run) =>
    run({
      async query<R>(sql: string, args?: readonly unknown[]) {
        seen.push({ sql, args: args ?? [] });
        const reply = sql.includes("my_conversation_settings")
          ? settings
          : /my_conversation_away|conversation_away_notices/u.test(sql)
            ? away
            : sql.includes("my_conversation_contexts")
              ? contexts
              : answer;
        const rows = reply(sql, args ?? []) as R[];
        return { rows, rowCount: rows.length };
      },
    });
  return withRefs(withActor, labels);
}
const failing =
  (code: string): WithActor =>
  async () => {
    throw Object.assign(new Error("refused"), { code });
  };

describe("conversations", () => {
  it("maps the rows, the newest message and the unread count", async () => {
    const port = createMessagesPort(fakeWithActor(() => [conversationRow({ unreadCount: 2 })]));
    expect(await port.conversations("t", null)).toEqual({
      status: "read",
      page: {
        conversations: [
          {
            conversationId: CONVERSATION,
            kind: "direct",
            title: null,
            createdBy: ME,
            createdAt: "2026-12-12T08:00:00.123Z",
            memberIds: [OTHER, ME],
            lastMessage: {
              messageId: MESSAGE,
              conversationId: CONVERSATION,
              senderId: ME,
              body: "Izmišljena poruka.",
              createdAt: "2026-12-12T08:00:00.123Z",
            },
            unreadCount: 2,
            muted: false,
            mutedUntil: null,
            archived: false,
            awayMemberIds: [],
            context: null,
          },
        ],
        nextBefore: null,
      },
    });
  });

  it("PAR-POR-KONTEKST-SRV: puts each conversation's context beside it, asked once", async () => {
    const seen: { sql: string; args: readonly unknown[] }[] = [];
    const rows = [
      conversationRow(),
      conversationRow({ id: idOf(2) }),
      conversationRow({ id: idOf(3) }),
    ];
    const port = createMessagesPort(
      fakeWithActor(
        () => rows,
        seen,
        NO_SETTINGS,
        NOBODY_AWAY,
        () => [
          { conversationId: CONVERSATION, courseId: idOf(9), workId: null },
          { conversationId: idOf(3), courseId: null, workId: "izmisljeni-rad" },
        ],
      ),
    );
    const result = await port.conversations("t", null);
    expect(result.status === "read" && result.page.conversations.map((c) => c.context)).toEqual([
      { kind: "course", courseId: idOf(9) },
      null,
      { kind: "work", workId: "izmisljeni-rad" },
    ]);
    const asked = seen.filter((q) => q.sql.includes("my_conversation_contexts"));
    expect(asked.map((q) => q.args)).toEqual([[[CONVERSATION, idOf(2), idOf(3)]]]);
  });

  it("leaves out a work whose author the caller may not be told, its label too", async () => {
    const port = createMessagesPort(
      fakeWithActor(
        () => [conversationRow(), conversationRow({ id: idOf(2) })],
        [],
        NO_SETTINGS,
        NOBODY_AWAY,
        () => [
          { conversationId: CONVERSATION, courseId: null, workId: "skriveni-rad" },
          { conversationId: idOf(2), courseId: null, workId: "izmisljeni-rad" },
        ],
        { "oznaka-rada": "skriveni-rad" },
      ),
    );
    const result = await port.conversations("t", null);
    expect(result.status === "read" && result.page.conversations.map((c) => c.context)).toEqual([
      null,
      { kind: "work", workId: "izmisljeni-rad" },
    ]);
    expect(JSON.stringify(result)).not.toMatch(/skriveni-rad|oznaka-rada/u);
  });

  it("PAR-POR-KONTEKST-SRV: throws on a context not asked for, twice, or with both or neither", async () => {
    const withContexts = (reply: Answer) =>
      createMessagesPort(
        fakeWithActor(() => [conversationRow()], [], NO_SETTINGS, NOBODY_AWAY, reply),
      ).conversations("t", null);
    const row = (over: Record<string, unknown>) => ({
      conversationId: CONVERSATION,
      courseId: null,
      workId: null,
      ...over,
    });
    await expect(
      withContexts(() => [row({ conversationId: idOf(7), courseId: idOf(9) })]),
    ).rejects.toThrow();
    await expect(
      withContexts(() => [row({ courseId: idOf(9) }), row({ courseId: idOf(9) })]),
    ).rejects.toThrow();
    await expect(withContexts(() => [row({ courseId: idOf(9), workId: "rad" })])).rejects.toThrow();
    await expect(withContexts(() => [row({})])).rejects.toThrow();
    await expect(withContexts(() => [row({ courseId: "K1" })])).rejects.toThrow();
  });

  it("puts the caller's own state beside each conversation of the page, asked once", async () => {
    const seen: { sql: string; args: readonly unknown[] }[] = [];
    const rows = [
      conversationRow(),
      conversationRow({ id: idOf(2) }),
      conversationRow({ id: idOf(3) }),
    ];
    const port = createMessagesPort(
      fakeWithActor(
        () => rows,
        seen,
        () => [
          { conversationId: CONVERSATION, muted: true, mutedUntil: AT, archived: false },
          { conversationId: idOf(2), muted: true, mutedUntil: null, archived: true },
        ],
      ),
    );
    const result = await port.conversations("t", null);
    expect(
      result.status === "read" &&
        result.page.conversations.map((c) => [c.muted, c.mutedUntil, c.archived]),
    ).toEqual([
      [true, "2026-12-12T08:00:00.123Z", false],
      [true, null, true],
      [false, null, false],
    ]);
    const asked = seen.filter((q) => q.sql.includes("my_conversation_settings"));
    expect(asked.map((q) => q.args)).toEqual([[[CONVERSATION, idOf(2), idOf(3)]]]);
  });

  it("asks no state for an empty page and throws on a state it did not ask for", async () => {
    const seen: { sql: string; args: readonly unknown[] }[] = [];
    await createMessagesPort(fakeWithActor(() => [], seen)).conversations("t", null);
    expect(seen.filter((q) => q.sql.includes("my_conversation_settings"))).toEqual([]);
    const bad = [
      [{ conversationId: idOf(9), muted: false, mutedUntil: null, archived: false }],
      [{ conversationId: CONVERSATION, muted: false, mutedUntil: AT, archived: false }],
      [{ conversationId: CONVERSATION, muted: "yes", mutedUntil: null, archived: false }],
      [
        { conversationId: CONVERSATION, muted: false, mutedUntil: null, archived: false },
        { conversationId: CONVERSATION, muted: false, mutedUntil: null, archived: true },
      ],
    ];
    for (const settings of bad) {
      const port = createMessagesPort(
        fakeWithActor(
          () => [conversationRow()],
          [],
          () => settings,
        ),
      );
      await expect(port.conversations("t", null)).rejects.toThrow();
    }
  });

  it("pages by 50: the 51st row only gives the cursor", async () => {
    const rows = Array.from({ length: 51 }, (_, i) => conversationRow({ id: idOf(i + 1) }));
    const result = await createMessagesPort(fakeWithActor(() => rows)).conversations("t", null);
    expect(result.status === "read" && result.page.conversations.length).toBe(50);
    expect(result.status === "read" && result.page.nextBefore).toBe(idOf(50));
  });

  it("throws on more than 51 rows, a bad kind or a negative count", async () => {
    const many = Array.from({ length: 52 }, (_, i) => conversationRow({ id: idOf(i + 1) }));
    await expect(
      createMessagesPort(fakeWithActor(() => many)).conversations("t", null),
    ).rejects.toThrow();
    for (const over of [{ kind: "other" }, { unreadCount: -1 }, { memberIds: ["x"] }]) {
      const port = createMessagesPort(fakeWithActor(() => [conversationRow(over)]));
      await expect(port.conversations("t", null)).rejects.toThrow();
    }
  });

  it("a malformed cursor is not_found before the database", async () => {
    const seen: { sql: string; args: readonly unknown[] }[] = [];
    const port = createMessagesPort(fakeWithActor(() => [], seen));
    expect(await port.conversations("t", "nope")).toEqual({ status: "not_found" });
    expect(seen).toEqual([]);
  });
});

describe("messages", () => {
  it("passes the conversation and cursor, newest first", async () => {
    const seen: { sql: string; args: readonly unknown[] }[] = [];
    const port = createMessagesPort(fakeWithActor(() => [messageRow(2), messageRow(1)], seen));
    const result = await port.messages("t", CONVERSATION, idOf(9));
    expect(seen[0]?.args).toEqual([CONVERSATION, idOf(9)]);
    expect(result.status === "read" && result.page.messages.map((m) => m.messageId)).toEqual([
      idOf(2),
      idOf(1),
    ]);
  });

  it("maps every refusal to an outcome and rethrows anything else", async () => {
    const cases = [
      ["ZD401", "unauthorized"],
      ["ZD403", "not_found"],
      ["ZD404", "not_found"],
      ["ZD422", "invalid_input"],
      ["ZD429", "too_many_attempts"],
    ] as const;
    for (const [code, status] of cases) {
      expect(await createMessagesPort(failing(code)).messages("t", CONVERSATION, null)).toEqual({
        status,
      });
    }
    await expect(
      createMessagesPort(failing("XX000")).messages("t", CONVERSATION, null),
    ).rejects.toThrow();
    // A NUL in a text is invalid input only when writing.
    await expect(
      createMessagesPort(failing("22P05")).messages("t", CONVERSATION, null),
    ).rejects.toThrow();
    expect(await createMessagesPort(failing("22P05")).post("t", CONVERSATION, "x")).toEqual({
      status: "invalid_input",
    });
  });
});

// POST-SRV-ODSUTNOST: who of the others is away beside each conversation, and the away notes shown
// after the messages of a page, each asked once per page.
describe("away", () => {
  const NOTE = "Izmišljeno: na terenu do kraja tjedna.";
  const notice = (message: number, over: Record<string, unknown> = {}) => ({
    messageId: idOf(message),
    userId: OTHER,
    note: NOTE,
    endsAt: AT,
    createdAt: AT,
    ...over,
  });

  it("puts the away members beside each conversation of the page, asked once", async () => {
    const seen: { sql: string; args: readonly unknown[] }[] = [];
    const rows = [conversationRow(), conversationRow({ id: idOf(2) })];
    const port = createMessagesPort(
      fakeWithActor(
        () => rows,
        seen,
        NO_SETTINGS,
        () => [{ conversationId: idOf(2), userId: OTHER }],
      ),
    );
    const result = await port.conversations("t", null);
    expect(
      result.status === "read" && result.page.conversations.map((c) => c.awayMemberIds),
    ).toEqual([[], [OTHER]]);
    const asked = seen.filter((q) => q.sql.includes("my_conversation_away"));
    expect(asked.map((q) => q.args)).toEqual([[[CONVERSATION, idOf(2)]]]);
  });

  it("throws on an away member outside the conversation or one listed twice", async () => {
    const stranger = idOf(77);
    for (const away of [
      [{ conversationId: CONVERSATION, userId: stranger }],
      [
        { conversationId: CONVERSATION, userId: OTHER },
        { conversationId: CONVERSATION, userId: OTHER },
      ],
      [{ conversationId: idOf(5), userId: OTHER }],
    ]) {
      const port = createMessagesPort(
        fakeWithActor(
          () => [conversationRow()],
          [],
          NO_SETTINGS,
          () => away,
        ),
      );
      await expect(port.conversations("t", null)).rejects.toThrow();
    }
  });

  it("puts the notes of the page's messages beside it, asked once with their ids", async () => {
    const seen: { sql: string; args: readonly unknown[] }[] = [];
    const port = createMessagesPort(
      fakeWithActor(
        () => [messageRow(2), messageRow(1)],
        seen,
        NO_SETTINGS,
        () => [notice(1)],
      ),
    );
    const result = await port.messages("t", CONVERSATION, null);
    expect(result.status === "read" && result.page.awayNotices).toEqual([
      {
        messageId: idOf(1),
        userId: OTHER,
        note: NOTE,
        endsAt: "2026-12-12T08:00:00.123Z",
        createdAt: "2026-12-12T08:00:00.123Z",
      },
    ]);
    const asked = seen.filter((q) => q.sql.includes("conversation_away_notices"));
    expect(asked.map((q) => q.args)).toEqual([[CONVERSATION, [idOf(2), idOf(1)]]]);
  });

  it("asks for no note of an empty page, nor of the 51st row", async () => {
    const seen: { sql: string; args: readonly unknown[] }[] = [];
    const empty = createMessagesPort(fakeWithActor(() => [], seen));
    expect(await empty.messages("t", CONVERSATION, null)).toEqual({
      status: "read",
      page: { conversationId: CONVERSATION, messages: [], nextBefore: null, awayNotices: [] },
    });
    expect(seen.filter((q) => q.sql.includes("conversation_away_notices"))).toEqual([]);
    const rows = Array.from({ length: 51 }, (_, i) => messageRow(1000 - i));
    const full = createMessagesPort(fakeWithActor(() => rows, seen));
    await full.messages("t", CONVERSATION, null);
    const asked = seen.filter((q) => q.sql.includes("conversation_away_notices"));
    expect((asked[0]?.args[1] as string[]).length).toBe(50);
  });

  it("throws on a note of a message not on the page, or a malformed one", async () => {
    for (const away of [[notice(3)], [notice(1, { note: 7 })], [notice(1, { endsAt: "x" })]]) {
      const port = createMessagesPort(
        fakeWithActor(
          () => [messageRow(2), messageRow(1)],
          [],
          NO_SETTINGS,
          () => away,
        ),
      );
      await expect(port.messages("t", CONVERSATION, null)).rejects.toThrow();
    }
  });
});

describe("writes", () => {
  it("start reads the conversation and its new message back", async () => {
    const port = createMessagesPort(
      fakeWithActor((sql) =>
        sql.includes("start_conversation")
          ? [{ conversationId: CONVERSATION, messageId: MESSAGE }]
          : sql.includes("conversation_messages")
            ? [messageRow(1, { id: MESSAGE })]
            : [conversationRow()],
      ),
    );
    const result = await port.start("t", { participantIds: [OTHER], title: null, body: "x" });
    expect(result.status === "created" && result.message.messageId).toBe(MESSAGE);
    expect(result.status === "created" && result.conversation.conversationId).toBe(CONVERSATION);
  });

  it("PAR-POR-KONTEKST-SRV: start passes the course or work, null for none", async () => {
    const seen: { sql: string; args: readonly unknown[] }[] = [];
    const port = createMessagesPort(
      fakeWithActor(
        (sql) =>
          sql.includes("start_conversation")
            ? [{ conversationId: CONVERSATION, messageId: MESSAGE }]
            : sql.includes("conversation_messages")
              ? [messageRow(1, { id: MESSAGE })]
              : [conversationRow()],
        seen,
      ),
    );
    const draft = { participantIds: [OTHER], title: null, body: "x" };
    await port.start("t", draft);
    await port.start("t", { ...draft, context: null });
    await port.start("t", { ...draft, context: { kind: "course", courseId: idOf(9) } });
    await port.start("t", { ...draft, context: { kind: "work", workId: "izmisljeni-rad" } });
    expect(
      seen.filter((q) => q.sql.includes("start_conversation")).map((q) => q.args.slice(3)),
    ).toEqual([
      [null, null],
      [null, null],
      [idOf(9), null],
      [null, "izmisljeni-rad"],
    ]);
  });

  it("start about a label is refused as an unknown work and writes nothing", async () => {
    const seen: { sql: string; args: readonly unknown[] }[] = [];
    const port = createMessagesPort(
      fakeWithActor(() => [], seen, NO_SETTINGS, NOBODY_AWAY, NO_CONTEXTS, {
        "oznaka-rada": "skriveni-rad",
      }),
    );
    expect(
      await port.start("t", {
        participantIds: [OTHER],
        title: null,
        body: "x",
        context: { kind: "work", workId: "oznaka-rada" },
      }),
    ).toEqual({ status: "not_found" });
    expect(seen).toEqual([]);
  });

  it("PAR-POR-KONTEKST-SRV: start refuses a malformed course id before the database", async () => {
    const seen: { sql: string; args: readonly unknown[] }[] = [];
    const port = createMessagesPort(fakeWithActor(() => [], seen));
    expect(
      await port.start("t", {
        participantIds: [OTHER],
        title: null,
        body: "x",
        context: { kind: "course", courseId: "K1" },
      }),
    ).toEqual({ status: "not_found" });
    expect(seen).toEqual([]);
  });

  it("start finds its message by id when another member wrote a newer one meanwhile", async () => {
    const newer = idOf(88);
    const port = createMessagesPort(
      fakeWithActor((sql) =>
        sql.includes("start_conversation")
          ? [{ conversationId: CONVERSATION, messageId: MESSAGE }]
          : sql.includes("conversation_messages")
            ? [messageRow(88, { senderId: OTHER }), messageRow(1, { id: MESSAGE })]
            : [conversationRow({ lastMessageId: newer, lastSenderId: OTHER })],
      ),
    );
    const result = await port.start("t", { participantIds: [OTHER], title: null, body: "x" });
    expect(result.status === "created" && result.message.messageId).toBe(MESSAGE);
    expect(result.status === "created" && result.conversation.lastMessage?.messageId).toBe(newer);
  });

  it("start pages back to its message, and throws when it is not there at all", async () => {
    const page = (from: number) =>
      Array.from({ length: 51 }, (_, i) => messageRow(from + i, { senderId: OTHER }));
    const seen: { sql: string; args: readonly unknown[] }[] = [];
    const port = createMessagesPort(
      fakeWithActor((sql, args) => {
        if (sql.includes("start_conversation"))
          return [{ conversationId: CONVERSATION, messageId: MESSAGE }];
        if (!sql.includes("conversation_messages")) return [conversationRow()];
        return args[1] === null ? page(1000) : [messageRow(1, { id: MESSAGE })];
      }, seen),
    );
    const result = await port.start("t", { participantIds: [OTHER], title: null, body: "x" });
    expect(result.status === "created" && result.message.messageId).toBe(MESSAGE);
    expect(
      seen.filter((q) => q.sql.includes("conversation_messages")).map((q) => q.args[1]),
    ).toEqual([null, idOf(1049)]);
    const lost = createMessagesPort(
      fakeWithActor((sql) =>
        sql.includes("start_conversation")
          ? [{ conversationId: CONVERSATION, messageId: idOf(77) }]
          : sql.includes("conversation_messages")
            ? [messageRow(1)]
            : [conversationRow()],
      ),
    );
    await expect(
      lost.start("t", { participantIds: [OTHER], title: null, body: "x" }),
    ).rejects.toThrow();
  });

  it("start refuses a malformed participant before the database", async () => {
    const seen: { sql: string; args: readonly unknown[] }[] = [];
    const port = createMessagesPort(fakeWithActor(() => [], seen));
    expect(await port.start("t", { participantIds: ["NOPE"], title: null, body: "x" })).toEqual({
      status: "not_found",
    });
    expect(seen).toEqual([]);
  });

  it("post reads the written message back", async () => {
    const port = createMessagesPort(
      fakeWithActor((sql) =>
        sql.includes("post_conversation_message")
          ? [{ id: idOf(3) }]
          : [messageRow(3), messageRow(2)],
      ),
    );
    expect(await port.post("t", CONVERSATION, "Izmišljena poruka 3.")).toEqual({
      status: "created",
      message: {
        messageId: idOf(3),
        conversationId: CONVERSATION,
        senderId: ME,
        body: "Izmišljena poruka 3.",
        createdAt: "2026-12-12T08:00:00.123Z",
      },
    });
  });

  it("markRead calls read_conversation; a refusal is an outcome", async () => {
    const seen: { sql: string; args: readonly unknown[] }[] = [];
    expect(
      await createMessagesPort(fakeWithActor(() => [{}], seen)).markRead("t", CONVERSATION),
    ).toEqual({
      status: "read",
    });
    expect(seen[0]?.sql).toContain("read_conversation");
    expect(await createMessagesPort(failing("ZD404")).markRead("t", CONVERSATION)).toEqual({
      status: "not_found",
    });
    expect(await createMessagesPort(failing("ZD404")).markRead("t", "nope")).toEqual({
      status: "not_found",
    });
  });
});

describe("mute and archive (POST-SRV-PORUKE-UTISAJ)", () => {
  it("mute passes the duration (null unmutes) and maps the state", async () => {
    const seen: { sql: string; args: readonly unknown[] }[] = [];
    const port = createMessagesPort(
      fakeWithActor(() => [{ muted: true, mutedUntil: AT, archived: false }], seen),
    );
    expect(await port.mute("t", CONVERSATION, "eight_hours")).toEqual({
      status: "saved",
      setting: {
        conversationId: CONVERSATION,
        muted: true,
        mutedUntil: "2026-12-12T08:00:00.123Z",
        archived: false,
      },
    });
    await port.mute("t", CONVERSATION, null);
    expect(seen.map((q) => [q.sql.includes("mute_conversation"), q.args])).toEqual([
      [true, [CONVERSATION, "eight_hours"]],
      [true, [CONVERSATION, null]],
    ]);
  });

  it("archive passes true or false and maps the state", async () => {
    const seen: { sql: string; args: readonly unknown[] }[] = [];
    const port = createMessagesPort(
      fakeWithActor(() => [{ muted: false, mutedUntil: null, archived: true }], seen),
    );
    expect(await port.archive("t", CONVERSATION, true)).toEqual({
      status: "saved",
      setting: { conversationId: CONVERSATION, muted: false, mutedUntil: null, archived: true },
    });
    expect(seen[0]?.sql).toContain("archive_conversation");
    expect(seen[0]?.args).toEqual([CONVERSATION, true]);
  });

  it("a malformed id is not_found before the database; refusals are outcomes", async () => {
    const seen: { sql: string; args: readonly unknown[] }[] = [];
    const port = createMessagesPort(fakeWithActor(() => [], seen));
    expect(await port.mute("t", "nope", "week")).toEqual({ status: "not_found" });
    expect(await port.archive("t", "NOPE", true)).toEqual({ status: "not_found" });
    expect(seen).toEqual([]);
    for (const [code, status] of [
      ["ZD401", "unauthorized"],
      ["ZD404", "not_found"],
      ["ZD422", "invalid_input"],
    ] as const) {
      expect(await createMessagesPort(failing(code)).mute("t", CONVERSATION, "week")).toEqual({
        status,
      });
      expect(await createMessagesPort(failing(code)).archive("t", CONVERSATION, true)).toEqual({
        status,
      });
    }
    await expect(
      createMessagesPort(failing("XX000")).mute("t", CONVERSATION, "week"),
    ).rejects.toThrow();
  });

  it("throws on no row, two rows or a state the database does not promise", async () => {
    const one = { muted: true, mutedUntil: null, archived: false };
    for (const rows of [
      [],
      [one, one],
      [{ ...one, archived: null }],
      [{ ...one, muted: false, mutedUntil: AT }],
    ]) {
      const port = createMessagesPort(fakeWithActor(() => rows));
      await expect(port.mute("t", CONVERSATION, "always")).rejects.toThrow();
    }
  });
});

describe("writes with a request key (ARH-S9b)", () => {
  const answers: Answer = (sql) =>
    sql.includes("start_conversation")
      ? [{ conversationId: CONVERSATION, messageId: MESSAGE }]
      : sql.includes("post_conversation_message")
        ? [{ id: MESSAGE }]
        : sql.includes("conversation_messages")
          ? [messageRow(1, { id: MESSAGE })]
          : [conversationRow()];
  const DRAFT = { participantIds: [OTHER], title: null, body: "x" };

  it("start asks the function with the key, the key first", async () => {
    const seen: { sql: string; args: readonly unknown[] }[] = [];
    const port = createMessagesPort(fakeWithActor(answers, seen));
    expect((await port.start("t", { ...DRAFT, requestKey: KEY })).status).toBe("created");
    expect(seen[0]?.sql).toContain("institution.start_conversation_with_key(");
    expect(seen[0]?.args).toEqual([KEY, [OTHER], null, "x", null, null]);
  });

  it("post asks the function with the key, the key after the conversation", async () => {
    const seen: { sql: string; args: readonly unknown[] }[] = [];
    const port = createMessagesPort(fakeWithActor(answers, seen));
    expect((await port.post("t", CONVERSATION, "x", KEY)).status).toBe("created");
    expect(seen[0]?.sql).toContain("institution.post_conversation_message_with_key(");
    expect(seen[0]?.args).toEqual([CONVERSATION, KEY, "x"]);
  });

  it("without a key both ask the functions they asked before", async () => {
    const seen: { sql: string; args: readonly unknown[] }[] = [];
    const port = createMessagesPort(fakeWithActor(answers, seen));
    await port.start("t", DRAFT);
    await port.post("t", CONVERSATION, "x");
    expect(seen.filter(({ sql }) => sql.includes("with_key"))).toEqual([]);
  });

  it("a key with other content (ZD409) is invalid_input; the routes declare no 409", async () => {
    const port = createMessagesPort(failing("ZD409"));
    expect(await port.start("t", { ...DRAFT, requestKey: KEY })).toEqual({
      status: "invalid_input",
    });
    expect(await port.post("t", CONVERSATION, "x", KEY)).toEqual({ status: "invalid_input" });
  });
});
