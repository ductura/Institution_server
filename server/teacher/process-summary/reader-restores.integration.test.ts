// VR-2b (Ductus#2104): the details route says in which session an earlier
// version was restored. The mark is recorded after its revision and leaves the
// head of the chain as it was, so it must show on the next request though the
// words of that head are cached. An invented work; every id and text is made up.
import { afterAll, beforeAll, expect, it } from "vitest";

import { buildV4Work, V4_WORK_DOCUMENT } from "../../../test-support/v4-work/index.ts";
import { withRefs } from "../../../test-support/work-ref/index.ts";
import type { WithActor } from "../../database/index.ts";
import {
  createDatabases,
  createLayers,
  createProcessSummaryDetailsRouteFor,
  startServer,
  type Running,
} from "../../http/index.ts";

const ORIGIN = "https://ductura.example.invalid";
let server: Running;
let marks: Record<string, unknown>[] | Error = [];
let hashes: string[] = [];

/** A row as the database names it (built from pairs: naming-convention). */
const mark = (hash: string, revision: string, from: string) =>
  Object.fromEntries([
    ["segment_hash", hash],
    ["revision", revision],
    ["restored_from_revision", from],
  ]);

beforeAll(async () => {
  const work = await buildV4Work({
    texts: ["Prva ", "vraćena "],
    sources: ["editor", "unattributed"],
    observedAt: ["2026-11-30T10:00:00.000Z", "2026-11-30T14:00:00.000Z"],
  });
  hashes = work.hashes;
  const withActor: WithActor = async (_token, read) =>
    read({
      async query<Row>(sql: string) {
        if (sql.includes("app.read_process_summary_restores($1)")) {
          if (marks instanceof Error) throw marks;
          return { rows: marks as Row[], rowCount: marks.length };
        }
        if (sql.includes("app.read_process_summary_steps_not_received($1, $2)")) {
          return { rows: [], rowCount: 0 };
        }
        expect(sql).toContain("app.read_process_summary_source($1)");
        const row = Object.fromEntries([
          ["outcome", "found"],
          ["institution_id", "00000000-0000-4000-8000-000000000001"],
          ["evidence_package_id", "demo-paket-v4"],
          ["segment_hashes", hashes],
        ]);
        return { rows: [row as Row], rowCount: 1 };
      },
    });
  server = await startServer({
    host: "127.0.0.1",
    port: 0,
    databases: createDatabases(),
    layers: createLayers({ expectedOrigin: ORIGIN }),
    routes: [
      createProcessSummaryDetailsRouteFor(
        { withActor: withRefs(withRefs(withActor)) },
        {
          payloads: {
            readImmutable: async ({ segmentHash }) => ({
              status: "found" as const,
              bytes: Buffer.from(work.segments[hashes.indexOf(segmentHash)]!),
            }),
          },
        },
        {},
      ),
    ],
  });
});
afterAll(async () => {
  await server?.close();
});

async function details() {
  const response = await fetch(`http://127.0.0.1:${server.port}/api/v1/process-summary/details`, {
    method: "POST",
    headers: {
      origin: ORIGIN,
      "sec-fetch-site": "same-origin",
      "content-type": "application/json",
      cookie: `__Host-ductus_session=${"b".repeat(43)}`,
    },
    body: JSON.stringify({ documentId: V4_WORK_DOCUMENT }),
  });
  expect(response.status).toBe(200);
  return (await response.json()) as {
    summary: { sessions: { items: { from: string; to: string }[] } };
    sessionWords: { wordsAdded: number }[];
    sessionRestores: unknown;
  };
}

it("says so in the session of the restore as soon as it is recorded, though the head is the same", async () => {
  marks = [];
  const before = await details();
  const [first, second] = before.summary.sessions.items;
  expect(before.summary.sessions.items).toHaveLength(2);
  expect(before.sessionRestores).toStrictEqual([
    { ...first, restored: false },
    { ...second, restored: false },
  ]);

  marks = [mark(hashes[1]!, "2", "1")];
  const after = await details();
  expect(after.sessionRestores).toStrictEqual([
    { ...first, restored: false },
    { ...second, restored: true },
  ]);
  // The summary and the counted words are the same answer as before.
  expect({ ...after, sessionRestores: null }).toStrictEqual({ ...before, sessionRestores: null });
});

it.each([
  ["the read fails", () => new Error("izmišljeni kvar")],
  ["a row is malformed", () => [mark(hashes[1]!, "1", "1")]],
])(
  "says null, never that nothing was restored, when %s; the rest is answered",
  async (_l, make) => {
    marks = make();
    const body = await details();
    expect(body.sessionRestores).toBeNull();
    expect(body.sessionWords.map(({ wordsAdded }) => wordsAdded)).toStrictEqual([1, 1]);
  },
);
