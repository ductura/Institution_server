// NF-S-EVID-IZVOZ-SRV (PRODUCT §6 Student 11: the student exports their work
// and their evidence at any time): the names, bounds and manifest of the
// export of one work's evidence up to its last confirmed revision, shared by
// the builder (the route) and the offline check, so the two never disagree.
// It is not a submission: the manifest says so (`submission: false`) and so
// does the notice file. The chain part is the DAN-1563 package
// (`paket.json`, format ductura-evidence-chain-v1), so the same offline check
// (`pnpm evidence:verify --chain`) replays and verifies it.

export const EVIDENCE_EXPORT_FORMAT = "ductura.evidence-export.v1";

/** R-46: an optional file in the v1 manifest. Earlier exports have no such file. */
export const EVIDENCE_EXPORT_DISPUTES_FORMAT = "ductura.event-disputes.v1";

/** The download name of the ZIP. */
export const EVIDENCE_EXPORT_FILENAME = "evidencija-rada.zip";

/** The format of the chain package inside the export (scripts/evidence-verify --chain). */
export const EVIDENCE_EXPORT_CHAIN_FORMAT = "ductura-evidence-chain-v1";

/** The fixed names of the export; segments and receipts are numbered (`segmentFileName`). */
export const EVIDENCE_EXPORT_FILES = {
  /** JCS of { format, submission, documentId, evidencePackageId, head, files }. */
  manifest: "manifest.json",
  /** Plain text: not a submission; what the hash and the signature say and do not say. */
  notice: "procitaj-me.txt",
  /** JCS of the chain package: segment and receipt file names, head, starting document. */
  chain: "paket.json",
  /** JCS of the receipt keys of the work's evidence domain, with their validity. */
  keys: "kljucevi-potvrda.json",
  /** JCS of the student's explanations of events (the trail, oldest first; minutes only). */
  notes: "napomene.json",
  /** The owner's amendments and disputes, in record order, only when present. */
  disputes: "prigovori.json",
  /** OC-241: the mark of the package each published grade carries, only when there is one. */
  gradeMarks: "otisci-uz-ocjenu.json",
  /** TEH-245: the provenance as an RO-Crate 1.1 with PROV relations; the name is the standard's. */
  crate: "ro-crate-metadata.json",
  /** The canonical starting document, only when the record does not start at a revision 0. */
  initialDocument: "dokument-0.json",
} as const;

/** The most segments an export holds, as the offline chain check reads at most. */
export const MAX_EVIDENCE_EXPORT_SEGMENTS = 10_000;

/** The most bytes of all files together, asked before the ZIP is written. */
export const MAX_EVIDENCE_EXPORT_BYTES = 256 * 1024 * 1024;

/** Upper bounds of one file, asked before it is read or parsed. */
export const MAX_EVIDENCE_EXPORT_FILE_BYTES = {
  manifest: 4 * 1024 * 1024,
  crate: 64 * 1024 * 1024,
  notice: 16 * 1024,
  chain: 4 * 1024 * 1024,
  keys: 1024 * 1024,
  notes: 4 * 1024 * 1024,
  disputes: 4 * 1024 * 1024,
  gradeMarks: 512 * 1024,
  initialDocument: 16 * 1024 * 1024,
  // MAX_EVIDENCE_SEGMENT_BYTES of the domain.
  segment: 2 * 1024 * 1024,
  receipt: 64 * 1024,
} as const;

const pad = (index: number) => String(index + 1).padStart(5, "0");

/** The name of the segment at `index` (0-based) in chain order. */
export const segmentFileName = (index: number) => `odsjecak-${pad(index)}.json`;

/** The name of the receipt of the segment at `index` (0-based). */
export const receiptFileName = (index: number) => `potvrda-${pad(index)}.json`;

/** One line of the manifest. */
export type EvidenceExportManifestFile = {
  readonly name: string;
  readonly sha256: string;
  readonly bytes: number;
};

/** The last segment of the export and how many there are; null for a record with none. */
export type EvidenceExportHead = { readonly segmentHash: string; readonly segmentCount: number };

export type EvidenceExportManifest = {
  readonly format: typeof EVIDENCE_EXPORT_FORMAT;
  /** Always false: an export is never a submission and confirms none. */
  readonly submission: false;
  readonly documentId: string;
  /** The evidence package of the work, as every receipt names it. */
  readonly evidencePackageId: string;
  readonly head: EvidenceExportHead | null;
  /** Every file but the manifest, by name in code point order. */
  readonly files: readonly EvidenceExportManifestFile[];
};

/** The chain package as scripts/evidence-verify --chain reads it. */
export type EvidenceExportChain = {
  readonly format: typeof EVIDENCE_EXPORT_CHAIN_FORMAT;
  readonly segments: readonly string[];
  readonly receipts: readonly string[];
  readonly head: EvidenceExportHead | null;
  readonly initialDocument: string | null;
  readonly merkle: null;
};

/** One explanation in the export: the time only to the whole UTC minute (PRODUCT §9). */
export type EvidenceExportNote = {
  readonly id: string;
  readonly eventId: string;
  readonly context: string;
  readonly text: string | null;
  readonly supersedes: string | null;
  readonly createdAt: string;
};

/** The words of the crate, from the catalogue (locales, `evidenceExport.crate`). */
export type ProvenanceCrateTexts = {
  readonly name: string;
  readonly description: string;
  /** What the crate says of a licence: none is given, and none is concluded. */
  readonly license: string;
  readonly account: string;
  readonly accountNote: string;
  readonly server: string;
  readonly state: string;
  readonly start: string;
  readonly change: string;
  readonly receipt: string;
  readonly importSource: string;
};

/** The texts of the notice file, from the catalogue (locales, `evidenceExport`). */
export type EvidenceExportNotice = {
  readonly serverVersion: string;
  readonly apiVersion: string;
  readonly versions: {
    readonly server: string;
    readonly api: string;
    readonly chain: string;
    readonly unknownClient: string;
    readonly rules: string;
    readonly empty: string;
    readonly shortened: string;
    /** R-73: the submissions of the work and what each was taken under. */
    readonly submissions: {
      readonly title: string;
      readonly none: string;
      readonly notListed: string;
      readonly shortened: string;
      readonly submission: string;
      readonly api: string;
      readonly components: string;
      readonly citationStyle: string;
      readonly printVersion: string;
      readonly release: string;
      readonly profile: string;
      readonly notRecorded: string;
    };
  };
  /** R-35: the nine answers (ALCOA+) about the quality of this record, each with its limit. */
  readonly quality: {
    readonly title: string;
    /** Instead of the answers when the record holds no segment: nothing was there to check. */
    readonly empty: string;
    readonly attributable: string;
    readonly legible: string;
    readonly contemporaneous: string;
    readonly original: string;
    readonly accurate: string;
    readonly complete: string;
    /** After `complete`, before the counted number. */
    readonly gaps: string;
    /** After the gaps, when the record starts from a text that is in the export. */
    readonly start: string;
    /** After the gaps, when the record starts from a text the server did not keep. */
    readonly startNotKept: string;
    readonly consistent: string;
    readonly enduring: string;
    readonly available: string;
  };
  /** OC-241: one line, only when a published grade carries a mark of the package. */
  readonly gradeMarks: { readonly matching: string; readonly differing: string };
  /** TEH-245: the words of the RO-Crate. */
  readonly crate: ProvenanceCrateTexts;
  readonly notSubmission: string;
  readonly integrity: string;
  readonly times: string;
  readonly contents: string;
  readonly check: string;
};

/** One file of the export, in the order of the ZIP. */
export type EvidenceExportFile = { readonly name: string; readonly data: Uint8Array };
