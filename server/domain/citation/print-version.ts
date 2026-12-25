// LEKTA-INACICA-ISPISA (DAN-1684, attack plan Ductus#2102): the version of our own printing of
// citations, notes, bibliography and page setup. A submission records the one it was made under,
// so a later correction of the printing changes no submitted work. A new version is first added to
// the known ones, in the server and in the web; only after both are out does the server record it.

/** The versions this code can print. */
export const KNOWN_PRINT_VERSIONS: readonly number[] = [1];

/** The version a submission is made under now, and a work in progress is printed under. */
export const RECORDED_PRINT_VERSION = 1;

export const isKnownPrintVersion = (version: number | null): version is number =>
  version !== null && KNOWN_PRINT_VERSIONS.includes(version);
