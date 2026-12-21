// RAZ-4-ULOGE-SRV: whether a model of roles may answer at all. The plan
// (ductura/.github docs/plan/RAZUMIJEVANJE-RADA-ML.md §6.5) releases a model
// only when, on the blind test set of 500 sentences, Cohen's kappa is at least
// 0.7 and F1 is at least 0.75 for each of the four main roles. A measurement
// belongs to one model version, and one against anything but the test set (the
// pre-check, which the settings were chosen with) never releases a model.

/**
 * The reconciled blind test set in ductura/.github docs/korpus
 * (RAZ-ISPITNI-USKLADEN, option B): the label of provjera-500.jsonl and a
 * second blind agent where they agree, a third blind agent's verdict where
 * they differ.
 */
export const TEST_SET_FILE = "ispitni-500.jsonl";
/** The first blind check, used to choose the settings: never a test set. */
export const PRE_CHECK_FILE = "predprovjera-agent-500.jsonl";

export const RELEASE_KAPPA = 0.7;
export const RELEASE_F1 = 0.75;

/** The four main roles the threshold is measured on, as in labels.json. */
export const MAIN_ROLES: readonly string[] = Object.freeze([
  "teza",
  "metoda",
  "rezultat",
  "zakljucak",
]);

/** One measurement of one model version. */
export type RoleMeasurement = {
  version: string;
  against: string;
  sentences: number;
  kappa: number;
  f1: Readonly<Record<string, number>>;
};

/**
 * Model v1 against the reconciled test set, as scripts/raz-model/izvjestaj-v1.md
 * reports it (roles.test.ts compares the two). A new model version brings its
 * own measurement; this one is never edited to release a model.
 */
export const ROLE_MODEL_V1_MEASUREMENT: RoleMeasurement = Object.freeze({
  version: "raz-uloge-v1",
  against: TEST_SET_FILE,
  sentences: 500,
  kappa: 0.349,
  f1: Object.freeze({ teza: 0.567, metoda: 0.526, rezultat: 0.453, zakljucak: 0.14 }),
});

const isNumber = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value);

/**
 * True only for a measurement of this model version against the test set, of
 * the whole sample, with kappa and every main F1 at or above the threshold.
 * Anything missing or odd is false: a model is never released by default.
 */
export function roleModelReleased(version: string, measurement: unknown): boolean {
  if (measurement === null || typeof measurement !== "object") return false;
  const m = measurement as Partial<RoleMeasurement>;
  if (m.version !== version) return false;
  if (m.against !== TEST_SET_FILE || m.sentences !== 500) return false;
  if (!isNumber(m.kappa) || m.kappa < RELEASE_KAPPA) return false;
  const f1 = m.f1;
  if (f1 === null || typeof f1 !== "object") return false;
  return MAIN_ROLES.every((role) => {
    const value = Object.hasOwn(f1, role) ? f1[role] : undefined;
    return isNumber(value) && value >= RELEASE_F1;
  });
}
