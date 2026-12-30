#!/usr/bin/env node
/**
 * PR-2.3 tests: Native Engineering Importers
 *   1. Alias/ISOGEN `.pcf` deterministic isometric ingest (cut length, BOM, spools, Shop/Field welds)
 *   2. ISO 15926 / DEXPI Proteus XML P&ID publish + non-destructive Revision Delta
 */
import { createClient } from "../../lib/db/client.mjs";
import { migrate } from "../../lib/db/migrate.mjs";
import { withProject } from "../../lib/db/scope.mjs";
import { importPcfIsometric, previewPcfWithRevisionDiff, publishPidWithRevisionDelta, previewDexpiDelta } from "../../lib/db/repos/native-engineering.mjs";
import * as projects from "../../lib/db/repos/projects.mjs";
import * as spine from "../../lib/db/repos/spine.mjs";
import { test, run, assert, equal, scratchDir } from "./harness.mjs";

process.env.AUTH_MODE = "dev";
process.env.PGLITE_DIR = await scratchDir("nat-e2e-db-");
process.env.STORAGE_ROOT = await scratchDir("nat-e2e-store-");

const SAMPLE_PCF = `
ISOGEN-FILES ISOGEN.FLS
UNITS-BORE INCH
UNITS-CO-ORDS MM
PIPELINE-REFERENCE 10-P-1001-4-A1
    PIPING-SPEC A1
    REVISION 1
    SERVICE DM-WATER
PIPE
    END-POINT 0 0 1000 4
    END-POINT 3000 0 1000 4
    ITEM-CODE PIPE-4-CS
    SPOOL-IDENTIFIER SP-01
    FABRICATION-ITEM
ELBOW
    END-POINT 3000 0 1000 4
    END-POINT 3000 152 1000 4
    CENTRE-POINT 3000 0 1000
    SKEY ELBW
    ITEM-CODE ELB-4-90
    SPOOL-IDENTIFIER SP-01
    FABRICATION-ITEM
PIPE
    END-POINT 3000 152 1000 4
    END-POINT 3000 2152 1000 4
    ITEM-CODE PIPE-4-CS
    SPOOL-IDENTIFIER SP-02
    ERECTION-ITEM
MATERIALS
    ITEM-CODE PIPE-4-CS
        DESCRIPTION 4" SCH 40 ASTM A106 Gr.B SEAMLESS PIPE
    ITEM-CODE ELB-4-90
        DESCRIPTION 4" 90 DEG LR ELBOW ASTM A234 WPB
`;

const DEXPI_REV0 = `
<PlantModel>
  <Drawing Name="PID-10-001" Revision="0"/>
  <Equipment ID="EQ1" TagName="P-101A" ComponentClass="CentrifugalPump" ComponentName="DM Water Pump A">
    <GenericAttributes>
      <GenericAttribute Name="Description" Value="DM Water Feed Pump A"/>
    </GenericAttributes>
  </Equipment>
  <Equipment ID="EQ2" TagName="V-101" ComponentClass="Vessel" ComponentName="Surge Drum">
    <GenericAttributes>
      <GenericAttribute Name="Description" Value="DM Surge Drum"/>
    </GenericAttributes>
  </Equipment>
  <PipingNetworkSystem ID="L1" TagName="10-P-1001-4-A1">
    <GenericAttributes>
      <GenericAttribute Name="PipingClass" Value="A1"/>
      <GenericAttribute Name="FluidCode" Value="DM-WATER"/>
    </GenericAttributes>
  </PipingNetworkSystem>
  <ProcessInstrumentationFunction ID="I1" TagName="PT-101" ComponentClass="PressureTransmitter">
    <GenericAttributes>
      <GenericAttribute Name="Service" Value="Pump Discharge Pressure"/>
      <GenericAttribute Name="LoopNumber" Value="L-101"/>
      <GenericAttribute Name="EquipmentTag" Value="P-101A"/>
      <GenericAttribute Name="RangeMin" Value="0"/>
      <GenericAttribute Name="RangeMax" Value="16"/>
      <GenericAttribute Name="RangeUnit" Value="barg"/>
    </GenericAttributes>
  </ProcessInstrumentationFunction>
</PlantModel>
`;

const DEXPI_REV1 = `
<PlantModel>
  <Drawing Name="PID-10-001" Revision="1"/>
  <Equipment ID="EQ1" TagName="P-101A" ComponentClass="CentrifugalPump">
    <GenericAttributes>
      <GenericAttribute Name="Description" Value="DM Water Feed Pump A (Upgraded Impeller)"/>
    </GenericAttributes>
  </Equipment>
  <PipingNetworkSystem ID="L1" TagName="10-P-1001-4-A1">
    <GenericAttributes>
      <GenericAttribute Name="PipingClass" Value="A1"/>
      <GenericAttribute Name="FluidCode" Value="DM-WATER"/>
    </GenericAttributes>
  </PipingNetworkSystem>
  <ProcessInstrumentationFunction ID="I1" TagName="PT-101" ComponentClass="PressureTransmitter">
    <GenericAttributes>
      <GenericAttribute Name="Service" Value="Pump Discharge Pressure"/>
      <GenericAttribute Name="LoopNumber" Value="L-101"/>
      <GenericAttribute Name="EquipmentTag" Value="P-101A"/>
    </GenericAttributes>
  </ProcessInstrumentationFunction>
  <ProcessInstrumentationFunction ID="I2" TagName="FT-102" ComponentClass="FlowTransmitter">
    <GenericAttributes>
      <GenericAttribute Name="Service" Value="DM Header Flow"/>
      <GenericAttribute Name="LoopNumber" Value="L-102"/>
    </GenericAttributes>
  </ProcessInstrumentationFunction>
</PlantModel>
`;

const db = await createClient();
await migrate(db);

const owner = await projects.ensureUser(db, { subject: "nat|owner", displayName: "Lead Piping Engineer" });
const pid = (await projects.createProject(db, { code: "NAT1", name: "Native Eng Unit", ownerUserId: owner.id })).id;

test("Native .pcf isometric ingest creates exact BOM, cut lengths, spools, and Shop/Field welds without OCR", async () => {
  await withProject(db, pid, async () => {
    const sub = await spine.upsertSubsystem(db, { projectId: pid, code: "10-SS-01", systemCode: "10", name: "DM Water", handoverSeq: 1 });
    const res = await importPcfIsometric(db, { projectId: pid, pcfText: SAMPLE_PCF, subsystemId: sub.id, approve: true, userId: owner.id });

    equal(res.extractionRun.status, "approved");
    equal(res.extractionRun.model_name, "native-pcf-parser");
    equal(res.spools.length, 2);
    equal(res.welds.length, 2, "1 Shop weld (PIPE-ELBOW) + 1 Field weld (SP-01 to SP-02)");
    equal(res.welds.map((w) => w.shop_field).sort(), ["Field", "Shop"]);

    const pipeBom = res.bom.find((b) => b.itemCode === "PIPE-4-CS");
    equal(pipeBom.lengthMm, 5000, "3000mm + 2000mm = 5000mm exact cut length");
    equal(pipeBom.qty, 5, "5.000 meters");
    const elbowBom = res.bom.find((b) => b.itemCode === "ELB-4-90");
    equal(elbowBom.qty, 1);
  });
});

test("DEXPI P&ID publish creates tags/lines/instruments and computes non-destructive Revision Delta", async () => {
  await withProject(db, pid, async () => {
    const r0 = await publishPidWithRevisionDelta(db, { projectId: pid, dexpiXml: DEXPI_REV0, userId: owner.id });
    equal(r0.revisionDelta.equipment.added.sort(), ["P-101A", "V-101"]);
    equal(r0.revisionDelta.instruments.added, ["PT-101"]);

    // Rev 1 modifies P-101A description, adds FT-102, and omits V-101 (must stay preserved!)
    const r1 = await publishPidWithRevisionDelta(db, { projectId: pid, dexpiXml: DEXPI_REV1, userId: owner.id });
    equal(r1.revisionDelta.equipment.modified.length, 1);
    equal(r1.revisionDelta.equipment.modified[0].tagNo, "P-101A");
    equal(r1.revisionDelta.equipment.missingFromNewRevision, ["V-101"]);
    equal(r1.revisionDelta.instruments.added, ["FT-102"]);
    equal(r1.revisionDelta.instruments.unchanged, ["PT-101"]);

    // Non-destructive verification: V-101 still exists in DB!
    const { rows: tags } = await db.query(`SELECT tag_no FROM tag WHERE project_id = $1 ORDER BY tag_no`, [pid]);
    equal(tags.map((t) => t.tag_no), ["P-101A", "V-101"]);
  });
});

test("HTTP E2E /api/piping/pcf detects Rework Alarm on removed welded joint & /api/pid/publish previews DEXPI clashes", async () => {
  const { getDb } = await import("../../lib/server/db.mjs");
  const projectsRoute = await import("../../app/api/projects/route.js");
  const pcfRoute = await import("../../app/api/piping/pcf/route.js");
  const pidPubRoute = await import("../../app/api/pid/publish/route.js");

  const req = (url, { method = "GET", as = "kc|nat-lead", body } = {}) =>
    new Request(url, { method, headers: { authorization: `Bearer ${as}`, "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
  const json = async (res) => ({ status: res.status, body: await res.json() });

  const sdb = await getDb();
  const pRes = await json(await projectsRoute.POST(req("http://x/api/projects", { method: "POST", body: { code: "NATAPI", name: "Native API" } })));
  const apiPid = pRes.body.project.id;

  // 1. Commit Rev 1 PCF and mark one weld as already welded
  const r1 = await json(await pcfRoute.POST(req("http://x/api/piping/pcf", { method: "POST", body: { projectId: apiPid, pcfText: SAMPLE_PCF } })));
  equal(r1.status, 201);
  equal(r1.body.extractionSource, "Native PCF/IDF");
  const secondWeld = r1.body.welds[1];
  await withProject(sdb, apiPid, async () => {
    const { rows: [wdr] } = await sdb.query(`INSERT INTO welder (project_id, stamp_no, name) VALUES ($1,'W-PCF','Welder') RETURNING id`, [apiPid]);
    await sdb.query(`INSERT INTO weld_execution (project_id, line_id, weld_uid, welder_id, welded_at, process) VALUES ($1,$2,$3,$4,'2026-05-01','GTAW')`,
      [apiPid, r1.body.line.id, secondWeld.weld_uid, wdr.id]);
  });

  // 2. Preview Rev 2 PCF with 2nd pipe removed -> Rework Alarm raised!
  const pcfRev2 = SAMPLE_PCF.replace("REVISION 1", "REVISION 2").replace(/PIPE\s+END-POINT 3000 152[\s\S]*?ERECTION-ITEM/, "");
  const prevPcf = await json(await pcfRoute.POST(req("http://x/api/piping/pcf", { method: "POST", body: { projectId: apiPid, dryRun: true, pcfText: pcfRev2 } })));
  equal(prevPcf.status, 200);
  equal(prevPcf.body.dryRun, true);
  assert(prevPcf.body.diff.reworkAlarms.length >= 1, "Rework Alarm triggered when welded joint removed in Rev 2");

  const pcfList = await json(await pcfRoute.GET(req(`http://x/api/piping/pcf?projectId=${apiPid}`)));
  equal(pcfList.status, 200);
  equal(pcfList.body.imports[0].extractionSource, "Native PCF/IDF");

  // 3. Publish DEXPI Rev 0 then preview Rev 1 with conflicting PipingClass (B2 vs A1)
  const d0 = await json(await pidPubRoute.POST(req("http://x/api/pid/publish", { method: "POST", body: { projectId: apiPid, dexpiXml: DEXPI_REV0 } })));
  equal(d0.status, 201);
  equal(d0.body.extractionSource, "Native DEXPI");

  const clashXml = DEXPI_REV1.replace('Name="PipingClass" Value="A1"', 'Name="PipingClass" Value="B2"');
  const prevDex = await json(await pidPubRoute.POST(req("http://x/api/pid/publish", { method: "POST", body: { projectId: apiPid, dryRun: true, dexpiXml: clashXml } })));
  equal(prevDex.status, 200);
  equal(prevDex.body.dryRun, true);
  assert(prevDex.body.clashes.some((c) => c.kind === "class_clash"), "Piping class conflict detected in DEXPI preview");

  const dexHist = await json(await pidPubRoute.GET(req(`http://x/api/pid/publish?projectId=${apiPid}`)));
  equal(dexHist.status, 200);
  assert(dexHist.body.history.length >= 1 && dexHist.body.history[0].extractionSource === "Native DEXPI");
});

await run();
await db.close();
