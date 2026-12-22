// ARH-S9b on the dev fake server: records of teachers, administrators and operators. The same
// requestKey writes nothing again and answers with what was stored; with other content it is the
// route's own refusal (409 only where the contract declares it); without a key every request writes
// as before. All texts are invented.
import { randomUUID } from "node:crypto";

import { describe, expect, it } from "vitest";

import { createState, IDS } from "./index.ts";
import { FAKE_PLACEMENT_ID } from "./practice-routes.ts";
import { contractProblems, send, signIn } from "./testing.ts";

const ORIGIN = { origin: "http://127.0.0.1:4010", "sec-fetch-site": "same-origin" };
const REVIEW = `/api/v1/teacher/assignments/${IDS.assignment}/peer-review`;
const HOUR = 3_600_000;

const PLACEMENT = {
  mentorshipId: IDS.mentorship,
  organisationName: "Organizacija B",
  startsOn: "2026-03-02",
  endsOn: "2026-06-30",
};
const ENTRY = { date: "2026-03-09", hours: 4, text: "Izmišljen opis rada." };
const SAMPLE = {
  title: "Probni primjer",
  text: "Probni odlomak o jeseni.",
  levels: [{ key: "argument", level: 4 }],
};
const FORM = {
  code: "izjava-izvornost",
  title: "Izjava o izvornosti rada",
  workTypes: ["master_thesis", "bachelor_thesis"],
  active: true,
};
const HOLD = {
  subjectType: "assignment",
  subjectId: IDS.assignment,
  caseReference: "IZMISLJENI-SLUCAJ-2026-01",
};
const INCIDENT = {
  institutionId: null,
  alarmId: null,
  state: "identified",
  note: "Održavanje mreže.",
  publicMessage: "Kratki prekidi rada.",
};
const INCIDENT_UPDATE = {
  incidentId: "00000000-0000-4000-8000-c1c100000001",
  state: "monitoring",
  note: "Pratimo stanje.",
  publicMessage: "Rad je ponovno uredan.",
};

const CASES = [
  {
    id: "practice.placements.post",
    as: "nastavnik",
    path: "/api/v1/practice/placements",
    body: PLACEMENT,
    other: { ...PLACEMENT, organisationName: "Organizacija C" },
    refusal: 422,
  },
  {
    id: "practice.entries.post",
    as: "student",
    path: `/api/v1/practice/placements/${FAKE_PLACEMENT_ID}/entries`,
    body: ENTRY,
    other: { ...ENTRY, hours: 5 },
    refusal: 409,
  },
  {
    id: "peer-review.calibration-sample.post",
    as: "nastavnik",
    path: `${REVIEW}/calibration-samples`,
    body: SAMPLE,
    other: { ...SAMPLE, levels: [{ key: "argument", level: 3 }] },
    refusal: 409,
  },
  {
    id: "institution.thesis-forms.post",
    as: "administrator",
    path: "/api/v1/institution/thesis-forms",
    body: FORM,
    other: { ...FORM, active: false },
    refusal: 409,
  },
  {
    id: "institution.legal-holds.post",
    as: "administrator",
    path: "/api/v1/institution/legal-holds",
    body: HOLD,
    other: { ...HOLD, caseReference: "IZMISLJENI-SLUCAJ-2026-02" },
    refusal: 422,
  },
  {
    id: "ops.incidents.post",
    as: "administrator",
    path: "/api/v1/ops/incidents",
    body: INCIDENT,
    other: { ...INCIDENT, note: "Druga bilješka." },
    refusal: 422,
  },
] as const;

/** A signed-in poster on a state of its own; the peer review round is open for the sample. */
const poster = async (as: "student" | "nastavnik" | "administrator", path: string) => {
  const state = createState();
  const headers = { ...(await signIn(state, as)), ...ORIGIN };
  if (path.startsWith(REVIEW)) {
    const round = await send(state, REVIEW, {
      method: "PUT",
      headers,
      body: {
        opensAt: new Date(Date.now() - HOUR).toISOString(),
        dueAt: new Date(Date.now() + 24 * HOUR).toISOString(),
        reviewsPerStudent: 1,
        rubrics: [{ key: "argument", label: "Jasnoća argumenta" }],
      },
    });
    expect(round.status).toBeLessThan(300);
  }
  const post = (content: object) => send(state, path, { method: "POST", headers, body: content });
  return { state, headers, post };
};

describe("request key on the records of teachers, administrators and operators", () => {
  it.each(CASES)("$id", async ({ id, as, path, body, other, refusal }) => {
    const { post } = await poster(as, path);
    const requestKey = randomUUID();

    const first = await post({ ...body, requestKey });
    expect(contractProblems(id, first)).toEqual([]);
    expect([200, 201]).toContain(first.status);

    const again = await post({ ...body, requestKey: requestKey.toUpperCase() });
    expect(again.status).toBe(first.status);
    expect(again.json).toEqual(first.json);

    expect((await post({ ...other, requestKey })).status).toBe(refusal);

    const unkeyed = await post(body);
    expect(unkeyed.status).toBe(first.status);
    expect(unkeyed.json).not.toEqual(first.json);
  });

  it("ops.incident-updates.post adds one line to the journal", async () => {
    const id = "ops.incident-updates.post";
    const { state, post } = await poster("administrator", "/api/v1/ops/incidents/updates");
    const before = state.opsJournal.length;
    const requestKey = randomUUID();

    const first = await post({ ...INCIDENT_UPDATE, requestKey });
    expect(contractProblems(id, first)).toEqual([]);
    expect(first.status).toBe(200);
    const again = await post({ ...INCIDENT_UPDATE, requestKey: requestKey.toUpperCase() });
    expect(again.status).toBe(200);
    expect(again.json).toEqual(first.json);
    expect(state.opsJournal).toHaveLength(before + 1);

    const other = { ...INCIDENT_UPDATE, note: "Druga bilješka.", requestKey };
    expect((await post(other)).status).toBe(409);
    expect(state.opsJournal).toHaveLength(before + 1);

    expect((await post(INCIDENT_UPDATE)).status).toBe(200);
    expect(state.opsJournal).toHaveLength(before + 2);
  });

  it("ops: a repeat answers with the incident as it stands now, not as the first request left it", async () => {
    const { post } = await poster("administrator", "/api/v1/ops/incidents/updates");
    const first = { ...INCIDENT_UPDATE, requestKey: randomUUID() };
    expect((await post(first)).json).toMatchObject({ state: INCIDENT_UPDATE.state });
    const later = { ...INCIDENT_UPDATE, state: "identified", note: "Treća bilješka." };
    expect((await post(later)).status).toBe(200);
    expect(await post(first)).toMatchObject({ status: 200, json: { state: "identified" } });

    const { state, headers, post: open } = await poster("administrator", "/api/v1/ops/incidents");
    const opening = CASES.find(({ id }) => id === "ops.incidents.post")!.body;
    const keyed = { ...opening, requestKey: randomUUID() };
    const { incidentId } = (await open(keyed)).json as { incidentId: string };
    const moved = { ...INCIDENT_UPDATE, incidentId, state: "identified" };
    const update = { method: "POST", headers, body: moved };
    expect((await send(state, "/api/v1/ops/incidents/updates", update)).status).toBe(200);
    expect(await open(keyed)).toMatchObject({
      status: 200,
      json: { incidentId, state: "identified" },
    });
  });

  it("teacher.questionnaire-manual-responses.post adds one sheet", async () => {
    const id = "teacher.questionnaire-manual-responses.post";
    const form = "/api/v1/teacher/questionnaires/b0000000-0000-4000-8000-000000000001";
    const { state, headers, post } = await poster("nastavnik", `${form}/responses/manual`);
    const sheets = async () => {
      const response = await send(state, `${form}/export`, { headers });
      return (response.json as { responseCount: number }).responseCount;
    };
    const answers = (value: number) => ({
      answers: [{ questionId: "b1000000-0000-4000-8000-000000000002", value }],
    });
    const before = await sheets();
    const requestKey = randomUUID();

    const first = await post({ ...answers(4), requestKey });
    expect(contractProblems(id, first)).toEqual([]);
    expect(first.status).toBe(204);
    const again = await post({ ...answers(4), requestKey: requestKey.toUpperCase() });
    expect(again.status).toBe(204);
    expect(await sheets()).toBe(before + 1);

    expect((await post({ ...answers(3), requestKey })).status).toBe(409);
    expect(await sheets()).toBe(before + 1);

    expect((await post(answers(4))).status).toBe(204);
    expect(await sheets()).toBe(before + 2);
  });
});
