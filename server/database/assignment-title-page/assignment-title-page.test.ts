// ED-POCETNI-PAPIR-SRV: the port of the title page over a fake withActor. The id is checked
// before the database, the row is checked and its profile decides titlePageRequired, and ZD401,
// ZD403 and ZD422 are outcomes. Every name and id is invented.
import { describe, expect, it } from "vitest";

import { LEKTA_RELEASE, lektaRulesOf } from "../../domain/index.ts";
import type { ActorTransaction, WithActor } from "../index.ts";

import { createAssignmentTitlePage, titlePageRequiredBy } from "./index.ts";

const TOKEN = "izmisljeni-token-studenta-000000000000001";
const A = "00000000-0000-4000-8000-0000000000a1";
const ROW = {
  university: "Demo sveučilište (test)",
  faculty: "Demo fakultet (test)",
  workType: "essay",
  mentor: "Vesna Vesnić",
  author: "Ana Anić",
  year: 2026,
  profileId: null,
};

function port(answer: unknown, submitted: readonly object[] = []) {
  const seen: { text: string; values: readonly unknown[] | undefined }[] = [];
  const withActor = (async (_token, fn) => {
    const tx: ActorTransaction = {
      async query(text, values) {
        // LEKTA-PRAVILA-PRI-PREDAJI: a work in progress unless the test says otherwise.
        if (text.includes("app.my_submitted_rules("))
          return { rows: submitted as never[], rowCount: 0 };
        seen.push({ text, values });
        if (answer instanceof Error) throw answer;
        return { rows: answer as never[], rowCount: 0 };
      },
    };
    return fn(tx);
  }) as WithActor;
  return { port: createAssignmentTitlePage(withActor), seen };
}
const sqlError = (code: string) => Object.assign(new Error("izmisljena greska"), { code });

describe("titlePageRequiredBy", () => {
  it("is true for a package whose confirmed required sections name a title page", () => {
    expect(titlePageRequiredBy(lektaRulesOf("efzg-diplomski"))).toBe(true);
  });

  it("is false without a profile, for an unknown one and for an unconfirmed rule", () => {
    expect(titlePageRequiredBy(null)).toBe(false);
    expect(titlePageRequiredBy(lektaRulesOf("nepostojeci-profil"))).toBe(false);
    expect(titlePageRequiredBy(lektaRulesOf("__proto__"))).toBe(false);
    // Its required sections name "naslovni list", but the rule is not confirmed.
    expect(titlePageRequiredBy(lektaRulesOf("adu-kazalisna-rezija-diplomski"))).toBe(false);
  });
});

describe("read", () => {
  it("reads through the RPC and answers the values with place null", async () => {
    const { port: p, seen } = port([ROW]);
    expect(await p.read(TOKEN, A)).toEqual({
      status: "found",
      page: {
        titlePageValues: {
          university: "Demo sveučilište (test)",
          faculty: "Demo fakultet (test)",
          workType: "essay",
          mentor: "Vesna Vesnić",
          author: "Ana Anić",
          place: null,
          year: 2026,
        },
        titlePageRequired: false,
      },
    });
    expect(seen[0]?.text).toContain("app.read_assignment_title_page(");
    expect(seen[0]?.values).toEqual([A]);
  });

  it("takes titlePageRequired from the profile the database answers", async () => {
    const found = await port([{ ...ROW, profileId: "efzg-diplomski" }]).port.read(TOKEN, A);
    expect(found.status === "found" && found.page.titlePageRequired).toBe(true);
  });

  it("takes a submitted work's from its own submission, not from the profile of now", async () => {
    const release = LEKTA_RELEASE;
    for (const [recorded, required] of [
      [{ release, profileId: "efzg-diplomski" }, true],
      [{ release, profileId: "adu-kazalisna-rezija-diplomski" }, false],
      [{ release, profileId: null }, false],
      // No release named: the recorded profile, in the first release.
      [{ release: null, profileId: "efzg-diplomski" }, true],
      [{ release: null, profileId: null }, false],
    ] as const) {
      const now = [{ ...ROW, profileId: "efzg-diplomski" }];
      const found = await port(now, [recorded]).port.read(TOKEN, A);
      expect(found.status === "found" && found.page.titlePageRequired).toBe(required);
    }
    const unknown = [{ release: "ffffffffffff", profileId: "efzg-diplomski" }];
    await expect(port([ROW], unknown).port.read(TOKEN, A)).rejects.toThrow("unknown Lekta release");
  });

  it("keeps missing names null", async () => {
    const found = await port([{ ...ROW, university: null, mentor: null, author: null }]).port.read(
      TOKEN,
      A,
    );
    expect(found.status === "found" && found.page.titlePageValues).toMatchObject({
      university: null,
      mentor: null,
      author: null,
    });
  });

  it("refuses a malformed id before the database", async () => {
    const { port: p, seen } = port([ROW]);
    for (const id of ["", "nije-uuid", A.toUpperCase()]) {
      expect(await p.read(TOKEN, id)).toEqual({ status: "not_found" });
    }
    expect(seen).toHaveLength(0);
  });

  it("maps ZD401, ZD403 and ZD422 to outcomes and throws anything else", async () => {
    expect(await port(sqlError("ZD401")).port.read(TOKEN, A)).toEqual({ status: "unauthorized" });
    expect(await port(sqlError("ZD403")).port.read(TOKEN, A)).toEqual({ status: "not_found" });
    expect(await port(sqlError("ZD422")).port.read(TOKEN, A)).toEqual({ status: "invalid_input" });
    await expect(port(sqlError("XX000")).port.read(TOKEN, A)).rejects.toThrow("izmisljena greska");
  });

  it("throws on a row outside the expected shape", async () => {
    for (const answer of [
      [],
      [ROW, ROW],
      [{ ...ROW, faculty: "" }],
      [{ ...ROW, faculty: null }],
      [{ ...ROW, workType: "novel" }],
      [{ ...ROW, mentor: "" }],
      [{ ...ROW, year: "2026" }],
      [{ ...ROW, year: 2026.5 }],
      [{ ...ROW, profileId: 7 }],
    ]) {
      await expect(port(answer).port.read(TOKEN, A)).rejects.toThrow(
        "invalid assignment title page",
      );
    }
  });
});
