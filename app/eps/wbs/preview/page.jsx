"use client";
import { useMemo, useState } from "react";
import Link from "next/link";
import { usePlatform, useProjectData } from "../../../../lib/client/platform.mjs";
import { usePrefs } from "../../../../lib/client/prefs.mjs";
import ActivityGrid, { useSplit } from "../../../../components/eps/ActivityGrid";
import { COLUMNS, useVersion, wIn, wOut } from "../../../../components/eps/shared";
import { MultiRequestSelector } from "../../../../components/eps/RequestSelector";
import ChangeRequestHistoryTable from "../../../../components/eps/ChangeRequestHistoryTable";

const DEFAULT_COLS = ["code", "name", "wf", "wv", "budget", "budgetA", "unit", "volPlan", "volActual", "start", "finish", "dur", "description"];

function pruneNodes(roots, matchIds) {
  const cut = (n) => {
    const children = (n.children || []).map(cut).filter(Boolean);
    if (matchIds.has(n.id) || children.length) {
      return { ...n, activities: [], children };
    }
    return null;
  };
  return roots.map(cut).filter(Boolean);
}

export default function WbsChangePreviewPage() {
  const { projectId, contractId, call } = usePlatform();
  const { t } = usePrefs();
  const { pmsId, versionId, picker } = useVersion(contractId, { form: "wbs" });
  const [selectedRequestIds, setSelectedRequestIds] = useState([]);
  const [selectedRequests, setSelectedRequests] = useState([]);
  const [sel, setSel] = useState(null);
  const [msg, setMsg] = useState(null);
  const [ok, setOk] = useState(null);
  const [changeRefresh, setChangeRefresh] = useState(0);
  const { height, grip } = useSplit("p6-wbs-preview", 400);

  const { data, error, reload } = useProjectData(
    (id) => (pmsId ? `/api/eps?projectId=${id}&pmsId=${pmsId}${versionId ? `&versionId=${versionId}` : ""}` : null),
    [pmsId, versionId]
  );
  const changed = useProjectData(
    (id) => (contractId && selectedRequestIds.length
      ? `/api/eps/request-changes?projectId=${id}&contractId=${contractId}&formKey=wbs&reportIds=${encodeURIComponent(selectedRequestIds.join(","))}`
      : null),
    [contractId, selectedRequestIds, changeRefresh]
  );

  const activeReq = useMemo(
    () => selectedRequests.find((r) => r.status === "open" && r.canEdit) || null,
    [selectedRequests]
  );

  const mode = data?.settings?.budgetMode;
  const ops = useMemo(() => {
    if (!data?.may?.edit || !activeReq) return null;
    const num = (v) => (v === "" || v === undefined ? null : v);
    return {
      fields: (row) => (row.kind !== "node" || row.item?._deleted ? [] : [
        { key: "name", type: "text" },
        ...(mode === "budget_to_wf" ? [] : [{ key: "wf", type: "number" }]),
        ...(mode === "wf_to_budget" ? [] : [{ key: "budget", type: "number" }]),
        { key: "budgetA", type: "number" }, { key: "unit", type: "text" },
        { key: "volPlan", type: "number" }, { key: "volActual", type: "number" },
        { key: "start", type: "date" }, { key: "finish", type: "date" },
        { key: "aStart", type: "date" }, { key: "aFinish", type: "date" },
        { key: "description", type: "text" },
      ]),
      value: (row) => {
        const it = row.item;
        const v = {
          name: it.name ?? "", budgetA: it.budget_actual ?? "", unit: it.unit ?? "",
          volPlan: it.volume_plan ?? "", volActual: it.volume_actual ?? "",
          start: it.plan_start || "", finish: it.plan_end || "",
          aStart: it.actual_start || "", aFinish: it.actual_end || "",
          description: it.description ?? "",
        };
        if (mode !== "budget_to_wf") v.wf = wIn(it.wf_typed ?? it.wf);
        if (mode !== "wf_to_budget") v.budget = it.budget_plan ?? "";
        return v;
      },
      save: async (row, v) => {
        setMsg(null); setOk(null);
        const it = row.item;
        try {
          await call("/api/eps", {
            method: "POST",
            body: JSON.stringify({
              projectId, pmsId, reportId: activeReq.id, requireRequest: true,
              kind: "node", id: it.id, parentId: it.parent_id || null, code: it.code, templateId: it.template_id || null,
              qty: it.qty ?? null, name: v.name,
              wf: v.wf === undefined ? it.wf_typed ?? null : wOut(v.wf),
              budgetPlan: v.budget === undefined ? it.budget_plan ?? null : num(v.budget),
              budgetActual: num(v.budgetA), unit: v.unit,
              volumePlan: num(v.volPlan), volumeActual: num(v.volActual),
              planStart: v.start || null, planEnd: v.finish || null,
              actualStart: v.aStart || null, actualEnd: v.aFinish || null,
              description: v.description,
            }),
          });
          reload();
          setChangeRefresh((x) => x + 1);
          setOk(t("ep.wb.saved", { code: it.code }));
          return true;
        } catch (e) { setMsg(e.message); return false; }
      },
    };
  }, [data?.may?.edit, activeReq, mode, projectId, pmsId, call, reload, t]);

  const filteredData = useMemo(() => {
    if (!data) return null;
    const strip = (n) => ({ ...n, activities: [], children: (n.children || []).map(strip) });
    if (!selectedRequestIds.length || !changed.data) {
      return { ...data, roots: data.roots.map(strip) };
    }
    const idSet = new Set(changed.data.entityIds || []);
    const pruned = pruneNodes(data.roots, idSet);
    for (const d of changed.data.deletedItems || []) {
      if (!pruned.some((r) => r.id === d.entityId) && !data.roots.some((r) => r.id === d.entityId)) {
        pruned.push({
          id: d.entityId,
          code: d.beforeData?.code || "—",
          name: `${d.beforeData?.name || "گره حذف‌شده"} (حذف‌شده)`,
          wf: d.beforeData?.wf ?? null,
          budget_plan: d.beforeData?.budget_plan ?? null,
          description: d.beforeData?.description || "",
          level: 1,
          color: d.stageColor || "#b91c1c",
          _deleted: true,
          children: [],
          activities: [],
        });
      }
    }
    return { ...data, roots: pruned };
  }, [data, changed.data, selectedRequestIds]);

  const head = (
    <div className="pagehead">
      <h1>پیش‌نمایش درخواست تغییرات WBS</h1>
      <MultiRequestSelector
        projectId={projectId}
        contractId={contractId}
        formKey="wbs"
        values={selectedRequestIds}
        onChange={setSelectedRequestIds}
        onSelectRequests={setSelectedRequests}
        label="درخواست‌های WBS"
      />
      <span className="sub">{picker} <Link href="/eps/wbs">WBS</Link> · <Link href="/eps">{t("ep.link.board")}</Link></span>
    </div>
  );

  if (!contractId) return <div className="page"><div className="pagehead"><h1>پیش‌نمایش درخواست تغییرات WBS</h1></div><p className="empty-note">{t("cs.pick")}</p></div>;
  if (error) return <div className="page">{head}<p className="err">{error}</p></div>;
  if (!pmsId) return <div className="page">{head}<p className="empty-note">{t("ep.noPlan")}</p></div>;
  if (!filteredData) return <div className="page">{head}<p className="muted">{t("common.loading")}</p></div>;

  return (
    <div className="page">
      {head}
      {msg && <p className="err" role="alert">{msg}</p>}
      {ok && <p className="okmsg toast" role="status">{ok}</p>}
      {filteredData.roots.length === 0 ? (
        <p className="empty-note">در درخواست‌های انتخاب‌شده تغییری روی گره‌های WBS ثبت نشده است.</p>
      ) : (
        <div style={{ height }}>
          <ActivityGrid
            data={filteredData}
            columns={COLUMNS}
            defaultCols={DEFAULT_COLS}
            storeKey="p6-wbs-preview"
            selected={sel?.id}
            onSelect={setSel}
            ops={ops}
            rowEditable={activeReq ? (r) => !r.item?._deleted && (!activeReq.allowedScopeIds || activeReq.allowedScopeIds.includes(r.id)) : null}
          />
        </div>
      )}
      {grip}
      <div className="p6-detail" data-wbs-preview-changes>
        <ChangeRequestHistoryTable
          projectId={projectId}
          formKey="wbs"
          entityId={sel?.kind === "node" ? sel.id : null}
          title="درخواست تغییرات"
          refreshKey={changeRefresh}
        />
      </div>
    </div>
  );
}
