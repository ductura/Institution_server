// SRV-ED-ZAPISNIK-POTVRDA on the dev fake server, as
// collaboration.answer_consultation_record: only the owning student answers a
// record, once; the teacher and a record the student wrote herself (as before
// SRV-MENTOR-1) read as missing; both sides then read the same answer. Every
// value is invented.
import { describe, expect, it } from "vitest";

import { createState, IDS } from "./index.ts";
import { send, signIn } from "./testing.ts";

const ORIGIN = { origin: "http://127.0.0.1:4010", "sec-fetch-site": "same-origin" };
const RECORDS = `/api/v1/works/${IDS.document}/consultation-records`;

describe("consultation record confirmation", () => {
  it("lets only the owning student answer a record of the teacher, once", async () => {
    const state = createState();
    const student = { ...(await signIn(state, "student")), ...ORIGIN };
    const teacher = { ...(await signIn(state, "nastavnik")), ...ORIGIN };
    // A record names a revision of the work; the fake starts with none committed.
    state.works.find((w) => w.documentId === IDS.document)!.revision = 1;
    const created = await send(state, RECORDS, {
      method: "POST",
      headers: teacher,
      body: { heldOn: "2026-11-18", revision: 1, topic: "Izmišljena tema", agreement: "" },
    });
    expect(created.status).toBe(201);
    const id = (created.json as { id: string }).id;
    const answer = (headers: typeof student, body: object) =>
      send(state, `${RECORDS}/${id}/confirmation`, { method: "POST", headers, body });

    expect((await answer(teacher, { state: "confirmed" })).status).toBe(404);
    expect((await answer(student, { state: "objected" })).status).toBe(422);
    const objected = await answer(student, { state: "objected", objection: "Ne slažem se." });
    expect(objected.status).toBe(201);
    expect((await answer(student, { state: "confirmed" })).status).toBe(409);
    for (const headers of [student, teacher]) {
      const list = await send(state, RECORDS, { headers });
      expect((list.json as { records: { confirmation: unknown }[] }).records[0]).toMatchObject({
        confirmation: { state: "objected", objection: "Ne slažem se." },
      });
      expect(JSON.stringify(list.json)).not.toContain("authorId");
    }
  });

  it("refuses an answer to a record the student wrote herself", async () => {
    const state = createState();
    const student = { ...(await signIn(state, "student")), ...ORIGIN };
    const own = state.works.find((w) => w.documentId === IDS.document)!.studentId;
    state.consultations.push({
      id: "000000c0-0000-4000-8000-000000000009",
      documentId: IDS.document,
      authorId: own,
      heldOn: "2026-11-10",
      revision: 1,
      topic: "Vlastita bilješka",
      agreement: "",
      additions: [],
      heldAt: null,
      confirmation: null,
    });
    const response = await send(
      state,
      `${RECORDS}/000000c0-0000-4000-8000-000000000009/confirmation`,
      { method: "POST", headers: student, body: { state: "confirmed" } },
    );
    expect(response.status).toBe(404);
    expect(state.consultations[0]?.confirmation).toBeNull();
  });

  it("keeps the kind and the deadline of a task, null when none, and refuses a deadline out of range", async () => {
    const state = createState();
    const teacher = { ...(await signIn(state, "nastavnik")), ...ORIGIN };
    state.works.find((w) => w.documentId === IDS.document)!.revision = 1;
    const created = await send(state, RECORDS, {
      method: "POST",
      headers: teacher,
      body: { heldOn: "2026-11-18", revision: 1, topic: "Izmišljena tema", agreement: "" },
    });
    const tasks = `${RECORDS}/${(created.json as { id: string }).id}/tasks`;
    const add = (body: object) => send(state, tasks, { method: "POST", headers: teacher, body });

    expect((await add({ text: "Izmišljeni zadatak." })).json).toMatchObject({
      kind: null,
      dueOn: null,
    });
    const typed = await add({ text: "Izmišljeni rok.", kind: "student_task", dueOn: "2026-12-01" });
    expect(typed.status).toBe(201);
    expect(typed.json).toMatchObject({ kind: "student_task", dueOn: "2026-12-01" });
    expect((await add({ text: "Prerano.", dueOn: "2026-11-17" })).status).toBe(422);
    expect((await add({ text: "Prekasno.", dueOn: "2031-11-19" })).status).toBe(422);
    const listed = await send(state, `/api/v1/works/${IDS.document}/consultation-tasks`, {
      headers: teacher,
    });
    expect(
      (listed.json as { tasks: { kind: string | null; dueOn: string | null }[] }).tasks.map((t) => [
        t.kind,
        t.dueOn,
      ]),
    ).toEqual([
      [null, null],
      ["student_task", "2026-12-01"],
    ]);
  });
});
