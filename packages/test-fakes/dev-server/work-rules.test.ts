// SRV-PRAVILA-FAKULTETA on the dev fake server: the student's choice of rules is kept per work
// and student.assignment-format-rules.get follows it, as the real route does. The profile ids
// are real ids of the Lekta catalogue only because only those pass it; nothing is a person.
import { describe, expect, it } from "vitest";

import { createState, IDS } from "./index.ts";
import { contractProblems, send, signIn } from "./testing.ts";

const RULES = `/api/v1/student/assignments/${IDS.assignment}/work-rules`;
const FORMAT = `/api/v1/student/assignments/${IDS.assignment}/format-rules`;
const ORIGIN = { origin: "http://localhost:3000" };

describe("work rules on the dev fake server", () => {
  it("starts at unit, keeps another faculty's profile and format-rules serves its package", async () => {
    const state = createState();
    const student = await signIn(state, "student");
    const unit = await send(state, RULES, { headers: student });
    expect(contractProblems("student.work-rules.get", unit)).toEqual([]);
    expect(unit.json).toMatchObject({
      mode: "unit",
      profileId: null,
      inForce: { profileId: null, source: "none", reason: "no_unit" },
    });
    expect((await send(state, FORMAT, { headers: student })).json).not.toHaveProperty(
      "facultyRules",
    );

    const saved = await send(state, RULES, {
      method: "PUT",
      headers: { ...student, ...ORIGIN },
      body: { mode: "other", profileId: "efzg-zavrsni" },
    });
    expect(saved.status).toBe(200);
    const other = await send(state, RULES, { headers: student });
    expect(contractProblems("student.work-rules.get", other)).toEqual([]);
    expect(other.json).toMatchObject({
      mode: "other",
      profileId: "efzg-zavrsni",
      inForce: { profileId: "efzg-zavrsni", source: "student", reason: null },
    });
    const format = await send(state, FORMAT, { headers: student });
    expect(contractProblems("student.assignment-format-rules.get", format)).toEqual([]);
    expect((format.json as { facultyRules?: { profileId: string } }).facultyRules?.profileId).toBe(
      "efzg-zavrsni",
    );

    await send(state, RULES, {
      method: "PUT",
      headers: { ...student, ...ORIGIN },
      body: { mode: "free" },
    });
    const free = await send(state, FORMAT, { headers: student });
    expect(free.json).toMatchObject({ font: null, size: null, spacing: null });
    expect(free.json).not.toHaveProperty("facultyRules");
  });

  it("refuses a profile outside the catalogue and a teacher's write", async () => {
    const state = createState();
    const student = await signIn(state, "student");
    const bad = await send(state, RULES, {
      method: "PUT",
      headers: { ...student, ...ORIGIN },
      body: { mode: "other", profileId: "izmisljeni-fakultet-zavrsni" },
    });
    expect(bad.status).toBe(422);
    const teacher = await signIn(state, "nastavnik");
    const locked = await send(state, RULES, {
      method: "PUT",
      headers: { ...teacher, ...ORIGIN },
      body: { mode: "unit" },
    });
    expect(locked.status).toBe(404);
  });
});
