// NF-ORIG-SEDMA-VRSTA (Ductus#2071): the composition of seven kinds
// (work.origin-composition-second.get) and the owner's writes of SRV-0910
// (work.origin-changes.post, work.origin-change-explanation.post) on a real
// server with the real pipeline, over a fake withActor: the success vectors, the
// values handed to the database, a body refused before it, the answers to its
// refusals (another's work and the teacher 404) and an answer outside the
// contract (503). All values are invented.
import { readFileSync } from "node:fs";

import { afterEach, describe, expect, it } from "vitest";

import type { ActorTransaction, WithActor } from "../../database/index.ts";
import { createDatabases, createLayers, type Running, startServer } from "../index.ts";
import { withRefs } from "../../../test-support/work-ref/index.ts";

import { createOriginCompositionRoutesFor } from "./index.ts";

type Vector = {
  name: string;
  request: { params: Record<string, string>; headers: Record<string, string>; body?: unknown };
  response: { status: number; body: Record<string, unknown> };
};
const vectorsOf = (route: string): Vector[] =>
  (
    JSON.parse(
      readFileSync(new URL(`../../contracts/vectors/${route}.json`, import.meta.url), "utf8"),
    ) as { vectors: Vector[] }
  ).vectors;
const COMPOSED = vectorsOf("work.origin-composition-second.get").find(
  (v) => v.name === "composed",
)!;
const RECORDED = vectorsOf("work.origin-changes.post").find(
  (v) => v.name === "recorded-unknown-input",
)!;
const EXPLAINED = vectorsOf("work.origin-change-explanation.post").find(
  (v) => v.name === "explained",
)!;
const WRITE_HEADERS = RECORDED.request.headers;
const READ_HEADERS = COMPOSED.request.headers;
const WORK = "izmisljeni-rad-0001";

let running: Running | undefined;
const seen: { text: string; values: readonly unknown[] | undefined }[] = [];
let answer: () => unknown = () => [];

const sqlError = (code: string) => Object.assign(new Error("izmisljena greska"), { code });

async function start(): Promise<string> {
  const withActor = (async (_token, fn) => {
    const tx: ActorTransaction = {
      async query(text, values) {
        seen.push({ text, values });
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
    routes: createOriginCompositionRoutesFor({ withActor: withRefs(withRefs(withActor)) }),
  });
  return `http://127.0.0.1:${running.port}/api/v1`;
}

afterEach(async () => {
  seen.length = 0;
  answer = () => [];
  await running?.close();
  running = undefined;
});

const post = (base: string, path: string, body: unknown, documentId = WORK) =>
  fetch(`${base}/works/${documentId}/${path}`, {
    method: "POST",
    headers: WRITE_HEADERS,
    body: JSON.stringify(body),
  });

/** The rows of app.work_origin_composition_v2 for the parts of a vector. */
const rowsOf = (parts: readonly Record<string, unknown>[]) =>
  parts.map((part) => ({
    kind: part.kind,
    percent: String(part.percent),
    characters: String(part.characters),
    changes: String(part.changes),
  }));

describe("work.origin-composition-second.get", () => {
  it("answers the seven kinds of the vector, unknown_input last and on its own", async () => {
    const parts = COMPOSED.response.body.parts as Record<string, unknown>[];
    answer = () => rowsOf(parts);
    const base = await start();
    const response = await fetch(`${base}/works/${WORK}/origin-composition/v2`, {
      headers: READ_HEADERS,
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(COMPOSED.response.body);
    expect(seen[0]!.text).toContain("app.work_origin_composition_v2(");
    expect(seen[0]!.values).toEqual([WORK]);
  });

  it("is 503 for six rows, the shape of the first version", async () => {
    const parts = (COMPOSED.response.body.parts as Record<string, unknown>[]).slice(0, 6);
    answer = () => rowsOf(parts);
    const base = await start();
    const response = await fetch(`${base}/works/${WORK}/origin-composition/v2`, {
      headers: READ_HEADERS,
    });
    expect(response.status).toBe(503);
  });

  it("is 404 for another's work and 401 without a session", async () => {
    answer = () => sqlError("ZD403");
    const base = await start();
    const other = await fetch(`${base}/works/${WORK}/origin-composition/v2`, {
      headers: READ_HEADERS,
    });
    expect(other.status).toBe(404);
    const none = await fetch(`${base}/works/${WORK}/origin-composition/v2`);
    expect(none.status).toBe(401);
  });
});

describe("work.origin-changes.post", () => {
  it("records a change of unknown_input and answers its id", async () => {
    answer = () => [{ id: (RECORDED.response.body as { changeId: string }).changeId }];
    const base = await start();
    const response = await post(base, "origin-changes", RECORDED.request.body);
    expect(response.status).toBe(201);
    expect(await response.json()).toEqual(RECORDED.response.body);
    expect(seen[0]!.text).toContain("app.work_origin_record(");
    expect(seen[0]!.values).toEqual([WORK, "unknown_input", 340]);
  });

  it("refuses pasted_known, zero characters and an unknown key before the database", async () => {
    const base = await start();
    for (const body of [
      { kind: "pasted_known", characters: 5 },
      { kind: "typed", characters: 0 },
      { kind: "typed", characters: 10_000_001 },
      { kind: "dictated", characters: 5 },
      { kind: "typed", characters: 5, revision: 2 },
    ]) {
      const response = await post(base, "origin-changes", body);
      expect(response.status, JSON.stringify(body)).toBe(422);
    }
    expect(seen).toEqual([]);
  });

  it("is 404 when the database refuses the caller (another's work, the teacher)", async () => {
    answer = () => sqlError("ZD403");
    const base = await start();
    const response = await post(base, "origin-changes", RECORDED.request.body);
    expect(response.status).toBe(404);
  });

  it("is 503 for an id that is not a UUID", async () => {
    answer = () => [{ id: "nije-uuid" }];
    const base = await start();
    const response = await post(base, "origin-changes", RECORDED.request.body);
    expect(response.status).toBe(503);
  });
});

describe("work.origin-change-explanation.post", () => {
  it("explains the paste of the vector", async () => {
    answer = () => [{ explained: true }];
    const base = await start();
    const response = await post(base, "origin-changes/explanation", EXPLAINED.request.body);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ explained: true });
    expect(seen[0]!.text).toContain("app.work_origin_explain(");
    expect(seen[0]!.values).toEqual([
      WORK,
      (EXPLAINED.request.body as { changeId: string }).changeId,
    ]);
  });

  it("answers false, not 404, for a change that is not an unexplained paste of the work", async () => {
    answer = () => [{ explained: false }];
    const base = await start();
    const response = await post(base, "origin-changes/explanation", EXPLAINED.request.body);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ explained: false });
  });

  it("refuses a body that is not exactly {changeId} and another's work", async () => {
    const base = await start();
    const bad = await post(base, "origin-changes/explanation", { changeId: "nije-uuid" });
    expect(bad.status).toBe(422);
    expect(seen).toEqual([]);
    answer = () => sqlError("ZD403");
    const other = await post(base, "origin-changes/explanation", EXPLAINED.request.body);
    expect(other.status).toBe(404);
  });
});

describe("ARH-S9b: the request key of work.origin-changes.post", () => {
  it("reaches the database lower-cased; other content under it is 422", async () => {
    const KEY = "0F0F0F0F-0000-4000-8000-0000000000AB";
    const body = { kind: "unknown_input", characters: 30, requestKey: KEY };
    answer = () => sqlError("ZD409");
    const base = await start();
    expect((await post(base, "origin-changes", body)).status).toBe(422);
    expect(seen[0]!.text).toContain("app.work_origin_record_with_key(");
    expect(seen[0]!.values).toEqual([WORK, KEY.toLowerCase(), "unknown_input", 30]);
    const malformed = { ...body, requestKey: "nije-uuid" };
    expect((await post(base, "origin-changes", malformed)).status).toBe(422);
    expect(seen).toHaveLength(1);
  });
});
