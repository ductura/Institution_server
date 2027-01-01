// The record of a transfer from an answer of the assistant on the dev fake
// server (work.ai-transfer.post, SRV-1809): the student who owns the work
// records that a part of the one invented answer (assistant-match-routes)
// went into the work; anyone else and any other answer read 404, a text that
// is not an exact part of the answer 422. The record carries the SHA-256 of
// the text and never the text; the real rule is assistant.create_ai_transfer.
// Provider, model, purpose and phase are invented and fixed here.
// R-9 (work.ai-transfers.get): the student and the teacher of the work read the
// transfers that its record names, each with the course's level of AI help at
// the transfer (app.read_work_ai_transfers). The fake does not cut the list at
// a submitted revision.
import { createHash, randomUUID } from "node:crypto";

import {
  canonicalAiTransferRecordV1,
  parseAiTransferRecordV1Text,
} from "../../../server/contracts/index.ts";
import type { Operations } from "../../contracts/index.ts";

import { namedLevel } from "./ai-level-routes.ts";
import { ANSWER_TEXT, CONVERSATION, MESSAGE } from "./assistant-match-routes.ts";
import { requestKeyOf } from "./request-key.ts";
import type { Handlers } from "./server.ts";
import { courseOfWork, readerOf, type State, type Work } from "./state.ts";

const sha256 = (text: string): string => createHash("sha256").update(text, "utf8").digest("hex");

type Created = Operations["work.ai-transfer.post"]["success"]["body"];
/** ARH-S9b: the answers of requests with a key, by the id of the transfer. */
const KEPT = new WeakMap<State, Map<string, Created>>();
/** The level of AI help at the transfer, by the id of the transfer. */
const LEVELS = new WeakMap<Created, ReturnType<typeof namedLevel>>();

/** The ids of the transfers that the events of the saved record name. */
const namedTransfers = (work: Work): Set<unknown> =>
  new Set(
    work.segments.flatMap((segment) =>
      (JSON.parse(segment) as { events: { aiTransferId?: unknown }[] }).events.flatMap(
        ({ aiTransferId }) => aiTransferId ?? [],
      ),
    ),
  );

export const AI_TRANSFER_HANDLERS: Handlers = {
  "work.ai-transfer.post": ({ state, account, params, body, now }) => {
    if (account === null) return { error: "unauthorized" };
    const work = state.works.find((w) => w.documentId === params.documentId);
    if (work === undefined || readerOf(state, work, account) !== "owner") {
      return { error: "not_found" };
    }
    if (body.responseId !== MESSAGE) return { error: "not_found" };
    if (!ANSWER_TEXT.includes(body.text)) return { error: "invalid_input" };
    const key = requestKeyOf(state, account.id, "work.ai-transfer.post", body.requestKey, [
      work.documentId,
      body.responseId,
      body.text,
    ]);
    if (key.use === "other") return { error: "invalid_input" };
    const kept = KEPT.get(state) ?? new Map<string, Created>();
    KEPT.set(state, kept);
    const first = key.outcomeId === null ? undefined : kept.get(key.outcomeId);
    if (first !== undefined) return { status: 201, body: first };
    const text = canonicalAiTransferRecordV1({
      transferSchema: "ductus-ai-transfer-v1",
      transferId: randomUUID(),
      documentId: work.documentId,
      conversationId: CONVERSATION,
      responseId: MESSAGE,
      providerId: "provider-test-a",
      modelId: "model-test-1",
      purposeCatalogVersion: 1,
      purposeId: "proofreading",
      phaseId: "drafting",
      textSha256: sha256(body.text),
      // A whole UTC minute (D-24), as the record allows.
      transferredAt: new Date(Math.floor(now.getTime() / 60_000) * 60_000).toISOString(),
    });
    const parsed = parseAiTransferRecordV1Text(text);
    if (!parsed.ok) throw new Error(`dev fake ai transfer record: ${parsed.code}`);
    const created = {
      aiTransferId: parsed.record.transferId,
      aiTransferSha256: sha256(text),
      record: parsed.record,
    };
    kept.set(created.aiTransferId, created);
    const course = courseOfWork(state, work);
    LEVELS.set(
      created,
      course === undefined ? null : namedLevel(state, course.aiLevelKey ?? course.aiPolicy),
    );
    key.remember(created.aiTransferId);
    return { status: 201, body: created };
  },
  "work.ai-transfers.get": ({ state, account, params }) => {
    if (account === null) return { error: "unauthorized" };
    const work = state.works.find((w) => w.documentId === params.documentId);
    if (work === undefined || readerOf(state, work, account) === null) {
      return { error: "not_found" };
    }
    const named = namedTransfers(work);
    const transfers = [...(KEPT.get(state)?.values() ?? [])]
      .filter((t) => t.record.documentId === work.documentId && named.has(t.aiTransferId))
      .map((t) => ({
        aiTransferId: t.aiTransferId,
        transferredAt: t.record.transferredAt,
        aiLevel: LEVELS.get(t) ?? null,
      }))
      .sort((a, b) =>
        `${a.transferredAt}${a.aiTransferId}` < `${b.transferredAt}${b.aiTransferId}` ? -1 : 1,
      );
    return { status: 200, body: { transfers } };
  },
};
