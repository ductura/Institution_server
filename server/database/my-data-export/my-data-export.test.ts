// POST-SRV-MOJI-PODACI: the adapter of the download of the caller's own data
// on a fake withActor. The database answers are faked; every value is invented.
import { describe, expect, it } from "vitest";

import type { WithActor } from "../index.ts";

import { createMyDataExports, myDataContentsOf } from "./my-data-export.ts";

const EXPORT_ID = "11111111-1111-4111-8111-111111111111";
const CONVERSATION = "22222222-2222-4222-8222-222222222222";
const HASH = new Uint8Array(32).fill(7);

const PACKAGE = {
  profile: {
    givenName: "Ana",
    familyName: "Izmišljena",
    institution: { slug: "fak-a", displayName: "Fakultet A" },
    roles: ["student"],
    interfaceLocale: null,
    accountCreatedAt: "2026-10-01T08:00:00.123456+00:00",
  },
  settings: [{ key: "sound.enabled", value: true, updatedAt: "2026-12-01T10:00:00+00:00" }],
  settingsHistory: [
    {
      key: "editor.width",
      oldValue: 90,
      newValue: null,
      byBound: true,
      changedByMe: false,
      changedAt: "2026-12-02T10:00:00+00:00",
    },
  ],
  notifications: [
    {
      kind: "comment_posted",
      createdAt: "2026-12-03T10:00:00+00:00",
      readAt: null,
      archivedAt: null,
    },
  ],
  messages: [
    {
      conversationId: CONVERSATION,
      conversationKind: "direct",
      sentAt: "2026-12-04T10:00:00+00:00",
      body: "Izmišljena poruka.",
    },
  ],
  studioNotebooks: [
    {
      documentId: "doc-a",
      assignmentId: "33333333-3333-4333-8333-333333333333",
      revision: 2,
      state: '{"dnevnik":["Suziti temu"]}',
    },
  ],
  workMessages: [
    {
      documentId: "doc-a",
      assignmentId: "33333333-3333-4333-8333-333333333333",
      sentAt: "2026-12-12T09:00:00+00:00",
      body: "Predala sam nacrt.",
    },
  ],
  versionNotes: [
    {
      documentId: "doc-a",
      assignmentId: "33333333-3333-4333-8333-333333333333",
      revision: 3,
      note: "Prije mentorovih primjedbi",
    },
  ],
};

function fake(answer: (sql: string, token: string | null | undefined) => unknown) {
  const calls: { sql: string; token: string | null | undefined; params: unknown[] }[] = [];
  const withActor = (async (token, fn) =>
    fn({
      query: async (sql: string, params: unknown[]) => {
        calls.push({ sql, token, params });
        const result = answer(sql, token);
        if (result instanceof Error) throw result;
        return { rows: result };
      },
    } as never)) as WithActor;
  return { port: createMyDataExports(withActor), calls };
}

function failure(code: string) {
  return Object.assign(new Error("refused"), { code });
}

describe("request", () => {
  it("asks with the caller's session and the hash, and gives the export and its expiry", async () => {
    const { port, calls } = fake(() => [
      { exportId: EXPORT_ID, expiresAt: new Date("2026-12-20T09:15:00.000Z") },
    ]);
    await expect(port.request("sesija", HASH)).resolves.toEqual({
      status: "ok",
      exportId: EXPORT_ID,
      expiresAt: "2026-12-20T09:15:00.000Z",
    });
    expect(calls[0]!.token).toBe("sesija");
    expect(calls[0]!.sql).toContain("app.request_my_data_export($1::bytea)");
    expect(calls[0]!.params).toEqual([Buffer.from(HASH)]);
  });

  it.each([
    ["ZD401", "unauthenticated"],
    ["ZD409", "conflict"],
    ["ZD422", "invalid"],
    ["ZD429", "too_many"],
    ["XX000", "unavailable"],
  ])("translates %s to %s", async (code, status) => {
    const { port } = fake(() => failure(code));
    await expect(port.request("sesija", HASH)).resolves.toEqual({ status });
  });

  it("refuses a hash of another length before the database", async () => {
    const { port, calls } = fake(() => []);
    await expect(port.request("sesija", new Uint8Array(31))).resolves.toEqual({
      status: "invalid",
    });
    expect(calls).toHaveLength(0);
  });

  it("gives unavailable for an answer of another shape", async () => {
    const { port } = fake(() => [{ exportId: "nije-uuid", expiresAt: new Date() }]);
    await expect(port.request("sesija", HASH)).resolves.toEqual({ status: "unavailable" });
  });
});

describe("consume", () => {
  it("uses the link without a session and builds the checked package in the same transaction", async () => {
    const { port, calls } = fake(() => [{ exportId: EXPORT_ID, contents: PACKAGE }]);
    const result = await port.consume(HASH, (contents, exportId) => ({ contents, exportId }));
    expect(calls[0]!.token).toBeNull();
    expect(calls[0]!.sql).toContain("app.consume_my_data_export($1::bytea)");
    expect(result).toMatchObject({ status: "ok", exportId: EXPORT_ID });
    if (result.status !== "ok") throw new Error("not ok");
    expect(result.value.contents.profile.accountCreatedAt).toBe("2026-10-01T08:00:00.123Z");
    expect(result.value.contents.settingsHistory[0]).toEqual({
      key: "editor.width",
      oldValue: 90,
      newValue: null,
      byBound: true,
      changedByMe: false,
      changedAt: "2026-12-02T10:00:00.000Z",
    });
    expect(result.value.contents.messages[0]!.body).toBe("Izmišljena poruka.");
    expect(result.value.contents.studioNotebooks).toEqual(PACKAGE.studioNotebooks);
    expect(result.value.contents.workMessages).toEqual([
      { ...PACKAGE.workMessages[0], sentAt: "2026-12-12T09:00:00.000Z" },
    ]);
    expect(result.value.contents.versionNotes).toEqual(PACKAGE.versionNotes);
  });

  it("a used, expired or unknown link is gone; a short hash never reaches the database", async () => {
    const { port } = fake(() => failure("ZD410"));
    await expect(port.consume(HASH, () => 1)).resolves.toEqual({ status: "gone" });
    const short = fake(() => []);
    await expect(short.port.consume(new Uint8Array(3), () => 1)).resolves.toEqual({
      status: "gone",
    });
    expect(short.calls).toHaveLength(0);
  });

  it("a build that throws is unavailable, so the transaction rolls back", async () => {
    const { port } = fake(() => [{ exportId: EXPORT_ID, contents: PACKAGE }]);
    await expect(
      port.consume(HASH, () => {
        throw new Error("izmišljeni kvar");
      }),
    ).resolves.toEqual({ status: "unavailable" });
  });

  it("a package of another shape is unavailable and never reaches build", async () => {
    const broken = {
      ...PACKAGE,
      messages: [{ ...PACKAGE.messages[0], conversationKind: "kanal" }],
    };
    const { port } = fake(() => [{ exportId: EXPORT_ID, contents: broken }]);
    let built = false;
    await expect(
      port.consume(HASH, () => {
        built = true;
      }),
    ).resolves.toEqual({ status: "unavailable" });
    expect(built).toBe(false);
  });
});

describe("myDataContentsOf", () => {
  it("leaves out a part it does not know, so the database may add one first", () => {
    expect(myDataContentsOf({ ...PACKAGE, futurePart: [{ body: "Izmišljeno." }] })).toEqual(
      myDataContentsOf(PACKAGE),
    );
  });

  it.each([
    ["no profile", { ...PACKAGE, profile: null }],
    ["a list that is not a list", { ...PACKAGE, settings: {} }],
    [
      "an instant that is not one",
      { ...PACKAGE, notifications: [{ kind: "x", createdAt: "nije" }] },
    ],
    [
      "a bound that is not a boolean",
      { ...PACKAGE, settingsHistory: [{ ...PACKAGE.settingsHistory[0], byBound: "bound" }] },
    ],
    ["a role that is not text", { ...PACKAGE, profile: { ...PACKAGE.profile, roles: [1] } }],
    ["no Studio notebooks", { ...PACKAGE, studioNotebooks: undefined }],
    [
      "a notebook revision of zero",
      { ...PACKAGE, studioNotebooks: [{ ...PACKAGE.studioNotebooks[0], revision: 0 }] },
    ],
    [
      "a notebook revision as text",
      { ...PACKAGE, studioNotebooks: [{ ...PACKAGE.studioNotebooks[0], revision: "2" }] },
    ],
    [
      "a notebook assignment that is not a UUID",
      { ...PACKAGE, studioNotebooks: [{ ...PACKAGE.studioNotebooks[0], assignmentId: "z1" }] },
    ],
    [
      "a notebook state that is not text",
      { ...PACKAGE, studioNotebooks: [{ ...PACKAGE.studioNotebooks[0], state: {} }] },
    ],
    [
      "an empty notebook work",
      { ...PACKAGE, studioNotebooks: [{ ...PACKAGE.studioNotebooks[0], documentId: "" }] },
    ],
    ["no messages about works", { ...PACKAGE, workMessages: undefined }],
    [
      "a work message assignment that is not a UUID",
      { ...PACKAGE, workMessages: [{ ...PACKAGE.workMessages[0], assignmentId: "z1" }] },
    ],
    [
      "an empty work of a message",
      { ...PACKAGE, workMessages: [{ ...PACKAGE.workMessages[0], documentId: "" }] },
    ],
    [
      "too long a work of a message",
      { ...PACKAGE, workMessages: [{ ...PACKAGE.workMessages[0], documentId: "d".repeat(257) }] },
    ],
    [
      "a work message without its instant",
      { ...PACKAGE, workMessages: [{ ...PACKAGE.workMessages[0], sentAt: "jučer" }] },
    ],
    [
      "a work message whose body is not text",
      { ...PACKAGE, workMessages: [{ ...PACKAGE.workMessages[0], body: null }] },
    ],
    ["no notes on versions", { ...PACKAGE, versionNotes: undefined }],
    [
      "a note on revision zero",
      { ...PACKAGE, versionNotes: [{ ...PACKAGE.versionNotes[0], revision: 0 }] },
    ],
    [
      "a note assignment that is not a UUID",
      { ...PACKAGE, versionNotes: [{ ...PACKAGE.versionNotes[0], assignmentId: "z1" }] },
    ],
    [
      "an empty work of a note",
      { ...PACKAGE, versionNotes: [{ ...PACKAGE.versionNotes[0], documentId: "" }] },
    ],
    [
      "a note that is not text",
      { ...PACKAGE, versionNotes: [{ ...PACKAGE.versionNotes[0], note: null }] },
    ],
  ])("refuses %s", (_name, value) => {
    expect(() => myDataContentsOf(value)).toThrow();
  });
});
