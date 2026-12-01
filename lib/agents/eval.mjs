/**
 * Agentic Eval & Human Supervision Telemetry (Phase E)
 *
 * Measures real production quality of the Agentic AI layer per contract:
 *   - Human Acceptance Rate (executed / (executed + rejected))
 *   - Average Human Supervision Response Time (minutes)
 *   - Run Reliability & Hybrid LLM Enrichment Ratio
 *   - Per-agent precision breakdown to detect noisy rules early
 */

export async function computeAgentEvalMetrics(db, { projectId, contractId = null }) {
  const { rows: [propAgg] } = await db.query(
    `SELECT count(*)::int AS total_proposals,
            count(*) FILTER (WHERE status = 'pending')::int AS pending,
            count(*) FILTER (WHERE status = 'executed')::int AS executed,
            count(*) FILTER (WHERE status = 'rejected')::int AS rejected,
            count(*) FILTER (WHERE status = 'executed' AND decision_note LIKE '%(L3)%')::int AS auto_executed,
            round(avg(EXTRACT(EPOCH FROM (decided_at - created_at)) / 60.0)
              FILTER (WHERE decided_at IS NOT NULL))::int AS avg_decision_minutes
       FROM agent_proposal
      WHERE project_id = $1
        AND ($2::uuid IS NULL OR contract_id = $2)`,
    [projectId, contractId || null],
  );

  const { rows: [runAgg] } = await db.query(
    `SELECT count(*)::int AS total_runs,
            count(*) FILTER (WHERE status = 'completed')::int AS completed_runs,
            count(*) FILTER (WHERE status = 'failed')::int AS failed_runs,
            count(*) FILTER (WHERE mode = 'hybrid_llm')::int AS llm_runs,
            count(*) FILTER (WHERE trigger_kind LIKE 'event:%')::int AS event_runs,
            count(*) FILTER (WHERE trigger_kind = 'scheduled')::int AS scheduled_runs
       FROM agent_run
      WHERE project_id = $1
        AND ($2::uuid IS NULL OR contract_id = $2)`,
    [projectId, contractId || null],
  );

  const { rows: byAgent } = await db.query(
    `SELECT agent_code,
            count(*) FILTER (WHERE status = 'executed')::int AS executed,
            count(*) FILTER (WHERE status = 'rejected')::int AS rejected,
            count(*) FILTER (WHERE status = 'pending')::int AS pending
       FROM agent_proposal
      WHERE project_id = $1
        AND ($2::uuid IS NULL OR contract_id = $2)
      GROUP BY agent_code
      ORDER BY agent_code ASC`,
    [projectId, contractId || null],
  );

  const decided = (propAgg?.executed || 0) + (propAgg?.rejected || 0);
  const acceptanceRatePct = decided > 0 ? Math.round(((propAgg.executed || 0) / decided) * 1000) / 10 : null;
  const totalRuns = runAgg?.total_runs || 0;
  const runSuccessRatePct = totalRuns > 0 ? Math.round(((runAgg.completed_runs || 0) / totalRuns) * 1000) / 10 : null;

  return {
    totalProposals: propAgg?.total_proposals || 0,
    decidedProposals: decided,
    executedProposals: propAgg?.executed || 0,
    rejectedProposals: propAgg?.rejected || 0,
    autoExecutedProposals: propAgg?.auto_executed || 0,
    acceptanceRatePct,
    avgDecisionMinutes: propAgg?.avg_decision_minutes ?? null,
    totalRuns,
    completedRuns: runAgg?.completed_runs || 0,
    failedRuns: runAgg?.failed_runs || 0,
    runSuccessRatePct,
    llmEnrichedRuns: runAgg?.llm_runs || 0,
    eventTriggeredRuns: runAgg?.event_runs || 0,
    scheduledRuns: runAgg?.scheduled_runs || 0,
    byAgent: byAgent.map((r) => {
      const d = (r.executed || 0) + (r.rejected || 0);
      return {
        agentCode: r.agent_code,
        executed: r.executed || 0,
        rejected: r.rejected || 0,
        pending: r.pending || 0,
        acceptanceRatePct: d > 0 ? Math.round(((r.executed || 0) / d) * 1000) / 10 : null,
      };
    }),
  };
}
