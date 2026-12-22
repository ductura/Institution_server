import { verifySlidesSnapshot, verifyVersionedDocumentSnapshot } from "../domain/index.ts";

import type { EvidenceWorkKind } from "./ingest/index.ts";
import { verifySheetSnapshot } from "./sheet/index.ts";

export type WorkSnapshotVerdict =
  { ok: true; kind: EvidenceWorkKind; text: string; sha256: string } | { ok: false };

/**
 * Verifies the committed snapshot of a work of any kind: the exact canonical
 * bytes of a valid document of that kind. The text verifier is asked first and
 * its verdict on a text work is final, so a text work reads as it always has.
 * A deck and a spreadsheet name their kind in the document itself, and each
 * verifier accepts only its own kind; the caller still compares `sha256` with
 * the committed hash, which binds that name to the commit.
 */
export async function verifyWorkSnapshot(bytes: Uint8Array): Promise<WorkSnapshotVerdict> {
  const text = await verifyVersionedDocumentSnapshot(bytes);
  if (text.ok) return { ok: true, kind: "text", text: text.text, sha256: text.sha256 };
  const slides = verifySlidesSnapshot(bytes);
  if (slides.ok) return { ok: true, kind: "slides", text: slides.text, sha256: slides.sha256 };
  const sheet = verifySheetSnapshot(bytes);
  if (sheet.status !== "ok") return { ok: false };
  return { ok: true, kind: "spreadsheet", text: sheet.text, sha256: sheet.sha256 };
}

/**
 * The kind fields of a response that carries a version of a work. A text work
 * has none (an absent kind means text), so its response does not change; the
 * older `documentKind` knows only text and slides.
 */
export function workKindFields(kind: EvidenceWorkKind): {
  documentKind?: "slides";
  workKind?: "slides" | "spreadsheet";
} {
  if (kind === "text") return {};
  return kind === "slides" ? { documentKind: kind, workKind: kind } : { workKind: kind };
}
