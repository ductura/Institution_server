// The port that masks personal data before the provider sees it and restores
// it in the answer (AI-PSEUDONIMIZACIJA-SRV, Daniel 18. 12. 2026.; GDPR, DPIA).
//
// One wrapped port belongs to one request: the paragraph, the history and every
// tool result of the request share one table (createPseudonymizer), so a person
// keeps one placeholder across the calls of a tool loop. Only the data parts are
// masked; the instructions come from code and hold no personal data. The text
// of a success is restored from the table. A tool request keeps its arguments
// masked, so a search query never carries a name the provider did not see.
import {
  createPseudonymizer,
  type AssistantPort,
  type AssistantPortInput,
  type AssistantPortOutcome,
  type Pseudonymizer,
} from "../../domain/index.ts";

export type PseudonymizingPort = AssistantPort & {
  /** The table of this request, for a caller that restores structured answers. */
  readonly pseudonymizer: Pseudonymizer;
};

/** The input with each data part masked, key by key; the other fields as they are. */
function maskedInput(input: AssistantPortInput, pseudonymizer: Pseudonymizer): AssistantPortInput {
  return {
    instructions: input.instructions,
    data: input.data.map((part) => ({
      kind: part.kind,
      text: pseudonymizer.mask(part.text),
      truncated: part.truncated,
    })),
    tools: input.tools,
    purposeKey: input.purposeKey,
    modelId: input.modelId,
    maxResponseBytes: input.maxResponseBytes,
  };
}

/**
 * `port` behind pseudonymization for one request, over the names the server
 * knows for it (the student, the mentor, the caller). With `restore: false`
 * the success text stays masked, for a caller that parses it first and
 * restores the parsed values itself.
 */
export function pseudonymizingPort(
  port: AssistantPort,
  knownNames: readonly string[],
  options: { readonly restore?: boolean } = {},
): PseudonymizingPort {
  const pseudonymizer = createPseudonymizer(knownNames);
  const restore = options.restore ?? true;
  return {
    pseudonymizer,
    async complete(input): Promise<AssistantPortOutcome> {
      const outcome = await port.complete(maskedInput(input, pseudonymizer));
      if (outcome.kind !== "success" || !restore) return outcome;
      return {
        kind: "success",
        text: pseudonymizer.restore(outcome.text),
        actualMicro: outcome.actualMicro,
      };
    },
  };
}
