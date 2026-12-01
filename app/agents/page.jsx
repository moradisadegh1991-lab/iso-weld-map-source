"use client";
import { useMemo, useState } from "react";
import { usePlatform, useProjectData } from "../../lib/client/platform.mjs";
import { usePrefs } from "../../lib/client/prefs.mjs";

const SEVERITY_LABELS = {
  critical: { label: "بحرانی", color: "#dc2626", bg: "rgba(220,38,38,0.12)" },
  high: { label: "فوری", color: "#ea580c", bg: "rgba(234,88,12,0.12)" },
  medium: { label: "متوسط", color: "#ca8a04", bg: "rgba(202,138,4,0.12)" },
  low: { label: "اطلاعاتی", color: "#2563eb", bg: "rgba(37,99,235,0.12)" },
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
  const { projectId, contractId } = usePlatform();
  const { dateTime } = usePrefs();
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
      {error && <p className="err" role="alert">{error}</p>}
      {!data && !error && <p className="muted">در حال بارگذاری وضعیت عامل‌های هوشمند…</p>}
      {data && (
        <ControlTowerBody
          key={`${projectId}:${contractId}`}
          projectId={projectId}
          contractId={contractId}
          data={data}
          reload={reload}
          dateTime={dateTime}
        />
      )}
    </div>
  );
}

function ControlTowerBody({ projectId, contractId, data, reload, dateTime }) {
  const [busy, setBusy] = useState("");
  const [msg, setMsg] = useState("");
  const [err, setErr] = useState("");
  const [statusFilter, setStatusFilter] = useState("pending");
  const [moduleFilter, setModuleFilter] = useState("all");
  const [notes, setNotes] = useState({});
  const [expandedEvidence, setExpandedEvidence] = useState({});

  const proposals = useMemo(() => {
    return (data.proposals || []).filter((p) => {
      if (statusFilter !== "all" && p.status !== statusFilter) return false;
      if (moduleFilter !== "all" && p.module !== moduleFilter) return false;
      return true;
    });
  }, [data.proposals, statusFilter, moduleFilter]);

  async function postJson(url, body) {
    const res = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(json.error || `خطای سرور (${res.status})`);
    return json;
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
      setMsg(`تحلیل هوشمند با موفقیت انجام شد: ${findings} یافته بررسی و ${created} پیشنهاد جدید در صف نظارت ثبت شد.`);
      await reload();
    } catch (e) {
      setErr(e.message);
    } finally {
      setBusy("");
    }
  }

  async function handlePolicyChange(agent, autonomyLevel) {
    setBusy(`policy:${agent.code}`);
    setErr("");
    setMsg("");
    try {
      await postJson("/api/agents", {
        projectId,
        contractId: contractId || null,
        kind: "policy",
        agentCode: agent.code,
        enabled: agent.enabled,
        autonomyLevel,
        useLlm: agent.useLlm,
      });
      setMsg(`سطح خودمختاری عامل «${agent.name}» به ${autonomyLevel} تغییر یافت.`);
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
      setMsg(decision === "approve" ? "پیشنهاد تأیید و اقدام متناظر با موفقیت اجرا شد." : "پیشنهاد رد شد و در تاریخچه ثبت گردید.");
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

  return (
    <div style={{ display: "grid", gap: "1rem" }}>
      {msg && <div className="ok" role="status" style={{ padding: "0.75rem 1rem", borderRadius: "8px", border: "1px solid var(--ok, #16a34a)", background: "rgba(22,163,74,0.08)" }}>{msg}</div>}
      {err && <p className="err" role="alert">{err}</p>}

      {/* KPI & Action Strip */}
      <div className="card" style={{ display: "flex", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: "1rem", padding: "1rem 1.25rem" }}>
        <div style={{ display: "flex", flexWrap: "wrap", gap: "1.5rem", alignItems: "center" }}>
          <div>
            <div className="muted" style={{ fontSize: "0.8rem" }}>شاخص سلامت هوشمند قرارداد</div>
            <div style={{ fontSize: "1.6rem", fontWeight: 700, color: health == null ? "inherit" : health >= 80 ? "#16a34a" : health >= 55 ? "#ca8a04" : "#dc2626" }}>
              {health == null ? "—" : `${health} / 100`}
            </div>
          </div>
          <div>
            <div className="muted" style={{ fontSize: "0.8rem" }}>در انتظار تأیید انسان</div>
            <div style={{ fontSize: "1.4rem", fontWeight: 700 }}>{totals.pending}</div>
          </div>
          <div>
            <div className="muted" style={{ fontSize: "0.8rem" }}>هشدار بحرانی / فوری</div>
            <div style={{ fontSize: "1.4rem", fontWeight: 700, color: totals.urgent > 0 ? "#dc2626" : "inherit" }}>{totals.urgent}</div>
          </div>
          <div>
            <div className="muted" style={{ fontSize: "0.8rem" }}>اقدامات اجراشده</div>
            <div style={{ fontSize: "1.4rem", fontWeight: 700, color: "#16a34a" }}>{totals.executed}</div>
          </div>
          {evalMetrics && (
            <>
              <div>
                <div className="muted" style={{ fontSize: "0.8rem" }}>نرخ پذیرش انسانی (Eval)</div>
                <div style={{ fontSize: "1.4rem", fontWeight: 700 }}>
                  {evalMetrics.acceptanceRatePct == null ? "—" : `${evalMetrics.acceptanceRatePct}%`}
                </div>
              </div>
              <div>
                <div className="muted" style={{ fontSize: "0.8rem" }}>پایداری اجراها</div>
                <div style={{ fontSize: "1.4rem", fontWeight: 700 }}>
                  {evalMetrics.runSuccessRatePct == null ? "—" : `${evalMetrics.runSuccessRatePct}%`}
                </div>
              </div>
            </>
          )}
        </div>
        {data.canDecide && (
          <button
            type="button"
            className="btn primary"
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
            <div key={agent.code} className="card" style={{ padding: "1rem 1.15rem", display: "flex", flexDirection: "column", justifyContent: "space-between", gap: "0.75rem" }}>
              <div>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "0.5rem" }}>
                  <strong>{agent.name}</strong>
                  <span className="badge" style={{ fontSize: "0.75rem" }}>
                    {score != null ? `سلامت ${score}` : agent.autonomyLevel}
                  </span>
                </div>
                <p className="muted" style={{ fontSize: "0.85rem", margin: "0.4rem 0 0.6rem" }}>{agent.description}</p>
                <ul style={{ margin: 0, paddingInlineStart: "1.1rem", fontSize: "0.8rem", opacity: 0.9 }}>
                  {(agent.capabilities || []).map((c) => <li key={c}>{c}</li>)}
                </ul>
                {agent.lastRun?.summary && (
                  <div style={{ marginTop: "0.65rem", padding: "0.5rem 0.65rem", borderRadius: "6px", background: "var(--surface-2, rgba(128,128,128,0.08))", fontSize: "0.8rem", whiteSpace: "pre-line" }}>
                    <div><strong>آخرین اجرا ({agent.lastRun.mode === "hybrid_llm" ? "قطعی + LLM" : "موتور قطعی"}):</strong></div>
                    <div>{agent.lastRun.summary}</div>
                  </div>
                )}
              </div>

              <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: "0.5rem", borderTop: "1px solid var(--line, rgba(128,128,128,0.2))", paddingTop: "0.65rem" }}>
                <label style={{ display: "flex", alignItems: "center", gap: "0.35rem", fontSize: "0.8rem" }}>
                  <span>خودمختاری:</span>
                  <select
                    value={agent.autonomyLevel}
                    disabled={!data.canManagePolicy || !!busy}
                    onChange={(e) => handlePolicyChange(agent, e.target.value)}
                    style={{ fontSize: "0.8rem", padding: "0.2rem 0.4rem" }}
                  >
                    {(data.autonomyLevels || []).map((lvl) => (
                      <option key={lvl.code} value={lvl.code}>{lvl.code} — {lvl.label}</option>
                    ))}
                  </select>
                </label>
                {data.canDecide && (
                  <button
                    type="button"
                    className="btn"
                    disabled={!!busy}
                    onClick={() => handleRun(agent.code)}
                  >
                    {busy === agent.code ? "در حال اجرا…" : "اجرای عامل"}
                  </button>
                )}
              </div>
            </div>
          );
        })}
      </div>

      {/* HITL Approval Queue */}
      <div className="card" style={{ padding: "1rem 1.25rem" }}>
        <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "space-between", alignItems: "center", gap: "0.75rem", marginBottom: "1rem" }}>
          <div>
            <h2 style={{ margin: 0, fontSize: "1.1rem" }}>صف نظارت و تأیید انسانی (HITL Proposal Queue)</h2>
            <span className="muted" style={{ fontSize: "0.82rem" }}>
              هر پیشنهاد شامل شواهد قطعی پایگاه داده است و با یک کلیک شما روی ماژول مقصد اجرا می‌شود.
            </span>
          </div>
          <div style={{ display: "flex", gap: "0.5rem", flexWrap: "wrap" }}>
            <select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
              <option value="pending">در انتظار تأیید ({totals.pending})</option>
              <option value="executed">تأیید و اجرا شده ({totals.executed})</option>
              <option value="rejected">رد شده ({totals.rejected})</option>
              <option value="all">همه وضعیت‌ها</option>
            </select>
            <select value={moduleFilter} onChange={(e) => setModuleFilter(e.target.value)}>
              <option value="all">همه ماژول‌ها</option>
              <option value="eps">برنامه‌ریزی و EPS/PMS</option>
              <option value="workflow">گردش‌کار و میز کار</option>
              <option value="workfront">جبهه کاری و اجرا</option>
              <option value="piping">پایپینگ، جوشکاری و NDT</option>
              <option value="documents">کنترل مدارک و MDR</option>
              <option value="procurement">تدارکات، خرید و متریال</option>
              <option value="completions">تکمیل، کیفیت و MC</option>
              <option value="commercial">قرارداد، بودجه و صورت‌وضعیت</option>
              <option value="hse">ایمنی HSE و SIMOPS</option>
            </select>
          </div>
        </div>

        {proposals.length === 0 ? (
          <p className="muted" style={{ margin: "0.5rem 0" }}>
            موردی با فیلتر انتخاب‌شده وجود ندارد. برای کشف ریسک‌ها و پیشنهادهای جدید، «اجرای اسکن هوشمند تمام عامل‌ها» را بزنید.
          </p>
        ) : (
          <div style={{ display: "grid", gap: "0.75rem" }}>
            {proposals.map((p) => {
              const sev = SEVERITY_LABELS[p.severity] || SEVERITY_LABELS.medium;
              const showEv = !!expandedEvidence[p.id];
              return (
                <div key={p.id} style={{ border: "1px solid var(--line, rgba(128,128,128,0.22))", borderRadius: "8px", padding: "0.9rem 1rem", display: "grid", gap: "0.5rem" }}>
                  <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "space-between", alignItems: "center", gap: "0.5rem" }}>
                    <div style={{ display: "flex", alignItems: "center", gap: "0.5rem", flexWrap: "wrap" }}>
                      <span style={{ padding: "0.15rem 0.55rem", borderRadius: "999px", fontSize: "0.75rem", fontWeight: 600, color: sev.color, background: sev.bg }}>
                        {sev.label}
                      </span>
                      <span className="badge" style={{ fontSize: "0.75rem" }}>{MODULE_LABELS[p.module] || p.module}</span>
                      <strong>{p.title}</strong>
                    </div>
                    <span className="muted" style={{ fontSize: "0.78rem" }}>
                      {STATUS_LABELS[p.status] || p.status} · {dateTime(p.created_at)}
                    </span>
                  </div>

                  <p style={{ margin: 0, fontSize: "0.88rem", whiteSpace: "pre-line" }}>{p.summary}</p>
                  {p.rationale && <p className="muted" style={{ margin: 0, fontSize: "0.82rem" }}><strong>تحلیل و پیشنهاد:</strong> {p.rationale}</p>}

                  <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: "0.5rem", fontSize: "0.8rem" }}>
                    <span className="muted">اقدام قابل اجرا: <strong>{ACTION_LABELS[p.action_type] || p.action_type}</strong></span>
                    <button
                      type="button"
                      className="btn"
                      style={{ fontSize: "0.76rem", padding: "0.2rem 0.55rem" }}
                      onClick={() => setExpandedEvidence((prev) => ({ ...prev, [p.id]: !prev[p.id] }))}
                    >
                      {showEv ? "بستن شواهد" : `مشاهده شواهد (${(p.evidence_json || []).length})`}
                    </button>
                  </div>

                  {showEv && (
                    <pre style={{ margin: 0, padding: "0.6rem", borderRadius: "6px", background: "var(--surface-2, rgba(128,128,128,0.08))", fontSize: "0.75rem", overflowX: "auto", direction: "ltr", textAlign: "left" }}>
                      {JSON.stringify(p.evidence_json || [], null, 2)}
                    </pre>
                  )}

                  {p.status === "pending" && data.canDecide && (
                    <div style={{ display: "flex", flexWrap: "wrap", gap: "0.5rem", alignItems: "center", marginTop: "0.25rem", paddingTop: "0.5rem", borderTop: "1px dashed var(--line, rgba(128,128,128,0.2))" }}>
                      <input
                        type="text"
                        placeholder="یادداشت ناظر (اختیاری)…"
                        value={notes[p.id] || ""}
                        onChange={(e) => setNotes((prev) => ({ ...prev, [p.id]: e.target.value }))}
                        style={{ flex: "1 1 220px", fontSize: "0.84rem" }}
                      />
                      <button
                        type="button"
                        className="btn primary"
                        disabled={!!busy}
                        onClick={() => handleDecision(p.id, "approve")}
                      >
                        {busy === `prop:${p.id}` ? "در حال اجرا…" : "تأیید و اجرا"}
                      </button>
                      <button
                        type="button"
                        className="btn"
                        disabled={!!busy}
                        onClick={() => handleDecision(p.id, "reject")}
                      >
                        رد پیشنهاد
                      </button>
                    </div>
                  )}

                  {p.status !== "pending" && (
                    <div className="muted" style={{ fontSize: "0.78rem" }}>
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
        <div className="card" style={{ padding: "1rem 1.25rem" }}>
          <h2 style={{ margin: "0 0 0.75rem", fontSize: "1.05rem" }}>تاریخچه اجرای عامل‌ها (Audit Trail)</h2>
          <div style={{ overflowX: "auto" }}>
            <table className="tbl" style={{ width: "100%", fontSize: "0.82rem" }}>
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
                    <td>{r.agent_code}</td>
                    <td>{r.mode === "hybrid_llm" ? "قطعی + LLM" : "موتور قطعی"}</td>
                    <td>{r.findings_count}</td>
                    <td>{r.proposals_created}</td>
                    <td>{r.triggered_by_name || "سیستم"}</td>
                    <td>{dateTime(r.started_at)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
