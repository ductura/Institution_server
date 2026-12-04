import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { parseArgs } from "node:util";

import { createFetcher } from "./fetcher.ts";
import { writeOutputs } from "./output.ts";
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

writeOutputs(outDir, result);
mkdirSync(dirname(statePath), { recursive: true });
writeFileSync(statePath, `${JSON.stringify(result.state, null, 2)}\n`);

const manual = result.report.faculties.filter((f) => f.status === "manual");
console.log(
  `Skupljeno: ${result.proposals.length}; ručno: ${manual.length} (${manual.map((f) => f.key).join(", ") || "-"})`,
);
