export const runtime = "nodejs";
export const dynamic = "force-dynamic";

import { authenticate, errorResponse } from "../../../../lib/server/session.mjs";
import { listProjectsForUser, navigationTiles } from "../../../../lib/db/repos/projects.mjs";
import { withProject } from "../../../../lib/db/scope.mjs";
import { visibleContracts } from "../../../../lib/db/repos/users.mjs";
import { companyFormAllowed, formTypes } from "../../../../lib/db/repos/forms.mjs";
import { cleanPrefs } from "../../../../lib/prefs.mjs";

/**
 * Who is signed in, and what they may open: their projects, and in each the
 * contracts they see (the top bar picks a contract), their tiles and the
 * project's handover forms. The shell's first call.
 */
export async function GET(request) {
  try {
    const { db, user, authMode } = await authenticate(request);
    const projects = await listProjectsForUser(db, user.id);
    for (const p of projects) {
      await withProject(db, p.id, async () => {
        p.contracts = await visibleContracts(db, { projectId: p.id, userId: user.id, role: p.role });
        Object.assign(p, await navigationTiles(db, { projectId: p.id, userId: user.id, role: p.role, tiles: p.tiles, contracts: p.contracts }));
        // the project's handover forms: each a tile of the menu and the launchpad
        p.forms = (await formTypes(db, { projectId: p.id, published: true }))
          .filter((f) => f.active && companyFormAllowed(p,f.form_company_id) && (!f.form_contract_id || p.contracts.some((c) => c.id === f.form_contract_id)))
          .map((f) => ({ code: f.code, name: f.name, section: f.section, form_contract_id: f.form_contract_id, form_navigation: f.form_navigation }));
      });
    }
    // the person's own settings (078): the header login path does not load them with the user
    const prefs = user.prefs ?? (await db.query("SELECT prefs FROM app_user WHERE id = $1", [user.id])).rows[0]?.prefs;
    return Response.json({
      user: { id: user.id, email: user.email, displayName: user.display_name, isDeveloper: !!user.is_developer, prefs: cleanPrefs(prefs) },
      projects,
      authMode,
    });
  } catch (e) { return errorResponse(e); }
}
