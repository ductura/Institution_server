// The rules at the start (R-155) on a real server with the real pipeline, over a
// fake port: the vectors of the contract, a malformed work refused before the
// port, and 503 for an answer outside the contract. All values are invented.
import { readFileSync } from "node:fs";

import { afterEach, describe, expect, it } from "vitest";

import type { ReadWorkRulesAtStart } from "../../database/index.ts";
import { createDatabases, createLayers, type Running, startServer } from "../index.ts";

import { createWorkRulesAtStartRoutes } from "./index.ts";

type Vector = {
  name: string;
  request: { params: { documentId: string }; headers?: Record<string, string> };
  response: { status: number; body: Record<string, unknown> };
};
const { vectors } = JSON.parse(
  readFileSync(
    new URL("../../contracts/vectors/work.rules-at-start.get.json", import.meta.url),
    "utf8",
  ),
) as { vectors: Vector[] };
const COOKIE = { cookie: "__Host-ductus_session=izmisljeni-token-rada-000000000000000000001" };
const STATUS: Record<number, string> = { 200: "ok", 401: "unauthenticated", 404: "not_found" };

let running: Running | undefined;
const calls: unknown[][] = [];
let reply: unknown;

async function get(documentId: string, headers: Record<string, string> = COOKIE) {
  running ??= await startServer({
    host: "127.0.0.1",
    port: 0,
    databases: createDatabases(),
    layers: createLayers({ expectedOrigin: "https://ductura.example.invalid" }),
    routes: createWorkRulesAtStartRoutes((async (...args: unknown[]) => {
      calls.push(args);
      return reply;
    }) as ReadWorkRulesAtStart),
  });
  return fetch(`http://127.0.0.1:${running.port}/api/v1/works/${documentId}/rules-at-start`, {
    headers,
  });
}

afterEach(async () => {
  calls.length = 0;
  await running?.close();
  running = undefined;
});

describe("work.rules-at-start.get", () => {
  // The second factor is refused by the gate before the route (its own tests).
  it.each(vectors.filter((v) => v.response.status !== 403).map((v) => [v.name, v] as const))(
    "vector %s",
    async (_name, { request, response }) => {
      reply = {
        ...(response.status === 200 ? response.body : {}),
        status: STATUS[response.status] ?? "unavailable",
      };
      const got = await get(request.params.documentId, request.headers ?? {});
      expect(got.status).toBe(response.status);
      expect(await got.json()).toEqual(
        response.status === 200
          ? response.body
          : { ...response.body, requestId: got.headers.get("x-request-id") },
      );
      if (response.status === 200) expect(got.headers.get("cache-control")).toBe("no-store");
      expect(calls.length).toBe(response.status === 401 ? 0 : 1);
    },
  );

  it("refuses a malformed work as an unknown one, before the port", async () => {
    for (const id of ["%00", "%20rad", "%E0%A4%A"]) expect((await get(id)).status).toBe(404);
    expect(calls).toEqual([]);
  });

  it.each([
    { rulesVersion: 1, evidenceProfile: "basic", studentId: "x" },
    { rulesVersion: 0, evidenceProfile: "basic" },
    { rulesVersion: 1, evidenceProfile: "full" },
    { evidenceProfile: "basic" },
  ])("does not send an answer outside the contract: %j", async (body) => {
    reply = { status: "ok", documentId: "izmisljeni-rad-0001", ...body };
    expect((await get("izmisljeni-rad-0001")).status).toBe(503);
  });
});
