// The research attachment port over a fake withActor: the input check before
// the database, the confirmed row inside the transaction, the row and package
// shapes and the refusals as outcomes. Every value is invented.
import { describe, expect, it } from "vitest";

import { withRefs } from "../../../test-support/work-ref/index.ts";
import type { ActorTransaction, WithActor } from "../index.ts";

import { createResearchAttachments, type ResearchAttachmentInput } from "./research-attachments.ts";

const TOKEN = "izmisljeni-token-studenta-00000000000000001";
const ASSIGNMENT = "3a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c01";
const ATTACHMENT = "ffffffff-ffff-4fff-8fff-ffffffffffff";
const SHA = "0".repeat(64);
const AT = new Date("2026-11-20T10:00:00.000Z");
const DESCRIPTION = {
  title: "Izmišljena anketa",
  authors: ["Horvat, A."],
  year: 2026,
  versionLabel: null,
  description: null,
  license: null,
  includeInSubmission: true,
};
const INPUT: ResearchAttachmentInput = {
  assignmentId: ASSIGNMENT,
  kind: "dataset",
  fileName: "anketa.csv",
  mediaType: "text/csv",
  byteSize: 25,
  sha256: SHA,
  storageRef: "prilozi/izmisljeno",
  description: DESCRIPTION,
};
const ROW = {
  id: ATTACHMENT,
  kind: "dataset",
  fileName: "anketa.csv",
  mediaType: "text/csv",
  byteSize: 25,
  sha256: SHA,
  storageRef: "prilozi/izmisljeno",
  createdAt: AT,
  version: 1,
  title: "Izmišljena anketa",
  authors: ["Horvat, A."],
  year: 2026,
  versionLabel: null,
  description: null,
  license: null,
  included: true,
  recordedAt: AT,
};
const coded = (code: string) => Object.assign(new Error("izmišljeno"), { code });

const fake = (...answers: (unknown[] | Error)[]) => fakeOf(answers);

/** Each statement is answered from `answers` in order; a throw rolls back. */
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
    port: createResearchAttachments(withRefs(withActor, labels, withheld)),
    seen,
    rolledBack: () => rolledBack,
  };
}

describe("add", () => {
  it("passes the checked input to the RPC and maps the row", async () => {
    const { port, seen } = fake([{ ...ROW, created: true }]);
    const result = await port.add(TOKEN, INPUT);
    expect(result).toEqual({
      status: "added",
      created: true,
      attachment: {
        id: ATTACHMENT,
        kind: "dataset",
        fileName: "anketa.csv",
        mediaType: "text/csv",
        byteSize: 25,
        sha256: SHA,
        storageRef: "prilozi/izmisljeno",
        createdAt: AT.toISOString(),
        version: 1,
        describedAt: AT.toISOString(),
        description: DESCRIPTION,
      },
    });
    expect(seen[0]?.sql).toContain("institution.add_research_attachment(");
    expect(seen[0]?.values).toEqual([
      ASSIGNMENT,
      "dataset",
      "anketa.csv",
      "text/csv",
      25,
      SHA,
      "prilozi/izmisljeno",
      "Izmišljena anketa",
      ["Horvat, A."],
      2026,
      null,
      null,
      null,
      true,
    ]);
  });

  it("refuses bad input before the database", async () => {
    const { port, seen } = fake();
    for (const change of [
      { assignmentId: "nije-id" },
      { fileName: "../a.csv" },
      { byteSize: 0 },
      { byteSize: 10 * 1024 * 1024 + 1 },
      { sha256: "A".repeat(64) },
      { storageRef: "a b" },
    ]) {
      expect(await port.add(TOKEN, { ...INPUT, ...change })).toEqual({ status: "invalid_input" });
    }
    expect(seen).toEqual([]);
  });

  it.each([
    ["ZD401", "unauthorized"],
    ["ZD403", "not_found"],
    ["ZD409", "conflict"],
    ["ZD422", "invalid_input"],
    ["ZD423", "already_submitted"],
  ])("answers %s as %s", async (code, status) => {
    const { port } = fake(coded(code));
    expect(await port.add(TOKEN, INPUT)).toEqual({ status });
  });

  it("rolls back an answer that is not this file and throws anything else", async () => {
    const other = fake([{ ...ROW, sha256: "1".repeat(64), created: true }]);
    await expect(other.port.add(TOKEN, INPUT)).rejects.toThrow("unconfirmed research attachment");
    expect(other.rolledBack()).toBe(1);
    const broken = fake(coded("XX000"));
    await expect(broken.port.add(TOKEN, INPUT)).rejects.toThrow();
  });
});

describe("describe", () => {
  it("expects the next version back", async () => {
    const { port } = fake([{ ...ROW, version: 3 }]);
    await expect(port.describe(TOKEN, ATTACHMENT, 1, DESCRIPTION)).rejects.toThrow(
      "unconfirmed research attachment description",
    );
    const next = fake([{ ...ROW, version: 2 }]);
    expect(await next.port.describe(TOKEN, ATTACHMENT, 1, DESCRIPTION)).toMatchObject({
      status: "described",
      attachment: { version: 2 },
    });
  });

  it("refuses a bad id or version before the database", async () => {
    const { port, seen } = fake();
    expect(await port.describe(TOKEN, "nije-id", 1, DESCRIPTION)).toEqual({ status: "not_found" });
    expect(await port.describe(TOKEN, ATTACHMENT, 0, DESCRIPTION)).toEqual({
      status: "invalid_input",
    });
    expect(seen).toEqual([]);
  });
});

describe("list", () => {
  const ITEM = {
    id: ATTACHMENT,
    kind: "dataset",
    fileName: "anketa.csv",
    mediaType: "text/csv",
    byteSize: 25,
    sha256: SHA,
    version: 1,
    title: "Izmišljena anketa",
    authors: ["Horvat, A."],
    year: 2026,
    versionLabel: null,
    description: null,
    license: null,
  };

  it("reads the files and maps the package states", async () => {
    const { port } = fake([ROW], [{ state: "ceka", requestedAt: AT, attachments: [ITEM] }]);
    const result = await port.list(TOKEN, ASSIGNMENT, null);
    expect(result).toMatchObject({
      status: "read",
      attachments: [{ id: ATTACHMENT }],
      submission: {
        state: "pending",
        submittedAt: AT.toISOString(),
        attachments: [{ id: ATTACHMENT, description: DESCRIPTION }],
      },
    });
    const none = fake([], [{ state: "none", requestedAt: null, attachments: [] }]);
    expect(await none.port.list(TOKEN, ASSIGNMENT, ASSIGNMENT)).toMatchObject({
      submission: { state: "none", submittedAt: null, attachments: [] },
    });
  });

  it("throws on a package the database should never give", async () => {
    for (const pack of [
      { state: "nepoznato", requestedAt: null, attachments: [] },
      { state: "none", requestedAt: AT, attachments: [] },
      { state: "none", requestedAt: null, attachments: [ITEM] },
      { state: "potvrdeno", requestedAt: null, attachments: [] },
      { state: "ceka", requestedAt: AT, attachments: [{ ...ITEM, kind: "thesis" }] },
    ]) {
      const { port } = fake([], [pack]);
      await expect(port.list(TOKEN, ASSIGNMENT, null)).rejects.toThrow();
    }
  });

  it("lists the student a label names, and nobody while the names are withheld", async () => {
    const student = "3a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c02";
    const label = "3a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c03";
    const none = [{ state: "none", requestedAt: null, attachments: [] }];
    const told = fakeOf([[], none], { [label]: student });
    expect(await told.port.list(TOKEN, ASSIGNMENT, label)).toMatchObject({ status: "read" });
    expect(told.seen.map((q) => q.values)).toEqual([
      [ASSIGNMENT, student],
      [ASSIGNMENT, student],
    ]);
    const withheld = fakeOf([], { [label]: student }, true);
    expect(await withheld.port.list(TOKEN, ASSIGNMENT, label)).toEqual({ status: "not_found" });
    expect(withheld.seen).toEqual([]);
  });

  it("answers a refusal and a malformed id as not found", async () => {
    expect(await fake(coded("ZD403")).port.list(TOKEN, ASSIGNMENT, null)).toEqual({
      status: "not_found",
    });
    expect(await fake().port.list(TOKEN, ASSIGNMENT, "nije-id")).toEqual({ status: "not_found" });
  });
});

describe("read", () => {
  it("returns the file with its work and refuses another id", async () => {
    const owner = "3a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c02";
    const { port } = fake([{ ...ROW, assignmentId: ASSIGNMENT, studentId: owner }]);
    expect(await port.read(TOKEN, ATTACHMENT)).toMatchObject({
      status: "read",
      attachment: { id: ATTACHMENT, assignmentId: ASSIGNMENT, studentId: owner },
    });
    const file = { ...ROW, assignmentId: ASSIGNMENT, studentId: owner };
    expect(await fakeOf([[file]], {}, true).port.read(TOKEN, ATTACHMENT)).toEqual({
      status: "not_found",
    });
    const wrong = fake([{ ...ROW, id: ASSIGNMENT, assignmentId: ASSIGNMENT, studentId: owner }]);
    await expect(wrong.port.read(TOKEN, ATTACHMENT)).rejects.toThrow();
    expect(await fake(coded("ZD401")).port.read(TOKEN, ATTACHMENT)).toEqual({
      status: "unauthorized",
    });
  });
});
