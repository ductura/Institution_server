// SRV-ED-1 on the dev fake server: the use counts of a teacher's comment bank and the revision plans
// of a work with their steps are kept in the fake's state, so each shows in the next read. All
// texts are invented.
import { describe, expect, it } from "vitest";

import { createState, IDS } from "./index.ts";
import { contractProblems, send, signIn } from "./testing.ts";

const ORIGIN = { origin: "http://localhost:3000" };
const BANK = "/api/v1/teacher/comment-bank";
const PLANS = `/api/v1/works/${IDS.document}/revision-plans`;

const SHARED = { prefer: "include-shared-entries" };
type Usage = { entries: { id: string; useCount: number; lastUsedAt: string | null }[] };
type Plan = { id: string; items: { id: string; steps: { seq: number; state: string }[] }[] };

describe("teacher editor state on the dev fake server", () => {
  it("counts uses, the most used first, and a never used entry has 0 and null", async () => {
    const state = createState();
    const teacher = await signIn(state, "nastavnik");
    const write = { ...teacher, ...ORIGIN };
    const add = async (text: string) =>
      (
        (await send(state, BANK, { method: "POST", headers: write, body: { text, kind: "sugg" } }))
          .json as { id: string }
      ).id;
    const first = await add("Izmišljeno: dopunite uvod.");
    const second = await add("Izmišljeno: navedite izvor.");

    const unused = await send(state, `${BANK}-usage`, { headers: teacher });
    expect(contractProblems("teacher.comment-bank-usage.get", unused)).toEqual([]);
    expect((unused.json as Usage).entries).toEqual([
      { id: first, useCount: 0, lastUsedAt: null },
      { id: second, useCount: 0, lastUsedAt: null },
    ]);

    const used = await send(state, `${BANK}/${second}/uses`, { method: "POST", headers: write });
    expect(used.status).toBe(200);
    expect(contractProblems("teacher.comment-bank-use.post", used)).toEqual([]);
    expect(used.json).toMatchObject({ id: second, useCount: 1 });

    const listed = await send(state, `${BANK}-usage`, { headers: teacher });
    expect((listed.json as Usage).entries.map((e) => [e.id, e.useCount])).toEqual([
      [second, 1],
      [first, 0],
    ]);

    const unknown = `${BANK}/c1700000-0000-4000-8000-0000000000ff/uses`;
    expect((await send(state, unknown, { method: "POST", headers: write })).status).toBe(404);
  });

  it("shares a bank entry with the co-teachers of one course, and keeps each person's own count", async () => {
    const state = createState();
    const owner = { ...(await signIn(state, "nastavnik")), ...ORIGIN };
    const other = { ...(await signIn(state, "nastavnik-2")), ...ORIGIN };
    const entry = { text: "Izmišljeno: navedite izvor.", kind: "sugg" };
    const add = (body: object) =>
      send(state, BANK, { method: "POST", headers: owner, body: { ...entry, ...body } });
    const bankOf = async (headers: Record<string, string>) => {
      const answer = await send(state, BANK, { headers: { ...headers, ...SHARED } });
      expect(contractProblems("teacher.comment-bank.get", answer)).toEqual([]);
      return (
        answer.json as { entries: { id: string; mine: boolean; sharedCourseId: string | null }[] }
      ).entries.map((e) => [e.id, e.mine, e.sharedCourseId]);
    };
    const priv = ((await add({})).json as { id: string }).id;
    const shared = ((await add({ sharedCourseId: IDS.course })).json as { id: string }).id;
    const put = (headers: Record<string, string>, body: object) =>
      send(state, `${BANK}/${shared}`, { method: "PUT", headers, body: { ...entry, ...body } });

    expect(await bankOf(owner)).toEqual([
      [priv, true, null],
      [shared, true, IDS.course],
    ]);
    expect(await bankOf(other)).toEqual([[shared, false, IDS.course]]);
    // Without the preference the answer keeps its first shape and holds only the caller's own.
    const plain = async (headers: Record<string, string>) =>
      ((await send(state, BANK, { headers })).json as { entries: object[] }).entries;
    expect(await plain(other)).toEqual([]);
    expect((await plain(owner)).map((e) => Object.keys(e).sort())).toEqual(
      [priv, shared].map(() => ["category", "createdAt", "id", "kind", "label", "text"]),
    );
    const counted = async (headers: Record<string, string>) =>
      (
        (await send(state, `${BANK}-usage`, { headers })).json as { entries: { id: string }[] }
      ).entries.map((e) => e.id);
    expect(await counted(other)).toEqual([]);
    expect(await counted({ ...other, ...SHARED })).toEqual([shared]);
    expect((await put(other, {})).status).toBe(404);
    expect(
      (await send(state, `${BANK}/${shared}`, { method: "DELETE", headers: other })).status,
    ).toBe(404);

    const use = async (headers: Record<string, string>, id: string) =>
      send(state, `${BANK}/${id}/uses`, { method: "POST", headers });
    expect((await use(other, shared)).json).toMatchObject({ useCount: 1 });
    expect((await use(other, shared)).json).toMatchObject({ useCount: 2 });
    expect((await use(owner, shared)).json).toMatchObject({ useCount: 1 });
    expect((await use(other, priv)).status).toBe(404);

    expect((await put(owner, {})).status).toBe(204);
    expect(await bankOf(other)).toEqual([[shared, false, IDS.course]]);
    expect((await put(owner, { sharedCourseId: null })).status).toBe(204);
    expect(await bankOf(other)).toEqual([]);
    expect((await use(other, shared)).status).toBe(404);

    const unknown = "c1700000-0000-4000-8000-0000000000ff";
    for (const answer of [
      await put(owner, { sharedCourseId: unknown }),
      await add({ sharedCourseId: unknown }),
    ]) {
      expect(answer.status).toBe(422);
      expect(answer.json).toMatchObject({
        code: "invalid_input",
        reason: "course_not_taught",
        reasonKey: "errors.courseNotTaught",
      });
    }
  });

  it("follows a plan item from response to decision to response, and refuses another order", async () => {
    const state = createState();
    const student = await signIn(state, "student");
    const teacher = await signIn(state, "nastavnik");
    const studentWrite = { ...student, ...ORIGIN };
    const teacherWrite = { ...teacher, ...ORIGIN };
    const read = async () =>
      ((await send(state, PLANS, { headers: student })).json as { plans: Plan[] }).plans;
    expect(await read()).toEqual([]);

    const body = { revision: 1, items: [{ text: "Izmišljeno: dopunite uvod primjerom." }] };
    // A revision the work has not reached is 422 (the fake's work is at revision 0), a student 404.
    expect((await send(state, PLANS, { method: "POST", headers: teacherWrite, body })).status).toBe(
      422,
    );
    expect((await send(state, PLANS, { method: "POST", headers: studentWrite, body })).status).toBe(
      404,
    );
    state.works[0]!.revision = 1;
    const created = await send(state, PLANS, {
      method: "POST",
      headers: teacherWrite,
      body,
    });
    expect(created.status).toBe(201);
    expect(contractProblems("work.revision-plans.post", created)).toEqual([]);
    const plan = created.json as Plan;
    const steps = `${PLANS}/${plan.id}/items/${plan.items[0]!.id}/steps`;
    const step = (headers: Record<string, string>, body: object) =>
      send(state, steps, { method: "POST", headers, body });

    // A decision before any response, and a response by the teacher, are not the caller's turn.
    expect((await step(teacherWrite, { kind: "decision", state: "accepted" })).status).toBe(409);
    expect((await step(teacherWrite, { kind: "response", state: "kept" })).status).toBe(404);
    const response = await step(studentWrite, { kind: "response", state: "revised" });
    expect(response.status).toBe(201);
    expect(contractProblems("work.revision-plan-steps.post", response)).toEqual([]);
    expect((await step(teacherWrite, { kind: "decision", state: "returned" })).status).toBe(422);
    expect(
      (
        await step(teacherWrite, {
          kind: "decision",
          state: "returned",
          text: "Izmišljeno: primjer nije povezan s pitanjem.",
        })
      ).status,
    ).toBe(201);
    // ARH-S9b: the response sent again with its key is the first one, not a new one after the return.
    const keyed = {
      kind: "response",
      state: "kept",
      requestKey: "0f0f0f0f-0000-4000-8000-0000000000ab",
    };
    const kept = await step(studentWrite, keyed);
    expect(kept).toMatchObject({ status: 201, json: { seq: 3 } });
    expect((await step(teacherWrite, { kind: "decision", state: "accepted" })).status).toBe(201);
    expect(await step(studentWrite, keyed)).toMatchObject({ status: 201, json: kept.json });
    expect((await step(studentWrite, { ...keyed, state: "revised" })).status).toBe(409);
    expect((await step(studentWrite, { kind: "response", state: "revised" })).status).toBe(409);

    const listed = await send(state, PLANS, { headers: student });
    expect(contractProblems("work.revision-plans.get", listed)).toEqual([]);
    expect(
      (listed.json as { plans: Plan[] }).plans[0]!.items[0]!.steps.map((s) => [s.seq, s.state]),
    ).toEqual([
      [1, "revised"],
      [2, "returned"],
      [3, "kept"],
      [4, "accepted"],
    ]);
  });
});
