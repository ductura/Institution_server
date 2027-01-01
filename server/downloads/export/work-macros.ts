// The macros of a work (`formulaMacros`, document v5 §2.27) as macros of Temml. Temml writes each
// out itself, so what they write counts towards the same bound as its own commands (tex-limit.ts).
import type { FormulaMacro } from "../../domain/index.ts";
import { normalizeUnits } from "./si-units.ts";
import { GET_EXPANSION, type Expander, type Expansion } from "./tex-limit.ts";

type Command = (expander: Expander) => string | Expansion;

/** The unit commands of `si-units.ts` and the arguments each takes. */
const UNIT_COMMANDS = { "\\SI": 2, "\\num": 1, "\\unit": 1 } as const;
/** The name the body stands under; no macro of a work and no command of Temml has it. */
const bodyName = (name: string): string => `\\ductura@${name.slice(1)}`;

/** A unit command a macro leaves behind: its arguments are known only once the macro is written out. */
function unitCommand(name: string, count: number): Command {
  return (expander) => {
    // Temml keeps the tokens of an argument in stack order.
    const args = expander.consumeArgs(count).map((arg) => arg.map((t) => t.text).reverse());
    const typed = `${name}${args.map((arg) => `{${arg.join("")}}`).join("")}`;
    const plain = normalizeUnits(typed);
    if (plain === typed) throw new Error("a unit that cannot be read");
    return plain;
  };
}

/** What Temml needs to write out the macros of a work; nothing for a work without them. */
export function workMacros(macros: readonly FormulaMacro[]): Record<string, string | Command> {
  if (macros.length === 0) return {};
  const all: Record<string, string | Command> = {};
  for (const [name, count] of Object.entries(UNIT_COMMANDS)) all[name] = unitCommand(name, count);
  // After the unit commands: a macro of the work with such a name is what the author meant by it.
  for (const { name, args, body } of macros) {
    all[bodyName(name)] = body;
    all[name] = (expander) => {
      // Temml would count only the arguments the body uses; the call carries all it declares.
      const expansion = expander[GET_EXPANSION](bodyName(name));
      if (!expansion) throw new Error("a macro without its body");
      return { tokens: expansion.tokens, numArgs: args };
    };
  }
  return all;
}

/** Whether the work has its own macro with the name of a unit command. */
export const namesUnit = (macros: readonly FormulaMacro[]): boolean =>
  macros.some(({ name }) => Object.hasOwn(UNIT_COMMANDS, name));

/** The bodies of the macros that `tex` calls; a body never calls another macro of the work. */
export function calledBodies(tex: string, macros: readonly FormulaMacro[]): string[] {
  const called = new Set<string>(tex.match(/\\[A-Za-z]+/g));
  return macros.filter(({ name }) => called.has(name)).map(({ body }) => body);
}
