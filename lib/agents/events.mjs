/**
 * Event-Driven Agentic Hook Dispatcher (Phase E)
 *
 * Maps real domain mutations (planning updates, workflow actions, HSE permits,
 * NDT recordings, transmittals, POs, punches/NCRs, payment statements) to the
 * exact specialized agents so the platform reacts autonomously in real time
 * without blocking or breaking the triggering user transaction.
 */
import { runAgents } from "./orchestrator.mjs";

export const EVENT_AGENT_MAP = {
  "planning.updated": ["eps-schedule-guardian"],
  "requirement.changed": ["eps-schedule-guardian"],
  "report.created": ["workflow-sla-watchdog", "workfront-daily-synthesizer"],
  "report.signed": ["workflow-sla-watchdog", "workfront-daily-synthesizer"],
  "hse.permit.changed": ["hse-simops-watchdog"],
  "ndt.recorded": ["piping-integrity-agent"],
  "doc.transmittal.changed": ["doc-control-gatekeeper"],
  "procurement.po.changed": ["material-shortage-predictor"],
  "quality.punch_or_ncr.changed": ["mc-readiness-compiler"],
  "commercial.statement.changed": ["commercial-ipc-auditor"],
};

/**
 * Triggers subscribed agents for a domain event. Never throws into the caller's
 * business transaction; returns `{ ok, event, runs, error? }`.
 */
export async function emitAgentEvent(db, { projectId, contractId = null, event, userId = null, today = undefined, useLlm = false }) {
  const agentCodes = EVENT_AGENT_MAP[event];
  if (!agentCodes || agentCodes.length === 0) {
    return { ok: true, event, runs: [], skipped: true };
  }
  try {
    const runs = await runAgents(db, {
      projectId,
      contractId,
      agentCodes,
      userId,
      triggerKind: `event:${event}`,
      today,
      useLlm,
    });
    return { ok: true, event, runs };
  } catch (err) {
    return { ok: false, event, runs: [], error: String(err?.message || err) };
  }
}
