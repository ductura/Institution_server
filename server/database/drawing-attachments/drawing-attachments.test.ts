// The drawing port over a fake withActor: the input check before the
// database, the confirmed row inside the transaction, the grouping of
// versions and the refusals as outcomes. Every value is invented.
import { describe, expect, it } from "vitest";

import type { ActorTransaction, WithActor } from "../index.ts";

import { createDrawingAttachments, type DrawingVersionInput } from "./drawing-attachments.ts";

const TOKEN = "izmisljeni-token-studenta-00000000000000001";
const ASSIGNMENT = "3a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c01";
const DRAWING = "ffffffff-ffff-4fff-8fff-ffffffffffff";
const OTHER = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
const STUDENT = "11111111-1111-4111-8111-111111111111";
const SHA = "a".repeat(64);
const SHOWN = "b".repeat(64);
const AT = new Date("2026-12-18T10:00:00.000Z");
const INPUT: DrawingVersionInput = {
  fileName: "tlocrt.dwg",
  file: { format: "dwg", byteSize: 300, sha256: SHA, storageRef: "crtez/izmisljeno" },
  display: { format: "png", byteSize: 40, sha256: SHOWN, storageRef: "crtez/prikaz" },
  summary: "Prvi tlocrt",
};
const ROW = {
  drawingId: DRAWING,
  title: "Tlocrt prizemlja",
  createdAt: AT,
  version: 1,
  fileName: "tlocrt.dwg",
  format: "dwg",
  byteSize: 300,
  sha256: SHA,
  storageRef: "crtez/izmisljeno",
  displayFormat: "png",
  displayByteSize: 40,
  displaySha256: SHOWN,
  displayStorageRef: "crtez/prikaz",
  summary: "Prvi tlocrt",
  recordedBy: STUDENT,
  recordedAt: AT,
};
const BARE = {
  ...ROW,
  displayFormat: null,
  displayByteSize: null,
  displaySha256: null,
  displayStorageRef: null,
};
const coded = (code: string) => Object.assign(new Error("izmišljeno"), { code });

/** Each statement is answered from `answers` in order; a throw rolls back. */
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
  return { port: createDrawingAttachments(withActor), seen, rolledBack: () => rolledBack };
}

describe("add", () => {
  it("passes the checked input to the RPC and maps the row", async () => {
    const { port, seen } = fake([{ ...ROW, created: true }]);
    const result = await port.add(TOKEN, ASSIGNMENT, "Tlocrt prizemlja", INPUT);
    expect(result).toEqual({
      status: "added",
      drawingId: DRAWING,
      title: "Tlocrt prizemlja",
      createdAt: AT.toISOString(),
      created: true,
      version: {
        version: 1,
        fileName: "tlocrt.dwg",
        file: INPUT.file,
        display: INPUT.display,
        summary: "Prvi tlocrt",
        recordedBy: STUDENT,
        recordedAt: AT.toISOString(),
      },
    });
    expect(seen[0]!.sql).toContain("institution.add_drawing_attachment(");
    expect(seen[0]!.values).toEqual([
      ASSIGNMENT,
      "Tlocrt prizemlja",
      "tlocrt.dwg",
      "dwg",
      300,
      SHA,
      "crtez/izmisljeno",
      "png",
      40,
      SHOWN,
      "crtez/prikaz",
      "Prvi tlocrt",
    ]);
  });

  it("sends nulls for a version without a display image", async () => {
    const { port, seen } = fake([{ ...BARE, created: false }]);
    const result = await port.add(TOKEN, ASSIGNMENT, "Tlocrt prizemlja", {
      ...INPUT,
      display: null,
    });
    expect(result).toMatchObject({ status: "added", created: false, version: { display: null } });
    expect(seen[0]!.values.slice(7, 11)).toEqual([null, null, null, null]);
  });

  it("refuses bad input before the database", async () => {
    const { port, seen } = fake();
    expect(await port.add(TOKEN, "nije-uuid", "T", INPUT)).toEqual({ status: "not_found" });
    expect(await port.add(TOKEN, ASSIGNMENT, "", INPUT)).toEqual({ status: "invalid_input" });
    const big = { ...INPUT, file: { ...INPUT.file, byteSize: 10 * 1024 * 1024 + 1 } };
    expect(await port.add(TOKEN, ASSIGNMENT, "T", big)).toEqual({ status: "invalid_input" });
    const dwgShown = { ...INPUT, display: { ...INPUT.display!, format: "dwg" as never } };
    expect(await port.add(TOKEN, ASSIGNMENT, "T", dwgShown)).toEqual({ status: "invalid_input" });
    const bigShown = { ...INPUT, display: { ...INPUT.display!, byteSize: 5 * 1024 * 1024 + 1 } };
    expect(await port.add(TOKEN, ASSIGNMENT, "T", bigShown)).toEqual({ status: "invalid_input" });
    expect(await port.add(TOKEN, ASSIGNMENT, "T", { ...INPUT, summary: "" })).toEqual({
      status: "invalid_input",
    });
    expect(seen).toHaveLength(0);
  });

  it("rolls back an answer that is not this version", async () => {
    const { port, rolledBack } = fake([{ ...ROW, sha256: "c".repeat(64), created: true }]);
    await expect(port.add(TOKEN, ASSIGNMENT, "T", INPUT)).rejects.toThrow("unconfirmed");
    expect(rolledBack()).toBe(1);
  });

  it.each([
    ["ZD401", "unauthorized"],
    ["ZD403", "not_found"],
    ["ZD409", "conflict"],
    ["ZD422", "invalid_input"],
    ["ZD423", "already_submitted"],
  ])("maps %s to %s", async (code, status) => {
    const { port } = fake(coded(code));
    expect(await port.add(TOKEN, ASSIGNMENT, "T", INPUT)).toEqual({ status });
  });

  it("throws anything else", async () => {
    const { port } = fake(coded("XX000"));
    await expect(port.add(TOKEN, ASSIGNMENT, "T", INPUT)).rejects.toThrow("izmišljeno");
  });
});

describe("addVersion", () => {
  it("records the next version and confirms its number", async () => {
    const { port, seen } = fake([{ ...ROW, version: 3, created: true }]);
    expect(await port.addVersion(TOKEN, DRAWING, 2, INPUT)).toMatchObject({
      status: "added",
      created: true,
      version: { version: 3 },
    });
    expect(seen[0]!.sql).toContain("institution.add_drawing_version(");
    expect(seen[0]!.values.slice(0, 3)).toEqual([DRAWING, 2, "tlocrt.dwg"]);
  });

  it("answers a repeat of the newest version without a new one", async () => {
    const { port } = fake([{ ...ROW, version: 4, created: false }]);
    expect(await port.addVersion(TOKEN, DRAWING, 2, INPUT)).toMatchObject({
      created: false,
      version: { version: 4 },
    });
  });

  it("rolls back a row of another drawing or number", async () => {
    const other = fake([{ ...ROW, drawingId: OTHER, version: 3, created: true }]);
    await expect(other.port.addVersion(TOKEN, DRAWING, 2, INPUT)).rejects.toThrow("unconfirmed");
    const skipped = fake([{ ...ROW, version: 5, created: true }]);
    await expect(skipped.port.addVersion(TOKEN, DRAWING, 2, INPUT)).rejects.toThrow("unconfirmed");
  });

  it("refuses bad input before the database", async () => {
    const { port, seen } = fake();
    expect(await port.addVersion(TOKEN, "x", 1, INPUT)).toEqual({ status: "not_found" });
    expect(await port.addVersion(TOKEN, DRAWING, 0, INPUT)).toEqual({ status: "invalid_input" });
    expect(await port.addVersion(TOKEN, DRAWING, 101, INPUT)).toEqual({ status: "invalid_input" });
    expect(seen).toHaveLength(0);
  });
});

describe("list and read", () => {
  it("groups the versions of each drawing, oldest first", async () => {
    const { port, seen } = fake([
      BARE,
      { ...ROW, version: 2 },
      { ...BARE, drawingId: OTHER, title: "Presjek" },
    ]);
    const result = await port.list(TOKEN, ASSIGNMENT, STUDENT);
    expect(seen[0]!.values).toEqual([ASSIGNMENT, STUDENT]);
    if (result.status !== "read") throw new Error("expected read");
    expect(result.drawings.map((d) => [d.id, d.versions.map((v) => v.version)])).toEqual([
      [DRAWING, [1, 2]],
      [OTHER, [1]],
    ]);
  });

  it("refuses a bad id and maps refusals", async () => {
    expect(await fake().port.list(TOKEN, ASSIGNMENT, "x")).toEqual({ status: "not_found" });
    expect(await fake(coded("ZD403")).port.list(TOKEN, ASSIGNMENT, null)).toEqual({
      status: "not_found",
    });
    expect(await fake(coded("ZD401")).port.read(TOKEN, DRAWING, 1)).toEqual({
      status: "unauthorized",
    });
    expect(await fake().port.read(TOKEN, DRAWING, 0)).toEqual({ status: "not_found" });
  });

  it("throws on a row whose display columns are half set", async () => {
    const { port } = fake([{ ...BARE, displaySha256: SHOWN }]);
    await expect(port.list(TOKEN, ASSIGNMENT, null)).rejects.toThrow("invalid drawing version row");
  });

  it("reads one version with its work", async () => {
    const { port } = fake([{ ...ROW, assignmentId: ASSIGNMENT, studentId: STUDENT }]);
    expect(await port.read(TOKEN, DRAWING, 1)).toMatchObject({
      status: "read",
      record: {
        drawingId: DRAWING,
        assignmentId: ASSIGNMENT,
        studentId: STUDENT,
        version: { version: 1 },
      },
    });
  });

  it("throws on a row of another version", async () => {
    const { port } = fake([{ ...ROW, version: 2, assignmentId: ASSIGNMENT, studentId: STUDENT }]);
    await expect(port.read(TOKEN, DRAWING, 1)).rejects.toThrow("invalid drawing row");
  });
});
