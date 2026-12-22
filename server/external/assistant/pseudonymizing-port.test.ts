// The pseudonymizing port (AI-PSEUDONIMIZACIJA-SRV) over the synthetic adapter:
// what the provider would see carries placeholders only, and the answer comes
// back restored. Every name, address and number is invented.
import { describe, expect, it } from "vitest";

import { buildPortInput } from "../../domain/index.ts";

import { pseudonymizingPort } from "./pseudonymizing-port.ts";
import { createSyntheticAssistant } from "./synthetic-assistant.ts";

const NAME = "Ana Testić";
const MENTOR = "Ivo Zamišljeni";
const EMAIL = "ana.testic@student.invalid";
const JMBAG = "0000000001";
const PARAGRAPH = `Ja, ${NAME} (JMBAG ${JMBAG}, ${EMAIL}), zahvaljujem mentoru ${MENTOR}.`;
const INSTRUCTIONS = "Izmišljene upute poslužitelja.";

const inputOf = (paragraph: string) =>
  buildPortInput({
    instructions: INSTRUCTIONS,
    data: [{ kind: "paragraph", text: paragraph, truncated: false }],
    tools: [],
    purposeKey: "proofreading",
    modelId: "model-test-1",
  });

describe("pseudonymizingPort", () => {
  it("the provider sees placeholders, never the name, the mentor, the e-mail or the JMBAG", async () => {
    const synthetic = createSyntheticAssistant({ branch: "success", actualMicro: 3n });
    const port = pseudonymizingPort(synthetic, [NAME, MENTOR]);
    await port.complete(inputOf(PARAGRAPH));
    const seen = JSON.stringify(synthetic.calls[0]);
    for (const secret of [NAME, "Ana", "Testić", MENTOR, "Zamišljen", EMAIL, JMBAG]) {
      expect(seen, secret).not.toContain(secret);
    }
    expect(synthetic.calls[0]!.data[0]!.text).toBe(
      "Ja, [OSOBA_2] (JMBAG [JMBAG_1], [EMAIL_1]), zahvaljujem mentoru [OSOBA_1].",
    );
    expect(synthetic.calls[0]!.instructions).toBe(INSTRUCTIONS);
  });

  it("the answer comes back with the original names and numbers", async () => {
    const synthetic = createSyntheticAssistant({
      branch: "success",
      actualMicro: 3n,
      text: "[OSOBA_2], provjerite zarez iza [EMAIL_1]; [OSOBA_1] je mentor.",
    });
    const port = pseudonymizingPort(synthetic, [NAME, MENTOR]);
    const outcome = await port.complete(inputOf(PARAGRAPH));
    expect(outcome).toEqual({
      kind: "success",
      text: `${NAME}, provjerite zarez iza ${EMAIL}; ${MENTOR} je mentor.`,
      actualMicro: 3n,
    });
  });

  it("with restore off the answer stays masked and the table restores it later", async () => {
    const synthetic = createSyntheticAssistant({
      branch: "success",
      actualMicro: 1n,
      text: "[OSOBA_1]",
    });
    const port = pseudonymizingPort(synthetic, [NAME], { restore: false });
    const outcome = await port.complete(inputOf(PARAGRAPH));
    expect(outcome.kind === "success" && outcome.text).toBe("[OSOBA_1]");
    expect(port.pseudonymizer.restore("[OSOBA_1]")).toBe(NAME);
  });

  it("the calls of one request share one table; another request has its own", async () => {
    const synthetic = createSyntheticAssistant({ branch: "success", actualMicro: 1n });
    const port = pseudonymizingPort(synthetic, []);
    await port.complete(inputOf(`Prvo ${EMAIL}.`));
    await port.complete(inputOf(`Opet ${EMAIL}.`));
    await pseudonymizingPort(synthetic, []).complete(inputOf(`Drugi zahtjev ${EMAIL}.`));
    expect(synthetic.calls.map((call) => call.data[0]!.text)).toEqual([
      "Prvo [EMAIL_1].",
      "Opet [EMAIL_1].",
      "Drugi zahtjev [EMAIL_1].",
    ]);
  });

  it("a tool request keeps its arguments masked; failures pass through as they are", async () => {
    const synthetic = createSyntheticAssistant([
      {
        branch: "tool_calls",
        actualMicro: 2n,
        calls: [{ name: "web_search", args: { query: "[OSOBA_1] mlinovi" } }],
      },
      { branch: "provider_error", actualMicro: 4n },
    ]);
    const port = pseudonymizingPort(synthetic, [NAME]);
    const first = await port.complete(inputOf(NAME));
    expect(first).toEqual({
      kind: "tool_calls",
      calls: [{ name: "web_search", args: { query: "[OSOBA_1] mlinovi" } }],
      actualMicro: 2n,
    });
    expect(await port.complete(inputOf(NAME))).toEqual({ kind: "provider_error", actualMicro: 4n });
  });

  it("keeps exactly the six keys of the port input", async () => {
    const synthetic = createSyntheticAssistant({ branch: "success", actualMicro: 1n });
    await pseudonymizingPort(synthetic, [NAME]).complete(inputOf(PARAGRAPH));
    expect(Object.keys(synthetic.calls[0]!).sort()).toEqual([
      "data",
      "instructions",
      "maxResponseBytes",
      "modelId",
      "purposeKey",
      "tools",
    ]);
  });
});
