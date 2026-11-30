// FUN-RUBRIKA-KOPIJA-SRV on the dev fake server: a copy of an assignment carries the latest
// rubric of the source as version 1 of its own (as institution.copy_assignment does since
// 20261221120000); without a rubric on the source the copy has none; the source's rubric is
// not changed, a later change of it does not reach the copy, and a replay adds no second rubric.
import { describe, expect, it } from "vitest";

import { createState, IDS } from "./index.ts";
import { send, signIn } from "./testing.ts";

const ORIGIN = { origin: "http://127.0.0.1:4010", "sec-fetch-site": "same-origin" };
const KEY = "00000000-0000-4000-8000-000000190402";
const level = (label: string) => ({ label, descriptor: "Izmišljeni opis." });
const criteria = [
  {
    id: "topic",
    title: "Izmišljena tema",
    levels: [level("Nisko"), level("Srednje"), level("Visoko")],
  },
];
const rubricPath = (id: string) => `/api/v1/teacher/assignments/${id}/rubric`;

describe("assignment copy with a rubric", () => {
  it("carries the latest rubric as version 1, leaves the source alone and adds nothing on a replay", async () => {
    const state = createState();
    const teacher = { ...(await signIn(state, "nastavnik")), ...ORIGIN };
    const put = (expectedVersion: number, next: typeof criteria) =>
      send(state, rubricPath(IDS.assignment), {
        method: "PUT",
        headers: teacher,
        body: { expectedVersion, criteria: next },
      });
    const copy = (requestKey: string) =>
      send(state, `/api/v1/teacher/assignments/${IDS.assignment}/copy`, {
        method: "POST",
        headers: teacher,
        body: { requestKey, courseId: IDS.emptyCourse },
      });
    const read = async (id: string) =>
      (await send(state, rubricPath(id), { headers: teacher })).json;

    // Without a rubric on the source the copy has none either.
    const bare = await copy("00000000-0000-4000-8000-000000190403");
    expect(bare.status).toBe(201);
    expect(await read((bare.json as { id: string }).id)).toEqual({ version: 0, criteria: [] });

    // Two versions on the source: the copy carries the latest, as version 1.
    expect((await put(0, criteria)).status).toBe(200);
    const second = [{ ...criteria[0]!, title: "Izmišljena tema, druga verzija" }];
    expect((await put(1, second)).status).toBe(200);
    const made = await copy(KEY);
    expect(made.status).toBe(201);
    const id = (made.json as { id: string }).id;
    expect(await read(id)).toEqual({ version: 1, criteria: second });
    expect(await read(IDS.assignment)).toEqual({ version: 2, criteria: second });

    // The copy's rubric is its own: a change of the source does not reach it, and a replay
    // answers the same copy without a second rubric.
    expect((await put(2, criteria)).status).toBe(200);
    expect(await read(id)).toEqual({ version: 1, criteria: second });
    const again = await copy(KEY);
    expect(again.json).toEqual(made.json);
    expect(await read(id)).toEqual({ version: 1, criteria: second });
  });
});
