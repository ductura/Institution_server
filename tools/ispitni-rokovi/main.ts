import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";

import { createFetcher } from "./fetcher.ts";
import { runCollector } from "./run.ts";
import { loadSources } from "./sources.ts";
import type { RunState } from "./types.ts";

const { values } = parseArgs({
  options: {
    out: { type: "string", default: "rokovi-izlaz" },
    state: { type: "string" },
    only: { type: "string", default: "" },
  },
});

const outDir = values.out ?? "rokovi-izlaz";
const statePath = values.state ?? join(outDir, "state.json");
let previous: RunState | null = null;
try {
  previous = JSON.parse(readFileSync(statePath, "utf8")) as RunState;
} catch {
  previous = null;
}

const fetcher = createFetcher({
  fetchFn: (url, init) => fetch(url, init),
  now: () => Date.now(),
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
});
const result = await runCollector({
  sources: loadSources(new URL("./izvori.json", import.meta.url)),
  fetcher,
  previous,
  only: (values.only ?? "").split(",").filter((key) => key !== ""),
  now: () => new Date(),
});

mkdirSync(outDir, { recursive: true });
for (const proposal of result.proposals) {
  const key = proposal.faculties[0]?.key ?? "nepoznato";
  writeFileSync(join(outDir, `${key}.json`), `${JSON.stringify(proposal, null, 2)}\n`);
}
writeFileSync(join(outDir, "izvjestaj.json"), `${JSON.stringify(result.report, null, 2)}\n`);
writeFileSync(statePath, `${JSON.stringify(result.state, null, 2)}\n`);

const manual = result.report.faculties.filter((f) => f.status === "manual");
console.log(
  `Skupljeno: ${result.proposals.length}; ručno: ${manual.length} (${manual.map((f) => f.key).join(", ") || "-"})`,
);
