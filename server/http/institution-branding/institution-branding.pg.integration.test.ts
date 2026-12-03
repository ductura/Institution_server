// SRV-USTANOVA-ZNAK on the real database, through the port the routes use:
// the administrator writes, everyone of the institution reads, another
// institution sees neither the row nor the bytes, a teacher is refused and the
// table refuses what the port lets through (a label over six characters).
// Every person and institution is that of the shared pgTAP fixture; the image
// is an invented 1x1 PNG.
import { readFileSync } from "node:fs";

import { expect, it } from "vitest";

import { createTestDatabase } from "../../../test-support/database/index.ts";
import { createInstitutionBrandingStore, type WithActor } from "../../database/index.ts";
import { readLogo } from "../../institution/index.ts";

const FIXTURES = new URL("../../../db/main/tests/fixtures/", import.meta.url);
const VESNA = "A".repeat(43); // teacher of fak-a
const IVA = "C".repeat(43); // administrator of fak-a
const ANA = "D".repeat(43); // student of fak-a
const LEA = "H".repeat(43); // administrator of fak-b
const UNKNOWN = "Z".repeat(43);
const VECTOR = JSON.parse(
  readFileSync(
    new URL("../../contracts/vectors/institution.branding-logo.get.json", import.meta.url),
    "utf8",
  ),
) as { vectors: { name: string; response: { body: unknown } }[] };
const PNG_BASE64 = VECTOR.vectors.find((v) => v.name === "png")!.response.body as string;

it("lets the administrator write the mark and only the own institution read it", async () => {
  const db = await createTestDatabase("main", { authority: true });
  try {
    await db.exec(readFileSync(new URL("institution.inc", FIXTURES), "utf8"));
    const withActor: WithActor = async (token, run) => {
      await db.query("SELECT set_config('app.session_token', $1, true)", [token]);
      await db.exec("SET LOCAL ROLE ductus_app");
      try {
        return await run({
          async query<Row>(sql: string, args?: readonly unknown[]) {
            const { rows } = await db.query<Row>(sql, [...(args ?? [])]);
            return { rows, rowCount: rows.length };
          },
        });
      } finally {
        await db.exec("RESET ROLE");
      }
    };
    const store = createInstitutionBrandingStore(withActor);
    const logo = readLogo("image/png", PNG_BASE64)!;
    const write = {
      shortLabel: "DEMO",
      universityNameHr: "Izmišljeno sveučilište",
      universityNameEn: null,
      sourceUrl: "https://primjer.invalid/znak.png",
      permissionNote: null,
      logo,
    };

    expect(await store.read(ANA)).toEqual({ status: "ok", branding: null });
    expect(await store.read(UNKNOWN)).toEqual({ status: "unauthorized" });
    // Asked before a logo is read: only a live administrator may write.
    expect(await store.writer(UNKNOWN)).toEqual({ status: "unauthorized" });
    expect(await store.writer(VESNA)).toEqual({ status: "forbidden" });
    expect(await store.writer(ANA)).toEqual({ status: "forbidden" });
    expect(await store.writer(IVA)).toEqual({ status: "ok" });
    expect(await store.writer(LEA)).toEqual({ status: "ok" });
    expect(await store.put(VESNA, write)).toEqual({ status: "forbidden" });
    expect(await store.put(ANA, write)).toEqual({ status: "forbidden" });
    expect(await store.put(IVA, { ...write, shortLabel: "SEDAMZN" })).toEqual({
      status: "invalid_input",
    });

    const stored = await store.put(IVA, write);
    expect(stored.status).toBe("ok");
    const sha = stored.status === "ok" ? stored.branding.logo?.sha256 : undefined;
    expect(sha).toMatch(/^[0-9a-f]{64}$/u);
    expect(stored).toMatchObject({
      branding: { shortLabel: "DEMO", logo: { mediaType: "image/png", width: 1, height: 1 } },
    });

    expect(await store.read(ANA)).toEqual(stored);
    const bytes = await store.logo(ANA, sha!);
    expect(bytes.status === "ok" && bytes.bytes.equals(logo.bytes)).toBe(true);

    // fak-b: neither the row nor the bytes of fak-a.
    expect(await store.read(LEA)).toEqual({ status: "ok", branding: null });
    expect(await store.logo(LEA, sha!)).toEqual({ status: "not_found" });
    expect(await store.logo(ANA, "nije-hash")).toEqual({ status: "not_found" });
    expect(await store.logo(UNKNOWN, sha!)).toEqual({ status: "unauthorized" });

    // Without a logo the label stays and the old bytes are gone.
    const plain = await store.put(IVA, { ...write, logo: null });
    expect(plain).toMatchObject({ status: "ok", branding: { shortLabel: "DEMO", logo: null } });
    expect(await store.logo(ANA, sha!)).toEqual({ status: "not_found" });
  } finally {
    await db.close();
  }
});
