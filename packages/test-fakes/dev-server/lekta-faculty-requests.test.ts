// SRV-LEKTA-ZAHTJEV-USTANOVE on the dev fake server: any signed-in account asks for a faculty,
// at most three a day; the operator account, standing in for the application administrator,
// reads the list grouped by name. All names are invented.
import { describe, expect, it } from "vitest";

import { createState } from "./index.ts";
import { contractProblems, send, signIn } from "./testing.ts";

const ASK = "/api/v1/lekta/faculty-requests";
const LIST = "/api/v1/app-admin/lekta-faculty-requests";
const ORIGIN = { origin: "http://localhost:3000" };

describe("Lekta's waiting list on the dev fake server", () => {
  it("keeps three requests of an account a day and lists them grouped for the administrator", async () => {
    const state = createState();
    const student = await signIn(state, "student");
    const write = { ...student, ...ORIGIN };
    const ask = (body: object) => send(state, ASK, { method: "POST", headers: write, body });

    const first = await ask({
      facultyName: "Filozofski fakultet Primjer",
      studyName: "Uobičajeni studij",
    });
    expect(first.status).toBe(204);
    expect(contractProblems("lekta.faculty-requests.post", first)).toEqual([]);
    expect((await ask({ facultyName: "  filozofski   FAKULTET   Primjer " })).status).toBe(204);
    expect((await ask({ facultyName: "Filozofski fakultet Primjer" })).status).toBe(204);
    const fourth = await ask({ facultyName: "Filozofski fakultet Primjer" });
    expect(fourth.status).toBe(429);
    expect((fourth.json as { code: string }).code).toBe("too_many_attempts");

    expect((await send(state, LIST, { headers: student })).status).toBe(403);
    const operator = await signIn(state, "operater");
    const listed = await send(state, LIST, { headers: operator });
    expect(listed.status).toBe(200);
    expect(contractProblems("app-admin.lekta-faculty-requests.get", listed)).toEqual([]);
    expect(
      (
        listed.json as {
          requests: { facultyName: string; studyName: string | null; requestCount: number }[];
        }
      ).requests.map(({ facultyName, studyName, requestCount }) => [
        facultyName,
        studyName,
        requestCount,
      ]),
    ).toEqual([
      ["Filozofski fakultet Primjer", null, 2],
      ["Filozofski fakultet Primjer", "Uobičajeni studij", 1],
    ]);
  });

  it("refuses a request without a session and a body outside the contract", async () => {
    const state = createState();
    expect(
      (await send(state, ASK, { method: "POST", headers: ORIGIN, body: { facultyName: "F" } }))
        .status,
    ).toBe(401);
    const student = await signIn(state, "student");
    const refused = await send(state, ASK, {
      method: "POST",
      headers: { ...student, ...ORIGIN },
      body: { facultyName: "ime@fakultet.example.invalid" },
    });
    expect(refused.status).toBe(422);
    expect(state.lektaFacultyRequests).toEqual([]);
  });
});
