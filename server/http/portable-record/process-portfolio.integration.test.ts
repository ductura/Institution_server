// NF-PORTFELJ: the route gives the process portfolio only to the student who
// owns every named work, over the real reader, record builder and portfolio
// files, with a fake database that answers as institution.student_archive,
// app.my_submission_state and the three record reads do. The portfolio is
// checked offline end to end: the manifest against the files, then each
// record with verifyPortableRecord. Another student and the teacher of the
// work get the same 404 as an unknown work (C-23); one foreign work refuses
// the whole portfolio. Every token, id and text is invented.
import { createHash } from "node:crypto";

import { PDFDocument } from "pdf-lib";
import { afterEach, describe, expect, it, vi } from "vitest";

import { messagesHr, receiptPdfHr } from "../../../locales/index.ts";
import {
  ELEMENTS,
  PAYLOAD,
  sourceOf,
  TEXT,
  unzipStored,
} from "../../../test-support/portable-record/index.ts";
import type { ActorTransaction, WithActor } from "../../database/index.ts";
import { createPortfolioReader } from "../../database/index.ts";
import {
  PORTABLE_RECORD_FILES,
  PROCESS_PORTFOLIO_FILES,
  verifyPortableRecord,
  verifyProcessPortfolio,
} from "../../downloads/index.ts";
import {
  createDatabases,
  createLayers,
  startServer,
  type Running,
  type SubmissionConfirmationCode,
} from "../index.ts";

import { createProcessPortfolioRoute, type ProcessPortfolioRouteDeps } from "./index.ts";

const ORIGIN = "https://demo-fakultet.invalid";
const PATH = "/api/v1/student/process-portfolio";
const OWNER = "a".repeat(43);
const OTHER = "b".repeat(43);
const TEACHER = "t".repeat(43);

const SECOND_TEXT = TEXT.replace("composting", "gardening");
const SECOND: typeof PAYLOAD = {
  ...PAYLOAD,
  submissionId: "0e9d8c7b-6a5f-4e3d-9c2b-1a0f9e8d7c6b",
  assignmentId: "7f6e5d4c-3b2a-4190-8f7e-6d5c4b3a2910",
  documentId: "rad-izmisljeni-2",
  revision: 3,
  artifactSha256: createHash("sha256").update(SECOND_TEXT, "utf8").digest("hex"),
  evidenceRecord: "with_gaps",
};
const UNKNOWN = "11111111-2222-4333-8444-555555555555";

type Row = Record<string, unknown>;

/** The reads as the database answers them: only OWNER has works, two of them. */
async function fakeDatabase(): Promise<WithActor> {
  const works = [
    { payload: SECOND, source: await sourceOf(SECOND, SECOND_TEXT), text: SECOND_TEXT },
    { payload: PAYLOAD, source: await sourceOf(), text: TEXT },
  ];
  const key = works[1]!.source.key as Record<string, unknown>;
  return (async (token, fn) => {
    const own = token === OWNER;
    const tx: ActorTransaction = {
      async query(sql, values) {
        const byAssignment = works.find((w) => w.payload.assignmentId === values?.[0]);
        const bySubmission = works.find((w) => w.payload.submissionId === values?.[0]);
        let rows: Row[];
        if (sql.includes("institution.student_archive")) {
          rows = own
            ? works.map((w, i) => ({
                assignmentId: w.payload.assignmentId,
                workId: w.payload.documentId,
                workKind: "text",
                assignmentTitle: `Izmišljeni zadatak ${i + 1}`,
                courseName: `Izmišljeni kolegij ${i + 1}`,
                academicYear: i === 0 ? "2026/2027" : "2025/2026",
              }))
            : [];
        } else if (sql.includes("app.my_submission_state")) {
          rows = [
            own && byAssignment
              ? { state: "potvrdeno", payload: byAssignment.source.receiptPayload }
              : { state: "not_found", payload: null },
          ];
        } else if (sql.includes("app.read_submission_receipt")) {
          rows = [
            own && bySubmission
              ? {
                  outcome: "found",
                  payload: bySubmission.source.receiptPayload,
                  digest: bySubmission.source.payloadDigestSha256,
                  signature: bySubmission.source.signature,
                }
              : { outcome: "not_found" },
          ];
        } else if (sql.includes("app.read_work_export")) {
          const work = works.find((w) => w.payload.documentId === values?.[0])!;
          rows = [{ outcome: "found", revision: String(work.payload.revision), body: work.text }];
        } else {
          rows = [
            {
              outcome: "match",
              keyBase64Url: key.keyBase64Url,
              domain: key.evidenceDomainId,
              purpose: key.purpose,
              validFrom: key.validFrom,
              validTo: null,
              revokedAt: null,
            },
          ];
        }
        return { rows: rows as never[], rowCount: rows.length };
      },
    };
    return fn(tx);
  }) as WithActor;
}

const code: SubmissionConfirmationCode = async () => ({ ok: true, code: null });

let running: Running | undefined;

async function start(over: Partial<ProcessPortfolioRouteDeps> = {}): Promise<string> {
  running = await startServer({
    host: "127.0.0.1",
    port: 0,
    databases: createDatabases(),
    layers: createLayers({ expectedOrigin: ORIGIN }),
    routes: [
      createProcessPortfolioRoute({
        read: createPortfolioReader(await fakeDatabase()),
        dailyRoot: async () => ({ status: "pending" }),
        origin: ORIGIN,
        code,
        // TEH-54: only the first submission has a stored list.
        titles: async () => null,
        elements: async (_token, _assignmentId, id) =>
          id === PAYLOAD.submissionId ? ELEMENTS : null,
        labels: { receiptPdf: receiptPdfHr, portfolio: messagesHr.evidenceExport.portfolio },
        ...over,
      }),
    ],
  });
  return `http://127.0.0.1:${running.port}`;
}

afterEach(async () => {
  vi.restoreAllMocks();
  await running?.close();
  running = undefined;
});

function post(host: string, token: string | null, body: unknown, type = "application/json") {
  return fetch(host + PATH, {
    method: "POST",
    headers: {
      origin: ORIGIN,
      "sec-fetch-site": "same-origin",
      "content-type": type,
      ...(token === null ? {} : { cookie: `__Host-ductus_session=${token}` }),
    },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

const BOTH = [PAYLOAD.assignmentId, SECOND.assignmentId];
const noDailyRoot = async () => ({ ok: false }) as const;
const text = (data: Uint8Array | undefined) => new TextDecoder().decode(data);

describe("student.process-portfolio.post", () => {
  it("gives the owner a portfolio that is checked offline, record by record", async () => {
    const host = await start();
    const answer = await post(host, OWNER, { assignmentIds: BOTH });
    expect(answer.status).toBe(200);
    expect(answer.headers.get("content-type")).toBe("application/zip");
    expect(answer.headers.get("content-disposition")).toBe(
      'attachment; filename="portfelj-procesa.zip"',
    );
    expect(answer.headers.get("cache-control")).toBe("private, no-store");
    const bytes = new Uint8Array(await answer.arrayBuffer());
    expect(answer.headers.get("x-content-sha256")).toBe(
      createHash("sha256").update(bytes).digest("hex"),
    );
    const files = unzipStored(bytes);
    const check = verifyProcessPortfolio(files);
    expect(check).toEqual({
      ok: true,
      records: ["radovi/01/prenosivi-zapis.zip", "radovi/02/prenosivi-zapis.zip"],
    });
    // The archive's order: the newer academic year first.
    const expected = [
      [SECOND.submissionId, SECOND_TEXT],
      [PAYLOAD.submissionId, TEXT],
    ];
    for (const [i, record] of (check.ok ? check.records : []).entries()) {
      const inner = unzipStored(files.get(record)!);
      expect(text(inner.get("rad.json"))).toBe(expected[i]![1]);
      expect(await verifyPortableRecord(inner, noDailyRoot)).toMatchObject({
        ok: true,
        submissionId: expected[i]![0],
      });
      // The receipt of a submission with a stored list has the page of the list.
      const pdf = await PDFDocument.load(inner.get(PORTABLE_RECORD_FILES.pdf)!, {
        updateMetadata: false,
      });
      expect(pdf.getPageCount()).toBe(expected[i]![0] === PAYLOAD.submissionId ? 2 : 1);
    }
    const manifest = JSON.parse(text(files.get(PROCESS_PORTFOLIO_FILES.manifest)));
    expect(manifest.works.map((w: Row) => [w.courseName, w.evidenceRecord])).toEqual([
      ["Izmišljeni kolegij 1", "with_gaps"],
      ["Izmišljeni kolegij 2", "continuous"],
    ]);
    const notice = text(files.get(PROCESS_PORTFOLIO_FILES.notice));
    expect(notice).toContain(messagesHr.evidenceExport.portfolio.notice.owner);
    expect(notice).toContain(messagesHr.evidenceExport.portfolio.notice.signatures);
    expect(text(files.get(PROCESS_PORTFOLIO_FILES.supplement))).toContain(
      `„Izmišljeni zadatak 2” · predano 2026-11-20 · zapis je cjelovit`,
    );
  });

  it("gives the same bytes for the same works named in another order", async () => {
    const host = await start();
    const first = await post(host, OWNER, { assignmentIds: BOTH });
    const second = await post(host, OWNER, { assignmentIds: [...BOTH].reverse() });
    expect([first.status, second.status]).toEqual([200, 200]);
    expect(first.headers.get("x-content-sha256")).toMatch(/^[0-9a-f]{64}$/u);
    expect(first.headers.get("x-content-sha256")).toBe(second.headers.get("x-content-sha256"));
  });

  it("holds only the works the student named", async () => {
    const host = await start();
    const answer = await post(host, OWNER, { assignmentIds: [PAYLOAD.assignmentId] });
    const files = unzipStored(new Uint8Array(await answer.arrayBuffer()));
    const check = verifyProcessPortfolio(files);
    expect(check.ok && check.records).toEqual(["radovi/01/prenosivi-zapis.zip"]);
    expect([...files.keys()]).not.toContain("radovi/02/prenosivi-zapis.zip");
  });

  it.each([
    ["another student", OTHER, [PAYLOAD.assignmentId]],
    ["the teacher of the work", TEACHER, [PAYLOAD.assignmentId]],
    ["the owner, for an unknown work", OWNER, [UNKNOWN]],
    ["the owner, with one unknown work among own ones", OWNER, [...BOTH, UNKNOWN]],
  ])("answers %s the same 404", async (_who, token, assignmentIds) => {
    const host = await start();
    const answer = await post(host, token, { assignmentIds });
    expect(answer.status).toBe(404);
    expect(((await answer.json()) as { code: string }).code).toBe("not_found");
  });

  it.each([
    ["no work", { assignmentIds: [] }],
    ["the same work twice", { assignmentIds: [PAYLOAD.assignmentId, PAYLOAD.assignmentId] }],
    ["an upper-case id", { assignmentIds: [PAYLOAD.assignmentId.toUpperCase()] }],
    ["an unknown field", { assignmentIds: BOTH, to: "poslodavac" }],
    [
      "31 works",
      {
        assignmentIds: Array.from(
          { length: 31 },
          (_, i) => UNKNOWN.slice(0, -2) + String(i).padStart(2, "0"),
        ),
      },
    ],
  ])("refuses %s with 422", async (_case, body) => {
    const host = await start();
    expect((await post(host, OWNER, body)).status).toBe(422);
  });

  it("refuses a missing session, another media type and broken JSON", async () => {
    const host = await start();
    expect((await post(host, null, { assignmentIds: BOTH })).status).toBe(401);
    expect((await post(host, OWNER, { assignmentIds: BOTH }, "text/plain")).status).toBe(415);
    expect((await post(host, OWNER, "{")).status).toBe(400);
  });

  it("refuses a cross-site request before it reads anything", async () => {
    const read = vi.fn();
    const host = await start({ read });
    const answer = await fetch(host + PATH, {
      method: "POST",
      headers: {
        origin: "https://drugo.invalid",
        "content-type": "application/json",
        cookie: `__Host-ductus_session=${OWNER}`,
      },
      body: JSON.stringify({ assignmentIds: BOTH }),
    });
    expect(answer.status).toBe(403);
    expect(read).not.toHaveBeenCalled();
  });

  it("is 503 without the configured origin, and for a record the builder refuses", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const noOrigin = await start({ origin: null });
    expect((await post(noOrigin, OWNER, { assignmentIds: BOTH })).status).toBe(503);
    await running?.close();
    // A stored text that does not give the receipt's artifactSha256.
    const read = createPortfolioReader(await fakeDatabase());
    const broken = await start({
      read: async (token, ids) => {
        const answer = await read(token, ids);
        if (answer.status !== "found") return answer;
        const [first, ...rest] = answer.items;
        return {
          status: "found",
          items: [
            { ...first!, record: { ...first!.record, text: `${first!.record.text} ` } },
            ...rest,
          ],
        };
      },
    });
    const answer = await post(broken, OWNER, { assignmentIds: BOTH });
    expect(answer.status).toBe(503);
    const lines = error.mock.calls.map((call) => String(call[0]));
    expect(lines.some((line) => line.includes('"reason":"text_mismatch"'))).toBe(true);
    expect(lines.join("\n")).not.toContain(PAYLOAD.submissionId);
  });

  it("is 503 and reports a throw of the reader", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const host = await start({
      read: async () => {
        throw new Error("izmišljeni pad baze");
      },
    });
    expect((await post(host, OWNER, { assignmentIds: BOTH })).status).toBe(503);
  });
});
