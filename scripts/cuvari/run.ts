import { GUARDS, BASE, type Guard } from "./guards.ts";
import { collisions, openPrs, prFiles, type Api } from "./open-prs.ts";

export type Outcome = {
  readonly state: "prolaz" | "pad" | "nije izvedeno";
  /** The output of a failure, or why the guard did not run. */
  readonly detail: string;
};

/** Everything a guard needs from the outside, so that tests can stand in for it. */
export type World = {
  /** Runs Node with the arguments; never rejects for a non-zero exit code. */
  readonly node: (args: readonly string[]) => Promise<{ code: number; output: string }>;
  readonly api: Api;
  /** The full SHA of origin/main, or null when this clone does not have it. */
  readonly base: string | null;
  readonly branch: string;
  /** Migrations that this checkout adds to origin/main, as repository paths. */
  readonly addedMigrations: () => Promise<readonly string[]>;
  /** Null when the local database can be used, otherwise why not. */
  readonly databaseProblem: () => Promise<string | null>;
};

const skipped = (detail: string): Outcome => ({ state: "nije izvedeno", detail });

async function runNode(world: World, args: readonly string[]): Promise<Outcome> {
  const { code, output } = await world.node(args);
  return code === 0 ? { state: "prolaz", detail: "" } : { state: "pad", detail: output };
}

async function comparePrs(world: World): Promise<Outcome> {
  if (world.base === null) return skipped("nema origin/main (git fetch origin main)");
  const ours = await world.addedMigrations();
  if (ours.length === 0) return { state: "prolaz", detail: "" };
  let theirs: { pr: number; files: string[] }[];
  try {
    const others = (await openPrs(world.api)).filter(({ branch }) => branch !== world.branch);
    theirs = await Promise.all(
      others.map(async ({ number }) => ({ pr: number, files: await prFiles(world.api, number) })),
    );
  } catch (error) {
    return skipped(`GitHub ne odgovara: ${(error as Error).message.split("\n")[0]}`);
  }
  const found = collisions(ours, theirs);
  return found.length === 0
    ? { state: "prolaz", detail: "" }
    : { state: "pad", detail: found.join("\n") };
}

export async function runGuard(guard: Guard, world: World): Promise<Outcome> {
  if (guard.needs === "database") {
    const problem = await world.databaseProblem();
    if (problem !== null) return skipped(problem);
  }
  const { run } = guard;
  switch (run.kind) {
    case "vitest":
      return runNode(world, [
        "node_modules/vitest/vitest.mjs",
        "run",
        "--project",
        run.project,
        ...run.files,
      ]);
    case "node": {
      const { base } = world;
      if (base === null) return skipped("nema origin/main (git fetch origin main)");
      return runNode(
        world,
        run.args.map((arg) => (arg === BASE ? base : arg)),
      );
    }
    case "open-prs":
      return comparePrs(world);
  }
}

/** Runs every guard at once; a guard that throws failed, it never counts as run and clean. */
export async function runGuards(
  world: World,
  guards: readonly Guard[] = GUARDS,
): Promise<{ guard: Guard; outcome: Outcome }[]> {
  return Promise.all(
    guards.map(async (guard) => {
      try {
        return { guard, outcome: await runGuard(guard, world) };
      } catch (error) {
        return { guard, outcome: { state: "pad", detail: String(error) } as const };
      }
    }),
  );
}

/** The report: one line per guard, details under it, and a last line that names what did not run. */
export function report(results: readonly { guard: Guard; outcome: Outcome }[]): string {
  const lines = results.flatMap(({ guard, outcome }) => {
    const head = `${outcome.state.toUpperCase().padEnd(13)}  ${guard.name}`;
    if (outcome.state === "prolaz") return [head];
    if (outcome.state === "nije izvedeno") return [`${head}: ${outcome.detail}`];
    return [head, `  čest uzrok: ${guard.why}`, outcome.detail.trimEnd().replace(/^/gmu, "  | ")];
  });
  const count = (state: Outcome["state"]) =>
    results.filter(({ outcome }) => outcome.state === state).length;
  const missing = count("nije izvedeno");
  lines.push(
    "",
    `prolaz ${count("prolaz")}, pad ${count("pad")}, nije izvedeno ${missing}` +
      (missing > 0 ? " (to nije prolaz)" : ""),
  );
  return lines.join("\n");
}

export const exitCode = (results: readonly { outcome: Outcome }[]): number =>
  results.some(({ outcome }) => outcome.state === "pad") ? 1 : 0;
