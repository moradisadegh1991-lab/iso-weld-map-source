#!/usr/bin/env node
/**
 * EPC Platform Asynchronous Background Worker (PR-0.3)
 *
 * Polls PostgreSQL `domain_outbox` and `job_queue` using FOR UPDATE SKIP LOCKED
 * so heavy tasks (OCR, MatView refreshes, CPM/DAG recomputes, Agent sweeps) never
 * block Next.js HTTP handlers or hold web connection pools.
 *
 * Usage:
 *   DATABASE_URL=postgres://... node --import ./tools/register.mjs tools/worker.mjs
 *   DATABASE_URL=postgres://... node --import ./tools/register.mjs tools/worker.mjs --once
 */
import os from "node:os";
import { createClient } from "../lib/db/client.mjs";
import { withProject } from "../lib/db/scope.mjs";
import { claimNextJob, completeJob, failJob, enqueueJob } from "../lib/jobs/queue.mjs";
import { processOutboxBatch } from "../lib/jobs/outbox.mjs";
import { refreshReportingSnapshots } from "../lib/db/repos/reporting-snapshots.mjs";
import { runAgents } from "../lib/agents/orchestrator.mjs";
import { emitAgentEvent } from "../lib/agents/events.mjs";

const ONCE = process.argv.includes("--once");
const POLL_MS = Math.max(500, Number(process.env.WORKER_POLL_MS || 2000));
const WORKER_ID = process.env.WORKER_ID || `${os.hostname()}-${process.pid}`;

let stopping = false;
process.on("SIGINT", () => { stopping = true; });
process.on("SIGTERM", () => { stopping = true; });

async function dispatchJob(db, job) {
  const { project_id: projectId, contract_id: contractId, kind, payload = {} } = job;

  if (kind === "matview_refresh") {
    const refreshed = await refreshReportingSnapshots(db, { concurrently: true, projectId: payload.singleProject ? projectId : null });
    return { refreshed };
  }

  if (kind === "agent_sweep") {
    return withProject(db, projectId, async () => {
      const runs = await runAgents(db, {
        projectId,
        contractId: contractId || null,
        agentCodes: payload.agentCodes || null,
        userId: job.created_by || null,
        triggerKind: payload.triggerKind || "scheduled",
        useLlm: payload.useLlm ?? true,
      });
      return { runs: runs.length, findings: runs.reduce((a, r) => a + (r.findings_count || 0), 0) };
    }, { contractId: contractId || null });
  }

  if (kind === "dag_recompute") {
    const { recomputeProjectDag } = await import("../lib/intelligence/dag-builder.mjs");
    return withProject(db, projectId, () => recomputeProjectDag(db, { projectId, contractId: contractId || null }));
  }

  if (kind === "awp_evaluate") {
    const { evaluateAllIwps } = await import("../lib/db/repos/awp.mjs");
    return withProject(db, projectId, () => evaluateAllIwps(db, { projectId, contractId: contractId || null }));
  }

  if (kind === "dossier_compile" || kind === "dossier_pdfa") {
    const { compileSubsystemDossier } = await import("../lib/dossier/compiler.mjs");
    return withProject(db, projectId, () => compileSubsystemDossier(db, {
      projectId,
      subsystemId: payload.subsystemId,
      revision: payload.revision || "0",
      userId: job.created_by || null,
    }));
  }

  if (kind === "iso_ocr" && payload.mode === "hybrid_5tier") {
    const { runHybridIsoCascade } = await import("../lib/piping/hybrid-orchestrator.mjs");
    const { resolveRuntimeAiRouterConfig, recordAiExtractionAudit, recordProjectBreakerState } = await import("../lib/db/repos/ai-routing.mjs");
    const { createIranDualRouter } = await import("../lib/llm/iran-router.mjs");
    return withProject(db, projectId, async () => {
      const { profile, runtime } = await resolveRuntimeAiRouterConfig(db, { projectId });
      const router = createIranDualRouter(runtime);
      const pdfBytes = payload.pdfBase64 ? Buffer.from(String(payload.pdfBase64), "base64") : null;
      const out = await runHybridIsoCascade({
        pcfText: payload.pcfText || null,
        pdfBytes,
        pageNumber: payload.pageNumber || 1,
        rasterGraph: payload.rasterGraph || null,
        profile,
        router,
        onAuditEvent: (ev) =>
          recordAiExtractionAudit(db, {
            projectId,
            contractId: contractId || null,
            documentId: payload.documentId || null,
            ...ev,
            userId: job.created_by || null,
          }),
      });
      recordProjectBreakerState(projectId, router.getState());
      return {
        resolvedAtTier: out.resolvedAtTier,
        hitlCount: out.hitlQueue?.length || 0,
        verificationCode: out.attestation?.verificationCode || null,
        auditCount: out.auditEvents?.length || 0,
      };
    }, { contractId: contractId || null });
  }

  return { skipped: true, reason: `no handler wired for ${kind} in this worker` };
}

async function handleOutboxEvent(db, ev) {
  // Fan out domain events to Agentic Control Tower + DAG recompute
  await withProject(db, ev.project_id, async () => {
    await emitAgentEvent(db, {
      projectId: ev.project_id,
      contractId: ev.contract_id || null,
      eventType: ev.event_type,
      payload: ev.payload || {},
    }).catch(() => {});

    if (/^(po\.|mtc\.|iso\.|ncr\.|punch\.|activity\.|iwp\.)/.test(ev.event_type)) {
      await enqueueJob(db, {
        projectId: ev.project_id,
        contractId: ev.contract_id || null,
        kind: "dag_recompute",
        dedupeKey: `dag:${ev.project_id}`,
        priority: 60,
        payload: { triggerEvent: ev.event_type },
      });
    }
  });
}

/**
 * Poll every active project inside `withProject(db, projectId, ...)` so that
 * PostgreSQL 16 `FORCE ROW LEVEL SECURITY` on `domain_outbox` and `job_queue`
 * is strictly respected under least-privilege `app_rw` (zero BYPASSRLS needed).
 */
export async function tick(db, { workerId = WORKER_ID } = {}) {
  const { rows: projects } = await db.query(`SELECT id FROM project ORDER BY id ASC`);
  let didWork = false;
  for (const p of projects) {
    const outboxCount = await withProject(db, p.id, (scopedDb) =>
      processOutboxBatch(scopedDb, (ev) => handleOutboxEvent(scopedDb, ev), { limit: 25 }),
    );
    if (outboxCount > 0) didWork = true;

    const job = await withProject(db, p.id, (scopedDb) => claimNextJob(scopedDb, { workerId }));
    if (job) {
      didWork = true;
      try {
        const result = await dispatchJob(db, job);
        await withProject(db, p.id, (scopedDb) => completeJob(scopedDb, { id: job.id, result }));
        console.log(`[worker:${workerId}] DONE ${job.kind} (${job.id})`);
      } catch (e) {
        await withProject(db, p.id, (scopedDb) => failJob(scopedDb, { id: job.id, error: e }));
        console.error(`[worker:${workerId}] FAIL ${job.kind} (${job.id}): ${e?.message || e}`);
      }
    }
  }
  return didWork;
}

const isMain = process.argv[1] && import.meta.url.endsWith(process.argv[1].replace(/\\/g, "/"));
if (isMain) {
  async function main() {
    const db = await createClient({ url: process.env.DATABASE_URL });
    console.log(`[worker:${WORKER_ID}] started (driver=${db.driver}, once=${ONCE})`);
    try {
      do {
        const busy = await tick(db);
        if (ONCE) break;
        if (!busy) await new Promise((r) => setTimeout(r, POLL_MS));
      } while (!stopping);
    } finally {
      await db.close();
      console.log(`[worker:${WORKER_ID}] stopped cleanly`);
    }
  }

  main().catch((e) => {
    console.error("[worker] fatal:", e);
    process.exit(1);
  });
}
