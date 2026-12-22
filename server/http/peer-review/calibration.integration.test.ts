import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";

import type { ActorTransaction, WithActor } from "../../database/index.ts";

import { createDatabases, createLayers, startServer, type Running } from "../index.ts";
import { createPeerReviewRoutesFor } from "./index.ts";

// SRV-V19-KALIBRACIJA-SRV: the routes of the calibration samples and of the
// usefulness of a review over a scripted database: shape checks, the refusals of
// the RPCs and the reasons they become, and what a reviewer and an author read.
// Who may do what is the database's (db/main/tests/383-peer-review-calibration.sql).
// Everything here is invented.
const ORIGIN = "https://ductura.example.invalid";
const TOKEN = "t".repeat(43);
const ASSIGNMENT = "00000000-0000-4000-8000-0000000020a1";
const ROUND = "00000000-0000-4000-8000-0000000020b1";
const TASK = "00000000-0000-4000-8000-0000000020c1";
const REVIEW = "00000000-0000-4000-8000-0000000020e1";
const REVIEWER = "00000000-0000-4000-8000-0000000020d1";
const AUTHOR = "00000000-0000-4000-8000-0000000020d2";
const WORK = "00000000-0000-4000-8000-0000000020f1";
const SAMPLE = "00000000-0000-4000-8000-0000000020a5";
const query = vi.fn<(sql: string, values?: readonly unknown[]) => unknown[]>();
const withActor: WithActor = (token, run) =>
  run({
    query: async (sql, values) => {
      expect(token).toBe(TOKEN);
      const rows = sql.includes("identity.touch_current_session") ? [] : query(sql, values);
      return { rows, rowCount: rows.length };
    },
  } as ActorTransaction);
const refuse = (code: string, message = "refused") => Object.assign(new Error(message), { code });

let running: Running;
beforeAll(async () => {
  running = await startServer({
    host: "127.0.0.1",
    port: 0,
    databases: createDatabases(),
    layers: createLayers({ expectedOrigin: ORIGIN }),
    routes: createPeerReviewRoutesFor({ withActor }),
  });
});
afterAll(async () => {
  await running.close();
});
beforeEach(() => {
  query.mockReset();
});

function call(
  path: string,
  options: { method?: string; body?: unknown; cookie?: string; contentType?: string } = {},
) {
  const { method = options.body === undefined ? "GET" : "POST", body, cookie = TOKEN } = options;
  return fetch(`http://127.0.0.1:${running.port}${path}`, {
    method,
    headers: {
      ...(cookie ? { cookie: `__Host-ductus_session=${cookie}` } : {}),
      origin: ORIGIN,
      "sec-fetch-site": "same-origin",
      "content-type": options.contentType ?? "application/json",
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}
const problem = async (response: Response) => ({
  status: response.status,
  code: ((await response.json()) as { code: string }).code,
});
const TEACHER = `/api/v1/teacher/assignments/${ASSIGNMENT}/peer-review`;
const STUDENT = `/api/v1/student/assignments/${ASSIGNMENT}/peer-review`;
const RUBRICS = [
  { key: "clarity", label: "Jasnoća" },
  { key: "sources", label: "Izvori" },
];
const SAMPLE_BODY = {
  title: "Probni primjer",
  text: "Probni odlomak o jeseni.",
  levels: [
    { key: "clarity", level: 4 },
    { key: "sources", level: 2 },
  ],
};
const COMPARED = [
  { key: "clarity", own: 2, teacher: 4, difference: 2 },
  { key: "sources", own: 2, teacher: 2, difference: 0 },
];
const ROW_LEVELS = {
  ownLevels: { clarity: 2, sources: 2 },
  teacherLevels: { clarity: 4, sources: 2 },
  deviation: { clarity: 2, sources: 0 },
};

it("answers a missing session with 401 and never reads the database", async () => {
  expect((await call(`${TEACHER}/calibration`, { cookie: "" })).status).toBe(401);
  expect((await call(`${STUDENT}/calibration`, { cookie: "" })).status).toBe(401);
  expect(
    (await call(`${TEACHER}/calibration-samples`, { body: SAMPLE_BODY, cookie: "" })).status,
  ).toBe(401);
  expect(query).not.toHaveBeenCalled();
});

it("reads a malformed assignment, sample or review in the path as the same 404, without the database", async () => {
  for (const path of [
    "/api/v1/teacher/assignments/not-an-id/peer-review/calibration",
    "/api/v1/student/assignments/not-an-id/peer-review/calibration",
  ]) {
    expect(await problem(await call(path))).toEqual({ status: 404, code: "not_found" });
  }
  expect(
    await problem(
      await call(`${STUDENT}/calibration/not-an-id/rating`, {
        body: { levels: SAMPLE_BODY.levels },
      }),
    ),
  ).toEqual({ status: 404, code: "not_found" });
  expect(
    await problem(await call(`${STUDENT}/reviews/not-an-id/usefulness`, { body: { level: 3 } })),
  ).toEqual({ status: 404, code: "not_found" });
  expect(query).not.toHaveBeenCalled();
});

it("refuses a bad body before the database", async () => {
  for (const bad of [
    {},
    { ...SAMPLE_BODY, levels: [] },
    { ...SAMPLE_BODY, levels: [{ key: "clarity", level: 6 }] },
    { ...SAMPLE_BODY, levels: [{ key: "clarity", level: 0 }] },
    { ...SAMPLE_BODY, text: " \n" },
    { ...SAMPLE_BODY, extra: 1 },
  ]) {
    expect((await call(`${TEACHER}/calibration-samples`, { body: bad })).status).toBe(422);
  }
  for (const bad of [{}, { levels: [] }, { levels: [{ key: "clarity", level: 7 }] }]) {
    expect((await call(`${STUDENT}/calibration/${SAMPLE}/rating`, { body: bad })).status).toBe(422);
  }
  for (const bad of [{}, { level: 0 }, { level: 6 }, { level: 2.5 }, { level: 3, extra: 1 }]) {
    expect((await call(`${STUDENT}/reviews/${REVIEW}/usefulness`, { body: bad })).status).toBe(422);
  }
  expect(
    (
      await call(`${STUDENT}/reviews/${REVIEW}/usefulness`, {
        body: { level: 3 },
        contentType: "text/plain",
      })
    ).status,
  ).toBe(415);
  expect(query).not.toHaveBeenCalled();
});

it("adds a sample with the levels as one object by rubric key", async () => {
  query.mockReturnValueOnce([{ sampleId: SAMPLE }]);
  const answer = await call(`${TEACHER}/calibration-samples`, { body: SAMPLE_BODY });
  expect(answer.status).toBe(201);
  expect(await answer.json()).toEqual({ sampleId: SAMPLE });
  expect(query.mock.calls[0]?.[1]).toEqual([
    ASSIGNMENT,
    SAMPLE_BODY.title,
    SAMPLE_BODY.text,
    JSON.stringify({ clarity: 4, sources: 2 }),
  ]);
});

it("refuses a repeated rubric key as invalid input instead of keeping one level", async () => {
  const levels = [
    { key: "clarity", level: 4 },
    { key: "clarity", level: 1 },
  ];
  expect(
    await problem(
      await call(`${TEACHER}/calibration-samples`, { body: { ...SAMPLE_BODY, levels } }),
    ),
  ).toEqual({
    status: 422,
    code: "invalid_input",
  });
  expect((await call(`${STUDENT}/calibration/${SAMPLE}/rating`, { body: { levels } })).status).toBe(
    422,
  );
  expect(query).not.toHaveBeenCalled();
});

it("turns the refusals of the database into their reasons, and an undeclared one into 503", async () => {
  const cases: [string, string, number, string][] = [
    ["ZD404", "not found", 404, "not_found"],
    ["ZD422", "invalid input", 422, "invalid_input"],
    ["ZD409", "conflict", 409, "conflict"],
    ["ZD409", "closed", 409, "closed"],
    ["ZD409", "already_reviewed", 503, "unavailable"],
    ["XX000", "boom", 503, "unavailable"],
  ];
  for (const [code, message, status, reason] of cases) {
    query.mockImplementationOnce(() => {
      throw refuse(code, message);
    });
    expect(
      await problem(
        await call(`${STUDENT}/calibration/${SAMPLE}/rating`, {
          body: { levels: SAMPLE_BODY.levels },
        }),
      ),
    ).toEqual({ status, code: reason });
  }
  query.mockImplementationOnce(() => {
    throw refuse("ZD409", "conflict");
  });
  expect(
    await problem(await call(`${STUDENT}/reviews/${REVIEW}/usefulness`, { body: { level: 3 } })),
  ).toEqual({ status: 409, code: "conflict" });
});

it("gives the reviewer the samples without the teacher's levels until they have rated", async () => {
  query.mockReturnValueOnce([
    {
      sampleId: SAMPLE,
      ord: 1,
      title: "Probni primjer",
      body: "Probni odlomak.",
      rubrics: RUBRICS,
      ownLevels: null,
      // A row that carried the teacher's levels for an unrated sample must not reach the answer.
      teacherLevels: { clarity: 4, sources: 2 },
      deviation: { clarity: 2, sources: 0 },
    },
    { ...ROW_LEVELS, sampleId: REVIEW, ord: 2, title: "Drugi", body: "Tekst.", rubrics: RUBRICS },
  ]);
  query.mockReturnValueOnce([{ taskId: TASK, level: 4 }]);
  const answer = await call(`${STUDENT}/calibration`);
  expect(answer.status).toBe(200);
  const json = (await answer.json()) as { samples: { rated: unknown }[]; usefulness: unknown[] };
  expect(json.samples[0]?.rated).toBeNull();
  expect(json.samples[1]?.rated).toEqual({ levels: COMPARED });
  expect(json.usefulness).toEqual([{ taskId: TASK, level: 4 }]);
  expect(JSON.stringify(json.samples[0])).not.toContain("teacher");
  for (const forbidden of [AUTHOR, REVIEWER, WORK])
    expect(JSON.stringify(json)).not.toContain(forbidden);
});

it("gives the levels beside the teacher's at once after a rating", async () => {
  query.mockReturnValueOnce([{ sampleId: SAMPLE, ...ROW_LEVELS }]);
  const answer = await call(`${STUDENT}/calibration/${SAMPLE}/rating`, {
    body: { levels: [...SAMPLE_BODY.levels].reverse().map((c) => ({ ...c, level: 2 })) },
  });
  expect(answer.status).toBe(201);
  expect(await answer.json()).toEqual({
    sampleId: SAMPLE,
    levels: [
      { key: "sources", own: 2, teacher: 2, difference: 0 },
      { key: "clarity", own: 2, teacher: 4, difference: 2 },
    ],
  });
  expect(query.mock.calls[0]?.[1]).toEqual([
    ASSIGNMENT,
    SAMPLE,
    JSON.stringify({ sources: 2, clarity: 2 }),
  ]);
});

it("refuses a deviation that is not the difference of the levels (503)", async () => {
  query.mockReturnValueOnce([
    { sampleId: SAMPLE, ...ROW_LEVELS, deviation: { clarity: 1, sources: 0 } },
  ]);
  expect(
    await problem(
      await call(`${STUDENT}/calibration/${SAMPLE}/rating`, {
        body: { levels: SAMPLE_BODY.levels },
      }),
    ),
  ).toEqual({ status: 503, code: "unavailable" });
});

it("rates the usefulness of a review once", async () => {
  query.mockReturnValueOnce([{ reviewId: REVIEW }]);
  const answer = await call(`${STUDENT}/reviews/${REVIEW}/usefulness`, { body: { level: 5 } });
  expect(answer.status).toBe(201);
  expect(await answer.json()).toEqual({ reviewId: REVIEW });
  expect(query.mock.calls[0]?.[1]).toEqual([ASSIGNMENT, REVIEW, 5]);
});

const PERSON = (id: string, given: string | null, family: string | null) => ({
  reviewerId: id,
  reviewerGivenName: given,
  reviewerFamilyName: family,
});
const ROUND_ROW = {
  roundId: ROUND,
  rubrics: RUBRICS,
  state: "open",
  submittedWorks: 5,
  minSubmissions: 5,
};
const OVERVIEW_ROWS = [
  {
    part: "sample",
    sampleId: SAMPLE,
    title: "Probni primjer",
    body: "Probni odlomak.",
    teacherLevels: { clarity: 4, sources: 2 },
  },
  { part: "calibration", sampleId: SAMPLE, ...PERSON(REVIEWER, "Ana", "Probna"), ...ROW_LEVELS },
  {
    part: "calibration",
    sampleId: SAMPLE,
    ...PERSON(AUTHOR, "Boris", "Probni"),
    ownLevels: null,
    deviation: null,
  },
  { part: "usefulness", reviewId: REVIEW, ...PERSON(REVIEWER, "Ana", "Probna"), level: 3 },
  { part: "usefulness", reviewId: WORK, ...PERSON(AUTHOR, "Boris", "Probni"), level: null },
];

it("gives the teacher a list of facts: samples, one line per reviewer, usefulness by reviewer", async () => {
  query.mockReturnValueOnce([ROUND_ROW]);
  query.mockReturnValueOnce(OVERVIEW_ROWS);
  const answer = await call(`${TEACHER}/calibration`);
  expect(answer.status).toBe(200);
  const json = (await answer.json()) as Record<string, unknown>;
  expect(json).toEqual({
    rubrics: RUBRICS,
    samples: [
      {
        sampleId: SAMPLE,
        title: "Probni primjer",
        text: "Probni odlomak.",
        levels: SAMPLE_BODY.levels,
      },
    ],
    ratings: [
      {
        sampleId: SAMPLE,
        reviewer: { id: REVIEWER, givenName: "Ana", familyName: "Probna" },
        rated: { levels: COMPARED },
      },
      {
        sampleId: SAMPLE,
        reviewer: { id: AUTHOR, givenName: "Boris", familyName: "Probni" },
        rated: null,
      },
    ],
    usefulness: [
      {
        reviewId: REVIEW,
        reviewer: { id: REVIEWER, givenName: "Ana", familyName: "Probna" },
        level: 3,
      },
      {
        reviewId: WORK,
        reviewer: { id: AUTHOR, givenName: "Boris", familyName: "Probni" },
        level: null,
      },
    ],
  });
  // No sum, mean or rank is ever in the answer.
  expect(Object.keys(json).sort()).toEqual(["ratings", "rubrics", "samples", "usefulness"]);
});

it("gives the teacher an empty calibration without a round", async () => {
  query.mockReturnValueOnce([{ ...ROUND_ROW, roundId: null, rubrics: null }]);
  query.mockReturnValueOnce([]);
  const answer = await call(`${TEACHER}/calibration`);
  expect(await answer.json()).toEqual({ rubrics: [], samples: [], ratings: [], usefulness: [] });
});

it("fails (503) for a reviewer without a name instead of showing an anonymous one", async () => {
  query.mockReturnValueOnce([ROUND_ROW]);
  query.mockReturnValueOnce([
    OVERVIEW_ROWS[0],
    { part: "calibration", sampleId: SAMPLE, ...PERSON(REVIEWER, null, null), ...ROW_LEVELS },
  ]);
  expect((await call(`${TEACHER}/calibration`)).status).toBe(503);
});

// ARH-S9b: a key as a client may write it, and as it reaches the port or the query.
const KEY = "0F0F0F0F-0000-4000-8000-0000000000AB";
const STORED_KEY = "0f0f0f0f-0000-4000-8000-0000000000ab";

it("ARH-S9b: adds a sample with the request key; other content under it is 409", async () => {
  const path = `${TEACHER}/calibration-samples`;
  query.mockReturnValueOnce([{ sampleId: SAMPLE }]);
  expect((await call(path, { body: { ...SAMPLE_BODY, requestKey: KEY } })).status).toBe(201);
  expect(query.mock.calls[0]?.[0]).toContain("app.add_peer_review_calibration_sample_with_key(");
  expect(query.mock.calls[0]?.[1]).toEqual([
    ASSIGNMENT,
    STORED_KEY,
    SAMPLE_BODY.title,
    SAMPLE_BODY.text,
    JSON.stringify({ clarity: 4, sources: 2 }),
  ]);

  query.mockImplementationOnce(() => {
    throw refuse("ZD409", "conflict");
  });
  expect(await problem(await call(path, { body: { ...SAMPLE_BODY, requestKey: KEY } }))).toEqual({
    status: 409,
    code: "conflict",
  });

  const malformed = { ...SAMPLE_BODY, requestKey: "nije-uuid" };
  expect((await call(path, { body: malformed })).status).toBe(422);
  expect(query).toHaveBeenCalledTimes(2);
});
