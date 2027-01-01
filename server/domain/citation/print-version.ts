// LEKTA-INACICA-ISPISA (DAN-1684, attack plan Ductus#2102): the version of our own printing of
// citations, notes, bibliography and page setup. A submission records the one it was made under,
// so a later correction of the printing changes no submitted work. A new version is first added to
// the known ones, in the server and in the web; only after both are out does the server record it.

/**
 * The versions this code can print. 2 (IZVOZ-PORAVNANJE-SRV): the page takes the faculty's verified
 * rule of justified text (JUSTIFIED_SINCE). 3 (FAK-4-SRV): the literature and the citations follow
 * the confirmed citation style of the faculty, or the student's choice (FACULTY_STYLE_SINCE).
 */
export const KNOWN_PRINT_VERSIONS: readonly number[] = [1, 2, 3];

/** The first version whose page takes the faculty's rule of justified text. */
export const JUSTIFIED_SINCE = 2;

/** The first version of a submission that is printed in the confirmed style of its faculty. */
export const FACULTY_STYLE_SINCE = 3;

/** The version a submission is made under now, and a work in progress is printed under. */
export const RECORDED_PRINT_VERSION = 1;

export const isKnownPrintVersion = (version: number | null): version is number =>
  version !== null && KNOWN_PRINT_VERSIONS.includes(version);
