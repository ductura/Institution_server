// The work attachment port over a fake withActor: the input check before the
// database, the RPC and its parameters, the confirmed row inside the
// transaction, the row shape and the refusals as outcomes. Every value is
// invented.
import { describe, expect, it } from "vitest";

import type { ActorTransaction, WithActor } from "../index.ts";
import {
  createWorkAttachments,
  isWorkAttachmentMediaType,
  WORK_ATTACHMENT_MAX_BYTES,
  WORK_ATTACHMENT_SVG_MAX_BYTES,
  type WorkAttachmentInput,
} from "./work-attachments.ts";

const TOKEN = "izmisljeni-token-studenta-00000000000000001";
const ASSIGNMENT = "3a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c01";
const STUDENT = "3a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c02";
const ATTACHMENT = "ffffffff-ffff-4fff-8fff-ffffffffffff";
const SHA = "0".repeat(64);
const AT = new Date("2026-11-20T10:00:00.000Z");
const INPUT: WorkAttachmentInput = {
  assignmentId: ASSIGNMENT,
  mediaType: "image/png",
  byteSize: 2048,
  sha256: SHA,
  storageRef: "privitci/izmisljeno",
  pixelWidth: 640,
  pixelHeight: 480,
};
const ROW = {
  id: ATTACHMENT,
  mediaType: "image/png",
  byteSize: 2048,
  sha256: SHA,
  pixelWidth: 640,
  pixelHeight: 480,
  storageRef: "privitci/izmisljeno",
  createdAt: AT,
};
const LISTED_ROW = { ...ROW, blurred: false };
const ATTACHMENT_OUT = { ...ROW, createdAt: AT.toISOString() };
const coded = (code: string) => Object.assign(new Error("izmišljeno"), { code });

/** Each transaction answers its statements from `answers` in order; a throw rolls back. */
function fake(...answers: (unknown[] | Error)[]) {
  const seen: { sql: string; values: readonly unknown[] }[] = [];
  let rolledBack = 0;
  const withActor = (async (_token, fn) => {
    try {
      return await fn({
        async query(sql: string, values: readonly unknown[] = []) {
          seen.push({ sql, values });
          const next = answers.shift() ?? [];
          if (next instanceof Error) throw next;
          return { rows: next, rowCount: next.length };
        },
      } as unknown as ActorTransaction);
    } catch (error) {
      rolledBack += 1;
      throw error;
    }
  }) as WithActor;
  return { port: createWorkAttachments(withActor), seen, rolledBack: () => rolledBack };
}

describe("file types", () => {
  it.each([
    ["image/png", true],
    ["image/jpeg", true],
    ["image/svg+xml", true],
    ["image/gif", false],
    ["IMAGE/PNG", false],
    [undefined, false],
  ])("%s: %s", (type, ok) => expect(isWorkAttachmentMediaType(type)).toBe(ok));
});

describe("add", () => {
  it("sends the checked input through add_work_attachment and returns the new row", async () => {
    const { port, seen } = fake([{ ...ROW, created: true }]);
    const outcome = await port.add(TOKEN, INPUT);
    expect(outcome).toEqual({ status: "added", attachment: ATTACHMENT_OUT, created: true });
    expect(seen).toHaveLength(1);
    expect(seen[0]?.sql).toContain("institution.add_work_attachment(");
    expect(seen[0]?.values).toEqual([
      ASSIGNMENT,
      "image/png",
      2048,
      SHA,
      "privitci/izmisljeno",
      640,
      480,
    ]);
  });

  it("answers the row already there for the same bytes, and sends no pixel size when unknown", async () => {
    const { port, seen } = fake([{ ...ROW, pixelWidth: null, pixelHeight: null, created: false }]);
    const withoutWidth: WorkAttachmentInput = {
      assignmentId: ASSIGNMENT,
      mediaType: "image/png",
      byteSize: 2048,
      sha256: SHA,
      storageRef: "privitci/izmisljeno",
      pixelHeight: null,
    };
    const outcome = await port.add(TOKEN, withoutWidth);
    expect(outcome).toEqual({
      status: "added",
      attachment: { ...ATTACHMENT_OUT, pixelWidth: null, pixelHeight: null },
      created: false,
    });
    expect(seen[0]?.values.slice(5)).toEqual([null, null]);
  });

  it.each([
    ["an assignment id in capitals", { assignmentId: ASSIGNMENT.toUpperCase() }],
    ["a GIF", { mediaType: "image/gif" }],
    [
      "an SVG over 512 KiB",
      { mediaType: "image/svg+xml", byteSize: WORK_ATTACHMENT_SVG_MAX_BYTES + 1 },
    ],
    ["an empty file", { byteSize: 0 }],
    ["a file over 5 MiB", { byteSize: WORK_ATTACHMENT_MAX_BYTES + 1 }],
    ["a size that is not whole", { byteSize: 20.5 }],
    ["a hash in capitals", { sha256: "A".repeat(64) }],
    ["a hash of 63 digits", { sha256: "0".repeat(63) }],
    ["a storage reference with a space", { storageRef: "privitci/a b" }],
    ["an empty storage reference", { storageRef: "" }],
    ["a storage reference over 1024", { storageRef: "r".repeat(1025) }],
    ["a width without a height", { pixelHeight: null }],
    ["a width of 0", { pixelWidth: 0 }],
    ["a height over 20000", { pixelHeight: 20001 }],
  ])("refuses %s before the database", async (_label, change) => {
    const { port, seen } = fake();
    expect(await port.add(TOKEN, { ...INPUT, ...change })).toEqual({ status: "invalid_input" });
    expect(seen).toHaveLength(0);
  });

  it("accepts an SVG of exactly 512 KiB and checks the stored row by the same bound", async () => {
    const svg = { ...INPUT, mediaType: "image/svg+xml", byteSize: WORK_ATTACHMENT_SVG_MAX_BYTES };
    const { port, seen } = fake([{ ...ROW, ...svg, created: true }]);
    const outcome = await port.add(TOKEN, svg);
    expect(outcome).toMatchObject({ status: "added", attachment: { mediaType: "image/svg+xml" } });
    expect(seen[0]?.values[1]).toBe("image/svg+xml");
    const over = fake([
      { ...ROW, ...svg, byteSize: WORK_ATTACHMENT_SVG_MAX_BYTES + 1, created: true },
    ]);
    await expect(over.port.add(TOKEN, svg)).rejects.toThrow("invalid work attachment row");
  });

  it("accepts exactly 5 MiB and a reference of 1024", async () => {
    const big = { ...INPUT, byteSize: WORK_ATTACHMENT_MAX_BYTES, storageRef: "r".repeat(1024) };
    const { port } = fake([{ ...ROW, ...big, created: true }]);
    const outcome = await port.add(TOKEN, big);
    expect(outcome.status).toBe("added");
  });

  it.each([
    ["ZD401", { status: "unauthorized" }],
    ["ZD403", { status: "not_found" }],
    ["ZD422", { status: "invalid_input" }],
  ])("turns %s into an outcome", async (code, outcome) => {
    const { port } = fake(coded(code));
    expect(await port.add(TOKEN, INPUT)).toEqual(outcome);
  });

  it("throws any other error", async () => {
    const { port } = fake(coded("40001"));
    await expect(port.add(TOKEN, INPUT)).rejects.toThrow("izmišljeno");
  });

  it.each([
    ["no row", []],
    ["another hash", [{ ...ROW, sha256: "1".repeat(64), created: true }]],
    ["no created flag", [ROW]],
    [
      "an id that is not a UUID v4",
      [{ ...ROW, id: "aaaaaaaa-aaaa-1aaa-8aaa-aaaaaaaaaaaa", created: true }],
    ],
    ["an unknown file type", [{ ...ROW, mediaType: "image/gif", created: true }]],
    ["a timestamp as text", [{ ...ROW, createdAt: "2026-11-20", created: true }]],
  ])("rolls back on an unconfirmed answer: %s", async (_label, rows) => {
    const { port, rolledBack } = fake(rows);
    await expect(port.add(TOKEN, INPUT)).rejects.toThrow();
    expect(rolledBack()).toBe(1);
  });
});

describe("list", () => {
  it("reads the caller's own list with a null student", async () => {
    const { port, seen } = fake([LISTED_ROW]);
    expect(await port.list(TOKEN, ASSIGNMENT, null)).toEqual({
      status: "read",
      attachments: [{ ...ATTACHMENT_OUT, blurred: false }],
    });
    expect(seen[0]?.sql).toContain("institution.work_attachments(");
    expect(seen[0]?.values).toEqual([ASSIGNMENT, null]);
  });

  it("reads a student's list for a reader", async () => {
    const { port, seen } = fake([{ id: STUDENT, shown_id: STUDENT }], []);
    expect(await port.list(TOKEN, ASSIGNMENT, STUDENT)).toEqual({
      status: "read",
      attachments: [],
    });
    expect(seen.map(({ values }) => values)).toEqual([
      [ASSIGNMENT, STUDENT],
      [ASSIGNMENT, STUDENT],
    ]);
  });

  it("reads the list of the student a label stands for", async () => {
    const label = "0c8a5a52-6f0e-4c57-9d0e-3c1f5f6f7a81";
    const { port, seen } = fake([{ id: STUDENT, shown_id: label }], [LISTED_ROW]);
    expect(await port.list(TOKEN, ASSIGNMENT, label)).toMatchObject({ status: "read" });
    expect(seen.map(({ values }) => values)).toEqual([
      [ASSIGNMENT, label],
      [ASSIGNMENT, STUDENT],
    ]);
  });

  it("answers not_found for a malformed id without asking the database", async () => {
    const { port, seen } = fake();
    expect(await port.list(TOKEN, "zadatak", null)).toEqual({ status: "not_found" });
    expect(await port.list(TOKEN, ASSIGNMENT, "student")).toEqual({ status: "not_found" });
    expect(seen).toHaveLength(0);
  });

  it("turns the refusals into outcomes and throws an invalid row", async () => {
    expect(await fake(coded("ZD403")).port.list(TOKEN, ASSIGNMENT, STUDENT)).toEqual({
      status: "not_found",
    });
    expect(await fake(coded("ZD401")).port.list(TOKEN, ASSIGNMENT, null)).toEqual({
      status: "unauthorized",
    });
    await expect(
      fake([{ ...LISTED_ROW, byteSize: 0 }]).port.list(TOKEN, ASSIGNMENT, null),
    ).rejects.toThrow("invalid work attachment row");
  });
});

describe("read", () => {
  const RECORD_ROW = { ...LISTED_ROW, assignmentId: ASSIGNMENT, studentId: STUDENT };

  it.each([true, false])(
    "reads one attachment with its work (names withheld: %s)",
    async (withheld) => {
      const { port, seen } = fake([RECORD_ROW], [{ withheld }]);
      expect(await port.read(TOKEN, ATTACHMENT)).toEqual({
        status: "read",
        attachment: {
          ...ATTACHMENT_OUT,
          blurred: false,
          assignmentId: ASSIGNMENT,
          studentId: STUDENT,
          namesWithheld: withheld,
        },
      });
      expect(seen[0]?.sql).toContain("institution.read_work_attachment(");
      expect(seen[0]?.values).toEqual([ATTACHMENT]);
      expect(seen[1]?.sql).toContain("collaboration.work_refs_hide(");
      expect(seen[1]?.values).toEqual([ASSIGNMENT]);
    },
  );

  it("throws when it cannot tell whether the names are withheld", async () => {
    await expect(fake([RECORD_ROW], []).port.read(TOKEN, ATTACHMENT)).rejects.toThrow();
  });

  it("answers not_found for a malformed id and for a refusal", async () => {
    const { port, seen } = fake();
    expect(await port.read(TOKEN, ATTACHMENT.toUpperCase())).toEqual({ status: "not_found" });
    expect(seen).toHaveLength(0);
    expect(await fake(coded("ZD403")).port.read(TOKEN, ATTACHMENT)).toEqual({
      status: "not_found",
    });
  });

  it("throws a row of another attachment", async () => {
    const other = { ...RECORD_ROW, id: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee" };
    await expect(fake([other]).port.read(TOKEN, ATTACHMENT)).rejects.toThrow(
      "invalid work attachment row",
    );
  });
});

// ED-POB-142-SRV: which picture is a blurred copy, and of which original.
describe("blurred copies", () => {
  const COPY = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
  const LINK = { assignmentId: ASSIGNMENT, copyId: COPY, originalId: ATTACHMENT };
  const ANSWER = { copyId: COPY, originalId: ATTACHMENT, created: true };

  it("says of every attachment whether the file served is such a copy", async () => {
    const row = { ...ROW, blurred: true, assignmentId: ASSIGNMENT, studentId: STUDENT };
    expect(await fake([row]).port.list(TOKEN, ASSIGNMENT, null)).toMatchObject({
      attachments: [{ id: ATTACHMENT, blurred: true }],
    });
    expect(await fake([row], [{ withheld: false }]).port.read(TOKEN, ATTACHMENT)).toMatchObject({
      attachment: { id: ATTACHMENT, blurred: true },
    });
  });

  it("throws when the database does not say whether the file is a copy", async () => {
    const row = { ...ROW, assignmentId: ASSIGNMENT, studentId: STUDENT };
    await expect(fake([ROW]).port.list(TOKEN, ASSIGNMENT, null)).rejects.toThrow(
      "invalid work attachment row",
    );
    await expect(fake([row], [{ withheld: false }]).port.read(TOKEN, ATTACHMENT)).rejects.toThrow(
      "invalid work attachment row",
    );
  });

  it.each([
    ["an original the server holds", ATTACHMENT, true],
    ["an original that stayed on the device", null, true],
    ["a pair already marked", ATTACHMENT, false],
  ])("marks a copy of %s", async (_label, originalId, created) => {
    const { port, seen } = fake([{ copyId: COPY, originalId, created }]);
    expect(await port.addBlur(TOKEN, { ...LINK, originalId })).toEqual({
      status: "added",
      created,
    });
    expect(seen).toHaveLength(1);
    expect(seen[0]?.sql).toContain("institution.add_attachment_blur(");
    expect(seen[0]?.values).toEqual([ASSIGNMENT, COPY, originalId]);
  });

  it.each([
    ["no row", []],
    ["another copy", [{ ...ANSWER, copyId: ATTACHMENT }]],
    ["another original", [{ ...ANSWER, originalId: null }]],
    ["no created flag", [{ copyId: COPY, originalId: ATTACHMENT }]],
  ])("rolls back on an unconfirmed answer: %s", async (_label, rows) => {
    const { port, rolledBack } = fake(rows);
    await expect(port.addBlur(TOKEN, LINK)).rejects.toThrow("unconfirmed work attachment blur");
    expect(rolledBack()).toBe(1);
  });

  it.each([
    ["ZD401", { status: "unauthorized" }],
    ["ZD403", { status: "not_found" }],
    ["ZD422", { status: "invalid_input" }],
  ])("turns %s into an outcome", async (code, outcome) => {
    expect(await fake(coded(code)).port.addBlur(TOKEN, LINK)).toEqual(outcome);
  });

  it("answers not_found for a malformed id without asking the database, and throws other errors", async () => {
    const { port, seen } = fake();
    for (const change of [{ assignmentId: "zadatak" }, { copyId: "kopija" }, { originalId: "" }]) {
      expect(await port.addBlur(TOKEN, { ...LINK, ...change })).toEqual({ status: "not_found" });
    }
    expect(await port.listBlurs(TOKEN, "zadatak")).toEqual({ status: "not_found" });
    expect(seen).toHaveLength(0);
    await expect(fake(coded("40001")).port.addBlur(TOKEN, LINK)).rejects.toThrow("izmišljeno");
    await expect(fake(coded("40001")).port.listBlurs(TOKEN, ASSIGNMENT)).rejects.toThrow();
  });

  it("lists the caller's own copies", async () => {
    const row = {
      copyId: COPY,
      originalId: ATTACHMENT,
      originalInSubmission: true,
      createdAt: AT,
    };
    const device = { ...row, originalId: null, originalInSubmission: false };
    const { port, seen } = fake([row, device]);
    const createdAt = AT.toISOString();
    expect(await port.listBlurs(TOKEN, ASSIGNMENT)).toEqual({
      status: "read",
      blurs: [
        { ...row, createdAt },
        { ...device, createdAt },
      ],
    });
    expect(seen[0]?.values).toEqual([ASSIGNMENT]);
    for (const broken of [
      { ...row, copyId: null },
      { ...row, originalId: "x" },
      { ...row, originalInSubmission: null },
    ]) {
      await expect(fake([broken]).port.listBlurs(TOKEN, ASSIGNMENT)).rejects.toThrow(
        "invalid work attachment blur row",
      );
    }
    expect(await fake(coded("ZD401")).port.listBlurs(TOKEN, ASSIGNMENT)).toEqual({
      status: "unauthorized",
    });
    expect(await fake(coded("ZD403")).port.listBlurs(TOKEN, ASSIGNMENT)).toEqual({
      status: "not_found",
    });
  });
});

// TEH-88: what the file a picture was added from said about itself.
describe("origins", () => {
  const ORIGIN = {
    attachmentId: ATTACHMENT,
    originalSha256: "b".repeat(64),
    takenAt: "2026-11-14T16:32:05",
    removed: ["location", "time"] as const,
  };

  it.each([true, false])("notes an origin (created: %s)", async (created) => {
    const { port, seen } = fake([{ attachmentId: ATTACHMENT, created }]);
    expect(await port.addOrigin(TOKEN, ORIGIN)).toEqual({ status: "added", created });
    expect(seen[0]?.sql).toContain("institution.add_attachment_origin(");
    expect(seen[0]?.values).toEqual([
      ATTACHMENT,
      ORIGIN.originalSha256,
      ORIGIN.takenAt,
      ORIGIN.removed,
    ]);
  });

  it.each([
    ["no row", []],
    ["another picture", [{ attachmentId: ASSIGNMENT, created: true }]],
    ["no created flag", [{ attachmentId: ATTACHMENT }]],
  ])("rolls back on an unconfirmed answer: %s", async (_label, rows) => {
    const { port, rolledBack } = fake(rows);
    await expect(port.addOrigin(TOKEN, ORIGIN)).rejects.toThrow(
      "unconfirmed work attachment origin",
    );
    expect(rolledBack()).toBe(1);
  });

  it("turns refusals into outcomes and throws other errors", async () => {
    for (const [code, status] of [
      ["ZD401", "unauthorized"],
      ["ZD403", "not_found"],
      ["ZD422", "invalid_input"],
    ] as const) {
      expect(await fake(coded(code)).port.addOrigin(TOKEN, ORIGIN)).toEqual({ status });
      if (code !== "ZD422")
        expect(await fake(coded(code)).port.listOrigins(TOKEN, ASSIGNMENT)).toEqual({ status });
    }
    const { port, seen } = fake();
    expect(await port.addOrigin(TOKEN, { ...ORIGIN, attachmentId: "slika" })).toEqual({
      status: "not_found",
    });
    expect(await port.listOrigins(TOKEN, "zadatak")).toEqual({ status: "not_found" });
    expect(seen).toHaveLength(0);
    await expect(fake(coded("40001")).port.addOrigin(TOKEN, ORIGIN)).rejects.toThrow();
    await expect(fake(coded("40001")).port.listOrigins(TOKEN, ASSIGNMENT)).rejects.toThrow();
  });

  it("lists the caller's own origins and throws on a broken row", async () => {
    const silent = { ...ORIGIN, takenAt: null, removed: [] };
    const { port, seen } = fake([ORIGIN, silent]);
    expect(await port.listOrigins(TOKEN, ASSIGNMENT)).toEqual({
      status: "read",
      origins: [ORIGIN, silent],
    });
    expect(seen[0]?.values).toEqual([ASSIGNMENT]);
    for (const change of [
      { attachmentId: null },
      { originalSha256: "b" },
      { takenAt: "2026-11-14" },
      { takenAt: undefined },
      { removed: null },
      { removed: ["address"] },
    ]) {
      await expect(
        fake([{ ...ORIGIN, ...change }]).port.listOrigins(TOKEN, ASSIGNMENT),
      ).rejects.toThrow("invalid work attachment origin row");
    }
  });
});
