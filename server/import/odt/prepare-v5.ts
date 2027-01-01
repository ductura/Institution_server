// The preview of an ODT import as document v5 (ED-POB-114-SRV, 116, 117): the same manifest, traces
// and left-out list as the DOCX preview. Nothing here writes.
import type { ImportReadLimitsV1 } from "../../contracts/index.ts";

import { previewOf, type DocxImportPreparedV4 } from "../docx/index.ts";

import { readOdtV5 } from "./read-odt-v5.ts";

export const prepareOdtImportV5 = (input: {
  readonly bytes: Uint8Array;
  readonly documentId: string;
  readonly fileName: string | null;
  readonly limits: ImportReadLimitsV1;
  readonly importId?: string;
  readonly uuid?: () => string;
}): DocxImportPreparedV4 =>
  previewOf(readOdtV5(input.bytes, input.limits, input.uuid), input, "odt");
