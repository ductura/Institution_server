import { readFileSync, writeFileSync } from "node:fs";

import * as prettier from "prettier";
import { describe, expect, it } from "vitest";

import {
  ACCOMMODATION_CONSIDERATIONS,
  ACCOMMODATION_KINDS,
  type AccommodationKind,
  EVIDENCE_SIGNALS,
  type EvidenceSignal,
  readEvidenceSignals,
} from "./work-accommodation.ts";

/**
 * NF-PRAVEDNOST (owner 8. 12. 2026., Ductus#2064): the public report on the
 * fairness of the view of the evidence towards writers with an accommodation.
 *
 * Everything here is invented: the scenarios are made-up writing processes of
 * made-up writers (`sim:` ids), never a real student, work or recording. Each
 * names the kinds of an accommodation and the signals of the writing process
 * its view would list; the checks then run over every combination of kinds and
 * signals, not only the scenarios, so the report does not lean on the examples.
 *
 * The report is docs/pravednost/prilagodbe-evidencije.md, generated here by
 * fairnessReport() and kept equal to it by the last test below; with
 * UPDATE_FAIRNESS_REPORT=1 that test writes it instead. Its Croatian text lives
 * in this test file, as text outside the interface (local/no-hardcoded-text).
 */

type FairnessScenario = {
  readonly id: string;
  readonly description: string;
  readonly kinds: readonly AccommodationKind[];
  readonly observed: readonly EvidenceSignal[];
};

const FAIRNESS_SCENARIOS: readonly FairnessScenario[] = [
  {
    id: "sim:diktiranje",
    description:
      "Izmišljena studentica diktira rad; program upisuje cijele rečenice ravnomjernim ritmom.",
    kinds: ["dictation"],
    observed: ["large_insertions", "uniform_rhythm"],
  },
  {
    id: "sim:citac-zaslona",
    description: "Izmišljeni student piše uz čitač zaslona: sluša napisano, zastaje i ispravlja.",
    kinds: ["screen_reader"],
    observed: ["long_pauses", "many_revisions"],
  },
  {
    id: "sim:disleksija",
    description: "Izmišljena studentica s disleksijom piše sporije i često ispravlja.",
    kinds: ["dyslexia"],
    observed: ["many_revisions", "long_pauses"],
  },
  {
    id: "sim:drugi-jezik",
    description:
      "Izmišljeni student piše na jeziku koji mu nije materinji, uz duže stanke i ispravke.",
    kinds: ["non_native_language"],
    observed: ["long_pauses", "many_revisions"],
  },
  {
    id: "sim:vise-vrsta",
    description: "Izmišljena studentica diktira i ima disleksiju; u rad je i zalijepila tekst.",
    kinds: ["dictation", "dyslexia"],
    observed: [
      "large_insertions",
      "uniform_rhythm",
      "long_pauses",
      "many_revisions",
      "pasted_text",
    ],
  },
  {
    id: "sim:diktiranje-lijepljenje",
    description: "Izmišljeni student diktira, ali je dio teksta zalijepio.",
    kinds: ["dictation"],
    observed: ["large_insertions", "pasted_text"],
  },
  {
    id: "sim:disleksija-umetci",
    description: "Izmišljena studentica s disleksijom umetnula je velik dio teksta odjednom.",
    kinds: ["dyslexia"],
    observed: ["large_insertions"],
  },
  {
    id: "sim:bez-prilagodbe",
    description: "Izmišljeni student bez prilagodbe, sa stankama i ispravcima.",
    kinds: [],
    observed: ["long_pauses", "many_revisions"],
  },
];

/** Every subset of `items`, the empty one first, in a fixed order. */
function subsets<T>(items: readonly T[]): T[][] {
  const all: T[][] = [[]];
  for (const item of items) for (const set of [...all]) all.push([...set, item]);
  return all;
}

const listed = (observed: readonly EvidenceSignal[], kinds: readonly AccommodationKind[]) =>
  readEvidenceSignals(observed, kinds)
    .filter((reading) => reading.shown === "listed")
    .map((reading) => reading.signal);

type FairnessCheck = {
  readonly id: string;
  readonly title: string;
  readonly rule: string;
  readonly cases: number;
  readonly failures: number;
};

/**
 * The checks over every combination of kinds (16) and observed signals (32),
 * each with the number of cases it ran and how many failed.
 */
function fairnessChecks(): FairnessCheck[] {
  const kindSets = subsets(ACCOMMODATION_KINDS);
  const signalSets = subsets(EVIDENCE_SIGNALS);
  const run = (
    id: string,
    title: string,
    rule: string,
    ok: (k: AccommodationKind[], s: EvidenceSignal[]) => boolean,
  ) => {
    let cases = 0;
    let failures = 0;
    for (const kinds of kindSets) {
      for (const observed of signalSets) {
        cases += 1;
        if (!ok(kinds, observed)) failures += 1;
      }
    }
    return { id, title, rule, cases, failures };
  };
  return [
    run(
      "P1",
      "Ništa se ne izostavlja",
      "Svaki opaženi signal ostaje u prikazu, istim redom; prilagodba mijenja samo kako je signal opisan.",
      (kinds, observed) => {
        const readings = readEvidenceSignals(observed, kinds);
        return (
          readings.length === observed.length && readings.every((r, i) => r.signal === observed[i])
        );
      },
    ),
    run(
      "P2",
      "Lijepljenje se nikad ne objašnjava prilagodbom",
      "Zalijepljen tekst izdvojen je za svaku vrstu prilagodbe, kao i bez nje.",
      (kinds, observed) =>
        !observed.includes("pasted_text") || listed(observed, kinds).includes("pasted_text"),
    ),
    run(
      "P3",
      "Prilagodba nikad ne dodaje izdvajanje",
      "Sve što je izdvojeno uz prilagodbu izdvojeno je i bez nje: prilagodba prikaz ne može učiniti strožim.",
      (kinds, observed) => {
        const without = new Set(listed(observed, []));
        return listed(observed, kinds).every((signal) => without.has(signal));
      },
    ),
    run(
      "P4",
      "Svaka skupina dobiva ono što joj treba",
      "Signali koje vrsta prilagodbe objašnjava prikazuju se kao očekivani uz prilagodbu, a ne izdvojeno.",
      (kinds, observed) => {
        const shown = listed(observed, kinds);
        return kinds.every((kind) =>
          (ACCOMMODATION_CONSIDERATIONS.get(kind) ?? []).every((signal) => !shown.includes(signal)),
        );
      },
    ),
    run(
      "P5",
      "Nema prelijevanja na druge signale",
      "Signal koji nijedna navedena vrsta ne objašnjava prikazuje se isto kao bez prilagodbe.",
      (kinds, observed) => {
        const explained = new Set(
          kinds.flatMap((kind) => ACCOMMODATION_CONSIDERATIONS.get(kind) ?? []),
        );
        const shown = new Set(listed(observed, kinds));
        return observed.every((signal) => explained.has(signal) || shown.has(signal));
      },
    ),
    run(
      "P6",
      "Isti ulaz, isti prikaz",
      "Redoslijed navedenih vrsta ne mijenja prikaz; isto pravilo vrijedi za svakoga, bez modela i bez učenja.",
      (kinds, observed) =>
        JSON.stringify(readEvidenceSignals(observed, kinds)) ===
        JSON.stringify(readEvidenceSignals(observed, [...kinds].reverse())),
    ),
  ];
}

const KIND_LABEL = new Map<string, string>([
  ["dictation", "diktiranje"],
  ["screen_reader", "čitač zaslona"],
  ["dyslexia", "disleksija"],
  ["non_native_language", "jezik koji nije materinji"],
]);

const SIGNAL_LABEL = new Map<string, string>([
  ["large_insertions", "veliki umetci teksta"],
  ["uniform_rhythm", "ravnomjeran ritam unosa"],
  ["long_pauses", "duže stanke"],
  ["many_revisions", "mnogo ispravaka"],
  ["pasted_text", "lijepljenje teksta"],
]);

const names = (items: readonly string[], label: (item: string) => string | undefined) =>
  items.length === 0 ? "—" : items.map((item) => label(item) ?? item).join(", ");

/** The report as Markdown, in Croatian; the same every time it is generated. */
function fairnessReport(): string {
  const checks = fairnessChecks();
  const lines = [
    "# Pravednost prikaza evidencije prema prilagodbama",
    "",
    "<!-- Generirano iz server/institution/work-accommodation-fairness.test.ts (fairnessReport); ne uređuj ručno. -->",
    "",
    "Javni izvještaj zadatka NF-PRAVEDNOST (Ductus#2064). Provjerava da prikaz procesa pisanja ne šteti studentima s odobrenom prilagodbom. Svi scenariji su izmišljeni: nijedan nije stvaran student, rad ni zapis.",
    "",
    "## Kako prikaz uzima prilagodbu u obzir",
    "",
    "Student može uz oznaku prilagodbe navesti vrstu prilagodbe sa zatvorenog popisa. Vrste i signale koje one objašnjavaju vide samo student i nositelj rada (nastavnik kolegija ili mentor); nitko drugi, ni asistent seminarske grupe. Ne upisuje se razlog, napomena ni dijagnoza.",
    "",
    "| Vrsta prilagodbe | Signali koji se prikazuju kao očekivani uz prilagodbu |",
    "| --- | --- |",
    ...ACCOMMODATION_KINDS.map(
      (kind) =>
        `| ${KIND_LABEL.get(kind)} | ${names(ACCOMMODATION_CONSIDERATIONS.get(kind) ?? [], (s) => SIGNAL_LABEL.get(s))} |`,
    ),
    "",
    "Prilagodba ne skriva i ne skraćuje evidenciju: svaki signal ostaje u prikazu, mijenja se samo opis. Lijepljenje teksta ne objašnjava nijedna vrsta.",
    "",
    "## Izmišljeni scenariji",
    "",
    "| Scenarij | Opis | Vrste | Opaženi signali | Izdvojeno bez prilagodbe | Izdvojeno uz prilagodbu |",
    "| --- | --- | --- | --- | --- | --- |",
    ...FAIRNESS_SCENARIOS.map(
      (s) =>
        `| \`${s.id}\` | ${s.description} | ${names(s.kinds, (k) => KIND_LABEL.get(k))} | ${names(s.observed, (x) => SIGNAL_LABEL.get(x))} | ${names(listed(s.observed, []), (x) => SIGNAL_LABEL.get(x))} | ${names(listed(s.observed, s.kinds), (x) => SIGNAL_LABEL.get(x))} |`,
    ),
    "",
    "## Provjere",
    "",
    `Svaka provjera prolazi kroz sve kombinacije vrsta prilagodbe (${2 ** ACCOMMODATION_KINDS.length}) i opaženih signala (${2 ** EVIDENCE_SIGNALS.length}), ne samo kroz scenarije.`,
    "",
    "| Oznaka | Provjera | Pravilo | Slučajeva | Ishod |",
    "| --- | --- | --- | --- | --- |",
    ...checks.map(
      (c) =>
        `| ${c.id} | ${c.title} | ${c.rule} | ${c.cases} | ${c.failures === 0 ? "prolazi" : `ne prolazi u ${c.failures} slučajeva`} |`,
    ),
    "",
    "## Granice",
    "",
    "- Izvještaj provjerava pravilo prikaza, ne pojedini rad. Pravilo je nepromjenjiva tablica u kodu, bez modela i bez učenja.",
    "- Prikaz u nastavničkom sučelju (WEB) gradi se zasebnim zadatkom nakon spajanja ugovora; do tada nastavnik vidi samo oznaku prilagodbe.",
    "- Je li sama vrsta prilagodbe podatak o zdravlju otvoreno je pitanje zaštite podataka (docs/privacy/05 t. 10 u Ductusu); sa stvarnim studentima vrijedi tek nakon odluke vlasnika i procjene učinka.",
    "",
  ];
  return lines.join("\n");
}

const REPORT = new URL("../../docs/pravednost/prilagodbe-evidencije.md", import.meta.url);

describe("fairness of the evidence view towards accommodations (NF-PRAVEDNOST)", () => {
  it("passes every check over every combination of kinds and signals", () => {
    const checks = fairnessChecks();
    expect(checks.map((c) => c.id)).toEqual(["P1", "P2", "P3", "P4", "P5", "P6"]);
    for (const check of checks) {
      expect(check.cases, check.id).toBe(16 * 32);
      expect(check.failures, check.id).toBe(0);
    }
  });

  it("shows the typical signals of each kind's scenario as expected, and lists them without it", () => {
    for (const kind of ACCOMMODATION_KINDS) {
      const scenario = FAIRNESS_SCENARIOS.find(
        (s) => s.kinds.length === 1 && s.kinds[0] === kind && !s.observed.includes("pasted_text"),
      );
      expect(scenario, kind).toBeDefined();
      const shown = (kinds: readonly AccommodationKind[]) =>
        readEvidenceSignals(scenario!.observed, kinds).map((r) => r.shown);
      expect(
        shown(scenario!.kinds).every((s) => s === "expectedWithAccommodation"),
        kind,
      ).toBe(true);
      expect(
        shown([]).every((s) => s === "listed"),
        kind,
      ).toBe(true);
    }
  });

  it("dictated text is not listed on its own, and pasted text always is", () => {
    expect(readEvidenceSignals(["large_insertions", "pasted_text"], ["dictation"])).toEqual([
      { signal: "large_insertions", shown: "expectedWithAccommodation" },
      { signal: "pasted_text", shown: "listed" },
    ]);
    expect(
      readEvidenceSignals(["pasted_text"], [...ACCOMMODATION_KINDS]).map((r) => r.shown),
    ).toEqual(["listed"]);
  });

  it("uses only invented scenarios", () => {
    for (const scenario of FAIRNESS_SCENARIOS) {
      expect(scenario.id).toMatch(/^sim:[a-z-]+$/);
      expect(scenario.description).toMatch(/^Izmišljen/);
    }
    expect(new Set(FAIRNESS_SCENARIOS.map((s) => s.id)).size).toBe(FAIRNESS_SCENARIOS.length);
  });

  it("the published report is the generated one", async () => {
    const report = fairnessReport();
    expect(report).toBe(fairnessReport());
    expect(report).not.toMatch(/ne prolazi/);
    // The pre-commit hook formats docs/ with Prettier, so the file holds the formatted report.
    const options = await prettier.resolveConfig(REPORT);
    const formatted = await prettier.format(report, { ...options, parser: "markdown" });
    if (process.env.UPDATE_FAIRNESS_REPORT === "1") writeFileSync(REPORT, formatted);
    expect(readFileSync(REPORT, "utf8"), "UPDATE_FAIRNESS_REPORT=1 regenerates it").toBe(formatted);
  });
});
