// LM-POPRAVI-SRV in the dev fake: Lekta's repair in the editor, one switch per faculty, off by
// default. The fake has one faculty (INSTITUTION) and no application administrator account kind,
// so the operator account ("operater") stands in for it, as in app-admin.me.get; every other
// account is 403 on the list and the change. Any signed-in account reads its own faculty's
// setting. Invented data only.
import type { Handlers } from "./server.ts";
import { INSTITUTION } from "./state.ts";

const crossSite = (site: string | undefined) => site !== undefined && site !== "same-origin";

export const LEKTA_EDITOR_REPAIR_HANDLERS: Handlers = {
  "app-admin.lekta-editor-repair.get": ({ state, account, header }) => {
    if (crossSite(header("sec-fetch-site"))) return { error: "forbidden" };
    if (account === null) return { error: "unauthorized" };
    if (account.key !== "operater") return { error: "forbidden" };
    const repair = state.lektaEditorRepair;
    return {
      status: 200,
      headers: { "cache-control": "no-store" },
      body: {
        faculties: [
          {
            slug: INSTITUTION.slug,
            displayName: INSTITUTION.displayName,
            enabled: repair?.enabled ?? false,
            changedAt: repair?.changedAt ?? null,
          },
        ],
      },
    };
  },
  "app-admin.lekta-editor-repair.put": ({ state, account, params, body, now }) => {
    if (account === null) return { error: "unauthorized" };
    if (account.key !== "operater") return { error: "forbidden" };
    if (params.slug !== INSTITUTION.slug) return { error: "invalid_input" };
    if (state.lektaEditorRepair?.enabled !== body.enabled) {
      state.lektaEditorRepair = { enabled: body.enabled, changedAt: now.toISOString() };
    }
    return { status: 204 };
  },
  "lekta.editor-repair.get": ({ state, account, header }) => {
    if (crossSite(header("sec-fetch-site"))) return { error: "forbidden" };
    if (account === null) return { error: "unauthorized" };
    const repair = state.lektaEditorRepair;
    return {
      status: 200,
      headers: { "cache-control": "no-store" },
      body: { enabled: repair?.enabled ?? false, changedAt: repair?.changedAt ?? null },
    };
  },
};
