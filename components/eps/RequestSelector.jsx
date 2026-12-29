"use client";
import { useEffect, useMemo, useState } from "react";
import { useProjectData } from "../../lib/client/platform.mjs";

export function useEligibleRequests({ projectId, contractId, formKey, includeClosed = false, matchTiles = null, allowNoContract = false }) {
  const tilesParam = Array.isArray(matchTiles) && matchTiles.length ? `&matchTiles=${encodeURIComponent(matchTiles.join(","))}` : "";
  const closedParam = includeClosed ? "&includeClosed=1" : "";
  const enabled = !!contractId || allowNoContract || formKey === "numbering";
  const cParam = contractId ? `&contractId=${contractId}` : "";
  const { data, error, reload } = useProjectData(
    (id) => (enabled ? `/api/eps/request-changes?projectId=${id}${cParam}&formKey=${encodeURIComponent(formKey)}&mode=eligible${closedParam}${tilesParam}` : null),
    [contractId, formKey, includeClosed, tilesParam, allowNoContract]
  );
  const requests = useMemo(() => data?.requests || [], [data]);
  return {
    requests,
    loading: !data && !error && enabled,
    error,
    reload,
  };
}

/**
 * Single-select listbox «درخواست‌های ایجاد شده» placed on editing forms
 * (EPS/PMS, WBS, Activities P6, Planning).
 */
export function RequestSelector({
  projectId,
  contractId = null,
  formKey,
  value,
  onChange,
  label = "درخواست‌های ایجاد شده",
  allowNoContract = false,
}) {
  const { requests, loading } = useEligibleRequests({ projectId, contractId, formKey, includeClosed: false, allowNoContract });

  useEffect(() => {
    if (!requests.length) return;
    if (!value && typeof window !== "undefined") {
      const sp = new URLSearchParams(window.location.search);
      const urlReq = sp.get("requestId") || sp.get("report");
      if (urlReq) {
        const hit = requests.find((r) => r.id === urlReq);
        if (hit) { onChange(hit); return; }
      }
    }
    if (value && !requests.some((r) => r.id === value)) {
      onChange(null);
    } else if (value) {
      const hit = requests.find((r) => r.id === value);
      if (hit) onChange(hit);
    }
  }, [requests]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <span className="req-picker" data-request-selector={formKey}>
      <label htmlFor={`req-sel-${formKey}`} className="sm">{label}</label>
      <select
        id={`req-sel-${formKey}`}
        aria-label={label}
        value={value || ""}
        onChange={(e) => {
          const picked = requests.find((r) => r.id === e.target.value) || null;
          onChange(picked);
        }}
      >
        <option value="">
          {loading ? "در حال بارگذاری…" : requests.length ? "— انتخاب درخواست —" : "درخواست فعالی تعریف نشده"}
        </option>
        {requests.map((r) => (
          <option key={r.id} value={r.id}>
            {r.reportNo} — {r.title} ({r.workflowName}{r.stageName ? ` · ${r.stageName}` : ""})
          </option>
        ))}
      </select>
    </span>
  );
}

/**
 * Multi-select listbox for change-request preview screens (/eps/preview,
 * /eps/wbs/preview, /eps/activities/preview, /eps/planning/preview).
 */
export function MultiRequestSelector({
  projectId,
  contractId,
  formKey,
  matchTiles = null,
  values = [],
  onChange,
  onSelectRequests = null,
  label = "درخواست‌های مرتبط",
}) {
  const { requests, loading } = useEligibleRequests({
    projectId,
    contractId,
    formKey,
    includeClosed: true,
    matchTiles,
  });
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (!requests.length) return;
    if (!values.length && typeof window !== "undefined") {
      const sp = new URLSearchParams(window.location.search);
      const urlReq = sp.get("requestId") || sp.get("report");
      if (urlReq && requests.some((r) => r.id === urlReq)) {
        onChange([urlReq]);
      }
    }
  }, [requests]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (onSelectRequests) {
      const selected = values.map((id) => requests.find((r) => r.id === id)).filter(Boolean);
      onSelectRequests(selected);
    }
  }, [values, requests]); // eslint-disable-line react-hooks/exhaustive-deps

  const toggle = (id) => {
    if (values.includes(id)) onChange(values.filter((x) => x !== id));
    else onChange([...values, id]);
  };

  return (
    <div className="req-multi" data-multi-request-selector={formKey}>
      <button
        type="button"
        className="btn ghost sm"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
      >
        {label}: {values.length ? `${values.length} درخواست انتخاب‌شده` : loading ? "در حال بارگذاری…" : "همه / انتخاب درخواست‌ها"} ▾
      </button>
      {open && (
        <div className="req-multi-panel" role="group" aria-label={label}>
          <div className="row" style={{ gap: 6, marginBottom: 6, flexWrap: "wrap" }}>
            <button type="button" className="btn ghost sm" onClick={() => onChange(requests.map((r) => r.id))}>انتخاب همه</button>
            <button type="button" className="btn ghost sm" onClick={() => onChange([])}>پاک کردن</button>
            <button type="button" className="btn ghost sm" style={{ marginInlineStart: "auto" }} onClick={() => setOpen(false)}>بستن</button>
          </div>
          {requests.length === 0 ? (
            <p className="sm muted" style={{ margin: 4 }}>درخواستی با دسترسی به این فرم در گردش کارها یافت نشد.</p>
          ) : (
            requests.map((r) => (
              <label key={r.id} className="req-multi-item sm">
                <input
                  type="checkbox"
                  checked={values.includes(r.id)}
                  onChange={() => toggle(r.id)}
                />
                <span className="mono">{r.reportNo}</span>
                <span style={{ flex: 1 }}>{r.title}</span>
                <span className="muted">({r.workflowName}{r.stageName ? ` · ${r.stageName}` : ""})</span>
              </label>
            ))
          )}
        </div>
      )}
    </div>
  );
}
