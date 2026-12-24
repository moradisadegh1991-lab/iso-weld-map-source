export const runtime = "nodejs";
export const dynamic = "force-dynamic";

import { tileCatalog, cleanTiles } from "../../../lib/platform/tiles.mjs";
import { SECTIONS } from "../../../lib/platform/navigation.mjs";
import { assertContractAccess, contractAccess } from "../../../lib/db/repos/users.mjs";
import { authenticate, errorResponse } from "../../../lib/server/session.mjs";
import { withProject } from "../../../lib/db/scope.mjs";
import { can, ACTIONS } from "../../../lib/authz.mjs";
import * as forms from "../../../lib/db/repos/forms.mjs";
import * as rp from "../../../lib/db/repos/reports.mjs";
import * as wfs from "../../../lib/db/repos/workflows.mjs";
import * as swfs from "../../../lib/db/repos/shared-workflows.mjs";
import { inheritedWorkflowNodes } from "../../../lib/db/repos/structure-sharing.mjs";
import { contractMembers, listProjectUsers } from "../../../lib/db/repos/users.mjs";
import { logEvent } from "../../../lib/db/repos/log.mjs";
import { PERMISSIONS } from "../../../lib/reports/workflow.mjs";
import { FIELD_TYPES } from "../../../lib/reports/forms.mjs";
import { invalidatePermissionCache } from "../../../lib/permissions/effective.mjs";

/**
 * The workflow of each report type: its stages, their review groups and the
 * members of each with their rights. Set by whoever manages the project's
 * members — the same person who decides who is on the project decides who
 * signs what — and, for a handover form, by the section's supervision that
 * designs it (lib/db/repos/forms.mjs): they decide who signs their own forms.
 */
const forbidden = () => Object.assign(new Error("تنظیم گردش کار با مدیر پروژه است؛ نظارت کارفرمای هر بخش فقط فرم‌های تحویل بخش خود را تنظیم می‌کند."), { status: 403, code: "FORBIDDEN" });
const sharedLocked = () => Object.assign(new Error("گردش کار اشتراکی قفل است و قابل ویرایش نیست."), { status: 403, code: "FORBIDDEN" });

export async function GET(request) {
  try {
    const url = new URL(request.url);
    const projectId = url.searchParams.get("projectId");
    if (!projectId) return Response.json({ error: "projectId is required" }, { status: 400 });
    const { db, user, membership } = await authenticate(request, { projectId });
    if (!membership) return Response.json({ error: "not found" }, { status: 404 });
    const admin = can(membership, ACTIONS.MANAGE_MEMBERS);
    return await withProject(db, projectId, async () => {
      const contractId = url.searchParams.get("contractId");
      if (contractId) await assertContractAccess(db, { projectId, contractId, userId: user.id, role: membership.role });
      const users = (await listProjectUsers(db, { projectId }))
        .map((u) => ({ id: u.user_id, name: u.display_name || u.email, email: u.email, party: u.inspection_party, role: u.role, active: u.is_active }));
      const all = await rp.reportTypes(db, { projectId });
      const designable = await Promise.all(all.map(async (t) => admin || (t.form && forms.companyFormAllowed(membership,t.form_company_id) && forms.mayDesign(membership, t.section)
        && (!t.form_contract_id || await contractAccess(db, { projectId, contractId: t.form_contract_id, userId: user.id, role: membership.role })))));
      const types = all.filter((type, index) => designable[index] && (!contractId || !type.form_contract_id || type.form_contract_id === contractId));
      if (!admin && !types.length) throw forbidden();
      // the workflow tree: an admin sees it whole; a form's designer, the workflows their forms follow
      const mine = new Set(types.map((t) => t.workflow_id).filter(Boolean));
      const tree = (await wfs.workflowTree(db, { projectId, contractId })).filter((w) => {
        if (!admin) return mine.has(w.id);
        return !contractId || w.contractId === contractId || !w.forms.length || mine.has(w.id);
      });
      const workflows = await Promise.all(tree.map(async (w) => ({ ...w,
        stageList: await rp.workflowOf(db, { projectId, workflowId: w.id, contractId }), pages: await rp.pagesOf(db, { workflowId: w.id }) })));
      let inheritedWorkflows = admin && contractId
        ? await inheritedWorkflowNodes(db, { projectId, contractId }, async (tx, srcPid, wid) => {
            const { rows: [meta] } = await tx.query(
              `SELECT w.code, w.description, w.active, w.header_fields, w.subform_order, w.cover_enabled, k.contract_no
                 FROM workflow w LEFT JOIN contract k ON k.id = w.contract_id
                WHERE w.id = $1`, [wid]);
            const { rows: wForms } = await tx.query(
              `SELECT id, code, name, (SELECT count(*)::int FROM report r WHERE r.report_type_id = report_type.id) AS reports
                 FROM report_type WHERE workflow_id = $1 ORDER BY code`, [wid]);
            return {
              code: meta?.code || "",
              description: meta?.description || "",
              active: meta?.active !== false,
              headerFields: Array.isArray(meta?.header_fields) ? meta.header_fields : [],
              subformOrder: Array.isArray(meta?.subform_order) ? meta.subform_order : ["details", "stages", "pages", "headers"],
              coverEnabled: !!meta?.cover_enabled,
              sourceContractNo: meta?.contract_no || null,
              forms: wForms,
              stageList: await rp.workflowOf(tx, { projectId: srcPid, workflowId: wid }),
              pages: await rp.pagesOf(tx, { workflowId: wid }),
            };
          })
        : [];
      if (inheritedWorkflows.length) {
        inheritedWorkflows = await swfs.mergeSharedWorkflowAdditions(db, { projectId, contractId, items: inheritedWorkflows });
      }
      const reqByWorkflow = await wfs.workflowRequests(db, {
        projectId,
        workflowIds: [...workflows.map((w) => w.id), ...inheritedWorkflows.map((w) => w.workflowKey).filter(Boolean)],
        contractId,
      });
      const attachSummary = (w, reqKey) => {
        const tiles = new Set();
        const perms = new Set();
        let groupsCount = 0;
        let dutiesCount = 0;
        let membersCount = 0;
        for (const f of w.forms || []) {
          if (f.code === "CR") tiles.add("/contract-reports");
          else if (f.code === "DR") tiles.add("/daily-reports");
          else if (f.code) tiles.add(`/forms/${f.code}`);
        }
        for (const st of w.stageList || []) {
          for (const g of st.groups || []) {
            groupsCount += 1;
            for (const d of g.duties || []) {
              dutiesCount += 1;
              for (const p of d.permissions || []) perms.add(p);
              for (const t of d.tiles || []) tiles.add(t);
            }
            for (const m of g.members || []) {
              if (!(m.via || []).length || m.directLocal) membersCount += 1;
              for (const p of m.permissions || []) perms.add(p);
              for (const t of m.tiles || []) tiles.add(t);
            }
          }
        }
        w.requests = reqByWorkflow[reqKey] || [];
        w.relatedTiles = [...tiles];
        w.accessSummary = {
          permissions: [...perms],
          stages: (w.stageList || []).length,
          groups: groupsCount,
          duties: dutiesCount,
          directMembers: membersCount,
        };
      };
      for (const w of workflows) attachSummary(w, w.id);
      for (const w of inheritedWorkflows) attachSummary(w, w.workflowKey);
      const scope = url.searchParams.get("trees") ? await wfs.scopeTrees(db, { projectId }) : null;
      const contracts = admin ? (await db.query("SELECT id, contract_no, title FROM contract WHERE project_id = $1 ORDER BY contract_no", [projectId])).rows : [];
      const catalogForms = admin ? (await forms.formTypes(db, { projectId, published: true })).filter((form) => form.active) : [];
      const allAppointments = admin ? await contractMembers(db, { projectId }) : [];
      const appointments = contractId ? allAppointments.filter((a) => a.contract_id === contractId) : allAppointments;
      const allStakeholders = admin ? (await db.query("SELECT s.id,s.contract_id,s.company_id,s.role,c.name FROM contract_stakeholder s JOIN company c ON c.id=s.company_id WHERE s.project_id=$1 ORDER BY c.name,s.role", [projectId])).rows : [];
      const stakeholders = contractId ? allStakeholders.filter((s) => s.contract_id === contractId) : allStakeholders;
      return Response.json({ types, users, permissions: PERMISSIONS, workflows, inheritedWorkflows,
        duties: admin ? await wfs.duties(db, { projectId, contractId }) : (await wfs.duties(db, { projectId, contractId })).map((d) => ({ ...d, members: [], formRules: [], pmsScope: [], planningForms: {} })),
        tileCatalog: admin ? tileCatalog(SECTIONS, catalogForms) : [],
        catalogForms: catalogForms.map(({code, form_company_id, form_contract_id}) => ({code, form_company_id, form_contract_id})),
        appointments,
        stakeholders,
        roles: admin ? await wfs.roles(db, { projectId, contractId }) : [], contracts,
        sections: wfs.FORM_PARTS, fieldTypes: FIELD_TYPES, scope, may: { types: admin, tree: admin, duties: admin } });
    });
  } catch (e) { return errorResponse(e); }
}

const LABEL = {
  "rename-stage": (b) => `ویرایش نام مرحله به ${b.name}`, "rename-group": (b) => `ویرایش نام گروه به ${b.name}`,
  type: (b) => `نوع ${b.code}`, stage: (b) => `مرحلهٔ ${b.seq} «${b.name}»`, group: (b) => `گروه «${b.name}»`,
  template: () => "الگوی گزارش روزانه", approver: () => "تأییدکنندهٔ نهایی و جانشین مرحله", "stage-color": () => "رنگ تغییرات مرحله", member: () => "عضو گروه", "member-remove": () => "حذف عضو", "stage-remove": () => "حذف مرحله", "group-remove": () => "حذف گروه",
  duty: (b) => `وظیفهٔ «${b.name}»`, "duty-remove": () => "حذف وظیفه", "duty-members": () => "دارندگان وظیفه",
  workflow: (b) => `گردش کار «${b.name}»`, "workflow-remove": () => "حذف گره گردش کار", attach: () => "گردش کار فرم",
  page: (b) => `صفحهٔ ${b.pageNo} «${b.name}»`, "page-remove": () => "حذف صفحه",
  "group-duty": () => "وظیفه در گروه", "group-duty-remove": () => "برداشتن وظیفه از گروه",
  role: (b) => b.name ? `نقش «${b.name}»` : "جابه‌جایی نقش", "role-remove": () => "حذف نقش", "duty-member": () => "دارندهٔ وظیفه و دسترسی او", "duty-member-remove": () => "برداشتن دارندهٔ وظیفه",
  "stage-deadline": () => "مهلت مرحله",
  "stage-order": () => "ترتیب مراحل گردش کار",
  "workflow-headers": () => "فیلدهای سربرگ گردش کار",
  "workflow-subform-order": () => "ترتیب زیرفرم‌های گردش کار",
  "duty-sync-workflows": () => "اعمال تغییرات وظیفه به گردش کارهای متصل",
};
// what only the project's manager decides: the duties, the tree, and which workflow a form follows
const ADMIN_ONLY = ["type", "template", "duty", "duty-remove", "duty-members", "duty-member", "duty-member-remove", "duty-sync-workflows", "role", "role-remove", "workflow", "workflow-remove", "attach", "workflow-headers", "workflow-subform-order"];

export async function POST(request) {
  try {
    const body = await request.json().catch(() => ({}));
    const { projectId, kind } = body;
    if (!projectId) return Response.json({ error: "projectId is required" }, { status: 400 });
    const { db, user, membership } = await authenticate(request, { projectId });
    if (!membership) return Response.json({ error: "not found" }, { status: 404 });
    if (!LABEL[kind]) return Response.json({ error: `unknown kind: ${kind}` }, { status: 400 });
    const admin = can(membership, ACTIONS.MANAGE_MEMBERS);
    return await withProject(db, projectId, async () => {
      if (body.contractId) await assertContractAccess(db, { projectId, contractId: body.contractId, userId: user.id, role: membership.role });
      if (body.shared) {
        if (!admin) throw forbidden();
        const a = { ...body, projectId };
        if (["group-duty", "member"].includes(kind) && body.tiles !== undefined) {
          const found = cleanTiles(body.tiles, (await forms.formTypes(db, { projectId, published: true })).filter((form) => form.active));
          if (found.unknown.length) return Response.json({ error: "تایل ناشناخته است." }, { status: 400 });
          a.tiles = found.tiles;
        }
        const handler = {
          stage: () => swfs.saveSharedStage(db, { ...a, seq: Number(body.seq) }),
          "rename-stage": () => swfs.renameSharedNode(db, { projectId, kind: "stage", id: body.id, name: body.name }),
          "stage-remove": () => swfs.removeSharedStage(db, a),
          approver: () => swfs.setSharedStageApprover(db, a),
          "stage-color": () => swfs.setSharedStageColor(db, a),
          "stage-deadline": () => swfs.setSharedStageDeadline(db, a),
          group: () => swfs.saveSharedGroup(db, { ...a, seq: Number(body.seq) }),
          "rename-group": () => swfs.renameSharedNode(db, { projectId, kind: "group", id: body.id, name: body.name }),
          "group-remove": () => swfs.removeSharedGroup(db, a),
          "group-duty": () => swfs.setSharedGroupDuty(db, a),
          "group-duty-remove": () => swfs.removeSharedGroupDuty(db, a),
          member: () => swfs.setSharedGroupMember(db, a),
          "member-remove": () => swfs.removeSharedGroupMember(db, a),
        }[kind];
        if (!handler) throw sharedLocked();
        const row = await handler();
        await logEvent(db, { projectId, section: "reports", entityType: "report_setup", entityId: row?.id || null,
          label: `${LABEL[kind](body)} (اشتراکی)`, action: kind.endsWith("remove") ? "cancelled" : "updated",
          comment: ["member", "group-duty"].includes(kind) ? (body.permissions || []).map((p) => PERMISSIONS[p] || p).join("، ") || null
            : kind === "stage-deadline" ? (body.days ? `${body.days} روز: ${body.text}` : "بی‌مهلت") : null, userId: user.id });
        invalidatePermissionCache(projectId, body.contractId || null);
        return Response.json({ ok: true, row: row || null });
      }
      if (!admin) {
        // a form's designer: only a workflow every form of which is one of a section they design
        if (ADMIN_ONLY.includes(kind)) throw forbidden();
        const ts = await forms.typesOf(db, kind === "rename-stage" ? { projectId, stageId: body.id }
          : kind === "rename-group" ? { projectId, groupId: body.id } : { projectId, reportTypeId: body.reportTypeId || null, workflowId: body.workflowId || null,
          stageId: body.stageId || null, groupId: body.groupId || null, pageId: kind === "page-remove" ? body.id : null });
        if (!ts.length || !ts.every((t) => t.form && forms.companyFormAllowed(membership,t.form_company_id) && forms.mayDesign(membership, t.section))) throw forbidden();
        for (const t of ts) {
          if (t.form_contract_id && !await contractAccess(db, { projectId, contractId: t.form_contract_id, userId: user.id, role: membership.role })) throw forbidden();
        }
      }
      if (body.contractId && ["workflow", "workflow-remove", "workflow-headers", "workflow-subform-order", "stage", "stage-remove", "stage-order", "rename-stage", "approver", "stage-color", "stage-deadline", "group", "group-remove", "rename-group", "group-duty", "group-duty-remove", "member", "member-remove", "page", "page-remove"].includes(kind)) {
        await wfs.assertWorkflowEditable(db, {
          projectId,
          contractId: body.contractId,
          workflowId: kind === "workflow-remove" ? body.id : (body.workflowId || (kind === "workflow" ? body.id : null)),
          stageId: kind === "rename-stage" ? body.id : (body.stageId || null),
          groupId: kind === "rename-group" ? body.id : (body.groupId || null),
          pageId: kind === "page-remove" ? body.id : (kind === "page" ? body.id : null),
        });
      }
      const a = { ...body, projectId };
      if (["duty", "group-duty", "member"].includes(kind) && body.tiles !== undefined) {
        const found = cleanTiles(body.tiles, (await forms.formTypes(db, { projectId, published: true })).filter((form) => form.active));
        if (found.unknown.length) return Response.json({ error: "تایل ناشناخته است." }, { status: 400 });
        a.tiles = found.tiles;
      }
      const row = await {
        type: () => rp.upsertReportType(db, a),
        template: async () => (await rp.applyDailyTemplate(db, a)).type,
        "rename-stage": () => rp.renameWorkflowNode(db, { projectId, kind: "stage", id: body.id, name: body.name }),
        "rename-group": () => rp.renameWorkflowNode(db, { projectId, kind: "group", id: body.id, name: body.name }),
        stage: () => rp.upsertStage(db, { ...a, seq: Number(body.seq) }),
        group: () => rp.upsertGroup(db, { ...a, seq: Number(body.seq) }),
        member: () => rp.setGroupMember(db, a),
        "member-remove": () => rp.removeGroupMember(db, a),
        "stage-remove": () => rp.removeStage(db, a),
        "group-remove": () => rp.removeGroup(db, a),
        approver: () => rp.setStageApprover(db, a),
        "stage-color": () => rp.setStageColor(db, a),
        duty: () => wfs.saveDuty(db, a),
        "duty-remove": () => wfs.removeDuty(db, a),
        "duty-members": () => wfs.setDutyMembers(db, a).then(() => null),
        "duty-sync-workflows": () => wfs.syncDutyDeltaToWorkflows(db, { projectId, dutyId: body.dutyId, delta: body.delta || {} }),
        workflow: () => wfs.saveWorkflow(db, a),
        "workflow-remove": () => wfs.removeWorkflow(db, a),
        "workflow-headers": () => wfs.saveWorkflowHeaders(db, a),
        "workflow-subform-order": () => wfs.saveWorkflowSubformOrder(db, a),
        attach: () => wfs.attachWorkflow(db, a),
        page: () => wfs.savePage(db, a),
        "page-remove": () => wfs.removePage(db, a),
        "group-duty": () => wfs.setGroupDuty(db, a),
        "group-duty-remove": () => wfs.removeGroupDuty(db, a),
        role: () => wfs.saveRole(db, a),
        "role-remove": () => wfs.removeRole(db, a),
        "duty-member": () => wfs.setDutyMember(db, a).then(() => null),
        "duty-member-remove": () => wfs.removeDutyMember(db, a).then(() => null),
        "stage-deadline": () => rp.setStageDeadline(db, a),
        "stage-order": () => rp.reorderStages(db, a),
      }[kind]();
      // who changed who may sign what is itself on the record
      await logEvent(db, { projectId, section: "reports", entityType: "report_setup", entityId: row?.id || null,
        label: LABEL[kind](body), action: kind.endsWith("remove") ? "cancelled" : "updated",
        comment: ["member", "group-duty", "duty", "duty-member"].includes(kind) ? [(body.permissions || []).map((p) => PERMISSIONS[p] || p).join("، "),
          kind === "duty-member" && body.temporary ? `موقت ${body.startsOn} تا ${body.endsOn}` : ""].filter(Boolean).join(" · ") || null
          : kind === "stage-deadline" ? (body.days ? `${body.days} روز: ${body.text}` : "بی‌مهلت") : null, userId: user.id });
      invalidatePermissionCache(projectId, body.contractId || null);
      return Response.json({ ok: true, row: row || null });
    });
  } catch (e) { return errorResponse(e); }
}
