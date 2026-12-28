import { Value } from "@sinclair/typebox/value";

import { ROUTES, workIdFromPath } from "../../contracts/index.ts";
import {
  createOriginKind,
  type LektaEdit,
  type OriginRecordKind,
  type OriginSegment,
  type OriginSegmentInput,
  type TypedBound,
  type WithActor,
} from "../../database/index.ts";
import { liveSessionTokenFromCookie } from "../../session/index.ts";

import {
  parseJson,
  readBodyWithLimit,
  refuse,
  reportServerError,
  requestIdOf,
  sendJson,
  sendProblem,
  type Route,
} from "../index.ts";

// GET /api/v1/works/{documentId}/origin-composition (SRV-0910): the share of a
// work per kind of origin. The session decides who asks;
// app.work_origin_composition decides whether the caller owns or may read the
// work. Another's, an unknown and a malformed work read the same 404 (C-23).
// The student and the teacher get the same bytes.
const GET = ROUTES.find((route) => route.id === "work.origin-composition.get")!;
const GET_BODY = GET.responses.find((response) => response.status === 200)!.body!;
// GET /api/v1/works/{documentId}/origin-segments (SRV-KARTA-RASPON): the ranges
// of origin of a revision, from app.work_origin_segments, with the same access
// and the same 404 as the composition. Only ?revision is accepted, a whole
// number up to 2^53-1; anything else in the query is 422.
const SEGMENTS = ROUTES.find((route) => route.id === "work.origin-segments.get")!;
const SEGMENTS_BODY = SEGMENTS.responses.find((response) => response.status === 200)!.body!;
// POST /api/v1/works/{documentId}/origin-segments (SRV-KARTA-RASPON-RUTA): the
// owner records the ranges of a revision once, through
// app.work_origin_segments_record. Anyone else, the teacher too, reads the same
// 404 as an unknown work; a second write of the revision is 409; a body that is
// not exactly the contract's, or an empty range, is 422 before the database.
const RECORD = ROUTES.find((route) => route.id === "work.origin-segments.post")!;
const RECORD_BODY = RECORD.responses.find((response) => response.status === 201)!.body!;
// PODRIJETLO-LEKTA-SRV: the write may carry the Lekta changes of the revision
// (lektaEdits), recorded in the same call through
// app.work_origin_segments_record_text; the read answers those of the
// revision it answers. A change whose end is below its start, that replaces
// nothing by nothing, whose replaced text is longer than 2000 code points, not
// well formed or holds a control character other than a line break or tab
// (a code block has them), or that overlaps another of its
// block is 422 before the database, which checks all of it again.
// PODRIJETLO-LEKTA-PROVJERA-BEFORE-SRV: then, in the transaction of the record
// (server/database/origin-kind), each change is checked against the saved text
// of the revision and of the one before it; one that does not hold is 422 and
// nothing is recorded.
// NF-ORIG-SEDMA-VRSTA (Ductus#2071): GET .../origin-composition/v2, the seven
// kinds with unknown_input on its own, with the access and the 404 of the six;
// POST .../origin-changes, the owner records one change (unknown_input too,
// never pasted_known), app.work_origin_record; POST
// .../origin-changes/explanation, the owner explains one paste,
// app.work_origin_explain. Anyone but the owner reads the same 404 as an
// unknown work; a body that is not exactly the contract's is 422.
const SECOND = ROUTES.find((route) => route.id === "work.origin-composition-second.get")!;
const SECOND_BODY = SECOND.responses.find((response) => response.status === 200)!.body!;
const CHANGE = ROUTES.find((route) => route.id === "work.origin-changes.post")!;
const CHANGE_BODY = CHANGE.responses.find((response) => response.status === 201)!.body!;
const EXPLAIN = ROUTES.find((route) => route.id === "work.origin-change-explanation.post")!;
const EXPLAIN_BODY = EXPLAIN.responses.find((response) => response.status === 200)!.body!;
// ORIG-UPIS (attack plan Ductus#2106, OU-1a): GET .../origin-shares, the shares of
// one revision from its ranges, with the access, the 404 and the query of the
// ranges. The server does not yet compare the ranges with the signed record of the
// work, and says so in every answer.
// ED-POB-37: a range may belong to a note of a block (`note`) only with `notes`
// (server/settings/origin-segment-notes.ts, off unless the operator turns it on).
// Without it `note` is 422 and the answers are byte for byte those of before.
const SHARES = ROUTES.find((route) => route.id === "work.origin-shares.get")!;
const SHARES_BODY = SHARES.responses.find((response) => response.status === 200)!.body!;
const BODY_TIMEOUT_MS = 5_000;

type JsonBody = { ok: true; value: unknown } | { ok: false };

/** The JSON body of a write, or false once an answer (415, 413, 408, 400, 422) is sent. */
async function readContractBody(
  request: Parameters<Route["handle"]>[0],
  response: Parameters<typeof sendProblem>[0],
  contract: (typeof ROUTES)[number],
): Promise<JsonBody> {
  const types = request.headersDistinct["content-type"];
  if (types?.length !== 1 || types[0]?.split(";")[0]?.trim().toLowerCase() !== "application/json") {
    refuse(response, 415, "unsupported_media_type");
    return { ok: false };
  }
  const raw = await readBodyWithLimit(request, contract.request.maxBodyBytes!, BODY_TIMEOUT_MS);
  if (!raw.ok) {
    refuse(response, raw.status, raw.reason);
    return { ok: false };
  }
  const json = parseJson(raw.bytes);
  if (!json.ok) {
    sendProblem(response, 400, "invalid_json");
    return { ok: false };
  }
  if (!Value.Check(contract.request.body!, json.value)) {
    sendProblem(response, 422, "invalid_input");
    return { ok: false };
  }
  return { ok: true, value: json.value };
}

type WireSegmentInput = Omit<OriginSegmentInput, "kind"> & {
  kind: Exclude<OriginSegmentInput["kind"], "unknown_input">;
  unknownInput?: true;
};
type RecordInput = { revision: number; segments: WireSegmentInput[]; lektaEdits?: LektaEdit[] };

/** The longest replaced text, in code points (evidence.lekta_edit). */
const LEKTA_BEFORE_MAX = 2000;

/** Whether the Lekta changes of a revision are what app.lekta_edits_add accepts. */
function lektaEditsValid(edits: readonly LektaEdit[]): boolean {
  for (const edit of edits) {
    if (edit.end < edit.start || (edit.end === edit.start && edit.before === "")) return false;
    // A lone surrogate is no text the database can keep; a control character is refused there too.
    if (/(?![\n\t])[\p{Cc}\p{Cs}]/u.test(edit.before)) return false;
    if ([...edit.before].length > LEKTA_BEFORE_MAX) return false;
  }
  // Changes of one block do not overlap (they may touch), and no two empty
  // ranges, or an empty range and the start of another, share a point.
  const sorted = [...edits].sort((a, b) =>
    a.blockId === b.blockId ? a.start - b.start || a.end - b.end : a.blockId < b.blockId ? -1 : 1,
  );
  return sorted.every((edit, index) => {
    const previous = sorted[index - 1];
    if (previous === undefined || previous.blockId !== edit.blockId) return true;
    if (previous.end > edit.start) return false;
    return !(previous.start === edit.start && previous.end === edit.start);
  });
}

// ORIG-VRSTA-SRV: on the wire a range of unconfirmed source is kind
// pasted_unknown with unknownInput true; the database keeps it as the kind
// unknown_input. unknownInput with any other kind or with a changeId is 422.

/** The range as the database records it, or null when unknownInput does not fit. */
function toStored(segment: WireSegmentInput): OriginSegmentInput | null {
  const { unknownInput, ...rest } = segment;
  if (unknownInput === undefined) return rest;
  if (rest.kind !== "pasted_unknown" || rest.changeId !== undefined) return null;
  return { ...rest, kind: "unknown_input" };
}

/** The range as the wire reads it: unknown_input never leaves as a kind. */
function toWire(segment: OriginSegment) {
  return segment.kind === "unknown_input"
    ? { ...segment, kind: "pasted_unknown" as const, unknownInput: true as const }
    : segment;
}

/** The revision asked for: null when absent, undefined when the query is not exactly ?revision=n. */
function revisionOf(url: string | undefined): number | null | undefined {
  const query = new URLSearchParams((url ?? "").split("?").slice(1).join("?"));
  const keys = [...query.keys()];
  if (keys.length === 0) return null;
  if (keys.length !== 1 || keys[0] !== "revision") return undefined;
  const text = query.get("revision")!;
  if (!/^(?:0|[1-9][0-9]{0,15})$/.test(text)) return undefined;
  const revision = Number(text);
  return Number.isSafeInteger(revision) ? revision : undefined;
}

function unavailable(
  response: Parameters<typeof sendProblem>[0],
  error: unknown,
  routeId: string = GET.id,
) {
  reportServerError("route", error, requestIdOf(response), routeId);
  sendProblem(response, 503, "unavailable");
}

export function createOriginCompositionRoutesFor(
  { withActor }: { withActor: WithActor },
  typedBound: TypedBound = null,
  notes = false,
): Route[] {
  const origin = createOriginKind(withActor, typedBound, notes);
  return [
    {
      contract: GET,
      async handle(request, response, params) {
        const token = liveSessionTokenFromCookie(request.headers.cookie);
        if (token === undefined) return sendProblem(response, 401, "unauthorized");
        const documentId = workIdFromPath(params?.documentId ?? "");
        if (documentId === null) return sendProblem(response, 404, "not_found");
        const result = await origin.composition(token, documentId);
        if (result.status !== "ok") {
          if (result.status === "unauthenticated")
            return sendProblem(response, 401, "unauthorized");
          if (result.status === "not_found" || result.status === "invalid") {
            return sendProblem(response, 404, "not_found");
          }
          return unavailable(response, new Error("origin composition unavailable"));
        }
        const body = { parts: result.parts, basis: result.basis };
        if (!Value.Check(GET_BODY, body)) {
          return unavailable(response, new Error("invalid origin composition"));
        }
        sendJson(response, 200, body);
      },
    },
    {
      contract: SEGMENTS,
      async handle(request, response, params) {
        const token = liveSessionTokenFromCookie(request.headers.cookie);
        if (token === undefined) return sendProblem(response, 401, "unauthorized");
        const documentId = workIdFromPath(params?.documentId ?? "");
        if (documentId === null) return sendProblem(response, 404, "not_found");
        const revision = revisionOf(request.url);
        if (revision === undefined) return sendProblem(response, 422, "invalid_input");
        const result = await origin.segments(token, documentId, revision);
        if (result.status !== "ok") {
          if (result.status === "unauthenticated")
            return sendProblem(response, 401, "unauthorized");
          if (result.status === "not_found") return sendProblem(response, 404, "not_found");
          if (result.status === "invalid") return sendProblem(response, 422, "invalid_input");
          return unavailable(response, new Error("origin segments unavailable"), SEGMENTS.id);
        }
        const body = {
          revision: result.revision,
          segments: result.segments.map(toWire),
          lektaEdits: result.lektaEdits,
        };
        if (!Value.Check(SEGMENTS_BODY, body)) {
          return unavailable(response, new Error("invalid origin segments"), SEGMENTS.id);
        }
        sendJson(response, 200, body);
      },
    },
    {
      contract: SHARES,
      async handle(request, response, params) {
        const token = liveSessionTokenFromCookie(request.headers.cookie);
        if (token === undefined) return sendProblem(response, 401, "unauthorized");
        const documentId = workIdFromPath(params?.documentId ?? "");
        if (documentId === null) return sendProblem(response, 404, "not_found");
        const revision = revisionOf(request.url);
        if (revision === undefined) return sendProblem(response, 422, "invalid_input");
        const result = await origin.shares(token, documentId, revision);
        if (result.status !== "ok") {
          if (result.status === "unauthenticated")
            return sendProblem(response, 401, "unauthorized");
          if (result.status === "not_found") return sendProblem(response, 404, "not_found");
          if (result.status === "invalid") return sendProblem(response, 422, "invalid_input");
          return unavailable(response, new Error("origin shares unavailable"), SHARES.id);
        }
        const { countVersion, ...shares } = result.shares;
        const body = {
          ...shares,
          comparedWithSignedRecord: false,
          // A revision counted with its notes always says so; the field is otherwise sent only with `notes`.
          ...(countVersion !== null && (notes || countVersion === 2) ? { countVersion } : {}),
        };
        if (!Value.Check(SHARES_BODY, body)) {
          return unavailable(response, new Error("invalid origin shares"), SHARES.id);
        }
        sendJson(response, 200, body);
      },
    },
    {
      contract: RECORD,
      async handle(request, response, params) {
        const token = liveSessionTokenFromCookie(request.headers.cookie);
        if (token === undefined) return refuse(response, 401, "unauthorized");
        const types = request.headersDistinct["content-type"];
        if (
          types?.length !== 1 ||
          types[0]?.split(";")[0]?.trim().toLowerCase() !== "application/json"
        ) {
          return refuse(response, 415, "unsupported_media_type");
        }
        const raw = await readBodyWithLimit(request, RECORD.request.maxBodyBytes!, BODY_TIMEOUT_MS);
        if (!raw.ok) return refuse(response, raw.status, raw.reason);
        const json = parseJson(raw.bytes);
        if (!json.ok) return sendProblem(response, 400, "invalid_json");
        if (!Value.Check(RECORD.request.body!, json.value)) {
          return sendProblem(response, 422, "invalid_input");
        }
        const input = json.value as RecordInput;
        if (input.segments.some((segment) => segment.end <= segment.start)) {
          return sendProblem(response, 422, "invalid_input");
        }
        if (!notes && input.segments.some((segment) => segment.note !== undefined)) {
          return sendProblem(response, 422, "invalid_input");
        }
        const lektaEdits = input.lektaEdits ?? [];
        if (!lektaEditsValid(lektaEdits)) return sendProblem(response, 422, "invalid_input");
        const stored = input.segments.map(toStored);
        if (stored.some((segment) => segment === null)) {
          return sendProblem(response, 422, "invalid_input");
        }
        const documentId = workIdFromPath(params?.documentId ?? "");
        if (documentId === null) return sendProblem(response, 404, "not_found");
        const result = await origin.recordSegments(
          token,
          documentId,
          input.revision,
          stored as OriginSegmentInput[],
          lektaEdits,
        );
        if (result.status !== "ok") {
          if (result.status === "unauthenticated")
            return sendProblem(response, 401, "unauthorized");
          if (result.status === "not_found") return sendProblem(response, 404, "not_found");
          if (result.status === "invalid") return sendProblem(response, 422, "invalid_input");
          if (result.status === "conflict") return sendProblem(response, 409, "conflict");
          return unavailable(response, new Error("origin segments not recorded"), RECORD.id);
        }
        const body = { revision: input.revision, recorded: result.recorded };
        if (!Value.Check(RECORD_BODY, body) || result.recorded !== input.segments.length) {
          return unavailable(response, new Error("invalid origin segments record"), RECORD.id);
        }
        sendJson(response, 201, body);
      },
    },
    {
      contract: SECOND,
      async handle(request, response, params) {
        const token = liveSessionTokenFromCookie(request.headers.cookie);
        if (token === undefined) return sendProblem(response, 401, "unauthorized");
        const documentId = workIdFromPath(params?.documentId ?? "");
        if (documentId === null) return sendProblem(response, 404, "not_found");
        const result = await origin.compositionSecond(token, documentId);
        if (result.status !== "ok") {
          if (result.status === "unauthenticated")
            return sendProblem(response, 401, "unauthorized");
          if (result.status === "not_found" || result.status === "invalid") {
            return sendProblem(response, 404, "not_found");
          }
          return unavailable(response, new Error("origin composition unavailable"), SECOND.id);
        }
        const body = { parts: result.parts, basis: result.basis };
        if (!Value.Check(SECOND_BODY, body)) {
          return unavailable(response, new Error("invalid origin composition"), SECOND.id);
        }
        sendJson(response, 200, body);
      },
    },
    {
      contract: CHANGE,
      async handle(request, response, params) {
        const token = liveSessionTokenFromCookie(request.headers.cookie);
        if (token === undefined) return refuse(response, 401, "unauthorized");
        const json = await readContractBody(request, response, CHANGE);
        if (!json.ok) return;
        const input = json.value as {
          kind: OriginRecordKind;
          characters: number;
          requestKey?: string;
        };
        const documentId = workIdFromPath(params?.documentId ?? "");
        if (documentId === null) return sendProblem(response, 404, "not_found");
        const result = await origin.record(
          token,
          documentId,
          input.kind,
          input.characters,
          input.requestKey?.toLowerCase(),
        );
        if (result.status !== "ok") {
          if (result.status === "unauthenticated")
            return sendProblem(response, 401, "unauthorized");
          if (result.status === "not_found") return sendProblem(response, 404, "not_found");
          if (result.status === "invalid") return sendProblem(response, 422, "invalid_input");
          return unavailable(response, new Error("origin change not recorded"), CHANGE.id);
        }
        const body = { changeId: result.id };
        if (!Value.Check(CHANGE_BODY, body)) {
          return unavailable(response, new Error("invalid origin change"), CHANGE.id);
        }
        sendJson(response, 201, body);
      },
    },
    {
      contract: EXPLAIN,
      async handle(request, response, params) {
        const token = liveSessionTokenFromCookie(request.headers.cookie);
        if (token === undefined) return refuse(response, 401, "unauthorized");
        const json = await readContractBody(request, response, EXPLAIN);
        if (!json.ok) return;
        const input = json.value as { changeId: string };
        const documentId = workIdFromPath(params?.documentId ?? "");
        if (documentId === null) return sendProblem(response, 404, "not_found");
        const result = await origin.explain(token, documentId, input.changeId);
        if (result.status !== "ok") {
          if (result.status === "unauthenticated")
            return sendProblem(response, 401, "unauthorized");
          if (result.status === "not_found") return sendProblem(response, 404, "not_found");
          if (result.status === "invalid") return sendProblem(response, 422, "invalid_input");
          return unavailable(response, new Error("origin change not explained"), EXPLAIN.id);
        }
        const body = { explained: result.explained };
        if (!Value.Check(EXPLAIN_BODY, body)) {
          return unavailable(response, new Error("invalid origin explanation"), EXPLAIN.id);
        }
        sendJson(response, 200, body);
      },
    },
  ];
}
