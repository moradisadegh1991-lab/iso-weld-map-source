export const runtime = "nodejs";
export const dynamic = "force-dynamic";

import { authenticate, errorResponse } from "../../../../lib/server/session.mjs";
import { withProject } from "../../../../lib/db/scope.mjs";
import { assertCan, ACTIONS } from "../../../../lib/authz.mjs";
import * as plan from "../../../../lib/db/repos/planning.mjs";
import { transferRights, assertImport, pmsScopeOf, assertPmsTargets } from "../../../../lib/db/repos/duty-pms-scope.mjs";
import { assertContractAccess } from "../../../../lib/db/repos/users.mjs";
import { assertRequestWriteAccess, recordChange, stageDeferredDelete } from "../../../../lib/db/repos/request-changes.mjs";

/**
 * A version's planning rows (lib/db/repos/planning.mjs), reached through the
 * caller's access to the version's contract: reading with any access,
 * changing with «ثبت و ویرایش» or more.
 *
 *   GET ?projectId&versionId          the version's planning rows
 *   GET ?projectId&versionId&activityId   the preview's sub-forms for that activity: requirements, comments, status with holds
 *   POST {kind: plan-add | plan-edit | plan-remove | plan-copy | req | req-remove | req-type | req-type-remove | comment | comment-remove}
 *   POST multipart {kind: plan-import, versionId, file}   a planning sheet into the version
 */
const notFound = () => Object.assign(new Error("not found"), { status: 404 });
const VERSION = "SELECT p.contract_id FROM eps_version v JOIN eps_pms p ON p.id = v.pms_id WHERE v.id = $1 AND v.project_id = $2";
const ROW = "SELECT p.contract_id FROM activity_plan x JOIN eps_version v ON v.id = x.version_id JOIN eps_pms p ON p.id = v.pms_id WHERE x.id = $1 AND x.project_id = $2";
const REQ = "SELECT p.contract_id FROM activity_requirement q JOIN eps_version v ON v.id = q.version_id JOIN eps_pms p ON p.id = v.pms_id WHERE q.id = $1 AND q.project_id = $2";
const COMMENT = REQ.replace("activity_requirement q", "activity_comment q");
const TYPE = "SELECT contract_id FROM requirement_type WHERE id = $1 AND project_id = $2";
const MAX = 20 * 1024 * 1024;

async function contractOf(db, projectId, b) {
  const q = async (sql, id) => (id ? (await db.query(sql, [id, projectId])).rows[0]?.contract_id ?? null : null);
  switch (b.kind) {
    case "plan-add": case "plan-import": return q(VERSION, b.versionId);
    // a row named by id must be of the version named, when both are given (the repository checks the activity is planned in it)
    case "req": case "comment": return b.id ? q(b.kind === "req" ? REQ : COMMENT, b.id) : q(VERSION, b.versionId);
    case "req-remove": return q(REQ, b.id);
    case "comment-remove": return q(COMMENT, b.id);
    case "req-type": return b.id ? q(TYPE, b.id) : b.contractId || null;
    case "req-type-remove": return q(TYPE, b.id);
    case "plan-identifiers": case "plan-edit": return q(ROW, b.id);
    case "plan-remove": {
      // every row named must be of one contract
      const ids = Array.isArray(b.ids) ? b.ids : [];
      const { rows } = await db.query(
        "SELECT DISTINCT p.contract_id FROM activity_plan x JOIN eps_version v ON v.id = x.version_id JOIN eps_pms p ON p.id = v.pms_id WHERE x.id = ANY($1) AND x.project_id = $2", [ids, projectId]);
      return rows.length === 1 ? rows[0].contract_id : null;
    }
    case "plan-copy": {
      const a = await q(VERSION, b.fromVersionId), c = await q(VERSION, b.toVersionId);
      return a && a === c ? a : null;
    }
    default: return null;
  }
}

function writeTargets(b) {
  switch (b.kind) {
    case "plan-add": return [["version", b.versionId], ...(Array.isArray(b.activityIds) ? b.activityIds : []).map((id) => ["activity", id])];
    case "plan-import": return [["version", b.versionId]];
    case "plan-identifiers": return [["plan", b.id], ...(b.targetActivityId ? [["activity", b.targetActivityId]] : [])];
    case "plan-edit": return [["plan", b.id]];
    case "plan-remove": return (Array.isArray(b.ids) ? b.ids : []).map((id) => ["plan", id]);
    case "plan-copy": return [["version", b.fromVersionId], ["version", b.toVersionId]];
    case "req": return [["requirement", b.id], ["version", b.versionId], ["activity", b.activityId], ["activity", b.predActivityId]];
    case "comment": return [["comment", b.id], ["version", b.versionId], ["activity", b.activityId]];
    case "req-remove": return [["requirement", b.id]];
    case "comment-remove": return [["comment", b.id]];
    default: return [];
  }
}

export async function GET(request) {
  try {
    const url = new URL(request.url);
    const projectId = url.searchParams.get("projectId"), versionId = url.searchParams.get("versionId");
    if (!projectId || !versionId) return Response.json({ error: "projectId and versionId are required" }, { status: 400 });
    const { db, user, membership } = await authenticate(request, { projectId });
    if (!membership) return Response.json({ error: "not found" }, { status: 404 });
    assertCan(membership, ACTIONS.VIEW_PROJECT);
    return await withProject(db, projectId, async () => {
      const contractId = await contractOf(db, projectId, { kind: "plan-add", versionId });
      if (!contractId) throw notFound();
      const access = await assertContractAccess(db, { projectId, contractId, userId: user.id, role: membership.role });
      const activityId = url.searchParams.get("activityId");
      const scope = await pmsScopeOf(db, { projectId, userId: user.id, form: "planning" });
      const targets = await assertPmsTargets(db, projectId, scope, [["version", versionId], ["activity", activityId]]);
      if (activityId && url.searchParams.get("view") === "history") return Response.json(await plan.activityPlanningHistory(db, { projectId, versionId, activityId }));
      const may = { ...(await transferRights(db, { projectId, userId: user.id, contractId, form: "planning", role: membership.role })), edit: access !== "view", contractWide: !scope && access !== "view",
        fullPms: !scope || [...targets].every((id) => scope.whole.has(id)) };
      if (activityId) return Response.json({ ...(await plan.previewDetail(db, { projectId, versionId, activityId, dutyScope: scope })), may });
      return Response.json({ ...(await plan.planRows(db, { projectId, versionId, dutyScope: scope })), may });
    });
  } catch (e) { return errorResponse(e); }
}

export async function POST(request) {
  try {
    let b, file = null;
    if ((request.headers.get("content-type") || "").startsWith("multipart/form-data")) {
      const form = await request.formData();
      b = Object.fromEntries([...form.entries()].filter(([, v]) => typeof v === "string"));
      const f = form.get("file");
      if (f && typeof f === "object" && f.size) {
        if (f.size > MAX) return Response.json({ error: "فایل بزرگ‌تر از ۲۰ مگابایت است." }, { status: 400 });
        file = Buffer.from(await f.arrayBuffer());
      }
    } else b = await request.json().catch(() => ({}));
    const { projectId, kind } = b;
    if (!projectId) return Response.json({ error: "projectId is required" }, { status: 400 });
    const { db, user, membership } = await authenticate(request, { projectId });
    if (!membership) return Response.json({ error: "not found" }, { status: 404 });
    assertCan(membership, ACTIONS.VIEW_PROJECT);
    return await withProject(db, projectId, async () => {
      const contractId = await contractOf(db, projectId, b);
      if (!contractId) throw notFound();
      await assertContractAccess(db, { projectId, contractId, userId: user.id, role: membership.role, need: "edit" });
      const a = { ...b, projectId, contractId, userId: user.id };
      await assertPmsTargets(db, projectId, await pmsScopeOf(db, { ...a, form: "planning" }), writeTargets(b), { whole: kind === "plan-import" || kind === "plan-copy" });
      if (kind === "plan-import") await assertImport(db, { ...a, form: "planning", role: membership.role });
      const run = {
        "plan-add": () => plan.addToPlan(db, a),
        "plan-identifiers": () => plan.changePlanIdentifiers(db, a),
        "plan-edit": () => plan.savePlanRow(db, a),
        "plan-remove": () => plan.removePlanRows(db, { ...a, ids: Array.isArray(b.ids) ? b.ids : (b.id ? [b.id] : []) }),
        "plan-copy": () => plan.copyPlan(db, { ...a, replace: b.replace === true || b.replace === "true" }),
        req: () => plan.saveRequirement(db, a),
        "req-remove": () => plan.removeRequirement(db, a),
        "req-type": () => plan.saveRequirementType(db, a),
        "req-type-remove": () => plan.removeRequirementType(db, a),
        comment: () => plan.saveComment(db, a),
        "comment-remove": () => plan.removeComment(db, a),
        "plan-import": () => {
          if (!file) throw Object.assign(new Error("فایل اکسل را انتخاب کنید."), { status: 400 });
          return plan.importPlanSheet(db, { ...a, content: file });
        },
      }[kind];
      if (!run) return Response.json({ error: `unknown kind: ${kind}` }, { status: 400 });

      const wantsRequest = !!(b.reportId || b.requireRequest === true || b.requireRequest === "true");
      let reqCtx = null;
      let beforeRows = [];
      if (wantsRequest) {
        const action = ["plan-remove", "req-remove", "comment-remove"].includes(kind) ? "delete"
          : ["plan-add", "plan-copy", "plan-import"].includes(kind) ? "create" : "update";
        const planIds = Array.isArray(b.ids) ? b.ids : (b.id ? [b.id] : []);
        const targetEntityId = b.activityId || (Array.isArray(b.activityIds) && b.activityIds.length === 1 ? b.activityIds[0] : null);
        reqCtx = await assertRequestWriteAccess(db, {
          projectId,
          contractId,
          userId: user.id,
          reportId: b.reportId || null,
          formKey: "planning",
          action,
          entityId: targetEntityId,
        });
        if (kind === "plan-edit" && b.id) {
          beforeRows = (await db.query("SELECT * FROM activity_plan WHERE id = $1 AND project_id = $2", [b.id, projectId])).rows;
        } else if (kind === "plan-remove" && planIds.length) {
          beforeRows = (await db.query("SELECT * FROM activity_plan WHERE id = ANY($1::uuid[]) AND project_id = $2", [planIds, projectId])).rows;
        } else if (kind === "plan-identifiers" && b.id) {
          beforeRows = (await db.query("SELECT * FROM activity_plan WHERE id = $1 AND project_id = $2", [b.id, projectId])).rows;
        } else if (kind === "req-remove" && b.id) {
          beforeRows = (await db.query("SELECT * FROM activity_requirement WHERE id = $1 AND project_id = $2", [b.id, projectId])).rows;
        } else if (kind === "comment-remove" && b.id) {
          beforeRows = (await db.query("SELECT * FROM activity_comment WHERE id = $1 AND project_id = $2", [b.id, projectId])).rows;
        }
      }

      if (reqCtx && ["plan-remove", "req-remove", "comment-remove"].includes(kind)) {
        const stagedIds = [];
        for (const old of beforeRows) {
          const aid = old.activity_id || b.activityId || old.id;
          const nodeRow = aid ? (await db.query("SELECT node_id, code, name FROM wbs_activity WHERE id = $1", [aid])).rows[0] : null;
          const staged = await stageDeferredDelete(db, {
            projectId,
            contractId: reqCtx.contractId,
            reportId: reqCtx.reportId,
            workflowId: reqCtx.workflowId,
            formKey: "planning",
            entityId: aid,
            versionId: old.version_id || b.versionId || null,
            parentId: nodeRow?.node_id || null,
            stageSeq: reqCtx.stageSeq,
            stageName: reqCtx.stageName,
            stageColor: reqCtx.stageColor,
            beforeData: { ...old, code: nodeRow?.code || old.code, name: nodeRow?.name || old.title || old.body },
            deletePayload: kind === "plan-remove"
              ? { route: "planning", kind: "plan-remove", ids: [old.id] }
              : { route: "planning", kind, id: old.id },
            userId: user.id,
          });
          stagedIds.push(staged.row.id);
        }
        return Response.json({
          ok: true,
          deferredDelete: true,
          changeIds: stagedIds,
          message: "درخواست حذف ردیف ثبت شد و پس از تأیید حذف توسط تأییدکنندگان نهایی همهٔ مراحل و تأیید نهایی مرحلهٔ آخر اجرا خواهد شد.",
        });
      }

      const result = (await run()) ?? null;

      if (reqCtx) {
        const logPlan = async (actId, verId, actKind, beforeObj, afterObj) => {
          if (!actId) return;
          const nodeRow = (await db.query("SELECT node_id FROM wbs_activity WHERE id = $1", [actId])).rows[0];
          await recordChange(db, {
            projectId,
            contractId: reqCtx.contractId,
            reportId: reqCtx.reportId,
            workflowId: reqCtx.workflowId,
            formKey: "planning",
            entityId: actId,
            versionId: verId || b.versionId || null,
            parentId: nodeRow?.node_id || null,
            action: actKind,
            stageSeq: reqCtx.stageSeq,
            stageName: reqCtx.stageName,
            stageColor: reqCtx.stageColor,
            beforeData: beforeObj || null,
            afterData: afterObj || null,
            userId: user.id,
          });
        };
        if (kind === "plan-add" && Array.isArray(b.activityIds)) {
          const skipSet = new Set(result?.skipped || []);
          for (const aid of b.activityIds) {
            const pRow = (await db.query("SELECT * FROM activity_plan WHERE version_id = $1 AND activity_id = $2", [b.versionId, aid])).rows[0];
            if (pRow && !skipSet.has(aid)) await logPlan(aid, b.versionId, "create", null, pRow);
          }
        } else if ((kind === "plan-edit" || kind === "plan-identifiers") && (result?.activity_id || beforeRows[0]?.activity_id)) {
          const aid = result?.activity_id || beforeRows[0]?.activity_id;
          await logPlan(aid, result?.version_id || b.versionId, "update", beforeRows[0] || null, result);
        } else if (kind === "plan-remove") {
          for (const old of beforeRows) await logPlan(old.activity_id, old.version_id, "delete", old, null);
        } else if (kind === "plan-copy" && b.toVersionId) {
          const { rows: copied } = await db.query("SELECT * FROM activity_plan WHERE version_id = $1 AND project_id = $2", [b.toVersionId, projectId]);
          for (const pRow of copied) await logPlan(pRow.activity_id, b.toVersionId, "create", null, pRow);
        } else if ((kind === "req" || kind === "comment") && b.activityId) {
          await logPlan(b.activityId, b.versionId, b.id ? "update" : "create", null, result);
        }
      }

      return Response.json({ ok: true, row: result });
    });
  } catch (e) { return errorResponse(e); }
}
