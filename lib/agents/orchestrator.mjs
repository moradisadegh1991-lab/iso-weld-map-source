/**
 * Agentic AI Orchestrator — Runs contract-scoped EPS/EPC domain agents,
 * manages autonomy policies, deduplicates HITL proposals, optionally enriches
 * executive summaries with the configured LLM router (lib/llm), and enforces
 * deterministic safety gates.
 */
import { AGENT_CATALOG, AGENT_MAP, AUTONOMY_LEVELS } from "./registry.mjs";
import { runEpsScheduleGuardian } from "./eps-schedule-guardian.mjs";
import { runWorkflowSlaWatchdog } from "./workflow-sla-watchdog.mjs";
import { runWorkfrontDailySynthesizer } from "./workfront-daily-synthesizer.mjs";
import { runPipingIntegrityAgent } from "./piping-integrity-agent.mjs";
import { runDocControlGatekeeper } from "./doc-control-gatekeeper.mjs";
import { runMaterialShortagePredictor } from "./material-shortage-predictor.mjs";
import { runMcReadinessCompiler } from "./mc-readiness-compiler.mjs";
import { runCommercialIpcAuditor } from "./commercial-ipc-auditor.mjs";
import { runHseSimopsWatchdog } from "./hse-simops-watchdog.mjs";
import { executeProposalAction, SAFE_AUTO_ACTIONS } from "./executor.mjs";
import { computeAgentEvalMetrics } from "./eval.mjs";
import { createLlmRouter } from "../llm/index.mjs";
import { resolveEndpoints } from "../db/repos/llm-endpoints.mjs";

const bad = (msg) => Object.assign(new Error(msg), { status: 400 });

const RUNNERS = {
  "eps-schedule-guardian": runEpsScheduleGuardian,
  "workflow-sla-watchdog": runWorkflowSlaWatchdog,
  "workfront-daily-synthesizer": runWorkfrontDailySynthesizer,
  "piping-integrity-agent": runPipingIntegrityAgent,
  "doc-control-gatekeeper": runDocControlGatekeeper,
  "material-shortage-predictor": runMaterialShortagePredictor,
  "mc-readiness-compiler": runMcReadinessCompiler,
  "commercial-ipc-auditor": runCommercialIpcAuditor,
  "hse-simops-watchdog": runHseSimopsWatchdog,
};

async function loadPolicies(db, { projectId, contractId = null }) {
  const { rows } = await db.query(
    `SELECT * FROM agent_policy
      WHERE project_id = $1
        AND (($2::uuid IS NULL AND contract_id IS NULL) OR contract_id = $2)`,
    [projectId, contractId || null],
  );
  return new Map(rows.map((r) => [r.agent_code, r]));
}

export async function savePolicy(db, { projectId, contractId = null, agentCode, enabled = true, autonomyLevel = "L2", useLlm = true, config = {}, userId }) {
  if (!AGENT_MAP[agentCode]) throw bad("کد عامل هوشمند معتبر نیست.");
  if (!AUTONOMY_LEVELS[autonomyLevel]) throw bad("سطح خودمختاری باید یکی از L0 تا L3 باشد.");
  const { rows: [existing] } = await db.query(
    `SELECT id FROM agent_policy
      WHERE project_id = $1
        AND (($2::uuid IS NULL AND contract_id IS NULL) OR contract_id = $2)
        AND agent_code = $3`,
    [projectId, contractId || null, agentCode],
  );
  if (existing) {
    const { rows: [updated] } = await db.query(
      `UPDATE agent_policy
          SET enabled = $2, autonomy_level = $3, use_llm = $4, config_json = $5::jsonb, updated_by = $6, updated_at = now()
        WHERE id = $1
      RETURNING *`,
      [existing.id, Boolean(enabled), autonomyLevel, Boolean(useLlm), JSON.stringify(config || {}), userId],
    );
    return updated;
  }
  const { rows: [inserted] } = await db.query(
    `INSERT INTO agent_policy (project_id, contract_id, agent_code, enabled, autonomy_level, use_llm, config_json, updated_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8)
     RETURNING *`,
    [projectId, contractId || null, agentCode, Boolean(enabled), autonomyLevel, Boolean(useLlm), JSON.stringify(config || {}), userId],
  );
  return inserted;
}

export async function listProposals(db, { projectId, contractId = null, status = null, module = null, limit = 50 }) {
  const safeLimit = Math.min(200, Math.max(1, Number(limit) || 50));
  const { rows } = await db.query(
    `SELECT p.*, u.display_name AS decided_by_name
       FROM agent_proposal p
       LEFT JOIN app_user u ON u.id = p.decided_by
      WHERE p.project_id = $1
        AND ($2::uuid IS NULL OR p.contract_id = $2)
        AND ($3::text IS NULL OR p.status = $3)
        AND ($4::text IS NULL OR p.module = $4)
      ORDER BY
        CASE p.status WHEN 'pending' THEN 0 ELSE 1 END ASC,
        CASE p.severity WHEN 'critical' THEN 0 WHEN 'high' THEN 1 WHEN 'medium' THEN 2 ELSE 3 END ASC,
        p.created_at DESC
      LIMIT $5`,
    [projectId, contractId || null, status || null, module || null, safeLimit],
  );
  return rows;
}

export async function listAgentsState(db, { projectId, contractId = null }) {
  const policies = await loadPolicies(db, { projectId, contractId });

  const { rows: recentRuns } = await db.query(
    `SELECT r.*, u.display_name AS triggered_by_name
       FROM agent_run r
       LEFT JOIN app_user u ON u.id = r.triggered_by
      WHERE r.project_id = $1
        AND ($2::uuid IS NULL OR r.contract_id = $2)
      ORDER BY r.started_at DESC
      LIMIT 30`,
    [projectId, contractId || null],
  );

  const { rows: proposalCounts } = await db.query(
    `SELECT agent_code,
            count(*) FILTER (WHERE status = 'pending')::int AS pending_count,
            count(*) FILTER (WHERE status = 'executed')::int AS executed_count,
            count(*) FILTER (WHERE status = 'rejected')::int AS rejected_count,
            count(*) FILTER (WHERE status = 'pending' AND severity IN ('critical','high'))::int AS urgent_count
       FROM agent_proposal
      WHERE project_id = $1
        AND ($2::uuid IS NULL OR contract_id = $2)
      GROUP BY agent_code`,
    [projectId, contractId || null],
  );
  const countMap = new Map(proposalCounts.map((c) => [c.agent_code, c]));
  const lastRunByAgent = new Map();
  for (const r of recentRuns) {
    if (!lastRunByAgent.has(r.agent_code)) lastRunByAgent.set(r.agent_code, r);
  }

  const agents = AGENT_CATALOG.map((meta) => {
    const pol = policies.get(meta.code);
    const cnt = countMap.get(meta.code) || { pending_count: 0, executed_count: 0, rejected_count: 0, urgent_count: 0 };
    const lastRun = lastRunByAgent.get(meta.code) || null;
    return {
      ...meta,
      enabled: pol ? pol.enabled : true,
      autonomyLevel: pol ? pol.autonomy_level : meta.defaultAutonomy,
      useLlm: pol ? pol.use_llm : true,
      pendingCount: cnt.pending_count,
      executedCount: cnt.executed_count,
      rejectedCount: cnt.rejected_count,
      urgentCount: cnt.urgent_count,
      lastRun,
    };
  });

  const scoredRuns = agents.map((a) => a.lastRun?.metrics_json?.healthScore).filter((v) => typeof v === "number");
  const overallHealth = scoredRuns.length
    ? Math.round(scoredRuns.reduce((s, v) => s + v, 0) / scoredRuns.length)
    : null;

  const totals = {
    pending: agents.reduce((s, a) => s + a.pendingCount, 0),
    urgent: agents.reduce((s, a) => s + a.urgentCount, 0),
    executed: agents.reduce((s, a) => s + a.executedCount, 0),
    rejected: agents.reduce((s, a) => s + a.rejectedCount, 0),
  };

  const evalMetrics = await computeAgentEvalMetrics(db, { projectId, contractId });

  return {
    agents,
    autonomyLevels: Object.values(AUTONOMY_LEVELS),
    overallHealth,
    totals,
    evalMetrics,
    recentRuns: recentRuns.slice(0, 15),
  };
}

export async function generateLlmExecutiveNote({ endpoints = {}, agentMeta, summary, proposals }) {
  try {
    const router = createLlmRouter({ endpoints });
    const cat = router.catalogue();
    if (!cat.configured || !proposals?.length) return null;
    const client = router.default;
    const prompt = [
      `تو دستیار هوشمند مدیریت پروژه EPC/EPS نفت و گاز هستی. فقط بر اساس داده‌های قطعی زیر (بدون حدس زدن)، یک توصیه مدیریتی حداکثر ۲ جمله‌ای به فارسی بنویس:`,
      `عامل: ${agentMeta.name}`,
      `خلاصه قطعی: ${summary}`,
      `مهم‌ترین یافته‌ها: ${proposals.slice(0, 3).map((p) => `- [${p.severity}] ${p.title}`).join("\n")}`,
    ].join("\n");
    const res = await client.complete({
      model: cat.defaultModel,
      maxTokens: 180,
      messages: [{ role: "user", content: prompt }],
    });
    const text = String(res?.text || "").trim();
    return text || null;
  } catch {
    return null;
  }
}

async function tryLlmExecutiveNote(db, { projectId, agentMeta, summary, proposals }) {
  const endpoints = await resolveEndpoints(db, { projectId }).catch(() => ({}));
  return generateLlmExecutiveNote({ endpoints, agentMeta, summary, proposals });
}

export async function attachRunLlmNote(db, { projectId, runId, baseSummary, llmNote }) {
  if (!llmNote) return null;
  const finalSummary = `${baseSummary}\nتوصیه هوشمند: ${llmNote}`;
  const { rows: [updated] } = await db.query(
    `UPDATE agent_run SET mode = 'hybrid_llm', summary = $2 WHERE id = $1 AND project_id = $3 RETURNING *`,
    [runId, finalSummary, projectId],
  );
  return updated || null;
}

export async function prepareAgentLlmContext(db, { projectId, contractId = null }) {
  const [endpoints, policies] = await Promise.all([
    resolveEndpoints(db, { projectId }).catch(() => ({})),
    loadPolicies(db, { projectId, contractId }),
  ]);
  return { endpoints, policies, catalog: AGENT_MAP };
}

export async function runAgents(db, { projectId, contractId = null, agentCodes = null, userId = null, triggerKind = "manual", today = undefined, useLlm = true }) {
  const policies = await loadPolicies(db, { projectId, contractId });
  const requested = Array.isArray(agentCodes) && agentCodes.length
    ? agentCodes.filter((c) => RUNNERS[c])
    : AGENT_CATALOG.map((a) => a.code);

  if (requested.length === 0) throw bad("هیچ عامل معتبری برای اجرا انتخاب نشده است.");

  const runs = [];
  for (const code of requested) {
    const meta = AGENT_MAP[code];
    const pol = policies.get(code);
    const enabled = pol ? pol.enabled : true;
    const autonomyLevel = pol ? pol.autonomy_level : meta.defaultAutonomy;
    const allowLlm = Boolean(useLlm && (pol ? pol.use_llm : true));
    if (!enabled && triggerKind !== "manual") continue;

    const { rows: [runRow] } = await db.query(
      `INSERT INTO agent_run (project_id, contract_id, agent_code, trigger_kind, status, triggered_by)
       VALUES ($1, $2, $3, $4, 'running', $5)
       RETURNING *`,
      [projectId, contractId || null, code, triggerKind, userId],
    );

    try {
      const cfg = pol?.config_json && typeof pol.config_json === "object" ? pol.config_json : {};
      const result = await RUNNERS[code](db, { ...cfg, projectId, contractId, today });
      let finalSummary = result.summary;
      let mode = "deterministic";

      if (allowLlm && result.proposals.length > 0) {
        const llmNote = await tryLlmExecutiveNote(db, { projectId, agentMeta: meta, summary: result.summary, proposals: result.proposals });
        if (llmNote) {
          finalSummary = `${result.summary}\nتوصیه هوشمند: ${llmNote}`;
          mode = "hybrid_llm";
        }
      }

      let proposalsCreated = 0;
      if (autonomyLevel !== "L0") {
        for (const p of result.proposals) {
          // Deduplicate against existing pending proposal with same fingerprint in same contract
          const { rows: [existing] } = await db.query(
            `SELECT id FROM agent_proposal
              WHERE project_id = $1
                AND (($2::uuid IS NULL AND contract_id IS NULL) OR contract_id = $2)
                AND agent_code = $3
                AND fingerprint = $4
                AND status = 'pending'
              LIMIT 1`,
            [projectId, contractId || null, code, p.fingerprint],
          );

          if (existing) {
            await db.query(
              `UPDATE agent_proposal
                  SET run_id = $2, severity = $3, title = $4, summary = $5, rationale = $6,
                      evidence_json = $7::jsonb, action_type = $8, action_payload = $9::jsonb, updated_at = now()
                WHERE id = $1`,
              [existing.id, runRow.id, p.severity, p.title, p.summary, p.rationale || null, JSON.stringify(p.evidence || []), p.actionType || "advisory_only", JSON.stringify(p.actionPayload || {})],
            );
          } else {
            const { rows: [inserted] } = await db.query(
              `INSERT INTO agent_proposal
                 (project_id, contract_id, run_id, agent_code, module, fingerprint, severity, autonomy_level,
                  title, summary, rationale, evidence_json, action_type, action_payload, status)
               VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12::jsonb, $13, $14::jsonb, 'pending')
               RETURNING *`,
              [
                projectId, contractId || null, runRow.id, code, p.module || meta.module, p.fingerprint,
                p.severity || "medium", autonomyLevel, p.title, p.summary, p.rationale || null,
                JSON.stringify(p.evidence || []), p.actionType || "advisory_only", JSON.stringify(p.actionPayload || {}),
              ],
            );
            proposalsCreated += 1;

            // L3 Guarded Auto-Execute for safe, auditable actions (works both manually and in scheduled worker sweeps)
            if (autonomyLevel === "L3" && SAFE_AUTO_ACTIONS.has(inserted.action_type)) {
              try {
                const execRes = await executeProposalAction(db, { projectId, proposal: inserted, userId: userId || null });
                await db.query(
                  `UPDATE agent_proposal
                      SET status = 'executed', execution_result = $2::jsonb,
                          decided_by = $3, decided_at = now(), decision_note = 'اجرای خودکار کنترل‌شده (L3)', updated_at = now()
                    WHERE id = $1`,
                  [inserted.id, JSON.stringify(execRes), userId || null],
                );
              } catch {
                // Keep as pending for human review if auto-execution fails
              }
            }
          }
        }
      }

      const { rows: [doneRun] } = await db.query(
        `UPDATE agent_run
            SET status = 'completed', mode = $2, findings_count = $3, proposals_created = $4,
                summary = $5, metrics_json = $6::jsonb, finished_at = now()
          WHERE id = $1
        RETURNING *`,
        [runRow.id, mode, result.findingsCount, proposalsCreated, finalSummary, JSON.stringify(result.metrics || {})],
      );
      runs.push(doneRun);
    } catch (err) {
      const { rows: [failedRun] } = await db.query(
        `UPDATE agent_run
            SET status = 'failed', error_text = $2, finished_at = now()
          WHERE id = $1
        RETURNING *`,
        [runRow.id, String(err?.message || err)],
      );
      runs.push(failedRun);
    }
  }

  return runs;
}
