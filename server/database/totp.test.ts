// Boundary tests only: the SQL itself runs in CI (db/main/tests 390-392).
import { createHash } from "node:crypto";

import { describe, expect, it, vi } from "vitest";

import { createSecondFactorStatusReader, createTotpAuth, TOTP_SQL } from "./totp.ts";
import type { WithActor } from "./with-actor.ts";

const TOKEN = "A".repeat(43);
const HASH = createHash("sha256").update(TOKEN).digest();
const CREDENTIAL = "00000000-0000-4000-8000-000000000001";
const SEALED = { ciphertext: Buffer.alloc(36, 7), nonce: Buffer.alloc(12, 9) };
const coded = (code: string) => Object.assign(new Error("invented database error"), { code });

function port(result: unknown, rows?: unknown[]) {
  const query = vi.fn(async () => ({ rows: rows ?? [{ result }] }));
  return { query, auth: createTotpAuth({ query } as never) };
}

describe("TOTP auth adapter", () => {
  it("runs every call behind the ductus_auth login guard", () => {
    for (const sql of Object.values(TOTP_SQL)) {
      expect(sql).toContain("pg_catalog.pg_has_role(r.oid, 'ductus_auth', 'USAGE')");
      expect(sql).toContain("NOT pg_catalog.pg_has_role(r.oid, 'ductus_app', 'MEMBER')");
      expect(sql).toMatch(/THEN [\s\S]*identity\.[a-z_]+\(\$1::bytea/u);
    }
  });

  it("sends the session hash first and never the token", async () => {
    const { query, auth } = port(true);
    expect(await auth.begin(TOKEN, CREDENTIAL, SEALED)).toEqual({ status: "begun" });
    expect(query).toHaveBeenLastCalledWith(TOTP_SQL.begin, [
      HASH,
      CREDENTIAL,
      SEALED.ciphertext,
      SEALED.nonce,
    ]);
    const hashes = [Buffer.alloc(32, 1)];
    await auth.replaceCodes(TOKEN, hashes);
    expect(query).toHaveBeenLastCalledWith(TOTP_SQL.replaceCodes, [HASH, hashes]);
    expect(JSON.stringify(query.mock.calls)).not.toContain(TOKEN);
  });

  it("passes the step as text and no hashes when verifying", async () => {
    const { query, auth } = port("verified");
    expect(await auth.confirm(TOKEN, CREDENTIAL, 59_000_000, null)).toEqual({ status: "verified" });
    expect(query).toHaveBeenLastCalledWith(TOTP_SQL.confirm, [HASH, CREDENTIAL, "59000000", null]);
  });

  it("reads the sealed secret from one jsonb row", async () => {
    const { query, auth } = port({
      credential: CREDENTIAL,
      ciphertext: SEALED.ciphertext.toString("hex"),
      nonce: SEALED.nonce.toString("hex"),
      lastStep: null,
    });
    expect(await auth.secret(TOKEN, true)).toEqual({
      status: "read",
      row: { credentialId: CREDENTIAL, sealed: SEALED, lastStep: null },
    });
    expect(query).toHaveBeenLastCalledWith(TOTP_SQL.secret, [HASH, true]);
  });

  it.each([
    null,
    "x",
    { credential: "no", ciphertext: "00", nonce: "00", lastStep: 1 },
    { credential: CREDENTIAL, ciphertext: "0", nonce: "00", lastStep: 1 },
    { credential: CREDENTIAL, ciphertext: "00", nonce: "00", lastStep: -1 },
    { credential: CREDENTIAL, ciphertext: "00", nonce: "00", lastStep: "1" },
  ])("never accepts a malformed secret row: %j", async (result) => {
    expect(await port(result).auth.secret(TOKEN, false)).toEqual({
      status: "unavailable",
      reason: "secret_malformed",
    });
  });

  it("refuses unknown answers and several rows", async () => {
    expect(await port("maybe").auth.recover(TOKEN, Buffer.alloc(32))).toEqual({
      status: "unavailable",
      reason: "recover_malformed",
    });
    expect(
      await port(null, [{ result: true }, { result: true }]).auth.fail(TOKEN, CREDENTIAL),
    ).toEqual({
      status: "unavailable",
      reason: "fail_malformed",
    });
    expect(await port(true).auth.fail(TOKEN, CREDENTIAL)).toEqual({
      status: "counted",
      locked: true,
    });
  });

  it("names each call's malformed answer after the call, as the HTTP fault reasons", async () => {
    expect(await port("maybe").auth.replaceCodes(TOKEN, [])).toEqual({
      status: "unavailable",
      reason: "replaceCodes_malformed",
    });
    expect(await port("maybe").auth.begin(TOKEN, CREDENTIAL, SEALED)).toEqual({
      status: "unavailable",
      reason: "begin_malformed",
    });
    expect(await port("maybe").auth.confirm(TOKEN, CREDENTIAL, 1, null)).toEqual({
      status: "unavailable",
      reason: "confirm_malformed",
    });
  });

  it("rejects a malformed token before any database call", async () => {
    const { query, auth } = port(true);
    expect(await auth.secret(`${TOKEN}\n`, false)).toEqual({ status: "unauthenticated" });
    expect(query).not.toHaveBeenCalled();
  });

  it.each([
    ["ZD401", "unauthenticated"],
    ["ZD403", "forbidden"],
    ["ZD409", "replayed"],
    ["ZD422", "invalid"],
    ["ZD429", "locked"],
  ])("preserves the database refusal %s", async (code, status) => {
    const { query, auth } = port(null);
    query.mockRejectedValueOnce(coded(code));
    expect(await auth.confirm(TOKEN, CREDENTIAL, 1, null)).toEqual({ status });
  });

  it("rethrows any other database error", async () => {
    const { query, auth } = port(null);
    query.mockRejectedValueOnce(coded("57P01"));
    await expect(auth.begin(TOKEN, CREDENTIAL, SEALED)).rejects.toThrow("invented database error");
  });
});

describe("second factor status reader", () => {
  const reader = (rows: unknown[] | Error) => {
    const query = vi.fn(async () => {
      if (rows instanceof Error) throw rows;
      return { rows };
    });
    const withActor = (async (_token: string, fn: (tx: unknown) => unknown) =>
      fn({ query })) as WithActor;
    return createSecondFactorStatusReader(withActor);
  };
  const ROW = {
    required: true,
    ...Object.fromEntries([
      ["admin_required", true],
      ["teacher_required", false],
    ]),
    totp: "active",
    webauthn: false,
    confirmed: false,
    ...Object.fromEntries([["recovery_codes_left", 9]]),
    locked: false,
  };

  it("maps the row to camelCase", async () => {
    expect(await reader([{ status: ROW }])(TOKEN)).toEqual({
      status: "read",
      value: {
        required: true,
        adminRequired: true,
        teacherRequired: false,
        totp: "active",
        webauthn: false,
        confirmed: false,
        recoveryCodesLeft: 9,
        locked: false,
      },
    });
  });

  it.each([
    [],
    [{ status: { ...ROW, totp: "other" } }],
    [{ status: { ...ROW, ...Object.fromEntries([["teacher_required", "yes"]]) } }],
    [{ status: { ...ROW, required: false } }],
    [{ status: { ...ROW, ...Object.fromEntries([["recovery_codes_left", -1]]) } }],
  ])("is unavailable for a malformed answer %#", async (...rows) => {
    expect(await reader(rows)(TOKEN)).toEqual({
      status: "unavailable",
      reason: "status_malformed",
    });
  });

  it("is unauthenticated for ZD401 and rethrows the rest", async () => {
    expect(await reader(coded("ZD401"))(TOKEN)).toEqual({ status: "unauthenticated" });
    await expect(reader(coded("XX000"))(TOKEN)).rejects.toThrow();
  });
});
