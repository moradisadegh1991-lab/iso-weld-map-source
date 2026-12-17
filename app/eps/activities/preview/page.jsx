"use client";
import { useMemo, useState } from "react";
import Link from "next/link";
import { usePlatform, useProjectData } from "../../../../lib/client/platform.mjs";
import { usePrefs } from "../../../../lib/client/prefs.mjs";
import ActivityGrid, { useSplit } from "../../../../components/eps/ActivityGrid";
import { COLUMNS, useVersion } from "../../../../components/eps/shared";
import { COST_FIELDS } from "../../../../lib/eps/costs.mjs";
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
  const { projectId, contractId } = usePlatform();
  const { t } = usePrefs();
  const { plan, picker } = useVersion(contractId);
  const [selectedRequestIds, setSelectedRequestIds] = useState([]);
  const [sel, setSel] = useState(null);
  const { height, grip } = useSplit("p6-activities-preview", 400);

  const { data, error } = useProjectData((id) => (plan ? `/api/eps/activities?projectId=${id}&${plan}` : null), [plan]);
  const changed = useProjectData(
    (id) => (contractId && selectedRequestIds.length
      ? `/api/eps/request-changes?projectId=${id}&contractId=${contractId}&formKey=activity&reportIds=${encodeURIComponent(selectedRequestIds.join(","))}`
      : null),
    [contractId, selectedRequestIds]
  );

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
        />
      </div>
    </div>
  );
}
