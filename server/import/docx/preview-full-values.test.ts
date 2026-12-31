// ED-POB-120-SRV: the closed answer of the full review names the same values as document v5, so a
// value the domain gains cannot be one the answer lacks.
import { expect, it } from "vitest";

import { ROUTES } from "../../contracts/index.ts";
import {
  BORDER_STYLES,
  BULLET_LIST_STYLES,
  DOCUMENT_COLORS,
  ORDERED_LIST_STYLES,
  PAGE_NUMBER_FORMATS,
  PARAGRAPH_ALIGNMENTS,
  PARAGRAPH_DEFINITIONS,
  RUNNING_FIELDS,
  UNDERLINE_STYLES,
} from "../../domain/index.ts";

it("holds the lists of values of the full review to those of the document", () => {
  const published = JSON.stringify(
    ROUTES.find(({ id }) => id === "work.imports.review-full.post")!.responses[0]!.body,
  );
  for (const value of [
    ...DOCUMENT_COLORS,
    ...ORDERED_LIST_STYLES,
    ...BULLET_LIST_STYLES,
    ...PARAGRAPH_ALIGNMENTS,
    ...PARAGRAPH_DEFINITIONS,
    ...UNDERLINE_STYLES,
    ...BORDER_STYLES,
    ...RUNNING_FIELDS,
    ...PAGE_NUMBER_FORMATS,
  ])
    expect(published).toContain(JSON.stringify(value));
});
