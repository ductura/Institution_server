// PRIKAZ-RADA-SRV-RIJECI-SESIJE (D-317): the details route counts the words of
// each session from the very segments the summary reader verified, in chain
// order. An invented work of document v4; every id and text is made up.
import { afterAll, beforeAll, expect, it } from "vitest";

import { buildV4Work, V4_WORK_DOCUMENT } from "../../../test-support/v4-work/index.ts";
import type { WithActor } from "../../database/index.ts";
import {
  createDatabases,
  createLayers,
  createProcessSummaryDetailsRouteFor,
  startServer,
  type Running,
} from "../../http/index.ts";
import { withRefs } from "../../../test-support/work-ref/index.ts";

const ORIGIN = "https://ductura.example.invalid";
const INSTITUTION = "00000000-0000-4000-8000-000000000001";
const PACKAGE = "demo-paket-v4";
const teacher = "b".repeat(43);
let server: Running;
let reads: string[] = [];

beforeAll(async () => {
  const work = await buildV4Work();
  const bytes = new Map(work.hashes.map((hash, index) => [hash, work.segments[index]!]));
  const withActor: WithActor = async (_token, read) =>
    read({
      async query<Row>(sql: string) {
        if (sql.includes("app.read_process_summary_steps_not_received($1, $2)")) {
          return { rows: [], rowCount: 0 };
        }
        // The database answers snake_case keys; built from pairs (naming-convention).
        const row = Object.fromEntries([
          ["outcome", "found"],
          ["institution_id", INSTITUTION],
          ["evidence_package_id", PACKAGE],
          ["segment_hashes", work.hashes],
        ]);
        return { rows: [row as Row], rowCount: 1 };
      },
    });
  const readImmutable = async ({ segmentHash }: { segmentHash: string }) => {
    reads.push(segmentHash);
    const payload = bytes.get(segmentHash);
    return payload === undefined
      ? { status: "not_found" as const }
      : { status: "found" as const, bytes: Buffer.from(payload) };
  };
  reads = [];
  server = await startServer({
    host: "127.0.0.1",
    port: 0,
    databases: createDatabases(),
    layers: createLayers({ expectedOrigin: ORIGIN }),
    routes: [
      createProcessSummaryDetailsRouteFor(
        { withActor: withRefs(withRefs(withActor)) },
        { payloads: { readImmutable } },
        {},
      ),
    ],
  });
});
afterAll(async () => {
  await server?.close();
});

it("gives each session of the summary its words, in the summary's order", async () => {
  const response = await fetch(`http://127.0.0.1:${server.port}/api/v1/process-summary/details`, {
    method: "POST",
    headers: {
      origin: ORIGIN,
      "sec-fetch-site": "same-origin",
      "content-type": "application/json",
      cookie: `__Host-ductus_session=${teacher}`,
    },
    body: JSON.stringify({ documentId: V4_WORK_DOCUMENT }),
  });
  expect(response.status).toBe(200);
  const body = (await response.json()) as {
    summary: { sessions: { items: { from: string; to: string }[] } };
    sessionWords: unknown[];
  };
  const [session] = body.summary.sessions.items;
  // "Izmisljeni " | "odlomak " | "v4.": three words added, none deleted.
  expect(body.sessionWords).toStrictEqual([{ ...session, wordsAdded: 3, wordsDeleted: 0 }]);
  expect(body.summary.sessions.items).toHaveLength(1);
  expect(reads).toHaveLength(3);
});
