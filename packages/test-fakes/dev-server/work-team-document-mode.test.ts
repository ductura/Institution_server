// NF-S-TIM-DOK-SRV-1 on the dev fake server: once a student has acknowledged
// the notice, the teacher can no longer change the document mode (409), as the
// database setter does; an omitted or unchanged mode is still accepted.
import { describe, expect, it } from "vitest";

import { createState, IDS } from "./index.ts";
import { send, signIn } from "./testing.ts";

const ORIGIN = { origin: "http://127.0.0.1:4010", "sec-fetch-site": "same-origin" };
const PATH = `/api/v1/institution/assignments/${IDS.assignment}/team-setting`;
const BASE = { enabled: true, minSize: 2, maxSize: 4, formation: "student_choice" };

describe("team setting document mode in the fake", () => {
  it("refuses a change of mode after an acknowledgment, keeps the rest", async () => {
    const state = createState();
    const assignment = state.assignments.find((a) => a.id === IDS.assignment)!;
    expect(assignment.acknowledged.size).toBeGreaterThan(0);
    const teacher = { ...(await signIn(state, "nastavnik")), ...ORIGIN };
    const put = (body: unknown) => send(state, PATH, { method: "PUT", headers: teacher, body });

    expect((await put({ ...BASE, documentMode: "shared_document" })).status).toBe(409);
    const unchanged = await put({ ...BASE, documentMode: "separate_parts" });
    expect(unchanged.status).toBe(200);
    expect(unchanged.json).toMatchObject({ documentMode: "separate_parts" });
    const omitted = await put(BASE);
    expect(omitted.status).toBe(200);
    expect(omitted.json).toMatchObject({ documentMode: "separate_parts" });
  });

  it("allows a change of mode before any acknowledgment", async () => {
    const state = createState();
    state.assignments.find((a) => a.id === IDS.assignment)!.acknowledged.clear();
    const teacher = { ...(await signIn(state, "nastavnik")), ...ORIGIN };
    const changed = await send(state, PATH, {
      method: "PUT",
      headers: teacher,
      body: { ...BASE, documentMode: "shared_document" },
    });
    expect(changed.status).toBe(200);
    expect(changed.json).toMatchObject({ documentMode: "shared_document" });
  });
});
