import { expect, it } from "vitest";

import {
  newNodeId,
  revisionZeroDocumentV4,
  revisionZeroDocumentV5,
  REVISION_ZERO_NODE_ID,
  type RichDocument,
  type EvidenceStepV2,
} from "../domain/index.ts";
import { createEditStepsV4Replayer, createEditStepsV5Replayer } from "../external/storage/index.ts";

import { ordinaryImportContentSha256 } from "./ordinary-import.ts";

// M8 v1 golden values from prepareDocxImport(fakeDocx(...)) with seededUuid("ordinary-import").
// Each string is a separate DOCX paragraph. Keep this independent of the projection under test.
const previewNodeIds = [
  "0bb254d3-7e99-4230-94ca-12701dd25b7c",
  "ddee616c-b7b9-484a-93bb-90be6bf09d8b",
];
const artifact = {
  previewNodeIds,
  contentSha256: "f8c8d606f4b22eed4d2473182b9510fa007e3020aac78a0d2a0d8fa802bd2d44",
};

// All steps of one event produced by insertImported in the local browser on a v4 work.
const captured = [
  {
    from: 26,
    slice: {
      content: [
        {
          attrs: { nodeId: "00000000-0000-4000-8000-000000000000", variantGroup: null },
          type: "paragraph",
        },
        {
          attrs: { nodeId: null, variantGroup: null },
          content: [{ text: "Ovo je izmišljeni ulomak o sintetičkom istraživanju.", type: "text" }],
          type: "paragraph",
        },
        {
          attrs: { nodeId: null, variantGroup: null },
          content: [
            { text: "Drugi odlomak, također izmišljen, bez stvarnih podataka.", type: "text" },
          ],
          type: "paragraph",
        },
      ],
      openEnd: 1,
      openStart: 1,
    },
    stepType: "replace",
    to: 26,
  },
  { attr: "nodeId", pos: 27, stepType: "attr", value: "555b9951-f7dd-4ef3-9b94-48a8bc9cc906" },
  { attr: "nodeId", pos: 81, stepType: "attr", value: "9df64c8a-46a4-4207-ade9-ecd78facefc4" },
] satisfies EvidenceStepV2[];
const first = "Ovo je izmišljeni ulomak o sintetičkom istraživanju.";
const second = "Drugi odlomak, također izmišljen, bez stvarnih podataka.";
const base = revisionZeroDocumentV4();
base.nodes = [
  {
    type: "paragraph",
    id: REVISION_ZERO_NODE_ID,
    children: [{ type: "text", text: "Tekst prije ovog dodatka.", marks: [] }],
  },
];

function replay(before: RichDocument, steps: EvidenceStepV2[]) {
  const driver =
    before.schemaVersion === 4 ? createEditStepsV4Replayer() : createEditStepsV5Replayer();
  const after = driver.apply(driver.load(before), {
    source: "unattributed",
    sequence: 1,
    steps,
    beforeDocumentHash: "0".repeat(64),
    afterDocumentHash: "0".repeat(64),
  });
  return driver.toCanonical(after);
}

it("matches every inserted paragraph in reader order with the preview's IDs, not the editor's", () => {
  expect(replay(base, captured)).toMatchObject({
    nodes: [base.nodes[0], { children: [{ text: first }] }, { children: [{ text: second }] }],
  });
  const match = { ...artifact, before: base, steps: captured };
  expect(ordinaryImportContentSha256(match)).toBe(artifact.contentSha256);
  expect(
    ordinaryImportContentSha256({ ...match, previewNodeIds: artifact.previewNodeIds.toReversed() }),
  ).toBeNull();
  expect(ordinaryImportContentSha256({ ...match, contentSha256: "0".repeat(64) })).toBeNull();
  for (const other of [
    // First paragraph only.
    {
      previewNodeIds: previewNodeIds.slice(0, 1),
      contentSha256: "cd46cb897992778f16901752119629fa4756b5576bf2face58ebaed9a37decd6",
    },
    // Reverse order.
    { contentSha256: "cd6b5f3331a99002e7e2959595d4e9ae9fe6e1df24015ecffcc73087b2f6299c" },
    // An empty paragraph between the two was filtered out by the web preview.
    {
      previewNodeIds: [...previewNodeIds, "cbd80f07-8f0a-4c30-b61f-29eea3910796"],
      contentSha256: "4f50a54fe3e081b264206533478eff7a6a850dc96878be50c9c22f16aa4e784d",
    },
  ]) {
    expect(ordinaryImportContentSha256({ ...match, ...other })).toBeNull();
  }
});

it("rejects partial, mixed or misplaced edits even when all expected words appear", () => {
  const [insert, a, b] = captured;
  const changed = (find: string, replace: string) =>
    JSON.parse(JSON.stringify(captured).replace(find, replace)) as EvidenceStepV2[];
  for (const steps of [
    [],
    [insert],
    [insert, b, a],
    [insert, a, a],
    [insert, a, b, insert],
    changed('"pos":81', '"pos":80'),
    changed('"openEnd":1', '"openEnd":0'),
    changed('"from":26', '"from":25'),
    changed(first, first + " "),
    changed(second, second.replace("Drugi", "Treći")),
    changed('"text":"Ovo', '"marks":[{"type":"imported"}],"text":"Ovo'),
    changed('"text":"Ovo', '"text":"Dodatak","type":"text"},{"text":"Ovo'),
    changed('"variantGroup":null', '"variantGroup":"x"'),
  ])
    expect(ordinaryImportContentSha256({ ...artifact, before: base, steps })).toBeNull();
  expect(
    ordinaryImportContentSha256({ ...artifact, before: revisionZeroDocumentV4(), steps: captured }),
  ).toBeNull();
});

it.each([4, 5])(
  "accepts only the exact empty-block removal and node assignment on a fresh v%i sheet",
  (version) => {
    const before = version === 4 ? revisionZeroDocumentV4() : revisionZeroDocumentV5();
    const artifact = {
      previewNodeIds: previewNodeIds.slice(0, 1),
      contentSha256: "160c356932a2323e0b17fbc9b7ece0e50cc6617b5480a5020c53f622eac1f4ce",
    };
    const attrs = {
      nodeId: null,
      variantGroup: null,
      ...(version === 5 ? { align: null, indent: null } : {}),
    };
    const removedSha256 =
      version === 4
        ? "4816c30b2bd2632cb50bc18cb0661dcb951358533a0be388d250479efab2d990"
        : "02d601f6057d3d925e9be17f31b3ad5a5662d8c810e920a51f0775be2f29cce6";
    const insert = {
      from: 0,
      to: 0,
      stepType: "replace",
      slice: {
        content: [{ type: "paragraph", attrs, content: [{ text: "Žaba.", type: "text" }] }],
      },
    };
    const remove = { from: 7, to: 9, stepType: "replace", removedSha256 };
    const assign = {
      attr: "nodeId",
      pos: 0,
      stepType: "attr",
      value: "56255150-bdfa-4980-bff0-eb0d9c96eb24",
    };
    const steps = [insert, remove, assign];
    expect(replay(before, steps)).toMatchObject({
      nodes: [{ id: assign.value, children: [{ text: "Žaba." }] }],
    });
    expect(ordinaryImportContentSha256({ ...artifact, before, steps })).toBe(
      artifact.contentSha256,
    );
    for (const invalid of [
      [insert, assign],
      [insert, { ...remove, from: 6 }, assign],
      [insert, { ...remove, removedSha256: "0".repeat(64) }, assign],
      [insert, remove, { ...assign, value: REVISION_ZERO_NODE_ID }],
    ]) {
      expect(ordinaryImportContentSha256({ ...artifact, before, steps: invalid })).toBeNull();
    }
  },
);

// 21 UTF-16 units (including the surrogate pair) and five block boundaries
// put the append at 26, exactly the position in the captured browser steps.
const title = {
  type: "heading" as const,
  level: 1 as const,
  id: newNodeId(() => "11111111-1111-4111-8111-111111111111"),
  children: [{ type: "text" as const, text: "Naslov", marks: ["bold" as const] }],
};
const intro = {
  type: "paragraph" as const,
  id: newNodeId(() => "22222222-2222-4222-8222-222222222222"),
  children: [{ type: "text" as const, text: "Uvod 📚", marks: ["italic" as const] }],
};
const tail = {
  type: "paragraph" as const,
  id: REVISION_ZERO_NODE_ID,
  children: [
    { type: "text" as const, text: "Dio ", marks: [] },
    { type: "text" as const, text: "dva.", marks: ["bold" as const] },
  ],
};

function stepsV5() {
  const steps = structuredClone(captured);
  for (const block of steps[0]!.slice!.content)
    Object.assign(block.attrs, { align: null, indent: null });
  return steps;
}

it.each([4, 5])("preserves styled text and headings before a plain import in v%i", (version) => {
  const before = version === 4 ? revisionZeroDocumentV4() : revisionZeroDocumentV5();
  before.nodes = [title, intro, tail];
  if (before.schemaVersion === 5) before.nodes[1] = { ...intro, align: "center", indent: 2 };
  const steps = version === 4 ? captured : stepsV5();
  expect(replay(before, steps)).toMatchObject({
    nodes: [
      ...before.nodes,
      { children: [{ text: first, marks: [] }] },
      { children: [{ text: second, marks: [] }] },
    ],
  });
  expect(ordinaryImportContentSha256({ ...artifact, before, steps })).toBe(artifact.contentSha256);
  const misplaced = structuredClone(steps);
  Object.assign(misplaced[0]!, { from: 25, to: 25 });
  expect(ordinaryImportContentSha256({ ...artifact, before, steps: misplaced })).toBeNull();
});

it("refuses unsupported base blocks even at the same append position", () => {
  const before = revisionZeroDocumentV5();
  const steps = stepsV5();
  for (const nodes of [
    [title, intro, { ...tail, align: "left" }],
    [title, intro, { ...tail, indent: 0 }],
    [title, intro, { ...tail, variantGroup: "a" }],
    [title, { ...intro, variantGroup: "a" }, tail],
    [title, intro, { ...tail, type: "heading", level: 2 }],
    [{ ...intro, type: "bulletItem" }, title, tail],
    [title, { ...intro, children: [...intro.children, { type: "inlineFormula", tex: "x" }] }, tail],
    [
      { ...title, children: [] },
      intro,
      { ...tail, children: [...title.children, ...tail.children] },
    ],
    [
      title,
      { ...intro, children: [...intro.children, ...tail.children] },
      { ...tail, children: [] },
    ],
  ] satisfies (typeof before.nodes)[]) {
    before.nodes = nodes;
    expect(ordinaryImportContentSha256({ ...artifact, before, steps })).toBeNull();
  }
});

// prepareDocxImport, same seed as above. The DOCX ends its first paragraph
// with <w:i/><w:b/>. The reader always returns bold before italic.
const styled = {
  previewNodeIds,
  contentSha256: "d657b34294680a2943204ba2e3ff659202eb215cad2bb9f7e979dcef1ddb6400",
};
const styledRuns = [
  { type: "text", text: "A" },
  { type: "text", text: "📚", marks: [{ type: "bold" }] },
  { type: "text", text: " ", marks: [{ type: "italic" }] },
  { type: "text", text: "B", marks: [{ type: "bold" }, { type: "italic" }] },
] satisfies [EvidenceStepV2, ...EvidenceStepV2[]];

function styledSteps(version: number, runs: EvidenceStepV2[] = styledRuns) {
  const steps = version === 4 ? structuredClone(captured) : stepsV5();
  const blocks = steps[0]!.slice!.content;
  Object.assign(blocks[1]!, { content: runs });
  Object.assign(blocks[2]!, { content: [{ type: "text", text: "Kraj." }] });
  // Five UTF-16 units, plus the paragraph boundaries.
  steps[2]!.pos = 34;
  return steps;
}

it.each([4, 5])("matches DOCX text runs with all four canonical styles in v%i", (version) => {
  const before = version === 4 ? revisionZeroDocumentV4() : revisionZeroDocumentV5();
  before.nodes = base.nodes;
  const steps = styledSteps(version);
  expect(replay(before, steps)).toMatchObject({
    nodes: [
      base.nodes[0],
      {
        children: [
          { text: "A", marks: [] },
          { text: "📚", marks: ["bold"] },
          { text: " ", marks: ["italic"] },
          { text: "B", marks: ["bold", "italic"] },
        ],
      },
      { children: [{ text: "Kraj.", marks: [] }] },
    ],
  });
  expect(ordinaryImportContentSha256({ ...styled, before, steps })).toBe(styled.contentSha256);
  steps[2]!.pos = 33;
  expect(ordinaryImportContentSha256({ ...styled, before, steps })).toBeNull();
});

it("rejects noncanonical or changed runs even if their visible text is unchanged", () => {
  const [plain, bold, italic, both] = styledRuns;
  for (const runs of [
    [{ ...plain, marks: [] }, bold, italic, both],
    [plain, { ...bold, marks: [{ type: "bold", attrs: {} }] }, italic, both],
    [plain, { ...bold, marks: [{ type: "imported" }] }, italic, both],
    [plain, bold, italic, { ...both, marks: [{ type: "italic" }, { type: "bold" }] }],
    [plain, bold, italic, { ...both, marks: [{ type: "bold" }, { type: "bold" }] }],
    [plain, bold, italic, { ...both, marks: [{ type: "bold" }] }],
    [plain, bold, { type: "text", text: "" }, italic, both],
    [plain, bold, italic, { ...both, marks: [{ type: "italic" }] }],
  ]) {
    const steps = styledSteps(4, runs);
    expect(ordinaryImportContentSha256({ ...styled, before: base, steps })).toBeNull();
  }
});

it("refuses whitespace-only paragraphs and adjacent equal styles even with matching v2 hashes", () => {
  const [plain, bold, italic, both] = styledRuns;
  for (const { runs, contentSha256 } of [
    {
      runs: [
        { ...plain, text: " " },
        { ...bold, text: "    " },
      ],
      contentSha256: "01349f688b6a0a385daf656ab93fed756859abfde146c11dc46ffd3b198a6e80",
    },
    {
      runs: [plain, bold, italic, { ...both, marks: [{ type: "italic" }] }],
      contentSha256: "6dbe707e3729d22ce8ddafab33e9a5799c212e0957f311f0a19e345dbfd03b3c",
    },
  ]) {
    const steps = styledSteps(4, runs);
    expect(
      ordinaryImportContentSha256({ previewNodeIds, contentSha256, before: base, steps }),
    ).toBeNull();
  }
});

// Browser v4 capture of a synthetic M8 DOCX (level 2). The other hashes
// change only the heading level in the original v2 reader output.
const blockIds = [
  "3748a315-bf42-492d-abfc-246059fd9134",
  "9daa7762-1d9f-4bc1-9b6a-f25b22c3236e",
  "d43ca2bd-5b9d-400f-8549-27725c96b81c",
  "e057a24b-d5d8-48e2-8a93-b3564d19b5d9",
];
const blockHashes = {
  1: "ac8b1888ffaa0b27337a323e552a90fef6e221845686d40c48e478da2f77e9c4",
  2: "301b3ef6c217a1029dcf459976938a655dfb300baddae79c15dd450906b3fe1b",
  3: "b409c79c6d5adc81ee39ed72c7e51f8554d738a8b0e14b6ff342e1fcef96e352",
};

function blockSteps(version: number, level: number) {
  const paragraph =
    version === 4 ? { variantGroup: null } : { variantGroup: null, align: null, indent: null };
  const blocks = [
    { type: "paragraph", attrs: { nodeId: REVISION_ZERO_NODE_ID, ...paragraph } },
    {
      type: "heading",
      attrs: { level, nodeId: null },
      content: [
        { type: "text", text: "Ovo je ", marks: [{ type: "bold" }] },
        { type: "text", text: "izmišljeni ulomak", marks: [{ type: "italic" }] },
        { type: "text", text: " o sintetičkom ", marks: [{ type: "bold" }, { type: "italic" }] },
        { type: "text", text: "istraživanju." },
      ],
    },
    { type: "quote", attrs: { nodeId: null }, content: [{ type: "text", text: "Primjer citata" }] },
    {
      type: "bulletItem",
      attrs: version === 4 ? { nodeId: null } : { nodeId: null, level: null },
      content: [{ type: "text", text: "Točka" }],
    },
    {
      type: "paragraph",
      attrs: { nodeId: null, ...paragraph },
      content: [{ type: "text", text: second }],
    },
  ];
  const assign = (pos: number, value: string) => ({ attr: "nodeId", pos, stepType: "attr", value });
  const steps: EvidenceStepV2[] = [
    { from: 26, to: 26, stepType: "replace", slice: { content: blocks, openEnd: 1, openStart: 1 } },
    assign(27, "bfb2cd75-ace0-49c4-ab87-46fc77e64f0f"),
    assign(81, "139fdb98-38b5-4796-8bd2-a0449f1e5418"),
    assign(97, "3d74d287-86ec-4ea9-b51b-404a5edb049e"),
    assign(104, "d803ca48-1416-4a25-a008-ca8c108d0dd9"),
  ];
  return { steps, blocks };
}

it.each([4, 5])("replays the DOCX heading, quote and bullet in order in v%i", (version) => {
  const before = version === 4 ? revisionZeroDocumentV4() : revisionZeroDocumentV5();
  before.nodes = base.nodes;
  for (const level of [1, 2, 3] as const) {
    const { steps } = blockSteps(version, level);
    expect(replay(before, steps)).toMatchObject({
      nodes: [
        base.nodes[0],
        { type: "heading", level },
        { type: "quote" },
        { type: "bulletItem" },
        { type: "paragraph" },
      ],
    });
    const input = { before, steps, previewNodeIds: blockIds, contentSha256: blockHashes[level] };
    expect(ordinaryImportContentSha256(input)).toBe(blockHashes[level]);
    expect(
      ordinaryImportContentSha256({ ...input, contentSha256: blockHashes[level === 2 ? 1 : 2] }),
    ).toBeNull();
  }
  for (const [index, patch] of [
    [1, { attrs: { nodeId: null, level: 4 } }],
    [1, { attrs: { nodeId: null, level: "2" } }],
    [1, { attrs: { nodeId: null, level: 2, variantGroup: null } }],
    [2, { attrs: { nodeId: null, level: null } }],
    [3, { type: "orderedItem" }],
    [3, { attrs: { nodeId: null, level: 0 } }],
    [3, { attrs: version === 4 ? { nodeId: null, level: null } : { nodeId: null } }],
  ] as const) {
    const { steps, blocks } = blockSteps(version, 2);
    Object.assign(blocks[index]!, patch);
    expect(
      ordinaryImportContentSha256({
        before,
        steps,
        previewNodeIds: blockIds,
        contentSha256: blockHashes[2],
      }),
    ).toBeNull();
  }
});
