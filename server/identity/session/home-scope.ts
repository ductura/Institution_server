/**
 * The scope of the home institution of a login (IDE-F1-SRV-AAI-SCOPE; Daniel
 * 17. 12. 2026., Ductus#2074 c.7807481355): the part after `@` of the
 * AAI@EduHr attribute eduPersonScopedAffiliation (`student@fakultet.example`),
 * released alongside hrEduPersonAffiliation. It is kept with the session and
 * the person as an opaque institution tag (identity.open_session, fourteen
 * arguments): nothing here maps it to an institution or a profile.
 * schacHomeOrganization is not released by AAI@EduHr, so it is not read.
 *
 * Only the verified claims of the provider are read, never a value of the
 * request, so the person cannot choose it. An unknown or empty scope is
 * null and never refuses the login:
 * - a member counts only as `<value>@<scope>` with a value of the eduPerson
 *   vocabulary (eduPerson 201602, eduPersonAffiliation);
 * - the scope is a lower-case DNS name of at least two labels, as
 *   identity.institution.aai_home_org; ASCII case and edge blanks are
 *   folded as affiliation.ts folds a home organisation;
 * - when the members name two or more different scopes, none is picked.
 */

/** The eduPersonAffiliation values (eduPerson 201602) a scoped member may carry. */
export const SCOPED_AFFILIATION_VALUES: readonly string[] = Object.freeze([
  "faculty",
  "student",
  "staff",
  "alum",
  "member",
  "affiliate",
  "employee",
  "library-walk-in",
]);

// As affiliation.ts in external/srce-auth, which this area does not import
// (docs/server-map.md §2): a multi-valued attribute of plain strings with no
// controls, separators, invisible format characters or lone surrogates.
const MAX_MEMBERS = 32;
const MAX_CHARS = 255;
const UNSAFE = /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u;
/** The CHECK of identity.session.home_scope and identity.user_account.home_scope. */
const DNS_NAME = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/;
const MAX_SCOPE_CHARS = 253;

type Claims = Readonly<Record<string, unknown>>;

function membersOf(value: unknown): string[] {
  const members: unknown = typeof value === "string" ? [value] : value;
  if (!Array.isArray(members) || members.length > MAX_MEMBERS) return [];
  const out: string[] = [];
  for (let i = 0; i < members.length; i += 1) {
    // A hole or a value that is not a plain string makes the whole attribute unreadable.
    if (!Object.hasOwn(members, i)) return [];
    const member: unknown = members[i];
    if (typeof member !== "string") return [];
    if (member !== "" && !UNSAFE.test(member) && [...member].length <= MAX_CHARS) out.push(member);
  }
  return out;
}

/** The scope of one member, or undefined. */
function scopeOf(member: string): string | undefined {
  const at = member.lastIndexOf("@");
  if (at <= 0 || !SCOPED_AFFILIATION_VALUES.includes(member.slice(0, at))) return undefined;
  const scope = member
    .slice(at + 1)
    .replace(/^[ \t\r\n]+|[ \t\r\n]+$/g, "")
    .toLowerCase();
  return scope.length <= MAX_SCOPE_CHARS && DNS_NAME.test(scope) ? scope : undefined;
}

/**
 * The home scope the verified claims give, or null. `userinfo`, when present,
 * must name the subject of the ID token (OIDC Core 5.3.2) and its attributes
 * take precedence, as identityFromClaims in external/srce-auth merges them.
 */
export function homeScopeFromClaims(idToken: Claims, userinfo?: Claims): string | null {
  if (userinfo !== undefined && userinfo.sub !== idToken.sub) return null;
  const merged: Claims = { ...idToken, ...userinfo };
  const scopes = new Set<string>();
  for (const member of membersOf(merged.eduPersonScopedAffiliation)) {
    const scope = scopeOf(member);
    if (scope !== undefined) scopes.add(scope);
  }
  if (scopes.size !== 1) return null;
  const [only] = scopes;
  return only ?? null;
}
