// What the text-format readers (Markdown, LaTeX) share (UVOZ-TEX-MD-SRV).
export { buildDocument, cleanText, type BuildOptions, type TextImportRead } from "./build.ts";
export { decodeTextFile, type DecodedText } from "./decode.ts";
export type { IrBlock, IrInline, IrResult } from "./ir.ts";
