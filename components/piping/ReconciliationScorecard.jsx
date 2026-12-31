"use client";

/**
 * Live 4-Gate Deterministic Reconciliation & Cauchy IRLS Scorecard.
 * Pure display component — all math runs deterministically on server/engine.
 */
export default function ReconciliationScorecard({
  reconciliation = null,
  irlsReport = null,
  repairRounds = [],
  advisories = [],
}) {
  if (!reconciliation && !irlsReport?.executed && !advisories?.length) return null;

  return (
    <div
      className="card"
      data-reconciliation-report
      style={{
        padding: "10px 12px",
        gap: 8,
        borderColor: reconciliation?.allPassed ? "var(--ok)" : "var(--warn)",
      }}
    >
      {advisories?.length > 0 && (
        <div
          className="check warn"
          data-rate-limit-advisory
          style={{ padding: "6px 10px" }}
        >
          <b>⚠ هشدار محدودیت نرخ AvalAI</b>
          <span className="sm">{advisories.join(" · ")}</span>
        </div>
      )}

      {reconciliation && (
        <>
          <div
            className="row"
            style={{ justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 6 }}
          >
            <b className="sm" style={{ color: "var(--ink)" }}>
              گزارش تطبیق مهندسی BOM ↔ گراف و سرجوش‌ها (۴ دروازه قطعی)
            </b>
            <div className="row" style={{ gap: 6, flexWrap: "wrap" }}>
              <span className={`pill mono ${reconciliation.allPassed ? "ok" : "warn"}`}>
                {reconciliation.allPassed ? "۴/۴ دروازه سبز ✓" : "نیازمند بازبینی مهندس ناظر"}
              </span>
              {irlsReport?.executed && (
                <span className={`pill mono ${irlsReport.outlierCount ? "warn" : "ok"}`} data-irls-badge>
                  Cauchy IRLS: max {irlsReport.maxResidualMm}mm
                  {irlsReport.outlierCount ? ` (${irlsReport.outlierCount} ناهنجار)` : " ✓"}
                </span>
              )}
              {reconciliation.materialFamily?.isNonMetallic && (
                <span className="pill ok mono">
                  {reconciliation.materialFamily.family} · {reconciliation.materialFamily.defaultJointKind}
                </span>
              )}
            </div>
          </div>

          <div style={{ display: "grid", gap: 4 }}>
            {(reconciliation.gates || []).map((g) => (
              <div key={g.key} className={`check ${g.status}`} style={{ padding: "5px 8px" }}>
                <b>
                  {g.status === "ok" ? "✓" : g.status === "warn" ? "!" : "–"} {g.label}
                </b>
                <span className="mono sm">{g.detail}</span>
              </div>
            ))}
          </div>

          {reconciliation.items?.length > 0 && (
            <details open={!reconciliation.allPassed}>
              <summary className="sm b" style={{ cursor: "pointer" }}>
                تطبیق تک‌تک اقلام BOM ({reconciliation.summary?.fittingItemsMatched ?? 0}/
                {reconciliation.summary?.fittingItemsTotal ?? 0} اتصال منطبق)
              </summary>
              <div className="wrap" style={{ marginTop: 6 }}>
                <table className="dtable">
                  <thead>
                    <tr>
                      <th>PT</th>
                      <th>دسته</th>
                      <th>Ø</th>
                      <th>BOM</th>
                      <th>گراف</th>
                      <th>وضعیت</th>
                    </tr>
                  </thead>
                  <tbody>
                    {reconciliation.items.map((it, idx) => (
                      <tr key={`${it.itemNo}-${idx}`}>
                        <td className="mono">{it.itemNo}</td>
                        <td className="sm">{it.category}</td>
                        <td className="mono sm">{it.diam ?? "—"}</td>
                        <td className="mono sm">
                          {it.bomQty ?? "—"} {it.unit}
                        </td>
                        <td className="mono sm">{it.graphQty ?? "—"}</td>
                        <td>
                          <span
                            className={`pill mono ${
                              it.status === "ok"
                                ? "ok"
                                : it.status === "non_welded"
                                  ? ""
                                  : "warn"
                            }`}
                          >
                            {it.note}
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </details>
          )}
        </>
      )}

      {irlsReport?.outliers?.length > 0 && (
        <div className="check warn" style={{ padding: "6px 8px" }}>
          <b>مکان‌یابی خطا توسط Cauchy IRLS (c = 5mm):</b>
          <span className="mono sm">
            {irlsReport.outliers
              .map((o) => `${o.edgeId}: Δ=${o.residualMm}mm (OCR=${o.ocrLengthMm} / حل=${o.solvedLengthMm})`)
              .join(" · ")}
          </span>
        </div>
      )}

      {repairRounds?.length > 0 && (
        <div className="muted sm mono">
          دورهای خوداصلاحی سرور:{" "}
          {repairRounds
            .map(
              (r) =>
                `#${r.round} (${r.model || "AI"}: ${r.accepted ? "پذیرفته" : "رد"} ${
                  r.beforeMismatchCount ?? "?"
                }→${r.afterMismatchCount ?? "?"})`,
            )
            .join(" · ")}
        </div>
      )}
    </div>
  );
}
