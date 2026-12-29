"use client";
import { useState } from "react";
import { createPortal } from "react-dom";
import { usePrefs } from "../../lib/client/prefs.mjs";
import { useEpsFmt } from "./ActivityDetail";
import TableKit from "../ui/TableKit";

/**
 * Selected activity's planning execution history subform.
 * Supports inline Edit & Delete (plus clamped right-click context menu) and
 * dual Stage-1 vs Later-Stage colored quantity display when quantities change in stage 2+.
 */
export default function PlanningActivityHistory({
  data,
  selected,
  loading,
  error,
  onEditIdentifiers,
  onEditActivityNo,
  onEditRow = null,
  onDeleteRow = null,
  canEdit = false,
  canDelete = false,
}) {
  const { t } = usePrefs();
  const { fmt, day } = useEpsFmt();
  const [editingNo, setEditingNo] = useState(null);
  const [editRow, setEditRow] = useState(null); // { id, startOn, endOn, days, doneBefore, volumePlan, description }
  const [menu, setMenu] = useState(null); // { x, y, row }
  const [busy, setBusy] = useState(false);

  if (!selected || selected.kind !== "act") {
    return <p className="empty-note" data-plan-history-empty>{t("ep.historySelect")}</p>;
  }
  if (error) return <p className="err" role="alert">{error}</p>;
  if (loading || !data) return <p className="muted">{t("common.loading")}</p>;

  const fields = [
    ["activityCode", t("gr.code"), "identifier"],
    ["activityNo", t("Activity ID"), "identifier"],
    ["versionCode", t("ep.historyVersionCode")],
    ["versionTitle", t("ep.historyVersionTitle")],
    ["versionDescription", t("ep.historyVersionDescription")],
    ["plannedStart", t("ep.historyPlannedStart"), "date"],
    ["plannedEnd", t("ep.historyPlannedEnd"), "date"],
    ["plannedDays", t("ep.historyPlannedDays")],
    ["actualStart", t("ep.historyActualStart"), "date"],
    ["actualEnd", t("ep.historyActualEnd"), "date"],
    ["actualDays", t("ep.historyActualDays")],
    ["plannedVolume", t("ep.historyPlannedVolume"), "qty"],
    ["actualVolume", t("ep.historyActualVolume")],
    ["doneBefore", t("ep.historyDoneBefore"), "qty"],
    ["doneToDate", t("ep.historyDoneToDate")],
    ["doneThisPeriod", t("ep.historyDoneThisPeriod")],
    ["remainingVolume", t("ep.historyRemaining")],
    ["progressPct", t("ep.historyProgress"), "percent"],
    ["periodProgressPct", t("ep.historyPeriodProgress"), "percent"],
    ["remark", t("ep.historyRemark")],
    ["status", t("ep.historyStatus")],
  ];

  const saveNo = async (nextVal, origVal) => {
    setEditingNo(null);
    if (!onEditActivityNo || nextVal === origVal) return;
    await onEditActivityNo(nextVal);
  };

  const startEditRow = (row) => {
    setMenu(null);
    setEditRow({
      id: row.id,
      startOn: row.plannedStart ? String(row.plannedStart).slice(0, 10) : "",
      endOn: row.plannedEnd ? String(row.plannedEnd).slice(0, 10) : "",
      days: row.plannedDays ?? "",
      doneBefore: row.doneBefore ?? "",
      volumePlan: row.plannedVolume ?? "",
      description: row.remark || "",
    });
  };

  const commitEditRow = async (e) => {
    e.preventDefault();
    if (!onEditRow || !editRow) return;
    setBusy(true);
    try {
      await onEditRow(editRow);
      setEditRow(null);
    } finally {
      setBusy(false);
    }
  };

  const triggerDeleteRow = async (row) => {
    setMenu(null);
    if (!onDeleteRow) return;
    if (!window.confirm(t("ep.hist.deleteAsk", { code: row.versionCode || "" }))) return;
    setBusy(true);
    try {
      await onDeleteRow(row);
    } finally {
      setBusy(false);
    }
  };

  const display = (row, key, kind) => {
    if (kind === "identifier") {
      if (key === "activityNo" && onEditActivityNo) {
        const currentNo = data.activity?.activityNo ?? "";
        if (editingNo !== null) {
          return (
            <input
              type="text" dir="ltr" autoFocus aria-label="Activity ID (Activity NO)"
              value={editingNo.value}
              onChange={(e) => setEditingNo({ ...editingNo, value: e.target.value })}
              onBlur={() => saveNo(editingNo.value, editingNo.orig)}
              onKeyDown={(e) => {
                if (e.key === "Enter") { e.preventDefault(); saveNo(editingNo.value, editingNo.orig); }
                if (e.key === "Escape") { e.preventDefault(); setEditingNo(null); }
              }}
            />
          );
        }
        return <button type="button" className="link" dir="ltr" onClick={() => setEditingNo({ value: currentNo, orig: currentNo })}>{currentNo || "—"}</button>;
      }
      const value = key === "activityCode" ? data.activity?.code : data.activity?.activityNo;
      return onEditIdentifiers
        ? <button type="button" className="link" onClick={onEditIdentifiers} dir="ltr">{value || "—"}</button>
        : <bdi>{value || "—"}</bdi>;
    }
    const v = row[key];
    if (v == null || v === "") return "—";
    if (kind === "qty") {
      const stage1Val = key === "plannedVolume" ? row.stage1PlannedVolume : row.stage1DoneBefore;
      const stageColor = row.stageColor || null;
      if (stage1Val != null && Number(stage1Val) !== Number(v)) {
        return (
          <span>
            <span style={stageColor ? { color: stageColor, fontWeight: 700 } : { fontWeight: 700 }}>{fmt(v, 10)}</span>
            {" "}
            <span className="sm muted">({t("ep.stage1Val", { v: fmt(stage1Val, 10) })})</span>
          </span>
        );
      }
      return <span style={stageColor ? { color: stageColor, fontWeight: 600 } : undefined}>{fmt(v, 10)}</span>;
    }
    if (kind === "date") return day(v);
    if (kind === "percent") return fmt(Math.min(100, Number(v)), 2);
    if (typeof v === "number") return fmt(v, 10);
    if (key === "status") return ({ completed: t("ep.historyCompleted"), in_progress: t("ep.historyInProgress"), not_started: t("ep.historyNotStarted") })[v] || v;
    return String(v);
  };

  const allowEdit = Boolean(canEdit && onEditRow);
  const allowDelete = Boolean(canDelete && onDeleteRow);
  const hasActions = allowEdit || allowDelete;

  return (
    <section data-plan-history onClick={() => menu && setMenu(null)}>
      <p className="sm muted">
        {t("ep.historyCaption")} <strong dir="ltr">{data.activity?.code || selected.item?.code}</strong> — {data.activity?.name || selected.item?.name || ""}
      </p>
      <p className="sm muted">{t("ep.historyLiveActuals")}</p>

      {editRow && (
        <form onSubmit={commitEditRow} className="card" style={{ marginBottom: 10, padding: 10, display: "grid", gap: 8 }} data-plan-history-edit-form>
          <div className="row" style={{ gap: 8, flexWrap: "wrap", alignItems: "end" }}>
            <div className="field"><label className="sm">{t("ep.hist.startPlan")}</label><input type="date" value={editRow.startOn} onChange={(e) => setEditRow({ ...editRow, startOn: e.target.value })} /></div>
            <div className="field"><label className="sm">{t("ep.hist.endPlan")}</label><input type="date" value={editRow.endOn} onChange={(e) => setEditRow({ ...editRow, endOn: e.target.value })} /></div>
            <div className="field"><label className="sm">{t("ep.hist.days")}</label><input type="number" style={{ width: 80 }} value={editRow.days} onChange={(e) => setEditRow({ ...editRow, days: e.target.value })} /></div>
            <div className="field"><label className="sm">{t("ep.hist.doneBefore")}</label><input type="number" step="any" style={{ width: 110 }} value={editRow.doneBefore} onChange={(e) => setEditRow({ ...editRow, doneBefore: e.target.value })} /></div>
            <div className="field"><label className="sm">{t("ep.hist.volPlan")}</label><input type="number" step="any" style={{ width: 110 }} value={editRow.volumePlan} onChange={(e) => setEditRow({ ...editRow, volumePlan: e.target.value })} /></div>
            <div className="field" style={{ flex: 1, minWidth: 160 }}><label className="sm">{t("ep.hist.desc")}</label><input value={editRow.description} onChange={(e) => setEditRow({ ...editRow, description: e.target.value })} /></div>
            <button type="submit" className="btn sm" disabled={busy}>{t("ep.save")}</button>
            <button type="button" className="btn ghost sm" onClick={() => setEditRow(null)}>{t("ep.cancel")}</button>
          </div>
        </form>
      )}

      {!data.rows?.length ? (
        <p className="empty-note">{t("ep.historyEmpty")}</p>
      ) : (
        <TableKit name="planning-history">
          <table className="dtable" data-plan-history-table>
            <thead>
              <tr>
                {fields.map(([key, label]) => <th key={key}>{label}</th>)}
                {hasActions && <th>{t("ep.hist.actions")}</th>}
              </tr>
            </thead>
            <tbody>
              {data.rows.map((row) => (
                <tr
                  key={row.id}
                  data-key={row.id}
                  style={{ background: row.current ? "var(--cy-soft)" : undefined }}
                  onContextMenu={hasActions ? (e) => {
                    e.preventDefault();
                    setMenu({ x: e.clientX, y: e.clientY, row });
                  } : undefined}
                >
                  {fields.map(([key, , kind]) => (
                    <td key={key} className={kind === "date" || kind === "percent" || kind === "qty" || typeof row[key] === "number" ? "mono" : undefined}>
                      {display(row, key, kind)}
                    </td>
                  ))}
                  {hasActions && (
                    <td style={{ whiteSpace: "nowrap" }}>
                      {allowEdit && <button type="button" className="btn ghost sm" disabled={busy} onClick={() => startEditRow(row)}>{t("ep.edit")}</button>}
                      {allowDelete && <button type="button" className="btn ghost sm" style={{ color: "var(--bad)" }} disabled={busy} onClick={() => triggerDeleteRow(row)}>{t("ep.remove")}</button>}
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </TableKit>
      )}

      {menu && typeof document !== "undefined" && createPortal(
        <div
          className="p6-menu card"
          role="menu"
          data-plan-history-menu
          style={{
            left: Math.max(8, Math.min(menu.x, (window.innerWidth || 1200) - 220)),
            top: Math.max(8, Math.min(menu.y, (window.innerHeight || 800) - 140)),
          }}
          onClick={(e) => e.stopPropagation()}
        >
          {allowEdit && <button type="button" role="menuitem" onClick={() => startEditRow(menu.row)}>{t("ep.hist.editRow")}</button>}
          {allowDelete && <button type="button" role="menuitem" style={{ color: "var(--bad)" }} onClick={() => triggerDeleteRow(menu.row)}>{t("ep.hist.deleteRow")}</button>}
        </div>,
        document.body,
      )}
      <p className="sm muted">{t("ep.historyFormula")}</p>
    </section>
  );
}
