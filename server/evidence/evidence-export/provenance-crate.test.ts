// TEH-245 acceptance: every derived entity of the crate has a source, an
// activity, an agent and a time, and no relation is made up. That the package
// loads in a standard RO-Crate validator is checked by hand (README.md).
// Invented data only.
import { createHash } from "node:crypto";

import { describe, expect, it } from "vitest";

import { NOTICE, signedRecord } from "../../../test-support/evidence-export/index.ts";
import { messagesEn, messagesHr } from "../../../locales/index.ts";
import { canonicalizeJcs } from "../../domain/index.ts";

import { buildEvidenceExport } from "./build.ts";
import {
  EVIDENCE_EXPORT_FILES as FILES,
  MAX_EVIDENCE_EXPORT_FILE_BYTES as MAX,
  MAX_EVIDENCE_EXPORT_SEGMENTS,
  receiptFileName,
  segmentFileName,
} from "./format.ts";
import {
  isProvenanceCrateOf,
  provenanceCrate,
  type ProvenanceCrateInput,
} from "./provenance-crate.ts";
import { verifyEvidenceExport } from "./verify.ts";

type Ref = { "@id": string };
type Node = Ref & { "@type": string | string[] } & Record<string, unknown>;

const hash = (text: string) => createHash("sha256").update(text).digest("hex");
const at = (minute: number) => new Date(Date.UTC(2026, 11, 9, 9, minute)).toISOString();
const ACCOUNT = "2a7e9c41-8b5d-4f36-a1c2-3d4e5f6a7b8c";
const IMPORT = {
  source: "import",
  importId: "00000000-0000-4000-8000-0000000a0001",
  importManifestSha256: hash("uvoz"),
};

/** One invented segment from state `from` to state `to`, and its receipt and files. */
function record(
  steps: readonly { from: string; to: string; events?: object[]; account?: string }[],
): ProvenanceCrateInput {
  const file = (name: string) => ({ name, sha256: hash(name), bytes: 10 });
  return {
    segments: steps.map(({ from, to, events }, i) => ({
      segment: {
        initialDocumentHash: hash(from),
        finalDocumentHash: hash(to),
        observedStartedAt: at(i * 3),
        observedEndedAt: at(i * 3 + 1),
        events: events ?? [{ source: "keyboard" }],
      },
    })) as unknown as ProvenanceCrateInput["segments"],
    receipts: steps.map(({ account }, i) => ({
      principalId: account ?? ACCOUNT,
      acceptedAt: at(i * 3 + 2),
    })),
    files: steps.flatMap((_, i) => [file(segmentFileName(i)), file(receiptFileName(i))]),
  };
}

function graphOf(bytes: Uint8Array | null | undefined): Map<string, Node> {
  const crate = JSON.parse(Buffer.from(bytes!).toString("utf8")) as { "@graph": Node[] };
  const nodes = new Map(crate["@graph"].map((node) => [node["@id"], node]));
  expect(nodes.size).toBe(crate["@graph"].length);
  return nodes;
}
const graph = (input: ProvenanceCrateInput) => graphOf(provenanceCrate(input, NOTICE.crate));
const is = (node: Node | undefined, type: string) => [node?.["@type"]].flat().includes(type);

/** The criterion of the card, on any crate. */
function complete(nodes: ReadonlyMap<string, Node>): number {
  const walk = (value: unknown, top: boolean): void => {
    if (Array.isArray(value)) value.forEach((one) => walk(one, false));
    else if (typeof value === "object" && value !== null) {
      const id = (value as Partial<Ref>)["@id"];
      if (!top && id !== undefined && !id.startsWith("https://")) expect(nodes.has(id)).toBe(true);
      Object.values(value).forEach((one) => walk(one, false));
    }
  };
  let derived = 0;
  for (const node of nodes.values()) {
    walk(node, true);
    if (node["prov:wasDerivedFrom"] === undefined) continue;
    derived += 1;
    const sources = node["prov:wasDerivedFrom"] as Ref[];
    expect(sources.length).toBeGreaterThan(0);
    for (const source of sources) expect(is(nodes.get(source["@id"]), "prov:Entity")).toBe(true);
    const activity = nodes.get((node["prov:wasGeneratedBy"] as Ref)["@id"])!;
    expect(is(activity, "prov:Activity")).toBe(true);
    // The entity and its activity say the same: the sources, the agent and the time.
    expect(activity["prov:used"]).toEqual(sources);
    expect(activity["result"]).toContainEqual({ "@id": node["@id"] });
    expect(activity["prov:wasAssociatedWith"]).toEqual(node["prov:wasAttributedTo"]);
    expect(activity["prov:endedAtTime"]).toBe(node["prov:generatedAtTime"]);
    expect(node["prov:generatedAtTime"]).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:00\.000Z$/u);
    const agent = nodes.get((node["prov:wasAttributedTo"] as Ref)["@id"]);
    expect(is(agent, "prov:Agent") || is(agent, "prov:SoftwareAgent")).toBe(true);
  }
  return derived;
}

describe("provenanceCrate", () => {
  it("gives every derived entity its source, activity, agent and time", () => {
    const nodes = graph(
      record([
        { from: "a", to: "b" },
        { from: "b", to: "c" },
      ]),
    );
    // Two states, two segments and two receipts.
    expect(complete(nodes)).toBe(6);
    expect(nodes.get("#stanje-2")).toMatchObject({
      sha256: hash("c"),
      "prov:wasDerivedFrom": [{ "@id": "#stanje-1" }],
    });
    expect(nodes.get("#pocetak-1")?.["prov:wasDerivedFrom"]).toBeUndefined();
    expect(nodes.get("./")).toMatchObject({ datePublished: at(5) });
  });

  it("does not link a state across a break: the change starts from a state of its own", () => {
    const nodes = graph(
      record([
        { from: "a", to: "b" },
        { from: "elsewhere", to: "c" },
      ]),
    );
    complete(nodes);
    expect(nodes.get("#stanje-2")?.["prov:wasDerivedFrom"]).toEqual([{ "@id": "#pocetak-2" }]);
    expect(nodes.get("#pocetak-2")).toMatchObject({ sha256: hash("elsewhere") });
  });

  it("names an import once as a source, and says nothing of where it came from", () => {
    const nodes = graph(
      record([
        { from: "a", to: "b", events: [IMPORT, IMPORT] },
        { from: "b", to: "c", events: [{ source: "paste" }, IMPORT] },
      ]),
    );
    complete(nodes);
    expect(nodes.get("#stanje-2")?.["prov:wasDerivedFrom"]).toEqual([
      { "@id": "#stanje-1" },
      { "@id": "#uvoz-1" },
    ]);
    expect([...nodes.keys()].filter((id) => id.startsWith("#uvoz-"))).toEqual(["#uvoz-1"]);
    expect(nodes.get("#uvoz-1")).toEqual({
      "@id": "#uvoz-1",
      "@type": ["CreativeWork", "prov:Entity"],
      name: "crate-importSource 1",
      sha256: IMPORT.importManifestSha256,
    });
  });

  it("takes the stored starting document only when it is that very state", () => {
    const one = record([{ from: "a", to: "b" }]);
    const withDocument = (text: string) => ({
      ...one,
      files: [...one.files, { name: FILES.initialDocument, sha256: hash(text), bytes: 1 }],
    });
    const from = (text: string) =>
      graph(withDocument(text)).get("#stanje-1")?.["prov:wasDerivedFrom"];
    expect(from("a")).toEqual([{ "@id": FILES.initialDocument }]);
    expect(from("other")).toEqual([{ "@id": "#pocetak-1" }]);
  });

  it("tells two accounts apart without printing either", () => {
    const other = "00000000-0000-4000-8000-0000000b0002";
    const input = record([
      { from: "a", to: "b" },
      { from: "b", to: "c", account: other },
    ]);
    const nodes = graph(input);
    expect(nodes.get("#stanje-2")?.["prov:wasAttributedTo"]).toEqual({ "@id": "#racun-2" });
    const text = Buffer.from(provenanceCrate(input, NOTICE.crate)!).toString("utf8");
    expect(text).not.toContain(ACCOUNT);
    expect(text).not.toContain(other);
  });

  it("is absent for an empty record and fits its bound for the longest one", () => {
    expect(provenanceCrate(record([]), NOTICE.crate)).toBeNull();
    const long = Array.from({ length: 200 }, (_, i) => ({ from: `${i}`, to: `${i + 1}` }));
    for (const { evidenceExport } of [messagesHr, messagesEn]) {
      const bytes = provenanceCrate(record(long), evidenceExport.crate)!.byteLength;
      expect((bytes / long.length) * MAX_EVIDENCE_EXPORT_SEGMENTS).toBeLessThan(MAX.crate);
    }
  });
});

describe("the crate in the export", () => {
  async function exported() {
    const signed = await signedRecord();
    const result = await buildEvidenceExport({
      documentId: signed.documentId,
      evidencePackageId: signed.evidencePackageId,
      segments: signed.segments,
      receipts: signed.receipts,
      keys: signed.keys,
      notes: [],
      disputes: [],
      gradeMarks: [],
      initialDocument: null,
      submissions: [],
      notice: NOTICE,
    });
    if (result.status !== "built") throw new Error(result.reason);
    return new Map(result.files.map((file) => [file.name, file.data]));
  }

  it("is complete for a signed record and lists every file of it", async () => {
    const files = await exported();
    const nodes = graphOf(files.get(FILES.crate));
    expect(complete(nodes)).toBeGreaterThan(0);
    const parts = (nodes.get("./")!["hasPart"] as Ref[]).map((part) => part["@id"]);
    expect(parts.toSorted()).toEqual([...files.keys()].filter((f) => f !== FILES.crate).toSorted());
  });

  it("is refused when it states a relation the record does not have", async () => {
    const files = await exported();
    const change = async (edit: (nodes: Node[]) => void) => {
      const crate = JSON.parse(Buffer.from(files.get(FILES.crate)!).toString("utf8")) as {
        "@graph": Node[];
      };
      edit(crate["@graph"]);
      const bytes = Buffer.from(canonicalizeJcs(crate as never));
      const manifest = JSON.parse(Buffer.from(files.get(FILES.manifest)!).toString("utf8")) as {
        files: { name: string; sha256: string; bytes: number }[];
      };
      const line = manifest.files.find((file) => file.name === FILES.crate)!;
      line.sha256 = createHash("sha256").update(bytes).digest("hex");
      line.bytes = bytes.byteLength;
      return verifyEvidenceExport(
        new Map([
          ...files,
          [FILES.crate, bytes],
          [FILES.manifest, Buffer.from(canonicalizeJcs(manifest as never))],
        ]),
      );
    };
    const state = (nodes: Node[]) => nodes.find((node) => node["@id"] === "#stanje-1")!;
    expect(await change(() => undefined)).toMatchObject({ ok: true });
    const malformed = { ok: false, problem: "crate_malformed" };
    expect(
      await change((nodes) => (state(nodes)["prov:wasDerivedFrom"] = [{ "@id": "#stanje-2" }])),
    ).toMatchObject(malformed);
    expect(await change((nodes) => (state(nodes)["prov:generatedAtTime"] = at(0)))).toMatchObject(
      malformed,
    );
    expect(await change((nodes) => nodes.pop())).toMatchObject(malformed);
  });

  it("compares relations in any language, and never a crate of an empty record", () => {
    const input = record([{ from: "a", to: "b" }]);
    for (const { evidenceExport } of [messagesHr, messagesEn]) {
      const crate = JSON.parse(
        Buffer.from(provenanceCrate(input, evidenceExport.crate)!).toString("utf8"),
      ) as unknown;
      expect(isProvenanceCrateOf(crate, input)).toBe(true);
      expect(isProvenanceCrateOf(crate, record([]))).toBe(false);
    }
    for (const crate of [null, 1, [], {}, { "@graph": [null] }])
      expect(isProvenanceCrateOf(crate, input)).toBe(false);
  });
});
