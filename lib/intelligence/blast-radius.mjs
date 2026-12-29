/**
 * Deterministic Blast Radius -> RFSU & What-If Simulator (PR-1.3).
 *
 * Propagates any delay on any DAG node downstream to RFSU milestones,
 * distinguishing:
 *   - `none`: no downstream impact
 *   - `float_erosion`: delay <= Total Float (consumes slack, RFSU date holds)
 *   - `critical_breach`: delay > Total Float (directly slips RFSU by `delay - float`)
 */

/**
 * Pure deterministic Blast Radius propagation over an in-memory DAG snapshot.
 */
export function computeBlastRadius({ nodes = [], edges = [], triggerNodeId, delayDays }) {
  const delay = Math.max(0, Math.round(Number(delayDays || 0)));
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const trigger = byId.get(triggerNodeId);
  if (!trigger || delay === 0) {
    return {
      triggerNodeId,
      delayDays: delay,
      impactKind: "none",
      rfsuSlipDays: 0,
      affectedNodes: [],
      affectedSubsystems: [],
    };
  }

  const adj = new Map();
  for (const e of edges) {
    const list = adj.get(e.from_node || e.from) || [];
    list.push(e.to_node || e.to);
    adj.set(e.from_node || e.from, list);
  }

  // BFS downstream reachability from triggerNodeId
  const visited = new Set([triggerNodeId]);
  const queue = [triggerNodeId];
  while (queue.length) {
    const cur = queue.shift();
    for (const next of adj.get(cur) || []) {
      if (!visited.has(next)) {
        visited.add(next);
        queue.push(next);
      }
    }
  }

  const affectedNodes = [];
  const subMap = new Map();
  let maxRfsuSlip = 0;
  let anyErosion = false;

  for (const id of visited) {
    const n = byId.get(id);
    if (!n) continue;
    const tf = n.total_float_days != null ? Number(n.total_float_days) : 0;
    const slipDays = Math.max(0, delay - Math.max(0, tf));
    const floatConsumed = Math.min(delay, Math.max(0, tf));
    const nodeImpact = slipDays > 0 ? "critical_breach" : delay > 0 ? "float_erosion" : "none";
    if (nodeImpact === "float_erosion") anyErosion = true;
    if (slipDays > maxRfsuSlip) maxRfsuSlip = slipDays;

    affectedNodes.push({
      nodeId: n.id,
      nodeType: n.node_type,
      entityId: n.entity_id,
      label: n.label,
      subsystemId: n.subsystem_id || null,
      totalFloatDays: tf,
      floatConsumedDays: floatConsumed,
      slipDays,
      impactKind: nodeImpact,
    });

    if (n.subsystem_id) {
      const prev = subMap.get(n.subsystem_id) || { subsystemId: n.subsystem_id, maxSlipDays: 0, affectedCount: 0, impactKind: "none" };
      prev.affectedCount += 1;
      if (slipDays > prev.maxSlipDays) prev.maxSlipDays = slipDays;
      prev.impactKind = prev.maxSlipDays > 0 ? "critical_breach" : "float_erosion";
      subMap.set(n.subsystem_id, prev);
    }
  }

  const impactKind = maxRfsuSlip > 0 ? "critical_breach" : anyErosion ? "float_erosion" : "none";
  return {
    triggerNodeId,
    triggerLabel: trigger.label,
    delayDays: delay,
    impactKind,
    rfsuSlipDays: maxRfsuSlip,
    affectedNodes,
    affectedSubsystems: [...subMap.values()].sort((a, b) => b.maxSlipDays - a.maxSlipDays),
  };
}

/**
 * Run Blast Radius (or non-destructive What-If) against the persisted project DAG.
 */
export async function runBlastRadius(db, { projectId, contractId = null, triggerNodeId, delayDays, isWhatIf = false, swapCandidates = [], userId = null }) {
  const { rows: nodes } = await db.query(`SELECT * FROM dep_node WHERE project_id = $1`, [projectId]);
  const { rows: edges } = await db.query(`SELECT * FROM dep_edge WHERE project_id = $1`, [projectId]);
  const result = computeBlastRadius({ nodes, edges, triggerNodeId, delayDays });

  if (isWhatIf) {
    return { ...result, isWhatIf: true, swapCandidates };
  }

  const { rows: [saved] } = await db.query(
    `INSERT INTO blast_radius_run
       (project_id, contract_id, trigger_node, delay_days, is_what_if, impact_kind, rfsu_slip_days,
        affected_nodes, affected_subsystems, swap_candidates, created_by)
     VALUES ($1,$2,$3,$4,false,$5,$6,$7::jsonb,$8::jsonb,$9::jsonb,$10)
     RETURNING *`,
    [
      projectId,
      contractId || null,
      triggerNodeId,
      result.delayDays,
      result.impactKind,
      result.rfsuSlipDays,
      JSON.stringify(result.affectedNodes),
      JSON.stringify(result.affectedSubsystems),
      JSON.stringify(swapCandidates || []),
      userId || null,
    ],
  );
  return { ...result, id: saved.id, isWhatIf: false, swapCandidates };
}
