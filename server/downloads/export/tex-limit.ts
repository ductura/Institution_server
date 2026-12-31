// A bound on the size of a formula once Temml has written out its commands, beside Temml's own bound
// on their number (`maxExpand`).

type Token = { readonly text: string };
type Expansion = { readonly tokens: readonly Token[]; readonly numArgs: number };
/** Temml's own name of the step that looks a command up. */
const GET_EXPANSION = "_getExpansion";
/** The part of Temml's macro expander the bound needs; Temml hands it to a macro that is a function. */
type Expander = {
  expansionCount: number;
  consumeArgs(count: number, delimiters?: unknown): Token[][];
  [GET_EXPANSION](name: string): Expansion | null | undefined;
};

/** The tokens all commands of one formula may write together. */
export const MAX_EXPANDED_TOKENS = 20_000;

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
function bound(expander: Expander, limit: number): void {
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
      left -= writtenBy(expansion.tokens, args);
      if (left < 0) throw new Error("the commands of the formula write too much");
    }
    return args;
  };
}

/** The command that carries the bound into Temml; it writes nothing. */
const LIMIT_COMMAND = "\\ductura@limit";

/** The source and the macros that make Temml expand `tex` within `limit`. */
export function limited(tex: string, limit = MAX_EXPANDED_TOKENS) {
  let placed = false;
  const place = (expander: Expander) => {
    if (!placed) {
      bound(expander, limit);
      expander.expansionCount -= 1; // So `maxExpand` still counts the commands of the formula only.
    }
    placed = true;
    return "";
  };
  return { source: `${LIMIT_COMMAND} ${tex}`, macros: { [LIMIT_COMMAND]: place } };
}
