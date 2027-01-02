import { readFileSync } from "node:fs";

import { PDFDocument } from "pdf-lib";
import { afterEach, describe, expect, it, vi } from "vitest";

import { receiptPdfHr } from "../../locales/index.ts";
import {
  MY_SUBMISSION_STATE_DATABASE_ERROR,
  type MySubmissionStateReader,
} from "../database/index.ts";
import { renderReceiptPdf } from "../downloads/index.ts";
import { readTeacherSubmission, type StudentSubmissionAnswer } from "../institution/index.ts";

import { createDatabases } from "./databases.ts";
import { createLayers } from "./pipeline.ts";
import { createReceiptPdfRoutes } from "./receipt-pdf.ts";
import { type Running, startServer } from "./start.ts";
import type {
  SubmissionElementsReader,
  SubmissionTitlesReader,
} from "./submission-confirmation-code.ts";

type AnswerBody = Extract<StudentSubmissionAnswer, { status: 200 }>["body"];
type Confirmed = Extract<AnswerBody, { state: "potvrdeno" }>;
const vectors = JSON.parse(
  readFileSync(
    new URL("../contracts/vectors/student.submission.get.json", import.meta.url),
    "utf8",
  ),
) as { vectors: { response: { body: AnswerBody } }[] };
const CONFIRMED = vectors.vectors.find(({ response }) => response.body.state === "potvrdeno")
  ?.response.body as Confirmed;
const { assignmentId, principalId } = CONFIRMED.receipt.payload;
const STUDENT = `/api/v1/student/assignments/${assignmentId}/submission/pdf`;
const TEACHER = `/api/v1/teacher/assignments/${assignmentId}/submissions/${principalId}/pdf`;
const ORIGIN = "https://demo-fakultet.invalid";
const TOKEN = "a".repeat(43);
const SESSION = { cookie: `__Host-ductus_session=${TOKEN}` };

type Read = Parameters<typeof createReceiptPdfRoutes>[0];
type ReadCode = Parameters<typeof createReceiptPdfRoutes>[1];
/** An invented list of what the submission was made of (TEH-54). */
const ELEMENTS = [
  { kind: "dataset", name: "anketa.csv", version: 1, sha256: "4".repeat(64) },
] as const;
/** An invented confirmation code (Crockford, uppercase). */
const CODE = "DK7M-4Q9P-X2HT-R8VN";
let running: Running | undefined;

/** The stored receipt of the vector, whoever was asked about. */
const readerOf = (studentId: string) =>
  ({
    teacherState: async () => {
      const { payload, payloadDigestSha256, signature } = CONFIRMED.receipt;
      const sorted = Object.entries(payload).sort(([a], [b]) => (a < b ? -1 : 1));
      const receiptPayload = JSON.stringify(Object.fromEntries(sorted));
      const { revision } = payload;
      const stored = {
        state: "potvrdeno",
        revision,
        receiptPayload,
        payloadDigestSha256,
        signature,
      };
      return { ok: true, value: { studentId, withheld: false, stored } };
    },
  }) as unknown as MySubmissionStateReader;

async function start(
  read: Read,
  origin: string | null = ORIGIN,
  readCode: ReadCode = vi.fn<ReadCode>().mockResolvedValue({ ok: true, value: null }),
  readElements: SubmissionElementsReader = async () => null,
  readTitles: SubmissionTitlesReader = async () => null,
): Promise<string> {
  running = await startServer({
    host: "127.0.0.1",
    port: 0,
    databases: createDatabases(),
    layers: createLayers({ expectedOrigin: ORIGIN }),
    routes: createReceiptPdfRoutes(read, readCode, readElements, readTitles, origin),
  });
  return `http://127.0.0.1:${running.port}`;
}

afterEach(async () => {
  await running?.close();
  running = undefined;
});

describe("receipt PDF downloads", () => {
  it("uses the session for each read and returns the same private PDF for both readers", async () => {
    const read = vi.fn<Read>().mockResolvedValue({ status: 200, body: CONFIRMED });
    const host = await start(read);
    const student = await fetch(host + STUDENT, { headers: SESSION });
    const teacher = await fetch(host + TEACHER, { headers: SESSION });
    // Each receipt is read again after the code, with the same session.
    expect(read.mock.calls).toEqual([
      [TOKEN, assignmentId, undefined],
      [TOKEN, assignmentId, undefined],
      [TOKEN, assignmentId, principalId],
      [TOKEN, assignmentId, principalId],
    ]);
    for (const response of [student, teacher]) {
      expect(response.status).toBe(200);
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(response.headers.has("set-cookie")).toBe(false);
    }
    const pdf = (await student.json()) as { filename: string; pdfBase64: string };
    expect(await teacher.json()).toEqual(pdf);
    expect(pdf.filename).toBe("potvrda-predaje.pdf");
    expect((await PDFDocument.load(Buffer.from(pdf.pdfBase64, "base64"))).getPageCount()).toBe(1);
  });

  it("puts the bound confirmation code under the QR for both readers, read with the session", async () => {
    const read = vi.fn<Read>().mockResolvedValue({ status: 200, body: CONFIRMED });
    const readCode = vi.fn<ReadCode>().mockResolvedValue({ ok: true, value: CODE });
    const host = await start(read, ORIGIN, readCode);
    const student = await fetch(host + STUDENT, { headers: SESSION });
    const teacher = await fetch(host + TEACHER, { headers: SESSION });
    expect(readCode.mock.calls).toEqual([
      [TOKEN, assignmentId, undefined],
      [TOKEN, assignmentId, principalId],
    ]);
    const pdf = (await student.json()) as { pdfBase64: string };
    expect(await teacher.json()).toEqual(pdf);
    const bytes = Buffer.from(pdf.pdfBase64, "base64");
    expect(bytes).toEqual(
      Buffer.from(await renderReceiptPdf(CONFIRMED.receipt, ORIGIN, receiptPdfHr, CODE)),
    );
    expect(bytes).not.toEqual(
      Buffer.from(await renderReceiptPdf(CONFIRMED.receipt, ORIGIN, receiptPdfHr)),
    );
  });

  it("lists what the submission was made of for both readers, read by its id (TEH-54)", async () => {
    const read = vi.fn<Read>().mockResolvedValue({ status: 200, body: CONFIRMED });
    const readElements = vi.fn<SubmissionElementsReader>().mockResolvedValue(ELEMENTS);
    const host = await start(read, ORIGIN, undefined, readElements);
    const { submissionId } = CONFIRMED.receipt.payload;
    const expected = Buffer.from(
      await renderReceiptPdf(CONFIRMED.receipt, ORIGIN, receiptPdfHr, null, ELEMENTS),
    ).toString("base64");
    for (const path of [STUDENT, TEACHER]) {
      const answer = await fetch(host + path, { headers: SESSION });
      expect(((await answer.json()) as { pdfBase64: string }).pdfBase64).toBe(expected);
    }
    expect(readElements.mock.calls).toEqual([
      [TOKEN, assignmentId, submissionId, undefined],
      [TOKEN, assignmentId, submissionId, principalId],
    ]);
  });

  it("names the work and the assignment for both readers, read by the submission's id", async () => {
    const read = vi.fn<Read>().mockResolvedValue({ status: 200, body: CONFIRMED });
    const titles = { assignmentTitle: "Esej", workTitle: "Ustavni sud" };
    const readTitles = vi.fn<SubmissionTitlesReader>().mockResolvedValue(titles);
    const host = await start(read, ORIGIN, undefined, undefined, readTitles);
    const { submissionId } = CONFIRMED.receipt.payload;
    const expected = Buffer.from(
      await renderReceiptPdf(CONFIRMED.receipt, ORIGIN, receiptPdfHr, null, null, titles),
    ).toString("base64");
    for (const path of [STUDENT, TEACHER]) {
      const answer = await fetch(host + path, { headers: SESSION });
      expect(((await answer.json()) as { pdfBase64: string }).pdfBase64).toBe(expected);
    }
    expect(readTitles.mock.calls).toEqual([
      [TOKEN, assignmentId, submissionId, undefined],
      [TOKEN, assignmentId, submissionId, principalId],
    ]);
  });

  it("answers 503 without PDF data when the titles cannot be read", async () => {
    const read = vi.fn<Read>().mockResolvedValue({ status: 200, body: CONFIRMED });
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      const down = async () => Promise.reject(new Error("down"));
      const host = await start(read, ORIGIN, undefined, undefined, down);
      const response = await fetch(host + STUDENT, { headers: SESSION });
      expect(response.status).toBe(503);
      expect(await response.json()).not.toHaveProperty("pdfBase64");
    } finally {
      error.mockRestore();
    }
  });

  it("answers 503 without PDF data when the list cannot be read (TEH-54)", async () => {
    const read = vi.fn<Read>().mockResolvedValue({ status: 200, body: CONFIRMED });
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      const host = await start(read, ORIGIN, undefined, async () =>
        Promise.reject(new Error("down")),
      );
      const response = await fetch(host + STUDENT, { headers: SESSION });
      expect(response.status).toBe(503);
      expect(await response.json()).not.toHaveProperty("pdfBase64");
    } finally {
      error.mockRestore();
    }
  });

  const other = {
    ...CONFIRMED,
    receipt: {
      ...CONFIRMED.receipt,
      payload: {
        ...CONFIRMED.receipt.payload,
        submissionId: "00000000-0000-4000-8000-000000000009",
      },
    },
  } as Confirmed;
  it.each([
    ["withdrawn", { state: "none" } as AnswerBody],
    ["submitted again", other],
  ])(
    "answers 503, never the PDF with another's code, when the submission is %s as the code is read",
    async (_case, after) => {
      for (const path of [STUDENT, TEACHER]) {
        let codeRead = false;
        // app.*_confirmation_code picks the live submission: the code read
        // after the change, the receipt read before it.
        const read = vi.fn<Read>(async () => ({
          status: 200,
          body: codeRead ? after : CONFIRMED,
        }));
        const readCode = vi.fn<ReadCode>(
          async () => ((codeRead = true), { ok: true, value: CODE }),
        );
        const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
        try {
          const response = await fetch((await start(read, ORIGIN, readCode)) + path, {
            headers: SESSION,
          });
          expect(response.status).toBe(503);
          expect(await response.json()).not.toHaveProperty("pdfBase64");
        } finally {
          error.mockRestore();
          await running?.close();
          running = undefined;
        }
      }
    },
  );

  it("answers 503 without PDF data when the code cannot be read", async () => {
    const read = vi.fn<Read>().mockResolvedValue({ status: 200, body: CONFIRMED });
    const readCode = vi
      .fn<ReadCode>()
      .mockResolvedValue({ ok: false, error: MY_SUBMISSION_STATE_DATABASE_ERROR });
    const response = await fetch((await start(read, ORIGIN, readCode)) + STUDENT, {
      headers: SESSION,
    });
    expect(response.status).toBe(503);
    expect(await response.json()).not.toHaveProperty("pdfBase64");
  });

  it.each([
    [STUDENT, {}, 401],
    [TEACHER, { ...SESSION, "sec-fetch-site": "cross-site" }, 403],
    [STUDENT.replace(assignmentId, "nije-uuid"), SESSION, 404],
    [TEACHER.replace(principalId, "nije-uuid"), SESSION, 404],
  ] as const)("refuses invalid requests before reading (%s)", async (path, headers, status) => {
    const read = vi.fn<Read>();
    const response = await fetch((await start(read)) + path, { headers });
    expect(response.status).toBe(status);
    expect(read).not.toHaveBeenCalled();
  });

  it.each([
    [{ status: 401 }, 401],
    [{ status: 404 }, 404],
    [{ status: 503 }, 503],
    [{ status: 200, body: { state: "none" } }, 404],
    [
      { status: 200, body: { state: "ceka", revision: 7, requestedAt: "2026-11-20T10:00:00Z" } },
      404,
    ],
  ] as const satisfies readonly [StudentSubmissionAnswer, number][])(
    "answers a refusal without PDF data (%j)",
    async (result, status) => {
      const read = vi.fn<Read>().mockResolvedValue(result);
      const response = await fetch((await start(read)) + TEACHER, { headers: SESSION });
      expect(response.status).toBe(status);
      expect(await response.json()).not.toHaveProperty("pdfBase64");
    },
  );

  it("refuses a receipt for the wrong student", async () => {
    // The reader refuses it (teacher-submission-route.ts); the PDF passes the refusal on.
    const read = vi.fn<Read>(async (token, id, asked) =>
      readTeacherSubmission(readerOf(asked!), token, id, asked!),
    );
    const other = TEACHER.replace(principalId, "00000000-0000-4000-8000-0000000000ff");
    const host = await start(read);
    expect((await fetch(host + TEACHER, { headers: SESSION })).status).toBe(200);
    const response = await fetch(host + other, { headers: SESSION });
    expect(response.status).toBe(503);
    expect(await response.json()).not.toHaveProperty("pdfBase64");
  });

  it.each(["zadrzano", "zadrzano_ceka"] as const)(
    "hands out no PDF while the names are hidden (%s)",
    async (state) => {
      const read = vi.fn<Read>().mockResolvedValue({
        status: 200,
        withheld: true,
        body: { state, revision: 1, assignmentVersion: 1, evidenceRecord: "continuous" },
      });
      const response = await fetch((await start(read)) + TEACHER, { headers: SESSION });
      expect(response.status).toBe(404);
      expect(await response.json()).not.toHaveProperty("pdfBase64");
    },
  );

  it("refuses to derive the verification origin from request headers", async () => {
    const read = vi.fn<Read>();
    const response = await fetch((await start(read, null)) + STUDENT, {
      headers: { ...SESSION, "x-forwarded-host": "druga-ustanova.invalid" },
    });
    expect(response.status).toBe(503);
    expect(read).not.toHaveBeenCalled();
  });
});
