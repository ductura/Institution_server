// DAN-1563: the offline check of the evidence chain of one work, from files,
// with the same CLI as the daily root (SRV-1311) and the portable record:
//   node scripts/evidence-verify/index.ts --chain <directory> --public-keys keys.json [--json]
// No network, no database. Every check of the chain is
// verifyEvidenceChainSource of server/evidence/chain-verify, the same function
// the nightly job runs (SRV-DNEVNIK-NOCNA-PROVJERA); this file only reads the
// files, hands them to it and checks the daily Merkle proof.
// Exit code 0 only when everything holds; a failure names a closed code and
// the place of the break, never an input value.
import {
  evidenceLogLeafHash,
  evidenceLogRoot,
  MAX_EVIDENCE_SEGMENT_BYTES,
  verifyEvidenceLogInclusion,
  type EvidenceChainHeadV2,
  type EvidenceDomainKey,
  type JcsJsonValue,
} from "../../server/domain/index.ts";
import {
  chainStepReplayers,
  verifyEvidenceChainSource,
  type ChainBreak,
  type ChainReadProblem,
  type ChainVerifyProblem,
  type ChainVerifySummary,
} from "../../server/evidence/chain-verify/index.ts";
import {
  createEditStepsV1OnV2Replayer,
  createEditStepsV1Replayer,
  createEditStepsV3Replayer,
  createEditStepsV4Replayer,
  createEditStepsV5Replayer,
} from "../../server/external/storage/index.ts";

import type { JoinPath } from "./portable-record.ts";
import type { ReadFile } from "./verify.ts";

/** The server's own step replayers, as the nightly job's composition gives them. */
export const SERVER_CHAIN_REPLAYERS = chainStepReplayers({
  v1: createEditStepsV1Replayer,
  v1OnV2: createEditStepsV1OnV2Replayer,
  v3: createEditStepsV3Replayer,
  v4: createEditStepsV4Replayer,
  v5: createEditStepsV5Replayer,
});

export const CHAIN_USAGE =
  "Upotreba: node scripts/evidence-verify/index.ts --chain <mapa> --public-keys kljucevi.json [--json]";

/** The manifest of a package directory; it names every other file. */
export const CHAIN_MANIFEST = "paket.json";
export const CHAIN_MANIFEST_FORMAT = "ductura-evidence-chain-v1";

/** Upper bounds, asked before a file is parsed. */
export const MAX_CHAIN_SEGMENTS = 10_000;
export const MAX_MANIFEST_BYTES = 4 * 1024 * 1024;
export const MAX_KEYS_FILE_BYTES = 1024 * 1024;
export const MAX_RECEIPT_FILE_BYTES = 64 * 1024;
export const MAX_DOCUMENT_FILE_BYTES = 16 * 1024 * 1024;
export const MAX_MERKLE_FILE_BYTES = 64 * 1024 * 1024;

export type ChainProblem =
  | "usage"
  | "manifest_invalid"
  | "keys_invalid"
  // a file of the package that cannot be read
  | ChainReadProblem
  // verifyEvidenceChainV2, receipts and replay (server/evidence/chain-verify)
  | ChainVerifyProblem
  // the daily Merkle root
  | "merkle_invalid"
  | "merkle_receipt_unknown"
  | "merkle_root_mismatch"
  | "merkle_inclusion_failed";

export type { ChainBreak };

export type ChainSummary = ChainVerifySummary & {
  merkle: { receiptId: string; index: number; treeSize: number; root: string } | null;
};
export type ChainOutcome = {
  exitCode: 0 | 1;
  /** What the CLI prints: one line, or one JSON object with --json. */
  line: string;
  problem: ChainProblem | null;
  at: ChainBreak | null;
  summary: ChainSummary | null;
};

export type ChainIo = { readFile: ReadFile; join: JoinPath };

type Manifest = {
  segments: string[];
  receipts: string[];
  head: EvidenceChainHeadV2 | null;
  initialDocument: string | null;
  merkle: string | null;
};

type MerkleFile = {
  receiptId: string;
  index: number;
  treeSize: number;
  root: string;
  proof: string[];
  leaves: string[] | null;
};

const HEX64 = /^[0-9a-f]{64}$/;
// A name in the package directory: never a path, never "." or "..".
const FILE_NAME = /^(?!\.{1,2}$)[A-Za-z0-9._-]{1,128}$/;

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const hasOnly = (value: Record<string, unknown>, keys: readonly string[]) =>
  Object.keys(value).every((key) => keys.includes(key));

const isFileName = (value: unknown): value is string =>
  typeof value === "string" && FILE_NAME.test(value);

const isNames = (value: unknown, max: number): value is string[] =>
  Array.isArray(value) && value.length <= max && value.every(isFileName);

function parseJson(bytes: Uint8Array): unknown {
  try {
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    return undefined;
  }
}

function readManifest(value: unknown): Manifest | null {
  const keys = ["format", "segments", "receipts", "head", "initialDocument", "merkle"];
  if (!isObject(value) || !hasOnly(value, keys)) return null;
  if (value.format !== CHAIN_MANIFEST_FORMAT) return null;
  const { segments, receipts, head, initialDocument = null, merkle = null } = value;
  if (!isNames(segments, MAX_CHAIN_SEGMENTS) || !isNames(receipts, MAX_CHAIN_SEGMENTS)) {
    return null;
  }
  // The head the server recorded; it is what a dropped last segment breaks.
  const validHead =
    head === null ||
    (isObject(head) &&
      hasOnly(head, ["segmentHash", "segmentCount"]) &&
      typeof head.segmentHash === "string" &&
      HEX64.test(head.segmentHash) &&
      Number.isSafeInteger(head.segmentCount));
  if (!validHead) return null;
  if (initialDocument !== null && !isFileName(initialDocument)) return null;
  if (merkle !== null && !isFileName(merkle)) return null;
  return {
    segments,
    receipts,
    head: head as EvidenceChainHeadV2 | null,
    initialDocument,
    merkle,
  };
}

function readMerkle(value: unknown): MerkleFile | null {
  const keys = ["receiptId", "index", "treeSize", "root", "proof", "leaves"];
  if (!isObject(value) || !hasOnly(value, keys)) return null;
  const { receiptId, index, treeSize, root, proof, leaves = null } = value;
  const hexList = (list: unknown, max: number): list is string[] =>
    Array.isArray(list) &&
    list.length <= max &&
    list.every((item) => typeof item === "string" && HEX64.test(item));
  if (
    typeof receiptId !== "string" ||
    receiptId === "" ||
    !Number.isSafeInteger(index) ||
    !Number.isSafeInteger(treeSize) ||
    typeof root !== "string" ||
    !HEX64.test(root) ||
    !hexList(proof, 64) ||
    (leaves !== null && !hexList(leaves, 1_000_000))
  ) {
    return null;
  }
  return {
    receiptId,
    index: index as number,
    treeSize: treeSize as number,
    root,
    proof,
    leaves: leaves as string[] | null,
  };
}

const fromHex = (hex: string) => new Uint8Array(Buffer.from(hex, "hex"));
const toHex = (bytes: Uint8Array) => Buffer.from(bytes).toString("hex");

/** The three options, or null; `--json` may stand anywhere. */
export function parseChainArgs(
  argv: readonly string[],
): { directory: string; keys: string; json: boolean } | null {
  const rest = argv.filter((arg) => arg !== "--json");
  const json = rest.length !== argv.length;
  if (argv.length - rest.length > 1 || rest.length !== 4) return null;
  const found = new Map<string, string>();
  for (let i = 0; i < rest.length; i += 2) {
    const [name, value] = [rest[i]!, rest[i + 1]!];
    if (!["--chain", "--public-keys"].includes(name) || found.has(name) || value === "") {
      return null;
    }
    found.set(name, value);
  }
  return { directory: found.get("--chain")!, keys: found.get("--public-keys")!, json };
}

function outcomeLine(json: boolean, outcome: Omit<ChainOutcome, "line">): string {
  // Wrong arguments are a person's mistake: the usage line, also with --json.
  if (outcome.problem === "usage") return CHAIN_USAGE;
  if (json) {
    return JSON.stringify({
      ok: outcome.exitCode === 0,
      problem: outcome.problem,
      at: outcome.at,
      summary: outcome.summary,
    });
  }
  if (outcome.problem !== null) {
    const at = outcome.at;
    const place = [
      at?.segment != null ? `odsjecak ${at.segment}` : null,
      at?.sequence != null ? `dogadaj ${at.sequence}` : null,
      at?.detail != null ? at.detail : null,
    ].filter((part) => part !== null);
    return `NEISPRAVNO: ${outcome.problem}${place.length > 0 ? ` (${place.join(", ")})` : ""}`;
  }
  const s = outcome.summary!;
  const merkle =
    s.merkle === null
      ? "Merkle dokaz nije u paketu"
      : `potvrda ${s.merkle.receiptId} u dnevnom korijenu ${s.merkle.root} (list ${s.merkle.index + 1} od ${s.merkle.treeSize})`;
  return (
    `ISPRAVNO: odsjecaka ${s.segments}, glava ${s.headSegmentHash ?? "-"}, ` +
    `potvrda ${s.receipts} (kljuc ${[...new Set(s.receiptKeyIds)].join(", ") || "-"}), ` +
    `replay ${s.transactionFormat ?? "-"} do dokumenta ${s.finalDocumentSha256}, ${merkle}`
  );
}

/** `--chain <directory> --public-keys <file> [--json]`. */
export async function runChainVerify(argv: readonly string[], io: ChainIo): Promise<ChainOutcome> {
  const args = parseChainArgs(argv);
  const json = args?.json ?? argv.includes("--json");
  const done = (outcome: Omit<ChainOutcome, "line">): ChainOutcome => ({
    ...outcome,
    line: outcomeLine(json, outcome),
  });
  const refuse = (problem: ChainProblem, at: Partial<ChainBreak> | null = null): ChainOutcome =>
    done({
      exitCode: 1,
      problem,
      at:
        at === null
          ? null
          : {
              segment: at.segment ?? null,
              sequence: at.sequence ?? null,
              detail: at.detail ?? null,
            },
      summary: null,
    });
  if (args === null) return refuse("usage");

  const read = async (name: string, max: number) => io.readFile(io.join(args.directory, name), max);

  // 1. The manifest and the trusted keys (a file outside the package).
  const manifestBytes = await read(CHAIN_MANIFEST, MAX_MANIFEST_BYTES);
  const keysBytes = await io.readFile(args.keys, MAX_KEYS_FILE_BYTES);
  if (manifestBytes === null || keysBytes === null) return refuse("file_unreadable");
  if (manifestBytes === "too_large" || keysBytes === "too_large") return refuse("file_too_large");
  const manifest = readManifest(parseJson(manifestBytes));
  if (manifest === null) return refuse("manifest_invalid");
  const keys = parseJson(keysBytes);
  if (!Array.isArray(keys)) return refuse("keys_invalid");

  // 2. The segments as stored bytes; the receipts and the starting document are
  // read when the check asks for them, so nothing is read after the first break.
  const payloads: Uint8Array[] = [];
  for (const [index, name] of manifest.segments.entries()) {
    const bytes = await read(name, MAX_EVIDENCE_SEGMENT_BYTES);
    if (bytes === null) return refuse("file_unreadable", { segment: index + 1 });
    if (bytes === "too_large") return refuse("too_large", { segment: index + 1 });
    payloads.push(bytes);
  }
  const initialDocument = manifest.initialDocument;
  // 3. and 4. The chain, one signed receipt per segment, the replay.
  const checked = await verifyEvidenceChainSource(
    {
      segments: payloads,
      head: manifest.head,
      receiptCount: manifest.receipts.length,
      keys: keys as EvidenceDomainKey[],
      receipt: async (index) => {
        const bytes = await read(manifest.receipts[index]!, MAX_RECEIPT_FILE_BYTES);
        if (bytes === null) return { ok: false, problem: "file_unreadable" };
        if (bytes === "too_large") return { ok: false, problem: "file_too_large" };
        return { ok: true, value: parseJson(bytes) };
      },
      initialDocument: async () => {
        // Boxed: a file whose JSON is `null` is a given document, never a missing one.
        if (initialDocument === null) return { ok: true, value: null };
        const bytes = await read(initialDocument, MAX_DOCUMENT_FILE_BYTES);
        if (bytes === null) return { ok: false, problem: "file_unreadable" };
        if (bytes === "too_large") return { ok: false, problem: "file_too_large" };
        const parsed = parseJson(bytes);
        if (parsed === undefined) return { ok: false, problem: "invalid_document" };
        return { ok: true, value: { document: parsed as JcsJsonValue } };
      },
    },
    SERVER_CHAIN_REPLAYERS,
  );
  if (!checked.ok) return refuse(checked.problem, checked.at);
  const digests = checked.digests;

  // 5. The daily Merkle root and the inclusion of one of these receipts in it.
  let merkle: ChainSummary["merkle"] = null;
  if (manifest.merkle !== null) {
    const bytes = await read(manifest.merkle, MAX_MERKLE_FILE_BYTES);
    if (bytes === null) return refuse("file_unreadable");
    if (bytes === "too_large") return refuse("file_too_large");
    const proof = readMerkle(parseJson(bytes));
    if (proof === null) return refuse("merkle_invalid");
    const digest = digests.get(proof.receiptId);
    if (digest === undefined) return refuse("merkle_receipt_unknown");
    const root = fromHex(proof.root);
    if (proof.leaves !== null) {
      // The day's receipt digests in log order: the root must be theirs, the receipt one of them.
      if (proof.leaves.length !== proof.treeSize || proof.leaves[proof.index] !== digest) {
        return refuse("merkle_root_mismatch");
      }
      const leafHashes = await Promise.all(
        proof.leaves.map((leaf) => evidenceLogLeafHash(fromHex(leaf))),
      );
      if (toHex(await evidenceLogRoot(leafHashes)) !== proof.root) {
        return refuse("merkle_root_mismatch");
      }
    }
    const included = await verifyEvidenceLogInclusion({
      leafHash: await evidenceLogLeafHash(fromHex(digest)),
      index: proof.index,
      treeSize: proof.treeSize,
      proof: proof.proof.map(fromHex),
      root,
    });
    if (!included) return refuse("merkle_inclusion_failed");
    merkle = {
      receiptId: proof.receiptId,
      index: proof.index,
      treeSize: proof.treeSize,
      root: proof.root,
    };
  }

  return done({
    exitCode: 0,
    problem: null,
    at: null,
    summary: { ...checked.summary, merkle },
  });
}
