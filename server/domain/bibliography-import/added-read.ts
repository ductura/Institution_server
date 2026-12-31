// ED-FAK-04-SRV: an entry of a file read as one of the source types only v5 has, by the table that
// writes them (added-types.ts), so what the export writes the import reads back. Pure: no I/O.
import { THESIS_KINDS, type SourcePerson, type ThesisKind } from "../document/index.ts";
import { ADDED_TYPE_FORMS, type AddedSourceType, type FieldSlot } from "./added-types.ts";
import { isoDateOf, titleKey } from "./text.ts";

type Format = "bibtex" | "ris" | "csl";

/** What the entry holds of its type's own; `finishEntry` checks it with the rest of the record. */
export type AddedEntry = {
  readonly type: AddedSourceType;
  readonly own: Readonly<Record<string, string | readonly SourcePerson[]>>;
  /** A person of the own fields could not be kept whole. */
  readonly lost: boolean;
  /** The year, when the entry gives a full date of the decision or the interview beside it. */
  readonly datedYear?: { readonly year: number | undefined };
};

/** How a format hands over its values; `place` is the field, tag or variable of the slot. */
export type EntryReader = {
  readonly type: string;
  /** The name of our type written beside the type of the format, if there is one. */
  readonly named: string | undefined;
  /** The value at the place, or for a slot without one the line "name: value" of the note. */
  readonly text: (slot: FieldSlot) => string | undefined;
  readonly people: (slot: FieldSlot) => {
    readonly persons: readonly SourcePerson[];
    readonly lost: boolean;
  };
  /** The year given apart from the full date. */
  readonly year: () => number | undefined;
};

/** Other types of a format that say the same as one of ours; the export does not write them. */
const ALSO: Readonly<Record<Format, ReadonlyMap<string, AddedSourceType>>> = {
  bibtex: new Map([
    ["phdthesis", "thesis"],
    ["mastersthesis", "thesis"],
    ["audio", "audiovisual"],
    ["movie", "audiovisual"],
    ["music", "audiovisual"],
    ["video", "audiovisual"],
  ]),
  ris: new Map([
    ["MPCT", "audiovisual"],
    ["SOUND", "audiovisual"],
    ["VIDEO", "audiovisual"],
  ]),
  csl: new Map([
    ["broadcast", "audiovisual"],
    ["motion_picture", "audiovisual"],
    ["song", "audiovisual"],
  ]),
};

const FORMS = Object.entries(ADDED_TYPE_FORMS) as [
  AddedSourceType,
  (typeof ADDED_TYPE_FORMS)[AddedSourceType],
][];

function typeOf(format: Format, { type, named }: EntryReader): AddedSourceType | undefined {
  // Where the type of the format says less than ours, only the name beside it tells which it is.
  const found = FORMS.find(
    ([ours, form]) => form[format] === type && (!form.named.includes(format) || named === ours),
  );
  return found?.[0] ?? ALSO[format].get(type);
}

/**
 * By the start of a word anywhere in the text, first match wins. A postgraduate or a magister's
 * thesis is none of ours, so its words must not fall through to "diplomski" or "završni".
 */
const KIND_WORDS: readonly (readonly [RegExp, ThesisKind | undefined])[] = [
  [/ (?:specijalist|specialist)/u, "specialist"],
  [/ (?:doctoral|doktor|phd)/u, "doctoral"],
  [/ (?:poslijediplomsk|postdiplomsk|postgraduate|post |magist)/u, undefined],
  // An integrated study joins both levels and ends with the thesis of the higher one.
  [/ (?:integriran|integrated)/u, "graduate"],
  [/ (?:undergraduate|bachelor|bsc|bathesis|ba |prijediplomsk|preddiplomsk)/u, "undergraduate"],
  [/ (?:graduate|master|msc|mathesis|ma |diplomsk)/u, "graduate"],
  [/ zavrsn/u, "undergraduate"],
];

/**
 * The kind of a thesis. The type of the entry counts only where the file states no kind; stated
 * words that name none of the four leave the field out, as they do for a book.
 */
function thesisKindOf(stated: string | undefined, type: string): ThesisKind | undefined {
  const known = THESIS_KINDS.find((kind) => kind === stated);
  if (known !== undefined) return known;
  // A dot joins what it abbreviates, so "B. Sc." and "Ph.D." are each one word.
  const words = (text: string) =>
    text
      .slice(0, 200)
      .replace(/\.\s*/gu, "")
      .split(/[^\p{L}\p{M}\p{N}'’]+/u)
      .map(titleKey)
      .filter((word) => word !== "");
  const own = words(stated ?? "");
  const text = ` ${(own.length > 0 ? own : words(type)).join(" ")} `;
  return KIND_WORDS.find(([pattern]) => pattern.test(text))?.[1];
}

/** The entry as one of the added types, or undefined when it is none of them. */
export function readAdded(format: Format, reader: EntryReader): AddedEntry | undefined {
  const type = typeOf(format, reader);
  if (type === undefined) return undefined;
  const own: Record<string, string | readonly SourcePerson[]> = {};
  let lost = false;
  let datedYear: AddedEntry["datedYear"];
  for (const slot of ADDED_TYPE_FORMS[type].slots) {
    if (slot.field === "interviewer") {
      const people = reader.people(slot);
      lost ||= people.lost;
      if (people.persons.length > 0) own[slot.field] = people.persons;
      continue;
    }
    const text = reader.text(slot);
    const dated = slot.field === "decisionDate" || slot.field === "interviewDate";
    const value = dated
      ? isoDateOf(text)
      : slot.field === "thesisKind"
        ? thesisKindOf(text, reader.type)
        : text;
    if (value === undefined) continue;
    own[slot.field] = value;
    // The full date has a field of its own, so it is not also taken for the year of the source.
    if (dated) datedYear = { year: reader.year() };
  }
  return { type, own, lost, ...(datedYear === undefined ? {} : { datedYear }) };
}

/** The lines "name: value" of a note, as the export writes what a format has no place for. */
export function noteLines(notes: readonly string[]): ReadonlyMap<string, string> {
  const lines = new Map<string, string>();
  for (const line of notes) {
    const colon = line.indexOf(": ");
    const name = colon < 0 ? "" : line.slice(0, colon).trim();
    if (name !== "" && !lines.has(name)) lines.set(name, line.slice(colon + 2));
  }
  return lines;
}
