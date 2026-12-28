"use client";
import { useState } from "react";
import { usePrefs } from "../../lib/client/prefs.mjs";
import { useEpsFmt } from "./ActivityDetail";
import TableKit from "../ui/TableKit";

/** The bottom panel shows only the selected activity's history, not all
 * planning rows. Derived quantities are read-only and computed server-side.
 */
export default function PlanningActivityHistory({ data, selected, loading, error, onEditIdentifiers, onEditActivityNo }) {
  const { t } = usePrefs();
  const { fmt, day } = useEpsFmt();
  const [editingNo, setEditingNo] = useState(null);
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
    ["plannedVolume", t("ep.historyPlannedVolume")],
    ["actualVolume", t("ep.historyActualVolume")],
    ["doneBefore", t("ep.historyDoneBefore")],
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
  const display = (row, key, kind) => {
    if (kind === "identifier") {
      if (key === "activityNo" && onEditActivityNo) {
        const currentNo = data.activity?.activityNo ?? "";
        if (editingNo !== null) {
          return <input type="text" dir="ltr" autoFocus aria-label="Activity ID (Activity NO)"
            value={editingNo.value}
            onChange={(e) => setEditingNo({ ...editingNo, value: e.target.value })}
            onBlur={() => saveNo(editingNo.value, editingNo.orig)}
            onKeyDown={(e) => {
              if (e.key === "Enter") { e.preventDefault(); saveNo(editingNo.value, editingNo.orig); }
              if (e.key === "Escape") { e.preventDefault(); setEditingNo(null); }
            }} />;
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
    if (kind === "date") return day(v);
    if (kind === "percent") return fmt(v, 2);
    if (typeof v === "number") return fmt(v, 10);
    if (key === "status") return ({ completed: t("ep.historyCompleted"), in_progress: t("ep.historyInProgress"), not_started: t("ep.historyNotStarted") })[v] || v;
    return String(v);
  };
  return <section data-plan-history>
    <p className="sm muted">{t("ep.historyCaption")} <strong dir="ltr">{data.activity?.code || selected.item?.code}</strong> — {data.activity?.name || selected.item?.name || ""}
      {" · "}{t("ep.historyReadOnly")}
    </p>
    <p className="sm muted">{t("ep.historyLiveActuals")}</p>
    {!data.rows?.length ? <p className="empty-note">{t("ep.historyEmpty")}</p> :
      <TableKit name="planning-history">
        <table className="dtable" data-plan-history-table>
          <thead><tr>{fields.map(([key, label]) => <th key={key}>{label}</th>)}</tr></thead>
          <tbody>{data.rows.map((row) => <tr key={row.id} data-key={row.id}
            style={{ background: row.current ? "var(--cy-soft)" : undefined }}>
            {fields.map(([key, , kind]) => <td key={key} className={kind === "date" || kind === "percent" || typeof row[key] === "number" ? "mono" : undefined}>
              {display(row, key, kind)}</td>)}
          </tr>)}</tbody>
        </table>
      </TableKit>}
    <p className="sm muted">{t("ep.historyFormula")}</p>
  </section>;
}
