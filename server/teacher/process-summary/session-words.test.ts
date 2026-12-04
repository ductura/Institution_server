// PRIKAZ-RADA-SRV-RIJECI-SESIJE (D-317): words added and deleted per session,
// replayed from revision 0. Every id and text is made up.
import { describe, expect, it } from "vitest";

import { buildV2Work } from "../../../test-support/v2-work/index.ts";
import { buildV4ReviewWork, buildV4Work } from "../../../test-support/v4-work/index.ts";
import {
  canonicalizeJcs,
  type EvidenceSegment,
  type JcsJsonValue,
  REVISION_ZERO_JCS,
  REVISION_ZERO_V2_JCS,
  sha256WebCrypto,
} from "../../domain/index.ts";
import {
  createEditStepsV1OnV2Replayer,
  createEditStepsV1Replayer,
} from "../../external/storage/index.ts";

import {
  countSessionWords,
  type SessionWordsBudget,
  wordChange,
  wordsOf,
} from "./session-words.ts";

const MINUTE = "2026-11-20T10:00:00.000Z";
const AT = (minute: number) => new Date(Date.parse(MINUTE) + minute * 60_000).toISOString();

/** The invented work, each segment moved to its own minute so sessions can split it. */
async function work(options: Parameters<typeof buildV2Work>[0] = {}) {
  const built = await buildV2Work(options);
  return built.segments.map((payload, index) => {
    const segment = JSON.parse(payload) as EvidenceSegment;
    return { ...segment, observedStartedAt: AT(index * 60), observedEndedAt: AT(index * 60) };
  });
}

const EACH_ITS_OWN = [0, 1, 2].map((index) => ({ from: AT(index * 60), to: AT(index * 60) }));

type Replace = { from: number; to: number; text?: string };

/** One event replacing `from..to` with `text`; a removed range carries its hash. */
async function documentWith(...changes: Replace[]) {
  const replayer = createEditStepsV1OnV2Replayer();
  let document = replayer.load(JSON.parse(REVISION_ZERO_V2_JCS) as JcsJsonValue);
  const documents = [document];
  for (const { from, to, text } of changes) {
    const removed =
      to > from
        ? {
            removedSha256: await sha256WebCrypto(
              canonicalizeJcs(document.doc.slice(from, to).toJSON() as JcsJsonValue),
            ),
          }
        : {};
    const slice = text === undefined ? {} : { slice: { content: [{ type: "text", text }] } };
    const step = { stepType: "replace", from, to, ...slice, ...removed };
    document = replayer.apply(document, { sequence: 1, source: "editor", steps: [step] } as never);
    documents.push(document);
  }
  return documents;
}

describe("wordsOf", () => {
  it("keeps an apostrophe or a hyphen between letters inside one word", () => {
    expect(wordsOf("Izmišljena e-pošta, tzv.-ne don't 3,5 — ćšđ")).toStrictEqual([
      "Izmišljena",
      "e-pošta",
      "tzv",
      "ne",
      "don't",
      "3",
      "5",
      "ćšđ",
    ]);
  });

  it("finds no word in punctuation and spaces", () => {
    expect(wordsOf(" -- ' . ")).toStrictEqual([]);
  });
});

describe("wordChange", () => {
  it("counts typed words as added and removed ones as deleted", async () => {
    const [empty, typed, removed] = await documentWith(
      { from: 1, to: 1, text: "Lorem ipsum dolor" },
      // "ipsum " is at 7..13 of the paragraph's text, which starts at 1.
      { from: 7, to: 13 },
    );
    expect(wordChange(empty, typed)).toStrictEqual({ added: 3, deleted: 0 });
    expect(wordChange(typed, removed)).toStrictEqual({ added: 0, deleted: 1 });
  });

  it("counts a word edited inside as one deleted and one added", async () => {
    const [, typed, edited] = await documentWith(
      { from: 1, to: 1, text: "Lorem dolor" },
      { from: 10, to: 11, text: "a" },
    );
    expect(wordChange(typed, edited)).toStrictEqual({ added: 1, deleted: 1 });
  });

  it("counts nothing for a document that did not change", async () => {
    const [, typed] = await documentWith({ from: 1, to: 1, text: "Lorem ipsum" });
    expect(wordChange(typed, typed)).toStrictEqual({ added: 0, deleted: 0 });
  });
});

describe("countSessionWords", () => {
  it("counts every session of a work replayed from revision 0", async () => {
    // "Prvi izmisljeni " | "odlomak " | "lorem.": two words, then one, then one.
    expect(await countSessionWords(await work(), EACH_ITS_OWN)).toStrictEqual([
      { ...EACH_ITS_OWN[0], wordsAdded: 2, wordsDeleted: 0 },
      { ...EACH_ITS_OWN[1], wordsAdded: 1, wordsDeleted: 0 },
      { ...EACH_ITS_OWN[2], wordsAdded: 1, wordsDeleted: 0 },
    ]);
  });

  it("sums the segments of one session", async () => {
    const session = { from: AT(0), to: AT(120) };
    expect(await countSessionWords(await work(), [session])).toStrictEqual([
      { ...session, wordsAdded: 4, wordsDeleted: 0 },
    ]);
  });

  it("counts a word finished across two changes once, as the word it became", async () => {
    const session = { from: AT(0), to: AT(60) };
    const segments = await work({ texts: ["Lor", "em ipsum"] });
    // "Lor" is added, then replaced by "Lorem" (one deleted, one added) and "ipsum".
    expect(await countSessionWords(segments, [session])).toStrictEqual([
      { ...session, wordsAdded: 3, wordsDeleted: 1 },
    ]);
  });

  it("gives no counts when the work does not start at a revision 0 the server writes", async () => {
    const segments = await work({ startAfter: "Izmišljeni početak " });
    expect(await countSessionWords(segments, EACH_ITS_OWN)).toStrictEqual(EACH_ITS_OWN);
  });

  it("stops at a segment whose replay does not end at the hash it records", async () => {
    const segments = await work();
    segments[1] = { ...segments[1]!, finalDocumentHash: "e".repeat(64) };
    expect(await countSessionWords(segments, EACH_ITS_OWN)).toStrictEqual([
      { ...EACH_ITS_OWN[0], wordsAdded: 2, wordsDeleted: 0 },
      EACH_ITS_OWN[1],
      EACH_ITS_OWN[2],
    ]);
  });

  it("stops at a segment of another step format", async () => {
    const segments = await work({
      formats: ["ductus-edit-steps-v1", "ductus-edit-steps-v3", "ductus-edit-steps-v1"],
    });
    expect(await countSessionWords(segments, EACH_ITS_OWN)).toStrictEqual([
      { ...EACH_ITS_OWN[0], wordsAdded: 2, wordsDeleted: 0 },
      EACH_ITS_OWN[1],
      EACH_ITS_OWN[2],
    ]);
  });

  it("leaves out the sessions it does not reach within the time bound", async () => {
    const readings = [0, 0, 10, 10];
    const budget: SessionWordsBudget = { limitMs: 5, now: () => readings.shift() ?? 10 };
    expect(await countSessionWords(await work(), EACH_ITS_OWN, budget)).toStrictEqual([
      { ...EACH_ITS_OWN[0], wordsAdded: 2, wordsDeleted: 0 },
      EACH_ITS_OWN[1],
      EACH_ITS_OWN[2],
    ]);
  });

  it("gives a session without segments only its span", async () => {
    const empty = { from: AT(500), to: AT(500) };
    expect(await countSessionWords(await work(), [...EACH_ITS_OWN, empty])).toContainEqual(empty);
  });
});

describe("other document versions", () => {
  it("reads the words of a document of the first version, a bare node", () => {
    const replayer = createEditStepsV1Replayer();
    const empty = replayer.load(JSON.parse(REVISION_ZERO_JCS) as JcsJsonValue);
    const typed = replayer.apply(empty, {
      sequence: 1,
      source: "editor",
      steps: [
        {
          stepType: "replace",
          from: 1,
          to: 1,
          slice: { content: [{ type: "text", text: "Lorem ipsum" }] },
        },
      ],
    } as never);
    expect(wordChange(empty, typed)).toStrictEqual({ added: 2, deleted: 0 });
  });

  it("counts a work of document v4 replayed from its revision 0", async () => {
    const segments = (await buildV4Work()).segments.map(
      (payload) => JSON.parse(payload) as EvidenceSegment,
    );
    const session = { from: "2026-11-30T10:00:00.000Z", to: "2026-11-30T10:00:00.000Z" };
    // "Izmisljeni " | "odlomak " | "v4.": three words.
    expect(await countSessionWords(segments, [session])).toStrictEqual([
      { ...session, wordsAdded: 3, wordsDeleted: 0 },
    ]);
  });

  it("counts the words of several blocks of document v4: a table and code", async () => {
    const built = buildV4ReviewWork("dokument-izmisljeni-v4-pregled");
    const segments = (await built).segments.map(
      (payload) => JSON.parse(payload) as EvidenceSegment,
    );
    const session = { from: segments[0]!.observedStartedAt, to: segments.at(-1)!.observedEndedAt };
    // " Predano." three times and " SAMO_NACRT" (two words) four times: 11; the code
    // "def rezultat(): return 12" and its "# Izmjena": 5; the table's cells "Grad Broj
    // Izmišljeni grad 12": 5; its cell edited from 12 to 13: one added, one deleted.
    expect(await countSessionWords(segments, [session])).toStrictEqual([
      { ...session, wordsAdded: 22, wordsDeleted: 1 },
    ]);
  });
});
