// FAK-10-SRV on the dev fake server: the administrator publishes and checks what a faculty writes
// about AI. Every unit, document and person is made up.
import { describe, expect, it } from "vitest";

import { EXAMPLE_AI_RECORD } from "./ai-record-routes.ts";
import { createState } from "./index.ts";
import { contractProblems, send, signIn } from "./testing.ts";

const ORIGIN = { origin: "http://127.0.0.1:4010", "sec-fetch-site": "same-origin" };
const PATH = "/api/v1/institution/admin/ai-records";
const UNIT = "primjer-ekonomski";
type Units = { units: { unitId: string; record: { version: number; checkedAt: string } | null }[] };

async function setUp() {
  const state = createState();
  const admin = { ...(await signIn(state, "administrator")), ...ORIGIN };
  const teacher = { ...(await signIn(state, "nastavnik")), ...ORIGIN };
  const list = async () => {
    const got = await send(state, PATH, { method: "GET", headers: admin });
    expect(contractProblems("institution.admin-ai-records.get", got)).toEqual([]);
    return new Map((got.json as Units).units.map((unit) => [unit.unitId, unit.record]));
  };
  const publish = (expectedVersion: number, content: object, headers = admin, unitId = UNIT) =>
    send(state, PATH, { method: "PUT", headers, body: { unitId, expectedVersion, ...content } });
  const check = (version: number, headers = admin) =>
    send(state, `${PATH}/check`, { method: "POST", headers, body: { unitId: UNIT, version } });
  return { teacher, list, publish, check };
}
const withText = (text: string, quote: boolean) => ({
  ...EXAMPLE_AI_RECORD,
  items: [{ ...EXAMPLE_AI_RECORD.items[0]!, text, quote }],
});

describe("AI records", () => {
  it("publishes version after version, and a stale one is a conflict", async () => {
    const { list, publish } = await setUp();
    expect((await list()).get(UNIT)).toBeNull();
    const first = await publish(0, EXAMPLE_AI_RECORD);
    expect(contractProblems("institution.admin-ai-record.put", first)).toEqual([]);
    expect(first.json).toEqual({ unitId: UNIT, version: 1 });
    expect((await publish(0, EXAMPLE_AI_RECORD)).json).toEqual({ unitId: UNIT, version: 1 });
    expect((await publish(1, EXAMPLE_AI_RECORD)).json).toEqual({ unitId: UNIT, version: 1 });
    const other = withText("Dopuštena je samo provjera pravopisa.", false);
    expect((await publish(0, other)).status).toBe(409);
    expect((await publish(1, other)).json).toEqual({ unitId: UNIT, version: 2 });
    expect((await list()).get(UNIT)).toMatchObject({ version: 2 });
  });

  it("takes a word the product never uses only in a quote", async () => {
    const { list, publish } = await setUp();
    const word = "Neovlaštena uporaba je kršenje akademskog integriteta.";
    const refused = await publish(0, withText(word, false));
    expect(refused.status).toBe(422);
    expect(refused.json).toMatchObject({ unquoted: [{ item: 0, field: "text" }] });
    expect((await list()).get(UNIT)).toBeNull();
    expect((await publish(0, withText(word, true))).status).toBe(200);
  });

  it("a check changes no version", async () => {
    const { list, publish, check } = await setUp();
    expect((await check(1)).status).toBe(409);
    await publish(0, EXAMPLE_AI_RECORD);
    const done = await check(1);
    expect(contractProblems("institution.admin-ai-record-check.post", done)).toEqual([]);
    const { checkedAt } = done.json as { checkedAt: string };
    expect((await list()).get(UNIT)).toMatchObject({ version: 1, checkedAt });
  });

  it("only an administrator, and only a unit there is", async () => {
    const { teacher, publish, check } = await setUp();
    expect((await publish(0, EXAMPLE_AI_RECORD, teacher)).status).toBe(403);
    expect((await check(1, teacher)).status).toBe(403);
    const headers = undefined;
    expect((await publish(0, EXAMPLE_AI_RECORD, headers, "nepostojeci")).status).toBe(422);
  });
});
