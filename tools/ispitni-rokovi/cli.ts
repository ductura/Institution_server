import { parseArgs } from "node:util";

export type CliArgs = { out: string; state?: string; only: string };

/**
 * Arguments of `pnpm rokovi:skupi`. A leading `--` is dropped: pnpm passes it on to the
 * script when the command is written `pnpm rokovi:skupi -- --out …`, and parseArgs would
 * read everything after it as positionals. Anything else unexpected still throws.
 */
export function parseCliArgs(argv: readonly string[]): CliArgs {
  const args = argv[0] === "--" ? argv.slice(1) : [...argv];
  const { values } = parseArgs({
    args,
    options: {
      out: { type: "string", default: "rokovi-izlaz" },
      state: { type: "string" },
      only: { type: "string", default: "" },
    },
  });
  return {
    out: values.out ?? "rokovi-izlaz",
    ...(values.state !== undefined ? { state: values.state } : {}),
    only: values.only ?? "",
  };
}
