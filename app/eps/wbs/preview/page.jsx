"use client";
import { useMemo, useState } from "react";
import Link from "next/link";
import { usePlatform, useProjectData } from "../../../../lib/client/platform.mjs";
import { usePrefs } from "../../../../lib/client/prefs.mjs";
import ActivityGrid, { useSplit } from "../../../../components/eps/ActivityGrid";
import { COLUMNS, useVersion } from "../../../../components/eps/shared";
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
  const { projectId, contractId } = usePlatform();
  const { t } = usePrefs();
  const { pmsId, versionId, picker } = useVersion(contractId, { form: "wbs" });
  const [selectedRequestIds, setSelectedRequestIds] = useState([]);
  const [sel, setSel] = useState(null);
  const { height, grip } = useSplit("p6-wbs-preview", 400);

  const { data, error } = useProjectData(
    (id) => (pmsId ? `/api/eps?projectId=${id}&pmsId=${pmsId}${versionId ? `&versionId=${versionId}` : ""}` : null),
    [pmsId, versionId]
  );
  const changed = useProjectData(
    (id) => (contractId && selectedRequestIds.length
      ? `/api/eps/request-changes?projectId=${id}&contractId=${contractId}&formKey=wbs&reportIds=${encodeURIComponent(selectedRequestIds.join(","))}`
      : null),
    [contractId, selectedRequestIds]
  );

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
        />
      </div>
    </div>
  );
}
