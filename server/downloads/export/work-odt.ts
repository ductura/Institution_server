// The ODT of one stored version of a work (IZVOZ-ODT-SRV): the same frozen export snapshot as
// the DOCX (work-docx.ts), written as OpenDocument Text, so the same version gives the same
// bytes and the same fingerprint as its DOCX. The caller has already checked access.
import type { RichDocument } from "../../domain/index.ts";
import { captionLists } from "./caption-lists.ts";
import { renderOdt } from "./odt.ts";
import { buildExportModel } from "./model.ts";
import { citationsOf, freezeWorkSnapshot, type WorkDocxInput } from "./work-docx.ts";

export type WorkOdt =
  | { readonly status: "rendered"; readonly bytes: Uint8Array; readonly snapshotSha256: string }
  /** The stored text is not a document the export reads; the reason is a closed code. */
  | { readonly status: "unreadable"; readonly reason: "body_not_json" | "body_invalid" };

export function renderWorkOdt(input: WorkDocxInput): WorkOdt {
  const frozen = freezeWorkSnapshot(input);
  if (frozen.status === "unreadable") return frozen;
  const { snapshot } = frozen;
  const model = buildExportModel(
    snapshot.document as RichDocument,
    input.labels,
    citationsOf(snapshot),
    // No layout: the ODT numbers every heading, so a reference to one has to count them all too.
    undefined,
    input.dateHidden ? {} : { savedAt: input.savedAt, ...snapshot.fields },
  );
  return {
    status: "rendered",
    bytes: renderOdt(
      model,
      snapshot.cover,
      snapshot.pageSetup,
      undefined,
      captionLists(model.blocks, input.lists ?? [], input.labels.lists),
    ),
    snapshotSha256: snapshot.sha256,
  };
}
