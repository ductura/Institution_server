import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import type { RunOutput } from "./run.ts";

/**
 * Writes the proposals and the report. A faculty that went to manual handling in this
 * run loses its earlier proposal file, so an outdated calendar is not mistaken for current.
 */
export function writeOutputs(outDir: string, result: RunOutput): void {
  mkdirSync(outDir, { recursive: true });
  for (const faculty of result.report.faculties) {
    if (faculty.status === "manual") rmSync(join(outDir, `${faculty.key}.json`), { force: true });
  }
  for (const proposal of result.proposals) {
    const key = proposal.faculties[0]?.key ?? "nepoznato";
    writeFileSync(join(outDir, `${key}.json`), `${JSON.stringify(proposal, null, 2)}\n`);
  }
  writeFileSync(join(outDir, "izvjestaj.json"), `${JSON.stringify(result.report, null, 2)}\n`);
}
