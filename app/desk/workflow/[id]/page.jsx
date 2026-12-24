"use client";
import { useMemo, useState } from "react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { usePlatform, useProjectData } from "../../../../lib/client/platform.mjs";
import { usePrefs } from "../../../../lib/client/prefs.mjs";
import { WorkflowRequestManager, RequestHorizontalSubforms } from "../../../../components/desk/RequestSubforms";

const tsOf = (row) => {
  const v = Date.parse(row?.updatedAt || row?.createdAt || "");
  return Number.isFinite(v) ? v : 0;
};

export default function DeskWorkflowPage() {
  const params = useParams();
  const router = useRouter();
  const wfId = decodeURIComponent(String(params?.id || ""));
  const { projectId, contractId } = usePlatform();
  const { t, num } = usePrefs();
  const { data, error, reload } = useProjectData((pid) => `/api/desk?projectId=${pid}&contractId=${contractId || ""}`);
  const [selectedId, setSelectedId] = useState(null);

  const workflow = useMemo(() => {
    if (!data) return null;
    const match = (w) => w.id === wfId || w.code === wfId;
    const actionable = (data.actionableWorkflows || []).find(match);
    if (actionable) return actionable;
    const accessible = (data.accessibleWorkflows || []).find(match);
    if (accessible) return accessible;
    const mine = (data.myWorkflows || []).find(match);
    return mine ? { ...mine, canCreate: false, canDelete: false, headerFields: [] } : null;
  }, [data, wfId]);

  const requests = useMemo(() => {
    if (!data || !workflow) return [];
    const seen = new Map();
    for (const row of [...(data.myRequests || []), ...(data.active || []), ...(data.archive || [])]) {
      if (row?.id && !seen.has(row.id)) seen.set(row.id, row);
    }
    return [...seen.values()]
      .filter((r) => r.workflowId === workflow.id)
      .sort((a, b) => tsOf(b) - tsOf(a));
  }, [data, workflow]);

  const selected = requests.find((r) => r.id === selectedId) || requests[0] || null;

  return (
    <div className="page">
      <div className="pagehead">
        <h1>{t("dk.wfPage.title", { name: workflow?.name || wfId })}</h1>
        <span className="sub">
          {workflow?.code ? <><bdi dir="ltr" className="mono">{workflow.code}</bdi> · </> : null}
          {workflow ? t("dk.wfPage.sub", { n: num(requests.length) }) : null}
        </span>
        <Link href="/desk" className="btn ghost sm" data-wf-page-back>{t("dk.wfPage.back")}</Link>
      </div>
      {error && <p className="err" role="alert">{error}</p>}
      {!data && !error && <p className="muted">{t("common.loading")}</p>}
      {data && !workflow && <p className="empty-note">{t("dk.wfPage.notFound")}</p>}
      {data && workflow && (
        <>
          <WorkflowRequestManager
            key={workflow.id}
            workflow={workflow}
            requests={requests}
            projectId={projectId}
            contractId={contractId}
            standalone
            selectedId={selected?.id || null}
            onClose={() => router.push("/desk")}
            onRefresh={reload}
            onSelectRequest={setSelectedId}
          />
          <section className="card" data-wf-page-subforms>
            {selected ? (
              <>
                <h2>{t("dk.wfPage.subforms", { no: selected.reportNo })}</h2>
                <RequestHorizontalSubforms key={selected.id} request={selected} onParentRefresh={reload} />
              </>
            ) : (
              <p className="empty-note">{t("dk.wfPage.pick")}</p>
            )}
          </section>
        </>
      )}
    </div>
  );
}
