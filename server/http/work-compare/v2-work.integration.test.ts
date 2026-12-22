// SRV-33B-POTROSACI: the comparison route as the server wires it
// (createWorkCompareRouteFor), over a real record of a work of document v2
// that records ductus-edit-steps-v1. Before the v2 replayer was wired the
// route answered 503 for every such work. Invented ids and texts only.
import { afterEach, expect, it } from "vitest";

import type { ActorTransaction, WithActor } from "../../database/index.ts";
import { withRefs } from "../../../test-support/work-ref/index.ts";
import { InMemoryEvidencePayloadStore } from "../../external/storage/index.ts";
import { buildV2Work, type V2Work } from "../../../test-support/v2-work/index.ts";
import { createDatabases, createLayers, type Running, startServer } from "../index.ts";

import { createWorkCompareRouteFor } from "./index.ts";

const COOKIE = `__Host-ductus_session=${"H".repeat(43)}`;
const DOC = "00000000-0000-4000-8000-0000000000d2";
const INSTITUTION = "00000000-0000-4000-8000-0000000000e2";
const PACKAGE = "paket-izmisljeni-v2";

let running: Running | undefined;
afterEach(async () => {
  await running?.close();
  running = undefined;
});

/** The session's source lists the work's record; the storage holds its segments. */
async function serve(work: V2Work) {
  const store = new InMemoryEvidencePayloadStore();
  for (const [index, canonicalPayload] of work.segments.entries()) {
    await store.putImmutable({
      institutionId: INSTITUTION,
      evidencePackageId: PACKAGE,
      segmentHash: work.hashes[index]!,
      canonicalPayload,
    });
  }
  const query = (async () => ({
    rows: [
      Object.fromEntries([
        // The columns of app.read_replay_source, as the database names them.
        ["outcome", "found"],
        ["institution_id", INSTITUTION],
        ["evidence_package_id", PACKAGE],
        ["segment_hashes", work.hashes],
      ]),
    ],
    rowCount: 1,
  })) as unknown as ActorTransaction["query"];
  const withActor: WithActor = (_token, run) => run({ query });
  running = await startServer({
    host: "127.0.0.1",
    port: 0,
    databases: createDatabases(),
    layers: createLayers({ expectedOrigin: "https://ductura.example.invalid" }),
    routes: [createWorkCompareRouteFor({ withActor: withRefs(withActor) }, { payloads: store })],
  });
  return (query: string) =>
    fetch(`http://127.0.0.1:${running!.port}/api/v1/works/${DOC}/compare${query}`, {
      headers: { cookie: COOKIE },
    });
}

it("answers the comparison of a document v2 work replayed from v2 revision 0", async () => {
  const get = await serve(await buildV2Work({ documentId: DOC }));
  const response = await get("?from=1&to=3");
  expect(response.status).toBe(200);
  expect(await response.json()).toStrictEqual({
    from: 1,
    to: 3,
    blocks: [
      { kind: "paragraph", text: "Prvi izmisljeni ", change: "removed" },
      { kind: "paragraph", text: "Prvi izmisljeni odlomak lorem.", change: "added" },
    ],
  });
});

it("still answers 503 for a document v2 work whose later segment names another format", async () => {
  const work = await buildV2Work({
    documentId: DOC,
    formats: ["ductus-edit-steps-v1", "ductus-edit-steps-v3"],
  });
  expect((await (await serve(work))("?from=1&to=2")).status).toBe(503);
});
