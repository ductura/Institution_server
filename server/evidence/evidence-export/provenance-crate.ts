// TEH-245: the provenance of the work as an RO-Crate 1.1 with W3C PROV
// relations, one more file of the evidence export, for programs that do not
// know Ducture's own format. Every relation is read from a checked segment or
// its signed receipt; nothing is concluded. A state of the document is derived
// from the state before it only when the segment starts from that very state;
// after a break it starts from a state of its own, which has no origin here.
// The agent of a change is the account the work is held on (the receipt's
// principal), never "the writer"; its identifier is not printed again here.
// Times are the whole minutes of the segment (the device) and of the receipt
// (the server). The crate holds no text of the work and no name.
import {
  canonicalizeJcs,
  type EvidenceReceiptPayloadV2,
  type JcsJsonValue,
  type VerifiedEvidencePayloadV2,
} from "../../domain/index.ts";

import {
  EVIDENCE_EXPORT_FILES as FILES,
  receiptFileName,
  segmentFileName,
  type EvidenceExportManifestFile,
  type ProvenanceCrateTexts,
} from "./format.ts";

const CRATE = "https://w3id.org/ro/crate/1.1";
const XSD_DATE_TIME = "http://www.w3.org/2001/XMLSchema#dateTime";
const CONTEXT = [
  `${CRATE}/context`,
  {
    prov: "http://www.w3.org/ns/prov#",
    sha256: "https://schema.org/sha256",
    "prov:startedAtTime": { "@type": XSD_DATE_TIME },
    "prov:endedAtTime": { "@type": XSD_DATE_TIME },
    "prov:generatedAtTime": { "@type": XSD_DATE_TIME },
  },
];

export type ProvenanceCrateInput = {
  /** The checked segments, in chain order, and the payload of the receipt of each. */
  readonly segments: readonly Pick<VerifiedEvidencePayloadV2, "segment">[];
  readonly receipts: readonly Pick<EvidenceReceiptPayloadV2, "principalId" | "acceptedAt">[];
  /** Every other listed file of the export; the manifest lists the crate, so it is not here. */
  readonly files: readonly EvidenceExportManifestFile[];
};

type Ref = { readonly "@id": string };
type Node = Ref & Record<string, unknown>;
const ref = (id: string): Ref => ({ "@id": id });
const mediaType = (name: string) => (name.endsWith(".json") ? "application/json" : "text/plain");

/** The crate of a record with at least one segment; null for an empty record. */
export function provenanceCrate(
  input: ProvenanceCrateInput,
  texts: ProvenanceCrateTexts,
): Uint8Array | null {
  const last = input.receipts.at(-1);
  if (last === undefined || input.receipts.length !== input.segments.length) return null;

  const files = new Map<string, Node>();
  for (const file of input.files) {
    files.set(file.name, {
      "@id": file.name,
      "@type": ["File", "prov:Entity"],
      name: file.name,
      encodingFormat: mediaType(file.name),
      contentSize: String(file.bytes),
      sha256: file.sha256,
    });
  }
  const named: Node[] = [];
  const activities: Ref[] = [];
  const accounts = new Map<string, Ref>();
  const imports = new Map<string, Ref>();

  const account = (principalId: string): Ref => {
    let found = accounts.get(principalId);
    if (found === undefined) {
      found = ref(`#racun-${accounts.size + 1}`);
      accounts.set(principalId, found);
      named.push({
        ...found,
        "@type": ["Person", "prov:Agent"],
        name: `${texts.account} ${accounts.size}`,
        description: texts.accountNote,
      });
    }
    return found;
  };
  /** A state the record starts from: the stored document when it is that very one. */
  const startState = (number: number, sha256: string): Ref => {
    const stored = files.get(FILES.initialDocument);
    if (number === 1 && stored?.sha256 === sha256) return ref(FILES.initialDocument);
    const start = ref(`#pocetak-${number}`);
    named.push({
      ...start,
      "@type": ["CreativeWork", "prov:Entity"],
      name: `${texts.start} ${number}`,
      sha256,
    });
    return start;
  };
  const imported = (id: string, sha256: string): Ref => {
    const key = `${id} ${sha256}`;
    let found = imports.get(key);
    if (found === undefined) {
      found = ref(`#uvoz-${imports.size + 1}`);
      imports.set(key, found);
      named.push({
        ...found,
        "@type": ["CreativeWork", "prov:Entity"],
        name: `${texts.importSource} ${imports.size}`,
        sha256,
      });
    }
    return found;
  };
  const activity = (
    id: string,
    name: string,
    agent: Ref,
    used: readonly Ref[],
    result: readonly Ref[],
    times: { readonly from?: string; readonly to: string },
  ): Ref => {
    named.push({
      "@id": id,
      "@type": ["CreateAction", "prov:Activity"],
      name,
      agent,
      object: used,
      result,
      endTime: times.to,
      "prov:wasAssociatedWith": agent,
      "prov:used": used,
      "prov:endedAtTime": times.to,
      ...(times.from === undefined
        ? {}
        : { startTime: times.from, "prov:startedAtTime": times.from }),
    });
    activities.push(ref(id));
    return ref(id);
  };
  const generated = (by: Ref, agent: Ref, at: string, from: readonly Ref[]) => ({
    "prov:wasGeneratedBy": by,
    "prov:wasAttributedTo": agent,
    "prov:generatedAtTime": at,
    "prov:wasDerivedFrom": from,
  });

  const server = ref("#posluzitelj");
  named.push({
    ...server,
    "@type": ["SoftwareApplication", "prov:SoftwareAgent"],
    name: texts.server,
  });

  let state: { readonly at: Ref; readonly sha256: string } | null = null;
  for (const [index, { segment }] of input.segments.entries()) {
    const number = index + 1;
    const receipt = input.receipts[index]!;
    const agent = account(receipt.principalId);
    const before: Ref =
      state !== null && state.sha256 === segment.initialDocumentHash
        ? state.at
        : startState(number, segment.initialDocumentHash);
    const sources = new Map<string, Ref>([[before["@id"], before]]);
    for (const event of segment.events) {
      if (event.source !== "import") continue;
      const source = imported(event.importId, event.importManifestSha256);
      sources.set(source["@id"], source);
    }
    const used = [...sources.values()];
    const after = ref(`#stanje-${number}`);
    const record = ref(segmentFileName(index));
    const to = segment.observedEndedAt;
    const change = activity(
      `#izmjena-${number}`,
      `${texts.change} ${number}`,
      agent,
      used,
      [after, record],
      { from: segment.observedStartedAt, to },
    );
    named.push({
      ...after,
      "@type": ["CreativeWork", "prov:Entity"],
      name: `${texts.state} ${number}`,
      sha256: segment.finalDocumentHash,
      ...generated(change, agent, to, used),
    });
    Object.assign(files.get(record["@id"]) ?? {}, generated(change, agent, to, used));
    state = { at: after, sha256: segment.finalDocumentHash };

    const { acceptedAt } = receipt;
    const signed = ref(receiptFileName(index));
    const acceptance = activity(
      `#primitak-${number}`,
      `${texts.receipt} ${number}`,
      server,
      [record],
      [signed],
      { to: acceptedAt },
    );
    Object.assign(
      files.get(signed["@id"]) ?? {},
      generated(acceptance, server, acceptedAt, [record]),
    );
  }

  const graph: Node[] = [
    {
      "@id": FILES.crate,
      "@type": "CreativeWork",
      conformsTo: ref(CRATE),
      about: ref("./"),
    },
    {
      "@id": "./",
      "@type": "Dataset",
      name: texts.name,
      description: texts.description,
      license: texts.license,
      // The minute of the last receipt: what the record reaches, not when it was downloaded.
      datePublished: last.acceptedAt,
      hasPart: [...files.keys(), FILES.manifest].map(ref),
      mentions: activities,
    },
    {
      "@id": FILES.manifest,
      "@type": "File",
      name: FILES.manifest,
      encodingFormat: "application/json",
    },
    ...files.values(),
    ...named,
  ];
  return Buffer.from(
    canonicalizeJcs({ "@context": CONTEXT, "@graph": graph } as unknown as JcsJsonValue),
  );
}

const WORDS: ReadonlySet<string> = new Set(["name", "description", "license"]);

/** The JCS of the crate without its words, so two crates of one record compare in any language. */
function relations(crate: unknown): string | null {
  if (typeof crate !== "object" || crate === null) return null;
  const { "@graph": graph, ...rest } = crate as Record<string, unknown>;
  if (!Array.isArray(graph)) return null;
  const nodes = graph.map((node: unknown) =>
    typeof node === "object" && node !== null && !Array.isArray(node)
      ? Object.fromEntries(Object.entries(node).filter(([key]) => !WORDS.has(key)))
      : null,
  );
  return canonicalizeJcs({ ...rest, "@graph": nodes } as unknown as JcsJsonValue);
}

const NO_WORDS: ProvenanceCrateTexts = {
  name: "",
  description: "",
  license: "",
  account: "",
  accountNote: "",
  server: "",
  state: "",
  start: "",
  change: "",
  receipt: "",
  importSource: "",
};

/** True when `crate` states exactly the relations of `input`, no fewer and no more. */
export function isProvenanceCrateOf(crate: unknown, input: ProvenanceCrateInput): boolean {
  const expected = provenanceCrate(input, NO_WORDS);
  if (expected === null) return false;
  return relations(crate) === relations(JSON.parse(Buffer.from(expected).toString("utf8")));
}
