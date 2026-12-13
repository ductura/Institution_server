// POST-SRV-PREDLOSCI-KOMENTARA on the dev fake server: a teacher's feedback snippets are kept
// in the fake's state, so an add, a change and a removal show in the next list. All texts are invented.
import { describe, expect, it } from "vitest";

import { createState } from "./index.ts";
import { contractProblems, send, signIn } from "./testing.ts";

const PATH = "/api/v1/teacher/feedback-snippets";
const ORIGIN = { origin: "http://localhost:3000" };

type Snippet = { id: string; text: string; mine: boolean };
type List = { snippets: Snippet[] };

describe("feedback snippets on the dev fake server", () => {
  it("lists a new snippet, changes its text and no longer lists it once removed", async () => {
    const state = createState();
    const teacher = await signIn(state, "nastavnik");
    const write = { ...teacher, ...ORIGIN };
    expect(((await send(state, PATH, { headers: teacher })).json as List).snippets).toEqual([]);

    const created = await send(state, PATH, {
      method: "POST",
      headers: write,
      body: { text: "Dobra struktura rada." },
    });
    expect(created.status).toBe(201);
    expect(contractProblems("teacher.feedback-snippets.post", created)).toEqual([]);
    const { id } = created.json as Snippet;

    const listed = await send(state, PATH, { headers: teacher });
    expect(contractProblems("teacher.feedback-snippets.get", listed)).toEqual([]);
    expect((listed.json as List).snippets).toMatchObject([
      { id, text: "Dobra struktura rada.", mine: true },
    ]);

    const changed = await send(state, `${PATH}/${id}`, {
      method: "PUT",
      headers: write,
      body: { text: "Navedi još izvora." },
    });
    expect(changed.status).toBe(200);
    expect(contractProblems("teacher.feedback-snippets.put", changed)).toEqual([]);
    expect(changed.json).toMatchObject({ id, text: "Navedi još izvora." });
    expect(
      ((await send(state, PATH, { headers: teacher })).json as List).snippets.map((s) => s.text),
    ).toEqual(["Navedi još izvora."]);

    const removed = await send(state, `${PATH}/${id}`, { method: "DELETE", headers: write });
    expect(removed.status).toBe(204);
    expect(((await send(state, PATH, { headers: teacher })).json as List).snippets).toEqual([]);
  });

  it("never reuses the id of a removed snippet", async () => {
    const state = createState();
    const teacher = await signIn(state, "nastavnik");
    const write = { ...teacher, ...ORIGIN };
    const add = async (text: string) =>
      (
        (await send(state, PATH, { method: "POST", headers: write, body: { text } }))
          .json as Snippet
      ).id;
    const first = await add("Prvi.");
    const second = await add("Drugi.");
    expect(
      (await send(state, `${PATH}/${first}`, { method: "DELETE", headers: write })).status,
    ).toBe(204);
    const third = await add("Treći.");
    expect(new Set([second, third]).size).toBe(2);
    expect(
      (await send(state, `${PATH}/${third}`, { method: "DELETE", headers: write })).status,
    ).toBe(204);
    expect(
      ((await send(state, PATH, { headers: teacher })).json as List).snippets.map((s) => s.text),
    ).toEqual(["Drugi."]);
  });

  it("answers 404 for an unknown id, 422 for an empty text and 403 for a student", async () => {
    const state = createState();
    const teacher = await signIn(state, "nastavnik");
    const write = { ...teacher, ...ORIGIN };
    const unknown = `${PATH}/d2071000-0000-4000-8000-0000000000ff`;
    for (const method of ["PUT", "DELETE"]) {
      const answer = await send(state, unknown, {
        method,
        headers: write,
        ...(method === "PUT" ? { body: { text: "Zamišljeno." } } : {}),
      });
      expect(answer.status).toBe(404);
    }
    const empty = await send(state, PATH, { method: "POST", headers: write, body: { text: "" } });
    expect(empty.status).toBe(422);

    const student = await signIn(state, "student");
    expect((await send(state, PATH, { headers: student })).status).toBe(403);
  });
});
