import type { TSchema } from "@sinclair/typebox";
import { Value } from "@sinclair/typebox/value";
import type { IncomingMessage, ServerResponse } from "node:http";

import { parseJson, readBodyWithLimit, refuse, sendProblem } from "../index.ts";

const BODY_TIMEOUT_MS = 5_000;

/** The JSON body exactly as the contract says, or a refusal already sent. */
export async function restoreBodyOf<T>(
  request: IncomingMessage,
  response: ServerResponse,
  contract: { readonly maxBodyBytes?: number; readonly body?: TSchema },
): Promise<{ ok: true; value: T } | { ok: false }> {
  const types = request.headersDistinct["content-type"];
  if (types?.length !== 1 || types[0]?.split(";")[0]?.trim().toLowerCase() !== "application/json") {
    refuse(response, 415, "unsupported_media_type");
    return { ok: false };
  }
  const raw = await readBodyWithLimit(request, contract.maxBodyBytes!, BODY_TIMEOUT_MS);
  if (!raw.ok) {
    refuse(response, raw.status, raw.reason);
    return { ok: false };
  }
  const json = parseJson(raw.bytes);
  if (!json.ok) {
    sendProblem(response, 400, "invalid_json");
    return { ok: false };
  }
  if (!Value.Check(contract.body!, json.value)) {
    sendProblem(response, 422, "invalid_input");
    return { ok: false };
  }
  return { ok: true, value: json.value as T };
}
