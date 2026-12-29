"use client";
import React, { useEffect, useMemo, useRef, useState } from "react";
import { DUTY_PLANNING_FORMS } from "../../lib/eps/duty-forms.mjs";
import { useRouter } from "next/navigation";
import { usePlatform, useProjectData } from "../../lib/client/platform.mjs";
import { useConfirm } from "../ui/ConfirmDialog";
import Fold from "../../components/ui/Fold";
import TreeEditor from "../../components/ui/TreeEditor";
import TableKit from "../../components/ui/TableKit";
import TileTabs from "../ui/TileTabs";
import { FieldAdvancedConfig } from "../forms/FieldSchemaEditor";
import { usePrefs } from "../../lib/client/prefs.mjs";

/**
 * Workflow setup (owner's requirements of 2026-10-18, items 1–3):
 *
 *   forms        each report type and the workflow it follows
 *   duties       a post with the access it carries, and who holds it now
 *   the tree     workflows in folders; a node with stages is a workflow
 *   a workflow   its stages in order, the review groups of each in priority
 *                order, the people named in a group and the duties placed in
 *                it — each with its rights, days to review, the pages it
 *                reaches and the tree rows it may change — and its pages
 *
 * What the rights allow is decided by lib/reports/workflow.mjs; this page
 * only says who holds them. A form's designer sees only the workflows their
 * forms follow; the forms, the duties and the tree are the project manager's.
 */
const blankDuty = { id: null, code: "", name: "", description: "", permissions: ["view"], roleId: null, active: true, formRules: [], pmsScope: [], planningForms: {}, tiles: [] };

function diffArr(prev = [], next = []) {
  const p = new Set(prev || []);
  const n = new Set(next || []);
  const added = [...n].filter((x) => !p.has(x));
  const removed = [...p].filter((x) => !n.has(x));
  return added.length || removed.length ? { added, removed } : null;
}

function computeDutyDelta(prev, next) {
  if (!prev || !next) return null;
  const delta = {};
  const perms = diffArr(prev.permissions, next.permissions);
  if (perms) delta.permissions = perms;
  const tiles = diffArr(prev.tiles, next.tiles);
  if (tiles) delta.tiles = tiles;
  const pmsScope = diffArr(prev.pmsScope, next.pmsScope);
  if (pmsScope) delta.pmsScope = pmsScope;

  const prevPf = prev.planningForms || {};
  const nextPf = next.planningForms || {};
  const prevKeys = new Set(Object.keys(prevPf));
  const nextKeys = new Set(Object.keys(nextPf));
  const addedKeys = [...nextKeys].filter((k) => !prevKeys.has(k));
  const removedKeys = [...prevKeys].filter((k) => !nextKeys.has(k));
  const perKey = {};
  for (const k of nextKeys) {
    const d = diffArr(prevPf[k] || [], nextPf[k] || []);
    if (d) perKey[k] = d;
  }
  if (addedKeys.length || removedKeys.length || Object.keys(perKey).length) {
    delta.planningForms = { addedKeys, removedKeys, perKey };
  }

  const prevRules = prev.formRules || [];
  const nextRules = next.formRules || [];
  const prevByForm = new Map(prevRules.map((r) => [r.formId, r]));
  const nextByForm = new Map(nextRules.map((r) => [r.formId, r]));
  const addedRules = nextRules.filter((r) => {
    const old = prevByForm.get(r.formId);
    return !old || JSON.stringify(old.rows || []) !== JSON.stringify(r.rows || []);
  });
  const removedRules = prevRules.filter((r) => !nextByForm.has(r.formId)).map((r) => r.formId);
  if (addedRules.length || removedRules.length) {
    delta.formRules = { added: addedRules, removed: removedRules };
  }
  return Object.keys(delta).length ? delta : null;
}

export default function ReportSetup({ rolesOnly = false }) {
  const { projectId, contractId, call, reload: reloadShell, registerDirtyGuard } = usePlatform();
  const { t: tr, L } = usePrefs();
  const { data, error, reload } = useProjectData((id) => `/api/report-setup?projectId=${id}&trees=1${contractId ? `&contractId=${contractId}` : ""}`, [contractId]);
  const [msg, setMsg] = useState(null);
  const [ok, setOk] = useState(null);
  // a form's designer arrives from the forms page with ?type=ID: its workflow opens
  const [typeId] = useState(() => (typeof window !== "undefined" && new URLSearchParams(window.location.search).get("type")) || null);
  const [wfId, setWfId] = useState(null);
  const [nt, setNt] = useState({ code: "", name: "", description: "" });
  const [nw, setNw] = useState({ name: "", code: "", parentId: "", description: "" });
  const [nd, setNd] = useState(blankDuty);
  const [roleId, setRoleId] = useState(null);
  const [dutyId, setDutyId] = useState(null);
  const [dutyTab, setDutyTab] = useState("users");
  const shared = useProjectData((id) => rolesOnly && contractId ? `/api/org?projectId=${id}&contractId=${contractId}&inherited=roles` : null, [rolesOnly, contractId]);
  const [sharedSelection, setSharedSelection] = useState(null);
  const [sharedDutyKey, setSharedDutyKey] = useState(null);
  const [confirm, confirmation] = useConfirm();
  const ask = (title) => confirm({ title, badge: "", confirmLabel: tr("tk.yes"), cancelLabel: tr("common.cancel") });

  useEffect(() => registerDirtyGuard(() => !!(nd.name?.trim() || nw.name?.trim())), [registerDirtyGuard, nd.name, nw.name]);

  useEffect(() => {
    setWfId(null);
    setRoleId(null);
    setDutyId(null);
    setNd(blankDuty);
    setSharedSelection(null);
    setSharedDutyKey(null);
    setMsg(null);
    setOk(null);
  }, [contractId]);

  async function post(body, done) {
    setMsg(null); setOk(null);
    try { const r = await call("/api/report-setup", { method: "POST", body: JSON.stringify({ projectId, contractId: contractId || null, ...body }) }); reload(); if (["duty", "duty-remove", "duty-member", "duty-member-remove", "group-duty", "group-duty-remove", "member", "member-remove"].includes(body.kind)) reloadShell(); if (done) setOk(done); return r || true; }
    catch (e) { setMsg(e.message); return null; }
  }
  const perm = (k) => L(`report.perm.${k}`, data.permissions[k]);
  const allWorkflows = useMemo(() => [...(data?.workflows || []), ...(data?.inheritedWorkflows || [])], [data]);
  const tree = useMemo(() => {
    if (!data) return [];
    const by = new Map(allWorkflows.map((w) => [w.id, { ...w, children: [] }]));
    const roots = [];
    for (const w of by.values()) (w.parentId && by.has(w.parentId) ? by.get(w.parentId).children : roots).push(w);
    return roots;
  }, [data, allWorkflows]);
  if (error) return <p className="err">{error}</p>;
  if (!data) return <p className="muted">{tr("common.loading")}</p>;
  const may = data.may || {};
  const fromType = data.types.find((x) => x.id === typeId)?.workflow_id;
  const wf = allWorkflows.find((w) => w.id === (wfId || fromType)) || allWorkflows.find((w) => w.stages > 0) || null;

  if (rolesOnly) {
    if (!may.duties) return null;
    const roleDuties = data.duties.filter((d) => (d.roleId || null) === roleId);
    const sharedParty = shared.data?.rows.find((row) => row.key === sharedSelection?.partyId);
    function findNode(nodes, key) {
      for (const node of nodes) {
        if (node.key === key) return node;
        const nested = findNode(node.children, key);
        if (nested) return nested;
      }
      return null;
    }
    const sharedRole = sharedParty && findNode(sharedParty.children, sharedSelection.key);
    const inheritedDuties = sharedRole?.children.filter((node) => node.kind === "duty") || [];
    const sharedDuty = inheritedDuties.find((duty) => duty.key === sharedDutyKey);
    async function changeLink(stakeholderId, fields) {
      setMsg(null);
      try {
        await call("/api/org", { method: "POST", body: JSON.stringify({
          projectId, contractId, stakeholderId, kind: "share-extension", category: "roles", ...fields,
        }) });
        await Promise.all([shared.reload(), reload()]);
        return true;
      } catch (failure) { setMsg(failure.message); return false; }
    }
    async function saveSharedAccess(stakeholderId, fields) {
      setMsg(null); setOk(null);
      try {
        await call("/api/org", { method: "POST", body: JSON.stringify({
          projectId, contractId, stakeholderId, kind: "share-duty-access", ...fields,
        }) });
        await Promise.all([shared.reload(), reload(), reloadShell()]);
        setOk(fields.remove ? "سطح دسترسی محلی حذف شد." : tr("rs.dutySaved"));
        return true;
      } catch (failure) { setMsg(failure.message); return false; }
    }
    const editingRole = data.roles.find(r=>r.id === (nd.roleId ?? roleId));
    const party = data.stakeholders.find(s=>s.id === (editingRole?.stakeholder_id || sharedParty?.key));
    const allowedForms = new Set((data.catalogForms || []).filter(t => (!t.form_contract_id || t.form_contract_id === contractId) &&
      (!t.form_company_id || !party || t.form_company_id === party?.company_id)).map(t => "/forms/" + t.code));
    const dutyCatalog = data.tileCatalog.map(g=>({...g,sections:g.sections.map(s=>({...s,
      tiles:s.tiles.filter(t=>!t.href.startsWith("/forms/") || allowedForms.has(t.href))}))}));
    const currentDuty = sharedDuty?.localKey
      ? data.duties.find((d) => d.id === sharedDuty.localKey)
      : roleDuties.find((d) => d.id === dutyId);
    const chooseDuty = (d) => {
      setDutyId(d.id);
      setNd({ id: d.id, code: d.code || "", name: d.name, description: d.description || "", permissions: d.permissions,
        roleId: d.roleId || "", active: d.active, formRules: d.formRules || [], pmsScope: d.pmsScope || [],
        planningForms: d.planningForms || {}, tiles: d.tiles || [] });
    };
    const combinedAccessRows = [
      ...inheritedDuties.map((duty) => {
        const local = duty.localKey ? data.duties.find((d) => d.id === duty.localKey) : null;
        if (local) {
          return { key: `loc:${local.id}`, name: local.name, shared: false, sourceLabel: "محلی (قرارداد جاری)", permissions: local.permissions || ["view"], select: () => { setSharedDutyKey(duty.key); chooseDuty(local); } };
        }
        const rows = [{ key: `sh:${duty.key}`, name: duty.label, shared: true, sourceLabel: "اشتراکی (قرارداد مبنا)", permissions: duty.permissions || ["view"], select: () => { setSharedDutyKey(duty.key); setDutyId(null); setNd(blankDuty); } }];
        if (duty.localAccess) {
          rows.push({ key: `shloc:${duty.key}`, name: duty.label, shared: false, sourceLabel: "محلی روی وظیفهٔ اشتراکی (قرارداد جاری)", permissions: duty.localAccess.permissions || ["view"], select: () => { setSharedDutyKey(duty.key); setDutyId(null); setNd(blankDuty); } });
        }
        return rows;
      }).flat(),
      ...(!sharedSelection ? roleDuties.map((d) => ({
        key: `duty:${d.id}`, name: d.name, shared: false, sourceLabel: "محلی (قرارداد جاری)", permissions: d.permissions || ["view"], select: () => chooseDuty(d),
      })) : []),
    ];
    return <section>
      {confirmation}
      {msg && <p className="err" role="alert">{msg}</p>}
      {ok && <p className="okmsg" role="status">{ok}</p>}
      {shared.error && <p className="err" role="alert">{shared.error}</p>}
      <Roles data={data} inherited={shared.data?.rows || []} onLink={changeLink} post={post} tr={tr}
        selected={sharedSelection?.id || roleId} onSelect={(id, inheritedNode) => {
          const localDuty = data.duties.find((duty) => duty.id === id);
          setSharedSelection(inheritedNode || null);
          setSharedDutyKey(null);
          setRoleId(localDuty ? localDuty.roleId : id);
          setDutyTab("users");
          if (localDuty) chooseDuty(localDuty);
          else { setDutyId(null); setNd(blankDuty); }
        }} />
      {sharedRole && <section className="card" data-shared-role-duties>
        <h2>وظایف زیرمجموعهٔ نقش · {sharedRole.label} {!sharedRole.localId && <small className="shared-mark">(اشتراکی)</small>}</h2>
        <SharedDutyCreate key={sharedSelection.id} tr={tr}
          roles={data.roles.filter((role) => role.contract_id === contractId && role.stakeholder_id === sharedParty.key)}
          save={(newDuty) => changeLink(sharedParty.key, { parentKey: sharedRole.key, newDuty })} />
        <ul>{inheritedDuties.map((duty) => {
          const local = data.duties.find((d) => d.id === duty.localKey);
          return <li key={duty.key}>
            <button type="button" className="link" disabled={!!duty.localKey && !local}
              aria-pressed={sharedDutyKey === duty.key} onClick={() => {
                setDutyTab("users");
                setSharedDutyKey(duty.key);
                if (local) chooseDuty(local);
                else { setDutyId(null); setNd(blankDuty); }
              }}>{duty.label}</button> {!duty.localId && <small className="shared-mark">(اشتراکی)</small>}
            {duty.localId && <>
              <button type="button" className="btn ghost sm"
                onClick={() => changeLink(sharedParty.key, { removeId: duty.localId })}>حذف پیوند محلی</button>
              {local && <button type="button" className="btn ghost sm" onClick={async () => {
                if (await ask(tr("tk.deleteMany", { n: 1 }))) {
                  if (await post({ kind: "duty-remove", id: local.id, contractId })) await shared.reload();
                }
              }}>{tr("dr.remove")}</button>}
            </>}
          </li>;
        })}</ul>
      </section>}
      {!sharedSelection && (
        <div className="card" data-duties>
          <h2>{tr("rs.duties")}</h2>
          <p className="sm muted">{tr("rs.dutiesNote")}</p>
          {roleDuties.length === 0 ? <p className="empty-note">{tr("rs.noDuties")}</p> : (
            <TableKit key={roleId || "unassigned"} name="report-setup-duties"
              onDelete={(id) => post({ kind: "duty-remove", id })}
              rowEdit={{
                fields: [{ col: tr("rs.code"), name: "code", type: "text" }, { col: tr("rs.duty"), name: "name", type: "text" },
                  { col: tr("rs.desc"), name: "description", type: "text" },
                  { col: tr("rs.active"), name: "active", type: "select", options: [["true", tr("tk.yes")], ["false", tr("tk.no")]] }],
                value: (id) => { const d = data.duties.find((x) => x.id === id); return { code: d?.code || "", name: d?.name || "", description: d?.description || "", active: String(d?.active !== false) }; },
                onSave: (id, v) => { const d = data.duties.find((x) => x.id === id); return post({ kind: "duty", id, code: v.code, name: v.name, description: v.description, permissions: d.permissions, roleId: d.roleId, active: v.active === "true" }, tr("rs.dutySaved")); },
                onAdd: (v) => post({ kind: "duty", code: v.code, name: v.name, description: v.description, permissions: ["view"], roleId: roleId || null, active: v.active !== "false" }, tr("rs.dutySaved")),
              }}><table className="dtable">
              <thead><tr><th>{tr("rs.code")}</th><th>{tr("rs.duty")}</th><th>{tr("rs.desc")}</th><th>{tr("rs.active")}</th><th>{tr("rs.role")}</th><th>{tr("rs.h.rights")}</th><th>{tr("rs.holders")}</th><th>{tr("rs.usedIn")}</th><th /></tr></thead>
              <tbody>{roleDuties.map((d) => (
                <tr key={d.id} data-key={d.id} data-duty={d.code || d.name} onClick={(event) => { if (!event.target.closest("button, input, select, a")) chooseDuty(d); }}>
                  <td className="mono">{d.code || "—"}</td><td><button type="button" className="btn ghost sm" aria-pressed={currentDuty?.id === d.id}
                    onClick={() => chooseDuty(d)}>{d.name}</button></td>
                  <td>{d.description || "—"}</td>
                  <td>{tr(d.active ? "tk.yes" : "tk.no")}</td>
                  <td className="sm">{d.roleName ? `${d.contractNo} › ${d.roleName}` : "—"}</td>
                  <td className="sm">{d.permissions.map(perm).join(tr("c.sep"))}</td>
                  <td>{d.members.length}</td>
                  <td className="sm">{d.usedIn.join(" · ") || "—"}</td>
                  <td style={{ whiteSpace: "nowrap" }}>
                    <button className="btn ghost sm" type="button" onClick={() => chooseDuty(d)}>{tr("dr.edit")}</button>
                    <button className="btn ghost sm" type="button" onClick={async () => { if (await ask(tr("tk.deleteMany", { n: 1 }))) await post({ kind: "duty-remove", id: d.id }); }}>{tr("dr.remove")}</button></td>
                </tr>))}</tbody></table></TableKit>)}
          {!data.stakeholders.some((s) => s.id === roleId) && <Fold title={nd.id ? tr("rs.editDuty", { name: nd.name }) : tr("rs.newDuty")} open={nd.id ? true : undefined} onClose={() => setNd(blankDuty)}>
            <form onSubmit={async (e) => {
              e.preventDefault();
              if (!nd.id && !(await ask(tr("tk.addAsk")))) return;
              const result = await post({ kind: "duty", ...nd, roleId: (nd.roleId ?? roleId) || null }, tr("rs.dutySaved"));
              if (result?.row) { setNd(blankDuty); setDutyId(result.row.id); }
            }}>
              <div className="grid2">
                <div className="field"><label htmlFor="du-name">{tr("rs.duty")}</label><input id="du-name" required value={nd.name} onChange={(e) => setNd({ ...nd, name: e.target.value })} /></div>
                <div className="field"><label htmlFor="du-code">{tr("rs.code")}</label><input id="du-code" dir="ltr" value={nd.code} onChange={(e) => setNd({ ...nd, code: e.target.value })} /></div>
                <div className="field"><label htmlFor="du-desc">{tr("rs.desc")}</label><input id="du-desc" value={nd.description} onChange={(e) => setNd({ ...nd, description: e.target.value })} /></div>
                <div className="field"><label htmlFor="du-role">{tr("rs.role")}</label>
                  <select id="du-role" value={(nd.roleId ?? roleId) || ""} onChange={(e) => setNd({ ...nd, roleId: e.target.value })}>
                    <option value="">{tr("rs.noRole")}</option>{data.roles.filter((r) => r.contract_id === contractId).map((r) => <option key={r.id} value={r.id}>{r.contract_no} › {r.name}</option>)}</select></div>
              </div>
              <label>{tr("rs.active")} <select value={String(nd.active)} onChange={(e) => setNd({ ...nd, active: e.target.value === "true" })}><option value="true">{tr("tk.yes")}</option><option value="false">{tr("tk.no")}</option></select></label>
              {!nd.id && (
                <AccessSubform
                  data={data} catalog={dutyCatalog} perm={perm} tr={tr}
                  roleId={nd.roleId ?? roleId} fallbackContractId={contractId}
                  value={nd} onChange={(patch) => setNd({ ...nd, ...patch })}
                  formKey={nd.id || "new"}
                />
              )}
              <div style={{ display: "flex", gap: 8, marginTop: 8 }}>
                <button className="btn" type="submit">{tr("rs.saveDuty")}</button>
                {nd.id && <button className="btn ghost" type="button" onClick={() => setNd(blankDuty)}>{tr("common.cancel")}</button>}</div>
            </form>
          </Fold>}
        </div>)}
      <div className="ptabs" role="tablist" aria-label="جزئیات وظیفه">
        <button type="button" role="tab" aria-selected={dutyTab === "users"} onClick={() => setDutyTab("users")}>{tr("rs.dutyUsers")}</button>
        <button type="button" role="tab" aria-selected={dutyTab === "rights"} onClick={() => setDutyTab("rights")}>سطح دسترسی</button>
      </div>
      {dutyTab === "users" && <div className="card" data-duty-members>
        {currentDuty
          ? <Holders key={currentDuty.id} duty={currentDuty} appointments={data.appointments.filter(a=>!party || party.company_id === a.company_id)} users={data.users} post={post} ask={ask} />
          : sharedDuty ? <>
            <h3>{sharedDuty.label} <small className="shared-mark">(اشتراکی)</small></h3>
            <ul>{sharedDuty.children.filter((node) => node.kind === "user").map((user) => <li key={user.key}>
              {user.label} {user.localId ? <button type="button" className="btn ghost sm"
                onClick={() => changeLink(sharedParty.key, { removeId: user.localId })}>حذف پیوند محلی</button> : <small className="shared-mark">(اشتراکی)</small>}
            </li>)}</ul>
            {!!sharedDuty.choices?.length && <label>الصاق کاربر محلی <select value="" onChange={(e) => {
              if (e.target.value) changeLink(sharedParty.key, { parentKey: sharedDuty.key, localKey: e.target.value });
            }}>
              <option value="">انتخاب کاربر</option>{sharedDuty.choices.map((user) => <option key={user.key} value={user.key}>{user.label}</option>)}
            </select></label>}
          </> : <p className="empty-note">{tr("rs.pickDuty")}</p>}
      </div>}
      {dutyTab === "rights" && combinedAccessRows.length > 0 && (
        <section className="card" data-combined-access-summary>
          <h2>سطوح دسترسی وظایف (ترکیبی اشتراکی و محلی)</h2>
          <table className="dtable sm">
            <thead><tr><th>{tr("rs.duty")}</th><th>منبع سطح دسترسی</th><th>{tr("rs.h.rights")}</th><th>وضعیت ویرایش</th></tr></thead>
            <tbody>{combinedAccessRows.map((row) => (
              <tr key={row.key} onClick={row.select} style={{ cursor: "pointer" }}>
                <td>{row.name} {row.shared && <small className="shared-mark">(اشتراکی)</small>}</td>
                <td>{row.sourceLabel} {row.shared && <small className="shared-mark">(اشتراکی)</small>}</td>
                <td>{row.permissions.map(perm).join(tr("c.sep"))}</td>
                <td className="sm muted">{row.shared ? "فقط مشاهده (غیرقابل ویرایش/حذف)" : "قابل ویرایش و حذف"}</td>
              </tr>
            ))}</tbody>
          </table>
        </section>
      )}
      {dutyTab === "rights" && !currentDuty && !sharedDuty && <p className="empty-note">{tr("rs.pickDuty")}</p>}
      {dutyTab === "rights" && !currentDuty && sharedDuty && <>
        <section className="card" data-shared-duty-readonly>
          <h2>سطح دسترسی اشتراکی وظیفه · {sharedDuty.label} <small className="shared-mark">(اشتراکی)</small></h2>
          <p className="sm muted">منبع: قرارداد مبنا — فقط قابل مشاهده (غیرقابل ویرایش و غیرقابل حذف)</p>
          <AccessSubform
            disabled
            data={data} catalog={dutyCatalog} perm={perm} tr={tr}
            roleId={null} fallbackContractId={null}
            value={{
              permissions: sharedDuty.permissions || ["view"],
              tiles: sharedDuty.tiles || [],
              formRules: sharedDuty.formRules || [],
              planningForms: sharedDuty.planningForms || {},
              pmsScope: sharedDuty.pmsScope || [],
            }}
            onChange={() => {}}
            formKey={`sh-${sharedDuty.key}`}
          />
        </section>
        <SharedDutyLocalAccess
          key={`${contractId}:${sharedDuty.key}`}
          sharedDuty={sharedDuty}
          stakeholderId={sharedParty?.key}
          contractId={contractId}
          data={data}
          catalog={dutyCatalog}
          perm={perm}
          tr={tr}
          ask={ask}
          save={saveSharedAccess}
        />
      </>}
      {dutyTab === "rights" && currentDuty && nd.id===currentDuty.id && <section className="card" data-local-duty-access>
        <h2>سطح دسترسی وظیفهٔ محلی · {currentDuty.name}</h2>
        <p className="sm muted">منبع: قرارداد جاری (قابل مشاهده، ویرایش و حذف)</p>
        {sharedDuty?.localKey && <div className="grid2">
          <label>{tr("rs.duty")} <input required value={nd.name} onChange={(e) => setNd({ ...nd, name: e.target.value })} /></label>
          <label>{tr("rs.code")} <input dir="ltr" value={nd.code} onChange={(e) => setNd({ ...nd, code: e.target.value })} /></label>
          <label>{tr("rs.desc")} <input value={nd.description} onChange={(e) => setNd({ ...nd, description: e.target.value })} /></label>
        </div>}
        <AccessSubform
          data={data} catalog={dutyCatalog} perm={perm} tr={tr}
          roleId={nd.roleId ?? roleId} fallbackContractId={contractId}
          value={nd} onChange={(patch) => setNd({ ...nd, ...patch })}
          formKey={nd.id || "new"}
        />
        <div className="row" style={{ marginTop: 8 }}>
          <button type="button" className="btn" disabled={!nd.name.trim()} onClick={async () => {
            const delta = computeDutyDelta(currentDuty, nd);
            const saved = await post({ kind: "duty", ...nd }, tr("rs.dutySaved"));
            if (saved) {
              if (delta && (currentDuty.usedIn || []).length > 0) {
                const syncConfirmed = await ask("تغییرات سطح دسترسی این وظیفه ثبت شد. آیا فقط تغییرات اعمال‌شده بر این وظیفه به گردش کارهایی که این وظیفه به آن‌ها الصاق شده نیز اعمال گردد؟");
                if (syncConfirmed) {
                  await post({ kind: "duty-sync-workflows", dutyId: currentDuty.id, delta }, "تغییرات سطح دسترسی وظیفه بر روی گردش کارهای متصل اعمال شد.");
                }
              }
              await shared.reload();
            }
          }}>{tr("common.save")}</button>
          <button type="button" className="btn ghost" onClick={async () => {
            if (await ask(tr("tk.deleteMany", { n: 1 }))) {
              if (await post({ kind: "duty-remove", id: currentDuty.id, contractId })) {
                setDutyId(null); setNd(blankDuty); await shared.reload();
              }
            }
          }}>{tr("dr.remove")}</button>
        </div>
      </section>}
    </section>;
  }

  return (
    <div className="page">
      <div className="pagehead"><h1>{tr("rs.title")}</h1>
        <span className="sub">{tr("rs.sub2", { forms: data.types.length, flows: data.workflows.filter((w) => w.stages).length, duties: data.duties.length })}</span></div>
      {msg && <p className="err" role="alert">{msg}</p>}
      {ok && <p className="okmsg" role="status">{ok}</p>}

      <div className="card">
        <h2>{tr("rs.forms")}</h2>
        {data.types.length === 0 ? <p className="empty-note">{tr("rs.noTypes")}</p> : (
          <TableKit name="report-setup-forms"><table className="dtable">
            <thead><tr><th>{tr("rs.code")}</th><th>{tr("rs.name")}</th><th>{tr("rs.workflow")}</th><th>{tr("rs.reportsN")}</th></tr></thead>
            <tbody>{data.types.map((x) => (
              <tr key={x.id} data-form={x.code}>
                <td className="mono">{x.code}</td><td>{x.name}</td>
                <td>{may.types ? (
                  <select aria-label={tr("rs.workflowOf", { name: x.name })} value={x.workflow_id || ""} disabled={x.reports > 0}
                    title={x.reports > 0 ? tr("rs.attachLocked") : undefined}
                    onChange={(e) => post({ kind: "attach", reportTypeId: x.id, workflowId: e.target.value || null }, tr("rs.attached"))}>
                    <option value="">{tr("rs.noWorkflow")}</option>
                    {data.workflows.filter((w) => w.stages > 0).map((w) => <option key={w.id} value={w.id}>{w.code ? `${w.code} — ` : ""}{w.name}</option>)}</select>
                ) : (x.workflow_name || tr("rs.noWorkflow"))}
                  {x.workflow_id && <button className="btn ghost sm" type="button" style={{ marginInlineStart: 6 }} onClick={() => setWfId(x.workflow_id)}>{tr("rs.open")}</button>}</td>
                <td className="mono">{x.reports}</td>
              </tr>))}</tbody></table></TableKit>)}
        {may.types && <>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            {!data.types.some((x) => x.code === "DR") && (
              <button className="btn" type="button" onClick={() => post({ kind: "template" })}>{tr("rs.template")}</button>)}
          </div>
          <Fold title={tr("rs.defineType")}>
            <form onSubmit={async (e) => { e.preventDefault(); if (await post({ kind: "type", ...nt })) setNt({ code: "", name: "", description: "" }); }}>
              <div className="grid2">
                <div className="field"><label htmlFor="rt-code">{tr("rs.code")}</label><input id="rt-code" dir="ltr" required value={nt.code} onChange={(e) => setNt({ ...nt, code: e.target.value })} /></div>
                <div className="field"><label htmlFor="rt-name">{tr("rs.name")}</label><input id="rt-name" required value={nt.name} onChange={(e) => setNt({ ...nt, name: e.target.value })} /></div>
                <div className="field"><label htmlFor="rt-desc">{tr("rs.desc")}</label><input id="rt-desc" value={nt.description} onChange={(e) => setNt({ ...nt, description: e.target.value })} /></div>
              </div>
              <button className="btn" type="submit">{tr("rs.saveType")}</button>
            </form>
          </Fold></>}
        {!may.types && <p className="sm muted">{tr("rs.formsOnly")}</p>}
      </div>

      <div className="card" data-workflow-tree>
        <h2>{tr("rs.tree")}</h2>
        <p className="sm muted">{tr("rs.treeNote")}</p>
        <TreeEditor nodes={tree} searchable editable={!!may.tree}
          canDrag={(n) => !!n && !n.inherited && (!contractId || !n.contractId || n.contractId === contractId)}
          canDrop={(n) => !n || (!n.inherited && (!contractId || !n.contractId || n.contractId === contractId))}
          label={tr("rs.workflow")}
          onMove={(id, parentId) => { const w = data.workflows.find((x) => x.id === id); if (w) post({ kind: "workflow", id, parentId, name: w.name, code: w.code, description: w.description, seq: w.seq, contractId: w.contractId || contractId || null }); }}
          render={(n) => (
            <button type="button" className={`linkbtn${wf?.id === n.id ? " on" : ""}`} data-wf={n.code || n.name} onClick={() => setWfId(n.id)}
              style={{ fontWeight: wf?.id === n.id ? 700 : 400 }}>
              {n.code && <span className="mono sm">{n.code} </span>}{n.name}
              {n.inherited && <small className="shared-mark">{tr("rs.sharedMark")}</small>}
              {!n.inherited && n.contractNo && <span className="mono sm muted"> [{n.contractNo}]</span>}
              <span className="sm muted"> {n.stages ? tr("rs.nodeStages", { n: n.stages }) : tr("rs.folder")}{(n.forms?.length || 0) ? ` · ${n.forms.map((f) => f.code).join(tr("c.sep"))}` : ""}{(n.requests?.length || 0) > 0 ? ` · ${tr("rs.reqCount", { n: n.requests.length })}` : ""}</span>
            </button>)}
          actions={may.tree ? (n) => (n.inherited || (contractId && n.contractId && n.contractId !== contractId) ? null : <span className="row">
            <button className="btn ghost sm" type="button" onClick={() => setNw({ id: n.id, name: n.name, code: n.code || "", parentId: n.parentId || "", description: n.description || "", seq: n.seq })}>{tr("dr.edit")}</button>
            <button className="btn ghost sm" type="button" onClick={async () => { if (await ask(tr("tk.deleteMany", { n: 1 }))) post({ kind: "workflow-remove", id: n.id, contractId: contractId || null }); }}>{tr("dr.remove")}</button>
          </span>) : null} />
        {may.tree && (
          <Fold title={nw.id ? tr("dr.edit") : tr("rs.newNode")} open={nw.id ? true : undefined}
            onClose={() => setNw({ name: "", code: "", parentId: "", description: "" })}>
            {contractId && (() => {
              const cur = (data.contracts || []).find((c) => c.id === contractId);
              return cur ? <p className="sm muted">{tr("rs.contractRegisterNote", { contract: cur.contract_no })}</p> : null;
            })()}
            <form onSubmit={async (e) => { e.preventDefault(); const r = await post({ kind: "workflow", ...nw, parentId: nw.parentId || null, contractId: contractId || null }); if (r?.row) { setWfId(r.row.id); setNw({ name: "", code: "", parentId: "", description: "" }); } }}>
              <div className="grid2">
                <div className="field"><label htmlFor="wf-name">{tr("rs.name")}</label><input id="wf-name" required value={nw.name} onChange={(e) => setNw({ ...nw, name: e.target.value })} /></div>
                <div className="field"><label htmlFor="wf-code">{tr("rs.code")}</label><input id="wf-code" dir="ltr" value={nw.code} onChange={(e) => setNw({ ...nw, code: e.target.value })} /></div>
                <div className="field"><label htmlFor="wf-desc">{tr("rs.desc")}</label><input id="wf-desc" value={nw.description} onChange={(e) => setNw({ ...nw, description: e.target.value })} /></div>
                <div className="field"><label htmlFor="wf-parent">{tr("rs.parent")}</label>
                  <select id="wf-parent" value={nw.parentId} onChange={(e) => setNw({ ...nw, parentId: e.target.value })}>
                    <option value="">{tr("rs.root")}</option>{data.workflows.filter((w) => w.id !== nw.id && (!contractId || !w.contractId || w.contractId === contractId)).map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}</select></div>
                <div className="field"><label htmlFor="wf-docno">شماره سند</label><input id="wf-docno" dir="ltr" value={nw.docNo || ""} onChange={(e) => setNw({ ...nw, docNo: e.target.value })} placeholder="DOC-WF-001" /></div>
                <div className="field"><label htmlFor="wf-revno">شماره بازنگری</label><input id="wf-revno" dir="ltr" value={nw.revisionNo || ""} onChange={(e) => setNw({ ...nw, revisionNo: e.target.value })} placeholder="Rev 0" /></div>
                <div className="field"><label htmlFor="wf-revdate">تاریخ بازنگری</label><input id="wf-revdate" type="date" value={nw.revisionDate || ""} onChange={(e) => setNw({ ...nw, revisionDate: e.target.value })} /></div>
                <div className="field"><label htmlFor="wf-reqname">نام درخواست‌کننده</label><input id="wf-reqname" value={nw.requesterName || ""} onChange={(e) => setNw({ ...nw, requesterName: e.target.value })} /></div>
              </div>
              <button className="btn" type="submit">{tr("rs.saveNode")}</button>
            </form>
          </Fold>)}
      </div>

      {wf && <Workflow key={wf.id} wf={wf} data={data} post={post} perm={perm} tr={tr} contractId={contractId} mayEditTree={!!may.tree}
        onEditNode={(node) => setNw({ id: node.id, name: node.name, code: node.code || "", parentId: node.parentId || "", description: node.description || "", seq: node.seq })} />}
    </div>
  );
}

/**
 * Who holds a duty, each with their own access level and, for temporary
 * access, the first and last day it counts (owner's requirements 2026-10-22,
 * item 1). A holder's level is a choice among the duty's rights; none ticked:
 * all of the duty's.
 */
function Holders({ duty, users, post, ask, onlyUser, appointments = [] }) {
  const { t: tr, L } = usePrefs();
  const blank = { userId: "", appointmentId: "", active: true, own: false, permissions: [...duty.permissions], temporary: false, startsOn: "", endsOn: "" };
  const [f, setF] = useState(null);
  const perm = (k) => L(`report.perm.${k}`, k);
  const contractMembers = appointments.filter((a) => a.contract_id === duty.contractId);
  const appointment = (id, appointmentId) => contractMembers.find((a) => a.id === appointmentId && a.user_id === id);
  const activeAppointments = contractMembers.filter((a) => a.status === "active" && a.decree);
  const members = onlyUser ? duty.members.filter((member) => member.userId === onlyUser) : duty.members;
  const edit = (m) => setF({ holderId: m.userId, userId: m.userId, appointmentId: m.appointmentId || "", active: m.active, own: !!m.permissions, permissions: m.permissions || [...duty.permissions], temporary: m.temporary, startsOn: m.startsOn || "", endsOn: m.endsOn || "" });
  return (
    <div data-holders={duty.code || duty.name}>
      {members.length ? <TableKit name="duty-holders" onRowNavigate={(id) => {
        const member = members.find((row) => row.userId === id);
        if (member) edit(member);
      }}>
        <table className="dtable">
          <thead><tr><th>شماره پرسنلی</th><th>{tr("rs.user")}</th><th>سمت در قرارداد</th><th>شماره حکم</th><th>وضعیت</th><th>سطح دسترسی</th><th /></tr></thead>
          <tbody>{members.map((m) => {
            const contractAppointment = appointment(m.userId, m.appointmentId);
            const active = m.active && contractAppointment?.status !== "inactive";
            return <tr key={m.userId} data-key={m.userId} data-holder={m.name}>
              <td>{contractAppointment?.personnel || "—"}</td>
              <td>{m.name}</td>
              <td>{contractAppointment?.position || "—"}</td>
              <td>{contractAppointment?.decree || "—"}</td>
              <td>{active ? "فعال" : "غیرفعال"}</td>
              <td>{m.permissions?.map(perm).join(tr("c.sep")) || "—"}
                {m.temporary && <span className="chip" data-temporary>{tr("rs.tempSpan", { from: m.startsOn, to: m.endsOn })}</span>}
              </td>
              <td>
                <button className="btn ghost sm" type="button" onClick={() => edit(m)}>{tr("dr.edit")}</button>
                <button className="btn ghost sm" type="button" onClick={async () => {
                  if (await ask(tr("rs.holderRemoveAsk", { name: m.name }))) {
                    await post({ kind: "duty-member-remove", dutyId: duty.id, userId: m.userId });
                  }
                }}>{tr("dr.remove")}</button>
              </td>
            </tr>;
          })}</tbody>
        </table>
      </TableKit> : <span className="sm muted">—</span>}
      {!onlyUser && !f && <button className="btn ghost sm" type="button" data-holder-add onClick={() => setF(blank)}>{tr("rs.holderAdd")}</button>}
      {f && (
        <form className="permgrid" style={{ marginTop: 6 }} aria-label={tr("rs.holdersOf", { name: duty.name })} onSubmit={async (e) => {
          e.preventDefault();
          if (!duty.members.some((m) => m.userId === f.userId) && !(await ask(tr("tk.addAsk")))) return;
          if (await post({ kind: "duty-member", mode: f.holderId ? "edit" : "add", dutyId: duty.id, userId: f.userId, decree: appointment(f.userId, f.appointmentId)?.decree, active: f.active, permissions: f.own ? f.permissions : null, temporary: f.temporary,
            startsOn: f.temporary ? f.startsOn : null, endsOn: f.temporary ? f.endsOn : null }, tr("rs.holderSaved"))) setF(null);
        }}>
          {duty.contractId ? <select aria-label={tr("rs.user")} required value={f.appointmentId}
            onChange={(e) => { const holder = activeAppointments.find((a) => a.id === e.target.value);
              setF({ ...f, appointmentId: holder?.id || "", userId: holder?.user_id || "" }); }}>
            <option value="">انتخاب کاربر و شماره حکم</option>
            {activeAppointments.filter((a) => ((onlyUser || f.holderId) ? a.user_id === (onlyUser || f.holderId) : !duty.members.some((m) => m.userId === a.user_id)) && users.some((u) => u.id === a.user_id && u.active))
              .map((a) => <option key={a.id} value={a.id}>{a.decree} · {a.display_name || a.email} · {a.position}</option>)}
          </select> : <select aria-label={tr("rs.user")} required value={f.userId}
            onChange={(e) => setF({ ...f, userId: e.target.value })} data-holder-user disabled={!!(onlyUser || f.holderId)}>
            <option value="">—</option>{users.filter((u) => (onlyUser || f.holderId) ? u.id === (onlyUser || f.holderId) : (u.active && !duty.members.some((m) => m.userId === u.id)))
              .map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
          </select>}
          <label>{tr("rs.active")} <select value={String(f.active)} onChange={(e) => setF({ ...f, active: e.target.value === "true" })}><option value="true">{tr("tk.yes")}</option><option value="false">{tr("tk.no")}</option></select></label>
          <label><input type="checkbox" checked={f.own} onChange={(e) => setF({ ...f, own: e.target.checked })} data-holder-own /> {tr("rs.ownLevel")}</label>
          {f.own && duty.permissions.map((k) => (
            <label key={k}><input type="checkbox" checked={f.permissions.includes(k)} data-holder-perm={k}
              onChange={(e) => setF({ ...f, permissions: e.target.checked ? [...f.permissions, k] : f.permissions.filter((x) => x !== k) })} /> {perm(k)}</label>))}
          <label><input type="checkbox" checked={f.temporary} onChange={(e) => setF({ ...f, temporary: e.target.checked })} data-holder-temp /> {tr("rs.temporary")}</label>
          {f.temporary && <>
            <label>{tr("rs.tempFrom")} <input type="date" required value={f.startsOn} onChange={(e) => setF({ ...f, startsOn: e.target.value })} data-holder-from /></label>
            <label>{tr("rs.tempTo")} <input type="date" required value={f.endsOn} onChange={(e) => setF({ ...f, endsOn: e.target.value })} data-holder-to /></label></>}
          <button className="btn sm" type="submit" data-holder-save>{tr("rs.saveHolders")}</button>
          <button className="btn ghost sm" type="button" onClick={() => setF(null)}>{tr("common.cancel")}</button>
        </form>)}
    </div>
  );
}

export function UserDuties({ userId, contractId, appointmentId }) {
  const { call, reload: reloadShell } = usePlatform();
  const { t } = usePrefs();
  const { data, error, reload } = useProjectData((id) => `/api/report-setup?projectId=${id}`);
  const { projectId } = usePlatform();
  const [message, setMessage] = useState(null);
  const [confirm, confirmation] = useConfirm();
  const ask = (title) => confirm({ title, confirmLabel: t("tk.yes"), cancelLabel: t("common.cancel") });
  async function post(body) {
    setMessage(null);
    try {
      await call("/api/report-setup", { method: "POST", body: JSON.stringify({ projectId, ...body }) });
      await Promise.all([reload(), reloadShell()]);
      return true;
    } catch (failure) { setMessage(failure.message); return false; }
  }
  const duties = data?.duties.filter((duty) => (!contractId || duty.contractId === contractId) && duty.members.some((member) => member.userId === userId && (!appointmentId || member.appointmentId === appointmentId))) || [];
  return <section>
    <h3>{t("rs.duties")}</h3>
    {confirmation}
    {(error || message) && <p className="err" role="alert">{error || message}</p>}
    {!data && !error && <p>{t("common.loading")}</p>}
    {data && !duties.length && <p>{t("rs.noDuties")}</p>}
    {duties.map((duty) => <details key={duty.id} className="card">
      <summary>{duty.code ? `${duty.code} — ` : ""}{duty.name}{duty.roleName ? ` · ${duty.roleName}` : ""}</summary>
      <Holders duty={duty} appointments={data.appointments} users={data.users} onlyUser={userId} post={post} ask={ask} />
    </details>)}
  </section>;
}

function DutyTiles({ catalog, value, onChange, tr }) {
  const selected = new Set(value);
  return <fieldset><legend>{tr("rs.dutyTiles")}</legend>
    {catalog.map((group) => <details key={group.group}>
      <summary>{group.group}</summary>
      {group.sections.map((section) => <details key={section.key} style={{ marginInlineStart: 14 }}>
        <summary>{section.title}</summary>
        <div className="permgrid">{section.tiles.map((tile) => <label key={tile.href}>
          <input type="checkbox" checked={selected.has(tile.href)} onChange={(event) =>
            onChange(event.target.checked ? [...value, tile.href] : value.filter((href) => href !== tile.href))} /> {tile.title}
        </label>)}</div>
      </details>)}
    </details>)}
  </fieldset>;
}

function Rights({ value, on, data, perm, tr, label }) {
  return (
    <div className="permgrid" role="group" aria-label={label}>
      {Object.keys(data.permissions).map((k) => (
        <label key={k} title={tr(`rs.help.${k}`)}><input type="checkbox" checked={value.includes(k)}
          onChange={(e) => on(e.target.checked ? [...value, k] : value.filter((x) => x !== k))} /> {perm(k)}</label>))}
    </div>
  );
}

function AccessSubform({
  data, catalog, perm, tr, roleId = null, fallbackContractId = null,
  value, onChange, formKey = "new", disabled = false, label = null, hideDutyForms = false, children = null,
}) {
  const v = value || {};
  const perms = v.permissions || ["view"];
  const tiles = v.tiles || [];
  const formRules = v.formRules || [];
  const planningForms = v.planningForms || {};
  const pmsScope = v.pmsScope || [];
  const body = (
    <>
      <Rights value={perms} on={(permissions) => onChange({ permissions })} data={data} perm={perm} tr={tr} label={label || tr("rs.dutyRights")} />
      <DutyTiles catalog={catalog} value={tiles} onChange={(nextTiles) => onChange({ tiles: nextTiles })} tr={tr} />
      {!hideDutyForms && (
        <DutyForms key={formKey} data={data} roleId={roleId} fallbackContractId={fallbackContractId}
          value={formRules} onChange={(nextRules) => onChange({ formRules: nextRules })} tr={tr} />
      )}
      <DutyPlanningForms data={data} roleId={roleId} fallbackContractId={fallbackContractId}
        value={planningForms} onChange={(nextPlan) => onChange({ planningForms: nextPlan })} tr={tr} />
      {Object.keys(planningForms).length === 0 && (
        <DutyPmsPicker data={data} roleId={roleId} fallbackContractId={fallbackContractId}
          value={pmsScope} onChange={(nextScope) => onChange({ pmsScope: nextScope })} tr={tr} />
      )}
      {children}
    </>
  );
  return disabled ? <fieldset disabled style={{ border: "none", padding: 0, margin: 0 }}>{body}</fieldset> : body;
}

function SharedDutyLocalAccess({ sharedDuty, stakeholderId, contractId, data, catalog, perm, tr, ask, save }) {
  const initial = sharedDuty.localAccess || {
    permissions: sharedDuty.permissions || ["view"],
    tiles: sharedDuty.tiles || [],
    formRules: sharedDuty.formRules || [],
    planningForms: sharedDuty.planningForms || {},
    pmsScope: sharedDuty.pmsScope || [],
  };
  const [draft, setDraft] = useState(initial);
  const [open, setOpen] = useState(!!sharedDuty.localAccess);
  const [saving, setSaving] = useState(false);
  return (
    <section className="card" data-shared-duty-local-access>
      <div className="row" style={{ justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
        <div>
          <h2 style={{ margin: 0 }}>سطح دسترسی محلی روی وظیفهٔ اشتراکی · {sharedDuty.label}</h2>
          <p className="sm muted" style={{ margin: "4px 0 0" }}>
            منبع: قرارداد جاری — مستقل از قرارداد مبنا و سایر قراردادها (قابل ایجاد، ویرایش و حذف)
          </p>
        </div>
        <button type="button" className="btn ghost sm" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
          {open ? "˄" : "˅"} {sharedDuty.localAccess ? "ویرایش سطح دسترسی محلی" : "افزودن سطح دسترسی محلی"}
        </button>
      </div>
      <div hidden={!open} style={{ marginTop: 8 }}>
        <AccessSubform
          data={data} catalog={catalog} perm={perm} tr={tr}
          roleId={null} fallbackContractId={contractId}
          value={draft} onChange={(patch) => setDraft((prev) => ({ ...prev, ...patch }))}
          formKey={`shloc-${contractId}-${sharedDuty.key}`}
        />
        <div className="row" style={{ marginTop: 8 }}>
          <button type="button" className="btn" disabled={saving || !stakeholderId} onClick={async () => {
            setSaving(true);
            try { await save(stakeholderId, { sourceDutyId: sharedDuty.key, ...draft }); }
            finally { setSaving(false); }
          }}>{tr("common.save")}</button>
          {sharedDuty.localAccess && (
            <button type="button" className="btn ghost" disabled={saving || !stakeholderId} onClick={async () => {
              if (!(await ask(tr("tk.deleteMany", { n: 1 })))) return;
              setSaving(true);
              try {
                if (await save(stakeholderId, { sourceDutyId: sharedDuty.key, remove: true })) setOpen(false);
              } finally { setSaving(false); }
            }}>{tr("dr.remove")}</button>
          )}
        </div>
      </div>
    </section>
  );
}

/** The parts of the forms that follow a workflow, for its pages: every kind's, when no form follows it yet. */
function sectionsOf(wf, data) {
  const kinds = wf.forms.map((f) => (data.sections[f.code] ? f.code : "form"));
  const use = kinds.length ? [...new Set(kinds)] : Object.keys(data.sections);
  return Object.assign({}, ...use.map((k) => data.sections[k]));
}

function RenameNode({ kind, node, post, tr, extra = {} }) {
  const [editing, setEditing] = useState(false);
  if (!editing) return <button className="btn ghost sm" type="button" onClick={() => setEditing(true)}>{tr("rs.rename")}</button>;
  return <form className="row" onSubmit={async (event) => {
    event.preventDefault();
    const name = new FormData(event.currentTarget).get("name");
    if (await post({ kind, id: node.id, name, ...extra })) setEditing(false);
  }}>
    <input name="name" aria-label={tr("rs.newName")} required defaultValue={node.name} autoFocus />
    <button className="btn sm" type="submit">{tr("common.save")}</button>
    <button className="btn ghost sm" type="button" onClick={() => setEditing(false)}>{tr("common.cancel")}</button>
  </form>;
}

const DEFAULT_SUBFORM_ORDER = ["details", "stages", "pages", "headers"];
const SUBFORM_TITLES = {
  details: "جزئیات گردش کار",
  stages: "مراحل گردش کار",
  pages: "صفحه‌های گردش کار",
  headers: "تعریف سربرگ‌ها",
};
const FIELD_TYPE_LABELS = {
  short_text: "متن کوتاه",
  long_text: "متن بلند (قابل تغییر اندازه)",
  text: "متن",
  number: "عدد صحیح",
  decimal: "عدد اعشاری",
  date: "تاریخ",
  select: "انتخابی",
  listbox: "لیست‌باکس",
  combobox: "کمبوباکس",
  check: "بله / خیر",
  attachment: "پیوست‌ها",
  conditional: "شرطی (قواعد / فرمول)",
};

function Workflow({ wf, data, post, perm, tr, contractId = null, mayEditTree = false, onEditNode = null }) {
  const { L } = usePrefs();
  const isSharedWf = !!wf.inherited;
  const canEditWf = !isSharedWf && (!contractId || !wf.contractId || wf.contractId === contractId);
  const canAddItems = canEditWf || isSharedWf;
  const [stageId, setStageId] = useState(null);
  const [reordering, setReordering] = useState(false);
  const [memberFoldOpen, setMemberFoldOpen] = useState({});
  const [memberRightsOpen, setMemberRightsOpen] = useState({});
  const dragging = useRef(null);
  const [cardOrder, setCardOrder] = useState(() => {
    if (Array.isArray(wf.subformOrder) && wf.subformOrder.length === 4) return wf.subformOrder;
    try {
      const saved = JSON.parse(localStorage.getItem("epc.wf.subformOrder") || "null");
      if (Array.isArray(saved) && saved.length === 4) return saved;
    } catch { /* ignore */ }
    return DEFAULT_SUBFORM_ORDER;
  });
  useEffect(() => {
    if (Array.isArray(wf.subformOrder) && wf.subformOrder.length === 4) {
      setCardOrder(wf.subformOrder);
    }
  }, [wf.id, wf.subformOrder]);
  const reorderCards = (sourceKey, targetKey) => {
    if (!sourceKey || !targetKey || sourceKey === targetKey) return;
    const next = [...cardOrder];
    const from = next.indexOf(sourceKey);
    const to = next.indexOf(targetKey);
    if (from < 0 || to < 0) return;
    next.splice(from, 1);
    next.splice(to, 0, sourceKey);
    setCardOrder(next);
    try { localStorage.setItem("epc.wf.subformOrder", JSON.stringify(next)); } catch { /* ignore */ }
    if (canEditWf && mayEditTree) {
      post({ kind: "workflow-subform-order", workflowId: wf.id, subformOrder: next });
    }
  };
  const selectedStage = wf.stageList.find((stage) => stage.id === stageId) || wf.stageList[0];
  async function moveStage(sourceId, targetId) {
    if (!canEditWf || !sourceId || sourceId === targetId || reordering) return;
    const ids = wf.stageList.map((stage) => stage.id);
    const target = ids.indexOf(targetId);
    const source = ids.indexOf(sourceId);
    if (target < 0 || source < 0) return;
    ids.splice(source, 1);
    ids.splice(target, 0, sourceId);
    setReordering(true);
    try { await post({ kind: "stage-order", workflowId: wf.id, stageIds: ids, contractId }); }
    finally { setReordering(false); }
  }
  const [ns, setNs] = useState({ seq: "", name: "" });
  const [ng, setNg] = useState({});        // per stage: { seq, name, title, description }
  const [nm, setNm] = useState({});        // per group: { userId, permissions[], tiles[], formRules[], planningForms{}, pmsScope[], accessTouched }
  const [np, setNp] = useState({ pageNo: "", name: "", sections: [] });
  const gform = (sid) => ng[sid] || { seq: "", name: "", title: "", description: "" };
  const blankMember = { userId: "", permissions: ["view"], tiles: [], formRules: [], planningForms: {}, pmsScope: [], accessTouched: false };
  const mform = (gid) => nm[gid] || blankMember;
  const reports = wf.forms.reduce((s, f) => s + f.reports, 0);
  const sections = sectionsOf(wf, data);
  const secName = (k) => L(`report.part.${k}`, sections[k] || k);
  const name = (uid) => data.users.find((u) => u.id === uid)?.name || "—";
  const effectiveContractId = wf.contractId || contractId || null;
  const allowedMemberForms = new Set((data.catalogForms || []).filter((t) => !t.form_contract_id || t.form_contract_id === effectiveContractId).map((t) => "/forms/" + t.code));
  const memberCatalog = (data.tileCatalog || []).map((grp) => ({ ...grp, sections: grp.sections.map((s) => ({ ...s,
    tiles: s.tiles.filter((t) => !t.href.startsWith("/forms/") || allowedMemberForms.has(t.href)) })) }));
  const currentContract = (data.contracts || []).find((c) => c.id === (wf.contractId || contractId));
  const sharedCtx = isSharedWf ? { shared: true, contractId, stakeholderId: wf.stakeholderId, sourceWorkflowId: wf.workflowKey } : { contractId };
  const groupTarget = (g) => isSharedWf
    ? { ...sharedCtx, ...(g.inherited ? { sourceGroupId: g.id } : { localGroupId: g.id }) }
    : { groupId: g.id, contractId };
  const badgeOf = {
    stages: wf.stageList.length,
    pages: wf.pages.length,
    headers: (Array.isArray(wf.headerFields) ? wf.headerFields : []).length,
  };
  const wrapSubform = (key, titleText, extraAttr, content) => ({
    key,
    title: SUBFORM_TITLES[key] || titleText,
    attrs: extraAttr,
    content,
    badge: badgeOf[key],
  });

  const subformsByKey = {
    details: wrapSubform(
      "details",
      tr("rs.workflowDetails", { name: wf.name }),
      { "data-workflow-details": wf.code || wf.name },
      <>
        <div className="row" style={{ justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
          <h2 style={{ margin: 0 }}>
            {tr("rs.workflowDetails", { name: wf.name })}{" "}
            {isSharedWf && <small className="shared-mark">{tr("rs.sharedMark")}</small>}
          </h2>
          {canEditWf && mayEditTree && onEditNode && (
            <button className="btn ghost sm" type="button" onClick={() => onEditNode(wf)}>{tr("dr.edit")}</button>
          )}
        </div>
        <table className="dtable" style={{ marginTop: 8 }}>
          <tbody>
            <tr>
              <th>{tr("rs.name")}</th>
              <td><b>{wf.name}</b> {isSharedWf && <small className="shared-mark">{tr("rs.sharedMark")}</small>}</td>
              <th>{tr("rs.code")}</th>
              <td className="mono">{wf.code || "—"}</td>
            </tr>
            <tr>
              <th>{tr("rs.desc")}</th>
              <td>{wf.description || "—"}</td>
              <th>{tr("rs.ownership")}</th>
              <td>
                {isSharedWf
                  ? <><span className="shared-mark">{tr("rs.sharedLockedNote")}</span>{(wf.sourceCompanyName || wf.sourceContractNo) && <span className="sm muted"> · {[wf.sourceCompanyName, wf.sourceContractNo].filter(Boolean).join(" — ")}</span>}</>
                  : (wf.contractNo || currentContract?.contract_no)
                    ? <>{tr("rs.currentContractEditable")} <span className="mono sm">({wf.contractNo || currentContract?.contract_no})</span></>
                    : tr("rs.projectWorkflow")}
              </td>
            </tr>
            <tr>
              <th>شماره سند</th>
              <td className="mono">{wf.docNo || "—"}</td>
              <th>شماره بازنگری / تاریخ بازنگری</th>
              <td className="mono">{wf.revisionNo || "—"} {wf.revisionDate ? `(${wf.revisionDate})` : ""}</td>
            </tr>
            <tr>
              <th>نام درخواست‌کننده</th>
              <td colSpan={3}>{wf.requesterName || "—"}</td>
            </tr>
            <tr>
              <th>{tr("rs.forms")}</th>
              <td>{wf.forms.length ? wf.forms.map((f) => `${f.code} — ${f.name}`).join(tr("c.sep")) : tr("rs.followedByNone")}</td>
              <th>{tr("rs.pages")}</th>
              <td>{wf.pages.length ? wf.pages.map((p) => `${p.pageNo}. ${p.name}`).join(tr("c.sep")) : tr("rs.allPages")}</td>
            </tr>
            <tr>
              <th>وضعیت</th>
              <td>
                <span className={`pill ${wf.active === false ? "bad" : "ok"}`}>{wf.active === false ? "غیرفعال" : "فعال"}</span>
                {canEditWf && mayEditTree && (
                  <button type="button" className="btn ghost sm" style={{ marginInlineStart: 8 }}
                    onClick={() => post({
                      kind: "workflow", id: wf.id, parentId: wf.parentId, code: wf.code,
                      name: wf.name, description: wf.description, seq: wf.seq, active: wf.active === false,
                    })}>
                    {wf.active === false ? "فعال‌سازی" : "غیرفعال‌سازی"}
                  </button>
                )}
              </td>
              <th>تایل‌های مرتبط</th>
              <td className="sm mono">{(wf.relatedTiles || []).length ? wf.relatedTiles.join(tr("c.sep")) : "—"}</td>
            </tr>
            <tr>
              <th>خلاصهٔ سطوح دسترسی</th>
              <td colSpan={3} className="sm">
                {(wf.accessSummary?.permissions || []).length
                  ? `${wf.accessSummary.permissions.map(perm).join(tr("c.sep"))} · ${wf.accessSummary.stages} مرحله · ${wf.accessSummary.groups} گروه · ${wf.accessSummary.duties} وظیفه · ${wf.accessSummary.directMembers} عضو مستقیم`
                  : "—"}
              </td>
            </tr>
          </tbody>
        </table>
        {wf.stageList.length > 0 && (
          <div style={{ marginTop: 10 }}>
            <h3>{tr("rs.stagesSummary")}</h3>
            <table className="dtable" style={{ marginTop: 4 }}>
              <thead>
                <tr><th>{tr("rs.workflowStages")}</th><th>{tr("rs.approver")}</th><th>{tr("rs.duty")} / {tr("rs.h.member")}</th></tr>
              </thead>
              <tbody>
                {wf.stageList.map((st) => (
                  <tr key={st.id}>
                    <td>
                      <button type="button" className="linkbtn" onClick={() => setStageId(st.id)} style={{ fontWeight: selectedStage?.id === st.id ? 700 : 400 }}>
                        {st.seq}. {st.name}
                      </button>
                      {st.inherited && <small className="shared-mark">{tr("rs.sharedMark")}</small>}
                      <span className="sm muted"> ({tr("rs.groupsCount", { n: st.groups.length })})</span>
                    </td>
                    <td className="sm">{st.approverName || tr("rs.anyApprover")}</td>
                    <td className="sm">
                      {st.groups.length === 0 ? "—" : st.groups.map((g) => {
                        const dutyNames = g.duties.map((d) => `${d.name}${d.inherited ? ` ${tr("rs.sharedMark")}` : ""}`);
                        const directNames = g.members.filter((m) => !(m.via || []).length).map((m) => `${m.name || name(m.userId)}${m.inherited ? ` ${tr("rs.sharedMark")}` : ""}`);
                        const items = [...dutyNames, ...directNames];
                        return `${g.seq}. ${g.name}${g.inherited ? ` ${tr("rs.sharedMark")}` : ""}${items.length ? `: ${items.join(tr("c.sep"))}` : ""}`;
                      }).join(" | ")}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </>,
    ),
    stages: wrapSubform(
      "stages",
      tr("rs.stagesOf", { name: wf.name }),
      { "data-workflow": wf.code || wf.name },
      <>
        <h2>{tr("rs.stagesOf", { name: wf.name })} {isSharedWf && <small className="shared-mark">{tr("rs.sharedMark")}</small>}</h2>
        <p className="sm muted">{wf.forms.length ? tr("rs.followedBy", { forms: wf.forms.map((f) => `${f.code} ${f.name}`).join(tr("c.sep")) }) : tr("rs.followedByNone")}</p>
        {reports > 0 && <p className="muted sm">{tr("rs.hasReports", { n: reports })}</p>}
        {wf.stageList.length === 0 && <p className="empty-note">{tr("rs.noStages")}</p>}
        <div className="ptabs" dir="ltr" role="tablist" aria-label={tr("rs.workflowStages")} style={{ overflowX: "auto", flexWrap: "nowrap" }}>
          {wf.stageList.map((stage) => <div key={stage.id} data-stage-tile={stage.id} style={{ flexShrink: 0 }}
            onDragOver={(e) => { if (canEditWf && dragging.current) e.preventDefault(); }}
            onDrop={(e) => { if (canEditWf && dragging.current) { e.preventDefault(); moveStage(dragging.current, stage.id); dragging.current = null; } }}>
            {canEditWf && <span data-stage-grip draggable={!reordering} aria-hidden="true" style={{ cursor: "grab", paddingInline: 4 }}
              onDragStart={(e) => { dragging.current = stage.id; e.dataTransfer.setData("text/plain", stage.id); }}
              onDragEnd={() => { dragging.current = null; }}>⠿</span>}
            <button type="button" role="tab" aria-selected={selectedStage?.id === stage.id} onClick={() => setStageId(stage.id)}
              onKeyDown={(e) => {
                if (!canEditWf || !(e.ctrlKey || e.metaKey) || !["ArrowLeft", "ArrowRight"].includes(e.key)) return;
                e.preventDefault();
                const index = wf.stageList.indexOf(stage) + (e.key === "ArrowLeft" ? -1 : 1);
                moveStage(stage.id, wf.stageList[index]?.id);
              }}>{stage.seq}. <bdi>{stage.name}</bdi>{stage.inherited && <small className="shared-mark">{tr("rs.sharedMark")}</small>}</button>
          </div>)}
        </div>
        {selectedStage && [selectedStage].map((st) => {
          const stageLocked = isSharedWf ? !!st.inherited : !canEditWf;
          const stageExtra = isSharedWf ? { shared: true, contractId } : { contractId };
          return (
            <div className="stagebox" role="tabpanel" key={st.id}>
              <h3>{tr("rs.stage", { seq: st.seq, name: st.name })}
                {st.inherited && <small className="shared-mark">{tr("rs.sharedMark")}</small>}
                {!stageLocked && reports === 0 && <button className="btn ghost sm" type="button" style={{ marginInlineStart: 8 }}
                  onClick={() => post({ kind: "stage-remove", stageId: st.id, ...stageExtra })}>{tr("rs.removeStage")}</button>}</h3>
              {!stageLocked && <RenameNode kind="rename-stage" node={st} post={post} tr={tr} extra={stageExtra} />}
              {!stageLocked && <StageApprover st={st} post={post} duties={data.duties} extra={stageExtra} />}
              {st.groups.length === 0 && <p className="muted sm">{tr("rs.noGroups")}</p>}
              {st.groups.map((g) => {
                const groupLocked = isSharedWf ? !!g.inherited : !canEditWf;
                const gTarget = groupTarget(g);
                const mf = mform(g.id);
                return (
                  <div className="groupbox" key={g.id}>
                    <b>{g.seq}. {g.name}</b>
                    {g.inherited && <small className="shared-mark">{tr("rs.sharedMark")}</small>}
                    {g.title && <span className="muted sm"> — {g.title}</span>}
                    {!groupLocked && <RenameNode kind="rename-group" node={g} post={post} tr={tr} extra={stageExtra} />}
                    {g.description && <div className="muted sm">{g.description}</div>}
                    <TableKit name="report-setup-1"><table className="dtable" style={{ marginTop: 6 }}>
                      <thead><tr><th>{tr("rs.h.member")}</th><th>{tr("rs.via")}</th><th>{tr("rs.h.rights")}</th><th /></tr></thead>
                      <tbody>
                        {g.members.length === 0 && <tr><td colSpan={4} className="muted sm">{tr("rs.noMembers")}</td></tr>}
                        {g.members.map((m) => {
                          const canManageDirect = !m.inherited && (isSharedWf ? !!m.directLocal : !(m.via || []).length) && canAddItems;
                          return (
                            <tr key={m.userId}>
                              <td>{m.name || name(m.userId)} {m.inherited && <small className="shared-mark">{tr("rs.sharedMark")}</small>}</td>
                              <td className="sm">{(m.via || []).join(tr("c.sep")) || tr("rs.direct")}</td>
                              <td className="sm">{m.permissions.map(perm).join(tr("c.sep"))}</td>
                              <td style={{ whiteSpace: "nowrap" }}>
                                {canManageDirect && <>
                                  <button className="btn ghost sm" type="button" onClick={() => {
                                    setNm({ ...nm, [g.id]: {
                                      userId: m.userId, permissions: m.permissions || ["view"],
                                      tiles: m.tiles || [], formRules: m.formRules || [],
                                      planningForms: m.planningForms || {}, pmsScope: m.pmsScope || [],
                                      accessTouched: true,
                                    } });
                                    setMemberFoldOpen((prev) => ({ ...prev, [g.id]: true }));
                                    setMemberRightsOpen((prev) => ({ ...prev, [g.id]: true }));
                                  }}>{tr("dr.edit")}</button>
                                  <button className="btn ghost sm" type="button" onClick={() => post({ kind: "member-remove", ...gTarget, userId: m.userId })}>{tr("rs.removeMember")}</button>
                                </>}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table></TableKit>
                    <GroupDuties g={g} wf={wf} data={data} post={post} perm={perm} tr={tr} secName={secName}
                      canAddItems={canAddItems} groupTarget={gTarget} effectiveContractId={effectiveContractId} />
                    {canAddItems && <details className="inlinefold" open={!!memberFoldOpen[g.id]}
                      onToggle={(e) => setMemberFoldOpen((prev) => ({ ...prev, [g.id]: e.currentTarget.open }))}><summary>{tr("rs.memberFold")}</summary>
                      <form onSubmit={async (e) => {
                        e.preventDefault();
                        const payload = {
                          kind: "member", ...gTarget, userId: mf.userId, permissions: mf.permissions,
                          ...(mf.accessTouched ? { tiles: mf.tiles, formRules: mf.formRules, planningForms: mf.planningForms, pmsScope: mf.pmsScope } : {}),
                        };
                        if (await post(payload)) {
                          setNm({ ...nm, [g.id]: undefined });
                          setMemberFoldOpen((prev) => ({ ...prev, [g.id]: false }));
                        }
                      }}>
                        <div className="field"><label htmlFor={`gm-u-${g.id}`}>{tr("rs.user")}</label>
                          <select id={`gm-u-${g.id}`} required value={mf.userId} onChange={(e) => {
                            const have = g.members.find((m) => m.userId === e.target.value && !m.inherited && (isSharedWf ? m.directLocal : !(m.via || []).length));
                            setNm({ ...nm, [g.id]: {
                              userId: e.target.value,
                              permissions: have ? have.permissions : mf.permissions,
                              tiles: have?.tiles || [],
                              formRules: have?.formRules || [],
                              planningForms: have?.planningForms || {},
                              pmsScope: have?.pmsScope || [],
                              accessTouched: !!have,
                            } });
                          }}>
                            <option value="">—</option>
                            {data.users.filter((u) => u.active).map((u) => <option key={u.id} value={u.id}>{u.name}{u.email && u.email !== u.name ? ` (${u.email})` : ""}</option>)}
                          </select></div>
                        <button type="button" className="btn ghost sm" data-member-access-toggle aria-expanded={!!memberRightsOpen[g.id]}
                          onClick={() => setMemberRightsOpen((prev) => ({ ...prev, [g.id]: !prev[g.id] }))}>
                          {memberRightsOpen[g.id] ? "˄" : "˅"} {tr("rs.accessLevel")}
                        </button>
                        <div hidden={!memberRightsOpen[g.id]} data-member-access-subform>
                          <AccessSubform
                            data={data} catalog={memberCatalog} perm={perm} tr={tr}
                            roleId={null} fallbackContractId={effectiveContractId}
                            value={mf}
                            onChange={(patch) => setNm({ ...nm, [g.id]: { ...mf, ...patch, ...(Object.keys(patch).some((k) => k !== "permissions") ? { accessTouched: true } : {}) } })}
                            formKey={`m-${g.id}-${mf.userId || "new"}`}
                            label={tr("rs.h.rights")}
                            hideDutyForms
                          />
                        </div>
                        <div style={{ display: "flex", gap: 8, marginTop: 8 }}>
                          <button className="btn" type="submit">{tr("rs.saveMember")}</button>
                          {!groupLocked && <button className="btn ghost" type="button" onClick={() => post({ kind: "group-remove", groupId: g.id, ...stageExtra })}>{tr("rs.removeGroup")}</button>}
                        </div>
                      </form>
                    </details>}
                  </div>
                );
              })}
              {canAddItems && <details className="inlinefold"><summary>{tr("rs.groupFold")}</summary>
                <form onSubmit={async (e) => {
                  e.preventDefault(); const f = gform(st.id);
                  const payload = isSharedWf
                    ? { kind: "group", ...sharedCtx, ...(st.inherited ? { sourceStageId: st.id } : { localStageId: st.id }), ...f }
                    : { kind: "group", stageId: st.id, contractId, ...f };
                  if (await post(payload)) setNg({ ...ng, [st.id]: undefined });
                }}>
                  <div className="grid2">
                    <div className="field"><label htmlFor={`g-seq-${st.id}`}>{tr("rs.priority")}</label><input id={`g-seq-${st.id}`} type="number" min={1} dir="ltr" required
                      value={gform(st.id).seq} onChange={(e) => setNg({ ...ng, [st.id]: { ...gform(st.id), seq: e.target.value } })} /></div>
                    <div className="field"><label htmlFor={`g-name-${st.id}`}>{tr("rs.groupName")}</label><input id={`g-name-${st.id}`} required
                      value={gform(st.id).name} onChange={(e) => setNg({ ...ng, [st.id]: { ...gform(st.id), name: e.target.value } })} /></div>
                    <div className="field"><label htmlFor={`g-title-${st.id}`}>{tr("rs.groupTitle")}</label><input id={`g-title-${st.id}`}
                      value={gform(st.id).title} onChange={(e) => setNg({ ...ng, [st.id]: { ...gform(st.id), title: e.target.value } })} /></div>
                    <div className="field"><label htmlFor={`g-desc-${st.id}`}>{tr("rs.desc")}</label><input id={`g-desc-${st.id}`}
                      value={gform(st.id).description} onChange={(e) => setNg({ ...ng, [st.id]: { ...gform(st.id), description: e.target.value } })} /></div>
                  </div>
                  <button className="btn" type="submit">{tr("rs.saveGroup")}</button>
                </form>
              </details>}
            </div>
          );
        })}
        {canAddItems && <Fold title={tr("rs.stageFold")}>
          <form onSubmit={async (e) => {
            e.preventDefault();
            const payload = isSharedWf
              ? { kind: "stage", ...sharedCtx, ...ns }
              : { kind: "stage", workflowId: wf.id, contractId, ...ns };
            if (await post(payload)) setNs({ seq: "", name: "" });
          }}>
            <div className="grid2">
              <div className="field"><label htmlFor="st-seq">{tr("rs.stageSeq")}</label><input id="st-seq" type="number" min={1} dir="ltr" required value={ns.seq} onChange={(e) => setNs({ ...ns, seq: e.target.value })} /></div>
              <div className="field"><label htmlFor="st-name">{tr("rs.stageName")}</label><input id="st-name" required value={ns.name} onChange={(e) => setNs({ ...ns, name: e.target.value })} /></div>
            </div>
            <button className="btn" type="submit">{tr("rs.saveStage")}</button>
          </form>
        </Fold>}
        <p className="muted sm">{tr("rs.priorityNote")}</p>
      </>,
    ),
    pages: wrapSubform(
      "pages",
      tr("rs.pagesOf", { name: wf.name }),
      { "data-pages": "" },
      <>
        <h2>{tr("rs.pagesOf", { name: wf.name })}</h2>
        <p className="sm muted">{tr("rs.pagesNote")}</p>
        {wf.pages.length === 0 ? <p className="empty-note">{tr("rs.noPages")}</p> : (
          <TableKit name="report-setup-pages"
            onDelete={!canEditWf ? undefined : (id) => post({ kind: "page-remove", id, workflowId: wf.id, contractId })}
            rowEdit={!canEditWf ? undefined : {
              fields: [{ col: tr("rs.pageNo"), name: "pageNo", type: "number" }, { col: tr("rs.name"), name: "name", type: "text" }],
              value: (id) => { const p = wf.pages.find((x) => x.id === id); return { pageNo: String(p?.pageNo ?? ""), name: p?.name || "" }; },
              onSave: (id, v) => { const p = wf.pages.find((x) => x.id === id); return post({ kind: "page", workflowId: wf.id, id, pageNo: Number(v.pageNo), name: v.name, sections: p.sections, contractId }); },
            }}><table className="dtable">
            <thead><tr><th>{tr("rs.pageNo")}</th><th>{tr("rs.name")}</th><th>{tr("rs.parts")}</th><th /></tr></thead>
            <tbody>{wf.pages.map((p) => (
              <tr key={p.id} data-key={p.id} data-page={p.pageNo}><td className="mono">{p.pageNo}</td><td>{p.name}</td>
                <td className="sm">{p.sections.length ? p.sections.map(secName).join(tr("c.sep")) : tr("rs.allParts")}</td>
                <td>{canEditWf && <><button className="btn ghost sm" type="button" onClick={() => setNp({ id: p.id, pageNo: p.pageNo, name: p.name, sections: p.sections })}>{tr("dr.edit")}</button>
                  <button className="btn ghost sm" type="button" onClick={() => post({ kind: "page-remove", id: p.id, workflowId: wf.id, contractId })}>{tr("dr.remove")}</button></>}</td></tr>))}</tbody>
          </table></TableKit>)}
        {canEditWf && <form onSubmit={async (e) => { e.preventDefault(); if (await post({ kind: "page", workflowId: wf.id, ...np, pageNo: Number(np.pageNo), contractId })) setNp({ pageNo: "", name: "", sections: [] }); }}>
          <div className="grid2">
            <div className="field"><label htmlFor="pg-no">{tr("rs.pageNo")}</label><input id="pg-no" type="number" min={1} dir="ltr" required value={np.pageNo} onChange={(e) => setNp({ ...np, pageNo: e.target.value })} /></div>
            <div className="field"><label htmlFor="pg-name">{tr("rs.name")}</label><input id="pg-name" required value={np.name} onChange={(e) => setNp({ ...np, name: e.target.value })} /></div>
          </div>
          <div className="permgrid" role="group" aria-label={tr("rs.parts")}>
            {Object.keys(sections).map((k) => (
              <label key={k}><input type="checkbox" checked={np.sections.includes(k)}
                onChange={(e) => setNp({ ...np, sections: e.target.checked ? [...np.sections, k] : np.sections.filter((x) => x !== k) })} /> {secName(k)}</label>))}
          </div>
          <div style={{ display: "flex", gap: 8, marginTop: 8 }}>
            <button className="btn" type="submit">{np.id ? tr("rs.savePage") : tr("rs.addPage")}</button>
            {np.id && <button className="btn ghost" type="button" onClick={() => setNp({ pageNo: "", name: "", sections: [] })}>{tr("common.cancel")}</button>}</div>
        </form>}
      </>,
    ),
    headers: wrapSubform(
      "headers",
      SUBFORM_TITLES.headers,
      { "data-workflow-headers": wf.code || wf.name },
      <WorkflowHeadersSubform
        key={wf.id}
        wf={wf}
        fieldTypes={data.fieldTypes || FIELD_TYPE_LABELS}
        canEdit={canEditWf && mayEditTree}
        post={post}
      />,
    ),
  };

  return (
    <>
      <div data-wf-subforms>
        <TileTabs
          name="wf-subforms"
          storageKey="epc.wf.activeTile"
          tiles={cardOrder.map((k) => subformsByKey[k]).filter(Boolean)}
          reorderable
          onReorder={reorderCards}
          ariaLabel="زیرفرم‌های گردش کار"
          reorderHint="برای تغییر ترتیب، تایل را به چپ یا راست بکشید و رها کنید (یا Alt+Shift+پیکان)"
        />
      </div>
      <WorkflowRequests wf={wf} tr={tr} />
    </>
  );
}

const BLANK_WF_FIELD = { label: "", key: "", type: "text", required: false, options: "" };
const BLANK_WF_SUBFORM = { title: "", key: "", fields: [] };

function WorkflowHeadersSubform({ wf, fieldTypes, canEdit, post }) {
  const { projectId } = usePlatform();
  const [openAdv, setOpenAdv] = useState({});
  const [openSfAdv, setOpenSfAdv] = useState({});
  const [fields, setFields] = useState(() =>
    (Array.isArray(wf.headerFields) ? wf.headerFields : []).map((f) => ({
      ...BLANK_WF_FIELD,
      ...f,
      options: Array.isArray(f.options) ? f.options.join("، ") : (f.options || ""),
    }))
  );
  const [subforms, setSubforms] = useState(() =>
    (Array.isArray(wf.subforms) ? wf.subforms : []).map((sf) => ({
      title: sf.title || "",
      key: sf.key || "",
      fields: (Array.isArray(sf.fields) ? sf.fields : []).map((f) => ({
        ...BLANK_WF_FIELD,
        ...f,
        options: Array.isArray(f.options) ? f.options.join("، ") : (f.options || ""),
      })),
    }))
  );
  const [coverEnabled, setCoverEnabled] = useState(!!wf.coverEnabled);
  const mergedFieldTypes = { ...FIELD_TYPE_LABELS, ...(fieldTypes || {}) };
  const put = (i, k, v) => setFields((prev) => prev.map((x, j) => (j === i ? { ...x, [k]: v } : x)));
  const putFull = (i, nextObj) => setFields((prev) => prev.map((x, j) => (j === i ? nextObj : x)));
  const move = (i, d) => setFields((prev) => {
    const next = [...prev];
    const [item] = next.splice(i, 1);
    next.splice(i + d, 0, item);
    return next;
  });

  const putSf = (si, patch) => setSubforms((prev) => prev.map((s, j) => (j === si ? { ...s, ...patch } : s)));
  const moveSf = (si, d) => setSubforms((prev) => {
    const next = [...prev];
    const [item] = next.splice(si, 1);
    next.splice(si + d, 0, item);
    return next;
  });
  const putSfField = (si, fi, k, v) => setSubforms((prev) => prev.map((s, j) => (
    j === si ? { ...s, fields: s.fields.map((f, idx) => (idx === fi ? { ...f, [k]: v } : f)) } : s
  )));
  const putSfFieldFull = (si, fi, nextObj) => setSubforms((prev) => prev.map((s, j) => (
    j === si ? { ...s, fields: s.fields.map((f, idx) => (idx === fi ? nextObj : f)) } : s
  )));
  const addSfField = (si) => setSubforms((prev) => prev.map((s, j) => (
    j === si ? { ...s, fields: [...s.fields, { ...BLANK_WF_FIELD }] } : s
  )));
  const removeSfField = (si, fi) => setSubforms((prev) => prev.map((s, j) => (
    j === si ? { ...s, fields: s.fields.filter((_, idx) => idx !== fi) } : s
  )));

  return (
    <form onSubmit={async (e) => {
      e.preventDefault();
      await post({ kind: "workflow-headers", workflowId: wf.id, headerFields: fields, subforms, coverEnabled }, "سربرگ‌ها و زیرفرم‌های گردش کار ذخیره شد.");
    }}>
      <h2>تعریف سربرگ‌های گردش کار</h2>
      <p className="sm muted">
        فیلدهای سربرگ برای ایجاد و ویرایش درخواست‌های این گردش کار در «درخواست‌های من». فیلدهای لیست‌باکس و کمبوباکس، شماره‌گذاری خودکار و فیلدهای شرطی در بخش تنظیمات هر ردیف قابل پیکربندی هستند.
      </p>
      <label className="sm" style={{ display: "flex", gap: 6, alignItems: "center", marginBottom: 8 }}>
        <input type="checkbox" disabled={!canEdit} checked={coverEnabled} onChange={(e) => setCoverEnabled(e.target.checked)} />
        صفحهٔ درخواست دارای کاور (Cover) باشد
      </label>
      <div className="tablewrap">
        <table className="dtable sm">
          <thead>
            <tr>
              <th>#</th>
              <th>عنوان</th>
              <th>کلید (لاتین)</th>
              <th>نوع</th>
              <th>گزینه‌ها / تنظیمات</th>
              <th>لازم</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {fields.length === 0 && (
              <tr><td colSpan={7} className="muted sm">هنوز فیلد سربرگی تعریف نشده است.</td></tr>
            )}
            {fields.map((x, i) => {
              const hasAdv = ["short_text", "text", "number", "decimal", "select", "listbox", "combobox", "conditional"].includes(x.type);
              const advOpen = !!openAdv[i];
              return (
                <React.Fragment key={i}>
                  <tr data-wf-header-row>
                    <td className="mono">{i + 1}</td>
                    <td><input aria-label={`عنوان سربرگ ${i + 1}`} disabled={!canEdit} value={x.label} onChange={(e) => put(i, "label", e.target.value)} required /></td>
                    <td><input aria-label={`کلید سربرگ ${i + 1}`} dir="ltr" disabled={!canEdit} value={x.key} placeholder={`h${i + 1}`} onChange={(e) => put(i, "key", e.target.value)} style={{ width: 90 }} /></td>
                    <td>
                      <select aria-label={`نوع سربرگ ${i + 1}`} disabled={!canEdit} value={x.type} onChange={(e) => put(i, "type", e.target.value)}>
                        {Object.entries(mergedFieldTypes).map(([k, lbl]) => <option key={k} value={k}>{lbl}</option>)}
                      </select>
                    </td>
                    <td>
                      <div className="row" style={{ gap: 4, alignItems: "center" }}>
                        {["select", "listbox", "combobox"].includes(x.type) && (
                          <input aria-label={`گزینه‌های سربرگ ${i + 1}`} disabled={!canEdit} value={Array.isArray(x.options) ? x.options.join("، ") : (x.options || "")} placeholder="با ، جدا کنید" onChange={(e) => put(i, "options", e.target.value)} style={{ minWidth: 100 }} />
                        )}
                        {hasAdv && (
                          <button type="button" className={`btn ghost sm${advOpen ? " on" : ""}`} onClick={() => setOpenAdv((p) => ({ ...p, [i]: !p[i] }))}>
                            {advOpen ? "بستن تنظیمات" : "تنظیمات"}
                          </button>
                        )}
                        {!hasAdv && <span className="muted">—</span>}
                      </div>
                    </td>
                    <td><input type="checkbox" aria-label={`لازم سربرگ ${i + 1}`} disabled={!canEdit} checked={!!x.required} onChange={(e) => put(i, "required", e.target.checked)} /></td>
                    <td style={{ whiteSpace: "nowrap" }}>
                      {canEdit && (
                        <>
                          <button className="btn ghost sm" type="button" disabled={i === 0} onClick={() => move(i, -1)} aria-label="بالا">▲</button>
                          <button className="btn ghost sm" type="button" disabled={i === fields.length - 1} onClick={() => move(i, 1)} aria-label="پایین">▼</button>
                          <button className="btn ghost sm" type="button" onClick={() => setFields(fields.filter((_, j) => j !== i))}>حذف</button>
                        </>
                      )}
                    </td>
                  </tr>
                  {advOpen && (
                    <tr>
                      <td colSpan={7}>
                        <FieldAdvancedConfig field={x} onChange={(next) => putFull(i, next)} projectId={projectId} siblingFields={fields} />
                      </td>
                    </tr>
                  )}
                </React.Fragment>
              );
            })}
          </tbody>
        </table>
      </div>
      {canEdit && (
        <div style={{ display: "flex", gap: 8, marginTop: 8, flexWrap: "wrap" }}>
          <button className="btn ghost sm" type="button" onClick={() => setFields([...fields, { ...BLANK_WF_FIELD }])}>+ فیلد سربرگ</button>
        </div>
      )}

      <hr style={{ margin: "14px 0", borderColor: "var(--rule)" }} />
      <div data-wf-custom-subforms>
        <div className="row" style={{ justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
          <div>
            <h3 style={{ margin: 0 }}>زیرفرم‌های سفارشی گردش کار ({subforms.length})</h3>
            <p className="sm muted" style={{ margin: "2px 0 8px" }}>
              هر زیرفرم به صورت یک تایل افقی مجزا در صفحهٔ لیست درخواست‌ها نمایش داده می‌شود و می‌تواند چندین فیلد (از جمله پیوست‌ها و شرطی) داشته باشد.
            </p>
          </div>
          {canEdit && (
            <button
              className="btn ghost sm"
              type="button"
              data-add-wf-subform
              onClick={() => setSubforms([...subforms, { ...BLANK_WF_SUBFORM, key: `sf${subforms.length + 1}`, fields: [{ ...BLANK_WF_FIELD }] }])}
            >
              + افزودن زیرفرم
            </button>
          )}
        </div>
        {subforms.length === 0 ? (
          <p className="sm muted">هنوز زیرفرم سفارشی تعریف نشده است.</p>
        ) : (
          <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            {subforms.map((sf, si) => (
              <div key={si} className="card" style={{ padding: 10, background: "var(--panel)" }} data-wf-subform-def={si}>
                <div className="row" style={{ gap: 8, flexWrap: "wrap", alignItems: "end", marginBottom: 8 }}>
                  <div className="field" style={{ flex: 1, minWidth: 160 }}>
                    <label>عنوان زیرفرم {si + 1}</label>
                    <input required disabled={!canEdit} value={sf.title} placeholder="مثلاً: مشخصات فنی یا چک‌لیست" onChange={(e) => putSf(si, { title: e.target.value })} />
                  </div>
                  <div className="field" style={{ width: 120 }}>
                    <label>کلید (لاتین)</label>
                    <input dir="ltr" disabled={!canEdit} value={sf.key} placeholder={`sf${si + 1}`} onChange={(e) => putSf(si, { key: e.target.value })} />
                  </div>
                  {canEdit && (
                    <div className="row" style={{ gap: 4 }}>
                      <button className="btn ghost sm" type="button" disabled={si === 0} onClick={() => moveSf(si, -1)} aria-label="بالا">▲</button>
                      <button className="btn ghost sm" type="button" disabled={si === subforms.length - 1} onClick={() => moveSf(si, 1)} aria-label="پایین">▼</button>
                      <button className="btn ghost sm" type="button" onClick={() => setSubforms(subforms.filter((_, j) => j !== si))}>حذف زیرفرم</button>
                    </div>
                  )}
                </div>
                <div className="tablewrap">
                  <table className="dtable sm">
                    <thead>
                      <tr><th>#</th><th>عنوان فیلد</th><th>کلید</th><th>نوع</th><th>گزینه‌ها / تنظیمات</th><th>لازم</th><th /></tr>
                    </thead>
                    <tbody>
                      {sf.fields.length === 0 && <tr><td colSpan={7} className="muted sm">فیلدی تعریف نشده است.</td></tr>}
                      {sf.fields.map((fld, fi) => {
                        const sfKey = `${si}:${fi}`;
                        const hasAdv = ["short_text", "text", "number", "decimal", "select", "listbox", "combobox", "conditional"].includes(fld.type);
                        const advOpen = !!openSfAdv[sfKey];
                        return (
                          <React.Fragment key={fi}>
                            <tr>
                              <td className="mono">{fi + 1}</td>
                              <td><input required disabled={!canEdit} value={fld.label} onChange={(e) => putSfField(si, fi, "label", e.target.value)} /></td>
                              <td><input dir="ltr" disabled={!canEdit} value={fld.key} placeholder={`f${fi + 1}`} style={{ width: 84 }} onChange={(e) => putSfField(si, fi, "key", e.target.value)} /></td>
                              <td>
                                <select disabled={!canEdit} value={fld.type} onChange={(e) => putSfField(si, fi, "type", e.target.value)}>
                                  {Object.entries(mergedFieldTypes).map(([k, lbl]) => <option key={k} value={k}>{lbl}</option>)}
                                </select>
                              </td>
                              <td>
                                <div className="row" style={{ gap: 4, alignItems: "center" }}>
                                  {["select", "listbox", "combobox"].includes(fld.type) && (
                                    <input disabled={!canEdit} value={Array.isArray(fld.options) ? fld.options.join("، ") : (fld.options || "")} placeholder="با ، جدا کنید" onChange={(e) => putSfField(si, fi, "options", e.target.value)} style={{ minWidth: 90 }} />
                                  )}
                                  {hasAdv && (
                                    <button type="button" className={`btn ghost sm${advOpen ? " on" : ""}`} onClick={() => setOpenSfAdv((p) => ({ ...p, [sfKey]: !p[sfKey] }))}>
                                      {advOpen ? "بستن تنظیمات" : "تنظیمات"}
                                    </button>
                                  )}
                                  {!hasAdv && <span className="muted">—</span>}
                                </div>
                              </td>
                              <td><input type="checkbox" disabled={!canEdit} checked={!!fld.required} onChange={(e) => putSfField(si, fi, "required", e.target.checked)} /></td>
                              <td>
                                {canEdit && <button className="btn ghost sm" type="button" onClick={() => removeSfField(si, fi)}>حذف</button>}
                              </td>
                            </tr>
                            {advOpen && (
                              <tr>
                                <td colSpan={7}>
                                  <FieldAdvancedConfig field={fld} onChange={(next) => putSfFieldFull(si, fi, next)} projectId={projectId} siblingFields={sf.fields} />
                                </td>
                              </tr>
                            )}
                          </React.Fragment>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
                {canEdit && (
                  <button className="btn ghost sm" type="button" style={{ marginTop: 6 }} onClick={() => addSfField(si)}>+ فیلد زیرفرم</button>
                )}
              </div>
            ))}
          </div>
        )}
      </div>

      {canEdit && (
        <div style={{ display: "flex", gap: 8, marginTop: 12, flexWrap: "wrap" }}>
          <button className="btn sm" type="submit">ذخیرهٔ سربرگ‌ها و زیرفرم‌ها</button>
        </div>
      )}
    </form>
  );
}

function WorkflowRequests({ wf, tr }) {
  const router = useRouter();
  const { projectId, contractId, setContract } = usePlatform();
  const { L, date, dateTime } = usePrefs();
  const requests = wf.requests || [];
  const [selectedId, setSelectedId] = useState(() => requests[0]?.id || null);
  const selected = requests.find((r) => r.id === selectedId) || null;
  const openReq = (req) => {
    if (!req?.href) return;
    if (req.contractId && req.contractId !== contractId) setContract(projectId, req.contractId);
    router.push(req.href);
  };
  return (
    <div className="card" data-workflow-requests={wf.code || wf.name}>
      <h2>{tr("rs.wfRequests")} <span className="sm muted">({tr("rs.reqCount", { n: requests.length })})</span></h2>
      <p className="sm muted">{tr("rs.wfRequestsNote")}</p>
      {requests.length === 0 ? <p className="empty-note">{tr("rs.wfNoRequests")}</p> : (
        <>
          <div className="tablewrap">
            <TableKit name="report-setup-requests" onRowNavigate={setSelectedId}><table className="dtable">
              <thead>
                <tr>
                  <th>{tr("rs.reqNo")}</th>
                  <th>{tr("rs.reqForm")}</th>
                  <th>{tr("rs.reqDate")}</th>
                  <th>{tr("c.title")}</th>
                  <th>{tr("rs.reqCreator")}</th>
                  <th>{tr("rs.reqStage")}</th>
                  <th>{tr("rs.reqStatus")}</th>
                  <th>{tr("dr.h.version")}</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {requests.map((req) => (
                  <tr key={req.id} data-key={req.id} data-wf-request={req.reportNo}
                    className={selected?.id === req.id ? "sel" : ""}
                    onClick={() => setSelectedId(req.id)}
                    onDoubleClick={(e) => { e.stopPropagation(); openReq(req); }}
                    style={{ cursor: req.href ? "pointer" : undefined }}>
                    <td className="mono">{req.reportNo}</td>
                    <td><span className="mono">{req.typeCode}</span> — {req.typeName}{req.contractNo ? <span className="mono sm muted"> [{req.contractNo}]</span> : null}</td>
                    <td className="mono">{date(req.reportDate)}</td>
                    <td>{req.title || "—"}</td>
                    <td className="sm">{req.createdBy}</td>
                    <td className="sm">{req.status === "open" ? (req.stageName || `#${req.stageSeq}`) : "—"}</td>
                    <td><span className={`pill ${req.status === "approved" ? "ok" : req.status === "cancelled" ? "bad" : ""}`}>{L(`report.status.${req.status}`, req.statusFa)}</span></td>
                    <td className="mono">{req.versionNo}</td>
                    <td>{req.href && <button className="btn ghost sm" type="button" data-wf-open={req.reportNo} onClick={(e) => { e.stopPropagation(); openReq(req); }}>{tr("dr.open")}</button>}</td>
                  </tr>
                ))}
              </tbody>
            </table></TableKit>
          </div>
          {selected && (
            <div style={{ marginTop: 12, paddingTop: 10, borderTop: "1px solid var(--line, #e2e8f0)" }} data-workflow-request-history={selected.reportNo}>
              <h3 className="sm">{tr("rs.reqHistory", { no: selected.reportNo })}</h3>
              {wf.stageList?.length > 0 && (
                <div className="row" style={{ gap: 6, flexWrap: "wrap", margin: "6px 0 10px" }}>
                  {wf.stageList.map((st) => {
                    const state = selected.status === "approved" || st.seq < selected.stageSeq ? "ok"
                      : selected.status === "cancelled" && st.seq === selected.stageSeq ? "bad"
                      : selected.status === "open" && st.seq === selected.stageSeq ? "warn" : "";
                    return (
                      <span key={st.id} className={`pill ${state}`}>
                        {st.seq}. {st.name}
                      </span>
                    );
                  })}
                </div>
              )}
              {selected.decisions.length === 0 ? <p className="sm muted">{tr("rs.reqNoDecisions")}</p> : (
                <TableKit name="report-setup-req-decisions"><table className="dtable sm">
                  <thead><tr><th>{tr("wf.h.stage")}</th><th>{tr("wf.h.decision")}</th><th>{tr("wf.h.version")}</th><th>{tr("wf.h.by")}</th><th>{tr("wf.h.comment")}</th><th>{tr("wf.h.time")}</th></tr></thead>
                  <tbody>{selected.decisions.map((d, idx) => (
                    <tr key={idx}>
                      <td>{d.stageName || `#${d.stageSeq}`}</td>
                      <td>{tr(`wf.act.${d.action}`)}{d.auto ? tr("rs.reqAuto") : ""}</td>
                      <td className="mono">{d.versionNo}</td>
                      <td>{d.by || "—"}</td>
                      <td>{d.comment || "—"}</td>
                      <td className="mono">{dateTime(d.at)}</td>
                    </tr>
                  ))}</tbody>
                </table></TableKit>
              )}
              {selected.versions.length > 0 && (
                <details className="inlinefold" style={{ marginTop: 8 }}>
                  <summary>{tr("wf.history")} ({selected.versions.length})</summary>
                  <table className="dtable sm">
                    <thead><tr><th>{tr("wf.h.version")}</th><th>{tr("wf.h.stage")}</th><th>{tr("wf.h.editor")}</th><th>{tr("wf.h.time")}</th></tr></thead>
                    <tbody>{selected.versions.map((ver) => (
                      <tr key={ver.versionNo}>
                        <td className="mono">{ver.versionNo}</td>
                        <td>{ver.stageName || `#${ver.stageSeq}`}</td>
                        <td>{ver.editedBy || "—"}</td>
                        <td className="mono">{dateTime(ver.editedAt)}</td>
                      </tr>
                    ))}</tbody>
                  </table>
                </details>
              )}
            </div>
          )}
        </>
      )}
    </div>
  );
}

/** The duties placed in a group, and the form that places one: its rights, days to review, pages and tree rows. */
function GroupDuties({ g, wf, data, post, perm, tr, secName, canAddItems = true, groupTarget = {}, effectiveContractId = null }) {
  const { contractId } = usePlatform();
  const fresh = { dutyId: "", permissions: ["view"], reviewDays: "", pages: [], scope: [], tiles: [], formRules: [], planningForms: {}, pmsScope: [], accessTouched: false };
  const [f, setF] = useState(fresh);
  const [open, setOpen] = useState(false);
  const [rightsOpen, setRightsOpen] = useState(false);
  const duty = data.duties.find((d) => d.id === f.dutyId);
  const editingRole = data.roles.find((r) => r.id === duty?.roleId);
  const party = data.stakeholders.find((s) => s.id === editingRole?.stakeholder_id);
  const filterContract = editingRole?.contract_id || effectiveContractId || contractId;
  const allowedForms = new Set((data.catalogForms || []).filter((t) => (!t.form_contract_id || t.form_contract_id === filterContract) &&
    (!t.form_company_id || !party || t.form_company_id === party.company_id)).map((t) => "/forms/" + t.code));
  const dutyCatalog = (data.tileCatalog || []).map((grp) => ({ ...grp, sections: grp.sections.map((s) => ({ ...s,
    tiles: s.tiles.filter((t) => !t.href.startsWith("/forms/") || allowedForms.has(t.href)) })) }));
  const edit = (d) => {
    const matched = data.duties.find((x) => x.id === d.dutyId);
    setF({
      dutyId: d.dutyId, permissions: d.permissions || matched?.permissions || ["view"],
      reviewDays: d.reviewDays || "", pages: d.pages || [], scope: d.scope || [],
      tiles: d.tiles ?? matched?.tiles ?? [],
      formRules: d.formRules ?? matched?.formRules ?? [],
      planningForms: d.planningForms ?? matched?.planningForms ?? {},
      pmsScope: d.pmsScope ?? matched?.pmsScope ?? [],
      accessTouched: true,
    });
    setOpen(true); setRightsOpen(true);
  };
  return (
    <div style={{ marginTop: 6 }} data-group-duties={g.name}>
      {g.duties.length > 0 && (
        <TableKit name="report-setup-gduties"><table className="dtable">
          <thead><tr><th>{tr("rs.duty")}</th><th>{tr("rs.holders")}</th><th>{tr("rs.h.rights")}</th><th>{tr("rs.reviewDays")}</th><th>{tr("rs.pages")}</th><th>{tr("rs.rows")}</th><th /></tr></thead>
          <tbody>{g.duties.map((d) => (
            <tr key={d.id}>
              <td>{d.name} {d.inherited && <small className="shared-mark">{tr("rs.sharedMark")}</small>}</td>
              <td className="sm">{d.holders.join(tr("c.sep")) || "—"}</td>
              <td className="sm">{d.permissions.map(perm).join(tr("c.sep"))}</td>
              <td className="mono">{d.reviewDays || "—"}</td>
              <td className="sm">{d.pages.length ? d.pages.map((id) => wf.pages.find((p) => p.id === id)?.pageNo).join(tr("c.sep")) : tr("rs.allPages")}</td>
              <td className="sm">{d.scope.length ? tr("rs.rowsN", { n: d.scope.length }) : tr("rs.allRows")}</td>
              <td style={{ whiteSpace: "nowrap" }}>{!d.inherited && canAddItems && <><button className="btn ghost sm" type="button" onClick={() => edit(d)}>{tr("dr.edit")}</button>
                <button className="btn ghost sm" type="button" onClick={() => post({ kind: "group-duty-remove", ...groupTarget, dutyId: d.dutyId })}>{tr("dr.remove")}</button></>}</td>
            </tr>))}</tbody></table></TableKit>)}
      {canAddItems && <details className="inlinefold" open={open} onToggle={(e) => setOpen(e.currentTarget.open)}><summary>{tr("rs.dutyFold")}</summary>
        {data.duties.length === 0 ? <p className="sm muted">{tr("rs.noDutiesYet")}</p> : (
          <form onSubmit={async (e) => {
            e.preventDefault();
            const payload = {
              kind: "group-duty", ...groupTarget,
              dutyId: f.dutyId,
              permissions: f.permissions.length ? f.permissions : null,
              reviewDays: f.reviewDays,
              pages: f.pages,
              scope: f.scope,
              ...(f.accessTouched ? { tiles: f.tiles, formRules: f.formRules, planningForms: f.planningForms, pmsScope: f.pmsScope } : {}),
            };
            if (await post(payload)) { setF(fresh); setOpen(false); setRightsOpen(false); }
          }}>
            <div className="grid2">
              <div className="field"><label htmlFor={`gd-d-${g.id}`}>{tr("rs.duty")}</label>
                <select id={`gd-d-${g.id}`} required value={f.dutyId} onChange={(e) => {
                  const d = data.duties.find((x) => x.id === e.target.value);
                  const have = g.duties.find((x) => x.dutyId === e.target.value && !x.inherited);
                  setF({
                    ...f,
                    dutyId: e.target.value,
                    permissions: have?.permissions || d?.permissions || ["view"],
                    reviewDays: have?.reviewDays || f.reviewDays,
                    pages: have?.pages || f.pages,
                    scope: have?.scope || f.scope,
                    tiles: have?.tiles ?? d?.tiles ?? [],
                    formRules: have?.formRules ?? d?.formRules ?? [],
                    planningForms: have?.planningForms ?? d?.planningForms ?? {},
                    pmsScope: have?.pmsScope ?? d?.pmsScope ?? [],
                    accessTouched: !!have,
                  });
                }}>
                  <option value="">—</option>{data.duties.filter((d) => d.active).map((d) => <option key={d.id} value={d.id}>{d.name}{d.members.length ? ` (${d.members.map((m) => m.name).join(tr("c.sep"))})` : ""}</option>)}</select></div>
              <div className="field"><label htmlFor={`gd-r-${g.id}`}>{tr("rs.reviewDays")}</label>
                <input id={`gd-r-${g.id}`} type="number" min={1} dir="ltr" value={f.reviewDays} onChange={(e) => setF({ ...f, reviewDays: e.target.value })} /></div>
            </div>
            <button type="button" className="btn ghost sm" data-access-toggle aria-expanded={rightsOpen}
              onClick={() => setRightsOpen(!rightsOpen)}>{rightsOpen ? "˄" : "˅"} {tr("rs.accessLevel")}</button>
            <div hidden={!rightsOpen} data-access-subform>
              <AccessSubform
                data={data} catalog={dutyCatalog} perm={perm} tr={tr}
                roleId={duty?.roleId} fallbackContractId={effectiveContractId}
                value={f}
                onChange={(patch) => setF({ ...f, ...patch, ...(Object.keys(patch).some((k) => k !== "permissions") ? { accessTouched: true } : {}) })}
                formKey={f.dutyId || "new"}
                label={tr("rs.dutyRights")}
                hideDutyForms
              >
                <div className="permgrid" role="group" aria-label={tr("rs.pages")} style={{ marginTop: 6 }}>
                  <span className="sm muted">{tr("rs.pages")}:</span>
                  {wf.pages.length === 0 && <span className="sm muted">{tr("rs.allPages")}</span>}
                  {wf.pages.map((p) => (
                    <label key={p.id}><input type="checkbox" checked={f.pages.includes(p.id)}
                      onChange={(e) => setF({ ...f, pages: e.target.checked ? [...f.pages, p.id] : f.pages.filter((x) => x !== p.id) })} /> {p.pageNo}. {p.name}</label>))}
                </div>
                <ScopePicker value={f.scope} on={(s) => setF({ ...f, scope: s })} trees={data.scope} tr={tr} />
              </AccessSubform>
            </div>
            <button className="btn" type="submit" style={{ marginTop: 8 }}>{tr("rs.saveGroupDuty")}</button>
          </form>)}
      </details>}
    </div>
  );
}

function DutyPlanningForms({ data, roleId, fallbackContractId = null, value, onChange, tr }) {
  const contractId = data.roles.find((r) => r.id === roleId)?.contract_id || fallbackContractId;
  const nodes = (data.scope?.wbs || []).filter((row) => row.planningNode && row.contractId === contractId);
  return <fieldset data-duty-planning-forms>
    <legend>{tr("rs.planningForms")}</legend>
    <p className="sm muted">{tr("rs.planningFormsNote")}</p>
    {DUTY_PLANNING_FORMS.map((form) => {
      const checked = Object.hasOwn(value, form);
      const stale = checked ? value[form].filter((id) => !nodes.some((n) => n.id === id)) : [];
      return <div key={form} data-planning-form={form}>
        <label><input type="checkbox" checked={checked} disabled={!contractId && !checked} onChange={(e) => {
          const next = { ...value };
          if (e.target.checked) next[form] = [];
          else delete next[form];
          onChange(next);
        }} /> {tr("rs.planningForm." + form)}</label>
        {checked && nodes.length > 0 && <ScopePicker value={value[form]} trees={{ wbs: nodes }} tr={tr}
          on={(rows) => onChange({ ...value, [form]: rows })} />}
        {stale.length > 0 && <button type="button" className="btn ghost sm"
          onClick={() => onChange({ ...value, [form]: value[form].filter((id) => !stale.includes(id)) })}>{tr("rs.dutyPmsClear", { n: stale.length })}</button>}
      </div>;
    })}
  </fieldset>;
}

function DutyPmsPicker({ data, roleId, fallbackContractId = null, value, onChange, tr }) {
  const contractId = data.roles.find((r) => r.id === roleId)?.contract_id || fallbackContractId;
  const nodes = (data.scope?.wbs || []).filter((row) => row.planningNode && row.contractId === contractId);
  const stale = value.filter((id) => !nodes.some((row) => row.id === id));
  return <fieldset data-duty-pms>
    <legend>{tr("rs.dutyPms")}</legend>
    <p className="sm muted">{tr(contractId ? "rs.dutyPmsNote" : "rs.dutyPmsRole")}</p>
    {nodes.length > 0 && <ScopePicker trees={{ wbs: nodes }} value={value} on={onChange} tr={tr} />}
    {stale.length > 0 && <button type="button" className="btn ghost sm"
      onClick={() => onChange(value.filter((id) => !stale.includes(id)))}>{tr("rs.dutyPmsClear", { n: stale.length })}</button>}
  </fieldset>;
}

function DutyForms({ data, roleId, fallbackContractId = null, value, onChange, tr }) {
  const [formId, setFormId] = useState("");
  const contractId = data.roles.find((r) => r.id === roleId)?.contract_id || fallbackContractId;
  const trees = Object.fromEntries(Object.entries(data.scope || {}).map(([key, rows]) =>
    [key, rows.filter((n) => !contractId || n.contractId === contractId)]));
  const available = data.types.filter((t) => t.active && (!t.form_contract_id || t.form_contract_id === contractId) && !value.some((r) => r.formId === t.id));
  const rowIds = new Set(Object.values(trees).flat().map((n) => n.id));
  return (
    <fieldset data-duty-forms>
      <legend>{tr("rs.dutyForms")}</legend>
      <p className="sm muted">{tr("rs.dutyFormsNote")}</p>
      {value.map((rule) => {
        const form = data.types.find((t) => t.id === rule.formId);
        const missing = rule.rows.filter((id) => !rowIds.has(id));
        return <div key={rule.formId}>
          <span>{form ? `${form.code} · ${form.name}` : (rule.formLabel || tr("rs.dutyMissingForm"))}</span>
          <button className="btn ghost sm" type="button" onClick={() => onChange(value.filter((r) => r !== rule))}>{tr("dr.remove")}</button>
          {form?.code === "CR" && <ScopePicker value={rule.rows} trees={trees} tr={tr} on={(rows) =>
            onChange(value.map((r) => r === rule ? { ...r, rows } : r))} />}
          {missing.length > 0 && <div>
            <span className="sm">{tr("rs.dutyMissingRows", { n: missing.length })}</span>
            <button className="btn ghost sm" type="button" onClick={() => onChange(value.map((r) =>
              r === rule ? { ...r, rows: r.rows.filter((id) => rowIds.has(id)) } : r))}>{tr("dr.remove")}</button>
          </div>}
        </div>;
      })}
      {available.length > 0 && <div style={{ display: "flex", gap: 8, marginTop: 8 }}>
        <select aria-label={tr("rs.dutyPickForm")} value={formId} onChange={(e) => setFormId(e.target.value)}>
          <option value="">{tr("rs.dutyPickForm")}</option>
          {available.map((f) => <option key={f.id} value={f.id}>{f.code} · {f.name}</option>)}
        </select>
        <button type="button" className="btn ghost sm" disabled={!formId} onClick={() => {
          onChange([...value, { formId, rows: [] }]);
          setFormId("");
        }}>{tr("rs.dutyAddForm")}</button>
      </div>}
    </fieldset>
  );
}

/**
 * The tree rows a duty may change: the contracts' narrative branches,
 * resource categories and resources, work groups and the master plans' WBS.
 * Searchable, collapsible/expandable per node, and ticking a parent node
 * automatically selects/deselects all of its descendant nodes.
 */
function ScopePicker({ value, on, trees, tr }) {
  const [q, setQ] = useState("");
  const [collapsed, setCollapsed] = useState({});
  if (!trees) return null;
  const kinds = [["narrative", "rs.tree.narrative"], ["resource", "rs.tree.resource"], ["work_group", "rs.tree.workGroup"], ["wbs", "rs.tree.wbs"]];
  const selectedSet = new Set(value || []);
  const normQ = q.trim().toLowerCase();

  const buildTreeMeta = (list) => {
    const byId = new Map(list.map((n) => [n.id, n]));
    const kids = new Map();
    for (const n of list) {
      const pid = n.parentId && byId.has(n.parentId) ? n.parentId : null;
      if (!kids.has(pid)) kids.set(pid, []);
      kids.get(pid).push(n);
    }
    const descendantsOf = (id) => {
      const out = [];
      const stack = [...(kids.get(id) || [])];
      while (stack.length) {
        const cur = stack.pop();
        out.push(cur.id);
        for (const ch of kids.get(cur.id) || []) stack.push(ch);
      }
      return out;
    };
    const matchIds = new Set();
    if (normQ) {
      for (const n of list) {
        const hay = `${n.name || ""} ${n.group || ""}`.toLowerCase();
        if (hay.includes(normQ)) {
          let cur = n;
          while (cur && !matchIds.has(cur.id)) {
            matchIds.add(cur.id);
            cur = cur.parentId ? byId.get(cur.parentId) : null;
          }
          for (const dId of descendantsOf(n.id)) matchIds.add(dId);
        }
      }
    }
    const visible = [];
    const walk = (pid, depth) => {
      for (const n of kids.get(pid) || []) {
        if (normQ && !matchIds.has(n.id)) continue;
        const ch = kids.get(n.id) || [];
        const hasChildren = ch.length > 0;
        visible.push({ ...n, depth, hasChildren });
        if (hasChildren && (normQ || !collapsed[n.id])) walk(n.id, depth + 1);
      }
    };
    walk(null, 0);
    return { visible, descendantsOf, allParentIds: list.filter((n) => (kids.get(n.id) || []).length > 0).map((n) => n.id) };
  };

  const toggleNode = (id, checked, descendantsOf) => {
    const branch = [id, ...descendantsOf(id)];
    if (checked) {
      on([...new Set([...(value || []), ...branch])]);
    } else {
      const drop = new Set(branch);
      on((value || []).filter((x) => !drop.has(x)));
    }
  };

  const allParentIds = kinds.flatMap(([k]) => buildTreeMeta(trees[k] || []).allParentIds);

  return (
    <details className="inlinefold" style={{ marginTop: 6 }} data-scope-picker>
      <summary>{tr("rs.rows")}: {value.length ? tr("rs.rowsN", { n: value.length }) : tr("rs.allRows")}</summary>
      <div className="row" style={{ gap: 6, marginBottom: 6, alignItems: "center" }}>
        <input
          type="search"
          aria-label={tr("rs.rowsFind")}
          placeholder={tr("rs.rowsFind")}
          value={q}
          onChange={(e) => setQ(e.target.value)}
          style={{ flex: 1 }}
        />
        {allParentIds.length > 0 && (
          <>
            <button type="button" className="btn ghost sm" onClick={() => setCollapsed({})}>باز کردن همه</button>
            <button type="button" className="btn ghost sm" onClick={() => setCollapsed(Object.fromEntries(allParentIds.map((id) => [id, true])))}>بستن همه</button>
          </>
        )}
      </div>
      <div style={{ maxHeight: 280, overflow: "auto" }}>
        {kinds.map(([k, label]) => {
          const list = trees[k] || [];
          if (!list.length) return null;
          const { visible, descendantsOf } = buildTreeMeta(list);
          if (!visible.length) return null;
          return (
            <div key={k} data-scope-tree={k}>
              <b className="sm">{tr(label)}</b>
              {visible.map((n) => {
                const desc = n.hasChildren ? descendantsOf(n.id) : [];
                const checked = selectedSet.has(n.id);
                const someDescSelected = !checked && desc.some((d) => selectedSet.has(d));
                const isCollapsed = !normQ && !!collapsed[n.id];
                return (
                  <div key={n.id} style={{ display: "flex", alignItems: "center", gap: 4, paddingInlineStart: 8 + n.depth * 16 }} className="sm">
                    {n.hasChildren ? (
                      <button
                        type="button"
                        aria-label={isCollapsed ? "باز کردن زیرمجموعه" : "بستن زیرمجموعه"}
                        data-scope-toggle={n.id}
                        onClick={() => setCollapsed((prev) => ({ ...prev, [n.id]: !prev[n.id] }))}
                        style={{ border: "none", background: "none", color: "var(--ink-2)", cursor: "pointer", padding: "0 4px", lineHeight: 1 }}
                      >
                        {isCollapsed ? "▸" : "▾"}
                      </button>
                    ) : (
                      <span style={{ width: 16, display: "inline-block" }} />
                    )}
                    <label style={{ display: "inline-flex", alignItems: "center", gap: 6, cursor: "pointer" }}>
                      <input
                        type="checkbox"
                        checked={checked}
                        ref={(el) => { if (el) el.indeterminate = someDescSelected; }}
                        onChange={(e) => toggleNode(n.id, e.target.checked, descendantsOf)}
                      />
                      <span>{n.name}</span>
                      {n.depth === 0 && n.group && <span className="muted mono"> {n.group}</span>}
                    </label>
                  </div>
                );
              })}
            </div>
          );
        })}
      </div>
    </details>
  );
}

/**
 * Each stage's one final approver and their deputy — a person, or a duty
 * whose holders act (owner's requirements 2026-10-22, item 2-a) — the colour
 * the stage's changes are shown in, and its days to review: past them the
 * stage counts as approved and the text shows where the signature would be.
 */
function StageApprover({ st, post, duties, extra = {} }) {
  const signers = [...new Map(st.groups.flatMap((g) => g.members.filter((m) => m.permissions.includes("sign")).map((m) => [m.userId, m.name]))).entries()];
  // the duties placed in this stage's groups with the right to sign
  const signDuties = [...new Map(st.groups.flatMap((g) => g.duties.filter((d) => d.permissions.includes("sign")).map((d) => [d.dutyId, d.name]))).entries()];
  const [f, setF] = useState({ by: st.approverDutyId ? "duty" : "person", approverId: st.approverId || "", deputyId: st.deputyId || "",
    approverDutyId: st.approverDutyId || "", deputyDutyId: st.deputyDutyId || "", color: st.changeColor || "#c0392b" });
  const [dl, setDl] = useState({ days: st.deadlineDays ?? "", text: st.deadlineText || "" });
  const { t } = usePrefs();
  const list = f.by === "duty" ? signDuties : signers;
  const [ak, dk] = f.by === "duty" ? ["approverDutyId", "deputyDutyId"] : ["approverId", "deputyId"];
  return (
    <div style={{ marginBottom: 8 }} data-stage-setup={st.seq}>
      <div className="row" style={{ gap: 8, alignItems: "end", flexWrap: "wrap" }}>
        <div className="field"><label htmlFor={`apby-${st.id}`}>{t("rs.approverBy")}</label>
          <select id={`apby-${st.id}`} value={f.by} onChange={(e) => setF({ ...f, by: e.target.value })} data-approver-by>
            <option value="person">{t("rs.byPerson")}</option><option value="duty">{t("rs.byDuty")}</option></select></div>
        <div className="field"><label htmlFor={`ap-${st.id}`}>{t("rs.approver")}</label>
          <select id={`ap-${st.id}`} value={f[ak]} onChange={(e) => setF({ ...f, [ak]: e.target.value })} data-approver>
            <option value="">{t("rs.anyApprover")}</option>{list.map(([id, n]) => <option key={id} value={id}>{n}</option>)}</select></div>
        <div className="field"><label htmlFor={`dp-${st.id}`}>{t("rs.deputy")}</label>
          <select id={`dp-${st.id}`} value={f[dk]} disabled={!f[ak]} onChange={(e) => setF({ ...f, [dk]: e.target.value })} data-deputy>
            <option value="">—</option>{list.filter(([id]) => id !== f[ak]).map(([id, n]) => <option key={id} value={id}>{n}</option>)}</select></div>
        <button className="btn ghost sm" type="button" data-approver-save onClick={() => post(f.by === "duty"
          ? { kind: "approver", stageId: st.id, approverDutyId: f.approverDutyId || null, deputyDutyId: (f.approverDutyId && f.deputyDutyId) || null, ...extra }
          : { kind: "approver", stageId: st.id, approverId: f.approverId || null, deputyId: (f.approverId && f.deputyId) || null, ...extra })}>{t("rs.saveApprover")}</button>
        <div className="field"><label htmlFor={`cl-${st.id}`}>{t("rs.color")}</label>
          <input id={`cl-${st.id}`} type="color" value={f.color} onChange={(e) => setF({ ...f, color: e.target.value })} /></div>
        <button className="btn ghost sm" type="button" onClick={() => post({ kind: "stage-color", stageId: st.id, color: f.color, ...extra })}>{t("rs.saveColor")}</button>
        {list.length === 0 && <span className="sm muted">{t(f.by === "duty" ? "rs.approverDutyRule" : "rs.approverRule")}</span>}
      </div>
      <div className="row" style={{ gap: 8, alignItems: "end", flexWrap: "wrap" }}>
        <div className="field" style={{ width: 130 }}><label htmlFor={`dl-${st.id}`}>{t("rs.deadlineDays")}</label>
          <input id={`dl-${st.id}`} type="number" min={1} max={365} dir="ltr" value={dl.days} onChange={(e) => setDl({ ...dl, days: e.target.value })} data-deadline-days /></div>
        <div className="field" style={{ flex: 1, minWidth: 220 }}><label htmlFor={`dt-${st.id}`}>{t("rs.deadlineText")}</label>
          <input id={`dt-${st.id}`} disabled={!dl.days} required={!!dl.days} value={dl.text} placeholder={t("rs.deadlineTextHint")}
            onChange={(e) => setDl({ ...dl, text: e.target.value })} data-deadline-text /></div>
        <button className="btn ghost sm" type="button" data-deadline-save
          onClick={() => post({ kind: "stage-deadline", stageId: st.id, days: dl.days || null, text: dl.days ? dl.text : null, ...extra }, t("rs.deadlineSaved"))}>{t("rs.saveDeadline")}</button>
        <span className="sm muted">{t("rs.deadlineNote")}</span>
      </div>
    </div>
  );
}

function SharedDutyCreate({ roles, save, tr }) {
  const defaults = { name: "", code: "", description: "", roleId: roles[0]?.id || "", roleName: "" };
  const [draft, setDraft] = useState(defaults);
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState(false);
  const set = (name, value) => setDraft((old) => ({ ...old, [name]: value }));
  return <details className="inlinefold" open={open} onToggle={(e) => setOpen(e.currentTarget.open)}>
    <summary>تعریف وظیفهٔ محلی زیر نقش اشتراکی</summary>
    <form onSubmit={async (event) => {
      event.preventDefault();
      if (busy) return;
      setBusy(true);
      try {
        if (await save({ ...draft, roleName: draft.roleId ? undefined : draft.roleName })) {
          setDraft(defaults);
          setOpen(false);
        }
      } finally { setBusy(false); }
    }}>
      <fieldset className="grid2" disabled={busy}>
        <label>نقش محلی مسئول <select aria-label="نقش محلی مسئول" value={draft.roleId} onChange={(e) => set("roleId", e.target.value)}>
          <option value="">ایجاد نقش محلی جدید</option>
          {roles.map((role) => <option key={role.id} value={role.id}>{role.name}</option>)}
        </select></label>
        {!draft.roleId && <label>نام نقش محلی جدید <input value={draft.roleName} required maxLength={80}
          onChange={(e) => set("roleName", e.target.value)} /></label>}
        <label>{tr("rs.duty")} <input value={draft.name} required onChange={(e) => set("name", e.target.value)} /></label>
        <label>{tr("rs.code")} <input value={draft.code} maxLength={24} dir="ltr" onChange={(e) => set("code", e.target.value)} /></label>
        <label>{tr("rs.desc")} <input value={draft.description} onChange={(e) => set("description", e.target.value)} /></label>
        <button type="submit" className="btn">{tr("rs.saveDuty")}</button>
      </fieldset>
    </form>
  </details>;
}

/** Roles retain their own duties when moved under another role. */
function Roles({ data, inherited, onLink, post, tr, selected, onSelect }) {
  const { contractId } = usePlatform();
  const [draft, setDraft] = useState(null);
  const [newSharedRole, setNewSharedRole] = useState("");
  const [saving, setSaving] = useState(false);
  const [confirm, dialog] = useConfirm();
  const rows = data.roles.filter((r) => r.contract_id === contractId);
  const byId = new Map(rows.map((r) => [r.id, { ...r, children: [] }]));
  const parties = new Map(data.stakeholders.filter((s) => s.contract_id === contractId).map((s) =>
    [s.id, { id: s.id, party: true, name: s.name + " · " + ({ employer:"کارفرما",contractor:"پیمانکار",consultant:"مشاور",supervisor:"نظارت",inspector:"بازرس فنی",subcontractor:"پیمانکار جزء",other:"سایر" }[s.role] || s.role), children: [] }]));
  const roots = [...parties.values()];
  const sharedChildren = new Set();
  function collectLinked(nodes) {
    for (const node of nodes) {
      if (node.kind === "role" && node.localKey) sharedChildren.add(node.localKey);
      collectLinked(node.children);
    }
  }
  for (const part of inherited) collectLinked(part.children);
  for (const role of byId.values()) {
    if (!sharedChildren.has(role.id)) (byId.get(role.parent_id)?.children ?? parties.get(role.stakeholder_id)?.children ?? roots).push(role);
  }

  const addInherited = (nodes, partyId) => nodes.filter((n) => n.kind === "role").map((n) => ({ ...n,
    id: `${partyId}:${n.key}`, name: n.label, inherited: true, partyId,
    children: [...(byId.get(n.localKey)?.children || []), ...addInherited(n.children.filter((child) => child.kind === "role"), partyId)],
    duties: n.children.filter((child) => child.kind === "duty"),
  }));
  for (const p of inherited) parties.get(p.key)?.children.push(...addInherited(p.children, p.key));

  function excludedParent(id) {
    for (let current = byId.get(id); current; current = byId.get(current.parent_id)) {
      if (current.id === draft?.id) return true;
    }
    return false;
  }
  const edit = (role) => {
    onSelect(role.id);
    setDraft({ id: role.id, name: role.name, description: role.description || "", parentId: role.parent_id || role.stakeholder_id || "" });
  };
  const ask = (title) => confirm({ title, badge: "", confirmLabel: tr("tk.yes"), cancelLabel: tr("common.cancel") });
  const run = async (body, done) => {
    setSaving(true);
    try { return await post(body, tr(done)); }
    finally { setSaving(false); }
  };
  async function save(e) {
    e.preventDefault();
    if (saving || (!draft.id && !(await ask(tr("rs.roleAddAsk"))))) return;
    const result = await run({ kind: "role", contractId, ...draft, parentId: byId.has(draft.parentId) ? draft.parentId : null, stakeholderId: parties.has(draft.parentId) ? draft.parentId : null }, "rs.roleSaved");
    if (result?.row) {
      onSelect(result.row.id);
      setDraft(null);
    }
  }
  async function remove() {
    if (saving || !(await ask(tr("rs.roleDeleteAsk", { name: draft.name })))) return;
    if (await run({ kind: "role-remove", id: draft.id }, "rs.roleRemoved")) {
      setDraft(null);
      onSelect(null);
    }
  }

  return (
    <div className="card" data-roles>
      <h2>{tr("rs.roles")}</h2>
      <p className="sm muted">{tr("rs.rolesNote")}</p>
      {dialog}
      {!contractId ? <p className="empty-note">{tr("rs.noContracts")}</p> : <>
        <TreeEditor key={contractId} nodes={roots} canDrag={(node) => !!node && !node.party && !node.inherited} editable={!draft && !saving} label={tr("rs.role")}
          onMove={(id, parentId) => { if (byId.has(id) && (!parentId || byId.has(parentId) || parties.has(parentId))) run({ kind: "role", id, contractId, parentId: byId.has(parentId) ? parentId : null, stakeholderId: parties.has(parentId) ? parentId : null }, "rs.roleSaved"); }}
          render={(role) => <>
            <button type="button" aria-pressed={selected === role.id || selected === role.localKey} className="btn ghost sm" disabled={saving}
              onClick={() => {
                setNewSharedRole("");
                if (!role.party && !role.inherited) return edit(role);
                if (byId.has(role.localKey)) return edit(byId.get(role.localKey));
                setDraft(null);
                onSelect(role.localKey || (role.party ? role.id : null), role.inherited && !role.localId ? role : null);
              }}>{role.name}</button>
            {role.inherited && !role.localId && <small className="shared-mark">(اشتراکی)</small>}
            {role.localId && <button type="button" className="btn ghost sm" onClick={() => onLink(role.partyId, { removeId: role.localId })}>حذف پیوند محلی</button>}
            {role.inherited && !role.localId && role.kind === "role" && selected === role.id && <form className="row"
              onSubmit={async (e) => {
                e.preventDefault();
                setSaving(true);
                try {
                  if (await onLink(role.partyId, { parentKey: role.key, newRole: { name: newSharedRole } })) setNewSharedRole("");
                } finally { setSaving(false); }
              }}>
              <label>{tr("rs.newRole")} <input required maxLength={80} value={newSharedRole} onChange={(e) => setNewSharedRole(e.target.value)} /></label>
              <button type="submit" className="btn ghost sm" disabled={saving}>{tr("common.save")}</button>
            </form>}
            {!!role.choices?.length && selected === role.id && <label className="sm">افزودن ردیف محلی <select value=""
              onChange={(e) => onLink(role.partyId, { parentKey: role.key, localKey: e.target.value })}>
              <option value="">انتخاب کنید</option>{role.choices.map((choice) => <option key={choice.key} value={choice.key}>{choice.label}</option>)}
            </select></label>}
          </>} />
        {!draft && <button type="button" className="btn sm" disabled={saving} data-role-add onClick={() => setDraft({
          id: null, name: "", description: "", parentId: byId.has(selected) || parties.has(selected) ? selected : "",
        })}>+ {tr("rs.newRole")}</button>}
        {draft && <form className="grid2" onSubmit={save} data-role-edit>
          <label>{tr("rs.name")} <input required maxLength={80} value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} /></label>
          <label>{tr("rs.desc")} <input value={draft.description} onChange={(e) => setDraft({ ...draft, description: e.target.value })} /></label>
          <label>{tr("rs.parent")} <select value={draft.parentId} disabled={!!(draft.id && sharedChildren.has(draft.id))} onChange={(e) => setDraft({ ...draft, parentId: e.target.value })}>
            <option value="">{tr("rs.root")}</option>
            {[...parties.values()].map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            {rows.filter((r) => !excludedParent(r.id)).map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
          </select></label>
          <div className="row">
            <button type="submit" className="btn sm" disabled={saving}>{tr("common.save")}</button>
            <button type="button" className="btn ghost sm" disabled={saving} onClick={() => setDraft(null)}>{tr("common.cancel")}</button>
            {draft.id && <button type="button" className="btn ghost sm" disabled={saving} onClick={remove}>{tr("dr.remove")}</button>}
          </div>
        </form>}
        <button type="button" aria-pressed={!selected} className="btn ghost sm" disabled={saving}
          onClick={() => { setDraft(null); onSelect(null); }}>{tr("rs.noRole")}</button>
      </>}
    </div>
  );
}
