// D-343, D-345 on the dev fake server: a faculty holds no threshold for unknown_input or typed, and a
// rule on pasting does not count unknown_input in either version. All values are invented.
import { describe, expect, it, vi } from "vitest";

import { createState, IDS } from "./index.ts";
import { send, signIn } from "./testing.ts";

const ORIGIN = { origin: "http://127.0.0.1:4010", "sec-fetch-site": "same-origin" };
const WORK = `/api/v1/works/${IDS.document}`;
const LIST = "/api/v1/institution/origin-thresholds-v2";

describe("the thresholds of the dev fake server", () => {
  it.each([
    ["origin-thresholds", "typed"],
    ["origin-thresholds-v2", "typed"],
    ["origin-thresholds-v2", "unknown_input"],
  ])("%s: refuses %s after the role, removes it with 204 and keeps none", async (list, kind) => {
    const path = `/api/v1/institution/${list}`;
    const state = createState();
    const admin = { ...ORIGIN, ...(await signIn(state, "administrator")) };
    const teacher = { ...ORIGIN, ...(await signIn(state, "nastavnik")) };
    const body = { thresholdPercent: 20, strictness: "hard" };
    const put = (headers: Record<string, string>) =>
      send(state, `${path}/${kind}`, { method: "PUT", headers, body });
    expect((await put(admin)).status).toBe(422);
    expect((await put(teacher)).status).toBe(403);
    const removed = await send(state, `${path}/${kind}`, {
      method: "DELETE",
      headers: admin,
    });
    expect(removed.status).toBe(204);
    expect((await send(state, path, { headers: admin })).json).toEqual({ thresholds: [] });
  });

  it("compares pasted text with its own share in both versions", async () => {
    const state = createState();
    const student = { ...ORIGIN, ...(await signIn(state, "student")) };
    await send(state, `${LIST}/pasted_unknown`, {
      method: "PUT",
      headers: { ...ORIGIN, ...(await signIn(state, "administrator")) },
      body: { thresholdPercent: 50, strictness: "hard" },
    });
    await send(state, `${WORK}/origin-changes`, {
      headers: student,
      body: { kind: "unknown_input", characters: 1_000_000 },
    });
    const first = await send(state, `${WORK}/origin-thresholds`, { headers: student });
    const second = await send(state, `${WORK}/origin-thresholds/v2`, { headers: student });
    expect(first.json).toEqual(second.json);
    expect(first.json).toMatchObject({
      comparison: [{ origin: "pasted_unknown", state: "in_line", thresholdPercent: 50 }],
    });
  });

  // R-155: a submitted work keeps the thresholds of its submission, for the student and the teacher.
  it("compares a submitted work with the thresholds of its submission", async () => {
    const state = createState();
    const admin = { ...ORIGIN, ...(await signIn(state, "administrator")) };
    const readers = [
      { ...ORIGIN, ...(await signIn(state, "student")) },
      { ...ORIGIN, ...(await signIn(state, "nastavnik")) },
    ];
    const work = state.works.find((entry) => entry.documentId === IDS.document)!;
    const put = async (thresholdPercent: number, at: string) => {
      vi.setSystemTime(new Date(at));
      const body = { thresholdPercent, strictness: "hard" };
      const path = `${LIST}/pasted_unknown`;
      expect((await send(state, path, { method: "PUT", headers: admin, body })).status).toBe(200);
    };
    const read = async () => {
      const answers = [];
      for (const headers of readers)
        for (const path of ["origin-thresholds", "origin-thresholds/v2"])
          answers.push((await send(state, `${WORK}/${path}`, { headers })).json);
      for (const answer of answers) expect(answer).toEqual(answers[0]);
      return answers[0];
    };
    vi.useFakeTimers({ toFake: ["Date"], now: new Date() });
    try {
      const day = (n: number) => new Date(Date.now() + n * 60_000).toISOString();
      const [set, submitted, changed] = [day(1), day(2), day(3)];
      await put(50, set);
      expect(await read()).toMatchObject({
        comparison: [{ thresholdPercent: 50 }],
        rules: { basis: "current" },
      });
      work.submittedAt = submitted;
      await put(5, changed);
      const answer = await read();
      expect(answer).toMatchObject({
        comparison: [{ thresholdPercent: 50 }],
        rules: {
          basis: "submission",
          changedSince: true,
        },
      });
      // Neither reader gets a time: it could tell whose work it is while the names are hidden.
      expect(JSON.stringify(answer)).not.toMatch(/\d{4}-\d{2}-\d{2}T/);
      work.submittedAt = null;
      expect(await read()).toMatchObject({
        comparison: [{ thresholdPercent: 5 }],
        rules: { basis: "current" },
      });
    } finally {
      vi.useRealTimers();
    }
  });

  // R-122: the course narrows the comparison, and a submitted work keeps the list of its submission.
  it("compares only the kinds of the course, for the student and the teacher", async () => {
    const state = createState();
    const admin = { ...ORIGIN, ...(await signIn(state, "administrator")) };
    const student = { ...ORIGIN, ...(await signIn(state, "student")) };
    const teacher = { ...ORIGIN, ...(await signIn(state, "nastavnik")) };
    const course = `/api/v1/teacher/courses/${IDS.course}/origin-threshold-kinds`;
    const work = state.works.find((entry) => entry.documentId === IDS.document)!;
    for (const kind of ["assistant_inserted", "pasted_unknown"])
      await send(state, `${LIST}/${kind}`, {
        method: "PUT",
        headers: admin,
        body: { thresholdPercent: 50, strictness: "hard" },
      });
    const narrow = (kinds: string[] | null, headers = teacher) =>
      send(state, course, { method: "PUT", headers, body: { kinds } });
    const read = async () => {
      const answers = [];
      for (const headers of [student, teacher])
        answers.push((await send(state, `${WORK}/origin-thresholds/v2`, { headers })).json);
      expect(answers[1]).toEqual(answers[0]);
      const { comparison, rules } = answers[0] as {
        comparison: { origin: string }[];
        rules: object;
      };
      return { origins: comparison.map((entry) => entry.origin), rules };
    };
    const both = ["assistant_inserted", "pasted_unknown"];
    expect((await send(state, course, { headers: teacher })).json).toEqual({
      courseId: IDS.course,
      kinds: null,
    });
    expect((await narrow([], student)).status).toBe(404);
    expect((await read()).origins).toEqual(both);
    expect((await narrow(["pasted_unknown", "imported_file"])).json).toEqual({
      courseId: IDS.course,
      kinds: ["imported_file", "pasted_unknown"],
    });
    expect((await read()).origins).toEqual(["pasted_unknown"]);
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 60_000 });
    try {
      work.submittedAt = new Date().toISOString();
      vi.setSystemTime(Date.now() + 60_000);
      const kept = { origins: ["pasted_unknown"], rules: { basis: "submission" } };
      // A kind without a threshold changes nothing that is compared.
      await narrow(["pasted_unknown"]);
      expect(await read()).toEqual({ ...kept, rules: { ...kept.rules, changedSince: false } });
      await narrow([]);
      expect(await read()).toEqual({ ...kept, rules: { ...kept.rules, changedSince: true } });
      work.submittedAt = null;
      expect(await read()).toEqual({ origins: [], rules: { basis: "current" } });
      await narrow(null);
      expect((await read()).origins).toEqual(both);
    } finally {
      vi.useRealTimers();
    }
  });
});
