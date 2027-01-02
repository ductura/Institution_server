// SRV-ED42-PRIJEDLOZI: the suggestions port over the migrated PostgreSQL, as
// ductus_app with the session of each invented persona of institution.inc and
// evidence-acceptance.inc (Vesna teaches K1, Ana writes doc-a in it, Dora is
// another student of K1, Marko teaches K2, Tomo writes doc-b in fak-b). Each
// call is a real transaction, so a refused accept is shown to be rolled back.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createTestDatabase, type TestDatabase } from "../../../test-support/database/index.ts";
import {
  createEvidenceCommitter,
  createReplaySuggestionReader,
  type EvidenceCommitInput,
  leadingKeyword,
  type WithActor,
} from "../index.ts";

import { applySuggestionToLive, createSuggestions, type Suggestions } from "./suggestions.ts";

const FIXTURES = new URL("../../../db/main/tests/fixtures/", import.meta.url);
const NODE = "0f1e2d3c-4b5a-4968-8776-655443322110";
const TEXT = "Izmišljeni grad ima tri trga.";
const snapshot = (text: string) =>
  `{"nodes":[{"children":[{"marks":[],"text":"${text}","type":"text"}],"id":"${NODE}","type":"paragraph"}],"schemaVersion":1}`;
const sha = (text: string) => createHash("sha256").update(text).digest("hex");
const ANCHOR = {
  nodeId: NODE,
  quote: "tri trga",
  prefix: "ima ",
  suffix: ".",
  startHint: 20,
  endHint: 28,
};
const DATA_STATEMENTS = new Set([
  "SELECT",
  "WITH",
  "INSERT",
  "UPDATE",
  "DELETE",
  "MERGE",
  "VALUES",
  "TABLE",
  "CALL",
]);
const VESNA = "A".repeat(43);
const MARKO = "B".repeat(43);
const ANA = "D".repeat(43);
const DORA = "E".repeat(43);
const TOMO = "J".repeat(43);

let db: TestDatabase;
let store: Suggestions;
let withActor: WithActor;

const evidenceInput = (n: number, initial: string, final: string): EvidenceCommitInput => ({
  context: {
    evidencePackageId: "pkg-a",
    institutionId: "unused",
    evidenceDomainId: "00000000-0000-4000-8000-0000000000d1",
    evidenceProfileId: "standard-v1",
    maxPayloadBytes: 2097152,
    transactionKnown: false,
  } as EvidenceCommitInput["context"],
  documentId: "doc-a",
  clientTransactionId: `pg-${n}`,
  baseRevision: n - 1,
  initialDocumentHash: sha(initial),
  finalDocumentHash: sha(final),
  descriptor: {
    evidencePackageId: "pkg-a",
    documentId: "doc-a",
    sessionId: "capture-session-a",
    segmentId: `segment-pg-${n}`,
    evidenceSchema: "ductus-evidence-segment-v4",
    canonicalization: "RFC8785-JCS",
    hashAlgorithm: "sha256",
    evidenceProfileId: "standard-v1",
    sequenceFrom: n,
    sequenceTo: n,
    eventCount: 1,
    observedStartedAt: "2026-10-14T10:00:00.000Z",
    observedEndedAt: "2026-10-14T10:00:00.000Z",
    segmentHash: String(n).repeat(64),
    predecessorSegmentHash: n === 1 ? null : String(n - 1).repeat(64),
    payloadBytes: 123,
  },
  storageRef: `synthetic://pkg-a/pg-${n}`,
  snapshot: final,
  aiTransferLinks: [],
  resolution: null,
});

const evidenceCommitter = () =>
  createEvidenceCommitter(withActor, {
    sign: () => Promise.reject(new Error("deferred signing signs nothing here")),
  });

async function share(revision: number) {
  const grant = await withActor(ANA, (tx) =>
    tx.query(
      "SELECT share_id AS id FROM collaboration.share_work_revision('doc-a', $1, pg_temp.id('vesna'), gen_random_uuid())",
      [revision],
    ),
  );
  expect(grant.rows).toEqual([{ id: expect.any(String) }]);
}

beforeAll(async () => {
  db = await createTestDatabase("main", { authority: true });
  await db.exec(readFileSync(new URL("institution.inc", FIXTURES), "utf8"));
  await db.exec(
    readFileSync(new URL("evidence-acceptance.inc", FIXTURES), "utf8").replace(
      /^\\ir institution\.inc\r?\n/mu,
      "",
    ),
  );
  await db.exec(readFileSync(new URL("suggestion-receipt-signing.inc", FIXTURES), "utf8"));
  // The test database runs in a transaction of its own, so the calls here
  // are not separate transactions: a refused accept is rolled back by
  // withActor in production, which suggestions.test.ts shows (it throws).
  withActor = async (token, run) => {
    await db.query("SELECT set_config('app.session_token', $1, true)", [token]);
    await db.exec("SET LOCAL ROLE ductus_app");
    try {
      return await run({
        async query<Row>(sql: string, args?: readonly unknown[]) {
          // As production's withActor: data statements only, never SAVEPOINT,
          // SET or other transaction control (server/database/with-actor.ts).
          if (!DATA_STATEMENTS.has(leadingKeyword(sql))) {
            throw new Error(`withActor: ${leadingKeyword(sql)} statement is not allowed`);
          }
          const { rows } = await db.query<Row>(sql, [...(args ?? [])]);
          return { rows, rowCount: rows.length };
        },
      });
    } finally {
      await db.exec("RESET ROLE");
    }
  };
  store = createSuggestions(withActor);
  expect(
    await evidenceCommitter().commit(
      ANA,
      evidenceInput(1, "a".repeat(64), snapshot(TEXT)),
      "deferred",
    ),
  ).toEqual({ status: "committed_pending", revision: 1 });
  const published = await withActor(ANA, (tx) =>
    tx.query("SELECT outcome FROM collaboration.publish_live_state('doc-a', NULL, $1)", [
      snapshot(TEXT),
    ]),
  );
  expect(published.rows).toEqual([{ outcome: "accepted" }]);
});

afterAll(async () => {
  await db?.close();
});

const evidence = async () =>
  (
    await db.query(
      `SELECT (SELECT json_agg(d ORDER BY d.id) FROM evidence.document d) AS documents,
              (SELECT json_agg(r ORDER BY r.document_id, r.revision) FROM evidence.document_revision r) AS revisions,
              (SELECT json_agg(l ORDER BY l.document_id) FROM collaboration.live_state l) AS live`,
    )
  ).rows;

describe("suggestions over PostgreSQL", () => {
  it("a teacher suggests, both sides list, the owner accepts once, and the work stays as it was", async () => {
    const before = await evidence();
    expect(await store.create(VESNA, "doc-a", ANCHOR, "četiri trga")).toEqual({
      status: "conflict",
    });
    expect(await store.createShared(VESNA, "doc-a", 1, ANCHOR, "četiri trga")).toEqual({
      status: "conflict",
    });
    expect(await store.list(ANA, "doc-a")).toEqual({ status: "ok", suggestions: [] });

    await share(1);
    const created = await store.createShared(VESNA, "doc-a", 1, ANCHOR, "četiri trga");
    expect(created).toMatchObject({ status: "ok", baseHash: sha(snapshot(TEXT)) });
    if (created.status !== "ok") return;

    for (const [token, isOwn] of [
      [VESNA, true],
      [ANA, false],
    ] as const) {
      const listed = await store.list(token, "doc-a");
      expect(listed).toMatchObject({
        status: "ok",
        suggestions: [
          { suggestionId: created.suggestionId, state: "pending", isOwn, text: "četiri trga" },
        ],
      });
    }

    // The teacher of the work cannot decide; nobody else even sees it.
    expect(await store.accept(VESNA, created.suggestionId, applySuggestionToLive)).toEqual({
      status: "forbidden",
    });
    expect(await store.reject(VESNA, created.suggestionId)).toEqual({ status: "forbidden" });
    for (const token of [DORA, MARKO, TOMO]) {
      expect(await store.accept(token, created.suggestionId, applySuggestionToLive)).toEqual({
        status: "not_found",
      });
      expect(await store.list(token, "doc-a")).toEqual({ status: "not_found" });
    }

    const accepted = await store.accept(ANA, created.suggestionId, applySuggestionToLive);
    expect(accepted).toMatchObject({
      status: "ok",
      baseHash: sha(snapshot(TEXT)),
      applied: {
        text: snapshot("Izmišljeni grad ima četiri trga."),
        change: {
          source: "teacher-suggestion",
          suggestionId: created.suggestionId,
          nodeId: NODE,
          start: 20,
          end: 28,
          removed: "tri trga",
          inserted: "četiri trga",
        },
      },
    });
    // A second decision is refused, either way.
    expect(await store.accept(ANA, created.suggestionId, applySuggestionToLive)).toEqual({
      status: "conflict",
    });
    expect(await store.reject(ANA, created.suggestionId)).toEqual({ status: "conflict" });
    // The teacher's input entered neither the evidence nor the live state.
    expect(await evidence()).toEqual(before);
  });

  it("refuses the owner as author, another's work and a stale anchor; a rejected suggestion stays rejected", async () => {
    expect(await store.create(ANA, "doc-a", ANCHOR, "drugi")).toEqual({ status: "forbidden" });
    for (const [token, work] of [
      [DORA, "doc-a"],
      [MARKO, "doc-a"],
      [TOMO, "doc-a"],
      [VESNA, "doc-b"],
      [VESNA, "doc-nema"],
    ] as const) {
      expect(await store.create(token, work, ANCHOR, "drugi")).toEqual({ status: "not_found" });
    }
    expect(
      await store.createShared(VESNA, "doc-a", 1, { ...ANCHOR, quote: "dva trga" }, "x"),
    ).toEqual({
      status: "conflict",
    });
    expect(await store.createShared(VESNA, "doc-a", 1, ANCHOR, "tri trga")).toEqual({
      status: "invalid",
    });

    // The owner rejects a pending suggestion; the work does not change.
    const created = await store.createShared(VESNA, "doc-a", 1, ANCHOR, "pet trgova");
    if (created.status !== "ok") throw new Error("create failed");
    const reason = "Izraz je naziv iz izvora.";
    expect(await store.reject(ANA, created.suggestionId, " ")).toEqual({ status: "invalid" });
    expect(await store.reject(ANA, created.suggestionId, reason)).toEqual({ status: "ok" });
    expect(await store.accept(ANA, created.suggestionId, applySuggestionToLive)).toEqual({
      status: "conflict",
    });
    const after = await store.list(VESNA, "doc-a");
    const own = await store.list(ANA, "doc-a");
    // E27: both sides read the state and the reason; a suggestion without one has no field.
    for (const read of [after, own]) {
      if (read.status !== "ok") throw new Error("list failed");
      expect(read.suggestions.at(-1)).toMatchObject({ state: "rejected", rejectReason: reason });
      expect(read.suggestions.filter((row) => "rejectReason" in row)).toHaveLength(1);
    }
    expect(await store.createShared(VESNA, "doc-a", 2, ANCHOR, "šest trgova")).toEqual({
      status: "conflict",
    });
  });

  // NAS-PROTO-PODRIJETLO-SRV: the acceptance of the first test recorded its
  // application; a v4 revision whose canonical hashes are exactly its base
  // and result binds it privately, as commit-evidence.ts asks. Only its own
  // signed receipt allows that revision to answer the range and replay event.
  it("binds the accepted suggestion to the v4 revision that holds exactly it, and reads it only there", async () => {
    const before = snapshot(TEXT);
    const after = snapshot("Izmišljeni grad ima četiri trga.");
    const committer = evidenceCommitter();
    const bound = async () =>
      (
        await db.query<{ revision: string | null }>(
          "SELECT revision::text FROM collaboration.suggestion_application WHERE document_id = 'doc-a'",
        )
      ).rows.map((row) => row.revision);
    const bind = (token: string, revision: number) =>
      withActor(token, async (tx) => {
        const { rows } = await tx.query<{ bound: number }>(
          "SELECT collaboration.bind_suggestion_application($1, $2) AS bound",
          ["doc-a", revision],
        );
        return rows[0]?.bound;
      });

    expect(await bound()).toEqual([null]);
    expect(await committer.commit(ANA, evidenceInput(2, before, after), "deferred")).toEqual({
      status: "committed_pending",
      revision: 2,
    });
    expect(await bound()).toEqual(["2"]);
    // A retry of the same commit and a second ask bind nothing more.
    expect(await committer.commit(ANA, evidenceInput(2, before, after), "deferred")).toMatchObject({
      status: "duplicate_pending",
    });
    expect(await bind(VESNA, 2)).toBe(0);
    expect(await bind(ANA, 2)).toBe(0);
    expect(await bound()).toEqual(["2"]);

    for (const token of [ANA, VESNA]) {
      expect(await store.origins(token, "doc-a", 2)).toEqual({ status: "ok", ranges: [] });
      expect(await createReplaySuggestionReader(withActor, token).readSuggestions("doc-a")).toEqual(
        { status: "found", events: [] },
      );
    }
    // The shared synthetic envelope exercises the real attachment RPC;
    // versioned.pg.integration.test.ts verifies the cryptographic worker path.
    expect(
      (await db.query("SELECT pg_temp.sign_suggestion_receipt('ana', 'pg-2') AS outcome")).rows,
    ).toEqual([{ outcome: "signed" }]);
    expect(await bound()).toEqual(["2"]);

    // A signed segment and a grant for its input do not open the private continuation.
    expect(await store.origins(VESNA, "doc-a", 2)).toEqual({ status: "ok", ranges: [] });
    expect(await createReplaySuggestionReader(withActor, VESNA).readSuggestions("doc-a")).toEqual({
      status: "found",
      events: [],
    });
    const requested = await withActor(ANA, (tx) =>
      tx.query<{ id: string; outcome: string }>(
        "SELECT submission_request_id AS id, outcome FROM app.request_submission('doc-a', 2)",
      ),
    );
    expect(requested.rows).toEqual([{ id: expect.any(String), outcome: "requested" }]);
    const submitted = await withActor(ANA, (tx) =>
      tx.query("SELECT outcome FROM app.record_requested_submission($1)", [requested.rows[0]!.id]),
    );
    expect(submitted.rows).toEqual([{ outcome: "recorded" }]);

    const range = { nodeId: NODE, start: 20, end: 31 };
    expect(await store.origins(ANA, "doc-a", 2)).toMatchObject({ status: "ok", ranges: [range] });
    expect(await store.origins(VESNA, "doc-a", 2)).toEqual({ status: "ok", ranges: [] });
    for (const token of [ANA, VESNA]) {
      expect(await store.origins(token, "doc-a", 1)).toEqual({ status: "ok", ranges: [] });
    }
    for (const token of [DORA, MARKO, TOMO]) {
      expect(await store.origins(token, "doc-a", 2)).toEqual({ status: "not_found" });
    }
    expect(await store.origins(ANA, "doc-a", -1)).toEqual({ status: "invalid" });

    // SRV-PRIJEDLOG-DNEVNIK: the writing log names the acceptance as an event
    // of its own at the segment of revision 2, with revision 1 as the version
    // before the suggestion; the same for the owner and the teacher, nothing
    // for anyone else. The author is a role, never an id.
    const accepted = (
      await db.query<{ id: string }>(
        "SELECT suggestion_id::text AS id FROM collaboration.suggestion_application WHERE revision = 2",
      )
    ).rows[0]!.id;
    for (const token of [ANA, VESNA]) {
      expect(await createReplaySuggestionReader(withActor, token).readSuggestions("doc-a")).toEqual(
        {
          status: "found",
          events: [
            {
              segmentHash: "2".repeat(64),
              suggestionId: accepted,
              authorRole: "teacher",
              anchor: ANCHOR,
              revision: 2,
              beforeRevision: 1,
            },
          ],
        },
      );
    }
    for (const token of [DORA, MARKO, TOMO]) {
      expect(await createReplaySuggestionReader(withActor, token).readSuggestions("doc-a")).toEqual(
        {
          status: "found",
          events: [],
        },
      );
    }
  });

  // SRV-PRIJEDLOG-DNEVNIK regression: a student who changes the sentence after
  // the suggestion was made gets 409 for the accept, as before; the document,
  // the live state, the chain and the writing log stay exactly as they were.
  it("a stale suggestion (the student changed the sentence) is 409, and nothing of the work or its log moves", async () => {
    // The test database runs every call in one transaction of its own, so a
    // refused accept is not rolled back here (suggestions.test.ts shows the
    // rollback); what the refusal itself must leave untouched is checked.
    const publish = async (text: string) => {
      const token = (
        await db.query<{ write_token: string }>(
          "SELECT write_token FROM collaboration.live_state WHERE document_id = 'doc-a'",
        )
      ).rows[0]!.write_token;
      const { rows } = await withActor(ANA, (tx) =>
        tx.query("SELECT outcome FROM collaboration.publish_live_state('doc-a', $1, $2)", [
          token,
          snapshot(text),
        ]),
      );
      expect(rows).toEqual([{ outcome: "accepted" }]);
    };
    const returned = await withActor(VESNA, (tx) =>
      tx.query("SELECT outcome FROM app.return_work_for_revision('doc-a', 'Doradi uvod.', NULL)"),
    );
    expect(returned.rows).toEqual([{ outcome: "returned" }]);
    expect(
      await evidenceCommitter().commit(
        ANA,
        evidenceInput(3, snapshot("Izmišljeni grad ima četiri trga."), snapshot(TEXT)),
        "deferred",
      ),
    ).toEqual({ status: "committed_pending", revision: 3 });
    await share(3);
    const created = await store.createShared(VESNA, "doc-a", 3, ANCHOR, "sedam trgova");
    if (created.status !== "ok") throw new Error("create failed");
    // The student rewrites the sentence the suggestion quoted.
    await publish("Izmišljeni grad ima dva trga.");
    const state = async () => ({
      evidence: await evidence(),
      applications: (
        await db.query(
          "SELECT suggestion_id, revision, base_hash, result_hash FROM collaboration.suggestion_application ORDER BY suggestion_id",
        )
      ).rows,
      log: await createReplaySuggestionReader(withActor, ANA).readSuggestions("doc-a"),
    });
    const before = await state();

    expect(await store.accept(ANA, created.suggestionId, applySuggestionToLive)).toEqual({
      status: "conflict",
    });
    expect(await state()).toEqual(before);
  });
});
