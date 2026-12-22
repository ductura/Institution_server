// SRV-33B-POTROSACI: the changes since the teacher's review as the server
// wires them (createCommentRoutesFor), over a real record of a work of
// document v2 that records ductus-edit-steps-v1. Before the v2 replayer was
// wired the route answered 503 for every such work. Invented ids and texts only.
import { afterEach, expect, it } from "vitest";

import type { ActorTransaction, WithActor } from "../../database/index.ts";
import { InMemoryEvidencePayloadStore } from "../../external/storage/index.ts";
import { buildV2Work, type V2Work } from "../../../test-support/v2-work/index.ts";
import { createDatabases, createLayers, type Running, startServer } from "../index.ts";

import { createCommentRoutesFor } from "./index.ts";
import { withRefs } from "../../../test-support/work-ref/index.ts";

const COOKIE = `__Host-ductus_session=${"C".repeat(43)}`;
const DOC = "izmisljeni-rad-v2";
const INSTITUTION = "00000000-0000-4000-8000-0000000000e3";
const PACKAGE = "paket-izmisljeni-v2-komentari";
const REVIEWED_AT = new Date("2026-11-21T09:00:00.000Z");

let running: Running | undefined;
afterEach(async () => {
  await running?.close();
  running = undefined;
});

/** Submitted and reviewed at revision 1, submitted again at 3; the storage holds the record. */
async function serve(work: V2Work, route = "changes-since-review") {
  const store = new InMemoryEvidencePayloadStore();
  for (const [index, canonicalPayload] of work.segments.entries()) {
    await store.putImmutable({
      institutionId: INSTITUTION,
      evidencePackageId: PACKAGE,
      segmentHash: work.hashes[index]!,
      canonicalPayload,
    });
  }
  const query = (async (text: string) => {
    if (text.includes("app.read_replay_source")) {
      const row = Object.fromEntries([
        // The columns of app.read_replay_source, as the database names them.
        ["outcome", "found"],
        ["institution_id", INSTITUTION],
        ["evidence_package_id", PACKAGE],
        ["segment_hashes", work.hashes],
      ]);
      return { rows: [row], rowCount: 1 };
    }
    if (text.includes("app.my_submitted_round")) {
      return { rows: [{ fromRevision: "2", toRevision: "5" }], rowCount: 1 };
    }
    if (text.includes("collaboration.get_work_review_v2")) {
      return {
        rows: [{ reviewedRevision: "1", reviewedAt: REVIEWED_AT, currentRevision: "3" }],
        rowCount: 1,
      };
    }
    if (text.includes("app.teacher_work_get")) {
      const row = {
        assignmentId: "00000000-0000-4000-8000-0000000000e4",
        studentId: "00000000-0000-4000-8000-0000000000e5",
      };
      return { rows: [row], rowCount: 1 };
    }
    if (text.includes("app.teacher_submission_history")) {
      // Submitted at 1 (reviewed) and again at 3: the round compares the two.
      const rows = ["1", "3"].map((revision) => ({ kind: "submission", revision }));
      return { rows, rowCount: rows.length };
    }
    throw new Error("unexpected statement");
  }) as unknown as ActorTransaction["query"];
  const withActor: WithActor = (_token, run) => run({ query });
  running = await startServer({
    host: "127.0.0.1",
    port: 0,
    databases: createDatabases(),
    layers: createLayers({ expectedOrigin: "https://ductura.example.invalid" }),
    routes: createCommentRoutesFor({ withActor: withRefs(withActor) }, { payloads: store }),
  });
  return () =>
    fetch(`http://127.0.0.1:${running!.port}/api/v1/works/${DOC}/${route}`, {
      headers: { cookie: COOKIE },
    });
}

it("answers the changes of a document v2 work replayed from v2 revision 0", async () => {
  const response = await (await serve(await buildV2Work({ documentId: DOC })))();
  expect(response.status).toBe(200);
  expect(await response.json()).toStrictEqual({
    reviewedRevision: 1,
    reviewedAt: REVIEWED_AT.toISOString(),
    currentRevision: 3,
    fromRevision: 1,
    toRevision: 3,
    changed: true,
    blocks: [
      { kind: "paragraph", text: "Prvi izmisljeni ", change: "removed" },
      { kind: "paragraph", text: "Prvi izmisljeni odlomak lorem.", change: "added" },
    ],
    moves: [
      {
        nodeId: expect.any(String),
        state: "changed",
        from: { position: 0, heading: null },
        to: { position: 0, heading: null },
      },
    ],
  });
});

it("replays the owner's two submitted revisions and stops before the live draft segment", async () => {
  const work = await buildV2Work({
    documentId: DOC,
    texts: ["Prva ", "predaja. ", "Ovo ", "je druga ", "predaja.", " N", "AC", "R", "T."],
  });
  const response = await (await serve(work, "submitted-round"))();
  expect(response.status).toBe(200);
  expect(await response.json()).toStrictEqual({
    fromRevision: 2,
    toRevision: 5,
    changed: true,
    blocks: [
      { kind: "paragraph", text: "Prva predaja. ", change: "removed" },
      { kind: "paragraph", text: "Prva predaja. Ovo je druga predaja.", change: "added" },
    ],
  });
});

it("still answers 503 for a document v2 work whose later segment names another format", async () => {
  const work = await buildV2Work({
    documentId: DOC,
    formats: ["ductus-edit-steps-v1", "ductus-edit-steps-v1", "ductus-edit-steps-v3"],
  });
  expect((await (await serve(work))()).status).toBe(503);
});
