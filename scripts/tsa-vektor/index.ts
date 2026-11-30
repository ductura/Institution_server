// Offline check of an RFC 3161 vector (format istr-2-offline-vector-v1)
// against the time-stamp port. Reads one file and opens no connection.
//   node scripts/tsa-vektor/index.ts <vektor.json>
// Exit 0: the vector verifies and all six regressions are refused with their
// codes. Exit 1: the vector or a regression failed. Exit 2: wrong arguments,
// a file that cannot be read, or a file that is not a v1 vector.
import { open } from "node:fs/promises";
import { pathToFileURL } from "node:url";

import { checkVector, MAX_VECTOR_FILE_BYTES, parseVector, type VectorReport } from "./vector.ts";

export {
  checkVector,
  MAX_VECTOR_FILE_BYTES,
  parseVector,
  REGRESSIONS,
  TSA_VECTOR_FORMAT,
  type RegressionName,
  type RegressionResult,
  type TsaVector,
  type VectorReport,
} from "./vector.ts";

export const USAGE = "Upotreba: node scripts/tsa-vektor/index.ts <vektor.json>";

export type ReadText = (path: string, maxBytes: number) => Promise<string | "too_large" | null>;

/** Reads at most `maxBytes` as UTF-8; a longer file is "too_large", a missing one null. */
export const readLocalText: ReadText = async (path, maxBytes) => {
  let handle;
  try {
    handle = await open(path, "r");
  } catch {
    return null;
  }
  try {
    const { size } = await handle.stat();
    if (size > maxBytes) return "too_large";
    const buffer = new Uint8Array(size);
    const { bytesRead } = await handle.read(buffer, 0, size, 0);
    return new TextDecoder("utf-8", { fatal: true }).decode(buffer.subarray(0, bytesRead));
  } catch {
    return null;
  } finally {
    await handle.close();
  }
};

export function formatReport(report: VectorReport): string {
  if (report.stage !== "regressions") return `NEISPRAVNO: ${report.stage} ${report.reason}\n`;
  const lines = [`Vektor: ISPRAVNO (genTime ${report.genTime})`];
  for (const r of report.regressions) {
    const verdict = r.got === r.expected ? "odbijeno" : "NIJE ODBIJENO KAKO TREBA";
    lines.push(`Regresija ${r.name}: ${verdict} (${r.got}, očekivano ${r.expected})`);
  }
  lines.push(report.ok ? "ISPRAVNO: vektor i sve regresije." : "NEISPRAVNO: regresija.");
  return `${lines.join("\n")}\n`;
}

export async function main(
  args: readonly string[],
  readText: ReadText = readLocalText,
): Promise<{ code: 0 | 1 | 2; output: string }> {
  const [path] = args;
  if (args.length !== 1 || path === undefined || path.startsWith("-"))
    return { code: 2, output: `${USAGE}\n` };
  const text = await readText(path, MAX_VECTOR_FILE_BYTES);
  if (text === null) return { code: 2, output: "NEISPRAVNO: file_unreadable\n" };
  if (text === "too_large") return { code: 2, output: "NEISPRAVNO: file_too_large\n" };
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { code: 2, output: "NEISPRAVNO: not_json\n" };
  }
  const vector = parseVector(raw);
  if (vector === null) return { code: 2, output: "NEISPRAVNO: not_a_v1_vector\n" };
  const report = await checkVector(vector);
  return { code: report.ok ? 0 : 1, output: formatReport(report) };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const { code, output } = await main(process.argv.slice(2));
  (code === 0 ? process.stdout : process.stderr).write(output);
  process.exitCode = code;
}
