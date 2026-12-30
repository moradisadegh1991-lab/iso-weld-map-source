"use client";
import { usePlatform } from "../../lib/client/platform.mjs";
import { usePrefs } from "../../lib/client/prefs.mjs";
import DossierPanel from "../../components/completions/DossierPanel";

export default function DossierPage() {
  const { project, projectId } = usePlatform();
  const { t } = usePrefs();
  return (
    <div className="page">
      <div className="pagehead">
        <div>
          <h1>{t("dos.title")}</h1>
          <span className="sub">{project ? `${project.code} — ${project.name}` : t("dos.sub")}</span>
        </div>
      </div>
      {!projectId ? <p className="empty-note">{t("int.pickProject")}</p> : <DossierPanel />}
    </div>
  );
}
