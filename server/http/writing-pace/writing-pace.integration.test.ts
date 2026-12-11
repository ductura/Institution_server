import { readFileSync } from "node:fs";

import { afterEach, expect, it, vi } from "vitest";

import type { WritingPaceRead } from "../../database/index.ts";
import { createDatabases, createLayers, type Running, startServer } from "../index.ts";

import { createWritingPaceRoute } from "./index.ts";

const assignmentId = "00000000-0000-4000-8000-0000000b7e01";
const path = (id: string) => `/api/v1/student/assignments/${id}/writing-pace`;
const { vectors } = JSON.parse(
  readFileSync(
    new URL("../../contracts/vectors/student.assignment-writing-pace.get.json", import.meta.url),
    "utf8",
  ),
) as {
  vectors: {
    name: string;
    code?: string;
    request: { params: { assignmentId: string }; headers?: Record<string, string> };
    response: { status: number; body: Record<string, unknown> };
  }[];
};
const cookie = { cookie: `__Host-ductus_session=${"D".repeat(43)}` };

let server: Running | undefined;
afterEach(async () => {
  await server?.close();
  server = undefined;
});

async function start(read: (token: string, id: string) => Promise<WritingPaceRead>) {
  server = await startServer({
    host: "127.0.0.1",
    port: 0,
    layers: createLayers({ expectedOrigin: "https://ductura.example.invalid" }),
    databases: createDatabases(),
    routes: [createWritingPaceRoute(read)],
  });
  return `http://127.0.0.1:${server.port}`;
}

it("answers every vector of the contract", async () => {
  let answer: WritingPaceRead = { status: "unavailable" };
  const read = vi.fn(async () => answer);
  const origin = await start(read);
  for (const vector of vectors) {
    read.mockClear();
    if (vector.response.status === 200)
      answer = { status: "ok", pace: vector.response.body as never };
    else if (vector.code === "not_found") answer = { status: "not_found" };
    else answer = { status: "unavailable" };
    const response = await fetch(`${origin}${path(vector.request.params.assignmentId)}`, {
      headers: vector.request.headers ?? {},
    });
    expect(response.status, vector.name).toBe(vector.response.status);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const result = (await response.json()) as Record<string, unknown>;
    if (response.status !== 200) {
      expect(result.requestId).toBeTypeOf("string");
      delete result.requestId;
      const body = { ...vector.response.body };
      delete body.requestId;
      expect(result).toEqual(body);
    } else {
      expect(result).toEqual(vector.response.body);
    }
    expect(read).toHaveBeenCalledTimes([401, 403].includes(response.status) ? 0 : 1);
  }
});

it("passes the session token and the path's assignment to the port", async () => {
  const read = vi.fn(async (): Promise<WritingPaceRead> => ({ status: "not_found" }));
  const origin = await start(read);
  const response = await fetch(`${origin}${path(assignmentId)}`, {
    headers: { ...cookie, "sec-fetch-site": "same-origin" },
  });
  expect(response.status).toBe(404);
  expect(read).toHaveBeenCalledWith("D".repeat(43), assignmentId);
});

it("a malformed id is 404 without a read; an expired session is 401", async () => {
  const read = vi.fn(async (): Promise<WritingPaceRead> => ({ status: "unauthenticated" }));
  const origin = await start(read);
  for (const id of ["not-a-uuid", assignmentId.toUpperCase()]) {
    expect((await fetch(`${origin}${path(id)}`, { headers: cookie })).status).toBe(404);
  }
  expect(read).not.toHaveBeenCalled();
  expect((await fetch(`${origin}${path(assignmentId)}`, { headers: cookie })).status).toBe(401);
});

it("an answer outside the contract or a throw is 503, never a partial body", async () => {
  let fail = false;
  const read = vi.fn(async (): Promise<WritingPaceRead> => {
    if (fail) throw new Error("synthetic failure");
    return {
      status: "ok",
      pace: {
        scope: { wordMin: 0, wordMax: null },
        dueAt: "2027-01-10T22:59:00.000Z",
        deadlineDay: "2027-01-10",
        today: "2026-12-11",
        wordsNow: 0,
        pace: { status: "no_scope" },
        history: [],
      },
    };
  });
  const origin = await start(read);
  const outside = await fetch(`${origin}${path(assignmentId)}`, { headers: cookie });
  expect(outside.status).toBe(503);
  fail = true;
  const thrown = await fetch(`${origin}${path(assignmentId)}`, { headers: cookie });
  expect(thrown.status).toBe(503);
});
