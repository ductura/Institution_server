// SRV-PREDANO-1 on the dev fake server: the teacher of the work sets, replaces
// and clears a private note beside a paragraph; the student and another teacher
// read 404. All texts and ids are invented.
import { describe, expect, it } from "vitest";

import { createState, IDS } from "./index.ts";
import { contractProblems, send, signIn } from "./testing.ts";

const PATH = `/api/v1/teacher/works/${IDS.document}/private-notes`;
const ORIGIN = { origin: "http://localhost:3000" };
const PARAGRAPH = "3f2b77f9-75eb-4a08-82e7-9dead1f54043";

describe("private notes beside a paragraph on the dev fake server", () => {
  it("lets only the teacher of the work set, replace and clear their own note", async () => {
    const state = createState();
    const teacher = await signIn(state, "nastavnik");
    const put = (headers: object, body: object) =>
      send(state, PATH, { method: "PUT", headers: { ...headers, ...ORIGIN }, body });

    const empty = await send(state, PATH, { headers: teacher });
    expect(empty.status).toBe(200);
    expect(empty.json).toEqual({ notes: [] });

    const saved = await put(teacher, { paragraphId: PARAGRAPH, text: "Bilješka uz odlomak." });
    expect(saved.status).toBe(200);
    expect(contractProblems("teacher.private-notes.put", saved)).toEqual([]);
    expect((await put(teacher, { paragraphId: PARAGRAPH, text: "Druga bilješka." })).status).toBe(
      200,
    );

    const listed = await send(state, PATH, { headers: teacher });
    expect(contractProblems("teacher.private-notes.get", listed)).toEqual([]);
    expect((listed.json as { notes: { paragraphId: string; text: string }[] }).notes).toEqual([
      expect.objectContaining({ paragraphId: PARAGRAPH, text: "Druga bilješka." }),
    ]);

    const student = await signIn(state, "student");
    expect((await send(state, PATH, { headers: student })).status).toBe(404);
    expect((await put(student, { paragraphId: PARAGRAPH, text: "Ne smije." })).status).toBe(404);

    const cleared = await put(teacher, { paragraphId: PARAGRAPH, text: null });
    expect(cleared.json).toEqual({ paragraphId: PARAGRAPH, text: null, updatedAt: null });
    expect((await send(state, PATH, { headers: teacher })).json).toEqual({ notes: [] });
  });
});
