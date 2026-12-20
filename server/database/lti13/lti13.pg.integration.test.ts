// LTI13-SRV: the port of the LTI 1.3 tool over the migrated database
// (20261226260000). A launch goes from the attempt to the record with no
// session; Ana claims it after her (fixture) login, but never a launch that
// names another AAI@EduHr person (Iva), which Iva then claims herself; the
// server's check of the
// registration's institution rolls a claim back; Vesna, teacher of Z1, links
// the resource link, starts Ana's score (its pending event is written before
// anything is sent), records the outcome once, and reads where the list is; Marko, a
// teacher of another course, reaches nothing. Fixture people, invented values.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

import { expect, it } from "vitest";

import { createTestDatabase } from "../../../test-support/database/index.ts";
import type { WithActor } from "../index.ts";

import { createLti13Store, type Lti13LaunchClaims } from "./index.ts";

const INSTITUTION_FIXTURE = new URL(
  "../../../db/main/tests/fixtures/institution.inc",
  import.meta.url,
);
// The tokens of the fixture: one letter per person, in the order of their ids.
const VESNA = "A".repeat(43);
const MARKO = "B".repeat(43);
const IVA = "C".repeat(43);
const ANA = "D".repeat(43);
const Z1 = "00000000-0000-4000-8000-0000000000a1";
const ANA_ID = "00000000-0000-4000-8000-000000000104";
const ISS = "https://lms.example.invalid";

const hash = (value: string) => createHash("sha256").update(value).digest();
// The fixture's AAI@EduHr identity is name@fak-a.example.
const claims = (
  sub: string,
  role: "teacher" | "student",
  aai: string | null,
): Lti13LaunchClaims => ({
  messageType: "resource_link",
  deploymentId: "postava-1",
  platformUserId: sub,
  platformAaiId: aai,
  ltiRole: role,
  contextId: "kontekst-1",
  contextTitle: "Kolegij Alfa",
  resourceLinkId: "veza-1",
  deepLinkReturnUrl: null,
  deepLinkData: null,
  lineitemUrl: `${ISS}/lineitems/1`,
  membershipsUrl: `${ISS}/memberships/1`,
});

it("keeps, claims, links and sends through the RPCs only", async () => {
  const db = await createTestDatabase("main", { authority: true });
  try {
    await db.exec(readFileSync(INSTITUTION_FIXTURE, "utf8"));
    // One transaction for the whole test (the harness rolls it back); a
    // refusal's rollback is the real withActor's (server/database/lti13/lti13.test.ts).
    const withActor: WithActor = async (token, run) => {
      await db.query("SELECT set_config('app.session_token', $1, true)", [token ?? ""]);
      await db.exec("SET LOCAL ROLE ductus_app");
      try {
        return await run({
          async query<Row>(text: string, values?: readonly unknown[]) {
            const { rows } = await db.query<Row>(text, [...(values ?? [])]);
            return { rows, rowCount: rows.length };
          },
        });
      } finally {
        await db.exec("RESET ROLE");
      }
    };
    const port = createLti13Store(withActor);

    async function launch(
      n: number,
      sub: string,
      role: "teacher" | "student",
      aai: string | null = `${sub.replace("korisnik-", "")}@fak-a.example`,
    ) {
      const state = hash(`stanje-${n}`);
      expect(
        await port.putAttempt({
          stateSha256: state,
          nonce: "n".repeat(43),
          issuer: ISS,
          clientId: "klijent-1",
          targetLinkUri: "https://ductura.example.invalid/aplikacija/lti",
        }),
      ).toEqual({ status: "ok" });
      const taken = await port.takeAttempt(state);
      expect(taken).toMatchObject({
        status: "ok",
        attempt: { issuer: ISS, clientId: "klijent-1" },
      });
      expect(await port.takeAttempt(state)).toEqual({ status: "not_found" });
      expect(await port.recordLaunch(state, hash(`rucka-${n}`), claims(sub, role, aai))).toEqual({
        status: "ok",
      });
      return hash(`rucka-${n}`);
    }

    // A launch naming Iva: nothing is claimed or linked for Ana, and the
    // launch is still Iva's to claim.
    const ivaHandle = await launch(3, "korisnik-iva", "student");
    expect(await port.claim(ANA, ivaHandle, () => true)).toEqual({ status: "conflict" });
    const noIdentity = await launch(4, "korisnik-ana", "student", null);
    expect(await port.claim(ANA, noIdentity, () => true)).toEqual({ status: "conflict" });
    expect(
      (await db.query("SELECT 1 FROM institution.lti_account_link WHERE user_id = $1", [ANA_ID]))
        .rows,
    ).toEqual([]);
    expect(await port.claim(IVA, ivaHandle, () => true)).toMatchObject({ status: "ok" });

    const anaHandle = await launch(1, "korisnik-ana", "student");
    const anaClaim = await port.claim(ANA, anaHandle, (c) => c.institutionSlug === "fak-a");
    expect(anaClaim).toMatchObject({
      status: "ok",
      claim: { issuer: ISS, clientId: "klijent-1", ltiRole: "student", assignmentId: null },
    });
    expect(await port.claim(MARKO, anaHandle, () => true)).toEqual({ status: "not_found" });
    expect(await port.claim(null as unknown as string, anaHandle, () => true)).toEqual({
      status: "unauthenticated",
    });

    const vesnaHandle = await launch(2, "korisnik-vesna", "teacher");
    const vesna = await port.claim(VESNA, vesnaHandle, () => true);
    if (vesna.status !== "ok") throw new Error(vesna.status);
    expect(await port.linkResource(MARKO, vesna.claim.launchId, Z1)).toEqual({
      status: "not_found",
    });
    expect(await port.linkResource(VESNA, vesna.claim.launchId, Z1)).toEqual({
      status: "ok",
      link: { assignmentId: Z1, scores: true, members: true },
    });

    const events = async () =>
      (
        await db.query<{ outcome: string }>(
          "SELECT outcome FROM audit.lti_score_event ORDER BY occurred_at, id",
        )
      ).rows.map((r) => r.outcome);
    expect(await events()).toEqual([]);
    // The pending event is written by the begin, before anything is sent.
    const begun = await port.beginScore(VESNA, Z1, ANA_ID);
    if (begun.status !== "ok") throw new Error(begun.status);
    expect(begun.targets).toEqual([
      {
        eventId: expect.stringMatching(/^[0-9a-f-]{36}$/u),
        issuer: ISS,
        clientId: "klijent-1",
        lineitemUrl: `${ISS}/lineitems/1`,
        platformUserId: "korisnik-ana",
      },
    ]);
    expect(await events()).toEqual(["pending"]);
    const eventId = begun.targets[0]!.eventId;
    expect(await port.recordScoreOutcome(MARKO, eventId, "sent")).toEqual({ status: "not_found" });
    expect(await port.recordScoreOutcome(VESNA, eventId, "sent")).toEqual({ status: "ok" });
    expect(await port.recordScoreOutcome(VESNA, eventId, "refused")).toEqual({
      status: "not_found",
    });
    expect(await events()).toEqual(["sent"]);
    expect(await port.beginScore(MARKO, Z1, ANA_ID)).toEqual({ status: "not_found" });

    expect(await port.membersTarget(VESNA, Z1)).toEqual({
      status: "ok",
      target: {
        issuer: ISS,
        clientId: "klijent-1",
        membershipsUrl: `${ISS}/memberships/1`,
        linked: [{ platformUserId: "korisnik-ana", studentId: ANA_ID }],
      },
    });
    expect(await port.membersTarget(MARKO, Z1)).toEqual({ status: "not_found" });
  } finally {
    await db.close();
  }
});
