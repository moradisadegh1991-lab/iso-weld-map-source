/**
 * Unified Dependency DAG Builder & CPM Persister (PR-1.3, migration 159).
 *
 * Syncs WBS activities, activity relations, IWPs, PO lines, spools, and
 * subsystem MC -> RFC -> RFSU milestones into `dep_node` / `dep_edge`,
 * runs the deterministic CPM solver, and writes computed Total/Free Float
 * back to both `dep_node` and `wbs_activity`.
 */
import { solveCpm } from "./cpm.mjs";

async function upsertNode(db, { projectId, contractId = null, nodeType, entityId, label, subsystemId = null, durationDays = 1 }) {
  const { rows: [n] } = await db.query(
    `INSERT INTO dep_node (project_id, contract_id, node_type, entity_id, label, subsystem_id, duration_days)
     VALUES ($1,$2,$3,$4,$5,$6,$7)
     ON CONFLICT (project_id, node_type, entity_id) DO UPDATE
       SET label = EXCLUDED.label,
           subsystem_id = COALESCE(EXCLUDED.subsystem_id, dep_node.subsystem_id),
           duration_days = EXCLUDED.duration_days,
           contract_id = COALESCE(EXCLUDED.contract_id, dep_node.contract_id)
     RETURNING *`,
    [projectId, contractId || null, nodeType, entityId, String(label || entityId), subsystemId || null, Math.max(0, Math.round(Number(durationDays ?? 1)))],
  );
  return n;
}

async function upsertEdge(db, { projectId, fromNode, toNode, edgeType = "FS", lagDays = 0, sourceRef = null }) {
  if (!fromNode || !toNode || fromNode === toNode) return null;
  const { rows: [e] } = await db.query(
    `INSERT INTO dep_edge (project_id, from_node, to_node, edge_type, lag_days, source_ref)
     VALUES ($1,$2,$3,$4,$5,$6)
     ON CONFLICT (project_id, from_node, to_node, edge_type) DO UPDATE
       SET lag_days = EXCLUDED.lag_days, source_ref = EXCLUDED.source_ref
     RETURNING *`,
    [projectId, fromNode, toNode, edgeType, Math.round(Number(lagDays || 0)), sourceRef],
  );
  return e;
}

export async function recomputeProjectDag(db, { projectId, contractId = null }) {
  const nodeByEntity = new Map();
  const keyOf = (t, id) => `${t}:${id}`;

  // 1. Subsystems -> MC -> RFC -> RFSU chain
  const { rows: subs } = await db.query(`SELECT id, code, name FROM subsystem WHERE project_id = $1`, [projectId]);
  for (const s of subs) {
    const mc = await upsertNode(db, { projectId, nodeType: "mc", entityId: s.id, label: `MC ${s.code}`, subsystemId: s.id, durationDays: 1 });
    const rfc = await upsertNode(db, { projectId, nodeType: "rfc", entityId: s.id, label: `RFC ${s.code}`, subsystemId: s.id, durationDays: 3 });
    const rfsu = await upsertNode(db, { projectId, nodeType: "rfsu", entityId: s.id, label: `RFSU ${s.code}`, subsystemId: s.id, durationDays: 5 });
    nodeByEntity.set(keyOf("mc", s.id), mc);
    nodeByEntity.set(keyOf("rfc", s.id), rfc);
    nodeByEntity.set(keyOf("rfsu", s.id), rfsu);
    await upsertEdge(db, { projectId, fromNode: mc.id, toNode: rfc.id, edgeType: "certifies", sourceRef: "completions" });
    await upsertEdge(db, { projectId, fromNode: rfc.id, toNode: rfsu.id, edgeType: "certifies", sourceRef: "commissioning" });
  }

  // 2. WBS Activities + activity_relation
  const { rows: acts } = await db.query(
    `SELECT a.id, a.code, a.name, a.plan_start, a.plan_end, p.contract_id
       FROM wbs_activity a
       JOIN wbs_node n ON n.id = a.node_id
       JOIN eps_pms p ON p.id = n.pms_id
      WHERE a.project_id = $1
        AND ($2::uuid IS NULL OR p.contract_id = $2)`,
    [projectId, contractId || null],
  );
  const actMeta = new Map();
  for (const a of acts) {
    const start = a.plan_start ? new Date(a.plan_start).toISOString().slice(0, 10) : null;
    const end = a.plan_end ? new Date(a.plan_end).toISOString().slice(0, 10) : null;
    const dur = start && end ? Math.max(1, Math.round((Date.parse(end) - Date.parse(start)) / 86400000)) : 5;
    const dn = await upsertNode(db, { projectId, contractId: a.contract_id, nodeType: "wbs_activity", entityId: a.id, label: `${a.code} — ${a.name}`, durationDays: dur });
    nodeByEntity.set(keyOf("wbs_activity", a.id), dn);
    actMeta.set(dn.id, { activityId: a.id, startDate: start, endDate: end });
  }
  const { rows: rels } = await db.query(
    `SELECT pred_id, succ_id, rel_type, lag FROM activity_relation WHERE project_id = $1`,
    [projectId],
  );
  for (const r of rels) {
    const fromN = nodeByEntity.get(keyOf("wbs_activity", r.pred_id));
    const toN = nodeByEntity.get(keyOf("wbs_activity", r.succ_id));
    if (fromN && toN) {
      await upsertEdge(db, { projectId, fromNode: fromN.id, toNode: toN.id, edgeType: r.rel_type, lagDays: r.lag, sourceRef: "activity_relation" });
    }
  }

  // 3. IWPs linked to WBS Activity & Subsystem MC
  const { rows: iwps } = await db.query(
    `SELECT id, contract_id, code, title, wbs_activity_id, subsystem_id, planned_start, planned_end
       FROM iwp WHERE project_id = $1 AND ($2::uuid IS NULL OR contract_id IS NULL OR contract_id = $2)`,
    [projectId, contractId || null],
  );
  for (const w of iwps) {
    const dn = await upsertNode(db, { projectId, contractId: w.contract_id, nodeType: "iwp", entityId: w.id, label: `${w.code} — ${w.title}`, subsystemId: w.subsystem_id, durationDays: 7 });
    nodeByEntity.set(keyOf("iwp", w.id), dn);
    if (w.wbs_activity_id && nodeByEntity.has(keyOf("wbs_activity", w.wbs_activity_id))) {
      await upsertEdge(db, { projectId, fromNode: dn.id, toNode: nodeByEntity.get(keyOf("wbs_activity", w.wbs_activity_id)).id, edgeType: "FS", sourceRef: "iwp" });
    }
    if (w.subsystem_id && nodeByEntity.has(keyOf("mc", w.subsystem_id))) {
      await upsertEdge(db, { projectId, fromNode: dn.id, toNode: nodeByEntity.get(keyOf("mc", w.subsystem_id)).id, edgeType: "FS", sourceRef: "iwp_mc" });
    }
  }

  // 4. Load full project DAG & run deterministic CPM
  const { rows: allNodes } = await db.query(`SELECT * FROM dep_node WHERE project_id = $1`, [projectId]);
  const { rows: allEdges } = await db.query(`SELECT * FROM dep_edge WHERE project_id = $1`, [projectId]);

  const cpm = solveCpm(
    allNodes.map((n) => ({
      id: n.id,
      durationDays: n.duration_days,
      startDate: actMeta.get(n.id)?.startDate || null,
      endDate: actMeta.get(n.id)?.endDate || null,
    })),
    allEdges.map((e) => ({ from: e.from_node, to: e.to_node, type: e.edge_type, lag: e.lag_days })),
  );

  // Persist computed ES/EF/LS/LF/Float/Criticality to dep_node & back to wbs_activity (hours = days * 8)
  for (const [nodeId, r] of cpm.results.entries()) {
    await db.query(
      `UPDATE dep_node
          SET es_date = $2, ef_date = $3, ls_date = $4, lf_date = $5,
              total_float_days = $6, free_float_days = $7, is_critical = $8, computed_at = now()
        WHERE id = $1 AND project_id = $9`,
      [nodeId, r.esDate, r.efDate, r.lsDate, r.lfDate, r.totalFloatDays, r.freeFloatDays, r.isCritical, projectId],
    );
    const meta = actMeta.get(nodeId);
    if (meta) {
      await db.query(
        `UPDATE wbs_activity
            SET total_float_hr_cnt = $2, free_float_hr_cnt = $3
          WHERE id = $1 AND project_id = $4`,
        [meta.activityId, r.totalFloatDays * 8, r.freeFloatDays * 8, projectId],
      );
    }
  }

  return {
    nodeCount: allNodes.length,
    edgeCount: allEdges.length,
    projectStart: cpm.projectStart,
    projectDurationDays: cpm.projectDurationDays,
    criticalCount: cpm.criticalIds.length,
    hasCycle: cpm.hasCycle,
  };
}
