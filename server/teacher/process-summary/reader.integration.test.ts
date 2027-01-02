import { readFileSync } from "node:fs";

import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";

import type { WithActor } from "../../database/index.ts";
import { buildV4Work, V4_WORK_DOCUMENT, type V4Work } from "../../../test-support/v4-work/index.ts";
import { canonicalizeJcs, sha256WebCrypto, type EvidenceSegment } from "../../domain/index.ts";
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
const PACKAGE = "demo-paket";
const owner = "a".repeat(43);
const teacher = "b".repeat(43);
const incomplete = "e".repeat(43);
const stranger = "c".repeat(43);
const expired = "d".repeat(43);
const vectors = JSON.parse(
  readFileSync(
    new URL("../../domain/forensics/golden-vectors/evidence-v4.json", import.meta.url),
    "utf8",
  ),
) as {
  accepted: { name: string; canonical: string; segmentHash: string; segment: EvidenceSegment }[];
};
const {
  canonical: payload,
  segmentHash: hash,
  segment,
} = vectors.accepted.find(({ name }) => name === "v4-ai-transfer")!;
const { documentId: DOC, observedStartedAt: from, observedEndedAt: to } = segment;
let server: Running;
let work: V4Work;
const later = "demo-later";
let laterHash: string;
const stored = new Map([[hash, payload]]);
const records = new Map([[DOC, [hash]]]);
const readImmutable = vi.fn(async ({ segmentHash }: { segmentHash: string }) => ({
  status: "found" as const,
  bytes: Buffer.from(stored.get(segmentHash)!),
}));
const withActor: WithActor = async (token, read) => {
  if (token === expired) throw Object.assign(new Error("expired"), { code: "ZD401" });
  return read({
    async query<Row>(sql: string, parameters?: readonly unknown[]) {
      if (sql.includes("app.read_process_summary_steps_not_received($1, $2)")) {
        expect(parameters).toEqual([parameters?.[0] === later ? later : DOC, "process_summary"]);
        if (token === incomplete) {
          const mark = Object.fromEntries([
            ["segment_hash", work.head.segmentHash],
            ["stated_by", "client"],
            ["interruption_cause", null],
          ]);
          return { rows: [mark as Row], rowCount: 1 };
        }
        return { rows: [], rowCount: 0 };
      }
      expect(sql).toContain("app.read_process_summary_source($1)");
      const hashes = records.get(String(parameters?.[0]));
      const row =
        hashes && (token === owner || token === teacher || token === incomplete)
          ? Object.fromEntries([
              ["outcome", "found"],
              ["institution_id", INSTITUTION],
              ["evidence_package_id", PACKAGE],
              ["segment_hashes", hashes],
            ])
          : { outcome: "not_found" };
      return { rows: [row as Row], rowCount: 1 };
    },
  });
};

beforeAll(async () => {
  work = await buildV4Work({
    observedAt: ["09:00", "09:02", "09:33"].map((hm) => "2026-11-30T" + hm + ":00.000Z"),
  });
  work.hashes.forEach((key, index) => stored.set(key, work.segments[index]!));
  const first = JSON.parse(work.segments[0]!) as EvidenceSegment;
  const late = canonicalizeJcs({
    ...first,
    documentId: later,
    sequenceFrom: 2,
    sequenceTo: 2,
    events: first.events.map((event) => ({ ...event, sequence: 2 })),
  });
  laterHash = await sha256WebCrypto(late);
  stored.set(laterHash, late);
  records.set(later, [laterHash]);
  server = await startServer({
    host: "127.0.0.1",
    port: 0,
    databases: createDatabases(),
    layers: createLayers({ expectedOrigin: ORIGIN }),
    routes: [
      createProcessSummaryDetailsRouteFor(
        { withActor: withRefs(withRefs(withActor), { "demo-label": V4_WORK_DOCUMENT }) },
        { payloads: { readImmutable } },
        {},
      ),
    ],
  });
});
// Both synthetic records use the same document id but different heads.
// Keep the original transfer vector for the late-start regression.
beforeEach(() => {
  records.set(DOC, [hash]);
});
afterAll(async () => {
  await server?.close();
});

function post(token?: string, body: unknown = { documentId: DOC }) {
  return fetch(`http://127.0.0.1:${server.port}/api/v1/process-summary/details`, {
    method: "POST",
    headers: {
      origin: ORIGIN,
      "sec-fetch-site": "same-origin",
      "content-type": "application/json",
      ...(token === undefined ? {} : { cookie: `__Host-ductus_session=${token}` }),
    },
    body: JSON.stringify(body),
  });
}

it("returns the same verified summary to the owner and teacher, without text or source identifiers", async () => {
  const ownerAnswer = await post(owner);
  const teacherAnswer = await post(teacher);
  expect([ownerAnswer.status, teacherAnswer.status]).toEqual([200, 200]);
  expect(teacherAnswer.headers.get("cache-control")).toBe("no-store");
  const body = await teacherAnswer.text();
  expect(body).toBe(await ownerAnswer.text());
  expect(JSON.parse(body)).not.toHaveProperty("replayActivity");
  expect(JSON.parse(body)).toMatchObject({
    summary: { sessions: { count: 1 } },
    activeEditingMinutes: 1,
    keyEvents: [{ kind: "ai-transfer", at: { from, to } }],
  });
  expect(body).not.toContain("00000000-0000-4000-8000-0000000000a2");
  expect(body).not.toContain("Lorem odlomak 2");
  expect(readImmutable).toHaveBeenLastCalledWith({
    institutionId: INSTITUTION,
    evidencePackageId: PACKAGE,
    segmentHash: hash,
  });
});

it("returns the same 404 for a refused work and a missing one, before accessing storage", async () => {
  readImmutable.mockClear();
  for (const response of [
    await post(stranger),
    await post(stranger, { documentId: DOC, replayHead: { segmentHash: hash, segmentCount: 1 } }),
    await post(owner, { documentId: "demo-nepostojeci" }),
  ]) {
    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({ code: "not_found" });
  }
  expect((await post()).status).toBe(401);
  expect((await post(expired)).status).toBe(401);
  expect((await post(owner, { documentId: DOC, role: "teacher" })).status).toBe(422);
  expect(readImmutable).not.toHaveBeenCalled();
});

it("refuses an unverifiable stored record as a whole", async () => {
  readImmutable.mockResolvedValueOnce({ status: "found", bytes: Buffer.from("{}") });
  const response = await post(teacher);
  expect(response.status).toBe(503);
  expect(await response.json()).toMatchObject({ code: "unavailable" });
});

it("reports verified activity and card ranges identically for both readers", async () => {
  records.set(V4_WORK_DOCUMENT, work.hashes);
  const request = { documentId: V4_WORK_DOCUMENT, replayHead: work.head };
  readImmutable.mockClear();
  const first = await post(owner, request);
  const second = await post(teacher, request);
  expect([first.status, second.status]).toEqual([200, 200]);
  expect(readImmutable).toHaveBeenCalledTimes(work.hashes.length * 2);
  const body = await first.text();
  expect(await second.text()).toBe(body);
  const { replayActivity, ...rest } = JSON.parse(body);
  expect(replayActivity).toStrictEqual({
    ...work.head,
    sessions: [
      {
        firstIndex: 0,
        lastIndex: 2,
        activeMinutes: 2,
        parts: [
          { firstIndex: 0, lastIndex: 1, activeMinutes: 2 },
          { firstIndex: 2, lastIndex: 2, activeMinutes: 0 },
        ],
      },
    ],
  });
  expect(rest).toEqual(await (await post(owner, { documentId: V4_WORK_DOCUMENT })).json());
  expect(body).not.toContain("sesija-izmisljena-v4");
});

it("does not confirm a head for a label, another cut or missing steps", async () => {
  records.set(V4_WORK_DOCUMENT, work.hashes);
  const replayHead = work.head;
  const documentId = V4_WORK_DOCUMENT;
  for (const response of [
    await post(teacher, { documentId: "demo-label", replayHead }),
    await post(owner, { documentId, replayHead: { ...replayHead, segmentCount: 2 } }),
    await post(owner, { documentId, replayHead: { ...replayHead, segmentHash: "0".repeat(64) } }),
    await post(incomplete, { documentId, replayHead }),
  ]) {
    expect(response.status).toBe(200);
    const body = await response.text();
    expect(JSON.parse(body)).not.toHaveProperty("replayActivity");
    expect(body).not.toContain(replayHead.segmentHash);
  }
});

it("withholds activity for a nonzero initial document or a late first sequence even without internal gaps", async () => {
  for (const [documentId, segmentHash] of [
    [DOC, hash],
    [later, laterHash],
  ] as const) {
    const response = await post(owner, {
      documentId,
      replayHead: { segmentHash, segmentCount: 1 },
    });
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body).toMatchObject({ summary: { recordState: "complete" } });
    expect(body).not.toHaveProperty("replayActivity");
  }
});

it("refuses malformed replay pins and additional fields before reading any payload", async () => {
  readImmutable.mockClear();
  const pin = { segmentHash: hash, segmentCount: 1 };
  for (const replayHead of [null, {}, { ...pin, segmentCount: 0 }, { ...pin, sessionId: "x" }]) {
    expect((await post(owner, { documentId: DOC, replayHead })).status).toBe(422);
  }
  expect((await post(owner, { documentId: DOC, replayHead: pin, role: "teacher" })).status).toBe(
    422,
  );
  expect(readImmutable).not.toHaveBeenCalled();
});
