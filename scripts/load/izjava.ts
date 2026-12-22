// The student's declaration of the load scenarios "rok" and "pisci" (declaration-v1.md, "Predaja uvjetovana
// izjavom"). Pure, so k6 loads it and the unit test runs it: nothing here sends a request, and
// the imports are types only.
import type { DeclarationPutBody } from "../../server/domain/declaration/index.ts";

/** The part of student.declaration-second.get the scenario reads. */
export type DeclarationState = {
  submitted: boolean;
  state: string;
  version: number;
  currentForm: { formId: string; formVersion: number; formSha256: string } | null;
};

/**
 * The confirmation of an invented student's own work without AI, bound to `revision`.
 * Null when there is nothing to confirm: submitted, already confirmed or no form yet.
 */
export function declarationToConfirm(
  { submitted, state, version, currentForm }: DeclarationState,
  revision: number,
): DeclarationPutBody | null {
  if (submitted || state === "confirmed" || currentForm === null) return null;
  const { formId, formVersion, formSha256 } = currentForm;
  return {
    baseVersion: version,
    revision,
    form: { formId, formVersion, formSha256 },
    ownWork: { confirmed: true },
    humanHelp: { received: false, entries: [] },
    ai: { use: "not_used", declaredTools: [], attachments: [], externalAttachmentIds: [] },
    confirm: true,
  };
}
