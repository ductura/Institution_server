// `pnpm traffic:cloudflare [--write]`: compares (and with --write rewrites)
// the snapshot of Cloudflare's ranges in server/traffic/cloudflare-ranges.ts
// (POGON-CLOUDFLARE-PROXY-SRV; runbook docs/CLOUDFLARE.md). The rules and exit
// codes are in server/traffic/cloudflare-refresh.ts; this file only fetches,
// writes and prints.
import { writeFileSync } from "node:fs";

import { CLOUDFLARE_IPS_URL, runCloudflareRefresh } from "../../server/traffic/index.ts";

const FETCH_TIMEOUT_MS = 15_000;
const RANGES_FILE = new URL("../../server/traffic/cloudflare-ranges.ts", import.meta.url);

async function fetchAnswer(): Promise<unknown> {
  const response = await fetch(CLOUDFLARE_IPS_URL, {
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`status ${response.status}`);
  return response.json();
}

process.exitCode = await runCloudflareRefresh({
  args: process.argv.slice(2),
  fetchAnswer,
  write: (text) => writeFileSync(RANGES_FILE, text, "utf8"),
  today: () => new Date().toISOString().slice(0, 10),
  print: (line) => process.stdout.write(`${line}\n`),
});
