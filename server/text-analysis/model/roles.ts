// RAZ-4-ULOGE-SRV: the roles of the sentences of a work, as the route
// work.sentence-roles.get will give them. A block is one text block of the
// submitted revision in document order (the same order and text as the
// teacher's view, so `block` here is `block` of a question anchor in
// server/teacher-questions). Offsets count code points of the block, like
// origin_segment. A heading is not a sentence of the argument: each of its
// sentences is `other`, and the model never sees it.
//
// The wire carries English codes: the labels in labels.json are the corpus
// words, and the server code carries no Croatian words.
import { splitSentences } from "../index.ts";

import { ROLE_LABELS } from "./features.ts";
import { predictBlockRoles, type RoleWeights } from "./predict.ts";

/** The code on the wire of each label, in the order of ROLE_LABELS. */
export const ROLE_CODES = Object.freeze([
  "thesis",
  "definition",
  "method",
  "result",
  "claim_with_source",
  "claim_without_source",
  "limitation",
  "conclusion",
  "other",
] as const);
export type RoleCode = (typeof ROLE_CODES)[number];

if (ROLE_CODES.length !== ROLE_LABELS.length) throw new Error("role codes: one code per label");

const OTHER: RoleCode = "other";

/** The code of a label; a label outside ROLE_LABELS is a programming error. */
export function roleCodeOf(label: string): RoleCode {
  const index = ROLE_LABELS.indexOf(label);
  if (index < 0) throw new Error("role codes: unknown label");
  return ROLE_CODES[index]!;
}

export type WorkBlockText = { readonly kind: string; readonly text: string };
export type SentenceRole = { block: number; start: number; end: number; role: RoleCode };

/** The role of every sentence of every block, in document order. */
export function sentenceRolesOf(
  model: RoleWeights,
  blocks: readonly WorkBlockText[],
): SentenceRole[] {
  const out: SentenceRole[] = [];
  blocks.forEach((block, index) => {
    const sentences = splitSentences(block.text);
    if (sentences.length === 0) return;
    const roles =
      block.kind === "heading"
        ? sentences.map(() => OTHER)
        : predictBlockRoles(
            model,
            sentences.map((s) => s.text),
          ).roles.map(roleCodeOf);
    sentences.forEach((s, i) =>
      out.push({ block: index, start: s.start, end: s.end, role: roles[i]! }),
    );
  });
  return out;
}
