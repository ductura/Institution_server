// SRV-PREDANO-3 on the dev fake server: the teacher of a work saves the chapters marked as read and
// reads them back, a repeated chapter is 422, and the student of the work reads 404.
import { describe, expect, it } from "vitest";

import { createState, IDS } from "./index.ts";
import { send, signIn } from "./testing.ts";

const ORIGIN = { origin: "http://127.0.0.1:4010", "sec-fetch-site": "same-origin" };
const A = "00000000-0000-4000-8000-000000207101";
const B = "00000000-0000-4000-8000-000000207102";
const path = `/api/v1/teacher/works/${IDS.document}/reading-progress`;

describe("teacher reading progress", () => {
  it("saves, reads back, keeps readAt of a staying chapter, refuses a repeat and hides it from the student", async () => {
    const state = createState();
    const teacher = { ...(await signIn(state, "nastavnik")), ...ORIGIN };
    const student = { ...(await signIn(state, "student")), ...ORIGIN };
    const put = (chapters: string[], headers = teacher) =>
      send(state, path, { method: "PUT", headers, body: { chapters } });

    expect((await send(state, path, { headers: teacher })).json).toEqual({ chapters: [] });
    const saved = await put([B.toUpperCase(), A]);
    expect(saved.status).toBe(200);
    const chapters = (saved.json as { chapters: { nodeId: string; readAt: string }[] }).chapters;
    expect(chapters.map((c) => c.nodeId)).toEqual([A, B]);
    expect((await send(state, path, { headers: teacher })).json).toEqual(saved.json);

    const kept = (await put([A])).json as { chapters: { nodeId: string; readAt: string }[] };
    expect(kept.chapters).toEqual([chapters[0]]);
    expect((await put([A, a2(A)])).status).toBe(422);
    expect((await put([])).json).toEqual({ chapters: [] });

    expect((await send(state, path, { headers: student })).status).toBe(404);
    expect((await put([A], student)).status).toBe(404);
  });
});

const a2 = (id: string) => id.toUpperCase();
