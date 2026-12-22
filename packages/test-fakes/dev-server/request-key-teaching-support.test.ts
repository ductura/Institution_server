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
