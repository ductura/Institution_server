// EVID-KLIJENT-PROVJERA-SRV: the evidence log routes on a real server with the
// real pipeline, over a fake proof service: the vectors as they are, the query
// refused before any read, the institution taken from the session only, and
// the composition of this process (createEvidenceLogRoutesFor). The proofs
// themselves are tested in server/evidence/log-proofs. All values are invented.
import { readFileSync } from "node:fs";
import { request as httpRequest } from "node:http";

import { afterEach, describe, expect, it } from "vitest";

import type { EvidenceLogProofs } from "../evidence/index.ts";

import { createDatabases } from "./databases.ts";
import { createEvidenceLogRoutes, createEvidenceLogRoutesFor } from "./evidence-log.ts";
import { createLayers } from "./pipeline.ts";
import type { Route } from "./router.ts";
import { type Running, startServer } from "./start.ts";

type Vector = {
  name: string;
  request: { query?: Record<string, string>; headers?: Record<string, string> };
  response: { status: number; body: Record<string, unknown> };
};
function vectorsOf(route: string): Vector[] {
  const url = new URL(`../contracts/vectors/${route}.json`, import.meta.url);
  return (JSON.parse(readFileSync(url, "utf8")) as { vectors: Vector[] }).vectors;
}
const INCLUSION = vectorsOf("evidence.log-inclusion.get");
const CONSISTENCY = vectorsOf("evidence.log-consistency.get");
const KEYS = vectorsOf("evidence.log-keys.get");
const pick = (list: Vector[], name: string) => list.find((v) => v.name === name)!;
const HEADERS = pick(INCLUSION, "newest-checkpoint").request.headers!;
const TOKEN = HEADERS.cookie!.split("=")[1]!;
const INSTITUTION = "00000000-0000-4000-8000-00000e100001";
const OTHER_INSTITUTION = "00000000-0000-4000-8000-00000e100002";

let server: Running | undefined;
const calls: unknown[][] = [];

/** A service that answers what `answer` gives and records each call. */
function fake(answer: (method: string, args: unknown[]) => unknown): EvidenceLogProofs {
  const record =
    (method: string) =>
    async (...args: unknown[]) => {
      calls.push([method, ...args]);
      return answer(method, args) as never;
    };
  return {
    inclusion: record("inclusion"),
    consistency: record("consistency"),
    keys: record("keys"),
  };
}

async function start(routes: Route[]) {
  server = await startServer({
    host: "127.0.0.1",
    port: 0,
    layers: createLayers({ expectedOrigin: "https://ductura.example.invalid" }),
    databases: createDatabases(),
    routes,
  });
}
const institutionOf = async (token: string) => (token === TOKEN ? INSTITUTION : null);
afterEach(async () => {
  calls.length = 0;
  await server?.close();
  server = undefined;
});

function get(path: string, headers: Record<string, string> = {}) {
  return new Promise<{ status: number; body: Record<string, unknown> }>((resolve, reject) => {
    const req = httpRequest({ host: "127.0.0.1", port: server!.port, path, headers }, (res) => {
      let text = "";
      res.setEncoding("utf8");
      res.on("data", (chunk: string) => (text += chunk));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, body: JSON.parse(text) }));
    });
    req.on("error", reject);
    req.end();
  });
}
const withoutRequestId = (body: Record<string, unknown>) =>
  Object.fromEntries(Object.entries(body).filter(([k]) => k !== "requestId"));
const pathOf = (base: string, v: Vector) =>
  v.request.query === undefined ? base : `${base}?${new URLSearchParams(v.request.query)}`;

const BASE = {
  inclusion: "/api/v1/evidence/log/inclusion",
  consistency: "/api/v1/evidence/log/consistency",
  keys: "/api/v1/evidence/log/keys",
};

describe("evidence log routes: success vectors", () => {
  it.each(["newest-checkpoint", "asked-day"])("inclusion answers %s", async (name) => {
    const v = pick(INCLUSION, name);
    await start(
      createEvidenceLogRoutes(
        fake(() => ({ status: "ok", ...v.response.body })),
        institutionOf,
      ),
    );
    expect(await get(pathOf(BASE.inclusion, v), v.request.headers)).toEqual({
      status: 200,
      body: v.response.body,
    });
    expect(calls).toEqual([
      ["inclusion", INSTITUTION, v.request.query!.digest, v.request.query!.day ?? null],
    ]);
  });

  it.each(["from-kept-size", "checkpoint-only"])("consistency answers %s", async (name) => {
    const v = pick(CONSISTENCY, name);
    await start(
      createEvidenceLogRoutes(
        fake(() => ({ status: "ok", ...v.response.body })),
        institutionOf,
      ),
    );
    expect(await get(pathOf(BASE.consistency, v), v.request.headers)).toEqual({
      status: 200,
      body: v.response.body,
    });
    expect(calls).toEqual([
      [
        "consistency",
        INSTITUTION,
        Number(v.request.query!.firstSize),
        v.request.query!.day ?? null,
      ],
    ]);
  });

  it("keys answers the signing keys", async () => {
    const v = pick(KEYS, "signing-keys");
    await start(
      createEvidenceLogRoutes(
        fake(() => ({ status: "ok", ...v.response.body })),
        institutionOf,
      ),
    );
    expect(await get(BASE.keys, v.request.headers)).toEqual({ status: 200, body: v.response.body });
  });
});

describe("evidence log routes: error vectors", () => {
  const cases = [
    [BASE.inclusion, INCLUSION, "unauthorized", null],
    [BASE.inclusion, INCLUSION, "cross-site", null],
    [BASE.inclusion, INCLUSION, "digest-malformed", null],
    [BASE.inclusion, INCLUSION, "digest-not-in-tree", { status: "not_found" }],
    [BASE.inclusion, INCLUSION, "log-unreadable", { status: "unavailable", stage: "log" }],
    [BASE.consistency, CONSISTENCY, "unauthorized", null],
    [BASE.consistency, CONSISTENCY, "cross-site", null],
    [BASE.consistency, CONSISTENCY, "first-size-malformed", null],
    [BASE.consistency, CONSISTENCY, "no-checkpoint", { status: "not_found" }],
    [BASE.consistency, CONSISTENCY, "first-size-beyond", { status: "conflict" }],
    [
      BASE.consistency,
      CONSISTENCY,
      "log-unreadable",
      { status: "unavailable", stage: "checkpoint" },
    ],
    [BASE.keys, KEYS, "unauthorized", null],
    [BASE.keys, KEYS, "cross-site", null],
    [BASE.keys, KEYS, "query-given", null],
    [BASE.keys, KEYS, "keys-unreadable", { status: "unavailable", stage: "keys" }],
  ] as const;
  it.each(cases)("%s answers %s %s", async (base, list, name, answer) => {
    const v = pick([...list], name);
    await start(
      createEvidenceLogRoutes(
        fake(() => answer),
        institutionOf,
      ),
    );
    const got = await get(pathOf(base, v), v.request.headers);
    expect(got.status).toBe(v.response.status);
    expect(withoutRequestId(got.body)).toEqual(withoutRequestId(v.response.body));
    // Refused at the edge: the service is never asked.
    if (answer === null) expect(calls).toEqual([]);
  });
});

describe("evidence log routes: the edge", () => {
  const ok = fake(() => ({ status: "not_found" }));
  const digest = "a".repeat(64);

  it.each([
    `${BASE.inclusion}`,
    `${BASE.inclusion}?digest=${digest.toUpperCase()}`,
    `${BASE.inclusion}?digest=${digest}&digest=${digest}`,
    `${BASE.inclusion}?digest=${digest}&day=2026-1-01`,
    `${BASE.inclusion}?digest=${digest}&other=1`,
    `${BASE.consistency}`,
    `${BASE.consistency}?firstSize=01`,
    `${BASE.consistency}?firstSize=1.0`,
    `${BASE.consistency}?firstSize=9007199254740992`,
    `${BASE.consistency}?firstSize=1&day=`,
    `${BASE.keys}?x=1`,
  ])("refuses %s with 422 before the service", async (path) => {
    await start(createEvidenceLogRoutes(ok, institutionOf));
    const got = await get(path, HEADERS);
    expect(got.status).toBe(422);
    expect(calls).toEqual([]);
  });

  it("takes the institution from the session only, and a session without one is 401", async () => {
    const other = async () => OTHER_INSTITUTION;
    await start(createEvidenceLogRoutes(ok, other));
    expect((await get(`${BASE.inclusion}?digest=${digest}`, HEADERS)).status).toBe(404);
    expect(calls).toEqual([["inclusion", OTHER_INSTITUTION, digest, null]]);
    await server!.close();
    calls.length = 0;
    await start(createEvidenceLogRoutes(ok, async () => null));
    expect((await get(`${BASE.inclusion}?digest=${digest}`, HEADERS)).status).toBe(401);
    expect(calls).toEqual([]);
  });

  it("is 503 for an answer outside the contract and for a throw", async () => {
    const bad = fake(() => ({ status: "ok", keys: [{ algorithm: "Ed25519", private: "x" }] }));
    await start(createEvidenceLogRoutes(bad, institutionOf));
    expect((await get(BASE.keys, HEADERS)).status).toBe(503);
    await server!.close();
    await start(
      createEvidenceLogRoutes(
        fake(() => Promise.reject(new Error("izmišljeni kvar"))),
        institutionOf,
      ),
    );
    expect((await get(BASE.keys, HEADERS)).status).toBe(503);
  });
});

describe("createEvidenceLogRoutesFor (the process's composition)", () => {
  const actorReader = {
    currentActor: async (token: string) =>
      token === TOKEN
        ? { userId: "00000000-0000-4000-8000-00000e100003", institutionId: INSTITUTION }
        : { userId: null, institutionId: null },
  };
  const signer = {
    publicVerificationKey: async () => ({
      ok: true as const,
      value: (pick(KEYS, "signing-keys").response.body.keys as never[])[0]!,
    }),
  };

  it("reads the day's checkpoint from day-addressed storage, and the log is not yet readable", async () => {
    const asked: unknown[] = [];
    const payloads = {
      async readDayAddressed(input: unknown) {
        asked.push(input);
        const v = pick(CONSISTENCY, "checkpoint-only");
        const checkpoint = v.response.body.checkpoint as { day: string; note: string };
        const record = {
          day: checkpoint.day,
          format: "ductura.evidence-daily-checkpoint.v2",
          note: checkpoint.note,
        };
        return { status: "found", bytes: new TextEncoder().encode(JSON.stringify(record)) };
      },
    };
    await start(createEvidenceLogRoutesFor({ actorReader }, { payloads, signer }));
    const got = await get(`${BASE.consistency}?firstSize=0&day=2026-11-20`, HEADERS);
    // No log reader: the checkpoint is found, but nothing is proved without the log.
    expect(got.status).toBe(503);
    expect(asked).toEqual([
      {
        institutionId: INSTITUTION,
        group: "evidence-daily-root",
        dayKey: expect.stringMatching(/^[0-9a-f]{64}$/),
      },
    ]);
    // A day not yet closed is never read.
    asked.length = 0;
    expect((await get(`${BASE.consistency}?firstSize=0&day=2999-01-01`, HEADERS)).status).toBe(404);
    expect(asked).toEqual([]);
  });

  it("proves with a log reader, answers the signer's key, and is 503 without day-addressed storage", async () => {
    const v = pick(CONSISTENCY, "checkpoint-only");
    const checkpoint = v.response.body.checkpoint as {
      day: string;
      note: string;
      treeSize: number;
    };
    const record = {
      day: checkpoint.day,
      format: "ductura.evidence-daily-checkpoint.v2",
      note: checkpoint.note,
    };
    const payloads = {
      async readDayAddressed() {
        return { status: "found", bytes: new TextEncoder().encode(JSON.stringify(record)) };
      },
    };
    // The invented log of the vectors: receipts 0 to 3 through 2026-11-20.
    const { createHash } = await import("node:crypto");
    const entries = [
      ["2026-11-19T00:05:00.000Z", 0],
      ["2026-11-20T00:01:00.000Z", 1],
      ["2026-11-20T00:02:00.000Z", 2],
      ["2026-11-20T00:03:00.000Z", 3],
    ].map(([acceptedAt, n]) => ({
      receiptId: `izmisljena-potvrda-${n}`,
      acceptedAt,
      digest: createHash("sha256").update(`izmisljena potvrda ${n}`).digest("hex"),
    }));
    await start(
      createEvidenceLogRoutesFor({ actorReader }, { payloads, signer }, async () => entries),
    );
    expect(await get(`${BASE.consistency}?firstSize=0&day=2026-11-20`, HEADERS)).toEqual({
      status: 200,
      body: v.response.body,
    });
    const inclusion = pick(INCLUSION, "asked-day");
    expect(await get(pathOf(BASE.inclusion, inclusion), HEADERS)).toEqual({
      status: 200,
      body: inclusion.response.body,
    });
    expect(await get(BASE.keys, HEADERS)).toEqual({
      status: 200,
      body: pick(KEYS, "signing-keys").response.body,
    });
    await server!.close();
    await start(createEvidenceLogRoutesFor({ actorReader }, { payloads: {}, signer }));
    expect((await get(`${BASE.consistency}?firstSize=0&day=2026-11-20`, HEADERS)).status).toBe(503);
    expect((await get(BASE.keys, { cookie: "__Host-ductus_session=other" })).status).toBe(401);
  });
});
