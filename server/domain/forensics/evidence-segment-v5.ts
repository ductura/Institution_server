import { sha256WebCrypto } from "./crypto.ts";
import { isEvidenceSegmentV5 } from "./evidence-segment-v2.ts";
import { canonicalizeJcs } from "./jcs.ts";

type LektaEventLink = {
  sequence: number;
  suggestionId: string;
  suggestionSha256: string;
};

type HashCheck = { ok: true; links: LektaEventLink[] } | { ok: false; reason: "invalid" };

/**
 * T5 on a decoded segment only. The caller still needs canonical wire bytes,
 * chain checks, the work profile and uniqueness in the document. Crypto errors
 * propagate so an unavailable digest is never blamed on the incoming record.
 */
export async function verifyLektaEventHashes(value: unknown): Promise<HashCheck> {
  const invalid = { ok: false, reason: "invalid" } as const;
  if (!isEvidenceSegmentV5(value)) return invalid;

  // Snapshot the primitive inputs before the first await. The v5 parser admits
  // one inline replacement with only text runs. For this subset v4 textBetween
  // concatenates all runs verbatim, ignoring marks. A deletion inserts "".
  const inputs = value.events.flatMap((event) => {
    if (event.source !== "lekta") return [];
    const { sequence, lektaSuggestion, steps } = event;
    return [
      {
        sequence,
        suggestionId: lektaSuggestion.suggestionId,
        textSha256: lektaSuggestion.textSha256,
        canonical: canonicalizeJcs(lektaSuggestion),
        text: steps[0].slice?.content.map((part) => part.text).join("") ?? "",
      },
    ];
  });

  const links: LektaEventLink[] = [];
  for (const { sequence, suggestionId, textSha256, canonical, text } of inputs) {
    if ((await sha256WebCrypto(text)) !== textSha256) return invalid;
    links.push({ sequence, suggestionId, suggestionSha256: await sha256WebCrypto(canonical) });
  }
  return { ok: true, links };
}
