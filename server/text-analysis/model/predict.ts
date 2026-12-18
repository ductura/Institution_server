// RAZ-3-MODEL: the sentence-role model at prediction time. A linear model over
// the features of features.ts: each role has a weight per feature, the role
// with the highest sum wins, and the role of the sentence before feeds the
// next one (left to right, no search). Same weights and same text always give
// the same roles: there is no randomness, and the weights are fixed numbers.
//
// The output is a role per sentence and the model version, never a score,
// share or likelihood (Ductus docs/PRODUCT.md §5), and never about who wrote
// the text. It suggests where a defence question may sit (plan §4.2); it
// never enters a grade, rubric or summary (D-256).
import { ROLE_LABELS, sentenceFeatures, type RoleLabel, type SentenceInBlock } from "./features.ts";

/** The weights file (`weights-v1.json`), as scripts/raz-model/train.ts writes it. */
export type RoleWeights = {
  version: string;
  labels: readonly string[];
  /** Per feature, one weight per label, in the order of `labels`. */
  weights: Readonly<Record<string, readonly number[]>>;
};

/** The roles of the sentences of one block, in order, and the version of the model that gave them. */
export type BlockRoles = { version: string; roles: RoleLabel[] };

/** A weights object that does not fit the labels of this code is refused, never guessed at. */
export function checkWeights(model: RoleWeights): void {
  if (
    model.labels.length !== ROLE_LABELS.length ||
    model.labels.some((l, i) => l !== ROLE_LABELS[i])
  ) {
    throw new Error("role weights: labels differ from ROLE_LABELS");
  }
  for (const [name, row] of Object.entries(model.weights)) {
    if (row.length !== ROLE_LABELS.length || row.some((w) => !Number.isFinite(w))) {
      throw new Error(`role weights: bad row for feature ${name}`);
    }
  }
}

/** The role with the highest sum for these features; a tie goes to the earlier role. */
export function bestRole(model: RoleWeights, features: readonly string[]): RoleLabel {
  const sums: number[] = ROLE_LABELS.map(() => 0);
  for (const f of features) {
    const row = Object.hasOwn(model.weights, f) ? model.weights[f] : undefined;
    if (row === undefined) continue;
    for (let k = 0; k < sums.length; k++) sums[k]! += row[k]!;
  }
  let best = 0;
  for (let k = 1; k < sums.length; k++) if (sums[k]! > sums[best]!) best = k;
  return ROLE_LABELS[best]!;
}

/** The role of each sentence of one block, left to right. */
export function predictBlockRoles(model: RoleWeights, sentences: readonly string[]): BlockRoles {
  const roles: RoleLabel[] = [];
  let previous: RoleLabel | null = null;
  sentences.forEach((text, index) => {
    const input: SentenceInBlock = { text, index, count: sentences.length };
    previous = bestRole(model, sentenceFeatures(input, previous));
    roles.push(previous);
  });
  return { version: model.version, roles };
}
