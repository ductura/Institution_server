import { existsSync } from "node:fs";
import { isMainThread, parentPort, Worker, workerData } from "node:worker_threads";

import type { ImportReadLimitsV1 } from "../../contracts/index.ts";

import { seededUuid } from "../request-ids/index.ts";

import { readPdf, type PdfRead } from "./read-pdf.ts";
import { processPdfThreadLimit } from "./thread-limit.ts";
import { waitForPdfWorker } from "./worker-result.ts";

/** `idSeed` is text, because a function cannot be sent to a worker. */
type PdfWorkerInput = { bytes: Uint8Array; limits: ImportReadLimitsV1; idSeed?: string };
type PdfWorkerData = PdfWorkerInput & { kind: "ductura-pdf-import" };

const PDF_TIMEOUT_MS = 10_000;
const PDF_WORKER_MEMORY = { maxOldGenerationSizeMb: 96, maxYoungGenerationSizeMb: 16 };
let activeWorkers = 0;

export async function readPdfInWorker(
  input: PdfWorkerInput,
): Promise<PdfRead | { ok: false; code: "PDF_BUSY" }> {
  // POGON-RENDER-WORKER: as many threads as the service has CPU, at most four (thread-limit.ts).
  if (activeWorkers >= processPdfThreadLimit()) return { ok: false, code: "PDF_BUSY" };
  activeWorkers += 1;
  try {
    const bundled = new URL("./pdf-import-worker.js", import.meta.url);
    const source = new URL("./worker.ts", import.meta.url);
    const url = existsSync(bundled) ? bundled : source;
    const data: PdfWorkerData = {
      ...input,
      bytes: Uint8Array.from(input.bytes),
      kind: "ductura-pdf-import",
    };
    const worker = new Worker(url, {
      workerData: data,
      resourceLimits: PDF_WORKER_MEMORY,
      env: {},
      stdout: true,
      stderr: true,
    });
    worker.stdout.resume();
    worker.stderr.resume();
    return await waitForPdfWorker(worker, PDF_TIMEOUT_MS);
  } finally {
    activeWorkers -= 1;
  }
}

const input = workerData as PdfWorkerData | undefined;
if (!isMainThread && parentPort !== null && input?.kind === "ductura-pdf-import") {
  const uuid = input.idSeed === undefined ? undefined : seededUuid(input.idSeed);
  parentPort.postMessage(await readPdf(input.bytes, input.limits, uuid));
}
