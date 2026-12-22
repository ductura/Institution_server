// ARH-S9b: the ids of one import, read from the request key instead of drawn at random. The same
// press of the button gives the same import and the same node ids, so the row the first request
// wrote is found again and compares equal; the file is not part of the key, so another file under
// the same key meets that row and is refused.
import { createHash } from "node:crypto";

/** Not a secret: an id says nothing more than the key the client itself chose. */
function uuidOf(text: string): string {
  const bytes = createHash("sha256").update(text).digest().subarray(0, 16);
  bytes[6] = (bytes[6]! & 0x0f) | 0x40;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = bytes.toString("hex");
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    hex.slice(12, 16),
    hex.slice(16, 20),
    hex.slice(20),
  ].join("-");
}

/** A source of ids that repeats itself from the start for the same seed. */
export function seededUuid(seed: string): () => string {
  let count = 0;
  return () => {
    count += 1;
    return uuidOf(JSON.stringify([seed, count]));
  };
}

export type RequestIds = {
  /** The id of the row: the same key in the same place is the same row. */
  readonly id: string;
  /** For a reader in another thread, where a function cannot be sent. */
  readonly idSeed: string;
};

/** `scope` names the route and the place the request writes to; `requestKey` is in lower case. */
export function requestIds(scope: readonly string[], requestKey: string): RequestIds {
  const idSeed = JSON.stringify([...scope, requestKey]);
  return { id: uuidOf(idSeed), idSeed };
}
