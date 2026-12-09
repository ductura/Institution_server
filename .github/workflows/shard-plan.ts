// Command of the shard plan, see index.ts. Prints the files of one project on one leg.
import { fileURLToPath } from "node:url";

import { GROUPS, jobLegs } from "./index.ts";

function main() {
  const [project, leg, ...rest] = process.argv.slice(2);
  const match = /^([1-9]\d*)\/([1-9]\d*)$/.exec(leg ?? "");
  if (GROUPS[project ?? ""] === undefined || !match || Number(match[1]) > Number(match[2])) {
    throw new Error(
      "usage: node shard-plan.ts <unit|integration|database|integration-pg> <i/n> [--reserve 3,4]",
    );
  }
  const reserveAt = rest.indexOf("--reserve");
  const reserved =
    reserveAt < 0 ? [] : (rest[reserveAt + 1] ?? "").split(",").filter(Boolean).map(Number);
  const mine = jobLegs(project as string, Number(match[2]), reserved)[Number(match[1]) - 1];
  const files = mine?.[project as string] ?? [];
  process.stdout.write(files.map((file) => `${file}\n`).join(""));
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main();
