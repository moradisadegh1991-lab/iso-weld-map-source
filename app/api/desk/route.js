export const runtime = "nodejs";
export const dynamic = "force-dynamic";

import { authenticate, errorResponse } from "../../../lib/server/session.mjs";
import { withProject } from "../../../lib/db/scope.mjs";
import { assertCan, ACTIONS } from "../../../lib/authz.mjs";
import { CONTRACT_MANAGER_ROLES, contractAccess, visibleContracts } from "../../../lib/db/repos/users.mjs";
import { companyFormAllowed } from "../../../lib/db/repos/forms.mjs";
import { formAllowed } from "../../../lib/platform/tiles.mjs";
import * as reports from "../../../lib/db/repos/reports.mjs";
import * as wf from "../../../lib/reports/workflow.mjs";
import { groupsOf } from "../../../lib/reports/workflow.mjs";
import { deskOf, assigneesOf, buildAccessibleForms } from "../../../lib/db/repos/desk.mjs";
import { notificationsOf } from "../../../lib/db/repos/notifications.mjs";
import { requestFormChanges, decidePendingDelete } from "../../../lib/db/repos/request-changes.mjs";
import { nextNumber } from "../../../lib/db/repos/numbering.mjs";
import { evaluateConditionalRules } from "../../../lib/forms/conditional-engine.mjs";
import { getStore } from "../../../lib/storage/index.mjs";
import { sniffImage } from "../../../lib/quality/photo.mjs";
import { logEvent } from "../../../lib/db/repos/log.mjs";

const bad = (m) => Object.assign(new Error(m), { status: 400, code: "INVALID_INPUT" });
const forbidden = (m) => Object.assign(new Error(m), { status: 403, code: "FORBIDDEN" });
const notFound = () => Object.assign(new Error("not found"), { status: 404 });

const MAX_FILE_BYTES = 20 * 1024 * 1024;
const MAX_PHOTO_BYTES = 8 * 1024 * 1024;
const EXT = { "image/jpeg": ".jpg", "image/png": ".png", "image/webp": ".webp" };
const ensureFileExt = (displayName, origName, contentType) => {
  const clean = String(displayName || "").trim();
  const base = clean || String(origName || "").trim() || "پیوست";
  if (/\.[A-Za-z0-9]{1,8}$/.test(base)) return base;
  const origExt = String(origName || "").match(/\.[A-Za-z0-9]{1,8}$/)?.[0] || EXT[contentType] || "";
  return origExt ? `${base}${origExt}` : base;
};

/**
 * The signed-in member's desk (lib/db/repos/desk.mjs): their active and
 * archived requests, actionable workflows for creating/editing/deleting
 * workflow requests, and full horizontal-subform details.
 */
export async function GET(request) {
  try {
    const params = new URL(request.url).searchParams;
    const projectId = params.get("projectId");
    if (!projectId) return Response.json({ error: "projectId is required" }, { status: 400 });
    const { db, user, membership } = await authenticate(request, { projectId });
    if (!membership) return Response.json({ error: "not found" }, { status: 404 });
    assertCan(membership, ACTIONS.VIEW_PROJECT);

    const fileId = params.get("file");
    if (fileId) {
      if (!/^[0-9a-f-]{36}$/i.test(fileId)) return Response.json({ error: "not found" }, { status: 404 });
      const fileRes = await withProject(db, projectId, async () => {
        const { rows: [f] } = await db.query("SELECT * FROM report_file WHERE id = $1 AND project_id = $2", [fileId, projectId]);
        if (!f) throw notFound();
        const context = { projectId, userId: user.id, role: membership.role, membership };
        await allowedRequest(db, context, f.report_id);
        const store = await getStore();
        return { bytes: await store.get(f.storage_uri), contentType: f.content_type, name: f.name };
      });
      const image = /^image\//.test(fileRes.contentType);
      return new Response(fileRes.bytes, {
        headers: {
          "Content-Type": image ? fileRes.contentType : "application/octet-stream",
          "Content-Length": String(fileRes.bytes.length),
          "Cache-Control": "private, no-store",
          "X-Content-Type-Options": "nosniff",
          "Content-Security-Policy": "default-src 'none'; sandbox",
          "Content-Disposition": `${image ? "inline" : "attachment"}; filename*=UTF-8''${encodeURIComponent(fileRes.name)}`,
        },
      });
    }

    return await withProject(db, projectId, async () => {
      const context = { projectId, userId: user.id, role: membership.role, membership };
      const reportId = params.get("id");
      if (reportId) {
        const contractId = await allowedRequest(db, context, reportId);
        const state = await reports.snapshotOf(db, { projectId, reportId });
        const view = await reports.reportViewFromSnapshot(db, state, user.id);
        const stage = state.snapshot.stageSeq;
        const seen = new Set(groupsOf(state.snapshot.stages, user.id, stage).map((group) => group.groupId));
        const snapStageBySeq = new Map(state.snapshot.stages.map((st) => [st.seq, st]));
        const currentStageObj = snapStageBySeq.get(stage) || null;
        const currentAssignees = state.report.status === "open" ? assigneesOf(currentStageObj) : [];
        const remainingStages = state.report.status === "open"
          ? state.snapshot.stages.filter((st) => st.seq > stage).map((st) => ({
            stageSeq: st.seq,
            stageName: st.name,
            assignees: assigneesOf(st),
          }))
          : [];
        const candidates = await recipientOptions(db, context, contractId);

        const { rows: [wfMeta] } = await db.query(
          `SELECT w.id, w.code, w.name, w.header_fields, w.subforms, w.cover_enabled, t.code AS type_code, t.name AS type_name, t.form AS type_form
             FROM report r JOIN report_type t ON t.id = r.report_type_id
             LEFT JOIN workflow w ON w.id = t.workflow_id
            WHERE r.id = $1 AND r.project_id = $2`,
          [reportId, projectId]);

        const { rows: customFormTypes } = await db.query(
          "SELECT code, name FROM report_type WHERE project_id = $1 AND active AND form IS NOT NULL",
          [projectId]);

        const { rows: files } = await db.query(
          `SELECT f.id, f.kind, f.name, f.caption, f.tags, f.content_type, f.byte_size, f.stage_seq, f.uploaded_at, f.removed_at,
                  COALESCE(u.display_name, u.email) AS uploaded_name
             FROM report_file f LEFT JOIN app_user u ON u.id = f.uploaded_by
            WHERE f.report_id = $1 AND f.project_id = $2 AND f.removed_at IS NULL
            ORDER BY f.uploaded_at DESC`,
          [reportId, projectId]);

        const { rows: notes } = await db.query(
          `SELECT n.id, n.stage_seq, n.body, n.created_at, COALESCE(u.display_name, u.email) AS created_name
             FROM request_note n LEFT JOIN app_user u ON u.id = n.created_by
            WHERE n.report_id = $1 AND n.project_id = $2
            ORDER BY n.created_at DESC`,
          [reportId, projectId]);

        const formChanges = await requestFormChanges(db, { projectId, reportId, userId: user.id, snapshot: state.snapshot });
        const deleteHistory = Object.values(formChanges).flatMap((f) =>
          (f.items || []).filter((it) => it.action === "delete").map((it) => ({ ...it, formLabel: f.label, formKey: f.formKey }))
        );
        const rawHeader = state.content?.header;
        const headerValues = rawHeader && typeof rawHeader === "object"
          ? (rawHeader.base && typeof rawHeader.base === "object" ? rawHeader.base : rawHeader)
          : {};

        const tileSet = new Set();
        const pFormKeys = new Set();
        let hasExplicitTiles = false;
        for (const st of state.snapshot.stages || []) {
          for (const g of st.groups || []) {
            for (const m of g.members || []) {
              if (m.userId !== user.id) continue;
              for (const gr of m.grants || [m]) {
                if ((gr.tiles || []).length || Object.keys(gr.planningForms || {}).length) hasExplicitTiles = true;
                for (const t of gr.tiles || []) tileSet.add(t);
                for (const k of Object.keys(gr.planningForms || {})) pFormKeys.add(k);
              }
            }
          }
        }
        const accessibleForms = buildAccessibleForms({
          tileSet,
          pFormKeys,
          hasExplicitTiles,
          formChanges,
          customFormTypes,
          reportTypeCode: wfMeta?.type_code || null,
        });
        const wfSubforms = Array.isArray(wfMeta?.subforms) ? wfMeta.subforms : [];
        const formSubforms = Array.isArray(wfMeta?.type_form?.subforms) ? wfMeta.type_form.subforms : [];
        const subforms = [...wfSubforms, ...formSubforms.filter((fs) => !wfSubforms.some((ws) => ws.key === fs.key))];
        const subformValues = state.content?.subforms && typeof state.content.subforms === "object" ? state.content.subforms : {};

        return Response.json({
          stage,
          stageName: view.report.stage_name,
          status: state.report.status,
          versionNo: view.versionNo,
          editable: view.may.edit,
          deletable: view.may.cancel,
          may: view.may,
          decisions: view.decisions,
          versions: view.versions,
          currentAssignees,
          remainingStages,
          stages: view.signatureBoxes.map((step) => ({
            ...step,
            assignees: assigneesOf(snapStageBySeq.get(step.stageSeq)),
            current: state.report.status === "open" && step.stageSeq === stage,
            remaining: state.report.status === "open" && step.stageSeq > stage,
            completed: state.report.status === "approved" || step.stageSeq < stage,
            groups: step.groups.map((group) => ({ ...group, here: step.stageSeq === stage && seen.has(group.groupId) })),
          })),
          users: candidates,
          report: {
            id: state.report.id,
            reportNo: state.report.report_no,
            reportDate: String(state.report.report_date).slice(0, 10),
            title: state.report.title,
            status: state.report.status,
            stageSeq: stage,
            stageName: view.report.stage_name,
            workflowId: wfMeta?.id || null,
            workflowCode: wfMeta?.code || null,
            workflowName: wfMeta?.name || null,
            typeCode: wfMeta?.type_code || null,
            typeName: wfMeta?.type_name || null,
            contractId,
          },
          headerFields: Array.isArray(wfMeta?.header_fields) ? wfMeta.header_fields : [],
          headerValues,
          subforms,
          subformValues,
          coverEnabled: !!wfMeta?.cover_enabled,
          files,
          notes,
          accessibleForms,
          formChanges,
          deleteHistory,
          isCurrentStageApprover: state.report.status === "open" && wf.isStageFinalApprover(state.snapshot, stage, user.id),
          signatureBoxes: view.signatureBoxes,
          workflowView: {
            stages: (state.snapshot.stages || []).map((st) => ({
              seq: st.seq,
              name: st.name,
              current: state.report.status === "open" && st.seq === stage,
              approved: state.report.status === "approved" || st.seq < stage,
              approverName: null,
              deputyName: null,
            })),
            signatureBoxes: view.signatureBoxes,
            may: view.may,
            versions: view.versions,
            decisions: view.decisions,
            record: view.record || null,
          },
        });
      }
      const contracts = await visibleContracts(db, context);
      const contractId = contracts.find((contract) => contract.id === params.get("contractId"))?.id || null;
      const desk = await deskOf(db, {
        ...context,
        contractId,
        contractIds: contracts.map((contract) => contract.id),
        allowType: (type) => !type.form || (companyFormAllowed(membership, type.form_company_id) && formAllowed(membership, type.code)),
      });
      const n = await notificationsOf(db, { projectId, userId: user.id });
      const recoverable = await reports.listRecoverableRequests(db, { projectId });
      return Response.json({ ...desk, recoverable, notifications: { unread: n.unread, awaitingReply: n.awaitingReply } });
    });
  } catch (e) { return errorResponse(e); }
}

async function allowedRequest(db, context, id) {
  const { projectId, userId, membership } = context;
  const { rows: [row] } = await db.query(
    `SELECT r.created_by, COALESCE(r.contract_id, t.form_contract_id) AS contract_id, t.id AS report_type_id, t.form_company_id, t.code, t.form IS NOT NULL AS designed
       FROM report r JOIN report_type t ON t.id = r.report_type_id WHERE r.project_id = $1 AND r.id = $2`, [projectId, id]);
  if (!row) throw notFound();
  if (row.contract_id && !(await contractAccess(db, { ...context, contractId: row.contract_id }))) {
    throw notFound();
  }
  if (!companyFormAllowed(membership, row.form_company_id)) throw notFound();
  if (row.designed && !formAllowed(membership, row.code) && row.created_by !== userId) {
    const stages = await reports.workflowOf(db, { projectId, reportTypeId: row.report_type_id, contractId: row.contract_id || null });
    if (!wf.canView(stages, userId)) throw notFound();
  }
  return row.contract_id;
}

async function recipientOptions(db, { projectId, userId }, contractId) {
  return (await db.query(
    `SELECT u.id, COALESCE(u.display_name, u.email) AS name FROM project_member m JOIN app_user u ON u.id = m.user_id
      WHERE m.project_id = $1 AND u.is_active AND u.id <> $2
        AND ($3::uuid IS NULL OR u.is_developer OR m.role::text = ANY($4::text[]) OR EXISTS (
          SELECT 1 FROM contract_member c WHERE c.contract_id = $3 AND c.user_id = m.user_id AND c.status = 'active' AND appointment_active(c.id)))
      ORDER BY name`, [projectId, userId, contractId, CONTRACT_MANAGER_ROLES])).rows;
}

async function ensureTypeForWorkflow(db, { projectId, workflowId }) {
  const { rows: [existing] } = await db.query(
    "SELECT * FROM report_type WHERE project_id = $1 AND workflow_id = $2 AND active ORDER BY code LIMIT 1",
    [projectId, workflowId]);
  if (existing) return existing;

  const { rows: [w] } = await db.query("SELECT id, code, name, contract_id FROM workflow WHERE id = $1 AND project_id = $2", [workflowId, projectId]);
  if (!w) throw notFound();

  const codeBase = `WF-${String(w.code || w.id.slice(0, 8)).toUpperCase().replace(/[^A-Z0-9_-]/g, "")}`.slice(0, 20);
  let code = codeBase;
  let k = 1;
  while ((await db.query("SELECT 1 FROM report_type WHERE project_id = $1 AND code = $2", [projectId, code])).rows.length) {
    code = `${codeBase.slice(0, 16)}-${++k}`;
  }
  const { rows: [created] } = await db.query(
    `INSERT INTO report_type (project_id, code, name, description, workflow_id, active, form_contract_id)
     VALUES ($1,$2,$3,$4,$5,true,$6) RETURNING *`,
    [projectId, code, w.name, `نوع گزارش گردش کار ${w.name}`, w.id, w.contract_id || null]);
  return created;
}

function validateHeader(headerFields = [], input = {}) {
  const out = {};
  for (const f of headerFields || []) {
    if (f.type === "conditional") continue; // computed below after all base values are populated
    const raw = input?.[f.key];
    if (f.type === "attachment") {
      const arr = Array.isArray(raw) ? raw.filter((x) => x && (x.fileId || x.id || x.name)) : [];
      if (f.required && !arr.length) throw bad(`فیلد سربرگ «${f.label}» دست‌کم یک پیوست لازم دارد.`);
      out[f.key] = arr;
      continue;
    }
    const empty = raw === undefined || raw === null || String(raw).trim() === "";
    if (empty || (f.type === "check" && raw === false)) {
      if (f.required && f.type !== "check" && !f.autoNumberCode) throw bad(`فیلد سربرگ «${f.label}» الزامی است.`);
      out[f.key] = f.type === "check" ? false : null;
      continue;
    }
    if (f.type === "number" || f.type === "decimal") {
      const n = Number(String(raw).replace(/[٬,]/g, ""));
      if (!Number.isFinite(n)) throw bad(`فیلد «${f.label}» باید عدد باشد.`);
      out[f.key] = f.type === "decimal" ? Number(n.toFixed(f.decimals || 4)) : n;
    } else if (f.type === "check") {
      out[f.key] = raw === true || raw === "true" || raw === 1 || raw === "1";
    } else {
      out[f.key] = String(raw).trim();
    }
  }
  for (const f of headerFields || []) {
    if (f.type === "conditional") {
      out[f.key] = evaluateConditionalRules(f.conditionalRules || [], { fields: out, ...out });
    }
  }
  return out;
}

export async function POST(request) {
  try {
    if ((request.headers.get("content-type") || "").startsWith("multipart/form-data")) {
      const form = await request.formData();
      const projectId = form.get("projectId");
      const reportId = form.get("reportId");
      const kind = String(form.get("kind") || "file");
      const f = form.get("file");
      if (!projectId || !reportId || !f || typeof f !== "object" || !f.size) {
        return Response.json({ error: "فایل انتخاب نشده است." }, { status: 400 });
      }
      if (!["photo", "file", "cover"].includes(kind)) {
        return Response.json({ error: "نوع پیوست نامعتبر است." }, { status: 400 });
      }
      const bytes = Buffer.from(await f.arrayBuffer());
      if (!bytes.length) return Response.json({ error: "فایل خالی است." }, { status: 400 });
      if ((kind === "photo" || kind === "cover") && bytes.length > MAX_PHOTO_BYTES) {
        return Response.json({ error: "حجم تصویر بیش از ۸ مگابایت است." }, { status: 400 });
      }
      if (kind === "file" && bytes.length > MAX_FILE_BYTES) {
        return Response.json({ error: "حجم فایل بیش از ۲۰ مگابایت است." }, { status: 400 });
      }

      const { db, user, membership } = await authenticate(request, { projectId });
      if (!membership) return Response.json({ error: "not found" }, { status: 404 });
      assertCan(membership, ACTIONS.VIEW_PROJECT);

      return await withProject(db, projectId, async () => {
        const context = { projectId, userId: user.id, role: membership.role, membership };
        await allowedRequest(db, context, reportId);
        const s = await reports.snapshotOf(db, { projectId, reportId });
        if (!wf.canView(s.snapshot.stages, user.id, s.recipients) && s.report.created_by !== user.id) {
          throw forbidden("شما به این درخواست دسترسی ندارید.");
        }
        const editCheck = wf.checkEdit(s.snapshot, user.id, { added: 1 });
        if (!editCheck.ok && s.report.created_by !== user.id) throw forbidden(editCheck.reason);

        let contentType = f.type || "application/octet-stream";
        if (kind === "photo" || kind === "cover") {
          contentType = sniffImage(bytes);
          if (!contentType) throw bad("تصویر باید PNG، JPEG یا WebP باشد.");
        }
        const rawName = String(form.get("name") || "").trim();
        const name = ensureFileExt(rawName || f.name || (kind === "cover" ? "cover" : kind === "photo" ? "عکس" : "پیوست"), f.name, contentType);
        const caption = String(form.get("caption") || "").trim() || null;
        const tagsRaw = String(form.get("tags") || "");
        const cleanTags = [...new Set(tagsRaw.split(/[،,]/).map((t) => t.trim()).filter(Boolean))].slice(0, 20);
        const ext = (kind === "photo" || kind === "cover") ? EXT[contentType] : (name.match(/\.[A-Za-z0-9]{1,8}$/)?.[0] || "");
        const store = await getStore();
        const blob = await store.put(bytes, { ext, contentType });

        if (kind === "cover") {
          await db.query(
            "UPDATE report_file SET removed_at = clock_timestamp(), removed_by = $2 WHERE project_id = $1 AND report_id = $3 AND kind = 'cover' AND removed_at IS NULL",
            [projectId, user.id, reportId]);
        }
        const { rows: [saved] } = await db.query(
          `INSERT INTO report_file (project_id, report_id, kind, name, caption, tags, sha256, storage_uri, content_type, byte_size, stage_seq, uploaded_by)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING id, kind, name, caption, tags, uploaded_at`,
          [projectId, reportId, kind, name, caption, cleanTags, blob.digest, blob.uri, contentType, bytes.length, s.snapshot.stageSeq, user.id]);
        await logEvent(db, { projectId, section: "reports", entityType: "report", entityId: reportId, label: s.report.report_no, action: "updated", comment: `${kind}: ${saved.name}`, userId: user.id });
        return Response.json({ ok: true, row: saved });
      });
    }

    const body = await request.json().catch(() => ({}));
    const { projectId, kind } = body;
    if (!projectId) return Response.json({ error: "projectId is required" }, { status: 400 });
    const { db, user, membership } = await authenticate(request, { projectId });
    if (!membership) return Response.json({ error: "not found" }, { status: 404 });
    assertCan(membership, ACTIONS.VIEW_PROJECT);

    return await withProject(db, projectId, async () => {
      const context = { projectId, userId: user.id, role: membership.role, membership };

      // Legacy share POST ({ projectId, reportId, userIds, note })
      if (!kind) {
        const { reportId, userIds, note } = body;
        if (!reportId || !Array.isArray(userIds) || userIds.length > 100) return Response.json({ error: "invalid request" }, { status: 400 });
        const contractId = await allowedRequest(db, context, reportId);
        const eligible = new Set((await recipientOptions(db, context, contractId)).map((person) => person.id));
        if (userIds.some((id) => !eligible.has(id))) return Response.json({ error: "گیرنده به این درخواست دسترسی ندارد." }, { status: 400 });
        return Response.json({ sent: await reports.sendReport(db, { ...context, reportId, userIds, note }) });
      }

      if (kind === "create-request") {
        const { workflowId, contractId = null, reportDate, title, header = {} } = body;
        if (!workflowId) throw bad("گردش کار مشخص نشده است.");
        if (contractId) await contractAccess(db, { ...context, contractId });
        const { rows: [w] } = await db.query("SELECT * FROM workflow WHERE id = $1 AND project_id = $2", [workflowId, projectId]);
        if (!w) throw notFound();
        const type = await ensureTypeForWorkflow(db, { projectId, workflowId });
        const effContractId = contractId || w.contract_id || type.form_contract_id || null;
        const wfFields = Array.isArray(w.header_fields) ? w.header_fields : [];
        const cleanHeader = validateHeader(wfFields, header);
        let autoReportNo = null;
        for (const f of wfFields) {
          if (f.autoNumberCode && !cleanHeader[f.key]) {
            const gen = await nextNumber(db, { projectId, form: f.autoNumberCode });
            cleanHeader[f.key] = gen;
            if (!autoReportNo) autoReportNo = gen;
          }
        }
        const row = await reports.createReport(db, {
          projectId,
          reportTypeId: type.id,
          reportDate: reportDate || new Date().toISOString().slice(0, 10),
          title: String(title || "").trim() || w.name,
          reportNo: autoReportNo,
          content: { schema: "wf1", header: cleanHeader },
          userId: user.id,
          contractId: effContractId,
        });
        return Response.json({ ok: true, row });
      }

      if (kind === "restore-request") {
        const { recoveryId } = body;
        if (!recoveryId) throw bad("recoveryId is required");
        const res = await reports.restoreDeletedRequest(db, { projectId, recoveryId, userId: user.id });
        return Response.json({ ok: true, ...res });
      }

      const { reportId } = body;
      if (!reportId) throw bad("reportId is required");
      const contractId = await allowedRequest(db, context, reportId);

      if (kind === "edit-request") {
        const s = await reports.snapshotOf(db, { projectId, reportId });
        const { rows: [w] } = await db.query(
          "SELECT w.header_fields FROM report r JOIN report_type t ON t.id = r.report_type_id LEFT JOIN workflow w ON w.id = t.workflow_id WHERE r.id = $1",
          [reportId]);
        const cleanHeader = validateHeader(Array.isArray(w?.header_fields) ? w.header_fields : [], body.header || {});
        const nextTitle = String(body.title || "").trim();
        if (nextTitle && nextTitle !== (s.report.title || "")) {
          const check = wf.checkEdit(s.snapshot, user.id, {});
          if (!check.ok) throw forbidden(check.reason);
          await db.query("UPDATE report SET title = $2 WHERE id = $1 AND project_id = $3", [reportId, nextTitle, projectId]);
        }
        const nextContent = { ...(s.content || {}), schema: s.content?.schema || "wf1", header: cleanHeader };
        try {
          await reports.editReport(db, { projectId, reportId, content: nextContent, userId: user.id });
        } catch (err) {
          if (!nextTitle || err.message !== "محتوا تغییری نکرده است.") throw err;
        }
        return Response.json({ ok: true });
      }

      if (kind === "delete-request" || kind === "cancel") {
        if (body.hardDelete) {
          const res = await reports.hardDeleteReport(db, { projectId, reportId, comment: body.comment || "حذف کامل درخواست از سیستم", userId: user.id });
          return Response.json({ ok: true, ...res });
        }
        await reports.cancelReport(db, { projectId, reportId, comment: body.comment || "حذف درخواست از میز کار", userId: user.id });
        return Response.json({ ok: true, cancelled: true });
      }

      if (kind === "add-note") {
        const noteText = String(body.body || "").trim();
        if (!noteText) throw bad("متن توضیح لازم است.");
        const s = await reports.snapshotOf(db, { projectId, reportId });
        if (!wf.canView(s.snapshot.stages, user.id, s.recipients) && s.report.created_by !== user.id) {
          throw forbidden("شما به این درخواست دسترسی ندارید.");
        }
        const { rows: [note] } = await db.query(
          `INSERT INTO request_note (project_id, report_id, stage_seq, body, created_by)
           VALUES ($1,$2,$3,$4,$5) RETURNING *`,
          [projectId, reportId, s.snapshot.stageSeq, noteText, user.id]);
        return Response.json({ ok: true, row: note });
      }

      if (kind === "file-remove") {
        const { fileId } = body;
        const { rows: [f] } = await db.query("SELECT * FROM report_file WHERE id = $1 AND project_id = $2", [fileId, projectId]);
        if (!f || f.removed_at) throw notFound();
        const s = await reports.snapshotOf(db, { projectId, reportId: f.report_id });
        const own = f.uploaded_by === user.id && f.stage_seq === s.snapshot.stageSeq;
        const v = wf.checkEdit(s.snapshot, user.id, own ? {} : { removed: 1 });
        if (!v.ok) throw forbidden(v.reason);
        await db.query("UPDATE report_file SET removed_at = clock_timestamp(), removed_by = $2 WHERE id = $1", [fileId, user.id]);
        return Response.json({ ok: true });
      }

      if (kind === "file-tags") {
        const { fileId, tags = [] } = body;
        const { rows: [f] } = await db.query("SELECT * FROM report_file WHERE id = $1 AND project_id = $2", [fileId, projectId]);
        if (!f || f.removed_at) throw notFound();
        const s = await reports.snapshotOf(db, { projectId, reportId: f.report_id });
        const v = wf.checkEdit(s.snapshot, user.id, {});
        if (!v.ok && f.uploaded_by !== user.id) throw forbidden(v.reason);
        const cleanTags = [...new Set((Array.isArray(tags) ? tags : String(tags || "").split(/[،,]/)).map((t) => String(t).trim()).filter(Boolean))].slice(0, 20);
        const { rows: [updated] } = await db.query(
          "UPDATE report_file SET tags = $2 WHERE id = $1 AND project_id = $3 RETURNING id, tags",
          [fileId, cleanTags, projectId]);
        return Response.json({ ok: true, row: updated });
      }

      if (kind === "save-subform") {
        const { subformKey, rows: sfRows = [] } = body;
        if (!subformKey) throw bad("کلید زیرفرم مشخص نشده است.");
        const s = await reports.snapshotOf(db, { projectId, reportId });
        const { rows: [w] } = await db.query(
          `SELECT w.subforms, t.form AS type_form
             FROM report r JOIN report_type t ON t.id = r.report_type_id
             LEFT JOIN workflow w ON w.id = t.workflow_id
            WHERE r.id = $1 AND r.project_id = $2`,
          [reportId, projectId]);
        const allSf = [
          ...(Array.isArray(w?.subforms) ? w.subforms : []),
          ...(Array.isArray(w?.type_form?.subforms) ? w.type_form.subforms : []),
        ];
        const sfDef = allSf.find((x) => x.key === subformKey);
        if (!sfDef) throw bad("زیرفرم مورد نظر یافت نشد.");
        const cleanedRows = (Array.isArray(sfRows) ? sfRows : []).slice(0, 200).map((row) => ({
          id: row?.id || `sr_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
          ...validateHeader(sfDef.fields || [], row || {}),
        }));
        const nextSubforms = {
          ...(s.content?.subforms && typeof s.content.subforms === "object" ? s.content.subforms : {}),
          [subformKey]: cleanedRows,
        };
        const nextContent = { ...(s.content || {}), schema: s.content?.schema || "wf1", subforms: nextSubforms };
        await reports.editReport(db, { projectId, reportId, content: nextContent, userId: user.id });
        return Response.json({ ok: true, rows: cleanedRows });
      }

      if (kind === "delete-decision") {
        const res = await decidePendingDelete(db, {
          projectId,
          reportId,
          changeId: body.changeId,
          decision: body.decision,
          comment: body.comment || null,
          userId: user.id,
        });
        return Response.json({ ok: true, ...res });
      }
      if (kind === "sign") {
        await reports.signReport(db, { projectId, reportId, groupId: body.groupId || null, acceptChanges: !!body.acceptChanges, userId: user.id });
        return Response.json({ ok: true });
      }
      if (kind === "withdraw") {
        await reports.withdrawSignature(db, { projectId, reportId, groupId: body.groupId || null, userId: user.id });
        return Response.json({ ok: true });
      }
      if (kind === "approve") {
        await reports.approveStage(db, { projectId, reportId, comment: body.comment || null, userId: user.id });
        return Response.json({ ok: true });
      }
      if (kind === "return") {
        await reports.returnReport(db, { projectId, reportId, comment: body.comment || "", userId: user.id });
        return Response.json({ ok: true });
      }
      if (kind === "send") {
        const eligible = new Set((await recipientOptions(db, context, contractId)).map((person) => person.id));
        const userIds = Array.isArray(body.userIds) ? body.userIds : [];
        if (userIds.some((id) => !eligible.has(id))) return Response.json({ error: "گیرنده به این درخواست دسترسی ندارد." }, { status: 400 });
        return Response.json({ ok: true, row: await reports.sendReport(db, { ...context, reportId, userIds, note: body.note || null }) });
      }

      return Response.json({ error: `unknown kind: ${kind}` }, { status: 400 });
    });
  } catch (e) { return errorResponse(e); }
}
