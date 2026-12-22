// ARH-S9b on the dev fake server: a repeated agreement, guide, material, questionnaire or report
// with the same requestKey writes nothing again and answers with what was stored; other content
// under the key is 409 where the route declares it and 422 elsewhere. A request to Lekta is
// anonymous, so its key is not compared with the names and every repeat is 204.
import { randomUUID } from "node:crypto";

import { describe, expect, it } from "vitest";

import { createState, IDS } from "./index.ts";
import { contractProblems, send, signIn } from "./testing.ts";

const ORIGIN = { origin: "http://127.0.0.1:4010", "sec-fetch-site": "same-origin" };
const AGREEMENT = {
  action: "create",
  text: "Izmišljeni dogovor.",
  before: {
    nodeId: "0f0e0d0c-0b0a-4000-8000-000000000001",
    quote: "120 studenata",
    prefix: "uzorak od ",
    suffix: " iz",
    startHint: 10,
    endHint: 23,
  },
  after: null,
};
const GUIDE = {
  action: "publish",
  title: "Izmišljene upute",
  group: "Izmišljena skupina",
  intro: "Izmišljeni uvod.",
  steps: ["Prvi korak"],
};
const LINK = {
  kind: "literature",
  title: "Izmišljeni članak",
  fileName: null,
  fileBase64: null,
  url: "https://izmisljeno.example.invalid/clanak",
};
const QUESTIONNAIRE = { title: "Upitnik", questions: [{ kind: "text", text: "Primjedba?" }] };
const DISPUTE = { kind: "dispute", eventId: "pastes/0", text: "Izmišljena primjedba." };
const ENTRY = {
  op: "create",
  lane: "portfolio",
  period: "Listopad",
  skill: "Izvori",
  text: "Izmišljeni zapis.",
};
const ROUND = { op: "open", kind: "rubric", nodeId: "p1", topic: "Jasnoća" };
const REPORT = { appVersion: "1.4.0", category: "technical", description: "Izmišljeni opis." };

const CASES = [
  {
    id: "teacher.agreement.post",
    as: "nastavnik",
    path: `/api/v1/teacher/works/${IDS.document}/agreements`,
    body: AGREEMENT,
    other: { ...AGREEMENT, text: "Drugi dogovor." },
    refused: 409,
  },
  {
    id: "teacher.group-guides.post",
    as: "nastavnik",
    path: `/api/v1/teacher/assignments/${IDS.assignment}/group-guides`,
    body: GUIDE,
    other: { ...GUIDE, title: "Druge upute" },
    refused: 409,
  },
  {
    id: "teacher.course-week-materials.post",
    as: "nastavnik",
    path: `/api/v1/teacher/courses/${IDS.course}/weekly-plan/weeks/2/materials`,
    body: LINK,
    other: { ...LINK, title: "Drugi članak" },
    refused: 422,
  },
  {
    id: "teacher.questionnaires.post",
    as: "nastavnik",
    path: `/api/v1/teacher/courses/${IDS.course}/questionnaires`,
    body: QUESTIONNAIRE,
    other: { ...QUESTIONNAIRE, title: "Drugi upitnik" },
    refused: 422,
  },
  {
    id: "support.problem-report.post",
    as: "student",
    path: "/api/v1/support/problem-report",
    body: { ...REPORT, browser: { family: "firefox", major: 140 }, route: null, syncState: null },
    other: {
      ...REPORT,
      browser: { family: "firefox", major: 140 },
      route: null,
      syncState: null,
      description: "Drugi opis.",
    },
    refused: 422,
  },
  {
    id: "support.problem-reports.post",
    as: "student",
    path: "/api/v1/problem-reports",
    body: REPORT,
    other: { ...REPORT, description: "Drugi opis." },
    refused: 422,
  },
  {
    id: "work.event-disputes.post",
    as: "student",
    path: `/api/v1/works/${IDS.document}/event-disputes`,
    body: DISPUTE,
    other: { ...DISPUTE, text: "Drugi tekst." },
    refused: 422,
  },
] as const;

/** The studio answers only that the change is stored; the feed tells what was written. */
const STUDIO = [
  {
    id: "work.studio-exchange.post",
    as: "student",
    path: `/api/v1/works/${IDS.document}/studio-exchange/portfolio`,
    body: ENTRY,
    other: { ...ENTRY, text: "Drugi tekst." },
  },
  {
    id: "work.studio-assessments.post",
    as: "nastavnik",
    path: `/api/v1/works/${IDS.document}/studio-assessments`,
    body: ROUND,
    other: { ...ROUND, topic: "Druga tema" },
  },
] as const;

describe("the request key of a teacher's writes and of reports", () => {
  it.each(CASES)("$id", async ({ id, as, path, body, other, refused }) => {
    const state = createState();
    const headers = { ...(await signIn(state, as)), ...ORIGIN };
    const post = (content: object) => send(state, path, { method: "POST", headers, body: content });
    const requestKey = randomUUID();

    const first = await post({ ...body, requestKey });
    expect(contractProblems(id, first)).toEqual([]);
    expect([200, 201]).toContain(first.status);
    const again = await post({ ...body, requestKey: requestKey.toUpperCase() });
    expect(again.status).toBe(first.status);
    expect(again.json).toEqual(first.json);
    expect((await post({ ...other, requestKey })).status).toBe(refused);
    const unkeyed = await post(body);
    expect(unkeyed.status).toBe(first.status);
    expect(unkeyed.json).not.toEqual(first.json);
  });

  it.each(STUDIO)("$id", async ({ id, as, path, body, other }) => {
    const state = createState();
    const headers = { ...(await signIn(state, as)), ...ORIGIN };
    const post = (content: object) => send(state, path, { method: "POST", headers, body: content });
    const count = async () =>
      ((await send(state, path, { headers })).json as { items: unknown[] }).items.length;
    const requestKey = randomUUID();
    const before = await count();

    const first = await post({ ...body, requestKey });
    expect(contractProblems(id, first)).toEqual([]);
    expect(first.status).toBe(200);
    expect((await post({ ...body, requestKey: requestKey.toUpperCase() })).status).toBe(200);
    expect((await post({ ...other, requestKey })).status).toBe(409);
    expect(await count()).toBe(before + 1);
    expect((await post(body)).status).toBe(200);
    expect(await count()).toBe(before + 2);
  });

  it("teacher.work-teams-second.post creates one team and answers with it after teams are off", async () => {
    const state = createState();
    const headers = { ...(await signIn(state, "nastavnik")), ...ORIGIN };
    const setting = `/api/v1/institution/assignments/${IDS.assignment}/team-setting`;
    const teams = (assignmentId: string, requestKey: string) =>
      send(state, `/api/v1/teacher/assignments/${assignmentId}/teams-v2`, {
        method: "POST",
        headers,
        body: { requestKey },
      });
    const turn = async (enabled: boolean) => {
      const { json } = await send(state, setting, { headers });
      const body = { ...(json as object), enabled };
      expect((await send(state, setting, { method: "PUT", headers, body })).status).toBe(200);
    };
    const requestKey = randomUUID();

    expect((await teams(IDS.assignment, requestKey)).status).toBe(409);
    await turn(true);
    const first = await teams(IDS.assignment, requestKey);
    expect(contractProblems("teacher.work-teams-second.post", first)).toEqual([]);
    expect(first.status).toBe(201);
    await turn(false);
    const again = await teams(IDS.assignment, requestKey.toUpperCase());
    expect([again.status, again.json]).toEqual([201, first.json]);
    expect((await teams(IDS.assignment, randomUUID())).status).toBe(409);
    expect((await teams(randomUUID(), requestKey)).status).toBe(404);
  });

  it("lti.scores.post answers a repeat as the first time and refuses other content", async () => {
    const state = createState();
    const headers = { ...(await signIn(state, "nastavnik")), ...ORIGIN };
    const link = "/api/v1/lti/launches/000000c1-0000-4000-8000-000000000001/resource-link";
    const linked = { method: "POST", headers, body: { assignmentId: IDS.assignment } };
    expect((await send(state, link, linked)).status).toBe(200);
    const studentId = state.courses.find((c) =>
      state.assignments.some((a) => a.id === IDS.assignment && a.courseId === c.id),
    )!.studentIds[0]!;
    const content = { studentId, scoreGiven: 7, scoreMaximum: 10, confirmed: true };
    const post = (body: object) =>
      send(state, `/api/v1/lti/assignments/${IDS.assignment}/scores`, {
        method: "POST",
        headers,
        body,
      });
    const requestKey = randomUUID();

    const first = await post({ ...content, requestKey });
    expect(contractProblems("lti.scores.post", first)).toEqual([]);
    expect(first.status).toBe(200);
    const again = await post({ ...content, requestKey: requestKey.toUpperCase() });
    expect([again.status, again.json]).toEqual([200, first.json]);
    for (const other of [{ scoreGiven: 8 }, { scoreMaximum: 11 }, { comment: "Napomena" }]) {
      expect((await post({ ...content, ...other, requestKey })).status).toBe(409);
    }
    expect((await post(content)).status).toBe(200);
  });

  it("lekta.faculty-requests.post answers 204 to every repeat and keeps the first names", async () => {
    const state = createState();
    const headers = { ...(await signIn(state, "student")), ...ORIGIN };
    const requestKey = randomUUID();
    for (const facultyName of ["Izmišljeni fakultet", "Izmišljeni fakultet", "Drugi fakultet"]) {
      const body = { facultyName, requestKey };
      const got = await send(state, "/api/v1/lekta/faculty-requests", {
        method: "POST",
        headers,
        body,
      });
      expect(got.status).toBe(204);
    }
    const listed = await send(state, "/api/v1/app-admin/lekta-faculty-requests", {
      headers: await signIn(state, "operater"),
    });
    const text = JSON.stringify(listed.json);
    expect(text.split("Izmišljeni fakultet")).toHaveLength(2);
    expect(text).not.toContain("Drugi fakultet");
  });
});
