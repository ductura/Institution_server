// RAZ-3-MODEL: multinomial logistic regression over sparse binary features,
// learned by full-batch gradient descent with AdaGrad steps and L2. Full batch
// and a fixed feature order make it deterministic: the same examples give the
// same weights on every run, with no random seed at all.

export type Example = { features: readonly string[]; label: number; weight: number };

export type TrainOptions = {
  labels: number;
  iterations: number;
  rate: number;
  l2: number;
  /** A feature seen in fewer examples than this is dropped. */
  minCount: number;
};

/** Weights per feature, one per label; features in sorted order. */
export function train(examples: readonly Example[], o: TrainOptions): Map<string, number[]> {
  const counts = new Map<string, number>();
  for (const e of examples) for (const f of e.features) counts.set(f, (counts.get(f) ?? 0) + 1);
  const names = [...counts.keys()]
    .filter((f) => counts.get(f)! >= o.minCount || f === "bias")
    .sort();
  const index = new Map(names.map((f, i) => [f, i]));
  const rows = examples.map((e) => ({
    ids: e.features.map((f) => index.get(f)).filter((i): i is number => i !== undefined),
    label: e.label,
    weight: e.weight,
  }));
  const total = rows.reduce((s, r) => s + r.weight, 0);
  const w = new Float64Array(names.length * o.labels);
  const g2 = new Float64Array(names.length * o.labels);
  const grad = new Float64Array(names.length * o.labels);
  const p = new Float64Array(o.labels);

  for (let it = 0; it < o.iterations; it++) {
    grad.fill(0);
    for (const r of rows) {
      let max = -Infinity;
      for (let k = 0; k < o.labels; k++) {
        let s = 0;
        for (const i of r.ids) s += w[i * o.labels + k]!;
        p[k] = s;
        if (s > max) max = s;
      }
      let z = 0;
      for (let k = 0; k < o.labels; k++) {
        p[k] = Math.exp(p[k]! - max);
        z += p[k]!;
      }
      for (let k = 0; k < o.labels; k++) {
        const d = (r.weight * (p[k]! / z - (k === r.label ? 1 : 0))) / total;
        if (d === 0) continue;
        for (const i of r.ids) grad[i * o.labels + k]! += d;
      }
    }
    for (let j = 0; j < w.length; j++) {
      const gj = grad[j]! + o.l2 * w[j]!;
      g2[j]! += gj * gj;
      if (g2[j]! > 0) w[j]! -= (o.rate * gj) / Math.sqrt(g2[j]!);
    }
  }

  const out = new Map<string, number[]>();
  names.forEach((f, i) => out.set(f, Array.from(w.subarray(i * o.labels, (i + 1) * o.labels))));
  return out;
}

/** Rounds every weight to `digits` decimals and drops features whose weights all round to zero. */
export function compact(weights: Map<string, number[]>, digits: number): Record<string, number[]> {
  const scale = 10 ** digits;
  const out: Record<string, number[]> = {};
  for (const [f, row] of weights) {
    const r = row.map((x) => Math.round(x * scale) / scale + 0);
    if (r.some((x) => x !== 0)) out[f] = r;
  }
  return out;
}

/** Cohen's kappa of two label lists of the same, non-zero length. */
export function cohenKappa(a: readonly string[], b: readonly string[]): number {
  if (a.length !== b.length || a.length === 0)
    throw new Error("kappa needs two lists of the same, non-zero length");
  const n = a.length;
  let same = 0;
  const ca = new Map<string, number>();
  const cb = new Map<string, number>();
  for (let i = 0; i < n; i++) {
    if (a[i] === b[i]) same += 1;
    ca.set(a[i]!, (ca.get(a[i]!) ?? 0) + 1);
    cb.set(b[i]!, (cb.get(b[i]!) ?? 0) + 1);
  }
  let expected = 0;
  for (const [l, c] of ca) expected += (c / n) * ((cb.get(l) ?? 0) / n);
  return expected === 1 ? 1 : (same / n - expected) / (1 - expected);
}

/** Precision, recall and F1 of `predicted` against `gold` for one label. */
export function f1For(label: string, gold: readonly string[], predicted: readonly string[]) {
  let tp = 0;
  let fp = 0;
  let fn = 0;
  for (let i = 0; i < gold.length; i++) {
    if (predicted[i] === label && gold[i] === label) tp += 1;
    else if (predicted[i] === label) fp += 1;
    else if (gold[i] === label) fn += 1;
  }
  const precision = tp + fp === 0 ? 0 : tp / (tp + fp);
  const recall = tp + fn === 0 ? 0 : tp / (tp + fn);
  const f1 = precision + recall === 0 ? 0 : (2 * precision * recall) / (precision + recall);
  return { label, support: tp + fn, precision, recall, f1 };
}
