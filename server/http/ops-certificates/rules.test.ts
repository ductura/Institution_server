// OPR-CER-1-SRV: the rules of the operator's read of certificates and records.
// Every name, key and record is invented.
import { describe, expect, it } from "vitest";

import { certificateOf, dkimOf, dmarcOf, DNS_RECORD_MAX, spfOf } from "./rules.ts";

const NOW = new Date("2026-12-21T12:00:00.000Z");
const HOST = "app.example.invalid";
const inDays = (days: number) => new Date(NOW.getTime() + days * 86_400_000);
const txt = (...records: string[]) => ({ ok: true as const, records });
const NO_ANSWER = { ok: false as const };

describe("certificateOf", () => {
  it.each([
    [31, "ok", 31],
    [30.5, "expiring", 30],
    [30, "expiring", 30],
    [0.5, "expiring", 0],
    [0, "expired", 0],
    [-1, "expired", -1],
  ])("%d days left is %s", (days, state, daysLeft) => {
    const validTo = inDays(days);
    expect(certificateOf(HOST, { ok: true, validTo }, NOW)).toEqual({
      host: HOST,
      state,
      validTo: validTo.toISOString(),
      daysLeft,
    });
  });

  it.each(["expired", "untrusted", "name_mismatch", "unreachable"] as const)(
    "a handshake that failed as %s has no date",
    (reason) => {
      expect(certificateOf(HOST, { ok: false, reason }, NOW)).toEqual({
        host: HOST,
        state: reason,
        validTo: null,
        daysLeft: null,
      });
    },
  );
});

describe("spfOf", () => {
  const record = "v=spf1 include:mail.example.invalid ~all";

  it("takes the one SPF record among other TXT records", () => {
    expect(spfOf(txt("verify=izmisljeno", record))).toEqual({ state: "ok", record });
  });

  it("tells a missing record from an unanswered lookup", () => {
    expect(spfOf(txt("v=spf10 nije", "drugo"))).toEqual({ state: "missing", record: null });
    expect(spfOf(NO_ANSWER)).toEqual({ state: "unavailable", record: null });
  });

  it("refuses two records and one that is too long, without cutting it", () => {
    expect(spfOf(txt(record, "v=spf1 -all"))).toEqual({ state: "invalid", record: null });
    expect(spfOf(txt(`v=spf1 ${"a".repeat(DNS_RECORD_MAX)}`))).toEqual({
      state: "invalid",
      record: null,
    });
  });
});

describe("dmarcOf", () => {
  it.each(["none", "quarantine", "reject"])("reads p=%s", (policy) => {
    expect(dmarcOf(txt(`v=DMARC1; sp=none; p=${policy}; rua=mailto:a@example.invalid`))).toEqual({
      state: "ok",
      policy,
    });
  });

  it("is missing, invalid or unavailable otherwise", () => {
    expect(dmarcOf(txt())).toEqual({ state: "missing", policy: null });
    expect(dmarcOf(txt("v=DMARC1; sp=reject"))).toEqual({ state: "invalid", policy: null });
    expect(dmarcOf(txt("v=DMARC1; p=none", "v=DMARC1; p=reject"))).toEqual({
      state: "invalid",
      policy: null,
    });
    expect(dmarcOf(NO_ANSWER)).toEqual({ state: "unavailable", policy: null });
  });
});

describe("dkimOf", () => {
  it("gives the published key", () => {
    expect(dkimOf(txt("v=DKIM1; k=rsa; p=QUJD REVG=="))).toEqual({
      state: "ok",
      publicKey: "QUJDREVG==",
    });
  });

  it.each([
    ["a revoked key", "v=DKIM1; p="],
    ["no key", "v=DKIM1; k=rsa"],
    ["another version", "v=DKIM2; p=QUJD"],
    ["a key that is no base64", "v=DKIM1; p=<nije>"],
  ])("refuses %s", (_name, record) => {
    expect(dkimOf(txt(record))).toEqual({ state: "invalid", publicKey: null });
  });

  it("is missing without a record and unavailable without an answer", () => {
    expect(dkimOf(txt())).toEqual({ state: "missing", publicKey: null });
    expect(dkimOf(NO_ANSWER)).toEqual({ state: "unavailable", publicKey: null });
  });
});
