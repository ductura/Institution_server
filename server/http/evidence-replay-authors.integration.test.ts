// IP-13: the replay with authors on a real server, with the database answers
// and the storage in memory. Every vector of evidence.replay-authors.post is
// sent as its bytes; the replay without authors is not changed by it. Access
// itself is proven on the database (db/main/tests/508-replay-authors.sql).
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { connect } from "node:net";

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import type { ActorReader, ActorTransaction, WithActor } from "../database/index.ts";
import { withRefs } from "../../test-support/work-ref/index.ts";
import { InMemoryEvidencePayloadStore } from "../external/storage/index.ts";

import { createDatabases } from "./databases.ts";
import { createEvidenceReplayAuthorsRoute, createEvidenceReplayRoute } from "./evidence-replay.ts";
import { createLayers } from "./pipeline.ts";
import { type Running, startServer } from "./start.ts";

type Body = Record<string, unknown>;
type Vector = {
  name: string;
  request: { headers: Record<string, string>; body?: unknown; rawBody?: string };
  response: { status: number; headers: Record<string, string>; body: Body };
};
const { vectors } = JSON.parse(
  readFileSync(
    new URL("../contracts/vectors/evidence.replay-authors.post.json", import.meta.url),
    "utf8",
  ),
) as { vectors: Vector[] };
const FIRST = vectors.find((v) => v.name === "first-page")!;
const INSTITUTION = "11111111-1111-4111-8111-111111111111";
const PACKAGE = "paket-izmisljeni-zv-1";
const DOC = "dokument-izmisljeni-zv-1";
const page = FIRST.response.body as {
  segments: string[];
  startDocument: string;
  persons: { person: string }[];
};
const SEGMENT = page.segments[0]!;
const sha = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");
const HASH = sha(SEGMENT);
const ANA = "aaaaaaaa-0000-4000-8000-000000000001";
const DORA = "aaaaaaaa-0000-4000-8000-000000000002";

type Row = Record<string, unknown>;
const found = (hashes: string[]): Row =>
  Object.fromEntries([
    ["outcome", "found"],
    ["institution_id", INSTITUTION],
    ["evidence_package_id", PACKAGE],
    ["segment_hashes", hashes],
  ]);
const authorRow = (
  hash: string,
  session: string,
  author: unknown,
  given: unknown,
  family: unknown = "Studentica",
): Row =>
  Object.fromEntries([
    ["segment_hash", hash],
    ["session_id", session],
    ["accepted_at", "2026-10-12T08:03:00.000Z"],
    ["author_id", author],
    ["given_name", given],
    ["family_name", family],
  ]);
const SOURCES: Record<string, Row> = {
  [DOC]: found([HASH]),
  "dokument-izmisljeni-zv-2": found([]),
  "dokument-izmisljeni-zv-4": { outcome: "unavailable" },
  // Listed, but its object is not in the institution's storage.
  "dokument-izmisljeni-zv-5": found(["c".repeat(64)]),
};
let authors: Record<string, Row[] | Error> = {};
let asked: string[] = [];

const withActor = (async (_token, fn) => {
  const tx: ActorTransaction = {
    async query(text, values) {
      asked.push(text);
      const document = String(values?.[0]);
      let rows: Row[] = [];
      if (text.includes("read_replay_authors")) {
        const answer = authors[document] ?? [];
        if (answer instanceof Error) throw answer;
        rows = answer;
      } else if (text.includes("read_replay_sessions_with_arrivals")) {
        const hashes = SOURCES[document]?.segment_hashes;
        if (Array.isArray(hashes))
          rows = hashes.map((hash) =>
            Object.fromEntries([
              ["segment_hash", hash],
              ["session_id", "session-a"],
              ["accepted_at", "2026-10-12T08:03:00.000Z"],
              ["received_offline", false],
            ]),
          );
      } else if (text.includes("read_replay_checkpoints")) {
        rows = [
          Object.fromEntries([
            ["content_hash", sha(page.startDocument)],
            ["body", page.startDocument],
          ]),
        ];
      } else if (text.includes("read_replay_source")) {
        rows = [SOURCES[document] ?? { outcome: "not_found" }];
      }
      return { rows: rows as never[], rowCount: rows.length };
    },
  };
  return fn(tx);
}) as WithActor;
const actors: ActorReader = {
  currentActor: () => Promise.reject(new Error("replay does not ask the session first")),
  currentActorWithInstitution: () => Promise.reject(new Error("not used")),
};
const store = new InMemoryEvidencePayloadStore();

type Answer = { status: number; head: Record<string, string>; body: string };
const PATH = "/api/v1/evidence/replay-authors";
function send(raw: string): Promise<Answer> {
  return new Promise((resolve, reject) => {
    const socket = connect(server.port, "127.0.0.1");
    let text = "";
    socket.write(raw);
    socket.on("data", (chunk: Buffer) => {
      text += chunk.toString("utf8");
      const [head = "", ...rest] = text.split("\r\n\r\n");
      const headers: Record<string, string> = {};
      for (const field of head.split("\r\n").slice(1)) {
        const at = field.indexOf(":");
        headers[field.slice(0, at).toLowerCase()] = field.slice(at + 1).trim();
      }
      const body = rest.join("\r\n\r\n");
      if (Buffer.byteLength(body) >= Number(headers["content-length"])) {
        socket.destroy();
        resolve({ status: Number(head.split(" ")[1]), head: headers, body });
      }
    });
    socket.on("error", reject);
    // Node's own parser answers some requests (400) without a body and closes.
    socket.on("close", () => {
      const [head = ""] = text.split("\r\n\r\n");
      resolve({ status: Number(head.split(" ")[1]), head: {}, body: "" });
    });
  });
}

function request(headers: Record<string, string>, body: string, path = PATH): string {
  const all = { host: "127.0.0.1", "content-length": String(Buffer.byteLength(body)), ...headers };
  const lines = Object.entries(all).map(([k, v]) => `${k}: ${v}`);
  return `POST ${path} HTTP/1.1\r\n${lines.join("\r\n")}\r\n\r\n${body}`;
}
const post = (body: string, path = PATH) => send(request(FIRST.request.headers, body, path));
const ask = (documentId: string, path = PATH) =>
  post(JSON.stringify({ documentId, from: 0 }), path);

let server: Running;
beforeAll(async () => {
  await store.putImmutable({
    institutionId: INSTITUTION,
    evidencePackageId: PACKAGE,
    segmentHash: HASH,
    canonicalPayload: SEGMENT,
  });
  const options = {
    actorReader: actors,
    withActor: withRefs(withActor),
    payloads: store,
    timeoutMs: 300,
  };
  server = await startServer({
    host: "127.0.0.1",
    port: 0,
    layers: createLayers({ expectedOrigin: FIRST.request.headers.origin! }),
    databases: createDatabases(),
    routes: [createEvidenceReplayRoute(options), createEvidenceReplayAuthorsRoute(options)],
  });
});
afterAll(async () => server.close());
beforeEach(() => {
  asked = [];
  authors = {
    [DOC]: [authorRow(HASH, "sesija-izmisljena-zv-1", ANA, "Izmišljena")],
    "dokument-izmisljeni-zv-5": [
      authorRow("c".repeat(64), "sesija-izmisljena-zv-1", ANA, "Izmišljena"),
    ],
  };
});

describe("every vector of evidence.replay-authors.post", () => {
  it.each(vectors.map((v) => [v.name, v] as const))("%s", async (_name, v) => {
    const body = v.request.rawBody ?? JSON.stringify(v.request.body);
    const answer = await send(request(v.request.headers, body));
    expect(answer.status).toBe(v.response.status);
    // Content-Length -1 is refused by Node's parser before any route: status only.
    if (v.name === "bad-request") return;
    if (v.name === "forbidden") return;
    expect(JSON.parse(answer.body)).toEqual(v.response.body);
    expect(answer.head).toMatchObject(v.response.headers);
  });
});

type Page = {
  persons: { person: string; givenName: string }[];
  authors: { person: string; session: number }[];
  sessions: { number: number; person: string; firstIndex: number; lastIndex: number }[];
};

describe("the authors are the database's, whole or not at all", () => {
  /** The work with two stored segments; `rows` gets the hash of the second. */
  async function askTwo(rows: (second: string) => Row[]) {
    const second = SEGMENT.replace(
      '"predecessorSegmentHash":null',
      `"predecessorSegmentHash":"${HASH}"`,
    );
    const hash = sha(second);
    await store.putImmutable({
      institutionId: INSTITUTION,
      evidencePackageId: PACKAGE,
      segmentHash: hash,
      canonicalPayload: second,
    });
    // Both segments name the work they were written in, so the record is of that work.
    SOURCES[DOC] = found([HASH, hash]);
    authors[DOC] = rows(hash);
    return ask(DOC).finally(() => {
      SOURCES[DOC] = found([HASH]);
    });
  }

  it("one session name from two people is two people and two sessions", async () => {
    const answer = await askTwo((hash) => [
      authorRow(HASH, "ista-oznaka", ANA, "Izmišljena"),
      authorRow(hash, "ista-oznaka", DORA, "Izmišljena"),
    ]);
    expect(answer.status).toBe(200);
    const read = JSON.parse(answer.body) as Page;
    expect(new Set(read.persons.map((p) => p.person)).size).toBe(2);
    expect(read.authors.map((a) => a.session)).toEqual([1, 2]);
    expect(read.authors[0]!.person).not.toBe(read.authors[1]!.person);
    expect(read.sessions.map((s) => [s.person, s.firstIndex, s.lastIndex])).toEqual([
      [read.authors[0]!.person, 0, 0],
      [read.authors[1]!.person, 1, 1],
    ]);
    // Neither the account nor the device's name for the session leaves the server.
    for (const hidden of [ANA, DORA, "ista-oznaka"]) expect(answer.body).not.toContain(hidden);
  });

  it("an account without a name keeps its segments, without a name and after the named", async () => {
    const answer = await askTwo((hash) => [
      authorRow(HASH, "s", ANA, null, null),
      authorRow(hash, "s", DORA, "Izmišljena"),
    ]);
    expect(answer.status).toBe(200);
    const read = JSON.parse(answer.body) as Page;
    expect(read.persons).toEqual([
      { person: read.authors[1]!.person, givenName: "Izmišljena", familyName: "Studentica" },
      { person: read.authors[0]!.person, givenName: null, familyName: null },
    ]);
  });

  it("two accounts without a name stay two people", async () => {
    const answer = await askTwo((hash) => [
      authorRow(HASH, "s", ANA, null, null),
      authorRow(hash, "s", DORA, null, null),
    ]);
    expect(answer.status).toBe(200);
    const read = JSON.parse(answer.body) as Page;
    const labels = read.authors.map((a) => a.person);
    expect(new Set(labels).size).toBe(2);
    expect(read.persons).toEqual(
      [...labels].sort().map((person) => ({ person, givenName: null, familyName: null })),
    );
  });

  it.each<[string, Row[] | Error]>([
    ["no author row", []],
    ["another segment's author", [authorRow("d".repeat(64), "s", ANA, "Izmišljena")]],
    ["half a name", [authorRow(HASH, "s", ANA, null)]],
    ["an empty name", [authorRow(HASH, "s", ANA, "")]],
    ["no person", [authorRow(HASH, "s", null, "Izmišljena")]],
    ["a throw", new Error("tajna-poruka-baze")],
  ])("%s is a whole 503, never a page with a gap", async (_name, rows) => {
    authors[DOC] = rows;
    const answer = await ask(DOC);
    expect(answer.status).toBe(503);
    expect(JSON.parse(answer.body)).toEqual(
      vectors.find((v) => v.name === "unavailable")!.response.body,
    );
    expect(answer.body).not.toContain("tajna-poruka-baze");
  });

  it("ZD401 from the authors is 401", async () => {
    authors[DOC] = Object.assign(new Error("no session"), { code: "ZD401" });
    expect((await ask(DOC)).status).toBe(401);
  });

  it("a work the source does not find is 404 and no author is read", async () => {
    expect((await ask("dokument-tudi")).status).toBe(404);
    expect(asked.some((text) => text.includes("read_replay_authors"))).toBe(false);
  });

  it("the replay without authors reads no author and names no person", async () => {
    const answer = await ask(DOC, "/api/v1/evidence/replay");
    expect(asked.some((text) => text.includes("read_replay_authors"))).toBe(false);
    expect(answer.body).not.toContain("Studentica");
  });
});
