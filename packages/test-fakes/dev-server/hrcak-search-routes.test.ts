// HR-1 on the dev fake server (D-340, attack plan Ductus#2085; the numbers are
// its items): the order of the refusals, the switch and the folding of letters.
import { expect, it } from "vitest";

import { type AccountKey, createState, type State } from "./index.ts";
import { contractProblems, send, signIn } from "./testing.ts";

const PATH = "/api/v1/sources/hrcak/search";

async function search(state: State, as: AccountKey | null, query: string) {
  const headers = as === null ? {} : await signIn(state, as);
  return send(state, PATH, { headers, body: { query } });
}
const titles = (answer: { json: unknown }) =>
  (answer.json as { results: { source: { title: string } }[] }).results.map((r) => r.source.title);

it("is off by default: 401, then 403, then unavailable (3.1, 3.4, 7.1, 7.2)", async () => {
  const state = createState();
  for (const [as, status, code] of [
    [null, 401, "unauthorized"],
    ["nastavnik", 403, "forbidden"],
    ["administrator", 403, "forbidden"],
    ["bez-uloge", 403, "forbidden"],
    ["student", 503, "unavailable"],
  ] as const) {
    const answer = await search(state, as, "tema");
    expect(answer.status, String(as)).toBe(status);
    expect(answer.json).toMatchObject({ code });
  }
});

it("answers a student without the right the same whether or not the search works (3.4, 7.9)", async () => {
  const bodies: unknown[] = [];
  for (const platform of [false, true]) {
    const state = createState();
    state.hrcakSearch = { institution: false, platform };
    const answer = await search(state, "student", "tema");
    expect(answer.status).toBe(403);
    bodies.push({ ...(answer.json as object), requestId: null });
  }
  expect(bodies[0]).toEqual(bodies[1]);
});

it("stops at once when the platform is switched off (3.3)", async () => {
  const state = createState();
  state.hrcakSearch.platform = true;
  expect((await search(state, "student", "tema")).status).toBe(200);
  state.hrcakSearch.platform = false;
  expect((await search(state, "student", "tema")).status).toBe(503);
});

it("finds the same articles with and without accents, in any case and composition (8.3)", async () => {
  const state = createState();
  state.hrcakSearch.platform = true;
  for (const query of [
    "skolstvu",
    "školstvu",
    "ŠKOLSTVU",
    "s\u030ckolstvu",
    "  teme   u  školstvu ",
  ]) {
    const answer = await search(state, "student", query);
    expect(titles(answer), query).toEqual(["Primjer teme u školstvu"]);
    expect(contractProblems("sources.hrcak-search.post", answer)).toEqual([]);
  }
  expect(titles(await search(state, "student", "Ana Primjer"))).toHaveLength(1);
});

it("reads the text as text and gives an empty list, not an error, for no match (8.2, 8.7)", async () => {
  const state = createState();
  state.hrcakSearch.platform = true;
  for (const query of ["%%%", "___", "'; --", '"tema" & !x', ".*.*"]) {
    const answer = await search(state, "student", query);
    expect(answer.status, query).toBe(200);
    expect(titles(answer), query).toEqual([]);
  }
});

it("refuses a text that is too short once spaces and control characters go (8.1)", async () => {
  const state = createState();
  state.hrcakSearch.platform = true;
  for (const query of [
    "ab",
    "     ",
    "\u0000\u0001\u0002\u0003",
    "a \u200b b".slice(0, 3),
    "a".repeat(301),
  ])
    expect((await search(state, "student", query)).status, JSON.stringify(query)).toBe(422);
});

it("keeps nothing of the text it was asked for (7.5)", async () => {
  const state = createState();
  state.hrcakSearch.platform = true;
  await signIn(state, "student");
  await search(state, "student", "neponovljivi upit");
  const seen = JSON.stringify(state, (_, value: unknown) =>
    value instanceof Map ? [...value] : value instanceof Set ? [...value] : value,
  );
  expect(seen).toContain("Lucija");
  expect(seen).not.toContain("neponovljivi");
});
