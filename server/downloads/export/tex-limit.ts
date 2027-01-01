// A bound on the size of a formula once Temml has written out its commands, beside Temml's own bound
// on their number (`maxExpand`).

type Token = { readonly text: string };
export type Expansion = { readonly tokens: readonly Token[]; readonly numArgs: number };
/** Temml's own name of the step that looks a command up. */
export const GET_EXPANSION = "_getExpansion";
/** The part of Temml's macro expander the bound needs; Temml hands it to a macro that is a function. */
export type Expander = {
  expansionCount: number;
  consumeArgs(count: number, delimiters?: unknown): Token[][];
  [GET_EXPANSION](name: string): Expansion | null | undefined;
};

/** The tokens all commands of one formula may write together. */
export const MAX_EXPANDED_TOKENS = 50_000;
/** The tokens the commands of all formulas of one work may write together. */
export const MAX_WORK_TOKENS = 500_000;

/** What the formulas of one work may still write; every formula takes from it. */
export type WorkBudget = { left: number };
export const workBudget = (): WorkBudget => ({ left: MAX_WORK_TOKENS });
/** `limit` holds for one formula, `work` for all that share it. */
export type TexLimits = { readonly limit?: number | undefined; readonly work?: WorkBudget };

/** The tokens an expansion writes: its own, with every placeholder replaced by its argument. */
function writtenBy(tokens: readonly Token[], args: readonly (readonly Token[])[]): number {
  let written = tokens.length;
  // The tokens stand in stack order, so the number of a placeholder comes before its `#`.
  for (let i = 1; i < tokens.length; i += 1) {
    const argument = tokens[i]!.text === "#" ? args[Number(tokens[i - 1]!.text) - 1] : undefined;
    if (argument) written += argument.length - 2;
  }
  return written;
}

/** Puts the bound on the expander of one formula; past it the conversion throws. */
function bound(expander: Expander, limit: number, work: WorkBudget): void {
  const getExpansion = expander[GET_EXPANSION].bind(expander);
  const consumeArgs = expander.consumeArgs.bind(expander);
  let left = limit;
  let current: Expansion | null | undefined;
  expander[GET_EXPANSION] = (name) => {
    current = undefined;
    const expansion = getExpansion(name);
    current = expansion;
    return expansion;
  };
  // Temml reads the arguments of an expansion right before it writes it, also when it has none.
  expander.consumeArgs = (count, delimiters) => {
    const expansion = current;
    current = undefined;
    const args = consumeArgs(count, delimiters);
    if (expansion) {
      const written = writtenBy(expansion.tokens, args);
      if (written > Math.min(left, work.left))
        throw new Error("the commands of the formula write too much");
      left -= written;
      work.left -= written;
    }
    return args;
  };
}

/** The command that carries the bound into Temml; it writes nothing. */
const LIMIT_COMMAND = "\\ductura@limit";

/** The source and the macros that make Temml expand `tex` within its limits. */
export function limited(tex: string, limits: TexLimits = {}) {
  const { limit = MAX_EXPANDED_TOKENS, work = workBudget() } = limits;
  let placed = false;
  const place = (expander: Expander) => {
    if (!placed) {
      bound(expander, limit, work);
      expander.expansionCount -= 1; // So `maxExpand` still counts the commands of the formula only.
    }
    placed = true;
    return "";
  };
  return { source: `${LIMIT_COMMAND} ${tex}`, macros: { [LIMIT_COMMAND]: place } };
}
