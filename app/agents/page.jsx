"use client";
import { useMemo, useState } from "react";
import Link from "next/link";
import { usePlatform, useProjectData } from "../../lib/client/platform.mjs";
import { usePrefs } from "../../lib/client/prefs.mjs";
import TableKit from "../../components/ui/TableKit";

const SEVERITY_LABELS = {
  critical: { label: "بحرانی", pill: "bad" },
  high: { label: "فوری", pill: "warn" },
  medium: { label: "متوسط", pill: "" },
  low: { label: "اطلاعاتی", pill: "ok" },
};

const STATUS_LABELS = {
  pending: "در انتظار تأیید انسان",
  executed: "تأیید و اجرا شده",
  approved: "تأیید شده",
  rejected: "رد شده",
  expired: "منقضی",
};

const ACTION_LABELS = {
  create_activity_comment: "ثبت اقدام پیگیری روی فعالیت PMS",
  send_notification: "ارسال اعلان یادآوری به امضاکنندگان مرحله",
  draft_daily_summary: "تأیید پیش‌نویس خلاصه اجرایی روزانه",
  advisory_only: "تأیید مشاهده و ثبت در سوابق نظارتی",
};

const MODULE_LABELS = {
  eps: "برنامه‌ریزی و EPS/PMS",
  workflow: "گردش‌کار و میز کار",
  workfront: "جبهه کاری و اجرا",
  piping: "پایپینگ، جوشکاری و NDT",
  documents: "کنترل مدارک و MDR",
  procurement: "تدارکات، خرید و متریال",
  completions: "تکمیل، کیفیت و MC",
  commercial: "قرارداد، بودجه و صورت‌وضعیت",
  hse: "ایمنی HSE و SIMOPS",
};

export default function AgentsControlTowerPage() {
  const { projectId, contractId, call } = usePlatform();
  const { dateTime, num } = usePrefs();
  const { data, error, reload } = useProjectData((id) => `/api/agents?projectId=${id}&contractId=${contractId || ""}`);

  return (
    <div className="page">
      <div className="pagehead">
        <div>
          <h1>برج کنترل هوشمند EPS/EPC (نظارت انسانی)</h1>
          <span className="sub">
            عامل‌های هوشمند به‌صورت خودکار پایش، تحلیل و پیش‌نویس‌سازی می‌کنند؛ تصمیم و تأیید نهایی با ناظر انسانی است.
          </span>
        </div>
      </div>
      {!projectId && <p className="empty-note">ابتدا یک پروژه انتخاب کنید.</p>}
      {error && <p className="err" role="alert">{error}</p>}
      {projectId && !data && !error && <p className="muted">در حال بارگذاری وضعیت عامل‌های هوشمند…</p>}
      {data && (
        <ControlTowerBody
          key={`${projectId}:${contractId}`}
          projectId={projectId}
          contractId={contractId}
          call={call}
          data={data}
          reload={reload}
          dateTime={dateTime}
          num={num}
        />
      )}
    </div>
  );
}

function ControlTowerBody({ projectId, contractId, call, data, reload, dateTime, num }) {
  const [busy, setBusy] = useState("");
  const [msg, setMsg] = useState("");
  const [err, setErr] = useState("");
  const [statusFilter, setStatusFilter] = useState("pending");
  const [moduleFilter, setModuleFilter] = useState("all");
  const [severityFilter, setSeverityFilter] = useState("all");
  const [search, setSearch] = useState("");
  const [selectedIds, setSelectedIds] = useState(() => new Set());
  const [notes, setNotes] = useState({});
  const [expandedEvidence, setExpandedEvidence] = useState({});

  const proposals = useMemo(() => {
    const q = search.trim().toLowerCase();
    return (data.proposals || []).filter((p) => {
      if (statusFilter !== "all" && p.status !== statusFilter) return false;
      if (moduleFilter !== "all" && p.module !== moduleFilter) return false;
      if (severityFilter !== "all" && p.severity !== severityFilter) return false;
      if (q && !`${p.title || ""} ${p.summary || ""} ${p.agent_code || ""}`.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [data.proposals, statusFilter, moduleFilter, severityFilter, search]);

  const pendingShown = useMemo(() => proposals.filter((p) => p.status === "pending"), [proposals]);

  async function postJson(url, body) {
    return call(url, { method: "POST", body: JSON.stringify(body) });
  }

  async function handleRun(agentCode = null) {
    setBusy(agentCode || "all");
    setErr("");
    setMsg("");
    try {
      const res = await postJson("/api/agents", {
        projectId,
        contractId: contractId || null,
        kind: "run",
        agentCode,
      });
      const created = (res.runs || []).reduce((s, r) => s + (r.proposals_created || 0), 0);
      const findings = (res.runs || []).reduce((s, r) => s + (r.findings_count || 0), 0);
      setMsg(`تحلیل هوشمند با موفقیت انجام شد: ${num(findings)} یافته بررسی و ${num(created)} پیشنهاد جدید در صف نظارت ثبت شد.`);
      await reload();
    } catch (e) {
      setErr(e.message);
    } finally {
      setBusy("");
    }
  }

  async function handlePolicyUpdate(agent, patch) {
    setBusy(`policy:${agent.code}`);
    setErr("");
    setMsg("");
    try {
      await postJson("/api/agents", {
        projectId,
        contractId: contractId || null,
        kind: "policy",
        agentCode: agent.code,
        enabled: patch.enabled ?? agent.enabled,
        autonomyLevel: patch.autonomyLevel ?? agent.autonomyLevel,
        useLlm: patch.useLlm ?? agent.useLlm,
      });
      setMsg(`تنظیمات عامل «${agent.name}» به‌روزرسانی شد.`);
      await reload();
    } catch (e) {
      setErr(e.message);
    } finally {
      setBusy("");
    }
  }

  async function handleDecision(proposalId, decision) {
    setBusy(`prop:${proposalId}`);
    setErr("");
    setMsg("");
    try {
      await postJson("/api/agents/proposals", {
        projectId,
        contractId: contractId || null,
        proposalId,
        decision,
        note: notes[proposalId] || null,
      });
      setSelectedIds((prev) => { const n = new Set(prev); n.delete(proposalId); return n; });
      setMsg(decision === "approve" ? "پیشنهاد تأیید و اقدام متناظر با موفقیت اجرا شد." : "پیشنهاد رد شد و در تاریخچه ثبت گردید.");
      await reload();
    } catch (e) {
      setErr(e.message);
    } finally {
      setBusy("");
    }
  }

  async function handleBulkDecision(decision) {
    const ids = [...selectedIds].filter((id) => pendingShown.some((p) => p.id === id));
    if (!ids.length) return;
    setBusy(`bulk:${decision}`);
    setErr("");
    setMsg("");
    try {
      const res = await postJson("/api/agents/proposals", {
        projectId,
        contractId: contractId || null,
        proposalIds: ids,
        decision,
      });
      setSelectedIds(new Set());
      setMsg(decision === "approve" ? `${num(res.count)} پیشنهاد تأیید و اجرا شد.` : `${num(res.count)} پیشنهاد رد شد.`);
      await reload();
    } catch (e) {
      setErr(e.message);
    } finally {
      setBusy("");
    }
  }

  const health = data.overallHealth;
  const totals = data.totals || { pending: 0, urgent: 0, executed: 0, rejected: 0 };
  const evalMetrics = data.evalMetrics || null;
  const allPendingSelected = pendingShown.length > 0 && pendingShown.every((p) => selectedIds.has(p.id));

  return (
    <div style={{ display: "grid", gap: "1rem" }}>
      {msg && <p className="okmsg" role="status">{msg}</p>}
      {err && <p className="err" role="alert">{err}</p>}

      {/* KPI & Action Strip */}
      <div className="card" style={{ display: "flex", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: "1rem" }}>
        <div style={{ display: "flex", flexWrap: "wrap", gap: "1.5rem", alignItems: "center" }}>
          <div>
            <div className="muted sm">شاخص سلامت هوشمند قرارداد</div>
            <div className="mono" style={{ fontSize: "1.5rem", fontWeight: 700, color: health == null ? "inherit" : health >= 80 ? "var(--ok)" : health >= 55 ? "var(--warn)" : "var(--bad)" }}>
              {health == null ? "—" : `${num(health)} / ۱۰۰`}
            </div>
          </div>
          <div>
            <div className="muted sm">در انتظار تأیید انسان</div>
            <div className="mono" style={{ fontSize: "1.35rem", fontWeight: 700 }}>{num(totals.pending)}</div>
          </div>
          <div>
            <div className="muted sm">هشدار بحرانی / فوری</div>
            <div className="mono" style={{ fontSize: "1.35rem", fontWeight: 700, color: totals.urgent > 0 ? "var(--bad)" : "inherit" }}>{num(totals.urgent)}</div>
          </div>
          <div>
            <div className="muted sm">اقدامات اجراشده</div>
            <div className="mono" style={{ fontSize: "1.35rem", fontWeight: 700, color: "var(--ok)" }}>{num(totals.executed)}</div>
          </div>
          {evalMetrics && (
            <>
              <div>
                <div className="muted sm">نرخ پذیرش انسانی</div>
                <div className="mono" style={{ fontSize: "1.35rem", fontWeight: 700 }}>
                  {evalMetrics.acceptanceRatePct == null ? "—" : `${num(evalMetrics.acceptanceRatePct)}٪`}
                </div>
              </div>
              <div>
                <div className="muted sm">پایداری اجراها</div>
                <div className="mono" style={{ fontSize: "1.35rem", fontWeight: 700 }}>
                  {evalMetrics.runSuccessRatePct == null ? "—" : `${num(evalMetrics.runSuccessRatePct)}٪`}
                </div>
              </div>
              {evalMetrics.avgDecisionMinutes != null && (
                <div>
                  <div className="muted sm">میانگین زمان تصمیم</div>
                  <div className="mono" style={{ fontSize: "1.35rem", fontWeight: 700 }}>{num(evalMetrics.avgDecisionMinutes)} دقیقه</div>
                </div>
              )}
            </>
          )}
        </div>
        {data.canDecide && (
          <button
            type="button"
            className="btn"
            disabled={!!busy}
            onClick={() => handleRun(null)}
            data-agents-run-all
          >
            {busy === "all" ? "در حال اجرای عامل‌ها…" : "اجرای اسکن هوشمند تمام عامل‌ها"}
          </button>
        )}
      </div>

      {/* Specialized Agents Grid */}
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(290px, 1fr))", gap: "1rem" }}>
        {(data.agents || []).map((agent) => {
          const score = agent.lastRun?.metrics_json?.healthScore;
          return (
            <div key={agent.code} className="card" style={{ display: "flex", flexDirection: "column", justifyContent: "space-between", gap: "0.75rem", opacity: agent.enabled === false ? 0.65 : 1 }}>
              <div>
                <div className="row" style={{ justifyContent: "space-between", alignItems: "center", gap: 8 }}>
                  <strong>{agent.name}</strong>
                  <span className={`pill ${score == null ? "" : score >= 80 ? "ok" : score >= 55 ? "warn" : "bad"}`}>
                    {score != null ? `سلامت ${num(score)}` : agent.autonomyLevel}
                  </span>
                </div>
                <p className="muted sm" style={{ margin: "6px 0 8px" }}>{agent.description}</p>
                <ul className="sm" style={{ margin: 0, paddingInlineStart: "1.1rem", opacity: 0.9 }}>
                  {(agent.capabilities || []).map((c) => <li key={c}>{c}</li>)}
                </ul>
                {agent.lastRun?.summary && (
                  <div className="sm" style={{ marginTop: 10, padding: "8px 10px", borderRadius: 6, background: "var(--surf2)", whiteSpace: "pre-line" }}>
                    <div><strong>آخرین اجرا ({agent.lastRun.mode === "hybrid_llm" ? "قطعی + LLM" : "موتور قطعی"}):</strong></div>
                    <div>{agent.lastRun.summary}</div>
                  </div>
                )}
              </div>

              <div style={{ display: "flex", flexDirection: "column", gap: 8, borderTop: "1px solid var(--rule)", paddingTop: 10 }}>
                <div className="row" style={{ gap: 12, flexWrap: "wrap", alignItems: "center" }}>
                  <label className="sm" style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
                    <input
                      type="checkbox"
                      checked={agent.enabled !== false}
                      disabled={!data.canManagePolicy || !!busy}
                      onChange={(e) => handlePolicyUpdate(agent, { enabled: e.target.checked })}
                    />
                    فعال
                  </label>
                  <label className="sm" style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
                    <input
                      type="checkbox"
                      checked={agent.useLlm !== false}
                      disabled={!data.canManagePolicy || !!busy}
                      onChange={(e) => handlePolicyUpdate(agent, { useLlm: e.target.checked })}
                    />
                    تحلیل LLM
                  </label>
                </div>
                <div className="row" style={{ justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                  <div className="field" style={{ flex: 1, minWidth: 140 }}>
                    <select
                      aria-label={`سطح خودمختاری ${agent.name}`}
                      value={agent.autonomyLevel}
                      disabled={!data.canManagePolicy || !!busy}
                      onChange={(e) => handlePolicyUpdate(agent, { autonomyLevel: e.target.value })}
                    >
                      {(data.autonomyLevels || []).map((lvl) => (
                        <option key={lvl.code} value={lvl.code}>{lvl.code} — {lvl.label}</option>
                      ))}
                    </select>
                  </div>
                  {data.canDecide && (
                    <button
                      type="button"
                      className="btn ghost sm"
                      disabled={!!busy}
                      onClick={() => handleRun(agent.code)}
                    >
                      {busy === agent.code ? "در حال اجرا…" : "اجرای عامل"}
                    </button>
                  )}
                </div>
              </div>
            </div>
          );
        })}
      </div>

      {/* HITL Approval Queue */}
      <div className="card">
        <div className="row" style={{ justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 10, marginBottom: 12 }}>
          <div>
            <h2 style={{ margin: 0 }}>صف نظارت و تأیید انسانی (HITL Proposal Queue)</h2>
            <span className="muted sm">
              هر پیشنهاد شامل شواهد قطعی پایگاه داده است و با تأیید شما روی ماژول مقصد اجرا می‌شود.
            </span>
          </div>
          <div className="row" style={{ gap: 6, flexWrap: "wrap", alignItems: "center" }}>
            <div className="field"><input type="search" placeholder="جستجو در پیشنهادها…" value={search} onChange={(e) => setSearch(e.target.value)} /></div>
            <div className="field">
              <select aria-label="فیلتر وضعیت" value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
                <option value="pending">در انتظار تأیید ({num(totals.pending)})</option>
                <option value="executed">تأیید و اجرا شده ({num(totals.executed)})</option>
                <option value="rejected">رد شده ({num(totals.rejected)})</option>
                <option value="all">همه وضعیت‌ها</option>
              </select>
            </div>
            <div className="field">
              <select aria-label="فیلتر شدت" value={severityFilter} onChange={(e) => setSeverityFilter(e.target.value)}>
                <option value="all">همه شدت‌ها</option>
                <option value="critical">بحرانی</option>
                <option value="high">فوری</option>
                <option value="medium">متوسط</option>
                <option value="low">اطلاعاتی</option>
              </select>
            </div>
            <div className="field">
              <select aria-label="فیلتر ماژول" value={moduleFilter} onChange={(e) => setModuleFilter(e.target.value)}>
                <option value="all">همه ماژول‌ها</option>
                {Object.entries(MODULE_LABELS).map(([k, lbl]) => <option key={k} value={k}>{lbl}</option>)}
              </select>
            </div>
          </div>
        </div>

        {data.canDecide && pendingShown.length > 0 && (
          <div className="row" style={{ gap: 8, alignItems: "center", marginBottom: 10, flexWrap: "wrap" }}>
            <label className="sm" style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
              <input
                type="checkbox"
                checked={allPendingSelected}
                onChange={(e) => setSelectedIds(e.target.checked ? new Set(pendingShown.map((p) => p.id)) : new Set())}
              />
              انتخاب همهٔ موارد در انتظار ({num(pendingShown.length)})
            </label>
            {selectedIds.size > 0 && (
              <>
                <button type="button" className="btn sm" disabled={!!busy} onClick={() => handleBulkDecision("approve")}>
                  تأیید و اجرای {num(selectedIds.size)} مورد
                </button>
                <button type="button" className="btn ghost sm" disabled={!!busy} onClick={() => handleBulkDecision("reject")}>
                  رد {num(selectedIds.size)} مورد
                </button>
              </>
            )}
          </div>
        )}

        {proposals.length === 0 ? (
          <p className="empty-note">
            موردی با فیلتر انتخاب‌شده وجود ندارد. برای کشف ریسک‌ها و پیشنهادهای جدید، «اجرای اسکن هوشمند تمام عامل‌ها» را بزنید.
          </p>
        ) : (
          <div style={{ display: "grid", gap: "0.75rem" }}>
            {proposals.map((p) => {
              const sev = SEVERITY_LABELS[p.severity] || SEVERITY_LABELS.medium;
              const showEv = !!expandedEvidence[p.id];
              const targetPage = p.action_payload?.targetPage || null;
              return (
                <div key={p.id} style={{ border: "1px solid var(--rule)", borderRadius: 8, padding: "12px 14px", display: "grid", gap: 8 }}>
                  <div className="row" style={{ justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
                    <div className="row" style={{ alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                      {p.status === "pending" && data.canDecide && (
                        <input
                          type="checkbox"
                          aria-label={`انتخاب ${p.title}`}
                          checked={selectedIds.has(p.id)}
                          onChange={(e) => setSelectedIds((prev) => {
                            const next = new Set(prev);
                            if (e.target.checked) next.add(p.id); else next.delete(p.id);
                            return next;
                          })}
                        />
                      )}
                      <span className={`pill ${sev.pill}`}>{sev.label}</span>
                      <span className="pill">{MODULE_LABELS[p.module] || p.module}</span>
                      <strong>{p.title}</strong>
                    </div>
                    <span className="muted sm">
                      {STATUS_LABELS[p.status] || p.status} · <span className="mono">{dateTime(p.created_at)}</span>
                    </span>
                  </div>

                  <p style={{ margin: 0, fontSize: 13.5, whiteSpace: "pre-line" }}>{p.summary}</p>
                  {p.rationale && <p className="muted sm" style={{ margin: 0 }}><strong>تحلیل و پیشنهاد:</strong> {p.rationale}</p>}

                  <div className="row" style={{ justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
                    <span className="muted sm">اقدام قابل اجرا: <strong>{ACTION_LABELS[p.action_type] || p.action_type}</strong></span>
                    <div className="row" style={{ gap: 6 }}>
                      {targetPage && <Link href={targetPage} className="btn ghost sm">باز کردن ماژول مقصد</Link>}
                      <button
                        type="button"
                        className="btn ghost sm"
                        onClick={() => setExpandedEvidence((prev) => ({ ...prev, [p.id]: !prev[p.id] }))}
                      >
                        {showEv ? "بستن شواهد" : `مشاهده شواهد (${num((p.evidence_json || []).length)})`}
                      </button>
                    </div>
                  </div>

                  {showEv && (
                    <pre style={{ margin: 0, padding: 10, borderRadius: 6, background: "var(--surf2)", fontSize: 12, overflowX: "auto", direction: "ltr", textAlign: "left" }}>
                      {JSON.stringify(p.evidence_json || [], null, 2)}
                    </pre>
                  )}

                  {p.status === "pending" && data.canDecide && (
                    <div className="row" style={{ gap: 8, alignItems: "center", flexWrap: "wrap", paddingTop: 8, borderTop: "1px dashed var(--rule)" }}>
                      <div className="field" style={{ flex: "1 1 220px" }}>
                        <input
                          type="text"
                          placeholder="یادداشت ناظر (اختیاری)…"
                          value={notes[p.id] || ""}
                          onChange={(e) => setNotes((prev) => ({ ...prev, [p.id]: e.target.value }))}
                        />
                      </div>
                      <button
                        type="button"
                        className="btn sm"
                        disabled={!!busy}
                        onClick={() => handleDecision(p.id, "approve")}
                      >
                        {busy === `prop:${p.id}` ? "در حال اجرا…" : "تأیید و اجرا"}
                      </button>
                      <button
                        type="button"
                        className="btn ghost sm"
                        disabled={!!busy}
                        onClick={() => handleDecision(p.id, "reject")}
                      >
                        رد پیشنهاد
                      </button>
                    </div>
                  )}

                  {p.status !== "pending" && (
                    <div className="muted sm">
                      تعیین تکلیف توسط <strong>{p.decided_by_name || "سیستم"}</strong> در {p.decided_at ? dateTime(p.decided_at) : "—"}
                      {p.decision_note ? ` — یادداشت: ${p.decision_note}` : ""}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Recent Runs Audit Table */}
      {(data.recentRuns || []).length > 0 && (
        <div className="card">
          <h2>تاریخچه اجرای عامل‌ها (Audit Trail)</h2>
          <div className="tablewrap">
            <TableKit name="agents-audit-runs">
              <table className="dtable sm">
                <thead>
                  <tr>
                    <th>عامل</th>
                    <th>حالت اجرا</th>
                    <th>یافته‌ها</th>
                    <th>پیشنهاد جدید</th>
                    <th>اجراکننده</th>
                    <th>زمان</th>
                  </tr>
                </thead>
                <tbody>
                  {data.recentRuns.map((r) => (
                    <tr key={r.id}>
                      <td className="mono">{r.agent_code}</td>
                      <td>{r.mode === "hybrid_llm" ? "قطعی + LLM" : "موتور قطعی"}</td>
                      <td className="mono">{num(r.findings_count)}</td>
                      <td className="mono">{num(r.proposals_created)}</td>
                      <td>{r.triggered_by_name || "سیستم"}</td>
                      <td className="mono">{dateTime(r.started_at)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </TableKit>
          </div>
        </div>
      )}
    </div>
  );
}
