// ED-OGL-18-MJESTO-SRV: the HTTP edge of POST /api/v1/placed-comments
// (collaboration.placed-comment.post). The teacher of the work opens a comment
// on its title or on one whole node of the text (the field "Mjesto"). The
// whole work and a marked text stay with collaboration.comments.post. The edge
// only, in the order of comment-places: the session cookie (401), the media
// type, the bounded body, the shape of the contract and the characters of the
// texts, then one transaction: the display proof when the client sent one, the
// RPC of migration 20261227280000, and for a node the check against the
// current text. The database decides the relation first (everybody but the
// teacher of the work is 403), so only the teacher learns whether a node is in
// the text. A refused node throws, so the thread is rolled back. A log line
// carries the route and one closed code, never the texts or the ids.
import { Value } from "@sinclair/typebox/value";

import { ROUTES } from "../../contracts/index.ts";
import { withWork, type ActorTransaction, type WithActor } from "../../database/index.ts";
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
import { shownState, type ShownState } from "../shown-state/index.ts";

import { writeOnce } from "./request-key.ts";
import { readShownText, type VerifiedSnapshot } from "./store.ts";

const CONTRACT = ROUTES.find((route) => route.id === "collaboration.placed-comment.post")!;
const BODY = CONTRACT.request.body!;
const SUCCESS = CONTRACT.responses.find((response) => response.status === 200)!.body!;
const BODY_TIMEOUT_MS = 5_000;
export const CREATE_PLACED =
  "SELECT collaboration.create_placed_comment($1, $2, $3::jsonb, $4, $5) AS id";
export const GUARD_SHOWN = "SELECT collaboration.guard_shown_comment($1, $2, $3, $4) AS matched";
const BIDI = /[\u202a-\u202e\u2066-\u2069]/u;
const DB_REFUSALS = new Map<string, readonly [number, string]>([
  ["ZD401", [401, "unauthorized"]],
  ["ZD403", [403, "forbidden"]],
  ["ZD409", [409, "conflict"]],
  ["ZD422", [422, "invalid_input"]],
]);
/** Most code points of a quote, as in the contract and the database. */
const QUOTE_MAX = 500;

type Place =
  | { readonly type: "title"; readonly quote: string }
  | { readonly type: "node"; readonly nodeId: string; readonly quote: string };
type PlacedInput = {
  body: string;
  documentId: string;
  kind?: string;
  place: Place;
  revision: number;
  requestKey?: string;
};
type DocumentNode = VerifiedSnapshot["document"]["nodes"][number];

/** No control character but newline and tab and no bidi control (as the database's rule). */
const plainText = (value: string) =>
  !/\p{Cc}/u.test(value.replace(/[\n\t]/gu, "")) && !BIDI.test(value);

function textOf(node: DocumentNode): string | undefined {
  switch (node.type) {
    case "pageBreak":
    case "horizontalRule":
      return undefined;
    case "box":
      return node.children.map((child) => textOf(child) ?? "").join("\n");
    case "formula":
      return node.tex;
    case "music":
      return node.caption ?? node.source.replace(/\r\n?/gu, "\n");
    case "table":
    case "image":
      return node.title ?? "";
    default:
      return node.children.map((child) => (child.type === "text" ? child.text : "")).join("");
  }
}

/**
 * What a comment on the node quotes: the first 500 code points of its text.
 * A text block gives its text (a citation, a footnote and other atoms add
 * nothing, as for a text anchor), a box its paragraphs on separate lines, a
 * formula its source, a music block its caption or else its source, and a table
 * or an image its title, or nothing. undefined
 * for a node that is not in the text, and for a page break and a horizontal
 * rule, which take no comment.
 */
export function nodeQuote(
  document: VerifiedSnapshot["document"],
  nodeId: string,
): string | undefined {
  for (const node of document.nodes) {
    const found =
      node.id === nodeId
        ? node
        : node.type === "box"
          ? node.children.find((child) => child.id === nodeId)
          : undefined;
    if (found !== undefined) {
      const text = textOf(found);
      return text === undefined ? undefined : [...text].slice(0, QUOTE_MAX).join("");
    }
  }
  return undefined;
}

const refused = (code: string) => Object.assign(new Error("place refused"), { code });

async function create(
  tx: ActorTransaction,
  { body, documentId, kind, place, revision }: PlacedInput,
  shown: ShownState | undefined,
): Promise<unknown> {
  if (shown !== undefined) {
    // As for collaboration.comments.post: the shown pair is locked until the write commits.
    const { rows } = await tx.query(GUARD_SHOWN, [
      documentId,
      revision,
      shown.submitted,
      shown.hash,
    ]);
    if (rows.length !== 1 || rows[0]?.matched !== true) throw refused("guard_unavailable");
  }
  const { rows } = await tx.query(CREATE_PLACED, [
    documentId,
    body,
    JSON.stringify(place),
    revision,
    kind ?? null,
  ]);
  if (place.type === "node") {
    const text = await readShownText(tx, documentId);
    if (!("document" in text)) throw refused(text.status === 409 ? "ZD409" : "text_unavailable");
    if (
      (shown !== undefined && shown.hash !== text.sha256) ||
      nodeQuote(text.document, place.nodeId) !== place.quote
    ) {
      throw refused("ZD409");
    }
  }
  return rows[0];
}

/** ARH-S9b: with a request key the thread is written once. */
async function createOnce(
  tx: ActorTransaction,
  input: PlacedInput,
  shown: ShownState | undefined,
): Promise<unknown> {
  const { requestKey } = input;
  if (requestKey === undefined) return create(tx, input, shown);
  return writeOnce(tx, "collaboration.placed-comment", { ...input, requestKey }, async () => {
    const thread = await create(tx, input, shown);
    return thread as { id: string };
  });
}

export function createPlacedCommentRouteFor(main: { withActor: WithActor }): Route {
  return {
    contract: CONTRACT,
    async handle(request, response) {
      const token = liveSessionTokenFromCookie(request.headers.cookie);
      if (token === undefined) return refuse(response, 401, "unauthorized");
      const types = request.headersDistinct["content-type"];
      if (
        types?.length !== 1 ||
        types[0]?.split(";")[0]?.trim().toLowerCase() !== "application/json"
      ) {
        return refuse(response, 415, "unsupported_media_type");
      }
      const raw = await readBodyWithLimit(request, CONTRACT.request.maxBodyBytes!, BODY_TIMEOUT_MS);
      if (!raw.ok) return refuse(response, raw.status, raw.reason);
      const json = parseJson(raw.bytes);
      if (!json.ok) return sendProblem(response, 400, "invalid_json");
      if (!Value.Check(BODY, json.value)) return sendProblem(response, 422, "invalid_input");
      const input = json.value as PlacedInput;
      const fields = request.headersDistinct["ductus-shown-state"];
      const shown = shownState(fields);
      // A malformed proof must never downgrade a guarded write to an unguarded one.
      if (
        (fields !== undefined && shown === undefined) ||
        input.body !== input.body.normalize("NFC") ||
        !plainText(input.body) ||
        !plainText(input.place.quote)
      ) {
        return sendProblem(response, 422, "invalid_input");
      }
      try {
        const answer = await withWork(main.withActor, token, input.documentId, (tx, { id }) =>
          createOnce(tx, { ...input, documentId: id }, shown),
        );
        if (Value.Check(SUCCESS, answer)) return sendJson(response, 200, answer);
        reportServerError(
          "route",
          new Error("placed comment result unavailable"),
          requestIdOf(response),
          CONTRACT.id,
        );
      } catch (error) {
        const code = error && typeof error === "object" && "code" in error ? error.code : undefined;
        const refusal = typeof code === "string" ? DB_REFUSALS.get(code) : undefined;
        if (refusal !== undefined) return sendProblem(response, ...refusal);
        reportServerError("route", error, requestIdOf(response), CONTRACT.id);
      }
      return sendProblem(response, 503, "unavailable");
    },
  };
}
