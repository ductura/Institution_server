// Real v4 documents enter through the work opener and evidence HTTP route;
// the teacher creates a suggestion and its owner accepts through HTTP too.
// The recorded hashes bind only an exact revision, never a segment that also
// carries the student's edit. All identities and text come from invented fixtures.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

import { expect, it } from "vitest";

import { createTestDatabase, exclusive } from "../../../test-support/database/index.ts";
import { DOMAIN, testSigner } from "../../../test-support/pending-receipt/index.ts";
import {
  createActorReader,
  createEvidenceCommitHistory,
  createEvidenceCommitter,
  createReplaySuggestionReader,
  createWorkOpener,
  type WithActor,
} from "../../database/index.ts";
import {
  createEvidenceService,
  verifyCanonicalEvidencePayloadV2,
  verifyVersionedDocumentSnapshot,
} from "../../evidence/index.ts";
import {
  createEditStepsV4Replayer,
  InMemoryEvidencePayloadStore,
} from "../../external/storage/index.ts";
import {
  createCollaborationCommentsRouteFor,
  createDatabases,
  createEvidenceCommitRoute,
  createLayers,
  startServer,
} from "../index.ts";

import { createSuggestionRoutesFor } from "./index.ts";

const ORIGIN = "https://ductura.example.invalid";
const NODE = "00000000-0000-4000-8000-000000000000";
const PREFIX = "📚 Izmišljeni grad ima ";
const QUOTE = "tri trga";
const KEY = "kljuc-izmisljeni-prijedlog-v4";
const MARKS = [
  { type: "underline" },
  { type: "link", attrs: { href: "https://izmisljeno.invalid" } },
];
const replayer = createEditStepsV4Replayer();
type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
type State = { canonical: Json; hash: string };

// RFC 8785 for this fixture's strings, small integers, arrays and objects.
// HTTP does not import domain (docs/server-map.md §2).
function jcs(value: Json): string {
  if (Array.isArray(value)) return `[${value.map(jcs).join(",")}]`;
  if (value !== null && typeof value === "object") {
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${jcs(value[key]!)}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}
const sha = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");
const b64 = (text: string) => Buffer.from(text, "utf8").toString("base64");

function segmentOf(edit: {
  documentId: string;
  evidenceProfileId: string;
  id: string;
  sequence: number;
  before: State;
  predecessor: string | null;
  steps: Json[];
}) {
  let state = edit.before;
  const events = edit.steps.map((step, index) => {
    const loaded = replayer.load(state.canonical as never);
    const replacement = step as { stepType: string; from: number; to: number };
    const recorded =
      replacement.stepType === "replace" && replacement.to > replacement.from
        ? {
            ...(step as Record<string, Json>),
            removedSha256: sha(
              jcs(loaded.doc.slice(replacement.from, replacement.to).toJSON() as Json),
            ),
          }
        : step;
    const event = {
      sequence: edit.sequence + index,
      source: "editor",
      steps: [recorded],
      touchedNodeIds: [NODE],
      beforeDocumentHash: state.hash,
      afterDocumentHash: "",
    };
    const canonical = replayer.toCanonical(replayer.apply(loaded, event as never));
    state = { canonical: canonical as Json, hash: sha(jcs(canonical as Json)) };
    event.afterDocumentHash = state.hash;
    return event;
  });
  const canonical = jcs({
    evidenceSchema: "ductus-evidence-segment-v2",
    canonicalization: "RFC8785-JCS",
    hashAlgorithm: "sha256",
    documentId: edit.documentId,
    sessionId: "sesija-prijedlozi-v4",
    segmentId: edit.id,
    sequenceFrom: edit.sequence,
    sequenceTo: edit.sequence + events.length - 1,
    observedStartedAt: "2026-12-01T10:00:00.000Z",
    observedEndedAt: "2026-12-01T10:00:00.000Z",
    initialDocumentHash: edit.before.hash,
    finalDocumentHash: state.hash,
    predecessorSegmentHash: edit.predecessor,
    events,
    captureContext: { editorModel: "prosemirror", transactionFormat: "ductus-edit-steps-v4" },
    evidenceProfileId: edit.evidenceProfileId,
  });
  return {
    segment: b64(canonical),
    segmentHash: sha(canonical),
    document: b64(jcs(state.canonical)),
    after: state,
  };
}

it("creates and accepts v4 over HTTP, binds exact hashes for both roles and leaves a mixed edit unattributed", async () => {
  const db = await createTestDatabase("main", { authority: true });
  try {
    await db.exec(
      readFileSync(
        new URL("../../../db/main/tests/fixtures/institution.inc", import.meta.url),
        "utf8",
      ),
    );
    const signer = testSigner(KEY);
    await db.exec("SET LOCAL ROLE ductus_evidence");
    await db.query(
      "INSERT INTO evidence.domain (id, institution_id, region) VALUES ($1, pg_temp.id('fak_a'), 'eu-central-1')",
      [DOMAIN],
    );
    await db.query(
      `INSERT INTO evidence.signing_key (key_id, key_version, evidence_domain_id, institution_id,
      purpose, algorithm, key_base64url, valid_from)
      VALUES ($1, '1', $2, pg_temp.id('fak_a'), 'receipt', 'Ed25519', $3, date_trunc('minute', now()) - interval '1 day')`,
      [KEY, DOMAIN, signer.key().keyBase64Url],
    );
    await db.exec("RESET ROLE");
    const tokenOf = async (name: string) =>
      (await db.query<{ token: string }>("SELECT token FROM tok WHERE name = $1", [name])).rows[0]!
        .token;
    const ana = await tokenOf("ana");
    const vesna = await tokenOf("vesna");
    const dora = await tokenOf("dora");
    // The test handle owns the outer rollback; each actor uses its one
    // connection exclusively, including role and session selection.
    const withActor: WithActor = (token, run) =>
      exclusive(db, async () => {
        await db.query("SELECT set_config('app.session_token', $1, true)", [token]);
        await db.exec("SET LOCAL ROLE ductus_app");
        try {
          return await run({
            async query<Row>(sql: string, values?: readonly unknown[]) {
              const { rows } = await db.query<Row>(sql, [...(values ?? [])]);
              return { rows, rowCount: rows.length };
            },
          });
        } finally {
          await db.exec("RESET ROLE");
        }
      });
    const opened = await createWorkOpener(withActor).openWork(
      ana,
      "00000000-0000-4000-8000-0000000000a1",
      true,
    );
    if (!opened.ok) throw new Error(opened.error.code);
    const { documentId, documentHash, evidenceProfileId } = opened.value;
    const zero: State = {
      canonical: {
        nodes: [{ children: [], id: NODE, type: "paragraph" }],
        schemaVersion: 4,
        sources: [],
      },
      hash: documentHash,
    };
    expect(sha(jcs(zero.canonical))).toBe(documentHash);
    const running = await startServer({
      host: "127.0.0.1",
      port: 0,
      databases: createDatabases(),
      layers: createLayers({ expectedOrigin: ORIGIN }),
      routes: [
        ...createSuggestionRoutesFor({ withActor }),
        createCollaborationCommentsRouteFor({ withActor }),
        createEvidenceCommitRoute({
          actorReader: createActorReader(withActor),

          evidence: createEvidenceService({
            committer: createEvidenceCommitter(withActor, signer.provider),
            payloads: new InMemoryEvidencePayloadStore(),
            history: createEvidenceCommitHistory(withActor),
            textReplayerOf: (version) => (version === 4 ? replayer : null),
          }),
        }),
      ],
    });
    try {
      const post = async (token: string, path: string, body: unknown) => {
        const answer = await fetch(`http://127.0.0.1:${running.port}/api/v1${path}`, {
          method: "POST",
          headers: {
            cookie: `__Host-ductus_session=${token}`,
            origin: ORIGIN,
            "sec-fetch-site": "same-origin",
            "content-type": "application/json",
            "ductus-protocol": "1",
          },
          body: JSON.stringify(body),
        });
        return { status: answer.status, body: (await answer.json()) as Record<string, unknown> };
      };
      const commit = (tx: string, baseRevision: number, edit: ReturnType<typeof segmentOf>) =>
        post(ana, "/evidence/commit", {
          documentId,
          clientTransactionId: tx,
          baseRevision,
          segments: [edit.segment],
          document: edit.document,
        });
      const publish = async (state: State) => {
        const current = await db.query<{ writeToken: string }>(
          'SELECT write_token AS "writeToken" FROM collaboration.live_state WHERE document_id = $1',
          [documentId],
        );
        const result = await withActor(ana, (tx) =>
          tx.query("SELECT outcome FROM collaboration.publish_live_state($1, $2, $3)", [
            documentId,
            current.rows[0]?.writeToken ?? null,
            jcs(state.canonical),
          ]),
        );
        expect(result.rows).toEqual([{ outcome: "accepted" }]);
      };
      const initial = segmentOf({
        documentId,
        evidenceProfileId,
        id: "prijedlog-pocetak",
        sequence: 1,
        before: zero,
        predecessor: null,
        steps: [
          {
            stepType: "replace",
            from: 1,
            to: 1,
            slice: {
              content: [
                { type: "text", text: PREFIX },
                { type: "footnote", text: "Izmišljena bilješka." },
                { type: "text", text: QUOTE, marks: MARKS },
                { type: "text", text: "." },
              ],
            },
          },
        ],
      });
      expect(
        await verifyCanonicalEvidencePayloadV2(Buffer.from(initial.segment, "base64")),
      ).toMatchObject({ ok: true });
      expect(
        await verifyVersionedDocumentSnapshot(Buffer.from(initial.document, "base64")),
      ).toMatchObject({ ok: true });
      expect(await commit("tx-prijedlog-pocetak", 0, initial)).toMatchObject({
        status: 200,
        body: { status: "committed", revision: 1 },
      });
      await publish(initial.after);

      const accept = async (
        before: State,
        prefix: string,
        quote: string,
        replacement: string,
        revision?: number,
      ) => {
        const anchor = {
          nodeId: NODE,
          quote,
          prefix,
          suffix: ".",
          startHint: prefix.length,
          endHint: prefix.length + quote.length,
        };
        let suggestionId: string;
        if (revision === undefined) {
          const made = await post(vesna, "/suggestions", { documentId, anchor, text: replacement });
          expect(made).toMatchObject({ status: 200, body: { baseHash: before.hash } });
          suggestionId = made.body.suggestionId as string;
        } else {
          // The teacher's editor creates its suggestion with a typed comment.
          expect(
            await post(vesna, "/comments/create", {
              documentId,
              anchor,
              revision,
              body: "Izmišljeni prijedlog nastavnice.",
              suggestion: replacement,
              kind: "sugg",
            }),
          ).toMatchObject({ status: 200 });
          const listed = await post(vesna, "/suggestions/list", { documentId });
          expect(listed.status).toBe(200);
          const row = (
            listed.body.suggestions as {
              suggestionId: string;
              text: string;
              baseHash: string;
              state: string;
            }[]
          ).find((entry) => entry.text === replacement);
          expect(row).toMatchObject({ state: "pending", baseHash: before.hash });
          suggestionId = row!.suggestionId;
        }
        expect(await post(vesna, "/suggestions/accept", { suggestionId })).toMatchObject({
          status: 403,
        });
        expect(await post(dora, "/suggestions/accept", { suggestionId })).toMatchObject({
          status: 404,
        });
        const accepted = await post(ana, "/suggestions/accept", { suggestionId });
        expect(accepted).toMatchObject({
          status: 200,
          body: {
            suggestionId,
            state: "accepted",
            baseHash: before.hash,
            change: {
              source: "teacher-suggestion",
              suggestionId,
              nodeId: NODE,
              start: prefix.length,
              end: prefix.length + quote.length,
              removed: quote,
              inserted: replacement,
            },
          },
        });
        return { suggestionId, text: accepted.body.text as string, anchor };
      };
      const applications = async () =>
        (
          await db.query<{
            suggestionId: string;
            baseHash: string;
            resultHash: string;
            revision: string | null;
          }>(
            'SELECT suggestion_id::text AS "suggestionId", base_hash AS "baseHash", result_hash AS "resultHash", revision::text FROM collaboration.suggestion_application WHERE document_id = $1 ORDER BY recorded_at, suggestion_id',
            [documentId],
          )
        ).rows;
      const replace = (prefix: string, quote: string, text: string): Json => ({
        stepType: "replace",
        from: prefix.length + 2,
        to: prefix.length + 2 + quote.length,
        slice: { content: [{ type: "text", text, marks: MARKS }] },
      });
      const first = await accept(initial.after, PREFIX, QUOTE, "četiri trga");
      const isolated = segmentOf({
        documentId,
        evidenceProfileId,
        id: "prijedlog-sam",
        sequence: 2,
        before: initial.after,
        predecessor: initial.segmentHash,
        steps: [replace(PREFIX, QUOTE, "četiri trga")],
      });
      expect(first.text).toBe(jcs(isolated.after.canonical));
      expect(await applications()).toEqual([
        {
          suggestionId: first.suggestionId,
          baseHash: initial.after.hash,
          resultHash: sha(first.text),
          revision: null,
        },
      ]);

      for (const kind of ["reserved-source", "wrong-hash", "v4-without-feature"]) {
        const forged = JSON.parse(Buffer.from(isolated.segment, "base64").toString("utf8")) as {
          evidenceSchema: string;
          events: { source: string; beforeDocumentHash: string; suggestionId?: string }[];
        };
        if (kind === "reserved-source") {
          forged.events[0]!.source = "applied-suggestion";
          forged.events[0]!.suggestionId = first.suggestionId;
        } else if (kind === "wrong-hash") forged.events[0]!.beforeDocumentHash = "f".repeat(64);
        else forged.evidenceSchema = "ductus-evidence-segment-v4";
        expect(
          await commit(`tx-invalid-${kind}`, 1, {
            ...isolated,
            segment: b64(jcs(forged as unknown as Json)),
          }),
        ).toEqual({ status: 422, body: { status: "invalid" } });
      }
      expect(
        (
          await db.query<{ revision: string }>(
            "SELECT current_revision::text AS revision FROM evidence.document WHERE id = $1",
            [documentId],
          )
        ).rows,
      ).toEqual([{ revision: "1" }]);
      expect((await applications())[0]!.revision).toBeNull();

      const mixed = segmentOf({
        documentId,
        evidenceProfileId,
        id: "prijedlog-pomijesan",
        sequence: 2,
        before: initial.after,
        predecessor: initial.segmentHash,
        steps: [
          replace(PREFIX, QUOTE, "četiri trga"),
          {
            stepType: "replace",
            from: 1,
            to: 1,
            slice: { content: [{ type: "text", text: "!" }] },
          },
        ],
      });
      expect(await commit("tx-prijedlog-pomijesan", 1, mixed)).toMatchObject({
        status: 200,
        body: { status: "committed", revision: 2 },
      });
      expect((await applications())[0]!.revision).toBeNull();
      for (const token of [ana, vesna])
        expect(
          await createReplaySuggestionReader(withActor, token).readSuggestions(documentId),
        ).toEqual({ status: "found", events: [] });
      await publish(mixed.after);

      const second = await accept(mixed.after, `!${PREFIX}`, "četiri trga", "pet trgova", 2);
      const exact = segmentOf({
        documentId,
        evidenceProfileId,
        id: "prijedlog-tocan",
        sequence: 4,
        before: mixed.after,
        predecessor: mixed.segmentHash,
        steps: [replace(`!${PREFIX}`, "četiri trga", "pet trgova")],
      });
      expect(second.text).toBe(jcs(exact.after.canonical));
      expect(await commit("tx-prijedlog-tocan", 2, exact)).toMatchObject({
        status: 200,
        body: { status: "committed", revision: 3 },
      });
      expect(await commit("tx-prijedlog-tocan", 2, exact)).toMatchObject({
        status: 200,
        body: { status: "duplicate", revision: 3 },
      });
      expect(await applications()).toEqual(
        expect.arrayContaining([
          {
            suggestionId: first.suggestionId,
            baseHash: initial.after.hash,
            resultHash: sha(first.text),
            revision: null,
          },
          {
            suggestionId: second.suggestionId,
            baseHash: mixed.after.hash,
            resultHash: sha(second.text),
            revision: "3",
          },
        ]),
      );
      for (const token of [ana, vesna]) {
        expect(
          await createReplaySuggestionReader(withActor, token).readSuggestions(documentId),
        ).toEqual({
          status: "found",
          events: [
            {
              segmentHash: exact.segmentHash,
              suggestionId: second.suggestionId,
              authorRole: "teacher",
              anchor: second.anchor,
              revision: 3,
              beforeRevision: 2,
            },
          ],
        });
        expect(await post(token, "/suggestions/origins", { documentId, revision: 2 })).toEqual({
          status: 200,
          body: { revision: 2, ranges: [] },
        });
        expect(await post(token, "/suggestions/origins", { documentId, revision: 3 })).toEqual({
          status: 200,
          body: {
            revision: 3,
            ranges: [
              {
                suggestionId: second.suggestionId,
                source: "teacher-suggestion",
                nodeId: NODE,
                start: PREFIX.length + 1,
                end: PREFIX.length + 1 + "pet trgova".length,
              },
            ],
          },
        });
      }
      expect(
        await createReplaySuggestionReader(withActor, dora).readSuggestions(documentId),
      ).toEqual({ status: "found", events: [] });
    } finally {
      await running.close();
    }
  } finally {
    await db.close();
  }
});
