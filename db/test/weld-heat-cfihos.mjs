#!/usr/bin/env node
/**
 * PR-1.1 tests: Weld Heat/Lot Traceability, MTC Rejection Recall blocking Test Pack,
 * and CFIHOS Class / Property / Tag Value spine.
 */
import { createClient } from "../../lib/db/client.mjs";
import { migrate } from "../../lib/db/migrate.mjs";
import { withProject } from "../../lib/db/scope.mjs";
import * as projects from "../../lib/db/repos/projects.mjs";
import * as spine from "../../lib/db/repos/spine.mjs";
import * as wh from "../../lib/db/repos/warehouse.mjs";
import * as comp from "../../lib/db/repos/completions.mjs";
import * as cfihos from "../../lib/db/repos/cfihos.mjs";
import { test, run, equal, throws } from "./harness.mjs";

const db = await createClient();
await migrate(db);

const owner = await projects.ensureUser(db, { subject: "heat|owner", displayName: "QC Lead" });
const pid = (await projects.createProject(db, { code: "HEAT1", name: "Heat Trace Unit", ownerUserId: owner.id })).id;

test("MTC rejection on a welded pipe lot triggers Recall impact and blocks Test Pack hydrotest", async () => {
  await withProject(db, pid, async () => {
    const sub = await spine.upsertSubsystem(db, { projectId: pid, code: "10-SS-01", systemCode: "10", name: "DM Water", handoverSeq: 1 });
    await db.query(`INSERT INTO piping_class (project_id, code, service_category, material_spec, design_press_barg) VALUES ($1,'A1','normal','ASTM A106 Gr.B',10)`, [pid]);
    const { rows: [line] } = await db.query(`INSERT INTO line (project_id, line_no, piping_class, subsystem_id) VALUES ($1,'10-L-DM-01','A1',$2) RETURNING id`, [pid, sub.id]);
    const { rows: [doc] } = await db.query(`INSERT INTO document (project_id, doc_no, revision, file_sha256, storage_uri, subsystem_id) VALUES ($1,'ISO-H1','0',repeat('a',64),'local://h1',$2) RETURNING id`, [pid, sub.id]);
    const { rows: [er] } = await db.query(`INSERT INTO extraction_run (project_id, document_id, line_id, status, model_name, payload, approved_by, approved_at, approved_sha256) VALUES ($1,$2,$3,'approved','m','{}',$4,now(),repeat('b',64)) RETURNING id`, [pid, doc.id, line.id, owner.id]);
    const { rows: [sp] } = await db.query(`INSERT INTO spool (project_id, extraction_run_id, line_id, spool_no) VALUES ($1,$2,$3,'SP-H1') RETURNING id`, [pid, er.id, line.id]);
    await db.query(`INSERT INTO weld (project_id, extraction_run_id, document_id, line_id, spool_id, weld_uid, weld_no, weld_kind, shop_field, nps) VALUES ($1,$2,$3,$4,$5,'WUID-1','W1','BW','Shop',4)`, [pid, er.id, doc.id, line.id, sp.id]);
    await db.query(`INSERT INTO weld_execution (project_id, weld_uid, welded_at) VALUES ($1,'WUID-1','2026-05-01')`, [pid]);

    const item = await wh.upsertItem(db, { projectId: pid, code: "PIPE-4-H", description: "4 inch CS Pipe", category: "pipe", uom: "m" });
    const lot = await wh.receiveLot(db, { projectId: pid, itemId: item.id, receiptNo: "MRR-H1", qtyReceived: 20, receivedOn: "2026-04-20", heatNo: "HT-998877", mtcRef: "MTC-H1", userId: owner.id });
    await wh.inspectLot(db, { projectId: pid, lotId: lot.id, qtyAccepted: 20, inspectedOn: "2026-04-21" });
    await wh.reviewMtc(db, { projectId: pid, lotId: lot.id, mtcRef: "MTC-H1", heatNo: "HT-998877", mtcStatus: "accepted" });

    // Attach accepted lot to weld_execution
    const attached = await cfihos.attachWeldHeatLots(db, { projectId: pid, weldUid: "WUID-1", lotIdA: lot.id, wpsRev: "Rev 2" });
    equal(attached.heat_no_a, "HT-998877");

    // Create Test Pack for this line
    const tp = await comp.upsertPackage(db, { projectId: pid, packNo: "TP-H1", subsystemId: sub.id, medium: "hydrostatic", stressRatio: 1.0, userId: owner.id });
    await comp.addLines(db, { projectId: pid, packageId: tp.id, lineIds: [line.id] });

    // Now reject MTC post-welding (fake mill cert discovered!)
    await wh.reviewMtc(db, { projectId: pid, lotId: lot.id, mtcRef: "MTC-H1", heatNo: "HT-998877", mtcStatus: "rejected" });

    const impact = await cfihos.mtcRecallImpact(db, { projectId: pid });
    equal(impact.recalledWeldCount, 1);
    equal(impact.affectedTestPacks, ["TP-H1"]);

    const st = await comp.packageStatus(db, { projectId: pid, packageId: tp.id });
    equal(st.blockers.some((b) => b.what.includes("HT-998877")), true, "Test Pack carries MTC Recall blocker");
    await throws(() => comp.recordTest(db, { projectId: pid, packageId: tp.id, testedOn: "2026-05-10", achievedBarg: 16, holdMin: 15, gaugeCert: "GC-1", leaks: false, userId: owner.id }), "Recall");
  });
});

test("CFIHOS class, property and asset_property_value store typed equipment attributes", async () => {
  await withProject(db, pid, async () => {
    const { rows: [tag] } = await db.query(`INSERT INTO tag (project_id, tag_no, discipline, kind, description) VALUES ($1,'P-101A','equipment','pump','DM Pump') RETURNING id`, [pid]);
    const cls = await cfihos.upsertCfihosClass(db, { projectId: pid, classCode: "CFIHOS-PUMP", className: "Centrifugal Pump" });
    const prop = await cfihos.upsertCfihosProperty(db, { projectId: pid, classId: cls.id, propCode: "RATED_FLOW", propName: "Rated Flow", dataType: "number", uom: "m3/h", mandatory: true });
    await cfihos.setAssetPropertyValue(db, { projectId: pid, tagId: tag.id, propertyId: prop.id, valueText: "120", userId: owner.id });

    const vals = await cfihos.tagCfihosProperties(db, { projectId: pid, tagId: tag.id });
    equal(vals.length, 1);
    equal(vals[0].prop_code, "RATED_FLOW");
    equal(vals[0].value_text, "120");
  });
});

await run();
await db.close();
