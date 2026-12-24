// D-343, D-345 (attack plan Ductus#2093): a faculty holds no threshold for unknown_input or typed. The
// database decides it behind the check of the role, so the kind must reach it: refused here, a teacher would
// get 422 instead of 403 and an old threshold could not be removed (422 instead of 204). On a real
// server with the real pipeline, over a fake withActor. All values are invented.
import { readFileSync } from "node:fs";

import { afterEach, describe, expect, it } from "vitest";

import type { ActorTransaction, WithActor } from "../../database/index.ts";
import { createDatabases, createLayers, type Running, startServer } from "../index.ts";

import { createFacultyThresholdRoutesFor } from "./index.ts";

type Vector = {
  name: string;
  request: { headers: Record<string, string>; body?: unknown };
  response: { status: number; body: Record<string, unknown> };
};
const vectorsOf = (route: string): Vector[] =>
  (
    JSON.parse(
      readFileSync(new URL(`../../contracts/vectors/${route}.json`, import.meta.url), "utf8"),
    ) as { vectors: Vector[] }
  ).vectors;
const REFUSED = vectorsOf("institution.origin-threshold-second.put").find(
  (vector) => vector.name === "unknown-input-holds-no-threshold",
)!;
const REMOVED = vectorsOf("institution.origin-threshold-second.delete").find(
  (vector) => vector.name === "removed-unknown-input",
)!;

let running: Running | undefined;
const seen: { text: string; values: readonly unknown[] | undefined }[] = [];
let answer: () => unknown = () => [];
const sqlError = (code: string) => Object.assign(new Error("izmisljena greska"), { code });

async function call(method: "PUT" | "DELETE", version: string, kind: string): Promise<Response> {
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
    routes: createFacultyThresholdRoutesFor({ withActor }),
  });
  const vector = method === "PUT" ? REFUSED : REMOVED;
  return fetch(
    `http://127.0.0.1:${running.port}/api/v1/institution/${version}/${kind}`,
    method === "PUT"
      ? { method, headers: vector.request.headers, body: JSON.stringify(vector.request.body) }
      : { method, headers: vector.request.headers },
  );
}

afterEach(async () => {
  seen.length = 0;
  answer = () => [];
  await running?.close();
  running = undefined;
});

describe.each([
  ["origin-thresholds", "typed"],
  ["origin-thresholds-v2", "typed"],
  ["origin-thresholds-v2", "unknown_input"],
])("%s: the threshold of %s (D-343, D-345)", (version, kind) => {
  it("is refused to the administrator with 422, by the database", async () => {
    answer = () => sqlError("ZD422");
    const response = await call("PUT", version, kind);
    expect(response.status).toBe(422);
    expect(await response.json()).toMatchObject({ code: "invalid_input" });
    expect(seen).toEqual([
      {
        text: expect.stringContaining("app.origin_threshold_put(") as string,
        values: [kind, 20, "hard"],
      },
    ]);
  });

  it("is refused to everyone else as before, for who they are and not for the kind", async () => {
    answer = () => sqlError("ZD403");
    expect((await call("PUT", version, kind)).status).toBe(403);
    await running?.close();
    expect((await call("DELETE", version, kind)).status).toBe(403);
  });

  it("can still be removed when it was set before: 204", async () => {
    answer = () => [{ changed: true }];
    expect((await call("DELETE", version, kind)).status).toBe(204);
    expect(seen[0]!.text).toContain("app.origin_threshold_clear(");
    expect(seen[0]!.values).toEqual([kind]);
  });
});

it("unknown_input stays unknown to the first version: 422 before the database", async () => {
  expect((await call("PUT", "origin-thresholds", "unknown_input")).status).toBe(422);
  await running?.close();
  expect((await call("DELETE", "origin-thresholds", "unknown_input")).status).toBe(422);
  expect(seen).toEqual([]);
});
