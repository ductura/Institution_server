// NF-S-TIM-DOK-SRV-2: the contribution card of a team with a shared document
// counts from the same segments as the record. The share of provenance-share-v1
// gives every code point of the document the category of the source of the
// event that inserted it (§1.3); here each event also has the member who sent
// its segment, so every member gets the code points their own events inserted
// and still hold, per category. Nothing new is computed about the text: no
// share between members, no rank, no comparison, no "least" (§5 rule 2), and the
// card keeps its notice that it is not evidence of authorship (rule 1).
import {
  computeProvenanceShare,
  SHARE_CATEGORIES,
  type ShareCategory,
  type ShareEvent,
  type ShareInput,
  type TeamMemberPart,
} from "../../domain/index.ts";

export type TeamContributionInput = {
  /** The share input of the team's one chain, its events in chain order. */
  readonly share: ShareInput;
  /** The member who sent the segment of each event, by index of `share.events`. */
  readonly eventAuthors: readonly string[];
  /** The current members of the team, as the card lists them. */
  readonly members: readonly { id: string; givenName: string; familyName: string }[];
};

/**
 * The share with every event of anyone but `author` given the source `other`.
 * The category of a code point depends only on the source of the event that
 * inserted it (categoryOfSource), so the counts of every category except the
 * one `other` maps to are exactly the author's.
 */
function shareOf(input: TeamContributionInput, author: string, other: string) {
  const events: ShareEvent[] = input.share.events.map((event, index) =>
    input.eventAuthors[index] === author ? event : { source: other, steps: event.steps },
  );
  return computeProvenanceShare({ ...input.share, events });
}

/**
 * The part of every current member, for assembleContribution. Two passes per
 * member: once with everyone else as `unattributed` (exact for the four other
 * categories) and once with everyone else as `editor`, i.e. written (exact for
 * unattributed). A share that cannot be computed, or authors that do not match
 * the events one to one, make every part `failed`: never a made-up number. A
 * member with no event of their own has zero in every category.
 */
export function teamDocumentParts(input: TeamContributionInput): TeamMemberPart[] {
  const failed = (): TeamMemberPart[] =>
    input.members.map((member) => ({ ...member, part: { state: "failed" } }));
  if (input.eventAuthors.length !== input.share.events.length) return failed();
  const whole = computeProvenanceShare(input.share);
  if (!whole.ok) return failed();
  const parts: TeamMemberPart[] = [];
  for (const member of input.members) {
    if (!input.eventAuthors.includes(member.id)) {
      const zero = Object.fromEntries(SHARE_CATEGORIES.map((category) => [category, 0]));
      parts.push({ ...member, part: { state: "ready", codePoints: zero } });
      continue;
    }
    const others = shareOf(input, member.id, "unattributed");
    const written = shareOf(input, member.id, "editor");
    if (!others.ok || !written.ok) return failed();
    const codePoints: Partial<Record<ShareCategory, number>> = {};
    for (const category of SHARE_CATEGORIES) {
      const source = category === "unattributed" ? written : others;
      codePoints[category] =
        source.share.categories.find((entry) => entry.category === category)?.codePoints ?? 0;
    }
    parts.push({ ...member, part: { state: "ready", codePoints } });
  }
  return parts;
}
