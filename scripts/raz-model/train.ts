#!/usr/bin/env node
// RAZ-3-MODEL: learns the sentence-role model from the public corpus of RAZ-1
// (ductura/.github docs/korpus) and writes server/text-analysis/model/weights-v1.json
// and the report scripts/raz-model/izvjestaj-v1.md.
//
//   node scripts/raz-model/train.ts --korpus ../.github/docs/korpus --korpus-sha <sha>
//
// Learns only from recenice.jsonl without the sentences of uzorak-500.jsonl:
// the person's labels of that sample are the test set (plan §6.5). The report
// measures the model on the sample against the reconciled test set
// ispitni-500.jsonl (TEST_SET_FILE: the label of provjera-500.jsonl and a
// second blind agent where they agree, a third blind agent's verdict where
// they differ) when it exists, and otherwise against
// predprovjera-agent-500.jsonl, marked as a provisional estimate that never
// releases the model. The settings of learning are never tuned against the
// test set.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import {
  MAIN_ROLES,
  PRE_CHECK_FILE,
  predictBlockRoles,
  ROLE_LABELS,
  roleModelReleased,
  sentenceFeatures,
  type RoleLabel,
  type RoleWeights,
  TEST_SET_FILE,
} from "../../server/text-analysis/model/index.ts";
import { cohenKappa, compact, f1For, train, type Example } from "./logreg.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../..");
const arg = (name: string, fallback: string | null): string | null => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? (process.argv[i + 1] ?? fallback) : fallback;
};
const korpus = arg("korpus", join(ROOT, "../.github/docs/korpus"))!;
const korpusSha = arg("korpus-sha", "nepoznat")!;

export const VERSION = "raz-uloge-v1";
export const OPTIONS = {
  labels: ROLE_LABELS.length,
  iterations: 300,
  rate: 0.5,
  l2: 0.0001,
  minCount: 5,
} as const;
/** Invented sentences carry the label they were written with, so they count more than weak labels. */
export const INVENTED_WEIGHT = 3;
const DIGITS = 3;

/** One corpus sentence. */
export type Row = {
  id: string;
  rad: string;
  redni: number;
  tekst: string;
  oznaka: RoleLabel;
  /** The corpus field `izvor_oznake`: "izmisljeno" or "pravilo:<rule>". */
  source: string;
};
const readLines = <T>(file: string): T[] =>
  readFileSync(file, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l) as T);

/** Sentences grouped by work, in order. */
export function byWork(rows: readonly Row[]): Map<string, Row[]> {
  const works = new Map<string, Row[]>();
  for (const r of rows) works.set(r.rad, [...(works.get(r.rad) ?? []), r]);
  for (const list of works.values()) list.sort((a, b) => a.redni - b.redni);
  return works;
}

/**
 * Training examples: every sentence not in `held`, with the corpus label of
 * the sentence before it as context. A held sentence is never an example.
 */
export function examplesOf(works: Map<string, Row[]>, held: ReadonlySet<string>): Example[] {
  const out: Example[] = [];
  for (const list of works.values()) {
    list.forEach((r, i) => {
      if (held.has(r.id)) return;
      const previous = i > 0 ? list[i - 1]!.oznaka : null;
      out.push({
        features: sentenceFeatures({ text: r.tekst, index: i, count: list.length }, previous),
        label: ROLE_LABELS.indexOf(r.oznaka),
        weight: r.source === "izmisljeno" ? INVENTED_WEIGHT : 1,
      });
    });
  }
  return out;
}

/**
 * Scales each example by (examples / examples of its label) ^ 0.5, so the
 * large default label of the weak labels does not drown the rarer roles.
 */
export function balance(examples: readonly Example[]): Example[] {
  const counts = new Map<number, number>();
  for (const e of examples) counts.set(e.label, (counts.get(e.label) ?? 0) + 1);
  const n = examples.length / counts.size;
  return examples.map((e) => ({ ...e, weight: e.weight * Math.sqrt(n / counts.get(e.label)!) }));
}

if (import.meta.main) {
  const rows = readLines<Record<string, unknown>>(join(korpus, "recenice.jsonl")).map((r): Row => ({
    id: String(r.id),
    rad: String(r.rad),
    redni: Number(r.redni),
    tekst: String(r.tekst),
    oznaka: String(r.oznaka),
    source: String(r.izvor_oznake),
  }));
  const sample = readLines<{ id: string; prijedlog: string }>(join(korpus, "uzorak-500.jsonl"));
  const held = new Set(sample.map((s) => s.id));
  const works = byWork(rows);
  const examples = balance(examplesOf(works, held));
  const weights = compact(train(examples, OPTIONS), DIGITS);
  const model: RoleWeights = { version: VERSION, labels: ROLE_LABELS, weights };

  const testSet = join(korpus, TEST_SET_FILE);
  const final = existsSync(testSet);
  const goldFile = final ? testSet : join(korpus, PRE_CHECK_FILE);
  const gold = new Map(
    readLines<{ id: string; oznaka: string }>(goldFile).map((g) => [g.id, g.oznaka]),
  );
  const predicted = new Map<string, string>();
  for (const list of works.values()) {
    if (!list.some((r) => held.has(r.id))) continue;
    const { roles } = predictBlockRoles(
      model,
      list.map((r) => r.tekst),
    );
    list.forEach((r, i) => held.has(r.id) && predicted.set(r.id, roles[i]!));
  }
  const ids = sample.map((s) => s.id).filter((id) => gold.has(id));
  const g = ids.map((id) => gold.get(id)!);
  const m = ids.map((id) => predicted.get(id) ?? "");
  const rules = ids.map((id) => sample.find((s) => s.id === id)!.prijedlog);
  const main = MAIN_ROLES;
  const f = (x: number) => x.toFixed(2).replace(".", ",");
  const row = (name: string, pred: string[]) =>
    `| ${name} | ${f(cohenKappa(g, pred))} | ${main.map((l) => f(f1For(l, g, pred).f1)).join(" | ")} |`;

  // RAZ-4: the measurement goes with the weights, so the server decides from
  // the file itself whether this model may answer (release.ts).
  const r3 = (x: number) => Math.round(x * 1000) / 1000;
  const measurement = {
    against: final ? TEST_SET_FILE : PRE_CHECK_FILE,
    sentences: ids.length,
    kappa: r3(cohenKappa(g, m)),
    f1: Object.fromEntries(main.map((l) => [l, r3(f1For(l, g, m).f1)])),
  };
  const file = {
    version: VERSION,
    labels: ROLE_LABELS,
    training: {
      corpus: "ductura/.github docs/korpus (RAZ-1-KORPUS)",
      korpusSha,
      examples: examples.length,
      heldOut: held.size,
      inventedWeight: INVENTED_WEIGHT,
      ...OPTIONS,
      digits: DIGITS,
    },
    measurement,
    weights,
  };
  writeFileSync(
    join(ROOT, "server/text-analysis/model/weights-v1.json"),
    JSON.stringify(file) + "\n",
  );
  const report = [
    `# Izvještaj modela ${VERSION}`,
    "",
    final
      ? "Mjereno na ispitnom uzorku od 500 rečenica prema usklađenom ispitnom skupu (`ispitni-500.jsonl`; RAZ-ISPITNI-USKLADEN, opcija B). Gdje se slažu `provjera-500.jsonl` i drugi slijepi agent drugog modela, vrijedi njihova oznaka; gdje se razlikuju, presudio je treći slijepi agent. Oznake nije dao čovjek, pa prag mjeri slaganje s agentima."
      : "**Privremeno.** Usklađeni ispitni skup (`ispitni-500.jsonl`, slijepe oznake agenata) još ne postoji. Mjereno je prema predprovjeri (`predprovjera-agent-500.jsonl`), prema kojoj su odabrane postavke učenja. To je samo procjena i ne pušta model.",
    "",
    `Korpus: ductura/.github \`docs/korpus\` na ${korpusSha}. Učeno na ${examples.length} rečenica; ${held.size} rečenica uzorka nije u učenju.`,
    "",
    "| Oznake | kappa | F1 teza | F1 metoda | F1 rezultat | F1 zaključak |",
    "| --- | --- | --- | --- | --- | --- |",
    row("model", m),
    row("pravila (polazna točka)", rules),
    "",
    roleModelReleased(measurement)
      ? "Model zadovoljava prag i poslužitelj ga koristi (`work.sentence-roles.get`)."
      : "Model ne zadovoljava prag, pa ga poslužitelj ne koristi: `work.sentence-roles.get` odgovara `model_not_released` prije nego što pročita tekst.",
    "",
    "Prag za puštanje (plan §6.5): kappa barem 0,7 i F1 barem 0,75 za svaku od četiri glavne oznake, prema ispitnom skupu.",
    "",
    "Postavke učenja (najmanji broj pojavljivanja značajke, broj koraka, ujednačavanje oznaka) odabrane su s tri pokusa prema predprovjeri. Zato predprovjera ne smije postati ispitni skup, i zato se postavke ne ugađaju ni prema ispitnom skupu.",
    "",
    ...(final
      ? [
          "Slaganje agenata (kappa; `node scripts/korpus/agreement.mjs` u ductura/.github): `provjera-500` i drugi agent 0,44, drugi agent i predprovjera 0,81, `provjera-500` i predprovjera 0,46. Usklađeni skup prema `provjera-500` 0,50, prema drugom agentu 0,85. Treći agent presudio je 164 puta uz drugog agenta, 24 puta uz `provjera-500` i 37 puta uz nijednog. Kappa 0,44 među glasačima zato je donja procjena gornje granice za model, ne strop.",
          "",
          "Usklađeni skup je blizu predprovjere (kappa 0,93), a prema predprovjeri su odabrane postavke učenja. Mjerenje modela prema njemu zato nije potpuno neovisno o tom izboru; to se navodi uz svaki rezultat.",
          "",
        ]
      : []),
  ].join("\n");
  writeFileSync(join(ROOT, "scripts/raz-model/izvjestaj-v1.md"), report);
  process.stdout.write(`${report}\n${Object.keys(weights).length} features\n`);
}
