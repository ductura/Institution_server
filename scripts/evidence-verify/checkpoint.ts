// M3.9-P05: the offline check of a daily checkpoint of format v2, the signed
// note of the Ductus ADR 2026-11-02 §5 t. 4. Reads three files and nothing
// else: the stored record { day, format, note } (checkpoint.json), every
// entry of the log through that day, one JSON object
// { receiptId, acceptedAt, digest } per line (entries.ndjson), and the
// Ed25519 public key as PEM (key.pem). The origin of the log is given apart
// from the record, as a verifier key names it. No network, no database. The
// answer is exit code 0 or 1; a failure names a closed code, never an input
// value. Records of format v1 keep the --root mode of verify.ts.
import {
  dailyRootPublicKey,
  MAX_DAILY_CHECKPOINT_RECORD_BYTES,
  verifyDailyCheckpoint,
  type DailyCheckpointProblem,
} from "../../server/evidence/daily-root/index.ts";
import {
  MAX_ENTRIES_FILE_BYTES,
  MAX_KEY_FILE_BYTES,
  parseEntries,
  type ReadFile,
} from "./verify.ts";

export const CHECKPOINT_USAGE =
  "Upotreba: node scripts/evidence-verify/index.ts --checkpoint checkpoint.json --entries entries.ndjson --public-key key.pem --origin <ishodište>";

/** Upper bound of the record file, asked before it is parsed: the longest stored record. */
export const MAX_CHECKPOINT_FILE_BYTES = MAX_DAILY_CHECKPOINT_RECORD_BYTES;

const OPTIONS = ["--checkpoint", "--entries", "--public-key", "--origin"] as const;
type Option = (typeof OPTIONS)[number];

export type CheckpointVerifyProblem =
  DailyCheckpointProblem | "usage" | "file_unreadable" | "file_too_large";

export type CheckpointOutcome = {
  exitCode: 0 | 1;
  /** One line for the person who runs the check. */
  line: string;
  problem: CheckpointVerifyProblem | null;
};

/** The four options, each given exactly once, or null. */
export function parseCheckpointArgs(argv: readonly string[]): Record<Option, string> | null {
  const found = new Map<Option, string>();
  for (let i = 0; i < argv.length; i += 2) {
    const name = argv[i] as Option;
    const value = argv[i + 1];
    if (!OPTIONS.includes(name) || found.has(name) || value === undefined || value === "") {
      return null;
    }
    found.set(name, value);
  }
  if (found.size !== OPTIONS.length) return null;
  return Object.fromEntries(found) as Record<Option, string>;
}

function decode(bytes: Uint8Array): string | null {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}

function refuse(problem: CheckpointVerifyProblem): CheckpointOutcome {
  const line = problem === "usage" ? CHECKPOINT_USAGE : `NEISPRAVNO: ${problem}`;
  return { exitCode: 1, line, problem };
}

export async function runCheckpointVerify(
  argv: readonly string[],
  readFile: ReadFile,
): Promise<CheckpointOutcome> {
  const args = parseCheckpointArgs(argv);
  if (args === null) return refuse("usage");

  const files = await Promise.all([
    readFile(args["--checkpoint"], MAX_CHECKPOINT_FILE_BYTES),
    readFile(args["--entries"], MAX_ENTRIES_FILE_BYTES),
    readFile(args["--public-key"], MAX_KEY_FILE_BYTES),
  ]);
  if (files.includes(null)) return refuse("file_unreadable");
  if (files.includes("too_large")) return refuse("file_too_large");
  const [recordBytes, entriesBytes, keyBytes] = files as [Uint8Array, Uint8Array, Uint8Array];

  const keyText = decode(keyBytes);
  const key = keyText === null ? null : dailyRootPublicKey(keyText);
  if (key === null) return refuse("key_invalid");

  const entriesText = decode(entriesBytes);
  const entries = entriesText === null ? null : parseEntries(entriesText);
  if (entries === null) return refuse("entries_malformed");

  // The record goes in as its exact bytes: the note inside it is what was signed.
  const verification = await verifyDailyCheckpoint(recordBytes, entries, key, args["--origin"]);
  if (!verification.ok) return refuse(verification.problem);
  return {
    exitCode: 0,
    // Only the size and the root are signed; the day is the record's own word.
    line:
      `ISPRAVNO: velicina stabla ${verification.treeSize}, korijen ${verification.rootHash}; ` +
      `dan ${verification.unsignedDay} iz zapisa nije pod potpisom`,
    problem: null,
  };
}
