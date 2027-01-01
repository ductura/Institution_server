// ED-POB-47-SRV: the title and the counter of a box (v5 §2.35). The export and its cross
// references count with the same function, so a reference never names another number.
import type { BoxKind, BoxNumbering } from "../../domain/index.ts";
import type { ExportLabels } from "./model.ts";

/** The one SEQ identifier of the boxes that share a counter. */
const SHARED_SEQUENCE = "DucturaBox";

type Box = { kind: BoxKind; title?: string; numbering?: BoxNumbering };

export function boxCounter(words: ExportLabels["boxes"]) {
  const counts = new Map<BoxKind | "shared", number>();
  return ({ kind, title, numbering }: Box) => {
    const word = words[kind];
    const suffix = title === undefined ? "" : ` (${title})`;
    // A proof is never numbered and keeps its word without a full stop while it has no title.
    if (kind === "proof" || numbering === "none") {
      const name = `${word}${suffix}`;
      return { word, name, label: kind === "proof" ? name : `${name}.` };
    }
    const counter = numbering ?? kind;
    const number = (counts.get(counter) ?? 0) + 1;
    counts.set(counter, number);
    const name = `${word} ${number}${suffix}`;
    return {
      word,
      name,
      label: `${name}.`,
      number,
      sequence: {
        ...(numbering === "shared" ? { name: SHARED_SEQUENCE } : {}),
        ...(suffix === "" ? {} : { title: suffix }),
      },
    };
  };
}
