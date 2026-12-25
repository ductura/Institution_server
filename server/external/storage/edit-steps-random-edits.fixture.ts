import { readFileSync } from "node:fs";

import type { Node as PmNode } from "@tiptap/pm/model";
import { Transform } from "@tiptap/pm/transform";

import type { EvidenceEventV3, EvidenceStepReplayerV2, JcsJsonValue } from "../../domain/index.ts";

import {
  createEditStepsV1Replayer,
  EditStepReplayRefusal,
  removedRangeSha256,
} from "./edit-steps-v1-replayer.ts";
import {
  createEditStepsV1OnV2Replayer,
  createEditStepsV2Replayer,
  createEditStepsV3Replayer,
  sourceRecordSha256,
} from "./edit-steps-v2-replayer.ts";
import { editStepJsonV2, editStepJsonV3 } from "./edit-steps-v2-rules.ts";
import { createEditStepsV4Replayer, createEditStepsV5Replayer } from "./edit-steps-v4-replayer.ts";
import { editStepJsonV4 } from "./edit-steps-v4-rules.ts";

/**
 * IP-17 B: random edits of a document of every record version, written as the
 * steps an editor would record. Some of them are meant to be refused. Used by
 * the test that compares replay with and without the kept block texts, and
 * once to record `edit-steps-recorded-works.json` with the code before it.
 * Synthetic only: invented ids and filler text.
 */

type DocumentState = { readonly doc: PmNode; readonly sources?: readonly unknown[] };
/** v1 keeps the bare ProseMirror document, later versions a record around it. */
export type State = PmNode | DocumentState;

const isWrapped = (state: State): state is DocumentState => "doc" in state;
export const documentOf = (state: State): PmNode => (isWrapped(state) ? state.doc : state);
export const withDocument = (state: State, doc: PmNode): State =>
  isWrapped(state) ? { ...state, doc } : doc;

const plain = (step: unknown) => step;
const replayer = (made: unknown) => made as EvidenceStepReplayerV2<State>;

/** Every replayer the server has, with the step form its editor writes. */
export const VERSIONS = {
  v1: { replayer: replayer(createEditStepsV1Replayer()), stepJson: plain },
  v1OnV2: { replayer: replayer(createEditStepsV1OnV2Replayer()), stepJson: plain },
  v2: { replayer: replayer(createEditStepsV2Replayer()), stepJson: editStepJsonV2 },
  v3: { replayer: replayer(createEditStepsV3Replayer()), stepJson: editStepJsonV3 },
  v4: { replayer: replayer(createEditStepsV4Replayer()), stepJson: editStepJsonV4 },
  v5: { replayer: replayer(createEditStepsV5Replayer()), stepJson: editStepJsonV4 },
} as const;
export type Version = keyof typeof VERSIONS;

export const EDIT_KINDS = [
  "insert",
  "insert",
  "delete",
  "split",
  "join",
  "mark",
  "unmark",
  "retype",
  "attribute",
  "dropBlock",
  "copyBlock",
  "copyBlockUpperCase",
  "addBlock",
  "sourceSet",
  "sourceRemove",
  "outside",
  "forged",
] as const;
export type Edit = {
  readonly kind: (typeof EDIT_KINDS)[number];
  readonly a: number;
  readonly b: number;
  readonly text: string;
};

const OTHER_HASH = "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08";
const newId = (n: number) => `dddddddd-0000-4000-8000-${String(n % 1e6).padStart(12, "0")}`;

const MARKS: readonly (readonly [string, Record<string, unknown>?])[] = [
  ["bold"],
  ["italic"],
  ["underline"],
  ["strike"],
  ["sup"],
  ["imported"],
  ["link", { href: "https://example.org/a" }],
];

function change(tr: Transform, edit: Edit): void {
  const { doc } = tr;
  const { nodes, marks } = doc.type.schema;
  const at = edit.a % (doc.content.size + 1);
  const [from, to] = [at, edit.b % (doc.content.size + 1)].sort((x, y) => x - y) as [
    number,
    number,
  ];
  const index = edit.a % doc.childCount;
  let start = 0;
  for (let i = 0; i < index; i++) start += doc.child(i).nodeSize;
  const block = doc.child(index);
  const known = MARKS.filter(([name]) => marks[name]);
  const [markName, markAttrs] = known[edit.b % known.length]!;
  const mark = marks[markName]!.create(markAttrs);
  switch (edit.kind) {
    case "insert":
    case "forged":
      if (edit.kind === "forged") tr.delete(at, Math.min(at + 2, doc.content.size));
      else tr.insert(at, doc.type.schema.text(edit.text, doc.resolve(at).marks()));
      return;
    case "delete":
      tr.delete(from, Math.min(to, from + 12));
      return;
    case "split":
      tr.split(at, 1, [{ type: nodes.paragraph!, attrs: { nodeId: null } }]);
      // One in four stays without an id, as a client in error would leave it.
      if (edit.b % 4 === 0) return;
      tr.doc.forEach((child, pos) => {
        if (child.attrs.nodeId === null) tr.setNodeAttribute(pos, "nodeId", newId(edit.b));
      });
      return;
    case "join":
      tr.join(start);
      return;
    case "mark":
      tr.addMark(from, to, mark);
      return;
    case "unmark":
      tr.removeMark(from, to, mark);
      return;
    case "retype": {
      const type = [nodes.heading, nodes.quote, nodes.bulletItem, nodes.paragraph][edit.b % 4]!;
      const level = type.spec.attrs?.level ? { level: 1 + (edit.b % 2) } : {};
      tr.setBlockType(start + 1, start + 1, type, { nodeId: block.attrs.nodeId, ...level });
      return;
    }
    case "attribute": {
      const attrs: Record<string, unknown> = {};
      for (const [name, values] of Object.entries({
        align: ["center", "right", null],
        indent: [0, 1, 2, null],
        level: [1, 2],
        title: ["Naslov", null],
      }))
        if (name in block.attrs) attrs[name] = values[edit.b % values.length];
      tr.setNodeMarkup(start, null, { ...block.attrs, ...attrs });
      return;
    }
    case "dropBlock":
      tr.delete(start, start + block.nodeSize);
      return;
    case "copyBlock":
      tr.insert(doc.content.size, block);
      return;
    case "copyBlockUpperCase": {
      const nodeId = String(block.attrs.nodeId).toUpperCase();
      tr.insert(0, block.type.create({ ...block.attrs, nodeId }, block.content));
      return;
    }
    case "addBlock":
      tr.insert(
        start,
        nodes.paragraph!.create(
          { nodeId: newId(edit.b) },
          edit.text ? doc.type.schema.text(edit.text) : null,
        ),
      );
      return;
  }
}

function sourceStep(state: State, edit: Edit): unknown {
  const sources = (isWrapped(state) ? (state.sources ?? []) : []) as {
    id: string;
    year?: unknown;
  }[];
  const old = sources[edit.a % (sources.length + 1)];
  const removedSha256 = old && sourceRecordSha256(old as never);
  if (edit.kind === "sourceRemove")
    return { stepType: "sourceRemove", sourceId: old?.id ?? newId(1), removedSha256 };
  const source = old
    ? { ...old, year: 1990 + (edit.b % 30) }
    : {
        id: newId(edit.b),
        authors: [{ kind: "person", family: "Prezime", given: "Ime" }],
        year: 2020,
        title: "Izvor",
        type: "book",
        place: "Zagreb",
        publisher: "Nakladnik",
      };
  return old ? { stepType: "sourceSet", source, removedSha256 } : { stepType: "sourceSet", source };
}

/** A step as a client sends it: JSON, without undefined fields. */
const asRecorded = (step: unknown) => JSON.parse(JSON.stringify(step)) as unknown;

/** The steps of `edit` on `state`, or `null` where the edit has no meaning there. */
export function stepsOf(version: Version, state: State, edit: Edit): unknown[] | null {
  if (edit.kind === "outside")
    return [{ stepType: "replace", from: 9_000_000, to: 9_000_000, slice: null }];
  if (edit.kind === "sourceSet" || edit.kind === "sourceRemove")
    return [asRecorded(sourceStep(state, edit))];
  const tr = new Transform(documentOf(state));
  try {
    change(tr, edit);
    if (tr.steps.length === 0) return null;
    return tr.steps.map((step, i) => {
      const json = VERSIONS[version].stepJson(step.toJSON()) as Record<string, unknown>;
      const [from, to] = [json.from as number, json.to as number];
      if (json.stepType === "replace" && to > from && json.structure !== true)
        json.removedSha256 =
          edit.kind === "forged" ? OTHER_HASH : removedRangeSha256(tr.docs[i]!, from, to);
      return asRecorded(json);
    });
  } catch (error) {
    // ProseMirror refuses an edit with a range or transform error; a type
    // error is a mistake in this file.
    if (error instanceof TypeError) throw error;
    return null;
  }
}

export const eventOf = (steps: unknown[], afterDocumentHash = OTHER_HASH): EvidenceEventV3 =>
  ({
    sequence: 1,
    source: "editor",
    steps,
    beforeDocumentHash: OTHER_HASH,
    afterDocumentHash,
  }) as unknown as EvidenceEventV3;

/** How a refusal is told apart from another one. */
export function errorOf(error: unknown): string {
  const { name, message } = error as Error;
  return `${name}:${error instanceof EditStepReplayRefusal ? error.code : ""}:${message}`;
}

const P = [1, 2, 3].map((n) => `cccccccc-0000-4000-8000-00000000000${n}`);
const text = (value: string) => ({ type: "text", text: value, marks: [] });

const START_V1 = {
  schemaVersion: 1,
  nodes: [
    { type: "paragraph", id: P[0], children: [text("Prvi 😀 odlomak.")] },
    { type: "heading", id: P[1], level: 2, children: [text("Naslov 😀")] },
    { type: "bulletItem", id: P[2], children: [text("Stavka")] },
  ],
} as unknown as JcsJsonValue;

const SOURCE = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const START_V2 = {
  schemaVersion: 2,
  nodes: [
    {
      type: "paragraph",
      id: P[0],
      children: [text("Prvi "), { type: "citation", sourceId: SOURCE, locator: "str. 12" }],
    },
    { type: "heading", id: P[1], level: 2, children: [text("Naslov 😀")] },
    { type: "quote", id: P[2], children: [text("Navod.")] },
  ],
  sources: [
    {
      id: SOURCE,
      authors: [{ kind: "person", family: "Prezime", given: "Ime" }],
      year: 2020,
      title: "Izvor 1",
      type: "book",
      place: "Zagreb",
      publisher: "Nakladnik",
    },
  ],
} as unknown as JcsJsonValue;

/** Accepted documents of the golden vectors; tests run from the repository root. */
const vectors = (version: 3 | 4 | 5) => {
  const text = readFileSync(`server/domain/document/golden-vectors-v${version}.json`, "utf8");
  const file = JSON.parse(text) as Record<string, { value: JcsJsonValue }[]>;
  return file[`documentsV${version}`]!.map(({ value }) => value);
};

/** Documents a work starts from, by version; from v3 on the golden vectors. */
export const STARTS: Record<Version, readonly JcsJsonValue[]> = {
  v1: [START_V1],
  v1OnV2: [START_V2],
  v2: [START_V2],
  v3: vectors(3),
  v4: vectors(4),
  v5: vectors(5),
};
