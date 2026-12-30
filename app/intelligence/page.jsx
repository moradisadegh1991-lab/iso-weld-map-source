"use client";
import { useMemo, useState } from "react";
import { usePlatform, useProjectData } from "../../lib/client/platform.mjs";
import { usePrefs, useT } from "../../lib/client/prefs.mjs";
import TableKit from "../../components/ui/TableKit";

const IMPACT_PILL = {
  none: "ok",
  float_erosion: "warn",
  critical_breach: "bad",
};

const IMPACT_COLOR = {
  none: "var(--ok)",
  float_erosion: "var(--warn)",
  critical_breach: "var(--bad)",
};

export default function IntelligencePage() {
  const { projectId, contractId, call } = usePlatform();
  const { num, dateTime } = usePrefs();
  const t = useT();
  const { data, error, reload } = useProjectData(
    (id) => `/api/intelligence?projectId=${id}${contractId ? `&contractId=${contractId}` : ""}`,
    [contractId],
  );

  return (
    <div className="page">
      <div className="pagehead">
        <div>
          <h1>{t("int.title")}</h1>
          <span className="sub">{t("int.sub")}</span>
        </div>
      </div>

      {!projectId && <p className="empty-note">{t("int.pickProject")}</p>}
      {error && <p className="err" role="alert">{error}</p>}
      {projectId && !data && !error && <p className="muted">{t("int.loading")}</p>}
      {data && (
        <IntelligenceBody
          key={`${projectId}:${contractId || ""}`}
          projectId={projectId}
          contractId={contractId}
          call={call}
          data={data}
          reload={reload}
          num={num}
          dateTime={dateTime}
          t={t}
        />
      )}
    </div>
  );
}

function IntelligenceBody({ projectId, contractId, call, data, reload, num, dateTime, t }) {
  const [tab, setTab] = useState("blast");
  const [busy, setBusy] = useState("");
  const [err, setErr] = useState("");
  const [msg, setMsg] = useState("");

  const nodes = data.nodes || [];
  const edges = data.edges || [];
  const recentRuns = data.recentRuns || [];
  const silent = data.silentDelays || {
    vendorSlip: { score: 0, tone: "ok", totalLines: 0, slippingLines: 0, avgSlipDays: 0, maxSlipDays: 0, items: [] },
    approvalBottleneck: { tone: "ok", openCount: 0, overdue48hCount: 0, avgWaitHours: 0, maxWaitHours: 0, items: [] },
    welderRepairDrift: { tone: "ok", totalShots: 0, totalRejected: 0, overallRepairRatePct: 0, flaggedWelders: 0, items: [] },
  };
  const swapCatalog = data.swapCatalog || { items: [], spools: [] };
  const perms = data.permissions || { canSwap: false, canRunOfficial: false };

  // Blast Radius / Read-Only What-If state
  const [triggerNodeId, setTriggerNodeId] = useState(() => nodes[0]?.id || "");
  const [delayDays, setDelayDays] = useState(14);
  const [simResult, setSimResult] = useState(null);

  // Smart Material Swap state
  const [swapItemId, setSwapItemId] = useState(() => swapCatalog.items[0]?.id || "");
  const [targetSpoolId, setTargetSpoolId] = useState(() => swapCatalog.spools[0]?.id || "");
  const [neededQty, setNeededQty] = useState("10");
  const [minDonorFloat, setMinDonorFloat] = useState("15");
  const [swapResult, setSwapResult] = useState(null);
  const [confirmSwap, setConfirmSwap] = useState(null);
  const [swapReason, setSwapReason] = useState("");

  async function postApi(body) {
    return call("/api/intelligence", {
      method: "POST",
      body: JSON.stringify({ projectId, contractId: contractId || null, ...body }),
    });
  }

  async function handleRecomputeDag() {
    setBusy("recompute");
    setErr("");
    setMsg("");
    try {
      const r = await postApi({ kind: "recompute-dag" });
      setMsg(t("int.recomputed", { nodes: num(r.nodeCount), edges: num(r.edgeCount), critical: num(r.criticalCount) }));
      await reload();
    } catch (e) {
      setErr(e.message);
    } finally {
      setBusy("");
    }
  }

  async function handleRunBlast(isWhatIf) {
    const targetNode = triggerNodeId || nodes[0]?.id;
    if (!targetNode) return;
    setBusy(isWhatIf ? "whatif" : "official");
    setErr("");
    setMsg("");
    try {
      const r = await postApi({
        kind: isWhatIf ? "what-if" : "blast-radius",
        triggerNodeId: targetNode,
        delayDays: Number(delayDays || 0),
      });
      setSimResult(r.result);
      if (!isWhatIf) {
        setMsg(t("int.savedOfficial", { days: num(r.result?.rfsuSlipDays ?? 0) }));
        await reload();
      }
    } catch (e) {
      setErr(e.message);
    } finally {
      setBusy("");
    }
  }

  async function handleFindSwap(e) {
    e.preventDefault();
    if (!swapItemId) return;
    setBusy("findSwap");
    setErr("");
    setMsg("");
    try {
      const r = await postApi({
        kind: "material-swap-candidates",
        itemId: swapItemId,
        targetSpoolId: targetSpoolId || null,
        neededQty: Number(neededQty || 1),
        minDonorFloatDays: Number(minDonorFloat || 0),
      });
      setSwapResult(r);
    } catch (e2) {
      setErr(e2.message);
    } finally {
      setBusy("");
    }
  }

  async function handleConfirmSwap() {
    if (!confirmSwap || !targetSpoolId || !swapReason.trim()) return;
    setBusy("execSwap");
    setErr("");
    setMsg("");
    try {
      const r = await postApi({
        kind: "execute-material-swap",
        donorReservationId: confirmSwap.donorReservationId,
        targetSpoolId,
        qty: confirmSwap.recommendedTransferQty,
        reason: swapReason.trim(),
      });
      setMsg(t("int.swap.done", { auditId: r.auditEventId || "OK" }));
      setConfirmSwap(null);
      setSwapReason("");
      const refreshed = await postApi({
        kind: "material-swap-candidates",
        itemId: swapItemId,
        targetSpoolId,
        neededQty: Number(neededQty || 1),
        minDonorFloatDays: Number(minDonorFloat || 0),
      });
      setSwapResult(refreshed);
      await reload();
    } catch (e) {
      setErr(e.message);
    } finally {
      setBusy("");
    }
  }

  const targetSpoolObj = useMemo(
    () => swapCatalog.spools.find((s) => s.id === targetSpoolId) || null,
    [swapCatalog.spools, targetSpoolId],
  );

  return (
    <>
      <div className="kpis">
        <div className="kpi">
          <span className="v">{num(nodes.length)}</span>
          <span className="l">{t("int.kpi.nodes")}</span>
        </div>
        <div className={`kpi ${data.criticalCount > 0 ? "bad" : "ok"}`}>
          <span className="v">{num(data.criticalCount || 0)}</span>
          <span className="l">{t("int.kpi.critical")}</span>
        </div>
        <div className={`kpi ${silent.vendorSlip.tone}`}>
          <span className="v">{num(silent.vendorSlip.score)}/100</span>
          <span className="l">{t("int.kpi.vendorSlip")}</span>
        </div>
        <div className={`kpi ${silent.approvalBottleneck.tone}`}>
          <span className="v">{num(silent.approvalBottleneck.openCount)}</span>
          <span className="l">{t("int.kpi.approval")}</span>
        </div>
        <div className={`kpi ${silent.welderRepairDrift.tone}`}>
          <span className="v">{t("int.kpi.pct", { n: num(silent.welderRepairDrift.overallRepairRatePct) })}</span>
          <span className="l">{t("int.kpi.repair")}</span>
        </div>
      </div>

      <div className="row" style={{ justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 8, marginBottom: 12 }}>
        <div className="ptabs no-print" role="tablist" style={{ marginBottom: 0 }}>
          <button role="tab" aria-selected={tab === "blast"} onClick={() => setTab("blast")}>{t("int.tab.blast")}</button>
          <button role="tab" aria-selected={tab === "swap"} onClick={() => setTab("swap")}>{t("int.tab.swap")}</button>
          <button role="tab" aria-selected={tab === "silent"} onClick={() => setTab("silent")}>{t("int.tab.silent")}</button>
        </div>
        {perms.canRunOfficial && (
          <button className="btn ghost" type="button" disabled={busy === "recompute"} onClick={handleRecomputeDag}>
            {t("int.recompute")}
          </button>
        )}
      </div>

      {err && <p className="err" role="alert">{err}</p>}
      {msg && <p className="ok-note" role="status">{msg}</p>}

      {tab === "blast" && (
        <>
          <div className="card">
            <div className="row" style={{ justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 8, marginBottom: 10 }}>
              <h2 style={{ margin: 0 }}>{t("int.tab.blast")}</h2>
              <span className="pill warn">{t("int.sandboxBadge")}</span>
            </div>

            {nodes.length === 0 ? (
              <p className="empty-note">{t("int.noNodes")}</p>
            ) : (
              <div className="row" style={{ gap: 10, alignItems: "end", flexWrap: "wrap" }}>
                <label className="field" style={{ flex: "1 1 280px" }}>
                  <span>{t("int.triggerNode")}</span>
                  <select value={triggerNodeId || nodes[0]?.id || ""} onChange={(e) => setTriggerNodeId(e.target.value)}>
                    {nodes.map((n) => (
                      <option key={n.id} value={n.id}>
                        [{n.node_type}] {n.label} (TF: {n.total_float_days ?? 0}d)
                      </option>
                    ))}
                  </select>
                </label>
                <label className="field" style={{ width: 170 }}>
                  <span>{t("int.delayDays")}</span>
                  <input type="number" min={0} max={365} value={delayDays} onChange={(e) => setDelayDays(Number(e.target.value || 0))} />
                </label>
                <button className="btn" type="button" disabled={!!busy} onClick={() => handleRunBlast(true)}>
                  {t("int.runWhatIf")}
                </button>
                {perms.canRunOfficial && (
                  <button className="btn ghost" type="button" disabled={!!busy} onClick={() => handleRunBlast(false)}>
                    {t("int.saveOfficial")}
                  </button>
                )}
              </div>
            )}
          </div>

          {simResult && (
            <>
              <div className="kpis">
                <div className={`kpi ${IMPACT_PILL[simResult.impactKind] || ""}`}>
                  <span className="v">{t(`int.impact.${simResult.impactKind || "none"}`)}</span>
                  <span className="l">{t("int.col.impact")}</span>
                </div>
                <div className={`kpi ${simResult.rfsuSlipDays > 0 ? "bad" : simResult.impactKind === "float_erosion" ? "warn" : "ok"}`}>
                  <span className="v">{t("int.kpi.days", { n: num(simResult.rfsuSlipDays) })}</span>
                  <span className="l">{t("int.rfsuSlip")}</span>
                </div>
                <div className="kpi">
                  <span className="v">{num((simResult.affectedNodes || []).length)}</span>
                  <span className="l">{t("int.affectedCount")}</span>
                </div>
                <div className="kpi">
                  <span className="v">{num((simResult.affectedSubsystems || []).length)}</span>
                  <span className="l">{t("int.affectedSubsystems")}</span>
                </div>
              </div>

              <div className="card">
                <div className="row" style={{ justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 8, marginBottom: 8 }}>
                  <h2 style={{ margin: 0 }}>{t("int.graphTitle")}</h2>
                  <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
                    <span className="pill ok">{t("int.graphLegendOk")}</span>
                    <span className="pill warn">{t("int.graphLegendErosion")}</span>
                    <span className="pill bad">{t("int.graphLegendBreach")}</span>
                  </div>
                </div>
                <BlastRadiusGraph affectedNodes={simResult.affectedNodes || []} edges={edges} triggerNodeId={simResult.triggerNodeId} />
              </div>

              <div className="card">
                <TableKit name="blast-radius-nodes">
                  <table className="dtable">
                    <thead>
                      <tr>
                        <th>{t("int.col.node")}</th>
                        <th>{t("int.col.type")}</th>
                        <th>{t("int.col.float")}</th>
                        <th>{t("int.col.consumed")}</th>
                        <th>{t("int.col.slip")}</th>
                        <th>{t("int.col.impact")}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {(simResult.affectedNodes || []).map((a) => (
                        <tr key={a.nodeId}>
                          <td>{a.label}</td>
                          <td className="mono sm">{a.nodeType}</td>
                          <td className="mono">{num(a.totalFloatDays)}</td>
                          <td className="mono">{num(a.floatConsumedDays)}</td>
                          <td className="mono"><b>{num(a.slipDays)}</b></td>
                          <td><span className={`pill ${IMPACT_PILL[a.impactKind] || ""}`}>{t(`int.impact.${a.impactKind || "none"}`)}</span></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </TableKit>
              </div>
            </>
          )}

          <div className="card">
            <h2>{t("int.recentRuns")}</h2>
            {recentRuns.length === 0 ? (
              <p className="empty-note">{t("int.noRuns")}</p>
            ) : (
              <TableKit name="blast-runs-history">
                <table className="dtable">
                  <thead>
                    <tr>
                      <th>{t("int.col.date")}</th>
                      <th>{t("int.col.node")}</th>
                      <th>{t("int.delayDays")}</th>
                      <th>{t("int.rfsuSlip")}</th>
                      <th>{t("int.col.impact")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {recentRuns.map((r) => (
                      <tr key={r.id}>
                        <td className="sm">{dateTime(r.created_at)}</td>
                        <td>{r.trigger_label} <span className="mono sm muted">({r.trigger_type})</span></td>
                        <td className="mono">{num(r.delay_days)}</td>
                        <td className="mono"><b>{num(r.rfsu_slip_days)}</b></td>
                        <td><span className={`pill ${IMPACT_PILL[r.impact_kind] || ""}`}>{t(`int.impact.${r.impact_kind || "none"}`)}</span></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </TableKit>
            )}
          </div>
        </>
      )}

      {tab === "swap" && (
        <div className="card">
          <h2>{t("int.swap.title")}</h2>
          <p className="sm muted">{t("int.swap.hint")}</p>
          {!perms.canSwap && <p className="pill warn" style={{ marginBottom: 12 }}>{t("int.swap.noPerm")}</p>}

          <form onSubmit={handleFindSwap} className="row" style={{ gap: 10, alignItems: "end", flexWrap: "wrap", marginBottom: 14 }}>
            <label className="field" style={{ flex: "1 1 220px" }}>
              <span>{t("int.swap.item")}</span>
              <select value={swapItemId} onChange={(e) => setSwapItemId(e.target.value)} required>
                <option value="">—</option>
                {swapCatalog.items.map((it) => (
                  <option key={it.id} value={it.id}>
                    {it.code}{it.mesc_code ? ` · ${it.mesc_code}` : ""} — {it.description} ({it.uom})
                  </option>
                ))}
              </select>
            </label>
            <label className="field" style={{ flex: "1 1 200px" }}>
              <span>{t("int.swap.targetSpool")}</span>
              <select value={targetSpoolId} onChange={(e) => setTargetSpoolId(e.target.value)}>
                <option value="">—</option>
                {swapCatalog.spools.map((sp) => (
                  <option key={sp.id} value={sp.id}>
                    {sp.spool_no}{sp.subsystem_code ? ` (${sp.subsystem_code})` : ""}
                  </option>
                ))}
              </select>
            </label>
            <label className="field" style={{ width: 120 }}>
              <span>{t("int.swap.qty")}</span>
              <input type="number" step="0.001" min="0.001" value={neededQty} onChange={(e) => setNeededQty(e.target.value)} required />
            </label>
            <label className="field" style={{ width: 150 }}>
              <span>{t("int.swap.minFloat")}</span>
              <input type="number" min="0" value={minDonorFloat} onChange={(e) => setMinDonorFloat(e.target.value)} />
            </label>
            <button className="btn" type="submit" disabled={busy === "findSwap" || !swapItemId}>
              {t("int.swap.find")}
            </button>
          </form>

          {swapResult && (
            swapResult.candidates?.length ? (
              <TableKit name="material-swap-candidates">
                <table className="dtable">
                  <thead>
                    <tr>
                      <th>{t("int.swap.donorSpool")}</th>
                      <th>{t("int.swap.donorSub")}</th>
                      <th>{t("int.swap.donorFloat")}</th>
                      <th>{t("int.swap.availQty")}</th>
                      <th>{t("int.swap.recQty")}</th>
                      <th />
                    </tr>
                  </thead>
                  <tbody>
                    {swapResult.candidates.map((c) => (
                      <tr key={c.donorReservationId}>
                        <td className="mono">{c.donorSpoolNo}</td>
                        <td className="mono sm">{c.donorSubsystemCode || "—"}</td>
                        <td><span className="pill ok">{t("int.kpi.days", { n: num(c.donorFloatDays) })}</span></td>
                        <td className="mono">{num(c.availableQty)} {c.uom}</td>
                        <td className="mono"><b>{num(c.recommendedTransferQty)} {c.uom}</b></td>
                        <td>
                          {perms.canSwap && targetSpoolId ? (
                            <button className="btn sm" type="button" onClick={() => { setConfirmSwap(c); setSwapReason(""); }}>
                              {t("int.swap.apply")}
                            </button>
                          ) : (
                            <span className="muted sm">—</span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </TableKit>
            ) : (
              <p className="empty-note">{t("int.swap.noCandidates")}</p>
            )
          )}

          {confirmSwap && (
            <div role="dialog" aria-modal="true" style={{
              position: "fixed", inset: 0, background: "rgba(0,0,0,0.55)", display: "flex",
              alignItems: "center", justifyContent: "center", zIndex: 1000, padding: 16,
            }}>
              <div className="card" style={{ maxWidth: 520, width: "100%", borderColor: "var(--warn)" }}>
                <h2>{t("int.swap.confirmTitle")}</h2>
                <p className="sm">
                  {t("int.swap.confirmBody", {
                    qty: num(confirmSwap.recommendedTransferQty),
                    uom: confirmSwap.uom || "",
                    donor: confirmSwap.donorSpoolNo,
                    float: num(confirmSwap.donorFloatDays),
                    target: targetSpoolObj?.spool_no || targetSpoolId,
                  })}
                </p>
                <label className="field" style={{ marginBottom: 12 }}>
                  <span>{t("int.swap.reason")}</span>
                  <textarea rows={3} value={swapReason} onChange={(e) => setSwapReason(e.target.value)} required />
                </label>
                <div className="row" style={{ gap: 8, justifyContent: "flex-end" }}>
                  <button className="btn ghost" type="button" onClick={() => setConfirmSwap(null)}>{t("int.swap.cancel")}</button>
                  <button className="btn" type="button" disabled={busy === "execSwap" || !swapReason.trim()} onClick={handleConfirmSwap}>
                    {t("int.swap.confirmBtn")}
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      {tab === "silent" && (
        <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
          <div className="card">
            <div className="row" style={{ justifyContent: "space-between", alignItems: "center", gap: 8 }}>
              <h2>{t("int.silent.vendorTitle")}</h2>
              <span className={`pill ${silent.vendorSlip.tone}`}>{num(silent.vendorSlip.score)}/100</span>
            </div>
            <p className="sm muted">
              {t("int.silent.vendorSub", {
                slip: num(silent.vendorSlip.slippingLines),
                total: num(silent.vendorSlip.totalLines),
                avg: num(silent.vendorSlip.avgSlipDays),
                max: num(silent.vendorSlip.maxSlipDays),
              })}
            </p>
            {silent.vendorSlip.items.length === 0 ? (
              <p className="empty-note">{t("int.silent.noVendor")}</p>
            ) : (
              <TableKit name="silent-vendor-slip">
                <table className="dtable">
                  <thead>
                    <tr>
                      <th>{t("int.col.po")}</th>
                      <th>{t("int.col.vendor")}</th>
                      <th>{t("int.col.node")}</th>
                      <th>{t("int.col.promised")}</th>
                      <th>{t("int.col.forecast")}</th>
                      <th>{t("int.col.slip")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {silent.vendorSlip.items.map((r) => (
                      <tr key={r.poLineId}>
                        <td className="mono">{r.poNo}</td>
                        <td>{r.vendorCode} — {r.vendorName}</td>
                        <td className="sm">{r.itemLabel}</td>
                        <td className="mono sm">{r.promisedOn || "—"}</td>
                        <td className="mono sm">{r.forecastOn || "—"}</td>
                        <td><span className={`pill ${r.slipDays >= 21 ? "bad" : "warn"}`}>{t("int.kpi.days", { n: num(r.slipDays) })}</span></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </TableKit>
            )}
          </div>

          <div className="card">
            <div className="row" style={{ justifyContent: "space-between", alignItems: "center", gap: 8 }}>
              <h2>{t("int.silent.approvalTitle")}</h2>
              <span className={`pill ${silent.approvalBottleneck.tone}`}>{t("int.kpi.hours", { n: num(silent.approvalBottleneck.avgWaitHours) })}</span>
            </div>
            <p className="sm muted">
              {t("int.silent.approvalSub", {
                open: num(silent.approvalBottleneck.openCount),
                over: num(silent.approvalBottleneck.overdue48hCount),
                avg: num(silent.approvalBottleneck.avgWaitHours),
              })}
            </p>
            {silent.approvalBottleneck.items.length === 0 ? (
              <p className="empty-note">{t("int.silent.noApproval")}</p>
            ) : (
              <TableKit name="silent-approval-bottleneck">
                <table className="dtable">
                  <thead>
                    <tr>
                      <th>{t("int.col.reqNo")}</th>
                      <th>{t("int.col.node")}</th>
                      <th>{t("int.col.stage")}</th>
                      <th>{t("int.col.wait")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {silent.approvalBottleneck.items.map((r) => (
                      <tr key={r.reportId}>
                        <td className="mono">{r.reportNo}</td>
                        <td>{r.title}</td>
                        <td className="mono">#{num(r.stageSeq)}</td>
                        <td><span className={`pill ${r.waitHours >= 48 ? "bad" : r.waitHours >= 24 ? "warn" : "ok"}`}>{t("int.kpi.hours", { n: num(r.waitHours) })}</span></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </TableKit>
            )}
          </div>

          <div className="card">
            <div className="row" style={{ justifyContent: "space-between", alignItems: "center", gap: 8 }}>
              <h2>{t("int.silent.welderTitle")}</h2>
              <span className={`pill ${silent.welderRepairDrift.tone}`}>{t("int.kpi.pct", { n: num(silent.welderRepairDrift.overallRepairRatePct) })}</span>
            </div>
            <p className="sm muted">
              {t("int.silent.welderSub", {
                rate: num(silent.welderRepairDrift.overallRepairRatePct),
                rej: num(silent.welderRepairDrift.totalRejected),
                tot: num(silent.welderRepairDrift.totalShots),
                flagged: num(silent.welderRepairDrift.flaggedWelders),
              })}
            </p>
            {silent.welderRepairDrift.items.length === 0 ? (
              <p className="empty-note">{t("int.silent.noWelder")}</p>
            ) : (
              <TableKit name="silent-welder-drift">
                <table className="dtable">
                  <thead>
                    <tr>
                      <th>{t("int.col.welder")}</th>
                      <th>{t("int.col.shots")}</th>
                      <th>{t("int.col.rejected")}</th>
                      <th>{t("int.col.repairRate")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {silent.welderRepairDrift.items.map((w) => (
                      <tr key={w.welderId}>
                        <td><span className="mono">{w.stampNo}</span> — {w.name}</td>
                        <td className="mono">{num(w.totalShots)}</td>
                        <td className="mono">{num(w.rejectedShots)}</td>
                        <td><span className={`pill ${w.tone}`}>{t("int.kpi.pct", { n: num(w.repairRatePct) })}</span></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </TableKit>
            )}
          </div>
        </div>
      )}
    </>
  );
}

/**
 * Compact deterministic SVG DAG visualizer for Blast Radius -> RFSU.
 * Layers affected nodes left-to-right by BFS distance from triggerNodeId and
 * color-codes each box by impactKind (Float Erosion = amber, Critical Breach = red).
 */
function BlastRadiusGraph({ affectedNodes = [], edges = [], triggerNodeId }) {
  const layout = useMemo(() => {
    const shown = affectedNodes.slice(0, 28);
    const ids = new Set(shown.map((n) => n.nodeId));
    const relevantEdges = edges.filter((e) => ids.has(e.from_node) && ids.has(e.to_node));

    const depth = new Map([[triggerNodeId, 0]]);
    const queue = [triggerNodeId];
    while (queue.length) {
      const cur = queue.shift();
      const d = depth.get(cur) || 0;
      for (const e of relevantEdges) {
        if (e.from_node === cur && !depth.has(e.to_node)) {
          depth.set(e.to_node, d + 1);
          queue.push(e.to_node);
        }
      }
    }

    const columns = new Map();
    for (const n of shown) {
      const col = depth.get(n.nodeId) ?? 1;
      const list = columns.get(col) || [];
      list.push(n);
      columns.set(col, list);
    }

    const colKeys = [...columns.keys()].sort((a, b) => a - b);
    const boxW = 165;
    const boxH = 54;
    const gapX = 52;
    const gapY = 18;
    const pos = new Map();
    let maxRows = 1;

    colKeys.forEach((ck, ci) => {
      const list = columns.get(ck);
      if (list.length > maxRows) maxRows = list.length;
      list.forEach((n, ri) => {
        pos.set(n.nodeId, {
          ...n,
          x: 16 + ci * (boxW + gapX),
          y: 16 + ri * (boxH + gapY),
        });
      });
    });

    const width = Math.max(480, 32 + colKeys.length * (boxW + gapX));
    const height = Math.max(140, 32 + maxRows * (boxH + gapY));
    return { pos, relevantEdges, width, height, boxW, boxH };
  }, [affectedNodes, edges, triggerNodeId]);

  return (
    <div style={{ overflowX: "auto", paddingBottom: 4 }}>
      <svg width={layout.width} height={layout.height} role="img" aria-label="Blast Radius DAG" style={{ display: "block" }}>
        <defs>
          <marker id="br-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
            <path d="M 0 1 L 10 5 L 0 9 z" fill="var(--muted)" />
          </marker>
        </defs>
        {layout.relevantEdges.map((e) => {
          const a = layout.pos.get(e.from_node);
          const b = layout.pos.get(e.to_node);
          if (!a || !b) return null;
          return (
            <line
              key={e.id}
              x1={a.x + layout.boxW}
              y1={a.y + layout.boxH / 2}
              x2={b.x}
              y2={b.y + layout.boxH / 2}
              stroke="var(--muted)"
              strokeWidth="1.5"
              markerEnd="url(#br-arrow)"
            />
          );
        })}
        {[...layout.pos.values()].map((n) => {
          const stroke = IMPACT_COLOR[n.impactKind] || "var(--rule)";
          const shortLabel = String(n.label || "").slice(0, 22);
          return (
            <g key={n.nodeId} transform={`translate(${n.x},${n.y})`}>
              <rect
                width={layout.boxW}
                height={layout.boxH}
                rx="8"
                fill="var(--surf2)"
                stroke={stroke}
                strokeWidth={n.nodeId === triggerNodeId ? "2.6" : "1.8"}
              />
              <text x="10" y="21" fontSize="11" fontWeight="600" fill="var(--ink)">{shortLabel}</text>
              <text x="10" y="39" fontSize="10" fill="var(--muted)">
                {n.nodeType} · TF:{n.totalFloatDays}d · +{n.slipDays}d
              </text>
            </g>
          );
        })}
      </svg>
    </div>
  );
}
