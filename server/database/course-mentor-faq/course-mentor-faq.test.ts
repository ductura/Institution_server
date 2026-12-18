// IDE-F4-SRV-MENTOR-ZBIRKA: the mentor FAQ adapter asks the write or read function, reads a written
// entry back in the same transaction, maps the database's refusals to outcomes, keeps the student's
// read without author and time of writing, refuses malformed ids before the database, and throws on
// anything the database does not promise. All values are invented.
import { describe, expect, it } from "vitest";

import type { WithActor } from "../index.ts";

import { COURSE_MENTOR_FAQ_MAX, createCourseMentorFaqPort } from "./index.ts";

const TOKEN = "izmisljeni-token";
const COURSE = "00000000-0000-4000-8000-0000000c0001";
const AUTHOR = "00000000-0000-4000-8000-000000000101";
const AT = new Date("2026-12-01T08:00:00.123Z");
const DRAFT = { question: "Smijem li citirati predavanja?", answer: "Da, kao neobjavljeni izvor." };

const idOf = (i: number) => `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`;
const rowOf = (i: number, over: Record<string, unknown> = {}) => ({
  id: idOf(i),
  question: `Izmišljeno pitanje ${i}?`,
  answer: "Izmišljeni odgovor.",
  authorId: AUTHOR,
  createdAt: AT,
  updatedAt: null,
  ...over,
});
const ENTRY = (i: number, over: Record<string, unknown> = {}) => ({
  faqId: idOf(i),
  question: `Izmišljeno pitanje ${i}?`,
  answer: "Izmišljeni odgovor.",
  authorId: AUTHOR,
  createdAt: "2026-12-01T08:00:00.123Z",
  updatedAt: null,
  ...over,
});

type Kind = "post" | "update" | "remove" | "teacher" | "student";
const kindOf = (text: string): Kind =>
  text.includes("post_course_mentor_faq")
    ? "post"
    : text.includes("update_course_mentor_faq")
      ? "update"
      : text.includes("remove_course_mentor_faq")
        ? "remove"
        : text.includes("teacher_course_mentor_faq")
          ? "teacher"
          : "student";

type Answers = Partial<Record<Kind, unknown[]>> & { fail?: { on: Kind; error: unknown } };

function over(answers: Answers = {}) {
  const seen: { token: string; kind: Kind; values: readonly unknown[] | undefined }[] = [];
  const withActor = (async (token: string, run: (tx: unknown) => unknown) =>
    run({
      async query(text: string, values?: readonly unknown[]) {
        const kind = kindOf(text);
        seen.push({ token, kind, values });
        if (answers.fail?.on === kind) throw answers.fail.error;
        const fallback =
          kind === "post"
            ? [{ id: idOf(1) }]
            : kind === "update" || kind === "remove"
              ? [{}]
              : [rowOf(1)];
        const rows = answers[kind] ?? fallback;
        return { rows, rowCount: rows.length };
      },
    })) as unknown as WithActor;
  return { port: createCourseMentorFaqPort(withActor), seen };
}

const coded = (code: string) => Object.assign(new Error("refused"), { code });

describe("reads", () => {
  it("gives the teaching team every entry with author and times, oldest first as the database orders", async () => {
    const { port, seen } = over({
      teacher: [rowOf(1), rowOf(2, { updatedAt: "2026-12-02T09:00:00Z" })],
    });
    expect(await port.readAsTeacher(TOKEN, COURSE)).toEqual({
      status: "read",
      list: {
        courseId: COURSE,
        entries: [ENTRY(1), ENTRY(2, { updatedAt: "2026-12-02T09:00:00.000Z" })],
      },
    });
    expect(seen).toEqual([{ token: TOKEN, kind: "teacher", values: [COURSE] }]);
  });

  it("gives a student the entries without author and time of writing", async () => {
    const { port, seen } = over({
      student: [{ id: idOf(3), question: "P?", answer: "O.", updatedAt: null }],
    });
    expect(await port.readAsStudent(TOKEN, COURSE)).toEqual({
      status: "read",
      list: {
        courseId: COURSE,
        entries: [{ faqId: idOf(3), question: "P?", answer: "O.", updatedAt: null }],
      },
    });
    expect(seen.map((s) => s.kind)).toEqual(["student"]);
  });

  it("reads an empty list", async () => {
    expect(await over({ teacher: [] }).port.readAsTeacher(TOKEN, COURSE)).toEqual({
      status: "read",
      list: { courseId: COURSE, entries: [] },
    });
  });

  it("refuses a malformed or upper-case course id before the database", async () => {
    for (const id of ["nije-uuid", COURSE.toUpperCase(), ""]) {
      const { port, seen } = over();
      expect(await port.readAsTeacher(TOKEN, id)).toEqual({ status: "not_found" });
      expect(await port.readAsStudent(TOKEN, id)).toEqual({ status: "not_found" });
      expect(seen).toEqual([]);
    }
  });

  it("throws on more than the bound of entries or a row the database does not promise", async () => {
    const many = Array.from({ length: COURSE_MENTOR_FAQ_MAX + 1 }, (_, i) => rowOf(i + 1));
    await expect(over({ teacher: many }).port.readAsTeacher(TOKEN, COURSE)).rejects.toThrow();
    for (const bad of [
      rowOf(1, { id: "x" }),
      rowOf(1, { question: "" }),
      rowOf(1, { answer: 7 }),
      rowOf(1, { authorId: null }),
      rowOf(1, { createdAt: "nije datum" }),
      rowOf(1, { updatedAt: "nije datum" }),
    ]) {
      await expect(over({ teacher: [bad] }).port.readAsTeacher(TOKEN, COURSE)).rejects.toThrow();
    }
  });
});

describe("writes", () => {
  it("posts and reads the new entry back in the same transaction", async () => {
    const { port, seen } = over({ post: [{ id: idOf(2) }], teacher: [rowOf(1), rowOf(2)] });
    expect(await port.post(TOKEN, COURSE, DRAFT)).toEqual({ status: "written", entry: ENTRY(2) });
    expect(seen).toEqual([
      { token: TOKEN, kind: "post", values: [COURSE, DRAFT.question, DRAFT.answer] },
      { token: TOKEN, kind: "teacher", values: [COURSE] },
    ]);
  });

  it("updates and reads the changed entry back", async () => {
    const changed = rowOf(4, { question: DRAFT.question, answer: DRAFT.answer, updatedAt: AT });
    const { port, seen } = over({ teacher: [changed] });
    expect(await port.update(TOKEN, COURSE, idOf(4), DRAFT)).toEqual({
      status: "written",
      entry: ENTRY(4, {
        question: DRAFT.question,
        answer: DRAFT.answer,
        updatedAt: "2026-12-01T08:00:00.123Z",
      }),
    });
    expect(seen.map((s) => [s.kind, s.values])).toEqual([
      ["update", [COURSE, idOf(4), DRAFT.question, DRAFT.answer]],
      ["teacher", [COURSE]],
    ]);
  });

  it("removes an entry", async () => {
    const { port, seen } = over();
    expect(await port.remove(TOKEN, COURSE, idOf(5))).toEqual({ status: "removed" });
    expect(seen.map((s) => [s.kind, s.values])).toEqual([["remove", [COURSE, idOf(5)]]]);
  });

  it("refuses a malformed course or entry id before the database", async () => {
    const { port, seen } = over();
    expect(await port.post(TOKEN, "x", DRAFT)).toEqual({ status: "not_found" });
    expect(await port.update(TOKEN, COURSE, "x", DRAFT)).toEqual({ status: "not_found" });
    expect(await port.remove(TOKEN, COURSE, COURSE.toUpperCase())).toEqual({
      status: "not_found",
    });
    expect(seen).toEqual([]);
  });

  it("throws when the written entry is not read back or the new id is not one", async () => {
    await expect(
      over({ post: [{ id: idOf(9) }] }).port.post(TOKEN, COURSE, DRAFT),
    ).rejects.toThrow();
    await expect(over({ post: [{ id: "x" }] }).port.post(TOKEN, COURSE, DRAFT)).rejects.toThrow();
    await expect(over({ post: [] }).port.post(TOKEN, COURSE, DRAFT)).rejects.toThrow();
    await expect(
      over({ teacher: [] }).port.update(TOKEN, COURSE, idOf(1), DRAFT),
    ).rejects.toThrow();
  });
});

describe("refusals", () => {
  const CASES = [
    ["ZD401", "unauthorized"],
    ["ZD403", "forbidden"],
    ["ZD404", "not_found"],
    ["ZD422", "invalid_input"],
  ] as const;

  it.each(CASES)("maps %s to %s on every call", async (code, status) => {
    const port = (on: Kind) => over({ fail: { on, error: coded(code) } }).port;
    expect(await port("teacher").readAsTeacher(TOKEN, COURSE)).toEqual({ status });
    expect(await port("student").readAsStudent(TOKEN, COURSE)).toEqual({ status });
    expect(await port("post").post(TOKEN, COURSE, DRAFT)).toEqual({ status });
    expect(await port("update").update(TOKEN, COURSE, idOf(1), DRAFT)).toEqual({ status });
    expect(await port("remove").remove(TOKEN, COURSE, idOf(1))).toEqual({ status });
  });

  it("refuses a NUL or a lone surrogate in a write as invalid input, but throws it on a read", async () => {
    for (const code of ["22P05", "22P02"]) {
      expect(
        await over({ fail: { on: "post", error: coded(code) } }).port.post(TOKEN, COURSE, DRAFT),
      ).toEqual({
        status: "invalid_input",
      });
      await expect(
        over({ fail: { on: "teacher", error: coded(code) } }).port.readAsTeacher(TOKEN, COURSE),
      ).rejects.toThrow();
    }
  });

  it("throws any other error", async () => {
    const error = coded("57014");
    await expect(
      over({ fail: { on: "remove", error } }).port.remove(TOKEN, COURSE, idOf(1)),
    ).rejects.toBe(error);
  });
});
