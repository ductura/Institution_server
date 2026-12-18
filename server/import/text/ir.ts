// What a text-format reader (Markdown, LaTeX) hands to the builder: a flat,
// parser-neutral list of blocks. The readers only map their syntax tree to it;
// every rule of document v4 (marks, limits, forbidden text, size) lives in
// build.ts, once, so both formats hold the same rules (UVOZ-TEX-MD-SRV).

/** One run of inline content. Text carries its own formatting flags. */
export type IrInline =
  | {
      readonly k: "text";
      readonly text: string;
      readonly bold?: boolean;
      readonly italic?: boolean;
      readonly underline?: boolean;
      readonly sup?: boolean;
      readonly sub?: boolean;
      readonly href?: string | undefined;
    }
  | { readonly k: "math"; readonly tex: string }
  | { readonly k: "cite"; readonly key: string; readonly locator?: string }
  | { readonly k: "note"; readonly text: string }
  | { readonly k: "image" };

export type IrBlock =
  | { readonly k: "heading"; readonly level: number; readonly inline: readonly IrInline[] }
  | { readonly k: "para"; readonly inline: readonly IrInline[] }
  | {
      readonly k: "item";
      readonly ordered: boolean;
      readonly level: number;
      readonly inline: readonly IrInline[];
    }
  | { readonly k: "quote"; readonly inline: readonly IrInline[] }
  | { readonly k: "code"; readonly language?: string; readonly text: string }
  | { readonly k: "formula"; readonly tex: string }
  | {
      readonly k: "table";
      readonly rows: readonly (readonly string[])[];
      readonly header: boolean;
      readonly title?: string;
    }
  | { readonly k: "image"; readonly title?: string };

/** What a reader found and chose not to carry over, apart from the closed omitted kinds. */
export type IrResult = {
  readonly blocks: readonly IrBlock[];
  /** Syntax with no counterpart in the document (raw HTML, rules, preamble commands). Count only. */
  readonly ignored: number;
};
