// PODUDARNOST-SRV (D-260): the client of the separate similarity service
// (ductura/Ductura-plagijat-cisto, src/servis/ugradnja.ts). The service trusts
// only the shared secret: who may ask is decided before a call, and the text of
// the work goes with every call, so the service has no access to our database.
// `fetch` and the address come from the caller. No answer, address or secret is
// ever put in an error.
import { type SimilarityAnswer, similarityAnswerOf } from "./report.ts";

export const SIMILARITY_TIMEOUT_MS = 30_000;
export const SIMILARITY_MAX_ANSWER_BYTES = 64 * 1024 * 1024;
const RETRY_MAX_SECONDS = 3600;

export type SimilarityClientDeps = {
  readonly fetch: (url: string, init: RequestInit) => Promise<Response>;
  readonly origin: string;
  readonly secret: string;
  readonly timeoutMs?: number;
};

/** One version of a work and the relation of the person who asks, both already checked. */
export type SimilaritySubject = {
  readonly institutionId: string;
  readonly userId: string;
  readonly relation: "owner" | "teacher";
  readonly submitted: boolean;
  readonly workId: string;
  readonly docx: Uint8Array;
};

export type SourceCopy = {
  readonly type: "text/html" | "application/pdf";
  readonly bytes: Uint8Array;
};

export type SimilarityClient = {
  readonly read: (subject: SimilaritySubject, signal: AbortSignal) => Promise<SimilarityAnswer>;
  readonly start: (
    subject: SimilaritySubject,
    signal: AbortSignal,
  ) => Promise<{ status: "started" } | { status: "too_soon"; retryAfter: number }>;
  readonly source: (
    subject: SimilaritySubject,
    sourceId: string,
    part: "page" | "pdf",
    signal: AbortSignal,
  ) => Promise<SourceCopy | null>;
};

async function bytesOf(response: Response): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of response.body ?? []) {
    size += chunk.byteLength;
    if (size > SIMILARITY_MAX_ANSWER_BYTES) throw new Error("similarity: answer too large");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

function failure(action: string, status: number): Error {
  return new Error(`similarity: ${action} answered ${status}`);
}

export function createSimilarityClient(deps: SimilarityClientDeps): SimilarityClient {
  function send(
    action: "stanje" | "provjera" | "izvor",
    subject: SimilaritySubject,
    signal: AbortSignal,
    more: Readonly<Record<string, string>> = {},
  ): Promise<Response> {
    return deps.fetch(`${deps.origin}/ugradnja/v1/${action}`, {
      method: "POST",
      redirect: "error",
      headers: { authorization: `Bearer ${deps.secret}`, "content-type": "application/json" },
      signal: AbortSignal.any([
        signal,
        AbortSignal.timeout(deps.timeoutMs ?? SIMILARITY_TIMEOUT_MS),
      ]),
      body: JSON.stringify({
        ustanovaId: subject.institutionId,
        osobaId: subject.userId,
        odnos: subject.relation === "owner" ? "autor" : "nastavnik",
        predan: subject.submitted,
        radId: subject.workId,
        datoteka: Buffer.from(subject.docx).toString("base64"),
        ...more,
      }),
    });
  }

  return {
    async read(subject, signal) {
      const response = await send("stanje", subject, signal);
      const bytes = await bytesOf(response);
      if (response.status !== 200) throw failure("stanje", response.status);
      return similarityAnswerOf(JSON.parse(Buffer.from(bytes).toString("utf8")));
    },
    async start(subject, signal) {
      const response = await send("provjera", subject, signal);
      await response.body?.cancel();
      if (response.status === 202) return { status: "started" };
      if (response.status !== 429) throw failure("provjera", response.status);
      const seconds = Math.ceil(Number(response.headers.get("retry-after")));
      return {
        status: "too_soon",
        retryAfter: seconds >= 1 ? Math.min(seconds, RETRY_MAX_SECONDS) : 60,
      };
    },
    async source(subject, sourceId, part, signal) {
      const response = await send("izvor", subject, signal, {
        izvor: sourceId,
        dio: part === "pdf" ? "pdf" : "stranica",
      });
      const bytes = await bytesOf(response);
      if (response.status === 404) return null;
      if (response.status !== 200) throw failure("izvor", response.status);
      const type = response.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase();
      if (type !== (part === "pdf" ? "application/pdf" : "text/html")) {
        throw new Error("similarity: izvor answered another type");
      }
      return { type, bytes };
    },
  };
}
