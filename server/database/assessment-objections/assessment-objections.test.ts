// NF-N-PRIGOVOR-SRV: the objections adapter checks the input before the database, maps the
// database's refusals to outcomes (ZD403 is not_found for the student and the teacher, forbidden
// for the trail), confirms every written row in the same transaction, pages the trail by 50 and
// throws on anything the database does not promise. All values are invented.
import { describe, expect, it } from "vitest";

import type { WithActor } from "../index.ts";

import { createAssessmentObjections } from "./index.ts";
import { withRefs } from "../../../test-support/work-ref/index.ts";

const DOC = "izmisljeni-rad-prigovor";
const PUB = "00000000-0000-4000-8000-000000002101";
const LATER = "00000000-0000-4000-8000-000000002106";
const OBJ = "00000000-0000-4000-8000-000000002102";
const ASSIGNMENT = "00000000-0000-4000-8000-000000002103";
const STUDENT = "00000000-0000-4000-8000-000000002104";
const TEACHER = "00000000-0000-4000-8000-000000002105";
const NODE = "0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b";
const AT = new Date("2026-12-10T09:15:00.123Z");
const TEXT = "Izmišljeni prigovor.";

const ownRow = (over: Record<string, unknown> = {}) => ({
  id: OBJ,
  publicationId: PUB,
  criterionId: "sources",
  nodeId: NODE,
  body: TEXT,
  state: "received",
  answer: null,
  correctedPublicationId: null,
  createdAt: AT,
  answeredAt: null,
  ...over,
});
const teacherRow = (over: Record<string, unknown> = {}) => ({
  ...ownRow(),
  documentId: DOC,
  studentId: STUDENT,
  answeredBy: null,
  ...over,
});
const OWN = {
  id: OBJ,
  publicationId: PUB,
  criterionId: "sources",
  nodeId: NODE,
  text: TEXT,
  state: "received",
  answer: null,
  correctedPublicationId: null,
  createdAt: "2026-12-10T09:15:00.123Z",
  answeredAt: null,
};

type Kind = "window" | "own" | "file" | "teacher" | "answer" | "trail";
const kindOf = (text: string): Kind =>
  text.includes("assessment_objection_window")
    ? "window"
    : text.includes("student_assessment_objections")
      ? "own"
      : text.includes("post_assessment_objection")
        ? "file"
        : text.includes("teacher_assessment_objections")
          ? "teacher"
          : text.includes("answer_assessment_objection")
            ? "answer"
            : "trail";

function over(
  answers: Partial<Record<Kind, unknown[]>> = {},
  fail?: { on: Kind; error: unknown },
  labels: Readonly<Record<string, string>> = {},
) {
  const seen: { token: string; kind: Kind; values: readonly unknown[] | undefined }[] = [];
  const withActor = (async (token: string, run: (tx: unknown) => unknown) =>
    run({
      async query(text: string, values?: readonly unknown[]) {
        const kind = kindOf(text);
        seen.push({ token, kind, values });
        if (fail?.on === kind) throw fail.error;
        const rows = answers[kind] ?? [];
        return { rows, rowCount: rows.length };
      },
    })) as unknown as WithActor;
  return { port: createAssessmentObjections(withRefs(withActor, labels)), seen };
}

const refusal = (code: string) => Object.assign(new Error("odbijeno"), { code });
const FILE = {
  documentId: DOC,
  publicationId: PUB,
  text: TEXT,
  criterionId: "sources",
  nodeId: NODE,
};
const ANSWER = {
  assignmentId: ASSIGNMENT,
  objectionId: OBJ,
  outcome: "answered" as const,
  text: "Izmišljeni odgovor.",
  correctedPublicationId: null,
};

describe("readOwn", () => {
  it("reads the window by the database's clock and the own objections in one transaction", async () => {
    const { port, seen } = over({
      window: [{ publicationId: PUB, openUntil: AT, open: true }],
      own: [ownRow()],
    });
    expect(await port.readOwn("t", DOC)).toEqual({
      status: "read",
      window: { publicationId: PUB, openUntil: "2026-12-10T09:15:00.123Z", open: true },
      objections: [OWN],
    });
    expect(seen.map((s) => [s.kind, s.values])).toEqual([
      ["window", [DOC]],
      ["own", [DOC]],
    ]);
  });

  it("gives no window before the first publication", async () => {
    const { port } = over();
    expect(await port.readOwn("t", DOC)).toEqual({ status: "read", window: null, objections: [] });
  });

  it("a malformed work is not_found without a query", async () => {
    const { port, seen } = over();
    for (const id of ["", " rad", "rad\u0000", "x".repeat(257)]) {
      expect(await port.readOwn("t", id)).toEqual({ status: "not_found" });
    }
    expect(seen).toEqual([]);
  });

  it.each([
    ["ZD401", "unauthorized"],
    ["ZD403", "not_found"],
  ])("%s is %s", async (code, status) => {
    const { port } = over({}, { on: "window", error: refusal(code) });
    expect(await port.readOwn("t", DOC)).toEqual({ status });
  });

  it("throws on another error and on a row outside the promise", async () => {
    await expect(
      over({}, { on: "own", error: refusal("ZD409") }).port.readOwn("t", DOC),
    ).rejects.toThrow();
    await expect(
      over({ own: [ownRow({ state: "rejected" })] }).port.readOwn("t", DOC),
    ).rejects.toThrow();
    await expect(
      over({ own: [ownRow({ answer: "Odgovor." })] }).port.readOwn("t", DOC),
    ).rejects.toThrow();
    await expect(
      over({
        own: [ownRow({ state: "corrected", answer: "Odgovor.", answeredAt: AT })],
      }).port.readOwn("t", DOC),
    ).rejects.toThrow();
    await expect(
      over({
        window: [
          { publicationId: PUB, openUntil: AT, open: true },
          { publicationId: LATER, openUntil: AT, open: true },
        ],
      }).port.readOwn("t", DOC),
    ).rejects.toThrow();
    await expect(
      over({ window: [{ publicationId: PUB, openUntil: AT, open: "da" }] }).port.readOwn("t", DOC),
    ).rejects.toThrow();
  });
});

describe("file", () => {
  it("objects and confirms the received row", async () => {
    const { port, seen } = over({ file: [ownRow()] });
    expect(await port.file("t", FILE)).toEqual({ status: "filed", objection: OWN });
    expect(seen[0]?.values).toEqual([DOC, PUB, TEXT, "sources", NODE]);
  });

  it("refuses invalid input before the database", async () => {
    const { port, seen } = over({ file: [ownRow()] });
    for (const bad of [
      { publicationId: "nije-uuid" },
      { publicationId: NODE.toUpperCase() },
      { text: "" },
      { text: "   " },
      { text: "a".repeat(2001) },
      { text: "Prigovor\u0007." },
      { text: "Prigovor\u202E." },
      { text: "e\u0301" },
      { criterionId: "Tema!" },
      { nodeId: "nije-uuid" },
    ]) {
      expect(await port.file("t", { ...FILE, ...bad }), JSON.stringify(bad)).toEqual({
        status: "invalid_input",
      });
    }
    expect(await port.file("t", { ...FILE, documentId: "" })).toEqual({ status: "not_found" });
    expect(seen).toEqual([]);
  });

  it("takes 2000 characters of four bytes", async () => {
    const text = "😀".repeat(2000);
    const { port } = over({ file: [ownRow({ body: text })] });
    expect(await port.file("t", { ...FILE, text })).toMatchObject({ status: "filed" });
  });

  it.each([
    ["ZD401", "unauthorized"],
    ["ZD403", "not_found"],
    ["ZD409", "conflict"],
    ["ZD410", "not_open"],
    ["ZD422", "invalid_input"],
  ])("%s is %s", async (code, status) => {
    const { port } = over({}, { on: "file", error: refusal(code) });
    expect(await port.file("t", FILE)).toEqual({ status });
  });

  it("throws on an unconfirmed write", async () => {
    for (const rows of [
      [],
      [ownRow(), ownRow()],
      [ownRow({ state: "answered", answer: "x", answeredAt: AT })],
      [ownRow({ publicationId: LATER })],
      [ownRow({ body: "Drugi tekst." })],
      [ownRow({ criterionId: null })],
      [ownRow({ nodeId: null })],
    ]) {
      await expect(over({ file: rows }).port.file("t", FILE)).rejects.toThrow();
    }
    await expect(
      over({}, { on: "file", error: refusal("XX000") }).port.file("t", FILE),
    ).rejects.toThrow();
  });
});

describe("listForTeacher", () => {
  it("lists the objections with the work, the student and who answered", async () => {
    const answered = teacherRow({
      state: "answered",
      answer: "Odgovor.",
      answeredBy: TEACHER,
      answeredAt: AT,
    });
    const { port } = over({ teacher: [answered] });
    expect(await port.listForTeacher("t", ASSIGNMENT)).toEqual({
      status: "read",
      objections: [
        {
          ...OWN,
          state: "answered",
          answer: "Odgovor.",
          answeredAt: "2026-12-10T09:15:00.123Z",
          documentId: DOC,
          studentId: STUDENT,
          answeredBy: TEACHER,
        },
      ],
    });
  });

  it("a malformed assignment is not_found without a query; ZD404 and ZD403 too", async () => {
    const { port, seen } = over();
    expect(await port.listForTeacher("t", "nije-uuid")).toEqual({ status: "not_found" });
    expect(seen).toEqual([]);
    for (const code of ["ZD403", "ZD404"]) {
      const failing = over({}, { on: "teacher", error: refusal(code) });
      expect(await failing.port.listForTeacher("t", ASSIGNMENT)).toEqual({ status: "not_found" });
    }
  });

  it("throws on a row whose answer and author disagree", async () => {
    await expect(
      over({ teacher: [teacherRow({ answeredBy: TEACHER })] }).port.listForTeacher("t", ASSIGNMENT),
    ).rejects.toThrow();
  });
});

describe("answer", () => {
  it("answers and confirms the outcome", async () => {
    const row = teacherRow({
      state: "answered",
      answer: ANSWER.text,
      answeredBy: TEACHER,
      answeredAt: AT,
    });
    const { port, seen } = over({ answer: [row] });
    expect(await port.answer("t", ANSWER)).toMatchObject({
      status: "answered",
      objection: { id: OBJ, state: "answered", answer: ANSWER.text, answeredBy: TEACHER },
    });
    expect(seen[0]?.values).toEqual([ASSIGNMENT, OBJ, "answered", ANSWER.text, null]);
  });

  it("a correction names the later publication", async () => {
    const input = { ...ANSWER, outcome: "corrected" as const, correctedPublicationId: LATER };
    const row = teacherRow({
      state: "corrected",
      answer: ANSWER.text,
      answeredBy: TEACHER,
      answeredAt: AT,
      correctedPublicationId: LATER,
    });
    expect(await over({ answer: [row] }).port.answer("t", input)).toMatchObject({
      status: "answered",
      objection: { state: "corrected", correctedPublicationId: LATER },
    });
    await expect(
      over({ answer: [{ ...row, correctedPublicationId: PUB }] }).port.answer("t", input),
    ).rejects.toThrow();
  });

  it("refuses invalid input and malformed ids before the database", async () => {
    const { port, seen } = over();
    expect(await port.answer("t", { ...ANSWER, assignmentId: "x" })).toEqual({
      status: "not_found",
    });
    expect(await port.answer("t", { ...ANSWER, objectionId: "x" })).toEqual({
      status: "not_found",
    });
    for (const bad of [
      { text: " " },
      { correctedPublicationId: LATER },
      { outcome: "corrected" as const },
      { outcome: "corrected" as const, correctedPublicationId: "nije-uuid" },
      { outcome: "rejected" as never },
    ]) {
      expect(await port.answer("t", { ...ANSWER, ...bad })).toEqual({ status: "invalid_input" });
    }
    expect(seen).toEqual([]);
  });

  it.each([
    ["ZD401", "unauthorized"],
    ["ZD404", "not_found"],
    ["ZD409", "conflict"],
    ["ZD422", "invalid_input"],
  ])("%s is %s", async (code, status) => {
    const { port } = over({}, { on: "answer", error: refusal(code) });
    expect(await port.answer("t", ANSWER)).toEqual({ status });
  });

  it("throws on an unconfirmed answer", async () => {
    await expect(over({ answer: [teacherRow()] }).port.answer("t", ANSWER)).rejects.toThrow();
  });
});

describe("trail", () => {
  const event = (i: number) => ({
    id: `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
    objectionId: OBJ,
    assignmentId: ASSIGNMENT,
    action: "filed",
    occurredAt: AT,
  });

  it("gives a page of 50; the 51st only tells there is more", async () => {
    const rows = Array.from({ length: 51 }, (_, i) => event(i + 1));
    const { port, seen } = over({ trail: rows });
    const read = await port.trail("t", null);
    expect(read).toMatchObject({ status: "read", nextBefore: event(50).id });
    expect(read.status === "read" && read.events).toHaveLength(50);
    expect(seen[0]?.values).toEqual([null]);
    expect(await over({ trail: [event(1)] }).port.trail("t", event(9).id)).toEqual({
      status: "read",
      events: [{ ...event(1), occurredAt: "2026-12-10T09:15:00.123Z" }],
      nextBefore: null,
    });
  });

  it.each([
    ["ZD401", "unauthorized"],
    ["ZD403", "forbidden"],
    ["ZD404", "not_found"],
  ])("%s is %s", async (code, status) => {
    const { port } = over({}, { on: "trail", error: refusal(code) });
    expect(await port.trail("t", null)).toEqual({ status });
  });

  it("throws on more than 51 rows and on an unknown action", async () => {
    const rows = Array.from({ length: 52 }, (_, i) => event(i + 1));
    await expect(over({ trail: rows }).port.trail("t", null)).rejects.toThrow();
    await expect(
      over({ trail: [{ ...event(1), action: "rejected" }] }).port.trail("t", null),
    ).rejects.toThrow();
  });
});

describe("references of the work", () => {
  const WORK_LABEL = "00000000-0000-4000-8000-00000000a001";
  const STUDENT_LABEL = "00000000-0000-4000-8000-00000000a002";
  const labels = { [WORK_LABEL]: DOC, [STUDENT_LABEL]: STUDENT };

  it("reads and files on the work the label names", async () => {
    const { port, seen } = over({ file: [ownRow()] }, undefined, labels);
    await port.readOwn("t", WORK_LABEL);
    await port.file("t", { ...FILE, documentId: WORK_LABEL });
    expect(seen.map(({ values }) => values?.[0])).toEqual([DOC, DOC, DOC]);
  });

  it("the teacher's list carries the labels, never the ids", async () => {
    const { port } = over({ teacher: [teacherRow()] }, undefined, labels);
    const answer = await port.listForTeacher("t", ASSIGNMENT);
    expect(answer).toMatchObject({
      status: "read",
      objections: [{ documentId: WORK_LABEL, studentId: STUDENT_LABEL }],
    });
    expect(JSON.stringify(answer)).not.toContain(DOC);
    expect(JSON.stringify(answer)).not.toContain(STUDENT);
  });
});
