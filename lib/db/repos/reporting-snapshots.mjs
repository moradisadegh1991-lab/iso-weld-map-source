/**
 * Reporting Materialized View Refresh Helper (PR-0.2, migration 156).
 *
 * Because base tables enforce FORCE ROW LEVEL SECURITY and reporting.fact_weld
 * uses security_invoker = true:
 *   - Multi-project production refresh MUST run under a dedicated maintenance
 *     role with BYPASSRLS (never app_rw).
 *   - Single-project refresh (or dev/test under a non-superuser owner) may pass
 *     `{ projectId }` so app.project_id is set during the refresh pass.
 */
const MATVIEWS = [
  "reporting.mv_fact_weld",
  "reporting.mv_spool_stage",
  "reporting.mv_subsystem_readiness",
];

export async function refreshReportingSnapshots(db, { concurrently = true, projectId = null } = {}) {
  const runRefresh = async (conn) => {
    if (projectId) await conn.query("SELECT set_config('app.project_id', $1, false)", [String(projectId)]);
    try {
      const refreshed = [];
      for (const mv of MATVIEWS) {
        const t0 = Date.now();
        if (concurrently) {
          try {
            await conn.query(`REFRESH MATERIALIZED VIEW CONCURRENTLY ${mv}`);
          } catch (e) {
            // First refresh on a WITH NO DATA matview cannot use CONCURRENTLY
            if (/has not been populated|CONCURRENTLY/i.test(String(e?.message || ""))) {
              await conn.query(`REFRESH MATERIALIZED VIEW ${mv}`);
            } else {
              throw e;
            }
          }
        } else {
          await conn.query(`REFRESH MATERIALIZED VIEW ${mv}`);
        }
        const { rows: [{ n }] } = await conn.query(`SELECT count(*)::int AS n FROM ${mv}`);
        refreshed.push({ view: mv, ms: Date.now() - t0, rows: n });
      }
      return refreshed;
    } finally {
      if (projectId) await conn.query("SELECT set_config('app.project_id', '', false)").catch(() => {});
    }
  };

  if (db.scope && projectId) return db.scope({ project: projectId, role: null }, runRefresh);
  return runRefresh(db);
}
