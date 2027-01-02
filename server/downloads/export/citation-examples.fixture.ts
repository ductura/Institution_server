import { readFileSync } from "node:fs";

import type { PrintedReferences, PrintedStyleId, RichDocument } from "../../domain/index.ts";

type AdditionalStyle = "harvard" | "iso690";
type Example<Style extends PrintedStyleId> = {
  readonly name: string;
  readonly document: RichDocument;
  readonly expected: Readonly<Record<Style, PrintedReferences>>;
};

export function loadCitationExamples(testUrl: string) {
  const shared = JSON.parse(
    readFileSync(new URL("../../domain/citation/examples.json", testUrl), "utf8"),
  ) as { readonly cases: readonly Example<Exclude<PrintedStyleId, AdditionalStyle>>[] };

  // ED-FAK-02: the sheet's referencesOf output in document order, keyed by shared case name.
  // Keep the shared file intact until both repositories ship the extended examples.
  const additional = JSON.parse(
    readFileSync(new URL("./citation-examples-harvard-iso690.json", testUrl), "utf8"),
  ) as Readonly<Record<string, Readonly<Record<AdditionalStyle, PrintedReferences>>>>;

  const cases: readonly Example<PrintedStyleId>[] = shared.cases.map((item) => {
    const extra = additional[item.name];
    if (!extra) throw new Error(`Missing citation examples for ${item.name}`);
    const { harvard, iso690 } = extra;
    return { ...item, expected: { ...item.expected, harvard, iso690 } };
  });
  return { cases, additional };
}
