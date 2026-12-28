// The shares of origin of one revision (work.origin-shares.get, ORIG-UPIS, attack
// plan Ductus#2106, OU-1a) on a real server with the real pipeline, over a fake
// withActor: the vectors of the contract, the revision handed to the RPC, a query
// that is not exactly ?revision=n refused before the database, and 503 for rows
// that do not say what their state says. All values are invented.
import { readFileSync } from "node:fs";

import { afterEach, describe, expect, it } from "vitest";

import { SECOND_FACTOR_VECTOR } from "../../contracts/index.ts";
import type { ActorTransaction, WithActor } from "../../database/index.ts";
import { createDatabases, createLayers, type Running, startServer } from "../index.ts";
import { withRefs } from "../../../test-support/work-ref/index.ts";

import { createOriginCompositionRoutesFor } from "./index.ts";

type Shares = {
  shownRevision: number;
  revision: number | null;
  state: string;
  basisCharacters: number;
  textCharacters: number | null;
  parts: { kind: string; percent: number; characters: number }[];
  countVersion?: number;
};
type Vector = {
  name: string;
  request: {
    params: Record<string, string>;
    query?: Record<string, string>;
    headers?: Record<string, string>;
  };
  response: { status: number; body: Record<string, unknown> };
};
const VECTORS = (
  JSON.parse(
    readFileSync(
      new URL("../../contracts/vectors/work.origin-shares.get.json", import.meta.url),
      "utf8",
    ),
  ) as { vectors: Vector[] }
).vectors.filter((v) => v.name !== SECOND_FACTOR_VECTOR);
const COMPLETE = VECTORS.find((v) => v.name === "complete")!;
const COOKIE = COMPLETE.request.headers!;

let running: Running | undefined;
const seen: (readonly unknown[] | undefined)[] = [];
let answer: unknown = [];

const big = (value: number | null) => (value === null ? null : String(value));
/** Rows as app.work_origin_shares_counted returns them: bigint and numeric are strings. */
const rowsOf = (shares: Shares) =>
  shares.parts.map((part) => ({
    kind: part.kind,
    percent: String(part.percent),
    characters: String(part.characters),
    shownRevision: big(shares.shownRevision),
    revision: big(shares.revision),
    state: shares.state,
    basisCharacters: big(shares.basisCharacters),
    textCharacters: big(shares.textCharacters),
    countVersion: shares.countVersion ?? (shares.revision === null ? null : 1),
  }));
const sqlError = (code: string) => Object.assign(new Error("izmisljena greska"), { code });

async function start(notes = false): Promise<string> {
  const withActor = (async (_token, fn) => {
    const tx: ActorTransaction = {
      async query(_text, values) {
        seen.push(values);
        if (answer instanceof Error) throw answer;
        return { rows: answer as never[], rowCount: 0 };
      },
    };
    return fn(tx);
  }) as WithActor;
  running = await startServer({
    host: "127.0.0.1",
    port: 0,
    databases: createDatabases(),
    layers: createLayers({ expectedOrigin: "https://ductura.example.invalid" }),
    routes: createOriginCompositionRoutesFor(
      { withActor: withRefs(withRefs(withActor)) },
      null,
      notes,
    ),
  });
  return `http://127.0.0.1:${running.port}/api/v1`;
}

afterEach(async () => {
  seen.length = 0;
  answer = [];
  await running?.close();
  running = undefined;
});

const get = (base: string, query = "", documentId = "izmisljeni-rad-0001") =>
  fetch(`${base}/works/${documentId}/origin-shares${query}`, { headers: COOKIE });

describe("work.origin-shares.get", () => {
  it.each(VECTORS.map((v) => [v.name, v] as const))("vector %s", async (_name, v) => {
    const { status, body } = v.response;
    const code = { 404: "ZD403", 422: "ZD422", 503: "XX000" }[status];
    answer = code === undefined ? rowsOf(COMPLETE.response.body as Shares) : sqlError(code);
    if (status === 200) answer = rowsOf(body as Shares);
    const base = await start();
    const query = v.request.query ? `?${new URLSearchParams(v.request.query).toString()}` : "";
    const got = await fetch(`${base}/works/${v.request.params.documentId}/origin-shares${query}`, {
      headers: v.request.headers ?? {},
    });
    expect(got.status).toBe(status);
    const sent = (await got.json()) as Record<string, unknown>;
    if (status === 200) expect(sent).toEqual(body);
    else expect(sent.error).toBe(body.error);
  });

  // ED-POB-37: how the text of the revision was counted, so that shares of two
  // ways of counting are not read as the same. The old answer keeps its bytes.
  it("without the setting an old record answers the same bytes as before", async () => {
    answer = rowsOf(COMPLETE.response.body as Shares);
    const base = await start();
    const { shownRevision, revision, state, basisCharacters, textCharacters, parts } = COMPLETE
      .response.body as Shares;
    expect(await (await get(base)).text()).toBe(
      JSON.stringify({
        shownRevision,
        revision,
        state,
        basisCharacters,
        textCharacters,
        parts: parts.map(({ kind, percent, characters }) => ({ kind, percent, characters })),
        comparedWithSignedRecord: false,
      }),
    );
  });

  it("says how a record was counted: with the setting always, without it when notes count", async () => {
    const count = async (base: string) =>
      ((await (await get(base)).json()) as { countVersion?: number }).countVersion;
    answer = rowsOf(COMPLETE.response.body as Shares);
    let base = await start(true);
    expect(await count(base)).toBe(1);
    answer = rowsOf({ ...(COMPLETE.response.body as Shares), countVersion: 2 });
    expect(await count(base)).toBe(2);
    await running?.close();
    base = await start();
    expect(await count(base)).toBe(2);
  });

  it("hands the asked revision to the RPC, and none without the query", async () => {
    answer = rowsOf(COMPLETE.response.body as Shares);
    const base = await start();
    expect((await get(base)).status).toBe(200);
    expect((await get(base, "?revision=7")).status).toBe(200);
    expect(seen).toEqual([
      ["izmisljeni-rad-0001", null],
      ["izmisljeni-rad-0001", "7"],
    ]);
  });

  it.each(["?revision=", "?revision=-1", "?revision=1.5", "?revision=1&revision=2", "?rev=1"])(
    "the query %s is 422 before the database",
    async (query) => {
      const base = await start();
      expect((await get(base, query)).status).toBe(422);
      expect(seen).toEqual([]);
    },
  );

  it("a malformed work is the 404 of an unknown one, before the database", async () => {
    const base = await start();
    expect((await get(base, "", "%00")).status).toBe(404);
    expect(seen).toEqual([]);
  });

  it.each([
    ["a complete text with a part missing", { basisCharacters: 1200 }],
    ["shares without a recorded revision", { revision: null }],
    ["a state outside the list", { state: "covered" }],
  ])("answers 503 for %s", async (_name, change) => {
    answer = rowsOf({ ...(COMPLETE.response.body as Shares), ...change });
    const base = await start();
    expect((await get(base)).status).toBe(503);
  });
});
