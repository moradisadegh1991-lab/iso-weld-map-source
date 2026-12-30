"use client";
import { useEffect, useState } from "react";
import { usePlatform } from "../../lib/client/platform.mjs";
import { usePrefs } from "../../lib/client/prefs.mjs";

const STATIONS = [
  { id: "overview", href: "/piping/overview", key: "w4.wb.step1" },
  { id: "intake", href: "/piping", key: "w4.wb.step2" },
  { id: "engineering", href: "/piping/execution", key: "w4.wb.step3" },
  { id: "welding", href: "/piping/welding", key: "w4.wb.step4" },
  { id: "qc", href: "/ndt-joints", key: "w4.wb.step5" },
  { id: "handover", href: "/precom", key: "w4.wb.step6" },
];

/**
 * Wave 4 PR-4.7 — Unified Piping Workbench Header & 6-Station Lifecycle Stepper.
 *
 * Displays live project indicators (Active Piping Standard, AI Dual-Router Mode / Circuit Breaker,
 * RapidOCR ONNX status, and quick link to `/project#piping-ai`) plus responsive scrollable tabs
 * connecting all 6 megaproject piping workflow stations.
 */
export default function PipingShellHeader({ active = "intake", projectId: propProjectId = null, badges = {} }) {
  const platform = usePlatform();
  const projectId = propProjectId || platform.projectId;
  const call = platform.call;
  const { t, num } = usePrefs();
  const [status, setStatus] = useState(null);

  useEffect(() => {
    if (!projectId) return;
    let gone = false;
    call(`/api/settings/piping-ai?projectId=${projectId}`)
      .then((r) => { if (!gone) setStatus(r); })
      .catch(() => {});
    return () => { gone = true; };
  }, [projectId]); // eslint-disable-line react-hooks/exhaustive-deps

  const stdCode = status?.standards?.profile_code || "IPS_NACE";
  const mode = status?.profile?.routing_mode || "HYBRID_ONLINE_AVALAI";
  const breakerOpen = Boolean(status?.breaker?.breakerOpen);
  const ocrOn = Boolean(status?.rapidOcr?.available);

  const routerLabel = breakerOpen
    ? "Circuit OPEN -> vLLM"
    : mode === "AIR_GAPPED_VLLM_ONLY"
      ? "Air-Gapped vLLM"
      : mode === "NO_MODEL_LOCAL_ONLY"
        ? "No-Model Local"
        : "AvalAI Hybrid";

  return (
    <div
      className="card no-print"
      data-piping-shell-header
      style={{ marginBottom: 12, padding: "10px 14px", display: "grid", gap: 10 }}
    >
      <div className="row" style={{ justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
        <div className="row" style={{ gap: 6, flexWrap: "wrap", alignItems: "center" }}>
          <span className="pill ok mono">{stdCode}</span>
          <span className={`pill mono ${breakerOpen ? "bad" : mode === "AIR_GAPPED_VLLM_ONLY" ? "ok" : ""}`}>
            AI: {routerLabel}
          </span>
          <span className={`pill mono ${ocrOn ? "ok" : "warn"}`}>
            OCR: {ocrOn ? "RapidOCR ONNX" : "Tesseract Fallback"}
          </span>
        </div>
        <a className="btn ghost sm" href="/project#piping-ai" data-open-piping-settings>
          {t("w4.wb.settingsBtn")}
        </a>
      </div>

      <nav
        aria-label="Piping Lifecycle"
        style={{
          display: "flex",
          gap: 6,
          overflowX: "auto",
          paddingBottom: 2,
          WebkitOverflowScrolling: "touch",
        }}
      >
        {STATIONS.map((st) => {
          const isCurrent = st.id === active;
          const count = Number(badges[st.id] || 0);
          return (
            <a
              key={st.id}
              href={st.href}
              aria-current={isCurrent ? "page" : undefined}
              className={`btn sm piping-station-tab ${isCurrent ? "piping-station-tab--active" : "ghost"}`}
              style={{
                whiteSpace: "nowrap",
                display: "inline-flex",
                alignItems: "center",
                gap: 6,
                ...(isCurrent ? { color: "#ffffff", background: "#1d4ed8", borderColor: "#1d4ed8" } : {}),
              }}
            >
              <span style={isCurrent ? { color: "#ffffff", fontWeight: 700 } : { color: "var(--ink)" }}>{t(st.key)}</span>
              {count > 0 && (
                <span
                  className="pill warn mono"
                  style={{
                    padding: "0 6px",
                    fontSize: 11,
                    ...(isCurrent ? { color: "#ffffff", borderColor: "rgba(255,255,255,.45)", background: "rgba(255,255,255,.18)" } : {}),
                  }}
                >
                  {num(count)}
                </span>
              )}
            </a>
          );
        })}
      </nav>
    </div>
  );
}
