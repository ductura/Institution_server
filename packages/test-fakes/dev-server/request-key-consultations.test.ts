// ARH-S9b on the dev fake server: a repeated consultation request, record, addition or task with the
// same requestKey writes nothing again and answers with what was stored; the same key with other
// content is 422, because these routes declare no 409; without a key every request writes as before.
import { randomUUID } from "node:crypto";

import { describe, expect, it } from "vitest";

import { createState, IDS } from "./index.ts";
import { contractProblems, send, signIn } from "./testing.ts";

const ORIGIN = { origin: "http://127.0.0.1:4010", "sec-fetch-site": "same-origin" };
const WORK = `/api/v1/works/${IDS.document}`;
const RECORDS = `${WORK}/consultation-records`;
const RECORD = { heldOn: "2026-11-18", revision: 1, topic: "Tema", agreement: "" };
const inDays = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString();
const SOON = inDays(3);

const CASES = [
  {
    id: "work.consultation-slots.post",
    as: "student",
    path: `${WORK}/consultation-slots`,
    body: { startsAt: SOON, topic: "Tema" },
    other: { startsAt: SOON, topic: "Druga tema" },
  },
  {
    id: "work.consultation-slot-requests.post",
    as: "student",
    path: `${WORK}/consultation-slot-requests`,
    body: {
      startsAt: SOON,
      preparation: { text: "Priprema.", changedParagraphs: 1, resolvedComments: 0 },
    },
    other: {
      startsAt: SOON,
      preparation: { text: "Priprema.", changedParagraphs: 2, resolvedComments: 0 },
    },
  },
  {
    id: "work.consultation-records.post",
    as: "nastavnik",
    path: RECORDS,
    body: RECORD,
    other: { ...RECORD, agreement: "Dogovor." },
  },
  {
    id: "work.consultation-additions.post",
    as: "nastavnik",
    path: "additions",
    body: { text: "Prva dopuna." },
    other: { text: "Druga dopuna." },
  },
  {
    id: "work.consultation-tasks.post",
    as: "nastavnik",
    path: "tasks",
    body: { text: "Zadatak.", kind: "agreement" },
    other: { text: "Zadatak.", kind: "teacher_task" },
  },
] as const;

async function start(as: "student" | "nastavnik") {
  const state = createState();
  state.works.find((work) => work.documentId === IDS.document)!.revision = 1;
  const headers = { ...(await signIn(state, as)), ...ORIGIN };
  const post = (path: string, body: object) => send(state, path, { method: "POST", headers, body });
  return { post };
}

describe("the request key of consultations", () => {
  it.each(CASES)("$id", async ({ id, as, path, body, other }) => {
    const { post } = await start(as);
    let target: string = path;
    if (!path.startsWith("/")) {
      const record = await post(RECORDS, RECORD);
      target = `${RECORDS}/${(record.json as { id: string }).id}/${path}`;
    }
    const requestKey = randomUUID();

    const first = await post(target, { ...body, requestKey });
    expect(contractProblems(id, first)).toEqual([]);
    expect(first.status).toBe(201);
    const again = await post(target, { ...body, requestKey: requestKey.toUpperCase() });
    expect(again.status).toBe(201);
    expect(again.json).toEqual(first.json);
    expect((await post(target, { ...other, requestKey })).status).toBe(422);
    const unkeyed = await post(target, body);
    expect(unkeyed.status).toBe(201);
    expect(unkeyed.json).not.toEqual(first.json);
  });

  it("shares one key between the two routes that request a slot", async () => {
    const { post } = await start("student");
    const body = { startsAt: SOON, topic: "Tema", requestKey: randomUUID() };
    const first = await post(`${WORK}/consultation-slots`, body);
    const again = await post(`${WORK}/consultation-slot-requests`, body);
    expect([first.status, again.status]).toEqual([201, 201]);
    expect((again.json as { id: string }).id).toBe((first.json as { id: string }).id);
  });
});
