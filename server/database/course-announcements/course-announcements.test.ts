// NF-N-OBJAVA-SRV: the announcements adapter asks the post or read function, reads the created row
// back in the same transaction, maps the database's refusals to outcomes, pages by 50 with the 51st
// row only telling there is more, and throws on anything the database does not promise. All values
// are invented.
import { describe, expect, it } from "vitest";

import type { WithActor } from "../index.ts";

import { createCourseAnnouncementsPort } from "./index.ts";

const COURSE = "00000000-0000-4000-8000-0000000c0001";
const GROUP = "00000000-0000-4000-8000-0000000d0001";
const AUTHOR = "00000000-0000-4000-8000-000000000101";
const AT = new Date("2026-12-01T08:00:00.123Z");

const KEY = "0f0f0f0f-0000-4000-8000-0000000000ab";

const idOf = (i: number) => `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`;
const rowOf = (i: number, over: Record<string, unknown> = {}) => ({
  id: idOf(i),
  groupId: null,
  title: `Obavijest ${i}`,
  body: "Izmišljeni tekst obavijesti.",
  authorId: AUTHOR,
  correctsId: null,
  createdAt: AT,
  ...over,
});
const ANNOUNCEMENT = (i: number, over: Record<string, unknown> = {}) => ({
  announcementId: idOf(i),
  groupId: null,
  title: `Obavijest ${i}`,
  body: "Izmišljeni tekst obavijesti.",
  authorId: AUTHOR,
  correctsId: null,
  createdAt: "2026-12-01T08:00:00.123Z",
  ...over,
});

type Answers = {
  post?: unknown[];
  teacher?: unknown[];
  student?: unknown[];
  fail?: { on: "post" | "teacher" | "student"; error: unknown };
};
const kindOf = (text: string) =>
  text.includes("post_course_announcement")
    ? "post"
    : text.includes("teacher_course_announcements")
      ? "teacher"
      : "student";

function over(answers: Answers = {}) {
  const seen: { token: string; kind: string; values: readonly unknown[] | undefined }[] = [];
  const withActor = (async (token: string, run: (tx: unknown) => unknown) =>
    run({
      async query(text: string, values?: readonly unknown[]) {
        const kind = kindOf(text);
        seen.push({ token, kind, values });
        if (answers.fail?.on === kind) throw answers.fail.error;
        const rows =
          kind === "post"
            ? (answers.post ?? [{ id: idOf(1) }])
            : kind === "teacher"
              ? (answers.teacher ?? [rowOf(1)])
              : (answers.student ?? [rowOf(1)]);
        return { rows, rowCount: rows.length };
      },
    })) as unknown as WithActor;
  return { port: createCourseAnnouncementsPort(withActor), seen };
}

const refusal = (code: string) => Object.assign(new Error("odbijeno"), { code });
const DRAFT = { title: "Promjena termina", body: "Novi termin.", groupId: null, correctsId: null };

describe("post", () => {
  it("writes, then reads the created row back in the same transaction", async () => {
    const { port, seen } = over({ teacher: [rowOf(2), rowOf(1)], post: [{ id: idOf(1) }] });
    expect(await port.post("t", COURSE, DRAFT)).toEqual({
      status: "created",
      announcement: ANNOUNCEMENT(1),
    });
    expect(seen.map((s) => [s.token, s.kind])).toEqual([
      ["t", "post"],
      ["t", "teacher"],
    ]);
    expect(seen[0]?.values).toEqual([COURSE, null, "Promjena termina", "Novi termin.", null]);
    expect(seen[1]?.values).toEqual([COURSE, null]);
  });

  it("passes a group and a correction through", async () => {
    const { port, seen } = over();
    await port.post("t", COURSE, { ...DRAFT, groupId: GROUP, correctsId: idOf(7) });
    expect(seen[0]?.values?.[1]).toBe(GROUP);
    expect(seen[0]?.values?.[4]).toBe(idOf(7));
  });

  it.each([
    ["ZD401", "unauthorized"],
    ["ZD403", "forbidden"],
    ["ZD404", "not_found"],
    ["ZD422", "invalid_input"],
    // The request key with other content (ARH-S9b); the route declares no 409.
    ["ZD409", "invalid_input"],
    ["22P05", "invalid_input"],
    ["22P02", "invalid_input"],
  ])("maps %s to %s and reads nothing back", async (code, status) => {
    const { port, seen } = over({ fail: { on: "post", error: refusal(code) } });
    expect(await port.post("t", COURSE, DRAFT)).toEqual({ status });
    expect(seen.map((s) => s.kind)).toEqual(["post"]);
  });

  it("a malformed course or group is not_found, a malformed correction invalid_input, no query", async () => {
    const { port, seen } = over();
    expect(await port.post("t", "nije-uuid", DRAFT)).toEqual({ status: "not_found" });
    expect(await port.post("t", COURSE, { ...DRAFT, groupId: "x" })).toEqual({
      status: "not_found",
    });
    expect(await port.post("t", COURSE, { ...DRAFT, correctsId: "x" })).toEqual({
      status: "invalid_input",
    });
    expect(seen).toEqual([]);
  });

  it("throws on an answer the database does not promise", async () => {
    await expect(over({ post: [] }).port.post("t", COURSE, DRAFT)).rejects.toThrow();
    await expect(over({ post: [{ id: "x" }] }).port.post("t", COURSE, DRAFT)).rejects.toThrow();
    await expect(
      over({ post: [{ id: idOf(9) }], teacher: [rowOf(1)] }).port.post("t", COURSE, DRAFT),
    ).rejects.toThrow();
    await expect(
      over({ fail: { on: "post", error: refusal("XX000") } }).port.post("t", COURSE, DRAFT),
    ).rejects.toThrow("odbijeno");
  });
});

describe("reads", () => {
  it("each side calls its own function and shapes the page", async () => {
    const t = over({ teacher: [rowOf(2, { groupId: GROUP, correctsId: idOf(1) }), rowOf(1)] });
    expect(await t.port.readAsTeacher("t", COURSE, null)).toEqual({
      status: "read",
      page: {
        courseId: COURSE,
        announcements: [ANNOUNCEMENT(2, { groupId: GROUP, correctsId: idOf(1) }), ANNOUNCEMENT(1)],
        nextBefore: null,
      },
    });
    expect(t.seen.map((s) => [s.kind, s.values])).toEqual([["teacher", [COURSE, null]]]);
    const s = over();
    await s.port.readAsStudent("t", COURSE, idOf(5));
    expect(s.seen.map((x) => [x.kind, x.values])).toEqual([["student", [COURSE, idOf(5)]]]);
  });

  it("51 rows are a page of 50 and nextBefore is the id of the 50th", async () => {
    const rows = Array.from({ length: 51 }, (_, i) => rowOf(100 - i));
    const answer = await over({ student: rows }).port.readAsStudent("t", COURSE, null);
    if (answer.status !== "read") throw new Error("not read");
    expect(answer.page.announcements).toHaveLength(50);
    expect(answer.page.nextBefore).toBe(idOf(51));
  });

  it("exactly 50 rows have no next page; an empty page is empty", async () => {
    const rows = Array.from({ length: 50 }, (_, i) => rowOf(100 - i));
    const full = await over({ teacher: rows }).port.readAsTeacher("t", COURSE, null);
    expect(full).toMatchObject({ status: "read", page: { nextBefore: null } });
    expect(await over({ teacher: [] }).port.readAsTeacher("t", COURSE, null)).toEqual({
      status: "read",
      page: { courseId: COURSE, announcements: [], nextBefore: null },
    });
  });

  it("a created_at given as text is read as an instant", async () => {
    const answer = await over({
      student: [rowOf(1, { createdAt: "2026-12-01T09:00:00.000+01:00" })],
    }).port.readAsStudent("t", COURSE, null);
    expect(answer).toMatchObject({
      page: { announcements: [{ createdAt: "2026-12-01T08:00:00.000Z" }] },
    });
  });

  it.each([
    ["ZD401", "unauthorized"],
    ["ZD403", "forbidden"],
    ["ZD404", "not_found"],
    ["ZD422", "invalid_input"],
  ])("maps %s to %s", async (code, status) => {
    const { port } = over({ fail: { on: "teacher", error: refusal(code) } });
    expect(await port.readAsTeacher("t", COURSE, null)).toEqual({ status });
  });

  it("an escaped-text code is no refusal of a read", async () => {
    const { port } = over({ fail: { on: "student", error: refusal("22P02") } });
    await expect(port.readAsStudent("t", COURSE, null)).rejects.toThrow();
  });

  it("a malformed course or cursor is not_found without a query", async () => {
    const { port, seen } = over();
    expect(await port.readAsTeacher("t", "x", null)).toEqual({ status: "not_found" });
    expect(await port.readAsStudent("t", COURSE, "x")).toEqual({ status: "not_found" });
    expect(seen).toEqual([]);
  });

  it("throws on a row or page the database does not promise", async () => {
    const bad = [
      rowOf(1, { id: "x" }),
      rowOf(1, { title: 5 }),
      rowOf(1, { authorId: null }),
      rowOf(1, { createdAt: "ne-datum" }),
      rowOf(1, { groupId: "x" }),
    ];
    for (const row of bad)
      await expect(
        over({ teacher: [row] }).port.readAsTeacher("t", COURSE, null),
      ).rejects.toThrow();
    const many = Array.from({ length: 52 }, (_, i) => rowOf(i + 1));
    await expect(over({ student: many }).port.readAsStudent("t", COURSE, null)).rejects.toThrow();
  });
});

describe("post with a request key (ARH-S9b)", () => {
  // The teacher's pages from the newest row down to row 1, by the function's own cursor.
  function paged(newest: number, id: string) {
    const seen: { text: string; values: readonly unknown[] | undefined }[] = [];
    const withActor = (async (_token: string, run: (tx: unknown) => unknown) =>
      run({
        async query(text: string, values?: readonly unknown[]) {
          seen.push({ text, values });
          if (kindOf(text) === "post") return { rows: [{ id }], rowCount: 1 };
          const before = values?.[1];
          const from = before === null ? newest : Number(String(before).slice(-12)) - 1;
          const rows = Array.from({ length: Math.min(from, 51) }, (_, i) => rowOf(from - i));
          return { rows, rowCount: rows.length };
        },
      })) as unknown as WithActor;
    return { port: createCourseAnnouncementsPort(withActor), seen };
  }

  it("asks the function with the key, the key after the course", async () => {
    const { port, seen } = paged(1, idOf(1));
    expect(await port.post("t", COURSE, { ...DRAFT, requestKey: KEY })).toEqual({
      status: "created",
      announcement: ANNOUNCEMENT(1),
    });
    expect(seen[0]?.text).toContain("institution.post_course_announcement_with_key(");
    expect(seen[0]?.values).toEqual([COURSE, KEY, null, DRAFT.title, DRAFT.body, null]);
  });

  it("pages back to the announcement of a repeated request", async () => {
    const { port, seen } = paged(120, idOf(3));
    expect(await port.post("t", COURSE, { ...DRAFT, requestKey: KEY })).toEqual({
      status: "created",
      announcement: ANNOUNCEMENT(3),
    });
    expect(seen.slice(1).map((s) => s.values?.[1])).toEqual([null, idOf(71), idOf(21)]);
  });

  it("throws when it is on no page, and without a key reads only the first page", async () => {
    await expect(
      paged(60, idOf(900)).port.post("t", COURSE, { ...DRAFT, requestKey: KEY }),
    ).rejects.toThrow();
    const { port, seen } = paged(120, idOf(3));
    await expect(port.post("t", COURSE, DRAFT)).rejects.toThrow();
    expect(seen).toHaveLength(2);
    expect(seen[0]?.text).not.toContain("with_key");
  });
});
