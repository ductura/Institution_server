// D-341 (FAK-10-SRV): a word the product never uses (packages/forbidden-terms) may stand only in the
// faculty's own words, marked as a quote. The name of a document and the place in it are not looked
// at: they say where the text comes from and are written as the faculty wrote them (the faculty of
// science in Zagreb has a chapter named after such a word). The heading of an item is never a quote.
import { findForbiddenTerms } from "@ductura/forbidden-terms";

export type UnquotedTerm = { readonly item: number; readonly field: "heading" | "text" };

export function unquotedTerms(
  items: readonly {
    readonly quote: boolean;
    readonly heading: string | null;
    readonly text: string;
  }[],
): UnquotedTerm[] {
  return items.flatMap(({ quote, heading, text }, item) => [
    ...(heading !== null && findForbiddenTerms(heading).length > 0
      ? [{ item, field: "heading" } as const]
      : []),
    ...(!quote && findForbiddenTerms(text).length > 0 ? [{ item, field: "text" } as const] : []),
  ]);
}
