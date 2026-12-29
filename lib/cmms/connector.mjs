/**
 * External CMMS Connector (SAP PM & IBM Maximo Payload Adapters) (PR-3.3).
 *
 * Pure deterministic payload mapping + audited sync execution (`cmms_sync_log`).
 */
import { canonicalJson, sha256Hex } from "../security/attestation.mjs";

export function mapToSapPm({ plantCode = "1000", tag, assetMaster = {}, workOrder = null }) {
  return {
    IWERK: plantCode,
    EQUNR: tag.tag_no,
    EQKTX: tag.description || tag.tag_no,
    EQART: assetMaster.iso_class || tag.kind || "GEN",
    HERST: assetMaster.manufacturer || "",
    TYPBZ: assetMaster.model || "",
    SERGE: assetMaster.serial_no || "",
    ABCIN: assetMaster.criticality || "",
    ...(workOrder ? {
      ORDER: {
        AUFNR: workOrder.wo_no,
        AUART: workOrder.wo_kind === "preventive" ? "PM02" : "PM01",
        KTEXT: workOrder.title,
        PRIOK: workOrder.priority === "emergency" ? "1" : workOrder.priority === "high" ? "2" : "3",
        GSTRP: workOrder.planned_start || null,
      },
    } : {}),
  };
}

export function mapToMaximo({ siteId = "PETRO", tag, assetMaster = {}, workOrder = null }) {
  return {
    siteid: siteId,
    assetnum: tag.tag_no,
    description: tag.description || tag.tag_no,
    assettype: assetMaster.iso_class || tag.kind || "PRODUCTION",
    manufacturer: assetMaster.manufacturer || "",
    serialnum: assetMaster.serial_no || "",
    priority: assetMaster.criticality || "",
    ...(workOrder ? {
      workorder: {
        wonum: workOrder.wo_no,
        worktype: workOrder.wo_kind === "preventive" ? "PM" : "CM",
        description: workOrder.title,
        status: workOrder.status.toUpperCase(),
        targstartdate: workOrder.planned_start || null,
      },
    } : {}),
  };
}

export async function dispatchCmmsSync(db, {
  projectId,
  targetSystem = "sap_pm",
  entityType,
  entityId = null,
  payload,
  webhookUrl = null,
}) {
  const payloadSha256 = sha256Hex(canonicalJson(payload));
  let status = "dry_run";
  let responseCode = null;
  let detail = { mapped: true, preview: payload };

  if (webhookUrl) {
    try {
      const resp = await fetch(webhookUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-EPC-SHA256": payloadSha256 },
        body: JSON.stringify(payload),
      });
      responseCode = resp.status;
      status = resp.ok ? "sent" : "failed";
      detail = { ok: resp.ok, status: resp.status };
    } catch (e) {
      status = "failed";
      detail = { error: e?.message || String(e) };
    }
  }

  const { rows: [log] } = await db.query(
    `INSERT INTO cmms_sync_log (project_id, target_system, entity_type, entity_id, payload_sha256, status, response_code, detail)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb) RETURNING *`,
    [projectId, targetSystem, entityType, entityId || null, payloadSha256, status, responseCode, JSON.stringify(detail)],
  );
  return { log, payload };
}
