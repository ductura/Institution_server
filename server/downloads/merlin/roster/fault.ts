// Tells a passing fault (the database, the storage, the network, a timeout)
// from an export that fails on the text itself. Only the latter may become a
// notice: the same text fails the same way every time, while a passing fault
// is gone on the next try and must stay one.

const PASSING_NAMES = new Set(["AbortError", "TimeoutError"]);
// Codes of Node's own argument checks and of zlib name the input, not a fault
// around it. Every other code (a system error such as ECONNRESET, an SQLSTATE,
// a code of a database or HTTP client) comes from outside the export.
const INPUT_CODE = /^(?:ERR|Z)_/u;
const MAX_CAUSES = 8;

/** True when trying again may succeed; follows the causes of the error. */
export function isPassingFault(error: unknown): boolean {
  let at = error;
  for (let i = 0; i < MAX_CAUSES && typeof at === "object" && at !== null; i += 1) {
    const { name, code, cause } = at as { name?: unknown; code?: unknown; cause?: unknown };
    if (typeof name === "string" && PASSING_NAMES.has(name)) return true;
    if (typeof code === "string" && !INPUT_CODE.test(code)) return true;
    at = cause;
  }
  return false;
}
