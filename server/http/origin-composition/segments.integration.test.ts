// The ranges of origin of a revision (work.origin-segments.get, SRV-KARTA-RASPON)
// on a real server with the real pipeline, over a fake withActor: the vectors of
// the contract, the revision handed to the RPC, a query that is not exactly
// ?revision=n refused before the database, and 503 for a row the contract does
// not allow. All values are invented.
import { readFileSync } from "node:fs";

import { afterEach, describe, expect, it } from "vitest";

import { SECOND_FACTOR_VECTOR } from "../../contracts/index.ts";
import type { ActorTransaction, WithActor } from "../../database/index.ts";
import { createDatabases, createLayers, type Running, startServer } from "../index.ts";
import { withRefs } from "../../../test-support/work-ref/index.ts";

import { createOriginCompositionRoutesFor } from "./index.ts";

type Segment = {
  blockId: string;
  start: number;
  end: number;
  kind: string;
  segmentRef: string | null;
  unknownInput?: true;
  note?: number;
};
type LektaEdit = { blockId: string; start: number; end: number; before: string };
type Vector = {
  name: string;
  request: {
    params: Record<string, string>;
    query?: Record<string, string>;
    headers?: Record<string, string>;
  };
  response: {
    status: number;
    body: { revision?: number | null; segments?: Segment[]; lektaEdits?: LektaEdit[] } & Record<
      string,
      unknown
    >;
  };
};
const VECTORS = (
  JSON.parse(
    readFileSync(
      new URL("../../contracts/vectors/work.origin-segments.get.json", import.meta.url),
      "utf8",
    ),
  ) as { vectors: Vector[] }
).vectors.filter((v) => v.name !== SECOND_FACTOR_VECTOR);
const COOKIE = { cookie: "__Host-ductus_session=izmisljeni-token-rada-000000000000000000001" };
const BLOCK = "1b0c2d3e-4f50-4a61-8b72-0c1d2e3f4a51";

let running: Running | undefined;
const seen: (readonly unknown[] | undefined)[] = [];
/** The rows of a statement; the Lekta changes are read with their own (PODRIJETLO-LEKTA-SRV). */
let answer: (text: string) => unknown = () => [];

/** Rows as app.work_origin_segments returns them; the revision a bigint string, and a
 * range marked unknownInput stored as the kind unknown_input (ORIG-VRSTA-SRV). */
const rowsOf = (revision: number, segments: readonly Segment[]) =>
  segments.map((s) => ({
    revision: String(revision),
    blockId: s.blockId,
    start: s.start,
    end: s.end,
    kind: s.unknownInput ? "unknown_input" : s.kind,
    segmentRef: s.segmentRef,
    ...(s.note === undefined ? {} : { note: s.note }),
  }));
const sqlError = (code: string) => Object.assign(new Error("izmisljena greska"), { code });

async function start(notes = false): Promise<string> {
  const withActor = (async (_token, fn) => {
    const tx: ActorTransaction = {
      async query(text, values) {
        seen.push(values);
        const rows = answer(text);
        if (rows instanceof Error) throw rows;
        return { rows: rows as never[], rowCount: 0 };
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
  answer = () => [];
  await running?.close();
  running = undefined;
});

const isLekta = (text: string) => text.includes("app.work_lekta_edits");

function answerOf(v: Vector): (text: string) => unknown {
  const { status, body } = v.response;
  if (status === 200) {
    return (text) =>
      isLekta(text) ? body.lektaEdits : body.revision ? rowsOf(body.revision, body.segments!) : [];
  }
  if (status === 404) return () => sqlError("ZD403");
  if (status === 422) return () => sqlError("ZD422");
  return () => sqlError("XX000");
}

const urlOf = (base: string, v: Vector) =>
  `${base}/works/${v.request.params.documentId}/origin-segments` +
  (v.request.query ? `?${new URLSearchParams(v.request.query).toString()}` : "");

describe("work.origin-segments.get", () => {
  it.each(VECTORS.map((v) => [v.name, v] as const))("vector %s", async (_name, v) => {
    answer = answerOf(v);
    const base = await start(v.name === "with-notes");
    const got = await fetch(urlOf(base, v), { headers: v.request.headers ?? {} });
    expect(got.status).toBe(v.response.status);
    const body = (await got.json()) as Record<string, unknown>;
    if (v.response.status < 300) expect(body).toEqual(v.response.body);
    else expect(body).toEqual({ ...v.response.body, requestId: got.headers.get("x-request-id") });
  });

  // ED-POB-37: without the setting the bytes of the answer are those of before,
  // and the ranges are read with the statement of before, which knows no note.
  it("without the setting answers the same bytes as before, from the read without notes", async () => {
    const texts: string[] = [];
    answer = (text) => {
      texts.push(text);
      return isLekta(text)
        ? []
        : rowsOf(4, [
            { blockId: BLOCK, start: 0, end: 9, kind: "typed", segmentRef: null },
            { blockId: BLOCK, start: 9, end: 20, kind: "x", segmentRef: null, unknownInput: true },
          ]);
    };
    const base = await start();
    const got = await fetch(`${base}/works/izmisljeni-rad-0001/origin-segments`, {
      headers: COOKIE,
    });
    expect(await got.text()).toBe(
      `{"revision":4,"segments":[{"blockId":"${BLOCK}","start":0,"end":9,"kind":"typed","segmentRef":null},{"blockId":"${BLOCK}","start":9,"end":20,"kind":"pasted_unknown","segmentRef":null,"unknownInput":true}],"lektaEdits":[]}`,
    );
    expect(texts[0]).toContain("app.work_origin_segments(");
    expect(texts.join()).not.toContain("note");
  });

  it("with the setting reads the ranges with their notes; one of a block has no note", async () => {
    const texts: string[] = [];
    answer = (text) => {
      texts.push(text);
      return isLekta(text)
        ? []
        : [
            {
              ...rowsOf(4, [
                { blockId: BLOCK, start: 0, end: 9, kind: "typed", segmentRef: null },
              ])[0],
              note: null,
            },
            ...rowsOf(4, [
              {
                blockId: BLOCK,
                start: 0,
                end: 5,
                kind: "x",
                segmentRef: null,
                unknownInput: true,
                note: 2,
              },
            ]),
          ];
    };
    const base = await start(true);
    const got = await fetch(`${base}/works/izmisljeni-rad-0001/origin-segments`, {
      headers: COOKIE,
    });
    expect(((await got.json()) as { segments: unknown }).segments).toEqual([
      { blockId: BLOCK, start: 0, end: 9, kind: "typed", segmentRef: null },
      {
        blockId: BLOCK,
        start: 0,
        end: 5,
        kind: "pasted_unknown",
        segmentRef: null,
        note: 2,
        unknownInput: true,
      },
    ]);
    expect(texts[0]).toContain("app.work_origin_segments_notes(");
  });

  it("hands the revision asked to the RPC, and null without one", async () => {
    const base = await start();
    await fetch(`${base}/works/izmisljeni-rad-0001/origin-segments?revision=12`, {
      headers: COOKIE,
    });
    await fetch(`${base}/works/izmisljeni-rad-0001/origin-segments`, { headers: COOKIE });
    expect(seen).toEqual([
      ["izmisljeni-rad-0001", "12"],
      ["izmisljeni-rad-0001", null],
    ]);
  });

  it.each([
    ["a negative revision", "revision=-1"],
    ["a fraction", "revision=1.5"],
    ["a leading zero", "revision=07"],
    ["a revision above 2^53-1", "revision=9999999999999999"],
    ["a second key", "revision=1&kind=typed"],
    ["another key", "from=1"],
    ["the revision twice", "revision=1&revision=2"],
  ])("%s is 422 and the database is not asked", async (_name, query) => {
    const base = await start();
    const got = await fetch(`${base}/works/izmisljeni-rad-0001/origin-segments?${query}`, {
      headers: COOKIE,
    });
    expect(got.status).toBe(422);
    expect(seen).toEqual([]);
  });

  it.each([
    ["a kind outside the list", { kind: "dictated" }],
    ["an empty range", { start: 5, end: 5 }],
    ["a block that is not a node id", { blockId: "odlomak-1" }],
    ["a revision that is not a number", { revision: "Izmisljeni" }],
  ])("a row with %s is 503, never sent", async (_name, change) => {
    answer = () => [
      {
        ...rowsOf(4, [{ blockId: BLOCK, start: 0, end: 9, kind: "typed", segmentRef: null }])[0],
        ...change,
      },
    ];
    const base = await start();
    const got = await fetch(`${base}/works/izmisljeni-rad-0001/origin-segments`, {
      headers: COOKIE,
    });
    expect(got.status).toBe(503);
    expect(await got.text()).not.toMatch(/dictated|Izmisljeni|odlomak/);
  });

  // ORIG-VRSTA-SRV: the stored kind unknown_input is read as pasted_unknown with
  // unknownInput true, never as its own kind; a row without it keeps its old shape.
  it("reads unknown_input as pasted_unknown with unknownInput, never as a kind", async () => {
    answer = (text) =>
      isLekta(text)
        ? []
        : [
            ...rowsOf(4, [{ blockId: BLOCK, start: 0, end: 9, kind: "typed", segmentRef: null }]),
            {
              ...rowsOf(4, [{ blockId: BLOCK, start: 9, end: 20, kind: "x", segmentRef: null }])[0],
              kind: "unknown_input",
            },
            ...rowsOf(4, [
              { blockId: BLOCK, start: 20, end: 30, kind: "pasted_unknown", segmentRef: null },
            ]),
          ];
    const base = await start();
    const got = await fetch(`${base}/works/izmisljeni-rad-0001/origin-segments`, {
      headers: COOKIE,
    });
    expect(got.status).toBe(200);
    const text = await got.text();
    expect(text).not.toContain("unknown_input");
    expect(JSON.parse(text)).toEqual({
      revision: 4,
      segments: [
        { blockId: BLOCK, start: 0, end: 9, kind: "typed", segmentRef: null },
        {
          blockId: BLOCK,
          start: 9,
          end: 20,
          kind: "pasted_unknown",
          segmentRef: null,
          unknownInput: true,
        },
        { blockId: BLOCK, start: 20, end: 30, kind: "pasted_unknown", segmentRef: null },
      ],
      lektaEdits: [],
    });
  });

  // PODRIJETLO-LEKTA-SRV: the Lekta changes of the revision answered, read with
  // its number; a change the contract does not allow is 503 and leaks nothing.
  it("answers the Lekta changes of the revision it answers", async () => {
    const lekta = [
      { blockId: BLOCK, start: 4, end: 9, before: "kuca" },
      { blockId: BLOCK, start: 12, end: 12, before: "je je" },
      { blockId: BLOCK, start: 20, end: 22, before: "\u{1F600}x" },
    ];
    answer = (text) =>
      isLekta(text)
        ? lekta
        : rowsOf(6, [{ blockId: BLOCK, start: 0, end: 40, kind: "typed", segmentRef: null }]);
    const base = await start();
    const got = await fetch(`${base}/works/izmisljeni-rad-0001/origin-segments?revision=8`, {
      headers: COOKIE,
    });
    expect(got.status).toBe(200);
    expect(await got.json()).toEqual({
      revision: 6,
      segments: [{ blockId: BLOCK, start: 0, end: 40, kind: "typed", segmentRef: null }],
      lektaEdits: lekta,
    });
    expect(seen).toEqual([
      ["izmisljeni-rad-0001", "8"],
      ["izmisljeni-rad-0001", "6"],
    ]);
  });

  it("answers 503 for a Lekta change the contract does not allow", async () => {
    answer = (text) =>
      isLekta(text)
        ? [{ blockId: BLOCK, start: 9, end: 4, before: "Izmisljeni" }]
        : rowsOf(6, [{ blockId: BLOCK, start: 0, end: 40, kind: "typed", segmentRef: null }]);
    const base = await start();
    const got = await fetch(`${base}/works/izmisljeni-rad-0001/origin-segments`, {
      headers: COOKIE,
    });
    expect(got.status).toBe(503);
    expect(await got.text()).not.toMatch(/Izmisljeni/);
  });
});
