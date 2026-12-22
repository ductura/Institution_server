// A string whose length limits count characters (code points), as JSON Schema
// defines minLength and maxLength and as the database (char_length) counts them.
// Type.String() counts UTF-16 units instead, so 200 emoji are 400 long and a value
// the database accepted would be refused in the answer (503 for the whole list).
// The published document is the same as for Type.String() with these limits.
// For responses only: the validators generated for requests cannot call a kind.
import { Kind, type TUnsafe, Type, TypeRegistry } from "@sinclair/typebox";

const CHARACTERS = "ductura:Characters";

type Limits = { readonly minLength: number; readonly maxLength: number };

TypeRegistry.Set<Limits>(CHARACTERS, (schema, value) => {
  if (typeof value !== "string") return false;
  // A character is one or two units, so a longer text is refused without counting it.
  if (value.length < schema.minLength || value.length > 2 * schema.maxLength) return false;
  const length = [...value].length;
  return length >= schema.minLength && length <= schema.maxLength;
});

export function characters(minLength: number, maxLength: number): TUnsafe<string> {
  return Type.Unsafe<string>({ [Kind]: CHARACTERS, minLength, maxLength, type: "string" });
}
