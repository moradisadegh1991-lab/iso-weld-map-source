#!/usr/bin/env node
/**
 * PR-3.3 tests: Standardized CFIHOS-1.5 Exchange Package Export,
 * SAP PM / IBM Maximo Connector mapping + sync audit, and Optional O&M Module
 * (PM Work Order, ISO 14224 Failure Report, Turnaround TAR, API 580/581 RBI).
 */
import { createClient } from "../../lib/db/client.mjs";
import { migrate } from "../../lib/db/migrate.mjs";
import { withProject } from "../../lib/db/scope.mjs";
import { buildCfihosExchangePackage } from "../../lib/cmms/cfihos-export.mjs";
import { mapToSapPm, mapToMaximo, dispatchCmmsSync } from "../../lib/cmms/connector.mjs";
import * as ops from "../../lib/db/repos/cmms-ops.mjs";
import * as cfihos from "../../lib/db/repos/cfihos.mjs";
import * as projects from "../../lib/db/repos/projects.mjs";
import * as spine from "../../lib/db/repos/spine.mjs";
import * as wh from "../../lib/db/repos/warehouse.mjs";
import { test, run, assert, equal } from "./harness.mjs";

const db = await createClient();
await migrate(db);

const owner = await projects.ensureUser(db, { subject: "om|owner", displayName: "Reliability Lead" });
const pid = (await projects.createProject(db, { code: "OM1", name: "O&M Plant", ownerUserId: owner.id })).id;

test("CFIHOS-1.5 export, SAP PM/Maximo connectors, and O&M WO / ISO 14224 / TAR / RBI work end-to-end", async () => {
  await withProject(db, pid, async () => {
    const sub = await spine.upsertSubsystem(db, { projectId: pid, code: "10-SS-DM", systemCode: "10", name: "DM Water", handoverSeq: 1 });
    const { rows: [tag] } = await db.query(
      `INSERT INTO tag (project_id, subsystem_id, tag_no, discipline, kind, description) VALUES ($1,$2,'P-101A','equipment','pump','DM Water Pump A') RETURNING *`,
      [pid, sub.id],
    );
    const cls = await cfihos.upsertCfihosClass(db, { projectId: pid, classCode: "CFIHOS-PUMP", className: "Centrifugal Pump" });
    const prop = await cfihos.upsertCfihosProperty(db, { projectId: pid, classId: cls.id, propCode: "HEAD", propName: "Rated Head", dataType: "number", uom: "m" });
    await cfihos.setAssetPropertyValue(db, { projectId: pid, tagId: tag.id, propertyId: prop.id, valueText: "85", userId: owner.id });

    const spare = await wh.upsertItem(db, { projectId: pid, code: "SEAL-P101", description: "Mechanical Seal Kit", category: "valve", uom: "EA" });

    // Create PM Work Order linked to SPIR spare + complete it
    const wo = await ops.createWorkOrder(db, {
      projectId: pid, woNo: "WO-2026-001", tagId: tag.id, woKind: "preventive", priority: "high",
      title: "سرویس دوره‌ای مکانیکال سیل پمپ", plannedStart: "2026-07-01", spareItemId: spare.id, spareQty: 1, userId: owner.id,
    });
    const doneWo = await ops.completeWorkOrder(db, { projectId: pid, workOrderId: wo.id, notes: "انجام شد" });
    equal(doneWo.status, "completed");

    // ISO 14224 Failure Report
    const failRep = await ops.recordFailureReport(db, {
      projectId: pid, workOrderId: wo.id, tagId: tag.id, failureModeCode: "ELP",
      failureMechanismCode: "WEA", failureCauseCode: "DES", downtimeHours: 4.5, occurredOn: "2026-07-02", userId: owner.id,
    });
    equal(failRep.failure_mode_code, "ELP");

    // Turnaround TAR + API 580/581 RBI
    const tar = await ops.saveTurnaroundEvent(db, {
      projectId: pid, tarCode: "TAR-2028", title: "اورهال واحد یوتیلیتی", startOn: "2028-04-01", endOn: "2028-04-20", userId: owner.id,
    });
    equal(tar.tar_code, "TAR-2028");

    const rbi = await ops.recordRbiAssessment(db, {
      projectId: pid, tagId: tag.id, pofScore: 4, cofScore: 4, nextInspectionOn: "2027-07-01", basis: "API 581", userId: owner.id,
    });
    equal(rbi.risk_level, "high");

    // Standardized CFIHOS-1.5 Exchange Package
    const pkg = await buildCfihosExchangePackage(db, { projectId: pid, subsystemId: sub.id });
    equal(pkg.manifest.standard, "CFIHOS-1.5");
    equal(pkg.manifest.counts.tags, 1);
    equal(pkg.manifest.counts.properties, 1);
    assert(pkg.files["CFIHOS_Tag.csv"].includes("P-101A"));
    assert(pkg.files["CFIHOS_TagProperty.csv"].includes("HEAD"));
    equal(pkg.packageSha256.length, 64);

    // SAP PM + IBM Maximo payload mapping & dry-run sync audit
    const sap = mapToSapPm({ tag, workOrder: wo });
    equal(sap.EQUNR, "P-101A");
    equal(sap.ORDER.AUFNR, "WO-2026-001");
    const max = mapToMaximo({ tag, workOrder: wo });
    equal(max.assetnum, "P-101A");
    const synced = await dispatchCmmsSync(db, { projectId: pid, targetSystem: "sap_pm", entityType: "tag", entityId: tag.id, payload: sap });
    equal(synced.log.status, "dry_run");
  });
});

await run();
await db.close();
