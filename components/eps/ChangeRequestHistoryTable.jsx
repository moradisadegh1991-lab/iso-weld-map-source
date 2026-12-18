"use client";
import { useState } from "react";
import { usePlatform, useProjectData } from "../../lib/client/platform.mjs";
import { usePrefs } from "../../lib/client/prefs.mjs";
import TableKit from "../ui/TableKit";

const STATUS_FA = { open: "در جریان", approved: "تأیید نهایی", cancelled: "رد / لغو" };

/**
 * Subform «درخواست تغییرات» showing every request that created, updated, or
 * deleted the selected entity (or PMS + its versions), ordered newest-first,
 * with per-stage decision dates, values colored by workflow stage rules, comments,
 * and Final Approver row-deletion confirmation buttons beside pending deletions.
 */
export default function ChangeRequestHistoryTable({
  projectId,
  formKey,
  entityId = null,
  pmsId = null,
  includePmsChildren = false,
  title = "درخواست تغییرات",
  emptyText = "برای این ردیف هنوز درخواست تغییری ثبت نشده است.",
  refreshKey = 0,
}) {
  const { call } = usePlatform();
  const { date, dateTime } = usePrefs();
  const [busyId, setBusyId] = useState(null);
  const [errMsg, setErrMsg] = useState(null);
  const targetUrl = (id) => {
    if (!entityId && !pmsId) return null;
    const params = new URLSearchParams({ projectId: id, formKey });
    if (entityId) params.set("entityId", entityId);
    if (pmsId) params.set("pmsId", pmsId);
    if (includePmsChildren) params.set("includePmsChildren", "1");
    return `/api/eps/request-changes?${params.toString()}`;
  };
  const { data, error, reload } = useProjectData(targetUrl, [formKey, entityId, pmsId, includePmsChildren, refreshKey]);

  const sendDeleteDecision = async (reportId, changeId, decision) => {
    setErrMsg(null);
    setBusyId(`${changeId}:${decision}`);
    try {
      await call("/api/eps/request-changes", {
        method: "POST",
        body: JSON.stringify({ projectId, kind: "delete-decision", reportId, changeId, decision }),
      });
      reload();
    } catch (e) {
      setErrMsg(e.message);
    } finally {
      setBusyId(null);
    }
  };

  if (!entityId && !pmsId) {
    return <p className="empty-note">ابتدا یک ردیف را انتخاب کنید تا سابقهٔ درخواست تغییرات آن نمایش داده شود.</p>;
  }
  if (error) return <p className="err" role="alert">{error}</p>;
  if (!data) return <p className="muted">در حال بارگذاری…</p>;

  const history = data.history || [];
  if (!history.length) {
    return (
      <section data-change-history={formKey}>
        <h3>{title}</h3>
        <p className="empty-note">{emptyText}</p>
      </section>
    );
  }

  const rows = history.flatMap((req) => {
    const stages = req.stages?.length ? req.stages : [{ stageSeq: 1, stageName: "—", color: null, approvedAt: null, rejectedAt: null, value: "—", comments: null }];
    return stages.map((st, idx) => ({
      key: `${req.reportId}-${st.stageSeq}-${idx}`,
      reportId: req.reportId,
      reportNo: req.reportNo,
      reportTitle: req.reportTitle,
      reportDate: req.reportDate,
      status: req.status,
      action: req.action,
      changeId: req.changeId,
      deleteStatus: req.deleteStatus,
      canDecideDelete: req.canDecideDelete && idx === 0,
      myStageDeleteDecision: req.myStageDeleteDecision,
      stageName: st.stageName,
      color: st.color,
      approvedAt: st.approvedAt,
      rejectedAt: st.rejectedAt,
      value: st.value,
      comments: st.comments,
    }));
  });

  const hasDeleteCols = history.some((h) => h.action === "delete" && (h.canDecideDelete || h.deleteStatus));

  return (
    <section data-change-history={formKey}>
      <h3>{title} <span className="sm muted">({history.length} درخواست)</span></h3>
      {errMsg && <p className="err sm" role="alert">{errMsg}</p>}
      <div className="tablewrap">
        <TableKit name={`change-history-${formKey}`} min={1}>
          <table className="dtable sm">
            <thead>
              <tr>
                <th>شماره درخواست</th>
                <th>نام درخواست</th>
                <th>تاریخ درخواست</th>
                <th>مرحلهٔ گردش کار</th>
                <th>تاریخ تأیید نهایی یا رد درخواست در مرحله</th>
                <th>مقدار تأیید شده در مرحله</th>
                <th>توضیحات / کامنت‌ها در مرحله</th>
                {hasDeleteCols && <th>تأیید حذف ردیف</th>}
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => {
                const decisionDate = r.rejectedAt
                  ? `رد/لغو: ${dateTime(r.rejectedAt)}`
                  : r.approvedAt
                    ? `تأیید: ${dateTime(r.approvedAt)}`
                    : STATUS_FA[r.status] || r.status;
                return (
                  <tr key={r.key}>
                    <td className="mono">{r.reportNo}</td>
                    <td>{r.reportTitle}</td>
                    <td className="mono">{date(r.reportDate)}</td>
                    <td>
                      <span
                        className="pill"
                        style={r.color ? { borderColor: r.color, color: r.color } : undefined}
                      >
                        {r.stageName}
                      </span>
                    </td>
                    <td className="mono">{decisionDate}</td>
                    <td style={r.color ? { color: r.color, fontWeight: 600 } : undefined}>
                      {r.value || "—"}
                    </td>
                    <td>{r.comments || "—"}</td>
                    {hasDeleteCols && (
                      <td>
                        {r.canDecideDelete && r.changeId ? (
                          <div className="row" style={{ gap: 4, flexWrap: "wrap" }}>
                            <button
                              type="button"
                              disabled={!!busyId}
                              className={`btn sm${r.myStageDeleteDecision === "approve" ? "" : " ghost"}`}
                              onClick={() => sendDeleteDecision(r.reportId, r.changeId, "approve")}
                            >
                              تأیید حذف
                            </button>
                            <button
                              type="button"
                              disabled={!!busyId}
                              className={`btn sm${r.myStageDeleteDecision === "reject" ? " danger" : " ghost"}`}
                              onClick={() => sendDeleteDecision(r.reportId, r.changeId, "reject")}
                            >
                              عدم تأیید حذف
                            </button>
                          </div>
                        ) : (
                          r.deleteStatus === "executed" ? <span className="pill bad">حذف نهایی شد</span>
                            : r.deleteStatus === "rejected" ? <span className="pill ok">حفظ شد</span>
                              : r.deleteStatus === "pending" ? <span className="pill warn">در انتظار تأیید</span>
                                : "—"
                        )}
                      </td>
                    )}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </TableKit>
      </div>
    </section>
  );
}
