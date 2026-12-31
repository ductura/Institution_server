// SRV-ED42-PRIJEDLOZI: the HTTP edge of the four suggestion routes. The
// database is a stand-in here (a scripted query per SQL statement); who may
// suggest, read and decide is proven against PostgreSQL in
// db/main/tests/260-collaboration-suggestion.sql and
// server/database/suggestions/suggestions.pg.integration.test.ts. Every id
// and text is invented.
import { createHash } from "node:crypto";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ActorTransaction, WithActor } from "../../database/index.ts";
import { createDatabases, createLayers, startServer, type Running } from "../index.ts";
import { withRefs } from "../../../test-support/work-ref/index.ts";

import { createSuggestionRoutesFor } from "./index.ts";

const ORIGIN = "https://ductura.example.invalid";
const TOKEN = "S".repeat(43);
const WORK = "izmisljeni-rad-0001";
const NODE = "11111111-1111-4111-8111-111111111111";
const ID = "5a5a5a5a-0000-4000-8000-000000000001";
const TEXT = "Izmišljeni grad ima tri trga.";
const snapshot = (text: string) =>
  `{"nodes":[{"children":[{"marks":[],"text":"${text}","type":"text"}],"id":"${NODE}","type":"paragraph"}],"schemaVersion":1}`;
const HASH = createHash("sha256").update(snapshot(TEXT)).digest("hex");
const ANCHOR = {
  nodeId: NODE,
  quote: "tri trga",
  prefix: "ima ",
  suffix: ".",
  startHint: 20,
  endHint: 28,
};

/** A database error with the SQLSTATE the RPCs raise. */
const refusal = (code: string) => Object.assign(new Error(code), { code });
type Answer = Record<string, unknown>[] | Error;
/** The answer per RPC, matched by its name in the SQL. */
let answers: Record<string, Answer>;
const calls: string[] = [];
const rolledBack: unknown[] = [];
const query = vi.fn(async (sql: string, _values?: readonly unknown[]) => {
  // The RPC's name in camelCase: collaboration.read_live_state is readLiveState.
  const name = (/collaboration\.(\w+)/u.exec(sql)?.[1] ?? "unknown").replace(
    /_(\w)/gu,
    (_, c: string) => c.toUpperCase(),
  );
  calls.push(name);
  const answer = answers[name];
  if (answer === undefined) throw new Error(`unexpected ${name}`);
  if (answer instanceof Error) throw answer;
  return { rows: answer, rowCount: answer.length };
});
const withActor: WithActor = async (_token, run) => {
  try {
    return await run({ query: query as unknown as ActorTransaction["query"] });
  } catch (error) {
    rolledBack.push(error);
    throw error;
  }
};
let server: Running;

beforeEach(async () => {
  answers = {};
  calls.length = 0;
  rolledBack.length = 0;
  query.mockClear();
  server = await startServer({
    host: "127.0.0.1",
    port: 0,
    layers: createLayers({ expectedOrigin: ORIGIN }),
    databases: createDatabases(),
    routes: createSuggestionRoutesFor({ withActor: withRefs(withRefs(withActor)) }),
  });
});
afterEach(() => server.close());

function post(
  path: string,
  body: unknown,
  { token = TOKEN as string | null, type = "application/json" } = {},
) {
  return fetch(`http://127.0.0.1:${server.port}/api/v1/suggestions${path}`, {
    method: "POST",
    headers: {
      origin: ORIGIN,
      ...(token === null ? {} : { cookie: `__Host-ductus_session=${token}` }),
      "content-type": type,
    },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}
const codeOf = async (response: Response) =>
  [response.status, ((await response.json()) as { code: string }).code] as const;

const LIVE = [{ outcome: "state", content_hash: HASH, body: snapshot(TEXT) }];
const OPEN = {
  suggestionId: ID,
  anchor: ANCHOR,
  text: "četiri trga",
  state: "pending",
  isOwn: true,
  baseHash: HASH,
  createdWindow: new Date("2026-11-26T10:05:00.000Z"),
  decidedWindow: null,
};
/** The same as the database answers it: the reason is null when there is none. */
const ROW = { ...OPEN, rejectReason: null };

describe("the edge before the database", () => {
  it("refuses no session, another media type, bad JSON and a body outside the contract", async () => {
    for (const path of ["", "/list", "/accept", "/reject"]) {
      expect(await codeOf(await post(path, {}, { token: null }))).toEqual([401, "unauthorized"]);
      expect(await codeOf(await post(path, "{}", { type: "text/plain" }))).toEqual([
        415,
        "unsupported_media_type",
      ]);
      expect(await codeOf(await post(path, "{"))).toEqual([400, "invalid_json"]);
      expect(await codeOf(await post(path, []))).toEqual([422, "invalid_input"]);
    }
    for (const body of [{ suggestionId: "nije-uuid" }, { suggestionId: ID, x: 1 }, {}]) {
      expect(await codeOf(await post("/accept", body))).toEqual([422, "invalid_input"]);
      expect(await codeOf(await post("/reject", body))).toEqual([422, "invalid_input"]);
    }
    expect(await codeOf(await post("/list", { documentId: WORK, x: 1 }))).toEqual([
      422,
      "invalid_input",
    ]);
    expect(calls).toEqual([]);
  });

  it("reads a malformed work id as a missing work, before the database", async () => {
    expect(await codeOf(await post("/list", { documentId: " rad" }))).toEqual([404, "not_found"]);
    expect(
      await codeOf(await post("", { anchor: ANCHOR, documentId: "", text: "četiri trga" })),
    ).toEqual([404, "not_found"]);
    expect(calls).toEqual([]);
  });

  it("refuses a text equal to the quote, a control or bidi character, non-NFC text and a wrong range", async () => {
    for (const [anchor, text] of [
      [ANCHOR, "tri trga"],
      [ANCHOR, "a\u0007b"],
      [ANCHOR, "a‮b"],
      [ANCHOR, "é"],
      [ANCHOR, "a\nb"],
      [{ ...ANCHOR, endHint: 29 }, "četiri trga"],
      [{ ...ANCHOR, extra: 1 }, "četiri trga"],
    ] as const) {
      expect(await codeOf(await post("", { anchor, documentId: WORK, text }))).toEqual([
        422,
        "invalid_input",
      ]);
    }
    expect(calls).toEqual([]);
  });
});

describe("collaboration.suggestions-list.post and suggestions-list-reasons.post", () => {
  it("answers the rows of the database in the contract's shape", async () => {
    const rejected = {
      ...ROW,
      state: "rejected",
      decidedWindow: new Date("2026-11-26T11:00:00.000Z"),
    };
    const reason = "Izraz je naziv iz izvora.";
    answers = { listSuggestionsV2: [ROW, rejected, { ...rejected, rejectReason: reason }] };
    const pending = { ...OPEN, createdWindow: "2026-11-26T10:05:00.000Z" };
    const decided = { ...pending, state: "rejected", decidedWindow: "2026-11-26T11:00:00.000Z" };
    // E27: the reason only where there is one, never null; the older route never carries it.
    for (const [path, last] of [
      ["/list", decided],
      ["/list-with-reasons", { ...decided, rejectReason: reason }],
    ] as const) {
      const response = await post(path, { documentId: WORK });
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ suggestions: [pending, decided, last] });
    }
  });

  it.each(["/list", "/list-with-reasons"])(
    "%s: another's work is 404, a malformed row 503",
    async (path) => {
      answers = { listSuggestionsV2: refusal("ZD404") };
      expect(await codeOf(await post(path, { documentId: WORK }))).toEqual([404, "not_found"]);
      for (const row of [
        { ...ROW, state: "accepted" },
        { ...ROW, rejectReason: "Razlog." },
        { ...ROW, rejectReason: 1 },
      ]) {
        answers = { listSuggestionsV2: [row] };
        expect(await codeOf(await post(path, { documentId: WORK }))).toEqual([503, "unavailable"]);
      }
    },
  );
});

describe("collaboration.suggestions.post", () => {
  const body = { anchor: ANCHOR, documentId: WORK, text: "četiri trga" };

  it("stores the suggestion bound to the live state the teacher reads", async () => {
    answers = { readLiveState: LIVE, createSuggestion: [{ id: ID }] };
    const response = await post("", body);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ suggestionId: ID, baseHash: HASH });
    expect(query.mock.calls[1]?.[1]).toEqual([WORK, JSON.stringify(ANCHOR), "četiri trga", HASH]);
  });

  it("an anchor that no longer stands is 409 and rolls the stored row back", async () => {
    answers = { readLiveState: LIVE, createSuggestion: [{ id: ID }] };
    const moved = { ...body, anchor: { ...ANCHOR, quote: "dva trga" } };
    expect(await codeOf(await post("", moved))).toEqual([409, "conflict"]);
    expect(rolledBack).toHaveLength(1);
  });

  it("no relation is 404, the owner 403, a moved or submitted state 409", async () => {
    answers = { readLiveState: refusal("ZD403") };
    expect(await codeOf(await post("", body))).toEqual([404, "not_found"]);
    answers = { readLiveState: LIVE, createSuggestion: refusal("ZD403") };
    expect(await codeOf(await post("", body))).toEqual([403, "forbidden"]);
    answers = { readLiveState: LIVE, createSuggestion: refusal("ZD409") };
    expect(await codeOf(await post("", body))).toEqual([409, "conflict"]);
    answers = {
      readLiveState: [{ outcome: "submitted", content_hash: HASH, body: null }],
      createSuggestion: refusal("ZD409"),
    };
    expect(await codeOf(await post("", body))).toEqual([409, "conflict"]);
    answers = { readLiveState: refusal("ZD401") };
    expect(await codeOf(await post("", body))).toEqual([401, "unauthorized"]);
  });
});

describe("collaboration.suggestion-accept.post", () => {
  const decided = [
    {
      documentId: WORK,
      anchor: ANCHOR,
      text: "četiri trga",
      liveHash: HASH,
      liveBody: snapshot(TEXT),
    },
  ];

  const recorded = [{ done: "" }];

  it("answers the exact JCS bytes of the applied suggestion for live.document.put", async () => {
    answers = { decideSuggestion: decided, recordSuggestionApplication: recorded };
    const response = await post("/accept", { suggestionId: ID });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      suggestionId: ID,
      state: "accepted",
      baseHash: HASH,
      text: snapshot("Izmišljeni grad ima četiri trga."),
      change: {
        source: "teacher-suggestion",
        suggestionId: ID,
        nodeId: NODE,
        start: 20,
        end: 28,
        removed: "tri trga",
        inserted: "četiri trga",
      },
    });
    expect(query.mock.calls[0]?.[1]).toEqual([ID, "accept"]);
    // NAS-PROTO-PODRIJETLO-SRV: in the same transaction, the application as
    // recorded: the base, the hash of the answered bytes, the inserted range.
    expect(calls).toEqual(["decideSuggestion", "recordSuggestionApplication"]);
    expect(query.mock.calls[1]?.[1]).toEqual([
      ID,
      HASH,
      createHash("sha256").update(snapshot("Izmišljeni grad ima četiri trga.")).digest("hex"),
      NODE,
      20,
      31,
    ]);
    expect(rolledBack).toHaveLength(0);
  });

  it("a refused record rolls the decision back: accepted is never kept without its application", async () => {
    for (const [code, expected] of [
      ["ZD409", [409, "conflict"]],
      ["ZD422", [422, "invalid_input"]],
      ["XX000", [503, "unavailable"]],
    ] as const) {
      rolledBack.length = 0;
      answers = { decideSuggestion: decided, recordSuggestionApplication: refusal(code) };
      expect(await codeOf(await post("/accept", { suggestionId: ID }))).toEqual(expected);
      expect(rolledBack).toHaveLength(1);
    }
  });

  it("rolls back a different occurrence that shares only the final punctuation", async () => {
    const liveBody = snapshot("Naselje dobiva tri trga.");
    const liveHash = createHash("sha256").update(liveBody).digest("hex");
    answers = {
      decideSuggestion: [{ ...decided[0], liveBody, liveHash }],
      recordSuggestionApplication: recorded,
    };
    expect(await codeOf(await post("/accept", { suggestionId: ID }))).toEqual([409, "conflict"]);
    expect(calls).toEqual(["decideSuggestion"]);
    expect(rolledBack).toHaveLength(1);
  });

  it("a quote that no longer stands is 409 and the decision is rolled back", async () => {
    answers = {
      decideSuggestion: [
        {
          ...decided[0],
          liveBody: snapshot("Izmišljeni grad nema trgova."),
          liveHash: createHash("sha256")
            .update(snapshot("Izmišljeni grad nema trgova."))
            .digest("hex"),
        },
      ],
    };
    expect(await codeOf(await post("/accept", { suggestionId: ID }))).toEqual([409, "conflict"]);
    expect(rolledBack).toHaveLength(1);
  });

  it("applies a quote that moved past the bound of an input anchor", async () => {
    // The student wrote over a million characters before the quote after the
    // suggestion was made; the answer still fits the contract and is 200.
    const moved = `${"a".repeat(1_000_010)} ima tri trga.`;
    answers = {
      decideSuggestion: [
        {
          ...decided[0],
          liveBody: snapshot(moved),
          liveHash: createHash("sha256").update(snapshot(moved)).digest("hex"),
        },
      ],
      recordSuggestionApplication: recorded,
    };
    const response = await post("/accept", { suggestionId: ID });
    expect(response.status).toBe(200);
    const body = (await response.json()) as { change: { start: number; end: number } };
    expect(body.change).toMatchObject({ start: 1_000_015, end: 1_000_023 });
    expect(query.mock.calls[1]?.[1]?.slice(3)).toEqual([NODE, 1_000_015, 1_000_026]);
    expect(rolledBack).toHaveLength(0);
  });

  it("a live state that is not its hash's bytes is not applied", async () => {
    answers = { decideSuggestion: [{ ...decided[0], liveHash: "0".repeat(64) }] };
    expect(await codeOf(await post("/accept", { suggestionId: ID }))).toEqual([409, "conflict"]);
    expect(rolledBack).toHaveLength(1);
  });

  it("the teacher is 403, another's 404, a second decision 409", async () => {
    for (const [code, expected] of [
      ["ZD403", [403, "forbidden"]],
      ["ZD404", [404, "not_found"]],
      ["ZD409", [409, "conflict"]],
      ["XX000", [503, "unavailable"]],
    ] as const) {
      answers = { decideSuggestion: refusal(code) };
      expect(await codeOf(await post("/accept", { suggestionId: ID }))).toEqual(expected);
    }
  });
});

describe("versioned suggestions through their HTTP routes", () => {
  // Property order is JCS, including mark attributes and atom fields.
  const document = (version: number, replacement: string) =>
    JSON.stringify({
      ...(version >= 4 ? { cover: { place: "Izmišljeni grad" } } : {}),
      nodes: [
        {
          // ED-OGL-POPISI-SRV-2: v5 adds an aligned paragraph and a strike mark.
          ...(version === 5 ? { align: "justify" } : {}),
          children: [
            { marks: [], text: "Izmišljeni grad ima ", type: "text" },
            ...(version >= 3 ? [{ text: "Izmišljena bilješka.", type: "footnote" }] : []),
            {
              marks:
                version >= 4
                  ? [
                      "underline",
                      ...(version === 5 ? ["strike"] : []),
                      { href: "https://izmisljeno.invalid/izvor", type: "link" },
                    ]
                  : ["bold"],
              text: replacement,
              type: "text",
            },
            { marks: [], text: ".", type: "text" },
          ],
          id: NODE,
          type: "paragraph",
        },
      ],
      schemaVersion: version,
      sources: [],
    });
  const hash = (value: string) => createHash("sha256").update(value).digest("hex");

  it.each([2, 3, 4, 5])(
    "creates and accepts v%i, recording the exact canonical before/after hashes",
    async (version) => {
      const before = document(version, "tri trga");
      const after = document(version, "četiri trga");
      answers = {
        readLiveState: [{ outcome: "state", content_hash: hash(before), body: before }],
        createSuggestion: [{ id: ID }],
        decideSuggestion: [
          {
            documentId: WORK,
            anchor: ANCHOR,
            text: "četiri trga",
            liveHash: hash(before),
            liveBody: before,
          },
        ],
        recordSuggestionApplication: [{ done: "" }],
      };
      const created = await post("", { documentId: WORK, anchor: ANCHOR, text: "četiri trga" });
      expect(created.status).toBe(200);
      expect(await created.json()).toEqual({ suggestionId: ID, baseHash: hash(before) });
      const accepted = await post("/accept", { suggestionId: ID });
      expect(accepted.status).toBe(200);
      expect(await accepted.json()).toEqual({
        suggestionId: ID,
        state: "accepted",
        baseHash: hash(before),
        text: after,
        change: {
          source: "teacher-suggestion",
          suggestionId: ID,
          nodeId: NODE,
          start: 20,
          end: 28,
          removed: "tri trga",
          inserted: "četiri trga",
        },
      });
      expect(query.mock.calls.at(-1)?.[1]).toEqual([ID, hash(before), hash(after), NODE, 20, 31]);
      expect(rolledBack).toHaveLength(0);
    },
  );

  // v5 is known since ED-OGL-POPISI-SRV-2, so the unknown version is 6.
  it.each(["wrong hash", "noncanonical", "unknown version", "crossed atom"])(
    "rolls back a v4 create and accept with %s",
    async (failure) => {
      let before = document(4, "tri trga");
      if (failure === "noncanonical") before = ` ${before}`;
      if (failure === "unknown version")
        before = before.replace('"schemaVersion":4', '"schemaVersion":6');
      if (failure === "crossed atom") {
        const doc = JSON.parse(before) as { nodes: { children: unknown[] }[] };
        doc.nodes[0]!.children.splice(
          2,
          1,
          { marks: [], text: "tri", type: "text" },
          { text: "Uvijek ostaje", type: "footnote" },
          { marks: [], text: " trga", type: "text" },
        );
        before = JSON.stringify(doc);
      }
      const baseHash = failure === "wrong hash" ? "f".repeat(64) : hash(before);
      answers = {
        readLiveState: [{ outcome: "state", content_hash: baseHash, body: before }],
        createSuggestion: [{ id: ID }],
        decideSuggestion: [
          {
            documentId: WORK,
            anchor: ANCHOR,
            text: "četiri trga",
            liveHash: baseHash,
            liveBody: before,
          },
        ],
      };
      expect(
        await codeOf(await post("", { documentId: WORK, anchor: ANCHOR, text: "četiri trga" })),
      ).toEqual([409, "conflict"]);
      expect(await codeOf(await post("/accept", { suggestionId: ID }))).toEqual([409, "conflict"]);
      expect(calls).not.toContain("recordSuggestionApplication");
      expect(rolledBack).toHaveLength(2);
    },
  );
});

describe("collaboration.suggestion-reject.post", () => {
  it("answers 204 and passes the decision, without a reason and with one", async () => {
    answers = { rejectSuggestion: [{}] };
    const longest = "„".repeat(300);
    for (const [body, reason] of [
      [{ suggestionId: ID }, null],
      [{ suggestionId: ID, reason: "Izraz je naziv iz izvora." }, "Izraz je naziv iz izvora."],
      [{ suggestionId: ID, reason: longest }, longest],
    ] as const) {
      query.mockClear();
      expect((await post("/reject", body)).status).toBe(204);
      expect(query.mock.calls.map((call) => call[1])).toEqual([[ID, reason]]);
    }
  });

  it("refuses a blank, too long or badly formed reason before the database", async () => {
    for (const reason of [
      "",
      "   ",
      "a".repeat(301),
      "a\nb",
      "a\u0007b",
      "a\u202eb",
      "e\u0301",
      "\ud800",
      null,
      1,
    ]) {
      expect(await codeOf(await post("/reject", { suggestionId: ID, reason }))).toEqual([
        422,
        "invalid_input",
      ]);
    }
    expect(calls).toEqual([]);
  });

  it("the teacher is 403, another's 404, a second decision 409", async () => {
    for (const [code, expected] of [
      ["ZD403", [403, "forbidden"]],
      ["ZD404", [404, "not_found"]],
      ["ZD409", [409, "conflict"]],
      ["ZD422", [422, "invalid_input"]],
    ] as const) {
      answers = { rejectSuggestion: refusal(code) };
      expect(await codeOf(await post("/reject", { suggestionId: ID }))).toEqual(expected);
    }
  });
});

describe("collaboration.suggestion-origins.post", () => {
  const range = { suggestionId: ID, nodeId: NODE, start: 20, end: 31 };

  it("answers the ranges bound to exactly the asked revision", async () => {
    answers = { suggestionOriginRanges: [range] };
    const response = await post("/origins", { documentId: WORK, revision: 6 });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      revision: 6,
      ranges: [{ ...range, source: "teacher-suggestion" }],
    });
    expect(query.mock.calls[0]?.[1]).toEqual([WORK, 6]);
  });

  it("an empty list for a revision without a binding", async () => {
    answers = { suggestionOriginRanges: [] };
    const response = await post("/origins", { documentId: WORK, revision: 5 });
    expect(await response.json()).toEqual({ revision: 5, ranges: [] });
  });

  it("refuses a bad body before the database, reads a malformed work as missing", async () => {
    for (const body of [
      { documentId: WORK },
      { documentId: WORK, revision: -1 },
      { documentId: WORK, revision: 1.5 },
      { documentId: WORK, revision: "6" },
      { documentId: WORK, revision: 6, source: "teacher-suggestion" },
    ]) {
      expect(await codeOf(await post("/origins", body))).toEqual([422, "invalid_input"]);
    }
    expect(await codeOf(await post("/origins", { documentId: " rad", revision: 1 }))).toEqual([
      404,
      "not_found",
    ]);
    expect(calls).toEqual([]);
  });

  it("another's work is 404; a malformed row is 503, never passed on", async () => {
    answers = { suggestionOriginRanges: refusal("ZD404") };
    expect(await codeOf(await post("/origins", { documentId: WORK, revision: 6 }))).toEqual([
      404,
      "not_found",
    ]);
    for (const row of [
      { ...range, start: 9, end: 3 },
      { ...range, suggestionId: "nije-uuid" },
      { ...range, start: -1 },
    ]) {
      answers = { suggestionOriginRanges: [row] };
      expect(await codeOf(await post("/origins", { documentId: WORK, revision: 6 }))).toEqual([
        503,
        "unavailable",
      ]);
    }
  });
});

/** The key as a client may write it; the database gets it in lowercase. */
const REQUEST_KEY = "6A5B4C3D-2E1F-4A0B-9C8D-7E6F5A4B3C99";
const STORED_KEY = REQUEST_KEY.toLowerCase();

describe("collaboration.suggestions.post with a request key (ARH-S9b)", () => {
  const input = { anchor: ANCHOR, text: "četiri trga" };
  const keyed = { ...input, documentId: WORK, requestKey: REQUEST_KEY };

  it("takes a new key first and records the suggestion under it", async () => {
    answers = {
      takeWorkRequestKey: [{ id: null, baseHash: null }],
      readLiveState: LIVE,
      createSuggestion: [{ id: ID }],
      recordWorkRequestKey: [{}],
    };
    const response = await post("", keyed);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ suggestionId: ID, baseHash: HASH });
    expect(calls).toEqual([
      "takeWorkRequestKey",
      "readLiveState",
      "createSuggestion",
      "recordWorkRequestKey",
    ]);
    expect(query.mock.calls[0]![1]).toEqual([WORK, STORED_KEY, JSON.stringify(input)]);
    expect(query.mock.calls[3]![1]).toEqual([WORK, STORED_KEY, ID]);
  });

  it("answers a repeat with the first suggestion and its text, without writing", async () => {
    answers = { takeWorkRequestKey: [{ id: ID, baseHash: HASH }] };
    const response = await post("", keyed);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ suggestionId: ID, baseHash: HASH });
    expect(calls).toEqual(["takeWorkRequestKey"]);
  });

  it("rolls the key back with a suggestion whose anchor no longer stands", async () => {
    answers = {
      takeWorkRequestKey: [{ id: null, baseHash: null }],
      readLiveState: LIVE,
      createSuggestion: [{ id: ID }],
    };
    const moved = { ...keyed, anchor: { ...ANCHOR, quote: "dva trga" } };
    expect(await codeOf(await post("", moved))).toEqual([409, "conflict"]);
    expect(rolledBack).toHaveLength(1);
    expect(calls).not.toContain("recordWorkRequestKey");
  });

  it("other content is 409, a lost relation 404, a bad key 422 unread", async () => {
    answers = { takeWorkRequestKey: refusal("ZD409") };
    expect(await codeOf(await post("", keyed))).toEqual([409, "conflict"]);
    answers = { takeWorkRequestKey: refusal("ZD404") };
    expect(await codeOf(await post("", keyed))).toEqual([404, "not_found"]);
    calls.length = 0;
    const bad = { ...keyed, requestKey: "nije-uuid" };
    expect(await codeOf(await post("", bad))).toEqual([422, "invalid_input"]);
    expect(calls).toEqual([]);
  });
});
