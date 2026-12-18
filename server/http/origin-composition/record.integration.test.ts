// The owner's write of the ranges of origin of a revision
// (work.origin-segments.post, SRV-KARTA-RASPON-RUTA) on a real server with the
// real pipeline, over a fake withActor: the success vector, the values handed to
// app.work_origin_segments_record, a body refused before the database, and the
// answers to the refusals of the database (another's work and the teacher 404, a
// second write of the revision 409). All values are invented.
import { readFileSync } from "node:fs";

import { afterEach, describe, expect, it } from "vitest";

import type { ActorTransaction, WithActor } from "../../database/index.ts";
import { createDatabases, createLayers, type Running, startServer } from "../index.ts";

import { createOriginCompositionRoutesFor } from "./index.ts";

type Vector = {
  name: string;
  request: { params: Record<string, string>; headers: Record<string, string>; body?: unknown };
  response: { status: number; body: Record<string, unknown> };
};
const VECTORS = (
  JSON.parse(
    readFileSync(
      new URL("../../contracts/vectors/work.origin-segments.post.json", import.meta.url),
      "utf8",
    ),
  ) as { vectors: Vector[] }
).vectors;
const RECORDED = VECTORS.find((v) => v.name === "recorded")!;
const HEADERS = RECORDED.request.headers;
const BLOCK = "1b0c2d3e-4f50-4a61-8b72-0c1d2e3f4a51";
const BODY = { revision: 4, segments: [{ blockId: BLOCK, start: 0, end: 9, kind: "typed" }] };

let running: Running | undefined;
const seen: (readonly unknown[] | undefined)[] = [];
let answer: () => unknown = () => [];

const sqlError = (code: string) => Object.assign(new Error("izmisljena greska"), { code });

async function start(): Promise<string> {
  const withActor = (async (_token, fn) => {
    const tx: ActorTransaction = {
      async query(_text, values) {
        seen.push(values);
        const rows = answer();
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
    routes: createOriginCompositionRoutesFor({ withActor }),
  });
  return `http://127.0.0.1:${running.port}/api/v1`;
}

afterEach(async () => {
  seen.length = 0;
  answer = () => [];
  await running?.close();
  running = undefined;
});

const post = (base: string, body: unknown, documentId = "izmisljeni-rad-0001") =>
  fetch(`${base}/works/${documentId}/origin-segments`, {
    method: "POST",
    headers: HEADERS,
    body: JSON.stringify(body),
  });

describe("work.origin-segments.post", () => {
  it("records the ranges of the vector and answers 201 with their number", async () => {
    const segments = (RECORDED.request.body as { segments: unknown[] }).segments;
    answer = () => [{ recorded: segments.length }];
    const base = await start();
    const got = await post(base, RECORDED.request.body, RECORDED.request.params.documentId);
    expect(got.status).toBe(201);
    expect(await got.json()).toEqual(RECORDED.response.body);
    expect(seen).toEqual([
      [RECORDED.request.params.documentId, "7", JSON.stringify(segments), null, null, "[]"],
    ]);
  });

  it.each([
    ["an empty range", { ...BODY, segments: [{ ...BODY.segments[0], start: 9, end: 9 }] }],
    [
      "a range that ends before it starts",
      { ...BODY, segments: [{ ...BODY.segments[0], start: 9, end: 3 }] },
    ],
    ["no range", { ...BODY, segments: [] }],
    ["a kind outside the list", { ...BODY, segments: [{ ...BODY.segments[0], kind: "dictated" }] }],
    [
      "a block that is not a node id",
      { ...BODY, segments: [{ ...BODY.segments[0], blockId: "odlomak-1" }] },
    ],
    ["a key outside the range", { ...BODY, segments: [{ ...BODY.segments[0], author: "x" }] }],
    ["a key outside the body", { ...BODY, documentId: "izmisljeni-rad-0002" }],
    ["a negative revision", { ...BODY, revision: -1 }],
    ["a fractional start", { ...BODY, segments: [{ ...BODY.segments[0], start: 0.5 }] }],
    [
      "a changeId that is not a uuid",
      { ...BODY, segments: [{ ...BODY.segments[0], changeId: "x" }] },
    ],
  ])("%s is 422 and the database is not asked", async (_name, body) => {
    const base = await start();
    const got = await post(base, body);
    expect(got.status).toBe(422);
    expect(seen).toEqual([]);
  });

  it.each([
    ["another's work, the teacher and an unknown work (ZD403)", "ZD403", 404, "not_found"],
    ["a second write of the revision (ZD409)", "ZD409", 409, "conflict"],
    ["a second write that raced the first (the key)", "23505", 409, "conflict"],
    ["a revision the student did not save (ZD422)", "ZD422", 422, "invalid_input"],
    ["no session in the database (ZD401)", "ZD401", 401, "unauthorized"],
    ["anything else", "XX000", 503, "unavailable"],
  ])("%s answers %s", async (_name, code, status, error) => {
    answer = () => sqlError(code);
    const base = await start();
    const got = await post(base, BODY);
    expect(got.status).toBe(status);
    expect(((await got.json()) as { error: string }).error).toBe(error);
  });

  // ORIG-VRSTA-SRV: pasted_unknown with unknownInput goes to the database as the kind
  // unknown_input, and the key unknownInput itself never does.
  it("hands pasted_unknown with unknownInput to the RPC as unknown_input", async () => {
    answer = () => [{ recorded: 2 }];
    const base = await start();
    const got = await post(base, {
      revision: 4,
      segments: [
        { blockId: BLOCK, start: 0, end: 9, kind: "typed" },
        { blockId: BLOCK, start: 9, end: 20, kind: "pasted_unknown", unknownInput: true },
      ],
    });
    expect(got.status).toBe(201);
    expect(await got.json()).toEqual({ revision: 4, recorded: 2 });
    expect(seen).toEqual([
      [
        "izmisljeni-rad-0001",
        "4",
        JSON.stringify([
          { blockId: BLOCK, start: 0, end: 9, kind: "typed" },
          { blockId: BLOCK, start: 9, end: 20, kind: "unknown_input" },
        ]),
        null,
        null,
        "[]",
      ],
    ]);
  });

  // PODRIJETLO-LEKTA-SRV: the Lekta changes of the revision go to the database in
  // the same call as its ranges, exactly as sent.
  it("hands the Lekta changes of the vector to the RPC with the ranges", async () => {
    const vector = VECTORS.find((v) => v.name === "recorded-with-lekta-edits")!;
    const body = vector.request.body as { segments: unknown[]; lektaEdits: unknown[] };
    answer = () => [{ recorded: body.segments.length }];
    const base = await start();
    const got = await post(base, body, vector.request.params.documentId);
    expect(got.status).toBe(201);
    expect(await got.json()).toEqual(vector.response.body);
    expect(seen).toEqual([
      [
        vector.request.params.documentId,
        "9",
        JSON.stringify(body.segments),
        null,
        null,
        JSON.stringify(body.lektaEdits),
      ],
    ]);
  });

  const lekta = (edit: Record<string, unknown>) => ({
    ...BODY,
    lektaEdits: [{ blockId: BLOCK, start: 4, end: 9, before: "kuca", ...edit }],
  });
  it.each([
    ["a Lekta change that ends before it starts", lekta({ start: 9, end: 4 })],
    ["a Lekta change of nothing by nothing", lekta({ start: 4, end: 4, before: "" })],
    ["a Lekta change with a negative start", lekta({ start: -1 })],
    ["a Lekta change past the bound", lekta({ end: 10_000_001 })],
    ["a Lekta change of a block that is not a node id", lekta({ blockId: "odlomak-1" })],
    ["a Lekta change without the replaced text", lekta({ before: undefined })],
    ["a Lekta change with a key outside the change", lekta({ after: "kuća" })],
    ["a replaced text over 2000 code points", lekta({ before: "a".repeat(2001) })],
    ["a control character in the replaced text", lekta({ before: "a\u0007b" })],
    ["a lone surrogate in the replaced text", lekta({ before: "a\uD800" })],
    [
      "two Lekta changes that overlap in a block",
      {
        ...BODY,
        lektaEdits: [
          { blockId: BLOCK, start: 0, end: 10, before: "a" },
          { blockId: BLOCK, start: 9, end: 20, before: "b" },
        ],
      },
    ],
    [
      "two Lekta changes at one point",
      {
        ...BODY,
        lektaEdits: [
          { blockId: BLOCK, start: 5, end: 5, before: "a" },
          { blockId: BLOCK, start: 5, end: 8, before: "b" },
        ],
      },
    ],
    [
      "an empty range inside another change",
      {
        ...BODY,
        lektaEdits: [
          { blockId: BLOCK, start: 0, end: 10, before: "a" },
          { blockId: BLOCK, start: 5, end: 5, before: "b" },
        ],
      },
    ],
  ])("%s is 422 and the database is not asked", async (_name, body) => {
    const base = await start();
    const got = await post(base, body);
    expect(got.status).toBe(422);
    expect(seen).toEqual([]);
  });

  it("accepts Lekta changes that touch, one at the end of another and a code block's line break", async () => {
    answer = () => [{ recorded: 1 }];
    const base = await start();
    const got = await post(base, {
      ...BODY,
      lektaEdits: [
        { blockId: BLOCK, start: 0, end: 10, before: "a" },
        { blockId: BLOCK, start: 10, end: 20, before: "a\n\tb" },
        { blockId: BLOCK, start: 20, end: 20, before: "\u{1F600}" },
      ],
    });
    expect(got.status).toBe(201);
  });

  it.each([
    ["typed", { kind: "typed", unknownInput: true }],
    ["pasted_known", { kind: "pasted_known", unknownInput: true }],
    ["assistant_inserted", { kind: "assistant_inserted", unknownInput: true }],
    ["assistant_match", { kind: "assistant_match", unknownInput: true }],
    ["imported_file", { kind: "imported_file", unknownInput: true }],
    [
      "pasted_unknown with a changeId",
      {
        kind: "pasted_unknown",
        unknownInput: true,
        changeId: "0f1e2d3c-4b5a-4968-8776-655443322110",
      },
    ],
    ["unknownInput false", { kind: "pasted_unknown", unknownInput: false }],
    ["unknown_input as a kind", { kind: "unknown_input" }],
  ])("unknownInput with %s is 422 and the database is not asked", async (_name, change) => {
    const base = await start();
    const got = await post(base, { ...BODY, segments: [{ ...BODY.segments[0], ...change }] });
    expect(got.status).toBe(422);
    expect(seen).toEqual([]);
  });

  it("a malformed work is 404 without asking the database", async () => {
    const base = await start();
    const got = await post(base, BODY, "%00");
    expect(got.status).toBe(404);
    expect(seen).toEqual([]);
  });

  it("a count that is not the number of ranges sent is 503, never 201", async () => {
    answer = () => [{ recorded: 2 }];
    const base = await start();
    const got = await post(base, BODY);
    expect(got.status).toBe(503);
  });
});
