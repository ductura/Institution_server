import * as fc from "fast-check";
import { describe, expect, it } from "vitest";

import { attributeChain, teamDocumentRecord, type TeamDocumentRow } from "./team-document.ts";

// NF-S-TIM-DOK-SRV-2: the order of a team's shared document. However the
// members' changes interleave, and in whatever order the database returns the
// rows, the record lists them in chain order and names exactly the member who
// sent each one; losing or doubling any change is never a whole record.
const MEMBERS = [
  { id: "00000000-0000-4000-8000-0000000000e1", givenName: "Ana", familyName: "Horvat" },
  { id: "00000000-0000-4000-8000-0000000000e2", givenName: "Dora", familyName: "Babić" },
  { id: "00000000-0000-4000-8000-0000000000e3", givenName: "Boris", familyName: "Anić" },
] as const;

/** The members in the order their accepted changes entered the one chain. */
const interleaving = fc.array(fc.integer({ min: 0, max: MEMBERS.length - 1 }), {
  minLength: 1,
  maxLength: 60,
});

function rowsOf(order: readonly number[]): (TeamDocumentRow & { authorId: string })[] {
  return order.map((member, index) => ({
    documentId: "00000000-0000-4000-8000-00000000d301",
    revision: index + 1,
    authorId: MEMBERS[member]!.id,
    givenName: MEMBERS[member]!.givenName,
    familyName: MEMBERS[member]!.familyName,
    acceptedMinute: new Date(Date.UTC(2026, 11, 10, 9, 0) + index * 60_000),
  }));
}

/** A permutation of `rows`, as a database without an ORDER BY could return them. */
const shuffled = <T>(rows: readonly T[]) =>
  fc.shuffledSubarray([...rows], { minLength: rows.length, maxLength: rows.length });

describe("team document order", () => {
  it("lists the changes in chain order with the right member, in any order of the rows", async () => {
    await fc.assert(
      fc.property(
        interleaving.chain((order) => fc.tuple(fc.constant(order), shuffled(rowsOf(order)))),
        ([order, rows]) => {
          const record = teamDocumentRecord(rows);
          if (record.state !== "ready") return false;
          expect(record.changes.map((change) => change.revision)).toEqual(
            order.map((_member, index) => index + 1),
          );
          expect(record.changes.map((change) => change.author.familyName)).toEqual(
            order.map((member) => MEMBERS[member]!.familyName),
          );
          return true;
        },
      ),
    );
  });

  it("attributes the reconstructed chain exactly as the interleaving was sent", async () => {
    await fc.assert(
      fc.property(
        interleaving.chain((order) => fc.tuple(fc.constant(order), shuffled(rowsOf(order)))),
        ([order, rows]) => {
          const chain = order.map((_member, index) => ({ revision: index + 1 }));
          const attributed = attributeChain(
            chain,
            rows.map((row) => ({ revision: Number(row.revision), authorId: row.authorId })),
          );
          expect(attributed?.map((entry) => entry.authorId)).toEqual(
            order.map((member) => MEMBERS[member]!.id),
          );
        },
      ),
    );
  });

  it("never shows a record with a change lost or sent twice", async () => {
    await fc.assert(
      fc.property(
        interleaving.filter((order) => order.length >= 2),
        fc.nat(),
        fc.boolean(),
        (order, at, lose) => {
          const rows = rowsOf(order);
          const index = at % rows.length;
          const broken = lose
            ? rows.filter((_row, i) => i !== index)
            : [...rows, { ...rows[index]!, authorId: MEMBERS[0]!.id }];
          const chain = order.map((_member, i) => ({ revision: i + 1 }));
          // Against the chain the record no longer matches, whatever was lost or doubled.
          expect(
            attributeChain(
              chain,
              broken.map((row) => ({ revision: Number(row.revision), authorId: row.authorId })),
            ),
          ).toBeNull();
          // Losing the last change leaves a shorter whole record; any other loss is a gap.
          if (lose && index === rows.length - 1) {
            expect(teamDocumentRecord(broken).state).toBe("ready");
            return;
          }
          expect(() => teamDocumentRecord(broken)).toThrow();
        },
      ),
    );
  });
});
