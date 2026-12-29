"use client";
import { useMemo, useState } from "react";
import Link from "next/link";
import { usePlatform, useProjectData } from "../../../lib/client/platform.mjs";
import { usePrefs } from "../../../lib/client/prefs.mjs";
import ActivityGrid, { useSplit } from "../../../components/eps/ActivityGrid";
import { MultiRequestSelector } from "../../../components/eps/RequestSelector";
import ChangeRequestHistoryTable from "../../../components/eps/ChangeRequestHistoryTable";

const EPS_COLUMNS = [
  { key: "code", title: "ep.code", width: 170, mono: true, hits: true, get: (r) => r.item.code },
  { key: "name", title: "ep.title", width: 230, hits: true, get: (r) => r.item.name },
  { key: "type", title: "ep.bd.pmsType", width: 90, get: (r) => (r.kind === "node" ? r.item.pms_type || "" : "") },
  { key: "master", title: "Master", width: 70, get: (r) => (r.kind === "act" && r.item.master ? "★ Master" : "") },
  { key: "registered", title: "ep.g.registered", width: 95, mono: true, get: (r, x) => x.day(r.item.registered_on) },
  { key: "start", title: "ep.start", width: 95, mono: true, get: (r, x) => x.day(r.item.plan_start) },
  { key: "finish", title: "ep.finish", width: 95, mono: true, get: (r, x) => x.day(r.item.plan_end) },
  { key: "dur", title: "ep.dur", width: 55, mono: true, get: (r, x) => x.fmt(r.item.planDays) },
  { key: "aStart", title: "ep.actualStart", width: 95, mono: true, get: (r, x) => x.day(r.item.actual_start) },
  { key: "aFinish", title: "ep.actualEnd", width: 95, mono: true, get: (r, x) => x.day(r.item.actual_end) },
  { key: "budget", title: "ep.col.budgetPlan", width: 110, mono: true, get: (r, x) => x.fmt(r.item.budget_plan) },
  { key: "budgetA", title: "ep.col.budgetActual", width: 110, mono: true, get: (r, x) => x.fmt(r.item.budget_actual) },
  { key: "description", title: "ep.description", width: 200, hits: true, get: (r) => r.item.description || "" },
];
const DEFAULT_COLS = ["code", "name", "type", "master", "start", "finish", "dur", "budget", "description"];

export default function EpsChangePreviewPage() {
  const { projectId, contractId, contract, call } = usePlatform();
  const { t } = usePrefs();
  const [selectedRequestIds, setSelectedRequestIds] = useState([]);
  const [selectedRequests, setSelectedRequests] = useState([]);
  const [sel, setSel] = useState(null);
  const [msg, setMsg] = useState(null);
  const [ok, setOk] = useState(null);
  const [changeRefresh, setChangeRefresh] = useState(0);
  const { height, grip } = useSplit("p6-eps-preview", 320);

  const { data, error, reload } = useProjectData((id) => (contractId ? `/api/eps?projectId=${id}&contractId=${contractId}` : null), [contractId]);
  const changed = useProjectData(
    (id) => (contractId && selectedRequestIds.length
      ? `/api/eps/request-changes?projectId=${id}&contractId=${contractId}&formKey=pms&reportIds=${encodeURIComponent(selectedRequestIds.join(","))}`
      : null),
    [contractId, selectedRequestIds, changeRefresh]
  );

  const activeReq = useMemo(
    () => selectedRequests.find((r) => r.status === "open" && r.canEdit) || null,
    [selectedRequests]
  );

  const ops = useMemo(() => {
    if (!data?.may?.edit || !activeReq) return null;
    const n = (v) => (v === "" || v === undefined ? null : v);
    const pmsBody = (p, v) => ({
      kind: "pms", id: p.id, code: p.code, title: v.name, pmsType: v.type, description: v.description,
      registeredOn: v.registered || p.registered_on || null,
      planStart: v.start || null, planEnd: v.finish || null,
      actualStart: v.aStart || null, actualEnd: v.aFinish || null,
      budgetPlan: n(v.budget), budgetActual: n(v.budgetA),
    });
    const verBody = (x, v) => ({
      kind: "version", id: x.id, pmsId: x.pms_id, code: x.code, title: v.name, description: v.description,
      registeredOn: v.registered || x.registered_on || null,
      startOn: v.start || null, endOn: v.finish || null,
      budgetPlan: n(v.budget), budgetActual: n(v.budgetA),
    });
    return {
      fields: (row) => (row.item?._deleted ? [] : (row.kind === "node"
        ? ["name", "type", "registered", "start", "finish", "aStart", "aFinish", "budget", "budgetA", "description"]
        : ["name", "registered", "start", "finish", "budget", "budgetA", "description"]
      ).map((key) => ({
        key,
        type: ["registered", "start", "finish", "aStart", "aFinish"].includes(key) ? "date"
          : ["budget", "budgetA"].includes(key) ? "number" : "text",
      }))),
      value: (row) => {
        const it = row.item;
        const base = {
          name: it.name ?? "", registered: it.registered_on ? String(it.registered_on).slice(0, 10) : "",
          start: it.plan_start ? String(it.plan_start).slice(0, 10) : "", finish: it.plan_end ? String(it.plan_end).slice(0, 10) : "",
          budget: it.budget_plan ?? "", budgetA: it.budget_actual ?? "", description: it.description ?? "",
        };
        return row.kind === "node"
          ? { ...base, type: it.pms_type ?? "", aStart: it.actual_start ? String(it.actual_start).slice(0, 10) : "", aFinish: it.actual_end ? String(it.actual_end).slice(0, 10) : "" }
          : base;
      },
      save: async (row, v) => {
        setMsg(null); setOk(null);
        try {
          await call("/api/eps", {
            method: "POST",
            body: JSON.stringify({
              projectId, contractId, reportId: activeReq.id, requireRequest: true,
              ...(row.kind === "node" ? pmsBody(row.item, v) : verBody(row.item, v)),
            }),
          });
          reload();
          setChangeRefresh((x) => x + 1);
          setOk(t("ep.bd.saved", { code: row.item.code }));
          return true;
        } catch (e) { setMsg(e.message); return false; }
      },
    };
  }, [data?.may?.edit, activeReq, projectId, contractId, call, reload, t]);

  const tree = useMemo(() => {
    if (!data) return null;
    const entitySet = new Set(changed.data?.entityIds || []);
    const pmsSet = new Set(changed.data?.pmsIds || []);
    const deletedItems = changed.data?.deletedItems || [];
    const filtering = selectedRequestIds.length > 0 && !!changed.data;

    const pmsRows = data.pms
      .map((p) => {
        const matchedVersions = filtering
          ? p.versions.filter((v) => entitySet.has(v.id))
          : p.versions;
        const deletedVers = filtering
          ? deletedItems.filter((d) => d.formKey === "version" && d.pmsId === p.id).map((d) => ({
            id: d.entityId,
            pms_id: p.id,
            code: d.beforeData?.code || "—",
            title: `${d.beforeData?.title || "نسخهٔ حذف‌شده"} (حذف‌شده)`,
            start_on: d.beforeData?.start_on || null,
            end_on: d.beforeData?.end_on || null,
            budget_plan: d.beforeData?.budget_plan ?? null,
            budget_actual: d.beforeData?.budget_actual ?? null,
            description: d.beforeData?.description || "",
            _deleted: true,
          }))
          : [];
        const allVers = [...matchedVersions, ...deletedVers];
        if (filtering && !entitySet.has(p.id) && !pmsSet.has(p.id) && !allVers.length) return null;
        return {
          ...p,
          name: p.title,
          level: 1,
          color: "#1f6f8b",
          children: [],
          activities: allVers.map((v) => ({ ...v, name: v.title, node_id: p.id, pms_id: p.id, plan_start: v.start_on, plan_end: v.end_on })),
        };
      })
      .filter(Boolean);

    if (filtering) {
      for (const d of deletedItems.filter((x) => x.formKey === "pms")) {
        if (pmsRows.some((p) => p.id === d.entityId)) continue;
        pmsRows.push({
          id: d.entityId,
          code: d.beforeData?.code || "—",
          name: `${d.beforeData?.title || "PMS حذف‌شده"} (حذف‌شده)`,
          title: d.beforeData?.title || "PMS حذف‌شده",
          pms_type: d.beforeData?.pms_type || "",
          plan_start: d.beforeData?.plan_start || null,
          plan_end: d.beforeData?.plan_end || null,
          budget_plan: d.beforeData?.budget_plan ?? null,
          budget_actual: d.beforeData?.budget_actual ?? null,
          description: d.beforeData?.description || "",
          level: 1,
          color: d.stageColor || "#b91c1c",
          children: [],
          activities: [],
        });
      }
    }
    return { roots: pmsRows };
  }, [data, changed.data, selectedRequestIds]);

  const selectedPmsId = sel?.kind === "node" ? sel.id : (sel?.item?.pms_id || null);

  if (!contractId) return <div className="page"><div className="pagehead"><h1>پیش‌نمایش درخواست تغییرات PMS</h1></div><p className="empty-note">{t("cs.pick")}</p></div>;
  if (error) return <div className="page"><p className="err">{error}</p></div>;
  if (!data || !tree) return <div className="page"><p className="muted">{t("common.loading")}</p></div>;

  return (
    <div className="page">
      <div className="pagehead">
        <h1>پیش‌نمایش درخواست تغییرات PMS</h1>
        <MultiRequestSelector
          projectId={projectId}
          contractId={contractId}
          formKey="pms"
          values={selectedRequestIds}
          onChange={setSelectedRequestIds}
          onSelectRequests={setSelectedRequests}
          label="درخواست‌های EPS/PMS"
        />
        <span className="sub">
          {contract ? `${contract.contract_no} — ${contract.title}` : ""} · <Link href="/eps">{t("ep.link.board")}</Link>
        </span>
      </div>
      {msg && <p className="err" role="alert">{msg}</p>}
      {ok && <p className="okmsg toast" role="status">{ok}</p>}
      {tree.roots.length === 0 ? (
        <p className="empty-note">در درخواست‌های انتخاب‌شده تغییری روی PMS یا نسخه‌های آن ثبت نشده است.</p>
      ) : (
        <div style={{ height }}>
          <ActivityGrid
            data={tree}
            columns={EPS_COLUMNS}
            defaultCols={DEFAULT_COLS}
            storeKey="p6-eps-preview"
            selected={sel?.id}
            onSelect={setSel}
            ops={ops}
            rowEditable={activeReq ? (r) => !r.item?._deleted && (!activeReq.allowedScopeIds || activeReq.allowedScopeIds.includes(r.id) || (r.kind === "act" && activeReq.allowedScopeIds.includes(r.item?.pms_id))) : null}
          />
        </div>
      )}
      {grip}
      <div className="p6-detail" data-eps-preview-changes>
        <ChangeRequestHistoryTable
          projectId={projectId}
          formKey="pms"
          pmsId={selectedPmsId}
          includePmsChildren
          title="درخواست تغییرات"
          refreshKey={changeRefresh}
        />
      </div>
    </div>
  );
}
