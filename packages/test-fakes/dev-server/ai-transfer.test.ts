// R-9: the transfers of a work on the dev fake server. Only a transfer that the
// saved record names is listed, with the level of AI help it was made under, to
// the student and the teacher of the work alike. All values are invented.
import { expect, it } from "vitest";

import { createState, IDS } from "./index.ts";
import { contractProblems, send, signIn } from "./testing.ts";

const ORIGIN = { origin: "http://127.0.0.1:4010", "sec-fetch-site": "same-origin" };
const URL = `/api/v1/works/${IDS.document}/ai-transfers`;

it("lists only the transfers the record names, with the level of that time", async () => {
  const state = createState();
  const student = await signIn(state, "student");
  const teacher = await signIn(state, "nastavnik");
  const transfer = async (text: string) => {
    const got = await send(state, URL, {
      headers: { ...student, ...ORIGIN },
      body: { responseId: "000000a1-0000-4000-8000-000000000002", text },
    });
    expect(got.status).toBe(201);
    return (got.json as { aiTransferId: string }).aiTransferId;
  };
  const list = async (headers: Record<string, string>) => {
    const got = await send(state, URL, { headers });
    expect(got.status).toBe(200);
    expect(contractProblems("work.ai-transfers.get", got)).toEqual([]);
    return (got.json as { transfers: { aiTransferId: string }[] }).transfers;
  };

  const named = await transfer("tramvajskoj stanici");
  await transfer("tramvajskoj");
  expect(await list(student)).toEqual([]);

  const work = state.works.find((w) => w.documentId === IDS.document)!;
  work.segments.push(JSON.stringify({ events: [{ type: "edit" }, { aiTransferId: named }] }));
  // Another setting afterwards does not change what applied at the transfer.
  const course = state.courses.find((c) => c.studentIds.includes(work.studentId))!;
  const level = { key: course.aiPolicy, nameHr: expect.any(String) as string };
  state.courses = state.courses.map((c) => ({ ...c, aiPolicy: "prohibited" as const }));

  const seen = await list(student);
  expect(seen).toEqual([
    { aiTransferId: named, transferredAt: expect.any(String) as string, aiLevel: level },
  ]);
  expect(await list(teacher)).toEqual(seen);
});

it("a caller without a session and a work that is not theirs read no list", async () => {
  const state = createState();
  expect((await send(state, URL)).status).toBe(401);
  const headers = await signIn(state, "administrator");
  expect((await send(state, URL, { headers })).status).toBe(404);
  const student = await signIn(state, "student");
  const unknown = "/api/v1/works/izmisljeni-rad-nema/ai-transfers";
  expect((await send(state, unknown, { headers: student })).status).toBe(404);
});
