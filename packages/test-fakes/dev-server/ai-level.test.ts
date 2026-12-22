// The faculty's AI levels on the dev fake server: a level is refused where the
// real server's database refuses it (app.ai_level_create and app.ai_level_rename,
// 20261226100000), and nothing is stored then. All values are invented.
import { expect, it } from "vitest";

import { createState } from "./index.ts";
import { contractProblems, send, signIn } from "./testing.ts";

const ORIGIN = { origin: "http://127.0.0.1:4010", "sec-fetch-site": "same-origin" };
const URL = "/api/v1/institution/ai-levels";
const LEVEL = {
  key: "jezik",
  nameHr: "Jezična pomoć",
  nameEn: "Language help",
  descriptionHr: "Prvi redak.\nDrugi redak.",
  descriptionEn: "Proofreading and translation only.",
  aiPolicy: "partially_allowed",
  aiPurposes: ["translation", "proofreading"] as string[] | null,
  lektaAllowed: true,
  aiTextWithDeclaration: false,
  declarationRequired: true,
};

async function setUp() {
  const state = createState();
  const admin = { ...(await signIn(state, "administrator")), ...ORIGIN };
  const post = async (change: Partial<typeof LEVEL>) => {
    const got = await send(state, URL, {
      method: "POST",
      headers: admin,
      body: { ...LEVEL, ...change },
    });
    if (got.status === 200) expect(contractProblems("institution.ai-levels.post", got)).toEqual([]);
    return got;
  };
  const levels = async () => {
    const got = await send(state, URL, { headers: admin });
    expect(contractProblems("institution.ai-levels.get", got)).toEqual([]);
    return (got.json as { levels: (typeof LEVEL)[] }).levels;
  };
  return { state, admin, post, levels };
}

it.each([
  ["prohibited with a purpose", { aiPolicy: "prohibited", aiPurposes: ["proofreading"] }],
  [
    "prohibited with AI text",
    { aiPolicy: "prohibited", aiPurposes: null, aiTextWithDeclaration: true },
  ],
  ["partially allowed with no purpose", { aiPurposes: [] }],
  ["encouraged with no purpose", { aiPolicy: "encouraged", aiPurposes: [] }],
  ["a purpose named twice", { aiPurposes: ["proofreading", "proofreading"] }],
  ["a name with a line break", { nameHr: "Jezična\npomoć" }],
  ["a blank name", { nameEn: "\u00A0" }],
  ["a name with a zero-width space", { nameHr: "a\u200Bb" }],
  ["a name with NUL", { nameHr: "a\u0000b" }],
  ["a description with a tab", { descriptionHr: "a\tb" }],
  ["a description with a lone surrogate", { descriptionEn: "a\uD83Db" }],
])("refuses %s with 422 and stores nothing", async (_name, change) => {
  const { post, levels } = await setUp();
  expect((await post(change)).status).toBe(422);
  expect(await levels()).toHaveLength(3);
});

it("stores a consistent mapping, a prohibiting level always without purposes", async () => {
  const { post, levels } = await setUp();
  expect((await post({})).json).toEqual({ created: true });
  const strict = { key: "strogo", aiPolicy: "prohibited", aiPurposes: [] };
  expect((await post(strict)).json).toEqual({ created: true });
  expect((await post({ ...strict, aiPurposes: null })).json).toEqual({ created: false });
  expect((await post({ key: "slobodno", aiPolicy: "encouraged", aiPurposes: null })).json).toEqual({
    created: true,
  });
  expect((await levels()).slice(3).map((l) => [l.key, l.aiPurposes])).toEqual([
    ["jezik", ["proofreading", "translation"]],
    ["strogo", null],
    ["slobodno", null],
  ]);
});

it("refuses a wrong text of a rename before it looks for the level", async () => {
  const { state, admin } = await setUp();
  const { nameHr, nameEn, descriptionHr, descriptionEn } = LEVEL;
  const names = { nameHr, nameEn, descriptionHr, descriptionEn };
  const put = async (key: string, change: Partial<typeof names>) =>
    (
      await send(state, `${URL}/${key}`, {
        method: "PUT",
        headers: admin,
        body: { ...names, ...change },
      })
    ).status;
  expect(await put("encouraged", { nameHr: "a\u200Bb" })).toBe(422);
  expect(await put("nema", { descriptionHr: " " })).toBe(422);
  expect(await put("nema", {})).toBe(404);
  expect(await put("encouraged", {})).toBe(200);
});

it("answers a query of the read with 422 before it asks who reads", async () => {
  const { state } = await setUp();
  const student = await signIn(state, "student");
  expect((await send(state, `${URL}?faculty=demo`, { headers: student })).status).toBe(422);
  expect((await send(state, URL, { headers: student })).status).toBe(403);
});
