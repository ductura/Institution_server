// SRV-V19-KALIBRACIJA-SRV (Ductus#2074; supplement of V19-RECENZIJA): the answers of the
// calibration of a peer review are built field by field from what the database
// returns. A level is an integer 1 to 5 per rubric of the round; the deviation
// is the absolute difference between the reviewer's level and the teacher's. No
// mean, sum, rank or grade is built here, and none is ever asked of this file.

/** The lowest and the highest level of a rubric. */
export const CALIBRATION_LEVEL_MIN = 1;
export const CALIBRATION_LEVEL_MAX = 5;
/** The most samples of one round version. */
export const CALIBRATION_SAMPLES_MAX = 5;

export type CalibrationLevel = { key: string; level: number };
export type CalibrationCompared = { key: string; own: number; teacher: number; difference: number };

function fieldsOf(value: unknown, what: string): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`calibration ${what} is not an object`);
  }
  return value as Record<string, unknown>;
}

function integerIn(
  fields: Record<string, unknown>,
  key: string,
  [low, high]: readonly [number, number],
  what: string,
): number {
  const value = fields[key];
  if (typeof value !== "number" || !Number.isInteger(value) || value < low || value > high) {
    throw new Error(`calibration ${what} of ${key} is not between ${low} and ${high}`);
  }
  return value;
}

/** A level of a rubric: 1 to 5. */
const levelOf = (fields: Record<string, unknown>, key: string, what: string): number =>
  integerIn(fields, key, [CALIBRATION_LEVEL_MIN, CALIBRATION_LEVEL_MAX], what);
/** The difference of two levels: 0 to 4. */
const differenceOf = (fields: Record<string, unknown>, key: string): number =>
  integerIn(fields, key, [0, CALIBRATION_LEVEL_MAX - CALIBRATION_LEVEL_MIN], "deviation");

function keysOf(rubrics: readonly { key: string }[]): string[] {
  return rubrics.map((rubric) => rubric.key);
}

/** The levels of one object in the order of the rubrics of the round. */
export function calibrationLevels(
  rubrics: readonly { key: string }[],
  levels: unknown,
): CalibrationLevel[] {
  const fields = fieldsOf(levels, "levels");
  return keysOf(rubrics).map((key) => ({ key, level: levelOf(fields, key, "level") }));
}

/** The reviewer's levels beside the teacher's with the difference, in the order of the rubrics. */
export function calibrationCompared(
  rubrics: readonly { key: string }[],
  own: unknown,
  teacher: unknown,
  deviation: unknown,
): CalibrationCompared[] {
  const ownFields = fieldsOf(own, "own levels");
  const teacherFields = fieldsOf(teacher, "teacher levels");
  const differences = fieldsOf(deviation, "deviation");
  return keysOf(rubrics).map((key) => {
    const mine = levelOf(ownFields, key, "own level");
    const theirs = levelOf(teacherFields, key, "teacher level");
    const difference = differenceOf(differences, key);
    if (difference !== Math.abs(mine - theirs)) throw new Error("calibration deviation differs");
    return { key, own: mine, teacher: theirs, difference };
  });
}
