// SRV-GDOCS: the export of a saved version of a work to Google Docs, as pure
// rules: the switch, the one upload request Google Drive gets (a multipart
// body that asks Drive to convert the DOCX into a Google document) and the
// reading of Drive's answer. No I/O: the HTTP adapter (server/http/gdocs)
// renders the DOCX with the same renderer as work.export.get, sends this body
// with the session's delegated token and maps the outcome to the route.

/**
 * The feature switch. Off until the owner turns it on with a PR, once the
 * Google OAuth client is in the environment (Ductus CLAUDE.md §6 secrets stay
 * with the owner). While off, every gdocs route answers 503 gdocs_disabled and
 * gdocs.status.get says enabled false, so the web hides both buttons.
 */
export const GDOCS_ENABLED = false;

/** The media type Drive converts the upload into: a native Google document. */
export const GOOGLE_DOCS_MIME = "application/vnd.google-apps.document";
export const GDOCS_DOCX_MIME =
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
/** Drive's multipart upload takes at most 5 MiB; a larger DOCX is refused before any call. */
export const MAX_GDOCS_UPLOAD_BYTES = 5 * 1024 * 1024;
/** One request: upload, convert, answer only the id and the media type of the new file. */
export const GDOCS_UPLOAD_URL =
  "https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id%2CmimeType";
/** A Drive file id as Drive gives it; anything else is not trusted as one. */
export const GDOCS_FILE_ID_PATTERN = "^[A-Za-z0-9_-]{10,256}$";
const FILE_ID = new RegExp(GDOCS_FILE_ID_PATTERN, "u");
/** RFC 2046 boundary characters, kept to the safe subset; 16 to 70 of them. */
const BOUNDARY = /^[A-Za-z0-9_-]{16,70}$/u;
// A name of the new file: no control character, no bidi override, at most 200 code points.
const NAME_UNSAFE = /[\u0000-\u001f\u007f-\u009f‎‏‪-‮⁦-⁩]/gu;
const MAX_NAME_CODE_POINTS = 200;

export type GdocsUploadBody = {
  readonly contentType: string;
  readonly body: Uint8Array;
};

export type GdocsUploadOutcome =
  | { readonly ok: true; readonly fileId: string; readonly documentUrl: string }
  /** not_connected: Drive refused the token (401); the adapter forgets it. */
  | { readonly ok: false; readonly reason: "not_connected" | "unavailable" };

/** A file name without control or bidi characters, at most 200 code points; "Ductura" when empty. */
function cleanName(label: string): string {
  const clean = [...label.replace(NAME_UNSAFE, " ").trim()]
    .slice(0, MAX_NAME_CODE_POINTS)
    .join("")
    .trim();
  return clean === "" ? "Ductura" : clean;
}

/** The name of the new Google document: the given label and the revision. */
export function gdocsExportName(label: string, revision: number): string {
  const suffix = Number.isSafeInteger(revision) && revision > 0 ? ` (v${revision})` : "";
  return cleanName(`${cleanName(label)}${suffix}`);
}

/** Whether `needle` occurs in `bytes`. */
function contains(bytes: Uint8Array, needle: Uint8Array): boolean {
  const first = needle[0];
  outer: for (
    let at = bytes.indexOf(first ?? 0);
    at !== -1;
    at = bytes.indexOf(first ?? 0, at + 1)
  ) {
    if (at + needle.byteLength > bytes.byteLength) return false;
    for (let i = 1; i < needle.byteLength; i += 1) if (bytes[at + i] !== needle[i]) continue outer;
    return true;
  }
  return false;
}

/**
 * The multipart/related body of the upload: the JSON metadata (name, the
 * Google document type to convert into) and the DOCX bytes. Throws on a
 * boundary outside the safe set, on an empty or too large DOCX, or when the
 * boundary occurs in the bytes (the caller draws a fresh one).
 */
export function gdocsUploadBody(input: {
  readonly name: string;
  readonly docx: Uint8Array;
  readonly boundary: string;
}): GdocsUploadBody {
  const { name, docx, boundary } = input;
  if (!BOUNDARY.test(boundary)) throw new Error("gdocs: unsafe boundary");
  if (docx.byteLength === 0 || docx.byteLength > MAX_GDOCS_UPLOAD_BYTES)
    throw new Error("gdocs: docx size out of bounds");
  const encoder = new TextEncoder();
  if (contains(docx, encoder.encode(`--${boundary}`))) throw new Error("gdocs: boundary in body");
  const metadata = JSON.stringify({ name: cleanName(name), mimeType: GOOGLE_DOCS_MIME });
  const head = encoder.encode(
    `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${metadata}\r\n` +
      `--${boundary}\r\nContent-Type: ${GDOCS_DOCX_MIME}\r\n\r\n`,
  );
  const tail = encoder.encode(`\r\n--${boundary}--\r\n`);
  const body = new Uint8Array(head.byteLength + docx.byteLength + tail.byteLength);
  body.set(head, 0);
  body.set(docx, head.byteLength);
  body.set(tail, head.byteLength + docx.byteLength);
  return { contentType: `multipart/related; boundary=${boundary}`, body };
}

/** The page of the new document; built from the checked id, never taken from Drive's answer. */
export function gdocsDocumentUrl(fileId: string): string {
  if (!FILE_ID.test(fileId)) throw new Error("gdocs: not a file id");
  return `https://docs.google.com/document/d/${fileId}/edit`;
}

const recordOf = (value: unknown): Record<string, unknown> | null =>
  value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;

/**
 * Drive's answer as an outcome: 200 with a well formed id of a converted
 * Google document is the new file; 401 is a token Drive no longer takes;
 * anything else (403 quota or rate limit, 5xx, an unexpected body or type)
 * is unavailable.
 */
export function gdocsUploadOutcome(status: number, json: unknown): GdocsUploadOutcome {
  if (status === 401) return { ok: false, reason: "not_connected" };
  const body = recordOf(json);
  if (
    status !== 200 ||
    body === null ||
    typeof body.id !== "string" ||
    !FILE_ID.test(body.id) ||
    body.mimeType !== GOOGLE_DOCS_MIME
  ) {
    return { ok: false, reason: "unavailable" };
  }
  return { ok: true, fileId: body.id, documentUrl: gdocsDocumentUrl(body.id) };
}
