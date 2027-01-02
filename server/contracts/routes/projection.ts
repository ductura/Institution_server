import { Type } from "@sinclair/typebox";

import { closed, defineRoute, error } from "../schema/index.ts";

import { ReplayHead } from "./evidence.ts";
import { Minute, ProcessSummaryV1 } from "./process-summary-shape.ts";
import { MUTATION_GUARD } from "./shared.ts";

// Literal port of Ductus 078c780 app/api/process-summary/route.ts and
// src/server/projection/process-summary.ts (B-13): the one process summary of
// a work, the same JCS bytes for the student and the teacher (PRODUCT §5
// rule 5). POST so the work id never lands in a URL. No handler yet
// (CONTRACT_ONLY).

export const processSummaryPost = defineRoute({
  id: "projection.process-summary.post",
  method: "POST",
  path: "/api/v1/process-summary",
  inventory: "app/api/process-summary/route.ts",
  access: "owner_or_course_teacher",
  summary:
    "The process summary of one work, built from the accepted evidence only, as its JCS bytes. The body is exactly {documentId}, at most 1 KiB; any other key is 422. A work the caller may not read, or that does not exist, is 404; a record that does not verify is 503, never a partial summary.",
  request: {
    contentType: "application/json",
    maxBodyBytes: 1024,
    body: closed({ documentId: Type.String() }),
  },
  responses: [{ status: 200, description: "the summary", body: ProcessSummaryV1 }],
  errors: [
    ...MUTATION_GUARD,
    error(401, "unauthorized"),
    error(415, "unsupported_media_type"),
    error(400, "invalid_json"),
    error(422, "invalid_input"),
    error(404, "not_found"),
    error(503, "unavailable"),
  ],
});

const processSummaryDetailsPost = defineRoute({
  ...processSummaryPost,
  id: "projection.process-summary-details.post",
  path: "/api/v1/process-summary/details",
  request: {
    ...processSummaryPost.request,
    body: closed({ documentId: Type.String(), replayHead: Type.Optional(ReplayHead) }),
  },
  inventory: "app/api/process-summary/details/route.ts",
  summary:
    "The same accepted record for the owner and course teacher, with active editing minutes (sum of session spans excluding record gaps) and the coarse times of recorded imports and assistant transfers.",
  responses: [
    {
      status: 200,
      description:
        "The summary and its details. Active editing minutes count overlapping session spans once and exclude both record gaps and entire pauses longer than five minutes between observed segments. The session boundary is independent of this threshold.",
      body: closed({
        summary: ProcessSummaryV1,
        // PL-3R03. Strict v1 clients must never receive this without opting in.
        replayActivity: Type.Optional(
          closed({
            ...ReplayHead.properties,
            sessions: Type.Array(
              closed({
                firstIndex: Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER }),
                lastIndex: Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER }),
                activeMinutes: Type.Optional(
                  Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER }),
                ),
                parts: Type.Optional(
                  Type.Array(
                    closed({
                      firstIndex: Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER }),
                      lastIndex: Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER }),
                      activeMinutes: Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER }),
                    }),
                    {
                      minItems: 2,
                      description:
                        "Only when a pause above summary.sessions.breakAboveMinutes reliably " +
                        "splits the opening. Contiguous inclusive segment indices in chain " +
                        "order, covering the whole opening. Minutes exclude pauses above five.",
                    },
                  ),
                ),
              }),
              {
                minItems: 1,
                description:
                  "Only for an exact replayHead on a complete, unmasked record from revision zero. Match all " +
                  "inclusive index ranges to evidence.replay.post sessions, never summary " +
                  "ordinals. Observed minutes exclude whole pauses above five minutes. " +
                  "Missing means unavailable, including ambiguous overlaps, not zero.",
              },
            ),
          }),
        ),
        activeEditingMinutes: Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER }),
        keyEvents: Type.Array(
          closed({
            kind: Type.Union([Type.Literal("import"), Type.Literal("ai-transfer")]),
            at: closed({ from: Minute, to: Minute }),
          }),
        ),
        // PRIKAZ-RADA-SRV-POLJA (owner decision 4. 12.): always sent; optional only so
        // the response stays a minor change. The largest single paste in characters,
        // whatever the listing threshold (0 with none), and the number of recorded
        // edits that removed text (typing over a selection is one). Recorded actions
        // only, never time or rhythm; the same evidence as the summary.
        largestPasteCharacters: Type.Optional(
          Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER }),
        ),
        deletionCount: Type.Optional(
          Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER }),
        ),
        // PRIKAZ-RADA-SRV-RIJECI-SESIJE (D-317): one item per session, in the order
        // of `summary.sessions.items`, with the same span. Words added and deleted,
        // replayed from revision 0 and counted per segment, between its start and
        // its end, so a word written and deleted within one segment counts as
        // neither; raw counts only, the client derives anything else. A session
        // whose start is not known, or that the bounded replay does not reach,
        // carries only its span, never a guess.
        sessionWords: Type.Optional(
          Type.Array(
            closed({
              from: Minute,
              to: Minute,
              wordsAdded: Type.Optional(
                Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER }),
              ),
              wordsDeleted: Type.Optional(
                Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER }),
              ),
            }),
          ),
        ),
        // VR-2b (Ductus#2104): one item per session, in the order and with the span of
        // `summary.sessions.items`: whether an earlier version was restored in it. The
        // words of such a session are not typed ones, so no pace follows from them.
        // This server always sends the field; null says that the marks could not be
        // read, which is not "no restore". Recorded restores only, never a guess.
        sessionRestores: Type.Optional(
          Type.Union([
            Type.Array(closed({ from: Minute, to: Minute, restored: Type.Boolean() })),
            Type.Null(),
          ]),
        ),
      }),
    },
  ],
});

export const projectionRoutes = [processSummaryPost, processSummaryDetailsPost] as const;
