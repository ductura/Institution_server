// POST-SRV-MOJI-PODACI: the routes of the download of one's own data on a real
// server with the real pipeline (origin layer, JSON reader), over a fake port:
// the vectors of both contracts, the token made by the server with only its
// SHA-256 given to the port, the reasons of 409 and 429, the refusals before
// the port, the download once and then 410, a package that cannot be built
// leaving the link unused, and the package itself (JSON and the escaped
// readable page). The framing vectors (origin, size, stream) belong to the
// shared layers and are covered by their own tests. All values are invented.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

import { afterEach, describe, expect, it } from "vitest";

import { unzipStored } from "../../../test-support/portable-record/index.ts";
import type { MyDataContents, MyDataExports } from "../../database/index.ts";
import { createDatabases, createLayers, type Running, startServer } from "../index.ts";

import { createMyDataExportRoutes } from "./index.ts";

type Vector = {
  name: string;
  kind: "success" | "error";
  code?: string;
  request: {
    params?: Record<string, string>;
    headers?: Record<string, string>;
    body?: Record<string, unknown>;
  };
  response: { status: number; body?: Record<string, unknown>; headers?: Record<string, string> };
};
const vectorsOf = (id: string): Vector[] =>
  (
    JSON.parse(
      readFileSync(new URL(`../../contracts/vectors/${id}.json`, import.meta.url), "utf8"),
    ) as { vectors: Vector[] }
  ).vectors;
const REQUEST = vectorsOf("profile.my-data-exports.post");
const DOWNLOAD = vectorsOf("profile.my-data-export.get");
const PATH = "/api/v1/profile/my-data-exports";
const ORIGIN = "https://ductura.example.invalid";
const EXPORT = "00000000-0000-4000-8000-0000000403e1";
const TOKEN = DOWNLOAD[0]!.request.params!.token!;
const READ_AT = new Date("2026-12-19T10:00:00.000Z");
const sha = (token: string) => createHash("sha256").update(token, "utf8").digest();
/** Not sendable by fetch (own framing) or refused by the origin layer and the reader before the port. */
const framed = (v: Vector) =>
  v.request.headers?.["content-length"] !== undefined ||
  ["unsupported-media-type", "origin-missing", "origin-mismatch", "cross-site"].includes(v.name);

const CONTENTS: MyDataContents = {
  profile: {
    givenName: "Ana",
    familyName: "<b>Izmišljena</b>",
    institution: { slug: "fak-a", displayName: "Fakultet A" },
    roles: ["student", "teacher"],
    interfaceLocale: "hr",
    accountCreatedAt: "2026-10-01T08:00:00.000Z",
  },
  settings: [{ key: "sound.enabled", value: true, updatedAt: "2026-12-01T10:00:00.000Z" }],
  settingsHistory: [
    {
      key: "editor.width",
      oldValue: 90,
      newValue: null,
      byBound: true,
      changedByMe: false,
      changedAt: "2026-12-02T10:00:00.000Z",
    },
  ],
  notifications: [
    {
      kind: "comment_posted",
      createdAt: "2026-12-03T10:00:00.000Z",
      readAt: null,
      archivedAt: null,
    },
  ],
  messages: [
    {
      conversationId: "00000000-0000-4000-8000-0000000004d1",
      conversationKind: "direct",
      sentAt: "2026-12-04T10:00:00.000Z",
      body: '<script>alert("izmisljeno")</script> & poruka',
    },
  ],
  // STUDIO-UGR-S7 (T8): the student's notebook travels in the JSON as saved.
  studioNotebooks: [
    {
      documentId: "doc-a",
      assignmentId: "00000000-0000-4000-8000-0000000004a1",
      revision: 2,
      state: '{ "dnevnik": ["Suziti temu"] }',
    },
  ],
  workMessages: [
    {
      documentId: "doc-a",
      assignmentId: "00000000-0000-4000-8000-0000000004a1",
      sentAt: "2026-12-12T09:00:00.000Z",
      body: "Predala sam nacrt.",
    },
  ],
  versionNotes: [
    {
      documentId: "doc-a",
      assignmentId: "00000000-0000-4000-8000-0000000004a1",
      revision: 3,
      note: "Prije mentorovih primjedbi",
    },
  ],
};

let running: Running | undefined;
const calls: unknown[][] = [];
type Answer = (...args: unknown[]) => Promise<unknown>;
let request: Answer;
let consume: Answer;
const reset = () => {
  request = async () => ({ status: "unavailable" });
  consume = async () => ({ status: "gone" });
};
reset();

/** The port's consume as the database does it: once for the known hash, the build inside. */
function consumeOnce(hash: Buffer): Answer {
  let used = false;
  return async (tokenHash, build) => {
    if (used || !Buffer.from(tokenHash as Uint8Array).equals(hash)) return { status: "gone" };
    try {
      const value = await (build as (c: MyDataContents, id: string) => unknown)(CONTENTS, EXPORT);
      used = true;
      return { status: "ok", exportId: EXPORT, value };
    } catch {
      return { status: "unavailable" };
    }
  };
}

async function start(): Promise<string> {
  const exports = {
    request: (...args: unknown[]) => (calls.push(["request", ...args]), request(...args)),
    consume: (...args: unknown[]) => (calls.push(["consume", ...args]), consume(...args)),
  } as unknown as MyDataExports;
  running = await startServer({
    host: "127.0.0.1",
    port: 0,
    databases: createDatabases(),
    layers: createLayers({ expectedOrigin: ORIGIN }),
    routes: createMyDataExportRoutes({
      exports,
      recordActivity: async () => undefined,
      timeoutMs: 300,
      now: () => READ_AT,
    }),
  });
  return `http://127.0.0.1:${running.port}`;
}

afterEach(async () => {
  calls.length = 0;
  reset();
  await running?.close();
  running = undefined;
});

async function expectProblem(got: Response, v: Vector) {
  expect(got.status).toBe(v.response.status);
  expect(await got.json()).toEqual({
    ...v.response.body,
    requestId: got.headers.get("x-request-id"),
  });
}

const post = (url: string, v: Vector, body = JSON.stringify(v.request.body)) =>
  fetch(url, { method: "POST", headers: v.request.headers ?? {}, body });

const PORT_STATUS: ReadonlyMap<string, string> = new Map([
  ["conflict", "conflict"],
  ["too_many_attempts", "too_many"],
  ["unauthorized", "unauthenticated"],
  ["invalid_input", "invalid"],
]);

describe("profile.my-data-exports.post", () => {
  const ok = REQUEST.find((v) => v.kind === "success")!;

  it.each(REQUEST.filter((v) => !framed(v)).map((v) => [v.name, v] as const))(
    "vector %s",
    async (_name, v) => {
      request = async () =>
        v.kind === "success"
          ? {
              status: "ok",
              exportId: v.response.body!.exportId,
              expiresAt: v.response.body!.expiresAt,
            }
          : v.code === "unavailable"
            ? Promise.reject(new Error("izmisljena greska"))
            : { status: PORT_STATUS.get(v.code ?? "") ?? "unavailable" };
      const base = await start();
      const got = await post(`${base}${PATH}`, v);
      if (v.kind === "success") {
        expect(got.status).toBe(201);
        const body = (await got.json()) as Record<string, string>;
        expect(body.exportId).toBe(v.response.body!.exportId);
        expect(body.expiresAt).toBe(v.response.body!.expiresAt);
        expect(body.token).toMatch(/^[A-Za-z0-9_-]{43}$/u);
      } else await expectProblem(got, v);
    },
  );

  it("gives the port the caller's session and exactly the SHA-256 of a new token each time", async () => {
    request = async () => ({ status: "ok", exportId: EXPORT, expiresAt: READ_AT.toISOString() });
    const base = await start();
    const tokens: string[] = [];
    for (let i = 0; i < 2; i++) {
      const got = await post(`${base}${PATH}`, ok);
      expect(got.status).toBe(201);
      expect(got.headers.get("cache-control")).toBe("no-store");
      tokens.push(((await got.json()) as { token: string }).token);
    }
    expect(tokens[0]).not.toBe(tokens[1]);
    tokens.forEach((token, i) => {
      const [name, session, hash] = calls[i] as [string, string, Uint8Array];
      expect(name).toBe("request");
      expect(ok.request.headers!.cookie).toContain(session);
      expect(Buffer.from(hash).equals(sha(token))).toBe(true);
    });
  });

  it("an open export is 409 and a fourth request 429, each with reason and key", async () => {
    request = async () => ({ status: "conflict" });
    const base = await start();
    let got = await post(`${base}${PATH}`, ok);
    expect(got.status).toBe(409);
    expect(await got.json()).toMatchObject({
      error: "conflict",
      reason: "my_data_export_already_open",
      reasonKey: "myDataExport.alreadyOpen",
    });
    request = async () => ({ status: "too_many" });
    got = await post(`${base}${PATH}`, ok);
    expect(got.status).toBe(429);
    expect(await got.json()).toMatchObject({
      error: "too_many_attempts",
      reason: "my_data_export_daily_limit",
      reasonKey: "myDataExport.dailyLimit",
    });
  });

  it("no session is 401, a cross-site request 403, a body with a field 422, all before the port", async () => {
    const base = await start();
    const headers = ok.request.headers!;
    const noCookie = Object.fromEntries(
      Object.entries(headers).filter(([name]) => name !== "cookie"),
    );
    const send = (h: Record<string, string>, body: string) =>
      fetch(`${base}${PATH}`, { method: "POST", headers: h, body });
    expect((await send(noCookie, "{}")).status).toBe(401);
    expect((await send({ ...headers, "sec-fetch-site": "cross-site" }, "{}")).status).toBe(403);
    expect((await send(headers, '{"userId":"00000000-0000-4000-8000-000000000105"}')).status).toBe(
      422,
    );
    expect(calls).toEqual([]);
  });

  it("an answer outside the contract and an unknown refusal are 503", async () => {
    request = async () => ({ status: "ok", exportId: "nije-uuid", expiresAt: "sutra" });
    const base = await start();
    expect((await post(`${base}${PATH}`, ok)).status).toBe(503);
    request = async () => ({ status: "gone" });
    expect((await post(`${base}${PATH}`, ok)).status).toBe(503);
  });
});

describe("profile.my-data-export.get", () => {
  const url = (base: string, token = TOKEN) => `${base}/api/v1/profile/my-data-export/${token}`;

  it.each(DOWNLOAD.filter((v) => v.kind === "error").map((v) => [v.name, v] as const))(
    "vector %s",
    async (_name, v) => {
      consume = async () =>
        v.code === "unavailable"
          ? Promise.reject(new Error("izmisljena greska"))
          : { status: "gone" };
      const base = await start();
      await expectProblem(await fetch(url(base, v.request.params!.token)), v);
    },
  );

  it("downloads the package once without a session, then the same link is 410", async () => {
    consume = consumeOnce(sha(TOKEN));
    const base = await start();
    const first = await fetch(url(base));
    expect(first.status).toBe(200);
    expect(first.headers.get("content-type")).toBe("application/zip");
    expect(first.headers.get("content-disposition")).toBe('attachment; filename="moji-podaci.zip"');
    expect(first.headers.get("cache-control")).toBe("private, no-store");
    const bytes = new Uint8Array(await first.arrayBuffer());
    expect(first.headers.get("x-content-sha256")).toBe(
      createHash("sha256").update(bytes).digest("hex"),
    );
    const files = unzipStored(bytes);
    expect([...files.keys()]).toEqual(["moji-podaci.json", "moji-podaci.html"]);
    const data = JSON.parse(new TextDecoder().decode(files.get("moji-podaci.json"))) as Record<
      string,
      unknown
    >;
    expect(data).toEqual({
      format: "ductura-my-data-v1",
      exportId: EXPORT,
      readAt: READ_AT.toISOString(),
      ...CONTENTS,
    });
    const html = new TextDecoder().decode(files.get("moji-podaci.html"));
    expect(html).toContain("<h1>Moji podaci</h1>");
    expect(html).toContain(
      "&lt;script&gt;alert(&quot;izmisljeno&quot;)&lt;/script&gt; &amp; poruka",
    );
    expect(html).toContain("Ana &lt;b&gt;Izmišljena&lt;/b&gt;");
    expect(html).toContain("Student, Nastavnik");
    expect(html).toContain("Ograničenje više razine");
    expect(html).not.toMatch(/<script|<b>/u);
    // The times as a person in Zagreb reads them (winter: UTC+1).
    expect(html).toContain("<td>1. 12. 2026. 11:00</td>");
    const second = await fetch(url(base));
    expect(second.status).toBe(410);
    // The same contents at the same time give the same bytes.
    consume = consumeOnce(sha(TOKEN));
    const again = new Uint8Array(await (await fetch(url(base))).arrayBuffer());
    expect(Buffer.from(again).equals(Buffer.from(bytes))).toBe(true);
  });

  it("a package that cannot be built is 503 and leaves the link unused", async () => {
    let used = false;
    consume = async (_hash, build) => {
      try {
        const broken = { ...CONTENTS, profile: null } as unknown as MyDataContents;
        await (build as (c: MyDataContents, id: string) => unknown)(broken, EXPORT);
        used = true;
        return { status: "ok", exportId: EXPORT, value: new Uint8Array() };
      } catch {
        return { status: "unavailable" };
      }
    };
    const base = await start();
    expect((await fetch(url(base))).status).toBe(503);
    expect(used).toBe(false);
  });

  it("a malformed link is 410 before the port", async () => {
    const base = await start();
    expect((await fetch(url(base, "kratki-token"))).status).toBe(410);
    expect(calls).toEqual([]);
  });
});
