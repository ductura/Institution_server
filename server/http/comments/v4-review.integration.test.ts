// DAN-455: the real HTTP handler over nine synthetic, cryptographically chained V4 segments.
import { expect, it, vi } from "vitest";

import type { ActorTransaction, WithActor } from "../../database/index.ts";
import { InMemoryEvidencePayloadStore } from "../../external/storage/index.ts";
import { buildV4ReviewWork, V4_REVIEW } from "../../../test-support/v4-work/index.ts";
import { createDatabases, createLayers, startServer } from "../index.ts";

import { createCommentRoutesFor } from "./index.ts";
import { withRefs } from "../../../test-support/work-ref/index.ts";

const DOC = "izmisljeni-rad-v4";
const INSTITUTION = "00000000-0000-4000-8000-0000000000e3";
const PACKAGE = "paket-izmisljeni-v4-komentari";
const REVIEWED_AT = new Date("2026-11-21T09:00:00.000Z");
it("returns V4 tables and code from the submitted range and shows them as text in the old response", async () => {
  const { tableId, codeId, originalCode, codeEdit, rows, editedRows } = V4_REVIEW;
  const { segments, hashes } = buildV4ReviewWork(DOC);
  const store = new InMemoryEvidencePayloadStore();
  for (const [index, canonicalPayload] of segments.entries()) {
    await store.putImmutable({
      institutionId: INSTITUTION,
      evidencePackageId: PACKAGE,
      segmentHash: hashes[index]!,
      canonicalPayload,
    });
  }
  const query = vi.fn(async (sql: string) => {
    const result = (items: Record<string, unknown>[]) => ({ rows: items, rowCount: items.length });
    if (sql.includes("collaboration.get_work_review_v2"))
      return result([{ reviewedRevision: "3", reviewedAt: REVIEWED_AT, currentRevision: "9" }]);
    if (sql.includes("app.teacher_work_get"))
      return result([
        {
          assignmentId: "00000000-0000-4000-8000-0000000000e4",
          studentId: "00000000-0000-4000-8000-0000000000e5",
        },
      ]);
    if (sql.includes("app.teacher_submission_history"))
      return result(["2", "5"].map((revision) => ({ kind: "submission", revision })));
    if (sql.includes("app.read_replay_source"))
      return result([
        Object.fromEntries([
          ["outcome", "found"],
          ["institution_id", INSTITUTION],
          ["evidence_package_id", PACKAGE],
          ["segment_hashes", hashes],
        ]),
      ]);
    throw new Error("unexpected query");
  });
  const withActor: WithActor = (_token, run) =>
    run({
      query: query as ActorTransaction["query"],
    });
  const readImmutable = vi.fn(store.readImmutable.bind(store));
  const server = await startServer({
    host: "127.0.0.1",
    port: 0,
    databases: createDatabases(),
    layers: createLayers({ expectedOrigin: "https://ductura.example.invalid" }),
    routes: createCommentRoutesFor(
      { withActor: withRefs(withActor) },
      { payloads: { readImmutable } },
    ),
  });
  try {
    const url =
      "http://127.0.0.1:" + String(server.port) + "/api/v1/works/" + DOC + "/changes-since-review";
    const headers = { cookie: "__Host-ductus_session=" + "T".repeat(43) };
    const structured = await fetch(url + "/structured", { headers });
    expect(structured.status).toBe(200);
    expect(structured.headers.get("cache-control")).toBe("no-store");
    const body: unknown = await structured.json();
    const layout = { header: true, stripes: false, landscape: false };
    const code = { language: "python", caption: "Izračun" };
    expect(body).toMatchObject({
      reviewedRevision: 3,
      reviewedAt: REVIEWED_AT.toISOString(),
      currentRevision: 9,
      fromRevision: 2,
      toRevision: 5,
      changed: true,
      blocks: expect.arrayContaining([
        { kind: "table", rows: rows, ...layout, change: "removed", blockId: tableId },
        { kind: "table", rows: editedRows, ...layout, change: "added", blockId: tableId },
        { kind: "codeBlock", text: originalCode, ...code, change: "removed", blockId: codeId },
        {
          kind: "codeBlock",
          text: originalCode + codeEdit,
          ...code,
          change: "added",
          blockId: codeId,
        },
      ]),
      moves: expect.arrayContaining([
        {
          nodeId: tableId,
          state: "changed",
          from: { position: 1, heading: null },
          to: { position: 1, heading: null },
        },
        {
          nodeId: codeId,
          state: "changed",
          from: { position: 2, heading: null },
          to: { position: 2, heading: null },
        },
      ]),
    });
    expect(JSON.stringify(body)).not.toContain("SAMO_NACRT");
    expect(readImmutable.mock.calls.map(([key]) => key.segmentHash)).toEqual(hashes.slice(0, 5));
    const legacy = await fetch(url, { headers });
    expect(legacy.status).toBe(200);
    const plain: unknown = await legacy.json();
    const lines = (cells: string[][]) => cells.map((row) => row.join("\t")).join("\n");
    // The kinds it always had, for a client that knows no table and no code block.
    expect(plain).toMatchObject({
      changed: true,
      blocks: expect.arrayContaining([
        { kind: "paragraph", text: lines(rows), change: "removed" },
        { kind: "paragraph", text: lines(editedRows), change: "added" },
        { kind: "paragraph", text: `${code.caption}\n${originalCode}`, change: "removed" },
        { kind: "paragraph", text: `${code.caption}\n${originalCode}${codeEdit}`, change: "added" },
      ]),
    });
    expect(JSON.stringify(plain)).not.toContain("SAMO_NACRT");
  } finally {
    await server.close();
  }
});
