export const runtime = "nodejs";
export const dynamic = "force-dynamic";

import { authenticate, errorResponse } from "../../../lib/server/session.mjs";
import { withProject } from "../../../lib/db/scope.mjs";
import { assertCan, can, ACTIONS } from "../../../lib/authz.mjs";
import { listCalendars, saveCalendar, removeCalendar } from "../../../lib/db/repos/contract-calendars.mjs";
import * as eps from "../../../lib/db/repos/eps.mjs";
import { DUTY_PLANNING_FORMS } from "../../../lib/eps/duty-forms.mjs";
import { transferRights, assertImport, pmsScopeOf, assertPmsTargets } from "../../../lib/db/repos/duty-pms-scope.mjs";
import { assertContractAccess } from "../../../lib/db/repos/users.mjs";
import { BUDGET_MODES, SEPARATORS } from "../../../lib/eps/wbs.mjs";
import { PMS_TYPES } from "../../../lib/db/repos/eps.mjs";
import { importPlan, convertLegacy, legacyImports } from "../../../lib/db/repos/eps-import.mjs";
import { logEvent } from "../../../lib/db/repos/log.mjs";
import { assertRequestWriteAccess, recordChange, stageDeferredDelete } from "../../../lib/db/repos/request-changes.mjs";

/**
 * EPS, PMS versions, WBS and activity templates (lib/db/repos/eps.mjs).
 * A contract's EPS and WBS are reached through the caller's access to the
 * contract: reading with any access, changing with «ثبت و ویرایش» or more.
 * Activity templates are the project's: kept by contracts or controls.
 *
 *   GET ?projectId&contractId              the contract's EPS: PMSs and their versions
 *   GET ?projectId&pmsId                   a PMS's WBS with every derived figure, and the templates
 *   GET ?projectId&versionId               the same tree as a version plans it
 *   GET ?projectId&(pmsId|versionId)&suggest=1[&parentId]   the code a new node would get
 *   GET ?projectId&pmsId&contents=1        what is under the PMS, and what stops deleting it
 *   GET ?projectId&templates=1             the activity templates
 *   POST {kind: pms | pms-budget | pms-active | version | version-master | eps-move | eps-remove | settings | node | node-move | node-copy | node-remove |
 *         attach | activity | activity-remove | template | template-move | template-copy | template-remove |
 *         template-activity | template-activity-remove | template-activity-place | template-sync | convert-legacy}
 *   POST multipart {kind: import-plan, mode: replace (pmsId) | new (contractId, pmsCode, title?), fileKind: mspdi | pms | sheet, file}
 *   POST {kind: wf-fit, pmsId, nodeId?}    the children's W.F of a node (or of the PMS) brought down to 100%
 *        a plan file (MS Project XML or the PMS workbook) as a new version of a PMS
 */
const LABELS = { budgetModes: BUDGET_MODES, separators: SEPARATORS, pmsTypes: PMS_TYPES };
const notFound = () => Object.assign(new Error("not found"), { status: 404 });

/** The contract a request's record belongs to, read from the record itself (the repository checks the rest belongs with it). */
const PMS = "SELECT contract_id FROM eps_pms WHERE id = $1 AND project_id = $2";
const VERSION = "SELECT p.contract_id FROM eps_version v JOIN eps_pms p ON p.id = v.pms_id WHERE v.id = $1 AND v.project_id = $2";
const NODE = "SELECT p.contract_id FROM wbs_node n JOIN eps_pms p ON p.id = n.pms_id WHERE n.id = $1 AND n.project_id = $2";
const ACTIVITY = `SELECT p.contract_id FROM wbs_activity a JOIN wbs_node n ON n.id = a.node_id JOIN eps_pms p ON p.id = n.pms_id
                   WHERE a.id = $1 AND a.project_id = $2`;
async function contractOf(db, projectId, b) {
  const q = async (sql, id) => (id ? (await db.query(sql, [id, projectId])).rows[0]?.contract_id ?? null : null);
  switch (b.kind) {
    case "calendar": case "calendar-remove": return b.contractId || null;
    case "pms": return b.id ? q(PMS, b.id) : b.contractId || null;
    case "pms-budget": case "pms-active": return q(PMS, b.id);
    case "pms-copy": return q(PMS, b.sourcePmsId);
    case "version": return b.id ? q(VERSION, b.id) : q(PMS, b.pmsId);
    case "import-plan": return b.mode === "new" ? b.contractId || null : q(PMS, b.pmsId);
    case "convert-legacy": case "wf-fit": return q(PMS, b.pmsId);
    case "version-master": return q(VERSION, b.id);
    case "eps-move": case "eps-remove": return b.epsKind === "version" ? q(VERSION, b.id) : q(PMS, b.id);
    case "settings": case "refresh-weights": case "node": case "node-move": case "node-copy": case "node-remove": return b.pmsId ? q(PMS, b.pmsId) : q(VERSION, b.versionId);
    case "attach": case "activity": return q(NODE, b.nodeId);
    case "activity-remove": return q(ACTIVITY, b.id);
    default: return null;
  }
}

function writeTargets(b) {
  const plan = [["pms", b.pmsId], ["version", b.versionId]];
  switch (b.kind) {
    case "pms": case "pms-budget": case "pms-active": return [["pms", b.id]];
    case "pms-copy": return [["pms", b.sourcePmsId]];
    case "version": return [["version", b.id], ["pms", b.pmsId]];
    case "version-master": return [["version", b.id]];
    case "eps-move": return b.epsKind === "version"
      ? [["version", b.id], ["pms", b.pmsId], ["version", b.beforeId], ["version", b.afterId]] : [];
    case "eps-remove": return [[b.epsKind === "version" ? "version" : "pms", b.id]];
    case "import-plan": return b.mode === "new" ? [] : [["pms", b.pmsId]];
    case "wf-fit": case "settings": case "refresh-weights": return [...plan, ["node", b.nodeId]];
    case "node": case "node-move": case "node-copy": case "node-remove":
      return [...plan, ["node", b.id], ["node", b.parentId], ["node", b.beforeId], ["node", b.afterId]];
    case "attach": case "activity": return [["node", b.nodeId], ["activity", b.id]];
    case "activity-remove": return [["activity", b.id]];
    default: return [];
  }
}

function writesWholePms(b) {
  switch (b.kind) {
    case "node": return !b.id && !b.parentId;
    case "node-copy": return !b.parentId;
    case "wf-fit": return !b.nodeId;
    case "node-remove": case "attach": case "activity": case "activity-remove": return false;
    default: return true;
  }
}

export async function GET(request) {
  try {
    const url = new URL(request.url);
    const q = (k) => url.searchParams.get(k) || null;
    const projectId = q("projectId");
    if (!projectId) return Response.json({ error: "projectId is required" }, { status: 400 });
    const { db, user, membership } = await authenticate(request, { projectId });
    if (!membership) return Response.json({ error: "not found" }, { status: 404 });
    assertCan(membership, ACTIONS.VIEW_PROJECT);
    const mayTemplates = can(membership, ACTIONS.MANAGE_CONTRACTS) || can(membership, ACTIONS.MANAGE_CONTROLS);
    return await withProject(db, projectId, async () => {
      const versionId = q("versionId"), pmsId = q("pmsId");
      const pickerForm = q("form");
      const form = !versionId && !pmsId && !q("templates") && DUTY_PLANNING_FORMS.includes(pickerForm) ? pickerForm : "wbs";
      const scope = await pmsScopeOf(db, { projectId, userId: user.id, form });
      if (q("templates")) return Response.json({ templates: await eps.templatesWithActivities(db, { projectId }), may: { edit: mayTemplates && !scope } });
      if (versionId || pmsId) {
        const contractId = await contractOf(db, projectId, { kind: "settings", versionId, pmsId });
        if (!contractId) throw notFound();
        const access = await assertContractAccess(db, { projectId, contractId, userId: user.id, role: membership.role });
        const parentId = q("parentId");
        const targets = await assertPmsTargets(db, projectId, scope, [["pms", pmsId], ["version", versionId], ["node", parentId]], {
          whole: !!q("contents") || (!!q("suggest") && !parentId),
        });
        const fullPms = !scope || [...targets].every((id) => scope.whole.has(id));
        if (q("suggest")) return Response.json({ code: await eps.suggestNodeCode(db, { projectId, pmsId, versionId, parentId: q("parentId") }) });
        // what deleting (or replacing) the PMS takes with it, and what stops it — asked before the question is put
        if (q("contents")) return Response.json(await eps.pmsContents(db, { projectId, id: pmsId }));
        return Response.json({ ...(await eps.wbsView(db, { projectId, pmsId, versionId, dutyScope: scope })), labels: LABELS, may: { edit: access !== "view", ...(await transferRights(db, { projectId, userId: user.id, contractId, form, role: membership.role })), fullPms } });
      }
      const contractId = q("contractId");
      if (!contractId) return Response.json({ error: "contractId is required" }, { status: 400 });
      const access = await assertContractAccess(db, { projectId, contractId, userId: user.id, role: membership.role });
      const board = await eps.epsBoard(db, { projectId, contractId, pmsIds: scope ? [...scope.pmsIds] : null });
      const pms = board.map((p) => {
        if (!scope || scope.whole.has(p.id)) return p;
        return { ...p, nodes: null, partialWbs: true, versions: p.versions.map((v) => ({ ...v, planned: null })) };
      });
      return Response.json({ calendars: await listCalendars(db, { projectId, contractId }), pms, labels: LABELS, may: { edit: access !== "view", ...(await transferRights(db, { projectId, userId: user.id, contractId, form, role: membership.role })), contractWide: !scope && access !== "view" },
        legacy: scope ? { schedules: [], pms: [] } : await legacyImports(db, { projectId }) });
    });
  } catch (e) { return errorResponse(e); }
}

const MAX = 20 * 1024 * 1024;

export async function POST(request) {
  try {
    // a plan file comes as multipart; everything else as JSON
    let b, file = null, fileName = null;
    if ((request.headers.get("content-type") || "").startsWith("multipart/form-data")) {
      const form = await request.formData();
      b = Object.fromEntries([...form.entries()].filter(([, v]) => typeof v === "string"));
      const f = form.get("file");
      if (f && typeof f === "object" && f.size) {
        if (f.size > MAX) return Response.json({ error: "فایل بزرگ‌تر از ۲۰ مگابایت است." }, { status: 400 });
        file = Buffer.from(await f.arrayBuffer()); fileName = f.name || "upload";
      }
    } else b = await request.json().catch(() => ({}));
    const { projectId, kind } = b;
    if (!projectId) return Response.json({ error: "projectId is required" }, { status: 400 });
    const { db, user, membership } = await authenticate(request, { projectId });
    if (!membership) return Response.json({ error: "not found" }, { status: 404 });
    assertCan(membership, ACTIONS.VIEW_PROJECT);
    return await withProject(db, projectId, async () => {
      const a = { ...b, projectId, userId: user.id };
      const form = ["activity", "activity-remove"].includes(kind) ? "activity" : "wbs";
      const scope = await pmsScopeOf(db, { ...a, form });
      if (kind?.startsWith("template")) {
        await assertPmsTargets(db, projectId, scope, []);
        if (!can(membership, ACTIONS.MANAGE_CONTRACTS) && !can(membership, ACTIONS.MANAGE_CONTROLS)) {
          throw Object.assign(new Error("الگوهای فعالیت را امور قراردادها یا کنترل پروژه نگه می‌دارد."), { status: 403, code: "FORBIDDEN" });
        }
      } else {
        const contractId = await contractOf(db, projectId, b);
        if (!contractId) throw notFound();
        await assertContractAccess(db, { projectId, contractId, userId: user.id, role: membership.role, need: "edit" });
        await assertPmsTargets(db, projectId, scope, writeTargets(b), { whole: writesWholePms(b) });
        a.contractId = contractId;
        if ((["pms","version"].includes(kind) && !b.id || ["import-plan","convert-legacy"].includes(kind)) && !a.calendarId) {
          const calendars = await listCalendars(db,{projectId,contractId});
          a.calendarId = calendars.find(c=>c.is_default)?.id;
          if (!a.calendarId) return Response.json({error:"ابتدا تقویم پیش‌فرض قرارداد را تعریف کنید."},{status:400});
        }
        if (["import-plan", "convert-legacy"].includes(kind)) await assertImport(db, { ...a, form, role: membership.role });
      }
      const run = {
        calendar: () => saveCalendar(db, a),
        "calendar-remove": () => removeCalendar(db, a),
        pms: () => eps.savePms(db, a),
        "pms-budget": () => eps.savePmsBudget(db, a),
        "pms-active": () => eps.setPmsActive(db, a),
        "pms-copy": () => eps.copyPms(db, {
          projectId,
          contractId: a.contractId,
          sourcePmsId: b.sourcePmsId,
          code: b.code || null,
          title: b.title || null,
          copyWbs: b.copyWbs === true || b.copyWbs === "true",
          copyActivities: b.copyActivities === true || b.copyActivities === "true",
          copyDailyReports: b.copyDailyReports === true || b.copyDailyReports === "true",
          copyPlan: b.copyPlan === true || b.copyPlan === "true",
          userId: user.id,
        }),
        version: () => eps.saveVersion(db, a),
        "version-master": () => eps.setMaster(db, a),
        "eps-move": () => eps.moveEps(db, { ...a, kind: b.epsKind }),
        "eps-remove": () => eps.removeEps(db, { ...a, kind: b.epsKind }),
        settings: () => eps.saveSettings(db, a),
        "refresh-weights": () => eps.refreshWeights(db, a),
        "wf-fit": () => eps.fitWf(db, { ...a, nodeId: b.nodeId || null }),
        node: () => eps.saveNode(db, a),
        "node-move": () => eps.moveNode(db, a),
        "node-copy": () => eps.copyNode(db, a),
        "node-remove": () => eps.removeNode(db, a),
        attach: () => eps.attachTemplate(db, a),
        activity: () => eps.saveActivity(db, a),
        "activity-remove": () => eps.removeActivity(db, a),
        template: () => eps.saveTemplate(db, a),
        "template-move": () => eps.moveTemplate(db, a),
        "template-copy": () => eps.copyTemplate(db, a),
        "template-remove": () => eps.removeTemplate(db, a),
        "template-activity": () => eps.saveTemplateActivity(db, a),
        "template-activity-remove": () => eps.removeTemplateActivity(db, a),
        "template-activity-place": () => eps.placeTemplateActivity(db, { ...a, move: b.move === true }),
        "template-sync": () => eps.syncTemplate(db, a),
        "import-plan": async () => {
          if (!file) throw Object.assign(new Error("فایل برنامه را انتخاب کنید."), { status: 400 });
          const r = await importPlan(db, { ...a, mode: b.mode, pmsId: b.pmsId || null, pmsCode: b.pmsCode || null, kind: b.fileKind, title: b.title || null,
            sourceName: fileName, content: file });
          await logEvent(db, { projectId, section: "controls", entityType: "eps_pms", entityId: r.pms.id,
            label: `PMS ${r.pms.code} ${b.mode === "new" ? "تازه" : "جایگزین‌شده"} از ${fileName}`,
            action: "imported", comment: `${r.nodes} گره، ${r.activities} فعالیت، ${r.relations} رابطه`, userId: user.id });
          return r;
        },
        "convert-legacy": () => convertLegacy(db, { ...a, versionCode: b.versionCode }),
      }[kind];
      if (!run) return Response.json({ error: `unknown kind: ${kind}` }, { status: 400 });

      const TRACKED = {
        pms: { formKey: "pms", action: b.id ? "update" : "create" },
        "pms-budget": { formKey: "pms", action: "update" },
        "pms-active": { formKey: "pms", action: "update" },
        "pms-copy": { formKey: "pms", action: "create" },
        version: { formKey: "version", action: b.id ? "update" : "create" },
        "version-master": { formKey: "version", action: "update" },
        "eps-remove": { formKey: b.epsKind === "version" ? "version" : "pms", action: "delete" },
        node: { formKey: "wbs", action: b.id ? "update" : "create" },
        "node-move": { formKey: "wbs", action: "update" },
        "node-copy": { formKey: "wbs", action: "create" },
        "node-remove": { formKey: "wbs", action: "delete" },
        attach: { formKey: "activity", action: "create" },
        activity: { formKey: "activity", action: b.id ? "update" : "create" },
        "activity-remove": { formKey: "activity", action: "delete" },
      };
      const metaTrack = TRACKED[kind] || null;
      const wantsRequest = !!(b.reportId || b.requireRequest === true || b.requireRequest === "true");
      let reqCtx = null;
      let beforeData = null;
      if (wantsRequest && metaTrack) {
        const accessFormKey = metaTrack.formKey === "version" ? "pms" : metaTrack.formKey;
        const scopeEntityId = metaTrack.formKey === "version"
          ? (b.pmsId || null)
          : (b.id || b.nodeId || b.parentId || b.pmsId || null);
        reqCtx = await assertRequestWriteAccess(db, {
          projectId,
          contractId: a.contractId || null,
          userId: user.id,
          reportId: b.reportId || null,
          formKey: accessFormKey,
          action: metaTrack.action,
          entityId: scopeEntityId,
        });
        if (metaTrack.action !== "create") {
          if (metaTrack.formKey === "pms" && b.id) {
            beforeData = (await db.query("SELECT * FROM eps_pms WHERE id = $1 AND project_id = $2", [b.id, projectId])).rows[0] || null;
          } else if (metaTrack.formKey === "version" && b.id) {
            beforeData = (await db.query("SELECT * FROM eps_version WHERE id = $1 AND project_id = $2", [b.id, projectId])).rows[0] || null;
          } else if (metaTrack.formKey === "wbs" && b.id) {
            beforeData = (await db.query("SELECT * FROM wbs_node WHERE id = $1 AND project_id = $2", [b.id, projectId])).rows[0] || null;
          } else if (metaTrack.formKey === "activity" && b.id) {
            beforeData = (await db.query("SELECT * FROM wbs_activity WHERE id = $1 AND project_id = $2", [b.id, projectId])).rows[0] || null;
          }
        }
      }

      if (reqCtx && metaTrack?.action === "delete") {
        if (!beforeData) return Response.json({ error: "ردیف مورد نظر برای حذف یافت نشد." }, { status: 404 });
        const pmsId = metaTrack.formKey === "pms"
          ? (b.id || null)
          : (beforeData.pms_id || b.pmsId || null);
        const versionId = metaTrack.formKey === "version" ? (b.id || b.versionId || null) : (b.versionId || null);
        const parentId = beforeData.parent_id ?? beforeData.node_id ?? b.parentId ?? b.nodeId ?? null;
        const staged = await stageDeferredDelete(db, {
          projectId,
          contractId: reqCtx.contractId,
          reportId: reqCtx.reportId,
          workflowId: reqCtx.workflowId,
          formKey: metaTrack.formKey,
          entityId: beforeData.id || b.id,
          pmsId,
          versionId,
          parentId,
          stageSeq: reqCtx.stageSeq,
          stageName: reqCtx.stageName,
          stageColor: reqCtx.stageColor,
          beforeData,
          deletePayload: {
            route: "eps",
            kind,
            epsKind: b.epsKind || null,
            id: beforeData.id || b.id,
            all: b.all === true || b.all === "true",
            pmsId,
            versionId,
          },
          userId: user.id,
        });
        return Response.json({
          ok: true,
          deferredDelete: true,
          changeId: staged.row.id,
          duplicate: staged.duplicate,
          message: "درخواست حذف ردیف ثبت شد و پس از تأیید حذف توسط تأییدکنندگان نهایی همهٔ مراحل و تأیید نهایی مرحلهٔ آخر اجرا خواهد شد.",
        });
      }

      const result = (await run()) ?? null;

      if (reqCtx && metaTrack) {
        const entityObj = kind === "pms-copy" ? result?.row : result;
        const entityId = entityObj?.id || b.id || b.nodeId || null;
        const pmsId = metaTrack.formKey === "pms"
          ? (entityId || b.pmsId || null)
          : (entityObj?.pms_id || beforeData?.pms_id || b.pmsId || null);
        const versionId = metaTrack.formKey === "version" ? (entityId || b.versionId || null) : (b.versionId || null);
        const parentId = entityObj?.parent_id ?? entityObj?.node_id ?? beforeData?.parent_id ?? beforeData?.node_id ?? b.parentId ?? b.nodeId ?? null;
        if (entityId) {
          await recordChange(db, {
            projectId,
            contractId: reqCtx.contractId,
            reportId: reqCtx.reportId,
            workflowId: reqCtx.workflowId,
            formKey: metaTrack.formKey,
            entityId,
            pmsId,
            versionId,
            parentId,
            action: metaTrack.action,
            stageSeq: reqCtx.stageSeq,
            stageName: reqCtx.stageName,
            stageColor: reqCtx.stageColor,
            beforeData,
            afterData: metaTrack.action === "delete" ? null : entityObj,
            userId: user.id,
          });
        }
      }

      return Response.json({ ok: true, row: result });
    });
  } catch (e) { return errorResponse(e); }
}
