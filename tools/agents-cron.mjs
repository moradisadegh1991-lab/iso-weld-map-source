#!/usr/bin/env node
/**
 * Scheduled Agentic AI Sweep Runner (`npm run agents:sweep`)
 *
 * Designed to be triggered by cron / systemd timer (e.g., hourly or daily).
 * Iterates over every active project and its open contracts under PostgreSQL RLS
 * (`withProject`) and executes all enabled agents with `triggerKind: "scheduled"`.
 */
import { getDb } from "../lib/server/db.mjs";
import { withProject } from "../lib/db/scope.mjs";
import { runAgents } from "../lib/agents/orchestrator.mjs";

export async function runScheduledSweep(db, { useLlm = false, today = undefined } = {}) {
  const { rows: projects } = await db.query("SELECT id, code, name FROM project ORDER BY created_at ASC");
  const report = [];

  for (const proj of projects) {
    const entry = { projectId: proj.id, projectCode: proj.code, contracts: [] };
    await withProject(db, proj.id, async () => {
      const { rows: contracts } = await db.query(
        "SELECT id, contract_no FROM contract WHERE project_id = $1 AND status <> 'closed' ORDER BY created_at ASC",
        [proj.id],
      );
      if (contracts.length === 0) {
        const runs = await runAgents(db, { projectId: proj.id, contractId: null, triggerKind: "scheduled", today, useLlm });
        entry.contracts.push({ contractId: null, contractNo: null, runsCount: runs.length, proposalsCreated: runs.reduce((s, r) => s + (r.proposals_created || 0), 0) });
      } else {
        for (const c of contracts) {
          const runs = await runAgents(db, { projectId: proj.id, contractId: c.id, triggerKind: "scheduled", today, useLlm });
          entry.contracts.push({ contractId: c.id, contractNo: c.contract_no, runsCount: runs.length, proposalsCreated: runs.reduce((s, r) => s + (r.proposals_created || 0), 0) });
        }
      }
    });
    report.push(entry);
  }
  return report;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const db = await getDb();
  const useLlm = process.env.AGENTS_SWEEP_LLM === "true";
  const summary = await runScheduledSweep(db, { useLlm });
  console.log(JSON.stringify({ ok: true, sweptAt: new Date().toISOString(), projects: summary }, null, 2));
  process.exit(0);
}
