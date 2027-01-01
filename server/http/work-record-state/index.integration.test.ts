// The state of the record of a work (R-203) on a real server with the real pipeline, over a
// fake port: the vectors of the contract, a malformed work refused before the
// port, and 503 for an answer outside the contract. All values are invented.
import { readFileSync } from "node:fs";

import { afterEach, describe, expect, it } from "vitest";

import type { WorkRecordState } from "../../database/index.ts";
import { createDatabases, createLayers, type Running, startServer } from "../index.ts";

import { createWorkRecordStateRoutes } from "./index.ts";

type Vector = {
  name: string;
  request: { params: { documentId: string }; headers?: Record<string, string> };
  response: { status: number; body: Record<string, unknown> };
};
const { vectors } = JSON.parse(
  readFileSync(
    new URL("../../contracts/vectors/work.record-state.get.json", import.meta.url),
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
    routes: createWorkRecordStateRoutes((async (...args: unknown[]) => {
      calls.push(args);
      return reply;
    }) as WorkRecordState),
  });
  return fetch(`http://127.0.0.1:${running.port}/api/v1/works/${documentId}/record-state`, {
    headers,
  });
}

afterEach(async () => {
  calls.length = 0;
  await running?.close();
  running = undefined;
});

describe("work.record-state.get", () => {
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
    { state: "complete", affected: null, studentId: "x" },
    { state: "broken", affected: null },
    {
      state: "incomplete",
      affected: { from: "2026-11-02T09:14:07.000Z", to: "2026-11-02T09:41:00.000Z" },
    },
    { state: "complete" },
  ])("does not send an answer outside the contract: %j", async (body) => {
    reply = { status: "ok", ...body };
    expect((await get("izmisljeni-rad-0001")).status).toBe(503);
  });
});
