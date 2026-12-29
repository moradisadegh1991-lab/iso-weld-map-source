"use client";
import { useMemo, useState } from "react";
import Link from "next/link";
import { usePlatform, useProjectData } from "../../../../lib/client/platform.mjs";
import { usePrefs } from "../../../../lib/client/prefs.mjs";
import ActivityGrid, { useSplit } from "../../../../components/eps/ActivityGrid";
import { COLUMNS, useVersion, wIn, wOut } from "../../../../components/eps/shared";
import { COST_FIELDS, costValues } from "../../../../lib/eps/costs.mjs";
import { MultiRequestSelector } from "../../../../components/eps/RequestSelector";
import ChangeRequestHistoryTable from "../../../../components/eps/ChangeRequestHistoryTable";

const DEFAULT_COLS = ["code", "actType", "activityNo", "name", "wf", "wfRate", "wv", "unit", "volActual", "done", "pct", "start", "finish", "dur", "description", ...COST_FIELDS.map((f) => f.key)];

function pruneActivities(roots, matchIds) {
  const cut = (n) => {
    const children = (n.children || []).map(cut).filter(Boolean);
    const activities = (n.activities || []).filter((a) => matchIds.has(a.id));
    return children.length || activities.length ? { ...n, children, activities } : null;
  };
  return roots.map(cut).filter(Boolean);
}

export default function ActivitiesChangePreviewPage() {
  const { projectId, contractId, call } = usePlatform();
  const { t } = usePrefs();
  const { pmsId, versionId, plan, picker } = useVersion(contractId);
  const [selectedRequestIds, setSelectedRequestIds] = useState([]);
  const [selectedRequests, setSelectedRequests] = useState([]);
  const [sel, setSel] = useState(null);
  const [msg, setMsg] = useState(null);
  const [ok, setOk] = useState(null);
  const [changeRefresh, setChangeRefresh] = useState(0);
  const { height, grip } = useSplit("p6-activities-preview", 400);

  const { data, error, reload } = useProjectData((id) => (plan ? `/api/eps/activities?projectId=${id}&${plan}` : null), [plan]);
  const changed = useProjectData(
    (id) => (contractId && selectedRequestIds.length
      ? `/api/eps/request-changes?projectId=${id}&contractId=${contractId}&formKey=activity&reportIds=${encodeURIComponent(selectedRequestIds.join(","))}`
      : null),
    [contractId, selectedRequestIds, changeRefresh]
  );

  const activeReq = useMemo(
    () => selectedRequests.find((r) => r.status === "open" && r.canEdit) || null,
    [selectedRequests]
  );

  const ops = useMemo(() => {
    if (!data?.may?.edit || !activeReq) return null;
    const own = (v) => ({
      name: v.name, unit: v.unit, wf: wOut(v.wf), volumeActual: v.volActual === "" ? null : v.volActual,
      actType: v.actType, activityNo: v.activityNo, wfRate: v.wfRate === "" ? null : v.wfRate, description: v.description,
      ...Object.fromEntries(COST_FIELDS.map((f) => [f.key, v[f.key] === "" ? null : v[f.key]])),
    });
    const actBody = (v) => ({ ...own(v), planStart: v.start || null, planEnd: v.finish || null, volumePlan: v.volPlan === "" ? null : v.volPlan });
    const valueOf = (it) => ({
      name: it.name ?? "", unit: it.own?.unit ?? "", wf: wIn(it.wf), volPlan: it.volumePlan ?? "", volActual: it.volumeActual ?? "",
      start: it.plan_start ? String(it.plan_start).slice(0, 10) : "", finish: it.plan_end ? String(it.plan_end).slice(0, 10) : "",
      actType: it.act_type ?? "", activityNo: it.activity_no ?? "", wfRate: it.wf_rate ?? "", description: it.description ?? "", ...costValues(it),
    });
    return {
      fields: (row) => (row.kind === "act" ? [
        { key: "name", type: "text" }, { key: "actType", type: "text" }, { key: "activityNo", type: "text" },
        { key: "unit", type: "text" }, { key: "wf", type: "number" }, { key: "wfRate", type: "number" },
        { key: "volPlan", type: "number" }, { key: "volActual", type: "number" },
        { key: "start", type: "date" }, { key: "finish", type: "date" }, { key: "description", type: "text" },
        ...COST_FIELDS.map((f) => ({ key: f.key, type: "number" })),
      ] : []),
      value: (row) => valueOf(row.item),
      save: async (row, v) => {
        setMsg(null); setOk(null);
        try {
          if (versionId && row.item?.plan) {
            await call("/api/eps", { method: "POST", body: JSON.stringify({ projectId, pmsId, versionId, reportId: activeReq.id, requireRequest: true, kind: "activity", id: row.id, nodeId: row.item.node_id, ...own(v) }) });
            await call("/api/eps/planning", { method: "POST", body: JSON.stringify({ projectId, pmsId, versionId, reportId: activeReq.id, requireRequest: true, kind: "plan-edit", id: row.item.plan.id, startOn: v.start || "", endOn: v.finish || "", volumePlan: v.volPlan }) });
          } else {
            await call("/api/eps", { method: "POST", body: JSON.stringify({ projectId, pmsId, versionId, reportId: activeReq.id, requireRequest: true, kind: "activity", id: row.id, nodeId: row.item.node_id, ...actBody(v) }) });
          }
          reload();
          setChangeRefresh((x) => x + 1);
          setOk(t("ep.activitySaved"));
          return true;
        } catch (e) { setMsg(e.message); return false; }
      },
    };
  }, [data?.may?.edit, activeReq, projectId, pmsId, versionId, call, reload, t]);

  const filteredData = useMemo(() => {
    if (!data) return null;
    if (!selectedRequestIds.length || !changed.data) return data;
    const idSet = new Set(changed.data.entityIds || []);
    return { ...data, roots: pruneActivities(data.roots, idSet) };
  }, [data, changed.data, selectedRequestIds]);

  const head = (
    <div className="pagehead">
      <h1>پیش‌نمایش درخواست تغییرات فعالیت‌ها (P6)</h1>
      <MultiRequestSelector
        projectId={projectId}
        contractId={contractId}
        formKey="activity"
        values={selectedRequestIds}
        onChange={setSelectedRequestIds}
        onSelectRequests={setSelectedRequests}
        label="درخواست‌های فعالیت‌ها (P6)"
      />
      <span className="sub">{picker} <Link href="/eps/activities">{t("ep.link.activities")}</Link> · <Link href="/eps/wbs">WBS</Link></span>
    </div>
  );

  if (!contractId) return <div className="page"><div className="pagehead"><h1>پیش‌نمایش درخواست تغییرات فعالیت‌ها (P6)</h1></div><p className="empty-note">{t("cs.pick")}</p></div>;
  if (error) return <div className="page">{head}<p className="err">{error}</p></div>;
  if (!plan) return <div className="page">{head}<p className="empty-note">{t("ep.noPlan")}</p></div>;
  if (!filteredData) return <div className="page">{head}<p className="muted">{t("common.loading")}</p></div>;

  return (
    <div className="page">
      {head}
      {msg && <p className="err" role="alert">{msg}</p>}
      {ok && <p className="okmsg toast" role="status">{ok}</p>}
      {filteredData.roots.length === 0 ? (
        <p className="empty-note">در درخواست‌های انتخاب‌شده تغییری روی فعالیت‌ها ثبت نشده است.</p>
      ) : (
        <div style={{ height }}>
          <ActivityGrid
            data={filteredData}
            columns={COLUMNS}
            defaultCols={DEFAULT_COLS}
            storeKey="p6-activities-preview"
            selected={sel?.id}
            onSelect={setSel}
            ops={ops}
            rowEditable={activeReq ? (r) => !activeReq.allowedScopeIds || activeReq.allowedScopeIds.includes(r.id) : null}
          />
        </div>
      )}
      {grip}
      <div className="p6-detail" data-activities-preview-changes>
        <ChangeRequestHistoryTable
          projectId={projectId}
          formKey="activity"
          entityId={sel?.kind === "act" ? sel.id : null}
          title="درخواست تغییرات"
          refreshKey={changeRefresh}
        />
      </div>
    </div>
  );
}
