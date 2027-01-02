// The work drawing port over a fake withActor: the input check before the
// database, the confirmed rows inside the transaction, the grouping of
// versions into drawings and the refusals as outcomes. Every value is invented.
import { describe, expect, it } from "vitest";

import { withRefs } from "../../../test-support/work-ref/index.ts";
import type { ActorTransaction, WithActor } from "../index.ts";

import { createWorkDrawings, type WorkDrawingUpload } from "./work-drawings.ts";

const TOKEN = "izmisljeni-token-studenta-00000000000000001";
const ASSIGNMENT = "3a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c01";
const STUDENT = "3f6a1c84-2d9e-4b75-8e03-7a1c5d92b648";
const DRAWING = "6d4b2a90-8e1f-4c37-b5a2-0f9e3d71c584";
const OTHER = "7e5c3b01-9f20-4d48-a6b3-1a0f4e82d695";
const V1 = "2a7e5c13-9b40-4d68-a1f5-c83e60b29d47";
const V2 = "8f1c3e26-4a5b-4097-9c2d-e7b04a61f358";
const AT = new Date("2026-12-18T09:00:00.000Z");
const FILE_SHA = "a".repeat(64);
const PREVIEW_SHA = "b".repeat(64);
const UPLOAD: WorkDrawingUpload = {
  summary: null,
  fileName: "tlocrt.dwg",
  file: { mediaType: "image/vnd.dwg", byteSize: 40, sha256: FILE_SHA, storageRef: "crtezi/a" },
  preview: {
    mediaType: "application/pdf",
    byteSize: 30,
    sha256: PREVIEW_SHA,
    storageRef: "crtezi/b",
  },
};
const row = (overrides: Record<string, unknown> = {}) => ({
  drawingId: DRAWING,
  title: "Tlocrt prizemlja",
  drawingCreatedAt: AT,
  versionId: V1,
  version: 1,
  summary: null,
  authorId: STUDENT,
  fileName: "tlocrt.dwg",
  mediaType: "image/vnd.dwg",
  byteSize: 40,
  sha256: FILE_SHA,
  storageRef: "crtezi/a",
  previewMediaType: "application/pdf",
  previewByteSize: 30,
  previewSha256: PREVIEW_SHA,
  previewStorageRef: "crtezi/b",
  createdAt: AT,
  ...overrides,
});
const coded = (code: string) => Object.assign(new Error("izmišljeno"), { code });

/** Each statement is answered from `answers` in order; a throw rolls back. */
function fake(...answers: (unknown[] | Error)[]) {
  return fakeOf(answers);
}

function fakeOf(answers: (unknown[] | Error)[], labels = {}, withheld = false) {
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
  return {
    port: createWorkDrawings(withRefs(withActor, labels, withheld)),
    seen,
    rolledBack: () => rolledBack,
  };
}

describe("add", () => {
  it("passes the checked input to the RPC and maps the drawing", async () => {
    const { port, seen } = fake([{ ...row(), created: true }]);
    const result = await port.add(TOKEN, ASSIGNMENT, "Tlocrt prizemlja", UPLOAD);
    expect(result).toEqual({
      status: "recorded",
      created: true,
      drawing: {
        drawingId: DRAWING,
        title: "Tlocrt prizemlja",
        createdAt: AT.toISOString(),
        versions: [
          {
            versionId: V1,
            version: 1,
            summary: null,
            authorId: STUDENT,
            createdAt: AT.toISOString(),
            fileName: "tlocrt.dwg",
            file: UPLOAD.file,
            preview: UPLOAD.preview,
          },
        ],
      },
    });
    expect(seen[0]!.sql).toContain("institution.add_work_drawing(");
    expect(seen[0]!.values).toEqual([
      ASSIGNMENT,
      "Tlocrt prizemlja",
      null,
      "tlocrt.dwg",
      "image/vnd.dwg",
      40,
      FILE_SHA,
      "crtezi/a",
      "application/pdf",
      30,
      PREVIEW_SHA,
      "crtezi/b",
    ]);
  });

  it("refuses bad input before the database", async () => {
    const { port, seen } = fake();
    expect(await port.add(TOKEN, "nije-id", "T", UPLOAD)).toEqual({ status: "not_found" });
    expect(await port.add(TOKEN, ASSIGNMENT, " T", UPLOAD)).toEqual({ status: "invalid_input" });
    expect(
      await port.add(TOKEN, ASSIGNMENT, "T", {
        ...UPLOAD,
        file: { ...UPLOAD.file, sha256: "A".repeat(64) },
      }),
    ).toEqual({ status: "invalid_input" });
    expect(
      await port.add(TOKEN, ASSIGNMENT, "T", { ...UPLOAD, fileName: "../tlocrt.dwg" }),
    ).toEqual({ status: "invalid_input" });
    expect(seen).toEqual([]);
  });

  it("rolls back an answer that is not the drawing just written", async () => {
    const { port, rolledBack } = fake([{ ...row({ sha256: "c".repeat(64) }), created: true }]);
    await expect(port.add(TOKEN, ASSIGNMENT, "T", UPLOAD)).rejects.toThrow(
      "unconfirmed work drawing",
    );
    expect(rolledBack()).toBe(1);
  });

  it("maps every refusal of the database and throws anything else", async () => {
    for (const [code, status] of [
      ["ZD401", "unauthorized"],
      ["ZD403", "not_found"],
      ["ZD409", "conflict"],
      ["ZD422", "invalid_input"],
      ["ZD423", "already_submitted"],
    ] as const) {
      const { port } = fake(coded(code));
      expect(await port.add(TOKEN, ASSIGNMENT, "T", UPLOAD)).toEqual({ status });
    }
    const { port } = fake(coded("23505"));
    await expect(port.add(TOKEN, ASSIGNMENT, "T", UPLOAD)).rejects.toThrow("izmišljeno");
  });
});

describe("addVersion", () => {
  const next = { ...UPLOAD, summary: "Dodani prozori." };
  const v2 = row({ versionId: V2, version: 2, summary: "Dodani prozori." });

  it("answers the drawing with the new version first", async () => {
    const { port, seen } = fake([
      { ...v2, created: true },
      { ...row({ sha256: "d".repeat(64) }), created: true },
    ]);
    const result = await port.addVersion(TOKEN, DRAWING, 1, next);
    expect(result).toMatchObject({ status: "recorded", created: true });
    if (result.status !== "recorded") throw new Error("not recorded");
    expect(result.drawing.versions.map((version) => version.version)).toEqual([2, 1]);
    expect(seen[0]!.values.slice(0, 3)).toEqual([DRAWING, 1, "Dodani prozori."]);
  });

  it("needs a summary and a version below 100", async () => {
    const { port, seen } = fake();
    expect(await port.addVersion(TOKEN, DRAWING, 1, UPLOAD)).toEqual({ status: "invalid_input" });
    expect(await port.addVersion(TOKEN, DRAWING, 100, next)).toEqual({ status: "invalid_input" });
    expect(await port.addVersion(TOKEN, "nije-id", 1, next)).toEqual({ status: "not_found" });
    expect(seen).toEqual([]);
  });

  it("rolls back a newest version that is not the one after the expected", async () => {
    const { port, rolledBack } = fake([{ ...row(), created: true }]);
    await expect(port.addVersion(TOKEN, DRAWING, 1, next)).rejects.toThrow("unconfirmed");
    expect(rolledBack()).toBe(1);
  });
});

describe("list and read", () => {
  it("groups the versions of each drawing in the database's order", async () => {
    const { port } = fake([
      row({ versionId: V2, version: 2, summary: "Izmjena." }),
      row(),
      row({
        drawingId: OTHER,
        title: "Situacija",
        versionId: "9a0b1c2d-3e4f-4a5b-8c6d-7e8f9a0b1c2d",
      }),
    ]);
    const result = await port.list(TOKEN, ASSIGNMENT, null);
    if (result.status !== "read") throw new Error("not read");
    expect(
      result.drawings.map((drawing) => [drawing.title, drawing.versions.map((v) => v.version)]),
    ).toEqual([
      ["Tlocrt prizemlja", [2, 1]],
      ["Situacija", [1]],
    ]);
  });

  it("refuses rows out of order or without version 1", async () => {
    await expect(
      fake([row(), row({ versionId: V2, version: 2 })]).port.list(TOKEN, ASSIGNMENT, null),
    ).rejects.toThrow();
    await expect(
      fake([row({ version: 2, summary: "x" })]).port.list(TOKEN, ASSIGNMENT, null),
    ).rejects.toThrow();
    await expect(
      fake([
        row(),
        row({ drawingId: OTHER, versionId: V2 }),
        row({ versionId: "9a0b1c2d-3e4f-4a5b-8c6d-7e8f9a0b1c2d" }),
      ]).port.list(TOKEN, ASSIGNMENT, null),
    ).rejects.toThrow("out of order");
    await expect(
      fake([row({ storageRef: "ima razmak" })]).port.list(TOKEN, ASSIGNMENT, null),
    ).rejects.toThrow();
  });

  it("lists the student a label names, and nobody while the names are withheld", async () => {
    const told = fakeOf([[row()]], { [OTHER]: STUDENT });
    expect(await told.port.list(TOKEN, ASSIGNMENT, OTHER)).toMatchObject({ status: "read" });
    expect(told.seen.map((q) => q.values)).toEqual([[ASSIGNMENT, STUDENT]]);
    const withheld = fakeOf([], { [OTHER]: STUDENT }, true);
    expect(await withheld.port.list(TOKEN, ASSIGNMENT, OTHER)).toEqual({ status: "not_found" });
    expect(withheld.seen).toEqual([]);
    const file = { ...row(), assignmentId: ASSIGNMENT, studentId: STUDENT };
    expect(await fakeOf([[file]], {}, true).port.read(TOKEN, V1)).toEqual({ status: "not_found" });
  });

  it("allows gaps between published versions but keeps the ordering checks for a teacher", async () => {
    const newest = row({ versionId: V2, version: 4, summary: "Izmjena." });
    const older = row({ version: 2, summary: "Izmjena prije." });
    expect(
      await fakeOf([[newest, older]], { [OTHER]: STUDENT }).port.list(TOKEN, ASSIGNMENT, OTHER),
    ).toMatchObject({
      status: "read",
      drawings: [{ versions: [{ version: 4 }, { version: 2 }] }],
    });
    for (const bad of [
      [older, newest],
      [newest, { ...older, version: 4 }],
    ]) {
      await expect(
        fakeOf([bad], { [OTHER]: STUDENT }).port.list(TOKEN, ASSIGNMENT, OTHER),
      ).rejects.toThrow("out of order");
    }
  });

  it("reads one version with its work, and maps a refusal", async () => {
    const { port } = fake([{ ...row(), assignmentId: ASSIGNMENT, studentId: STUDENT }]);
    expect(await port.read(TOKEN, V1)).toMatchObject({
      status: "read",
      record: {
        drawingId: DRAWING,
        assignmentId: ASSIGNMENT,
        studentId: STUDENT,
        version: { versionId: V1 },
      },
    });
    expect(await fake(coded("ZD403")).port.read(TOKEN, V1)).toEqual({ status: "not_found" });
    expect(await fake().port.read(TOKEN, "nije-id")).toEqual({ status: "not_found" });
    expect(await fake(coded("ZD401")).port.list(TOKEN, ASSIGNMENT, STUDENT)).toEqual({
      status: "unauthorized",
    });
  });
});
