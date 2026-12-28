"use client";
import Link from "next/link";
import { usePlatform, useProjectData } from "../../lib/client/platform.mjs";
import TableKit from "../../components/ui/TableKit";
import Tabs from "../../components/ui/Tabs";
import { usePrefs } from "../../lib/client/prefs.mjs";

/**
 * Quality control: what has been welded and not yet examined,
 * summary KPIs from /api/reports/dashboard, and welder repair performance.
 */
export default function QcPage() {
  const { projectId } = usePlatform();
  const { data, error } = useProjectData((id) => `/api/reports/dashboard?projectId=${id}`, []);
  const { t, num } = usePrefs();
  if (!projectId) return <div className="page"><p className="empty-note">{t("common.loading")}</p></div>;
  if (error) return <div className="page"><p className="err">{error}</p></div>;
  if (!data) return <div className="page"><p className="muted">{t("common.loading")}</p></div>;

  const gap = data.handoverGap || data.gap || [];
  const welders = data.welders || data.welderPerformance || [];
  const totals = data.totals || {};

  return (
    <div className="page">
      <div className="pagehead">
        <h1>{t("pi.qc.title")}</h1>
        <span className="sub">{t("pi.qc.sub")}</span>
        <div className="row" style={{ gap: 6 }}>
          <Link className="btn ghost sm" href="/piping/welding">{t("pi.welds")}</Link>
          <Link className="btn ghost sm" href="/ndt-joints">{t("pi.qc.ndtReq")}</Link>
        </div>
      </div>

      <div className="tiles" style={{ marginBottom: 12 }}>
        <div className="tile">
          <div className="sm muted">{t("pi.welds")}</div>
          <div className="mono" style={{ fontSize: 22, fontWeight: 700 }}>{num(Number(totals.welds_total || 0))}</div>
        </div>
        <div className="tile">
          <div className="sm muted">{t("pi.qc.tab")}</div>
          <div className="mono" style={{ fontSize: 22, fontWeight: 700, color: gap.length > 0 ? "var(--warn)" : "var(--ok)" }}>{num(gap.length)}</div>
        </div>
        <div className="tile">
          <div className="sm muted">{t("pi.qc.shots")}</div>
          <div className="mono" style={{ fontSize: 22, fontWeight: 700 }}>{num(welders.reduce((s, w) => s + Number(w.shots || 0), 0))}</div>
        </div>
        <div className="tile">
          <div className="sm muted">{t("pi.qc.rejects")}</div>
          <div className="mono" style={{ fontSize: 22, fontWeight: 700, color: welders.some((w) => Number(w.rejects || 0) > 0) ? "var(--bad)" : undefined }}>
            {num(welders.reduce((s, w) => s + Number(w.rejects || 0), 0))}
          </div>
        </div>
      </div>

      <Tabs name="qc">
        <div className="card" data-tab="gap" data-tab-title={t("pi.qc.tab")} data-badge={gap.length} data-tone="warn">
          <h2>{t("pi.qc.gap", { n: gap.length })}</h2>
          <p className="muted sm">{t("pi.qc.gapNote")}</p>
          {data.handoverGapTruncated && <p className="check warn sm">+{num(gap.length)} (500+)</p>}
          {gap.length === 0 ? (
            <p className="empty-note">{t("pi.qc.noGap")}</p>
          ) : (
            <div className="tablewrap">
              <TableKit name="qc-1">
                <table className="dtable">
                  <thead><tr><th>{t("pi.weld")}</th><th>{t("pi.line")}</th><th>{t("pi.location")}</th><th>{t("pi.qc.ndtReq")}</th><th>{t("pi.welder")}</th></tr></thead>
                  <tbody>
                    {gap.map((g, i) => (
                      <tr key={g.weld_uid || i}>
                        <td className="mono">{g.weld_uid ? <Link href={`/piping/joint?uid=${encodeURIComponent(g.weld_uid)}`}>{g.weld_no}</Link> : g.weld_no}</td>
                        <td className="mono">{g.line_no || "—"}</td>
                        <td>{g.shop_field === "Shop" ? t("pi.shop") : t("pi.field")}</td>
                        <td className="mono">{g.ndt_requirement || "—"}</td>
                        <td className="mono">{g.stamp_no || "—"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </TableKit>
            </div>
          )}
        </div>

        <div className="card" data-tab="welders" data-tab-title={t("pi.qc.repair")} data-badge={welders.length}>
          <h2>{t("pi.qc.repair")}</h2>
          <p className="muted sm">{t("pi.qc.repairNote")}</p>
          {welders.length === 0 ? (
            <p className="empty-note">{t("pi.qc.noGap")}</p>
          ) : (
            <div className="tablewrap">
              <TableKit name="qc-2">
                <table className="dtable">
                  <thead><tr><th>{t("pi.stamp")}</th><th>{t("pu.v.name")}</th><th>{t("pi.process")}</th><th>{t("pi.welds")}</th>
                    <th>{t("pi.qc.shots")}</th><th>{t("pi.qc.rejects")}</th><th>{t("pi.repairRate")}</th></tr></thead>
                  <tbody>
                    {welders.map((w, i) => (
                      <tr key={w.welder_key || i}>
                        <td className="mono">{w.stamp_no}</td>
                        <td>{w.welder_name}</td>
                        <td className="mono sm">{w.processes || "—"}</td>
                        <td className="mono">{num(Number(w.welds_made || 0))}</td>
                        <td className="mono">{num(Number(w.shots || 0))}</td>
                        <td className="mono">{num(Number(w.rejects || 0))}</td>
                        <td className="mono" style={{ color: Number(w.repair_rate_pct) > 5 ? "var(--bad)" : undefined, fontWeight: Number(w.repair_rate_pct) > 5 ? 700 : undefined }}>
                          {w.repair_rate_pct == null ? "—" : `${num(w.repair_rate_pct)}%`}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </TableKit>
            </div>
          )}
        </div>
      </Tabs>
    </div>
  );
}
