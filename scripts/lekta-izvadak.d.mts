export const SAMPLE_PROFILES: string[];
export function sha256Of(path: string): string;
export function draftEntries(draft: unknown): Record<string, unknown[]>;
export function findSource(lektaDir: string, sourceId: string): string;
export function status(s: unknown): "potvrdeno" | "nepotvrdeno";
export function buildPackage(o: {
  lektaDir: string;
  commit: string;
  profil: string;
  draftPath: string;
  entries: Record<string, unknown>[];
}): Record<string, any>;
export function buildForProfile(lektaDir: string, commit: string, profil: string): Record<string, any>;
